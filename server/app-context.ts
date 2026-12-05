import type { FieldCipher } from './crypto.ts';
import type { DataStore } from './store.ts';
import { LockoutTracker, PasswordAuthProvider, ServerSessionStore } from './modules/identity.ts';
import { InvitationStore } from './modules/invitations.ts';
import { LocalFileStorage, OnboardingStore } from './modules/onboarding.ts';
import { SchedulingStore } from './modules/scheduling.ts';
import { AttendanceEngineStore } from './modules/attendance_engine.ts';
import { GeofenceStore } from './modules/geofence.ts';
import { GeocodeRateLimiter, NominatimGeocoder, type Geocoder } from './modules/geocoder.ts';
import { MonitoringStore } from './modules/monitoring.ts';
import { MobileStore } from './modules/mobile.ts';
import { ResilientImageProcessor, type ImageProcessor } from './modules/photo-pipeline.ts';
import { buildBuiltinMigrations, MigrationRunner, type MigrationDefinition } from './modules/migrations.ts';
import { BackupManager, LocalBackupStorage } from './modules/backup.ts';
import { UpdateManager } from './modules/updates.ts';

export interface AppContext {
  getStore: () => DataStore;
  cipher: FieldCipher;
  sessions: ServerSessionStore;
  lockouts: LockoutTracker;
  authProvider: PasswordAuthProvider;
  invitations: InvitationStore;
  onboarding: OnboardingStore;
  fileStorage: LocalFileStorage;
  scheduling: SchedulingStore;
  attendanceEngine: AttendanceEngineStore;
  geofence: GeofenceStore;
  geocoder: Geocoder;
  geocodeLimiter: GeocodeRateLimiter;
  monitoring: MonitoringStore;
  mobile: MobileStore;
  imageProcessor: ImageProcessor;
  migrations: MigrationRunner;
  backups: BackupManager;
  updates: UpdateManager;
}

export function createAppContext(
  getStore: () => DataStore,
  cipher: FieldCipher,
  options?: {
    geofenceFilePath?: string;
    imageProcessor?: ImageProcessor;
    backupDir?: string;
    backupEncryptionKey?: string;
    releasePublicKeyPem?: string;
    stagingDir?: string;
    extraMigrations?: MigrationDefinition[];
  },
): AppContext {
  const sessions = new ServerSessionStore(30 * 60 * 1000, 12 * 60 * 60 * 1000);
  const lockouts = new LockoutTracker(5, 15 * 60 * 1000);
  const authProvider = new PasswordAuthProvider(getStore, lockouts);
  const invitations = new InvitationStore(cipher);
  const onboarding = new OnboardingStore();
  const fileStorage = new LocalFileStorage();
  const scheduling = new SchedulingStore();
  const attendanceEngine = new AttendanceEngineStore();
  const geofence = new GeofenceStore(options?.geofenceFilePath ?? './data/geofence-zones.json');
  const geocoder: Geocoder = new NominatimGeocoder();
  const geocodeLimiter = new GeocodeRateLimiter(20, 60_000);
  const monitoring = new MonitoringStore();
  const mobile = new MobileStore();
  const imageProcessor: ImageProcessor =
    options?.imageProcessor ?? new ResilientImageProcessor({ rembgUrl: process.env.REMBG_URL });

  const storeProxy = new Proxy({} as DataStore, {
    get(_target, prop) {
      const real = getStore() as unknown as Record<PropertyKey, unknown>;
      const val = real[prop];
      return typeof val === 'function' ? val.bind(real) : val;
    },
  });

  const migrations = new MigrationRunner(storeProxy, [
    ...buildBuiltinMigrations(),
    ...(options?.extraMigrations ?? []),
  ]);
  const backupStorage = new LocalBackupStorage(options?.backupDir ?? process.env.BACKUP_DIR);
  const backups = new BackupManager({
    getStore,
    storage: backupStorage,
    fileStorage,
    encryptionKey: options?.backupEncryptionKey ?? process.env.BACKUP_ENCRYPTION_KEY,
  });
  const updates = new UpdateManager({
    getStore,
    runner: migrations,
    backupManager: backups,
    publicKeyPem: options?.releasePublicKeyPem,
    stagingDir: options?.stagingDir,
  });

  return {
    getStore,
    cipher,
    sessions,
    lockouts,
    authProvider,
    invitations,
    onboarding,
    fileStorage,
    scheduling,
    attendanceEngine,
    geofence,
    geocoder,
    geocodeLimiter,
    monitoring,
    mobile,
    imageProcessor,
    migrations,
    backups,
    updates,
  };
}

