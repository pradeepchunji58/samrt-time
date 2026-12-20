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
import { RedisRealtimePublisher, ResilientCacheService, type RedisCallLog } from './modules/cache.ts';
import { ConnectionHealthMonitor } from './modules/connection-health.ts';
import type { ServerConfigStore } from './server-config.ts';
import { MobileStore } from './modules/mobile.ts';
import { ResilientImageProcessor, type ImageProcessor } from './modules/photo-pipeline.ts';
import { buildBuiltinMigrations, MigrationRunner, type MigrationDefinition } from './modules/migrations.ts';
import { BackupManager, LocalBackupStorage } from './modules/backup.ts';
import { UpdateManager } from './modules/updates.ts';
import { DocumentVaultService } from './modules/document-vault.ts';
import { ReportingStore } from './modules/reporting-store.ts';
import {
  computeBookValue,
  defaultAssetCategoriesSeed,
  defaultAssetConfig,
  generateQrToken,
  newAssetId,
  type AssetRecord,
  type Contractor,
  type ProjectLocation,
} from './modules/assets.ts';
import { seedTdcRakProjectData } from './modules/tdc_rak_seed.ts';

export interface LoginDiagnosticEntry {
  timestampUtc: string;
  companyCode: string;
  outcome: 'success' | 'failed' | 'blocked' | 'rate_limited' | 'error';
  totalMs: number;
  rateLimitMs: number;
  companyLookupMs: number;
  userQueryMs: number;
  passwordCheckMs: number;
  onboardingCheckMs: number;
  sessionCreateMs: number;
  auditWriteMs: number;
  sessionBackend: 'redis' | 'database_fallback' | 'none';
  redisCalls: RedisCallLog[];
  note?: string;
}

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
  documentVault: DocumentVaultService;
  cache: ResilientCacheService;
  realtimePublisher: RedisRealtimePublisher;
  healthMonitor: ConnectionHealthMonitor;
  reportingStore: ReportingStore;
  serverConfig?: ServerConfigStore;
  recordLoginDiagnostic: (entry: LoginDiagnosticEntry) => void;
  getLoginDiagnostics: () => LoginDiagnosticEntry[];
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
    serverConfig?: ServerConfigStore;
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
  const redisCfg = options?.serverConfig?.getDecryptedRedisConfig() ?? null;
  const cache = new ResilientCacheService(redisCfg);
  const realtimePublisher = new RedisRealtimePublisher(redisCfg);
  sessions.setBackingStores({ cache, getStore });
  const monitoring = new MonitoringStore(realtimePublisher);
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
    encryptionKey: options?.backupEncryptionKey ?? process.env.BACKUP_ENCRYPTION_KEY ?? process.env.ENCRYPTION_KEY,
  });
  const updates = new UpdateManager({
    getStore,
    runner: migrations,
    backupManager: backups,
    fileStorage,
    serverConfig: options?.serverConfig,
    publicKeyPem: options?.releasePublicKeyPem,
    stagingDir: options?.stagingDir,
  });
  const healthMonitor = new ConnectionHealthMonitor({
    getStore,
    cache,
    migrations,
    serverConfig: options?.serverConfig,
  });
  const reportingStore = new ReportingStore({
    getStore,
    getEnabled: () => options?.serverConfig?.getDuckDbConfig().useFastReportingStore ?? true,
    getSyncIntervalSeconds: () => options?.serverConfig?.getDuckDbConfig().reportingSyncIntervalSeconds ?? 180,
    getMaxStalenessSeconds: () => options?.serverConfig?.getDuckDbConfig().reportingMaxStalenessSeconds ?? 600,
    memoryLimit: options?.serverConfig?.getDuckDbConfig().memoryLimit,
    threads: options?.serverConfig?.getDuckDbConfig().threads,
    tempDir: options?.serverConfig?.getDuckDbConfig().tempDir,
  });
  const loginDiagnostics: LoginDiagnosticEntry[] = [];
  const ctx: AppContext = {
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
    documentVault: undefined as unknown as DocumentVaultService,
    cache,
    realtimePublisher,
    healthMonitor,
    reportingStore,
    serverConfig: options?.serverConfig,
    recordLoginDiagnostic(entry: LoginDiagnosticEntry) {
      loginDiagnostics.unshift(entry);
      if (loginDiagnostics.length > 50) {
        loginDiagnostics.length = 50;
      }
    },
    getLoginDiagnostics() {
      return [...loginDiagnostics];
    },
  };
  ctx.documentVault = new DocumentVaultService({
    getStore,
    localFileStorage: () => ctx.fileStorage,
  });

  return ctx;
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

    // Seed sample Assets module data on primary demo company when empty
    if (company.isDemo || company.slug === 'demo') {
      const existingAssets = await store.listAssets(company.id);
      if (existingAssets.length === 0) {
        const nowIso = new Date().toISOString();
        const cfg = (await store.getAssetConfig(company.id)) ?? defaultAssetConfig(company.id);
        cfg.nextTagSeq = Math.max(cfg.nextTagSeq, 5);
        cfg.nextHandoverSeq = Math.max(cfg.nextHandoverSeq, 2);
        await store.saveAssetConfig(cfg);

        const existingCats = await store.listAssetCategories(company.id);
        const cats = existingCats.length > 0 ? existingCats : defaultAssetCategoriesSeed(company.id);
        if (existingCats.length === 0) {
          for (const cat of cats) await store.upsertAssetCategory(cat);
        }

        const existingLocs = await store.listProjectLocations(company.id);
        const locs: ProjectLocation[] = [...existingLocs];
        if (existingLocs.length === 0 && sites.length > 0) {
          for (const ws of sites) {
            const locSite: ProjectLocation = {
              id: newAssetId('loc'),
              companyId: company.id,
              projectId: ws.id,
              type: 'site',
              name: `${ws.name} Main Site`,
              nameAr: `${ws.nameAr || ws.name} - الموقع الرئيسي`,
              code: `${ws.code || 'SITE'}-MAIN`,
              address: ws.address || 'Project main site gate',
              active: true,
              createdAtUtc: nowIso,
              updatedAtUtc: nowIso,
            };
            const locCamp: ProjectLocation = {
              id: newAssetId('loc'),
              companyId: company.id,
              projectId: ws.id,
              type: 'camp',
              name: `${ws.name} Accommodation Camp`,
              nameAr: `${ws.nameAr || ws.name} - سكن العاملين`,
              code: `${ws.code || 'SITE'}-CAMP`,
              address: 'Camp sector B',
              active: true,
              createdAtUtc: nowIso,
              updatedAtUtc: nowIso,
            };
            await store.upsertProjectLocation(locSite);
            await store.upsertProjectLocation(locCamp);
            locs.push(locSite, locCamp);
          }
        }

        const existingContractors = await store.listContractors(company.id);
        let contractorId = existingContractors[0]?.id;
        let contractorName = existingContractors[0]?.companyName;
        if (existingContractors.length === 0) {
          const c1: Contractor = {
            id: newAssetId('ctr'),
            companyId: company.id,
            companyName: 'Al-Futtaim MEP Contracting',
            contactPerson: 'Eng. Tariq Mansour',
            phone: '+966504448899',
            contractNumber: 'CNT-MEP-2026-01',
            notes: 'MEP subcontractor site crew',
            active: true,
            createdAtUtc: nowIso,
            updatedAtUtc: nowIso,
          };
          const c2: Contractor = {
            id: newAssetId('ctr'),
            companyId: company.id,
            companyName: 'Sahara Telecom Subcontract',
            contactPerson: 'Khalid Al-Qahtani',
            phone: '+966552211334',
            contractNumber: 'CNT-TEL-2026-04',
            notes: 'Fiber & network installation partner',
            active: true,
            createdAtUtc: nowIso,
            updatedAtUtc: nowIso,
          };
          await store.upsertContractor(c1);
          await store.upsertContractor(c2);
          contractorId = c1.id;
          contractorName = c1.companyName;
        }

        const emps = await store.listEmployees(company.id, '', '');
        const primaryEmp = emps.find((e) => e.role !== 'SuperAdmin' && e.employeeType !== 'Contractor') ?? emps[0];
        const primarySite = sites[0];
        const primaryLoc = locs.find((l) => l.projectId === primarySite?.id);
        const catLaptop = cats.find((c) => c.key === 'LAP') ?? cats[0];
        const catMonitor = cats.find((c) => c.key === 'MON') ?? cats[0];
        const catRouter = cats.find((c) => c.key === 'RTR') ?? cats[0];
        const catPhone = cats.find((c) => c.key === 'PHN') ?? cats[0];
        const soonDate = new Date(Date.now() + 18 * 86400_000).toISOString().slice(0, 10);
        const yearAgo = new Date(Date.now() - 365 * 86400_000).toISOString().slice(0, 10);
        const nextYear = new Date(Date.now() + 365 * 86400_000).toISOString().slice(0, 10);
        const compCode = company.code || 'DEMO';

        const laptopCustodyId = primaryEmp ? newAssetId('cus') : undefined;
        const assetLaptop: AssetRecord = {
          id: newAssetId('ast'),
          companyId: company.id,
          tag: `${compCode}-LAP-2026-0001`,
          description: 'Dell Latitude 5440 Engineering Workstation',
          categoryId: catLaptop.id,
          categoryKey: catLaptop.key,
          categoryName: catLaptop.nameEn,
          assetClass: 'Movable',
          brand: 'Dell',
          model: 'Latitude 5440',
          serialNumber: 'DL-5440-99102',
          oemSerialNumber: 'OEM-DL-7781',
          specifications: {
            processor: 'Intel Core i7-1365U',
            ram: '32 GB',
            storage: '1 TB NVMe',
            os: 'Windows 11 Pro',
            custom: {},
          },
          condition: 'Good',
          status: primaryEmp ? 'Deployed' : 'In store',
          purchaseDate: yearAgo,
          purchaseValue: 5400,
          additionalCost: 350,
          currentBookValue: computeBookValue({
            purchaseDate: yearAgo,
            purchaseValue: 5400,
            additionalCost: 350,
            usefulLifeMonths: catLaptop.usefulLifeMonths,
            salvageValuePct: cfg.salvageValuePct,
          }),
          vendor: 'Jarir Business Solutions',
          invoiceNumber: 'INV-2026-8812',
          oracleRef: 'ORA-FA-10421',
          warrantyStart: yearAgo,
          warrantyExpiry: soonDate,
          projectId: primarySite?.id || '',
          locationId: primaryLoc?.id || '',
          notes: 'Primary CAD & attendance management laptop',
          qrToken: generateQrToken(),
          qrDisabled: false,
          qrScanCount: 0,
          hasCustodyHistory: Boolean(primaryEmp),
          ...(laptopCustodyId ? { activeCustodyId: laptopCustodyId } : {}),
          createdBy: 'system',
          createdByName: 'System Seed',
          createdAtUtc: nowIso,
          updatedBy: 'system',
          updatedByName: 'System Seed',
          updatedAtUtc: nowIso,
        };
        const assetMonitor: AssetRecord = {
          id: newAssetId('ast'),
          companyId: company.id,
          tag: `${compCode}-MON-2026-0002`,
          description: 'Dell UltraSharp 27" 4K Display',
          categoryId: catMonitor.id,
          categoryKey: catMonitor.key,
          categoryName: catMonitor.nameEn,
          assetClass: 'Movable',
          brand: 'Dell',
          model: 'U2723QE',
          serialNumber: 'MON-2723-4421',
          oemSerialNumber: '',
          specifications: { custom: { size: '27 inch', resolution: '3840x2160' } },
          condition: 'Good',
          status: 'In store',
          purchaseDate: yearAgo,
          purchaseValue: 2200,
          additionalCost: 0,
          currentBookValue: computeBookValue({
            purchaseDate: yearAgo,
            purchaseValue: 2200,
            additionalCost: 0,
            usefulLifeMonths: catMonitor.usefulLifeMonths,
            salvageValuePct: cfg.salvageValuePct,
          }),
          vendor: 'Jarir Business Solutions',
          invoiceNumber: 'INV-2026-8813',
          oracleRef: 'ORA-FA-10422',
          warrantyStart: yearAgo,
          warrantyExpiry: nextYear,
          projectId: primarySite?.id || '',
          locationId: '',
          notes: 'Ready in central IT store',
          qrToken: generateQrToken(),
          qrDisabled: false,
          qrScanCount: 0,
          hasCustodyHistory: false,
          createdBy: 'system',
          createdByName: 'System Seed',
          createdAtUtc: nowIso,
          updatedBy: 'system',
          updatedByName: 'System Seed',
          updatedAtUtc: nowIso,
        };
        const assetRouter: AssetRecord = {
          id: newAssetId('ast'),
          companyId: company.id,
          tag: `${compCode}-RTR-2026-0003`,
          description: 'Cisco Catalyst Cellular Site Router',
          categoryId: catRouter.id,
          categoryKey: catRouter.key,
          categoryName: catRouter.nameEn,
          assetClass: 'Fixed',
          brand: 'Cisco',
          model: 'IR1101',
          serialNumber: 'CSC-1101-3310',
          oemSerialNumber: '',
          specifications: { custom: { macAddress: '00:1B:44:11:3A:B7', firmware: 'IOS XE 17.9' } },
          condition: 'Fair',
          status: 'Under repair',
          purchaseDate: yearAgo,
          purchaseValue: 6800,
          additionalCost: 480,
          currentBookValue: computeBookValue({
            purchaseDate: yearAgo,
            purchaseValue: 6800,
            additionalCost: 480,
            usefulLifeMonths: catRouter.usefulLifeMonths,
            salvageValuePct: cfg.salvageValuePct,
          }),
          vendor: 'STC Enterprise',
          invoiceNumber: '',
          oracleRef: 'ORA-FA-10429',
          warrantyStart: yearAgo,
          warrantyExpiry: nextYear,
          projectId: primarySite?.id || '',
          locationId: primaryLoc?.id || '',
          notes: 'Antenna SMA module replacement in progress',
          qrToken: generateQrToken(),
          qrDisabled: false,
          qrScanCount: 0,
          hasCustodyHistory: true,
          createdBy: 'system',
          createdByName: 'System Seed',
          createdAtUtc: nowIso,
          updatedBy: 'system',
          updatedByName: 'System Seed',
          updatedAtUtc: nowIso,
        };
        const assetPhone: AssetRecord = {
          id: newAssetId('ast'),
          companyId: company.id,
          tag: `${compCode}-PHN-2026-0004`,
          description: 'Samsung Galaxy Tab Active4 Pro Field Rugged',
          categoryId: catPhone.id,
          categoryKey: catPhone.key,
          categoryName: catPhone.nameEn,
          assetClass: 'Movable',
          brand: 'Samsung',
          model: 'SM-T636B',
          serialNumber: 'SAM-TAB-7721',
          oemSerialNumber: '',
          specifications: { storage: '128 GB', os: 'Android 14', custom: {} },
          condition: 'Good',
          status: 'In store',
          purchaseDate: yearAgo,
          purchaseValue: 2950,
          additionalCost: 0,
          currentBookValue: computeBookValue({
            purchaseDate: yearAgo,
            purchaseValue: 2950,
            additionalCost: 0,
            usefulLifeMonths: catPhone.usefulLifeMonths,
            salvageValuePct: cfg.salvageValuePct,
          }),
          vendor: 'Extra Corporate',
          invoiceNumber: 'INV-2026-9001',
          oracleRef: '',
          warrantyStart: yearAgo,
          warrantyExpiry: nextYear,
          projectId: primarySite?.id || '',
          locationId: '',
          notes: 'Site attendance kiosk & QR audit scanner unit',
          qrToken: generateQrToken(),
          qrDisabled: false,
          qrScanCount: 0,
          hasCustodyHistory: false,
          createdBy: 'system',
          createdByName: 'System Seed',
          createdAtUtc: nowIso,
          updatedBy: 'system',
          updatedByName: 'System Seed',
          updatedAtUtc: nowIso,
        };

        for (const ast of [assetLaptop, assetMonitor, assetRouter, assetPhone]) {
          await store.upsertAsset(ast);
          await store.appendAssetStatusHistory({
            id: newAssetId('sh'),
            companyId: company.id,
            assetId: ast.id,
            fromStatus: '',
            toStatus: ast.status,
            toCondition: ast.condition,
            reason: 'Initial asset register entry',
            changedBy: 'system',
            changedByName: 'System Seed',
            changedAtUtc: nowIso,
          });
          await store.appendAssetActivity({
            id: newAssetId('act'),
            companyId: company.id,
            assetId: ast.id,
            assetTag: ast.tag,
            action: 'asset.created',
            summary: `Registered ${ast.tag} (${ast.brand} ${ast.model})`,
            actorUserId: 'system',
            actorName: 'System Seed',
            actorRole: 'SuperAdmin',
            createdAtUtc: nowIso,
          });
        }

        if (primaryEmp && laptopCustodyId) {
          await store.upsertAssetCustody({
            id: laptopCustodyId,
            companyId: company.id,
            assetId: assetLaptop.id,
            assetTag: assetLaptop.tag,
            handoverNumber: `HO-${yearAgo.slice(0, 4)}-${yearAgo.slice(5, 7)}-0001`,
            status: 'active',
            primaryEmployeeId: primaryEmp.id,
            primaryEmployeeName: primaryEmp.fullName,
            primaryEmployeeCode: primaryEmp.employeeCode,
            primaryEmployeeType: 'TDC',
            ...(contractorId
              ? {
                  secondaryEmployeeType: 'Contractor' as const,
                  secondaryContractorId: contractorId,
                  secondaryContractorName: contractorName,
                }
              : {}),
            projectId: primarySite?.id || '',
            projectName: primarySite?.name || 'Main Site',
            locationId: primaryLoc?.id,
            locationName: primaryLoc?.name,
            deployDate: nowIso.slice(0, 10),
            accessories: 'Charger, Carrying Bag, Wireless Mouse',
            note: 'Initial engineering workstation handover',
            createdBy: 'system',
            createdByName: 'System Seed',
            createdAtUtc: nowIso,
            updatedAtUtc: nowIso,
          });
        }

        await store.upsertAssetService({
          id: newAssetId('srv'),
          companyId: company.id,
          assetId: assetRouter.id,
          assetTag: assetRouter.tag,
          serviceDate: nowIso.slice(0, 10),
          serviceType: 'repair',
          vendor: 'Cisco Authorized Service Center',
          summary: 'Intermittent 5G antenna signal drop at remote gate',
          notes: 'Replaced high-gain external SMA antenna assembly',
          laborCost: 280,
          spareParts: [{ name: '5G MIMO External Antenna', qty: 1, unitCost: 200, totalCost: 200 }],
          totalCost: 480,
          createdBy: 'system',
          createdByName: 'System Seed',
          createdAtUtc: nowIso,
        });
      }
    }
  }

  await seedTdcRakProjectData(ctx);
}