export async function seedModuleSampleData(ctx: AppContext): Promise<void> {
  const store = ctx.getStore();
  const companies = await store.listCompanies();
  for (const company of companies) {
    ctx.scheduling.ensureDefaultsForCompany(company.id);
    const sites = await store.listWorkSites(company.id);
    const existingZones = ctx.geofence.listZones(company.id);
    if (!ctx.geofence.isCompanySeeded(company.id) && existingZones.length === 0) {
      ctx.geofence.markCompanySeeded(company.id);
      for (const ws of sites) {
        ctx.geofence.createZone({
          companyId: company.id,
          workSiteId: ws.id,
          name: `${ws.name} Primary Zone`,
          shape: 'circle',
          centerLat: ws.latitude,
          centerLng: ws.longitude,
          radiusMeters: ws.radiusMeters,
          vertices: [],
          outsidePolicy: ws.siteType === 'remote_area' ? 'require_reason_and_approval' : 'allow_and_flag',
          maxAccuracyMeters: 150,
          temporary: false,
          assignedEmployeeIds: [],
          assignedDepartments: [],
          assignedShiftIds: [],
          active: true,
        });
      }
      // Also create a sample polygon zone on the first office site
      const office = sites.find((s) => s.siteType === 'office');
      if (office) {
        const d = 0.0022;
        ctx.geofence.createZone({
          companyId: company.id,
          workSiteId: office.id,
          name: `${office.name} Perimeter Polygon`,
          shape: 'polygon',
          centerLat: office.latitude,
          centerLng: office.longitude,
          radiusMeters: office.radiusMeters,
          vertices: [
            { lat: office.latitude + d, lng: office.longitude - d },
            { lat: office.latitude + d, lng: office.longitude + d },
            { lat: office.latitude - d, lng: office.longitude + d },
            { lat: office.latitude - d, lng: office.longitude - d },
          ],
          outsidePolicy: 'allow_and_flag',
          maxAccuracyMeters: 150,
          temporary: false,
          assignedEmployeeIds: [],
          assignedDepartments: [],
          assignedShiftIds: [],
          active: true,
        });
      }
    }

    // Seed sample invitation on primary demo company if empty
    if (ctx.invitations.listByCompany(company.id).length === 0 && (company.isDemo || company.slug === 'demo')) {
      ctx.invitations.create({
        companyId: company.id,
        email: 'layla.harthi@example.sa',
        mobile: '+966551112233',
        nationalIdType: 'saudi_national_id',
        nationalId: '1077889900',
        fullName: 'Layla Al-Harthi',
        department: 'Field Engineering',
        workSiteId: sites[0]?.id,
        joiningDate: new Date().toISOString().slice(0, 10),
        invitedBy: 'system',
      });
    }

    // Seed initial monitoring events from existing attendance records
    const hasMonEvents = ctx.monitoring.events.some((e) => e.companyId === company.id);
    if (!hasMonEvents) {
      const attRows = await store.listAttendance(company.id);
      const emps = await store.listEmployees(company.id, '', '');
      for (const att of attRows) {
        const emp = emps.find((e) => e.userId === att.employeeId);
        const site = sites.find((s) => s.id === att.workSiteId);
        ctx.monitoring.appendEvent(
          {
            companyId: company.id,
            employeeId: att.employeeId,
            employeeName: att.employeeName,
            department: emp?.department || 'Operations',
            workSiteId: att.workSiteId,
            workSiteName: att.workSiteName,
            type: 'check_in',
            occurredAtUtc: att.checkInUtc,
            latitude: site?.latitude,
            longitude: site?.longitude,
            accuracyMeters: 25,
            insideZone: att.approvalStatus === 'auto_verified',
            riskFlags: att.approvalStatus === 'pending_review' ? ['outside_zone'] : [],
          },
          'punch',
        );
        if (att.checkOutUtc) {
          ctx.monitoring.appendEvent(
            {
              companyId: company.id,
              employeeId: att.employeeId,
              employeeName: att.employeeName,
              department: emp?.department || 'Operations',
              workSiteId: att.workSiteId,
              workSiteName: att.workSiteName,
              type: 'check_out',
              occurredAtUtc: att.checkOutUtc,
            },
            'punch',
          );
        }
      }
    }
  }
}
