import fs from 'node:fs';
import path from 'node:path';
import { FieldCipher, hashPassword, uuidv7 } from './crypto.ts';
import { BASELINE_SCHEMA_VERSION, defaultFeatureFlagsMap } from './version.ts';

export type Role =
  | 'SuperAdmin'
  | 'CompanyAdmin'
  | 'ProjectAdmin'
  | 'ProjectManager'
  | 'HR'
  | 'Manager'
  | 'Employee';
export type ThemePreference = 'light' | 'dark' | 'system';

export const DEFAULT_APP_NAME = 'Workspace';
export const DEFAULT_WORK_SITE_LABEL = 'Project';
export const DEMO_COMPANY_CODE = 'DEMO';
export const COMPANY_CODE_RE = /^[A-Z]{4,5}$/;

export function normalizeCompanyCode(raw: string): string {
  return (raw || '').trim().toUpperCase();
}

export function isValidCompanyCode(raw: string, allowSeededCode?: string): boolean {
  const norm = normalizeCompanyCode(raw);
  if (!norm) return false;
  if (allowSeededCode && norm === allowSeededCode.trim().toUpperCase()) return true;
  return COMPANY_CODE_RE.test(norm);
}

export interface ShiftConfig {
  startLocal: string;
  endLocal: string;
  graceMinutes: number;
}

export interface SignInPolicy {
  allowEmail: boolean;
  allowEmployeeId: boolean;
  minPasswordLength: number;
  requireUppercase: boolean;
  requireNumber: boolean;
  sessionTimeoutMinutes: number;
  ssoStatus: 'coming_soon';
}

export interface EmailSettings {
  enabled: boolean;
  provider: string;
  host: string;
  port: number;
  username: string;
  fromEmail: string;
  useTls: boolean;
  hasPassword: boolean;
}

export interface OnboardingSectionConfig {
  photo: boolean;
  namesEnAr: boolean;
  personalDetails: boolean;
  emergencyContact: boolean;
  jobDetails: boolean;
  idDocument: boolean;
  customFields: boolean;
}

export interface OnboardingConfig {
  employeeIdFormat: string;
  sections: OnboardingSectionConfig;
  customFieldDefinitions: Array<{ key: string; label: string; required: boolean }>;
}

export interface PhotoSettings {
  chinCropRatio: number;
  chinCropRationale: string;
  maxUploadBytes: number;
  outputWidth: number;
  outputHeight: number;
  requireHrApproval: boolean;
  consentLine: string;
}

export interface AttendanceWorkflowConfig {
  approvalStages: 1 | 2;
  fieldActivityApprover: 'ProjectManager' | 'ProjectAdmin' | 'HR';
}

export function defaultPhotoSettings(): PhotoSettings {
  return {
    chinCropRatio: 0.7,
    chinCropRationale:
      'Derived from ~15 cm of upper-chest clearance below the chin divided by ~21.5 cm average adult head height (15 / 21.5 = 0.70), framing head, neck, shoulders, and upper chest at 4:5 (600x750 px).',
    maxUploadBytes: 2 * 1024 * 1024,
    outputWidth: 600,
    outputHeight: 750,
    requireHrApproval: false,
    consentLine:
      'Your photo is used only for employee profiles, attendance cards, and team directories — never for facial recognition.',
  };
}

export function defaultAttendanceWorkflow(): AttendanceWorkflowConfig {
  return {
    approvalStages: 2,
    fieldActivityApprover: 'ProjectManager',
  };
}

export interface Company {
  id: string;
  name: string;
  nameAr?: string;
  slug: string;
  code?: string;
  appName?: string;
  workSiteLabel?: string;
  isDemo?: boolean;
  dedicatedDbConfigured?: boolean;
  dedicatedDbConfigRef?: string;
  registrationNumber?: string;
  address?: string;
  contactEmail?: string;
  contactPhone?: string;
  logoDataUrl?: string;
  logoFileId?: string;
  logoVersion?: number;
  logoUrl?: string;
  defaultTimezone: string;
  defaultLanguage: 'en' | 'ar';
  weekendDays: string[];
  retentionDays: number;
  locationRetentionDays?: number;
  enabledModules: string[];
  departments: string[];
  defaultShift: ShiftConfig;
  signInPolicy: SignInPolicy;
  emailSettings: EmailSettings;
  onboardingConfig?: OnboardingConfig;
  photoSettings?: PhotoSettings;
  attendanceWorkflow?: AttendanceWorkflowConfig;
  featureFlags?: Record<string, boolean>;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export type SchemaMigrationStatus = 'pending' | 'running' | 'completed' | 'failed' | 'rolled_back';

export interface SchemaMigrationRecord {
  id: string;
  version: string;
  name: string;
  checksum: string;
  status: SchemaMigrationStatus;
  startedAtUtc: string;
  finishedAtUtc?: string;
  durationMs?: number;
  executedBy: string;
  log: string[];
  cursorState?: string;
  processedCount?: number;
  totalCount?: number;
}

export interface SchemaLockRecord {
  lockId: string;
  ownerId: string;
  acquiredAtUtc: string;
  expiresAtUtc: string;
}

export interface SystemSchemaState {
  id: string;
  schemaVersion: string;
  codeVersionAtUpdate: string;
  lastUpdateAtUtc: string;
  maintenanceMode: boolean;
  maintenanceReason?: string;
  activeReleaseId?: string;
}

export interface SystemUpdateHistoryRecord {
  id: string;
  type: 'update' | 'rollback' | 'restore' | 'baseline' | 'feature_rollout';
  fromVersion: string;
  toVersion: string;
  status: 'started' | 'completed' | 'failed' | 'rolled_back';
  executedBy: string;
  startedAtUtc: string;
  finishedAtUtc?: string;
  durationMs?: number;
  preUpdateBackupId?: string;
  dryRunAffectedCount?: number;
  logs: string[];
  notes?: string;
}

export type ExportedCollectionMap = Record<string, Record<string, unknown>[]>;

export function withCompanyLogoUrl(c: Company): Company {
  const defaultPhotos = defaultPhotoSettings();
  const defaultWorkflow = defaultAttendanceWorkflow();
  const base: Company = {
    ...c,
    appName: c.appName || DEFAULT_APP_NAME,
    workSiteLabel: c.workSiteLabel || DEFAULT_WORK_SITE_LABEL,
    isDemo: Boolean(c.isDemo),
    dedicatedDbConfigured: Boolean(c.dedicatedDbConfigured),
    photoSettings: {
      ...defaultPhotos,
      ...(c.photoSettings ?? {}),
    },
    attendanceWorkflow: {
      ...defaultWorkflow,
      ...(c.attendanceWorkflow ?? {}),
    },
    featureFlags: defaultFeatureFlagsMap(c.featureFlags),
  };
  if (c.logoFileId) {
    const version = c.logoVersion || 1;
    return {
      ...base,
      logoUrl: `/api/v1/companies/${encodeURIComponent(c.id)}/logo?v=${version}`,
    };
  }
  if (c.logoDataUrl) {
    return {
      ...base,
      logoUrl: c.logoDataUrl,
    };
  }
  return {
    ...base,
    logoUrl: undefined,
  };
}

export function sanitizeCompanyForClient(c: Company): Company {
  const enriched = withCompanyLogoUrl(c);
  const { dedicatedDbConfigRef: _omitted, ...safe } = enriched;
  return safe;
}

export interface User {
  id: string;
  companyId: string;
  email: string;
  employeeCode?: string;
  fullName: string;
  passwordHash: string;
  role: Role;
  assignedProjectIds?: string[];
  active: boolean;
  mustChangePassword?: boolean;
  themePreference?: ThemePreference;
  languagePreference?: 'en' | 'ar';
  createdAtUtc: string;
}

export interface RefreshTokenRecord {
  id: string;
  familyId: string;
  userId: string;
  companyId: string;
  tokenHash: string;
  expiresAtMs: number;
  revokedAtUtc: string | null;
}

export interface WorkSite {
  id: string;
  companyId: string;
  code?: string;
  name: string;
  nameAr?: string;
  address?: string;
  department?: string;
  siteType: 'office' | 'remote_area';
  timezone: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  verificationMode: 'geofence' | 'remote_reason' | 'supervisor_approval';
  webPunchPolicy?: 'allow' | 'allow_network_only' | 'require_mobile_app';
  allowedNetworkCidrs?: string[];
  defaultShiftId?: string;
  shiftStartLocal: string;
  shiftEndLocal: string;
  weekendDaysOverride?: string[];
  managerId?: string;
  managerName?: string;
  contactPhone?: string;
  notes?: string;
  active: boolean;
  createdAtUtc: string;
  updatedAtUtc?: string;
}

export type EmployeePhotoStatus = 'none' | 'approved' | 'pending_hr' | 'needs_review' | 'rejected';

export interface EmployeeRecord {
  id: string;
  companyId: string;
  userId: string;
  employeeCode?: string;
  fullName: string;
  fullNameAr?: string;
  email: string;
  role: Role;
  assignedProjectIds?: string[];
  department: string;
  jobTitle?: string;
  photoFileId?: string;
  originalPhotoFileId?: string;
  processedPhotoFileId?: string;
  pendingPhotoFileId?: string;
  photoStatus?: EmployeePhotoStatus;
  photoReviewComment?: string;
  photoConsentAcceptedAtUtc?: string;
  photoUpdatedAtUtc?: string;
  photoChinCropRatio?: number;
  photoProcessorName?: string;
  workSiteId: string;
  managerId?: string;
  joiningDate?: string;
  shiftId?: string;
  geofenceZoneId?: string;
  nationalIdEncrypted: string;
  nationalIdHash: string;
  nationalIdMasked: string;
  mobileEncrypted: string;
  mobileHash: string;
  mobileMasked: string;
  consentRecordedAtUtc: string;
  consentVersion: string;
  retentionUntilUtc: string;
  active: boolean;
  createdAtUtc: string;
}

export interface WizardWorkSiteDraft {
  name: string;
  siteType: 'office' | 'remote_area';
  timezone: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  verificationMode: 'geofence' | 'remote_reason' | 'supervisor_approval';
}

export interface WizardDraftPayload {
  currentStep: number;
  database: {
    adapter: 'memory' | 'mongo' | 'mysql';
    mongoUri?: string;
    mongoDb: string;
    hasUri?: boolean;
    uriMasked?: string;
    mysqlHost?: string;
    mysqlPort?: number;
    mysqlDatabase?: string;
    mysqlUser?: string;
    mysqlPassword?: string;
    mysqlHasPassword?: boolean;
  };
  admin: {
    fullName: string;
    email: string;
    password?: string;
  };
  company: {
    name: string;
    slug: string;
    code?: string;
    appName?: string;
    workSiteLabel?: string;
    logoDataUrl?: string;
    defaultTimezone: string;
    defaultLanguage: 'en' | 'ar';
    weekendDays: string[];
    retentionDays: number;
  };
  enabledModules: string[];
  workSites: WizardWorkSiteDraft[];
  departments: string[];
  defaultShift: ShiftConfig;
  signInPolicy: SignInPolicy;
  email: EmailSettings & { password?: string };
  seedSampleWorkspace: boolean;
}

export const ALL_DEFAULT_MODULES = [
  'companies',
  'auth',
  'invitations',
  'worksites',
  'employees',
  'scheduling',
  'attendance',
  'geofence',
  'monitoring',
  'audit',
  'hello',
];

export function defaultOnboardingConfig(): OnboardingConfig {
  return {
    employeeIdFormat: 'EMP-{SEQ4}',
    sections: {
      photo: true,
      namesEnAr: true,
      personalDetails: true,
      emergencyContact: true,
      jobDetails: true,
      idDocument: true,
      customFields: true,
    },
    customFieldDefinitions: [
      { key: 'tshirtSize', label: 'PPE / Uniform Size', required: false },
      { key: 'drivingLicense', label: 'Field Driving Permit Number', required: false },
    ],
  };
}

export function defaultCompanyPolicies(): Pick<
  Company,
  | 'defaultLanguage'
  | 'departments'
  | 'defaultShift'
  | 'signInPolicy'
  | 'emailSettings'
  | 'onboardingConfig'
  | 'locationRetentionDays'
  | 'photoSettings'
  | 'attendanceWorkflow'
  | 'featureFlags'
> {
  return {
    defaultLanguage: 'en',
    departments: ['Operations', 'HR', 'Field Engineering', 'Field Maintenance'],
    defaultShift: { startLocal: '08:30', endLocal: '17:00', graceMinutes: 10 },
    signInPolicy: {
      allowEmail: true,
      allowEmployeeId: true,
      minPasswordLength: 10,
      requireUppercase: true,
      requireNumber: true,
      sessionTimeoutMinutes: 30,
      ssoStatus: 'coming_soon',
    },
    emailSettings: {
      enabled: false,
      provider: 'smtp',
      host: '',
      port: 587,
      username: '',
      fromEmail: '',
      useTls: true,
      hasPassword: false,
    },
    onboardingConfig: defaultOnboardingConfig(),
    locationRetentionDays: 30,
    photoSettings: defaultPhotoSettings(),
    attendanceWorkflow: defaultAttendanceWorkflow(),
    featureFlags: defaultFeatureFlagsMap(),
  };
}

export interface CheckedZoneSnapshot {
  id: string;
  name: string;
  shape: 'circle' | 'polygon';
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  verticesCount: number;
  outsidePolicy: 'block' | 'allow_and_flag' | 'require_reason_and_approval';
  maxAccuracyMeters: number;
}

export interface AttendanceRecord {
  id: string;
  companyId: string;
  employeeId: string;
  employeeName: string;
  workSiteId: string;
  workSiteName: string;
  siteTimezone: string;
  checkInUtc: string;
  checkOutUtc: string | null;
  mode: 'office_geofence' | 'remote_no_biometric';
  status: 'on_time' | 'late' | 'weekend_work' | 'checked_out';
  approvalStatus: 'auto_verified' | 'pending_review' | 'approved' | 'rejected';
  distanceMeters: number | null;
  checkedZoneId?: string | null;
  checkedZoneName?: string | null;
  checkedZoneSnapshot?: CheckedZoneSnapshot | null;
  remoteNote: string;
  workedMinutes: number;
  source?: 'web' | 'mobile' | 'manual' | 'biometric' | 'kiosk' | 'qr';
  fieldActivityId?: string;
  fieldActivityCategory?: 'Field visit' | 'Government office' | 'Client site' | 'Other';
  fieldActivityStatus?: 'pending' | 'approved' | 'rejected';
  checkInLatitude?: number;
  checkInLongitude?: number;
  checkInAccuracyMeters?: number;
  checkOutLatitude?: number;
  checkOutLongitude?: number;
  checkOutAccuracyMeters?: number;
  checkOutDistanceMeters?: number | null;
  checkOutInsideZone?: boolean;
  reviewedBy?: string;
  reviewedAtUtc?: string;
}

export interface AuditEntry {
  id: string;
  companyId: string;
  actorUserId: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  reason?: string;
  occurredAtUtc: string;
}

export interface HelloGreeting {
  id: string;
  companyId: string;
  message: string;
  createdBy: string;
  createdAtUtc: string;
}

export interface AuditQueryParams {
  companyId: string;
  action?: string;
  cursor?: string;
  limit: number;
}

export interface AuditPage {
  items: AuditEntry[];
  nextCursor?: string;
  hasMore: boolean;
}

export interface DataStore {
  readonly adapterName: 'memory' | 'mongo' | 'mysql';
  readonly databaseName: string;
  ping(): Promise<boolean>;
  close(): Promise<void>;

  countUsers(): Promise<number>;
  getUserById(userId: string): Promise<User | null>;
  findUserByEmail(email: string): Promise<User | null>;
  findUserByEmployeeCode(employeeCode: string): Promise<User | null>;
  findUserByCompanyIdentifier(companyId: string, identifier: string): Promise<User | null>;
  createUser(user: User): Promise<void>;
  updateUserPassword(userId: string, passwordHash: string, mustChangePassword: boolean): Promise<void>;
  updateUserThemePreference(userId: string, theme: ThemePreference): Promise<void>;
  updateUserLanguagePreference(userId: string, lang: 'en' | 'ar'): Promise<void>;

  saveRefreshToken(token: RefreshTokenRecord): Promise<void>;
  findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null>;
  revokeRefreshTokenById(id: string): Promise<void>;
  revokeRefreshFamily(familyId: string): Promise<void>;

  listCompanies(): Promise<Company[]>;
  getCompanyById(companyId: string): Promise<Company | null>;
  findCompanyBySlug(slug: string): Promise<Company | null>;
  findCompanyByCode(code: string): Promise<Company | null>;
  createCompany(company: Company): Promise<void>;
  updateCompany(company: Company): Promise<void>;

  listWorkSites(companyId: string): Promise<WorkSite[]>;
  getWorkSiteById(companyId: string, workSiteId: string): Promise<WorkSite | null>;
  createWorkSite(site: WorkSite): Promise<void>;
  updateWorkSite(site: WorkSite): Promise<void>;
  deleteWorkSite(companyId: string, workSiteId: string): Promise<boolean>;

  listEmployees(companyId: string, query: string, searchHash: string): Promise<EmployeeRecord[]>;
  hasDuplicateEmployee(companyId: string, nationalIdHash: string, email: string): Promise<boolean>;
  createEmployee(emp: EmployeeRecord): Promise<void>;
  updateEmployeeProfile(
    companyId: string,
    employeeId: string,
    patch: {
      fullName?: string;
      fullNameAr?: string;
      jobTitle?: string;
      photoFileId?: string;
      originalPhotoFileId?: string;
      processedPhotoFileId?: string;
      pendingPhotoFileId?: string;
      photoStatus?: EmployeePhotoStatus;
      photoReviewComment?: string;
      photoConsentAcceptedAtUtc?: string;
      photoUpdatedAtUtc?: string;
      photoChinCropRatio?: number;
      photoProcessorName?: string;
      department?: string;
      workSiteId?: string;
      role?: Role;
      assignedProjectIds?: string[];
    },
  ): Promise<EmployeeRecord | null>;

  listAttendance(companyId: string, employeeIdFilter?: string): Promise<AttendanceRecord[]>;
  findOpenAttendance(companyId: string, employeeId: string): Promise<AttendanceRecord | null>;
  getAttendanceById(companyId: string, recordId: string): Promise<AttendanceRecord | null>;
  createAttendance(rec: AttendanceRecord): Promise<void>;
  updateAttendance(rec: AttendanceRecord): Promise<void>;

  appendAudit(entry: Omit<AuditEntry, 'id' | 'occurredAtUtc'>): Promise<void>;
  queryAudit(params: AuditQueryParams): Promise<AuditPage>;

  listHello(companyId: string): Promise<HelloGreeting[]>;
  createHello(greeting: HelloGreeting): Promise<void>;

  getWizardDraft(key: string): Promise<WizardDraftPayload | null>;
  saveWizardDraft(key: string, payload: WizardDraftPayload): Promise<void>;

  listSchemaMigrations(): Promise<SchemaMigrationRecord[]>;
  upsertSchemaMigration(rec: SchemaMigrationRecord): Promise<void>;
  acquireMigrationLock(lockId: string, ownerId: string, ttlMs: number): Promise<boolean>;
  releaseMigrationLock(lockId: string, ownerId: string): Promise<void>;
  getSystemSchemaState(): Promise<SystemSchemaState | null>;
  saveSystemSchemaState(state: SystemSchemaState): Promise<void>;
  listSystemUpdateHistory(): Promise<SystemUpdateHistoryRecord[]>;
  appendSystemUpdateHistory(rec: SystemUpdateHistoryRecord): Promise<void>;
  countCollections(): Promise<Record<string, number>>;
  exportAllCollections(companyIdFilter?: string): Promise<ExportedCollectionMap>;
  importCollectionRecords(
    collectionName: string,
    records: Record<string, unknown>[],
    opts?: { mode?: 'replace' | 'merge'; companyIdFilter?: string },
  ): Promise<number>;
  clearCollections(opts?: { companyIdFilter?: string }): Promise<void>;
}

export interface ModuleDescriptor {
  id: string;
  name: string;
  dependencies: string[];
  permissions: { code: string; description: string }[];
  menuEntries: {
    id: string;
    labelEn: string;
    labelAr: string;
    path: string;
    permission: string;
    order: number;
  }[];
}

export const REGISTERED_MODULES: ModuleDescriptor[] = [
  {
    id: 'companies',
    name: 'Companies & Tenant Settings',
    dependencies: [],
    permissions: [
      { code: 'companies:read', description: 'View company configuration' },
      { code: 'companies:settings', description: 'Update company timezone, weekend, retention, and modules' },
    ],
    menuEntries: [
      { id: 'company-settings', labelEn: 'Company profile', labelAr: 'ملف الشركة', path: '/settings', permission: 'companies:settings', order: 90 },
    ],
  },
  {
    id: 'auth',
    name: 'Identity & Server-Side Sessions',
    dependencies: ['companies'],
    permissions: [
      { code: 'auth:session', description: 'Manage own server-side sessions and devices' },
      { code: 'auth:reset_password', description: 'Issue temporary password resets for employees' },
    ],
    menuEntries: [],
  },
  {
    id: 'invitations',
    name: 'Invitations & Employee Onboarding',
    dependencies: ['companies', 'auth'],
    permissions: [
      { code: 'invitations:read', description: 'View invitation allowlist and onboarding queue' },
      { code: 'invitations:write', description: 'Create/import invitations, issue activation codes, and review onboarding' },
    ],
    menuEntries: [
      { id: 'invitations', labelEn: 'Onboarding & Invites', labelAr: 'الدعوات والتهيئة', path: '/invitations', permission: 'invitations:read', order: 55 },
    ],
  },
  {
    id: 'worksites',
    name: 'Work Sites',
    dependencies: ['companies'],
    permissions: [
      { code: 'worksites:read', description: 'View office and remote-area work sites' },
      { code: 'worksites:write', description: 'Create and configure work sites' },
    ],
    menuEntries: [
      { id: 'worksites', labelEn: 'Work sites', labelAr: 'مواقع العمل', path: '/worksites', permission: 'worksites:read', order: 60 },
    ],
  },
  {
    id: 'employees',
    name: 'Employees & Encrypted PII',
    dependencies: ['companies', 'worksites'],
    permissions: [
      { code: 'employees:read', description: 'View and search employee directory' },
      { code: 'employees:write', description: 'Onboard employees with encrypted PII and consent' },
    ],
    menuEntries: [
      { id: 'employees', labelEn: 'Employees', labelAr: 'الموظفون', path: '/employees', permission: 'employees:read', order: 50 },
    ],
  },
  {
    id: 'scheduling',
    name: 'Scheduling, Roster & Ramadan Rules',
    dependencies: ['companies', 'employees'],
    permissions: [
      { code: 'scheduling:read', description: 'View shifts, roster calendar, holidays, and Ramadan schedules' },
      { code: 'scheduling:write', description: 'Create shifts, assign schedules, publish rosters, and approve swaps' },
    ],
    menuEntries: [
      { id: 'scheduling', labelEn: 'Scheduling', labelAr: 'الجداول والورديات', path: '/scheduling', permission: 'scheduling:read', order: 35 },
    ],
  },
  {
    id: 'attendance',
    name: 'Attendance & Rules Engine',
    dependencies: ['companies', 'worksites', 'employees'],
    permissions: [
      { code: 'attendance:read', description: 'View attendance punches and daily timeline' },
      { code: 'attendance:checkin', description: 'Check in, break, and check out' },
      { code: 'attendance:review', description: 'Approve/reject punches, lock payroll months, and run auto-close' },
      { code: 'attendance:approve_stage1', description: 'Stage 1 project daily attendance approval and bulk verification' },
      { code: 'attendance:approve_stage2', description: 'Stage 2 project manager period approval, return, and field activity decisions' },
    ],
    menuEntries: [
      { id: 'dashboard', labelEn: 'Overview', labelAr: 'نظرة عامة', path: '/', permission: 'attendance:read', order: 10 },
      { id: 'attendance', labelEn: 'Attendance Log', labelAr: 'سجل الحضور', path: '/attendance', permission: 'attendance:read', order: 25 },
    ],
  },
  {
    id: 'geofence',
    name: 'Geofences & Risk Verification',
    dependencies: ['companies', 'worksites'],
    permissions: [
      { code: 'geofence:read', description: 'View circle/polygon geofence zones' },
      { code: 'geofence:write', description: 'Create, edit, and assign geofence zones' },
    ],
    menuEntries: [
      { id: 'geofence', labelEn: 'Geofence zones', labelAr: 'النطاقات الجغرافية', path: '/geofence', permission: 'geofence:read', order: 40 },
    ],
  },
  {
    id: 'monitoring',
    name: 'Live Monitoring & Roll-Call',
    dependencies: ['companies', 'attendance'],
    permissions: [
      { code: 'monitoring:read', description: 'View live monitoring dashboard, SSE stream, and roll-call' },
      { code: 'monitoring:heartbeat', description: 'Submit active-shift mobile location heartbeats' },
    ],
    menuEntries: [
      { id: 'monitoring', labelEn: 'Live Monitor', labelAr: 'المراقبة الحية', path: '/monitoring', permission: 'monitoring:read', order: 15 },
    ],
  },
  {
    id: 'audit',
    name: 'Audit Trail',
    dependencies: ['companies'],
    permissions: [{ code: 'audit:read', description: 'View redacted audit logs' }],
    menuEntries: [
      { id: 'audit', labelEn: 'Audit Log', labelAr: 'سجل التدقيق', path: '/audit', permission: 'audit:read', order: 80 },
    ],
  },
  {
    id: 'hello',
    name: 'Hello Sample Module',
    dependencies: ['companies'],
    permissions: [
      { code: 'hello:read', description: 'Read sample hello greetings' },
      { code: 'hello:write', description: 'Send sample hello ping' },
    ],
    menuEntries: [
      { id: 'hello', labelEn: 'Hello Sample', labelAr: 'وحدة مرحبا', path: '/hello', permission: 'hello:read', order: 95 },
    ],
  },
  {
    id: 'system',
    name: 'System Updates, Migrations & Backups',
    dependencies: [],
    permissions: [
      { code: 'system:updates', description: 'Manage platform versions, migrations, encrypted backups, and updates (SuperAdmin only)' },
    ],
    menuEntries: [
      { id: 'system-updates', labelEn: 'System Updates', labelAr: 'تحديثات النظام', path: '/system/updates', permission: 'system:updates', order: 99 },
    ],
  },
];

export function collectAllPermissions(modules: ModuleDescriptor[] = REGISTERED_MODULES): { code: string; moduleId: string; description: string }[] {
  const seen = new Set<string>();
  const out: { code: string; moduleId: string; description: string }[] = [];
  for (const mod of modules) {
    for (const perm of mod.permissions) {
      if (!seen.has(perm.code)) {
        seen.add(perm.code);
        out.push({ code: perm.code, moduleId: mod.id, description: perm.description });
      }
    }
  }
  return out;
}

export function rolePermissions(role: Role): string[] {
  const allCodes = collectAllPermissions().map((p) => p.code);
  switch (role) {
    case 'SuperAdmin':
      return ['*'];
    case 'CompanyAdmin':
      return allCodes.filter((c) => c !== 'system:updates');
    case 'ProjectAdmin':
      return [
        'companies:read',
        'auth:session',
        'invitations:read',
        'worksites:read',
        'worksites:write',
        'employees:read',
        'scheduling:read',
        'scheduling:write',
        'attendance:read',
        'attendance:checkin',
        'attendance:review',
        'attendance:approve_stage1',
        'geofence:read',
        'geofence:write',
        'monitoring:read',
        'monitoring:heartbeat',
        'audit:read',
        'hello:read',
        'hello:write',
      ];
    case 'ProjectManager':
      return [
        'companies:read',
        'auth:session',
        'worksites:read',
        'employees:read',
        'scheduling:read',
        'scheduling:write',
        'attendance:read',
        'attendance:checkin',
        'attendance:review',
        'attendance:approve_stage2',
        'geofence:read',
        'monitoring:read',
        'monitoring:heartbeat',
        'audit:read',
        'hello:read',
        'hello:write',
      ];
    case 'HR':
      return allCodes.filter((c) => c !== 'companies:settings' && c !== 'system:updates');
    case 'Manager':
      return [
        'companies:read',
        'auth:session',
        'worksites:read',
        'employees:read',
        'scheduling:read',
        'scheduling:write',
        'attendance:read',
        'attendance:checkin',
        'attendance:review',
        'attendance:approve_stage2',
        'geofence:read',
        'monitoring:read',
        'monitoring:heartbeat',
        'hello:read',
        'hello:write',
      ];
    case 'Employee':
      return [
        'companies:read',
        'auth:session',
        'worksites:read',
        'scheduling:read',
        'attendance:read',
        'attendance:checkin',
        'geofence:read',
        'monitoring:heartbeat',
        'hello:read',
      ];
  }
}

const REDACTED_AUDIT_KEYS = new Set([
  'password',
  'passwordhash',
  'temppassword',
  'token',
  'refreshtoken',
  'accesstoken',
  'sessionid',
  'activationcode',
  'nationalid',
  'nationalidencrypted',
  'mobile',
  'mobileencrypted',
  'dedicateddbconfigref',
  'encrypteduriref',
  'latitude',
  'longitude',
  'lat',
  'lng',
]);

export function redactAuditSnapshot(input?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!input) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    if (REDACTED_AUDIT_KEYS.has(key.toLowerCase())) {
      out[key] = '[REDACTED]';
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      out[key] = redactAuditSnapshot(val as Record<string, unknown>);
    } else {
      out[key] = val;
    }
  }
  return out;
}

export function encodeAuditCursor(id: string): string {
  return Buffer.from(JSON.stringify({ id }), 'utf8').toString('base64url');
}

export function decodeAuditCursor(cursor: string): string {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw) as { id?: unknown };
    return typeof parsed.id === 'string' ? parsed.id : '';
  } catch {
    return '';
  }
}

function assertCompanyId(companyId: string): string {
  const clean = typeof companyId === 'string' ? companyId.trim() : '';
  if (!clean) {
    throw new Error('companyId scope is required');
  }
  return clean;
}

export class MemoryStore implements DataStore {
  readonly adapterName = 'memory';
  readonly databaseName = 'in_memory';

  private readonly companyStorageFilePath?: string;
  private readonly workSiteStorageFilePath?: string;

  companies = new Map<string, Company>();
  users = new Map<string, User>();
  refreshTokens = new Map<string, RefreshTokenRecord>();
  worksites = new Map<string, WorkSite>();
  employees = new Map<string, EmployeeRecord>();
  attendance: AttendanceRecord[] = [];
  auditLogs: AuditEntry[] = [];
  helloGreetings: HelloGreeting[] = [];
  wizardDrafts = new Map<string, WizardDraftPayload>();
  schemaMigrations = new Map<string, SchemaMigrationRecord>();
  schemaLocks = new Map<string, SchemaLockRecord>();
  systemSchemaState: SystemSchemaState | null = null;
  systemUpdateHistory: SystemUpdateHistoryRecord[] = [];

  constructor(companyStorageFilePath?: string) {
    this.companyStorageFilePath = companyStorageFilePath;
    this.workSiteStorageFilePath = companyStorageFilePath
      ? path.join(path.dirname(companyStorageFilePath), 'worksites.json')
      : undefined;
    this.loadCompaniesFromDisk();
    this.loadWorkSitesFromDisk();
  }

  private loadCompaniesFromDisk(): void {
    if (!this.companyStorageFilePath) return;
    try {
      if (!fs.existsSync(this.companyStorageFilePath)) return;
      const raw = fs.readFileSync(this.companyStorageFilePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Company[];
      if (Array.isArray(parsed)) {
        for (const c of parsed) {
          if (c && typeof c.id === 'string' && typeof c.slug === 'string') {
            this.companies.set(c.id, withCompanyLogoUrl(c));
          }
        }
      }
    } catch {
      // Ignore corrupt cache file
    }
  }

  private persistCompaniesToDisk(): void {
    if (!this.companyStorageFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.companyStorageFilePath), { recursive: true });
      const tmp = `${this.companyStorageFilePath}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify(Array.from(this.companies.values()).map(withCompanyLogoUrl), null, 2),
        'utf8',
      );
      fs.renameSync(tmp, this.companyStorageFilePath);
    } catch {
      // Non-fatal in read-only test containers
    }
  }

  private loadWorkSitesFromDisk(): void {
    if (!this.workSiteStorageFilePath) return;
    try {
      if (!fs.existsSync(this.workSiteStorageFilePath)) return;
      const raw = fs.readFileSync(this.workSiteStorageFilePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as WorkSite[];
      if (Array.isArray(parsed)) {
        for (const ws of parsed) {
          if (ws && typeof ws.id === 'string' && typeof ws.companyId === 'string') {
            this.worksites.set(ws.id, ws);
          }
        }
      }
    } catch {
      // Ignore corrupt cache file
    }
  }

  private persistWorkSitesToDisk(): void {
    if (!this.workSiteStorageFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.workSiteStorageFilePath), { recursive: true });
      const tmp = `${this.workSiteStorageFilePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Array.from(this.worksites.values()), null, 2), 'utf8');
      fs.renameSync(tmp, this.workSiteStorageFilePath);
    } catch {
      // Non-fatal in read-only test containers
    }
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async close(): Promise<void> {}

  async countUsers(): Promise<number> {
    return this.users.size;
  }

  async getUserById(userId: string): Promise<User | null> {
    return this.users.get(userId) ?? null;
  }

  async findUserByEmail(email: string): Promise<User | null> {
    const clean = email.trim().toLowerCase();
    for (const u of this.users.values()) {
      if (u.email === clean) return u;
    }
    return null;
  }

  async findUserByEmployeeCode(employeeCode: string): Promise<User | null> {
    const clean = employeeCode.trim().toUpperCase();
    if (!clean) return null;
    for (const u of this.users.values()) {
      if (u.employeeCode && u.employeeCode.toUpperCase() === clean) return u;
    }
    return null;
  }

  async findUserByCompanyIdentifier(companyId: string, identifier: string): Promise<User | null> {
    const cid = assertCompanyId(companyId);
    const cleanLower = identifier.trim().toLowerCase();
    const cleanUpper = identifier.trim().toUpperCase();
    if (!cleanLower) return null;
    for (const u of this.users.values()) {
      if (u.companyId !== cid) continue;
      if (u.email.toLowerCase() === cleanLower) return u;
      if (u.employeeCode && u.employeeCode.toUpperCase() === cleanUpper) return u;
    }
    return null;
  }

  async createUser(user: User): Promise<void> {
    this.users.set(user.id, {
      ...user,
      email: user.email.trim().toLowerCase(),
      employeeCode: user.employeeCode?.trim().toUpperCase(),
      themePreference: user.themePreference ?? 'system',
    });
  }

  async updateUserPassword(userId: string, passwordHash: string, mustChangePassword: boolean): Promise<void> {
    const existing = this.users.get(userId);
    if (existing) {
      existing.passwordHash = passwordHash;
      existing.mustChangePassword = mustChangePassword;
    }
  }

  async updateUserThemePreference(userId: string, theme: ThemePreference): Promise<void> {
    const existing = this.users.get(userId);
    if (existing) {
      existing.themePreference = theme;
    }
  }

  async updateUserLanguagePreference(userId: string, lang: 'en' | 'ar'): Promise<void> {
    const existing = this.users.get(userId);
    if (existing) {
      existing.languagePreference = lang;
    }
  }

  async saveRefreshToken(token: RefreshTokenRecord): Promise<void> {
    this.refreshTokens.set(token.id, token);
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    for (const t of this.refreshTokens.values()) {
      if (t.tokenHash === tokenHash) return t;
    }
    return null;
  }

  async revokeRefreshTokenById(id: string): Promise<void> {
    const tok = this.refreshTokens.get(id);
    if (tok && !tok.revokedAtUtc) {
      tok.revokedAtUtc = new Date().toISOString();
    }
  }

  async revokeRefreshFamily(familyId: string): Promise<void> {
    const nowIso = new Date().toISOString();
    for (const t of this.refreshTokens.values()) {
      if (t.familyId === familyId && !t.revokedAtUtc) {
        t.revokedAtUtc = nowIso;
      }
    }
  }

  async listCompanies(): Promise<Company[]> {
    return Array.from(this.companies.values()).map(withCompanyLogoUrl);
  }

  async getCompanyById(companyId: string): Promise<Company | null> {
    const c = this.companies.get(companyId);
    return c ? withCompanyLogoUrl(c) : null;
  }

  async findCompanyBySlug(slug: string): Promise<Company | null> {
    const clean = slug.trim().toLowerCase();
    for (const c of this.companies.values()) {
      if (c.slug === clean) return withCompanyLogoUrl(c);
    }
    return null;
  }

  async findCompanyByCode(code: string): Promise<Company | null> {
    const clean = normalizeCompanyCode(code);
    if (!clean) return null;
    for (const c of this.companies.values()) {
      if (c.code && c.code.toUpperCase() === clean) return withCompanyLogoUrl(c);
    }
    return null;
  }

  private assertUniqueCompanyCode(company: Company): Company {
    if (!company.code) return company;
    const norm = normalizeCompanyCode(company.code);
    if (norm === DEMO_COMPANY_CODE && !company.isDemo) {
      throw new Error('Company code DEMO is reserved for the demo company');
    }
    for (const existing of this.companies.values()) {
      if (existing.id !== company.id && existing.code && existing.code.toUpperCase() === norm) {
        throw new Error(`Company code ${norm} is already assigned`);
      }
    }
    return { ...company, code: norm };
  }

  async createCompany(company: Company): Promise<void> {
    const validated = this.assertUniqueCompanyCode(company);
    this.companies.set(validated.id, withCompanyLogoUrl(validated));
    this.persistCompaniesToDisk();
  }

  async updateCompany(company: Company): Promise<void> {
    const validated = this.assertUniqueCompanyCode(company);
    this.companies.set(validated.id, withCompanyLogoUrl(validated));
    this.persistCompaniesToDisk();
  }

  async listWorkSites(companyId: string): Promise<WorkSite[]> {
    const cid = assertCompanyId(companyId);
    return Array.from(this.worksites.values()).filter((ws) => ws.companyId === cid);
  }

  async getWorkSiteById(companyId: string, workSiteId: string): Promise<WorkSite | null> {
    const cid = assertCompanyId(companyId);
    const ws = this.worksites.get(workSiteId);
    if (!ws || ws.companyId !== cid) return null;
    return ws;
  }

  async createWorkSite(site: WorkSite): Promise<void> {
    assertCompanyId(site.companyId);
    this.worksites.set(site.id, site);
    this.persistWorkSitesToDisk();
  }

  async updateWorkSite(site: WorkSite): Promise<void> {
    const cid = assertCompanyId(site.companyId);
    const existing = this.worksites.get(site.id);
    if (!existing || existing.companyId !== cid) return;
    this.worksites.set(site.id, site);
    this.persistWorkSitesToDisk();
  }

  async deleteWorkSite(companyId: string, workSiteId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const existing = this.worksites.get(workSiteId);
    if (!existing || existing.companyId !== cid) return false;
    this.worksites.delete(workSiteId);
    this.persistWorkSitesToDisk();
    return true;
  }

  async listEmployees(companyId: string, query: string, searchHash: string): Promise<EmployeeRecord[]> {
    const cid = assertCompanyId(companyId);
    const q = query.trim();
    const qLower = q.toLowerCase();
    return Array.from(this.employees.values())
      .filter((e) => e.companyId === cid)
      .filter((e) => {
        if (!q) return true;
        return (
          e.nationalIdHash === searchHash ||
          e.mobileHash === searchHash ||
          e.fullName.toLowerCase().includes(qLower) ||
          e.department.toLowerCase().includes(qLower) ||
          e.email.toLowerCase().includes(qLower) ||
          (e.employeeCode && e.employeeCode.toLowerCase().includes(qLower))
        );
      });
  }

  async hasDuplicateEmployee(companyId: string, nationalIdHash: string, email: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const cleanEmail = email.trim().toLowerCase();
    return Array.from(this.employees.values()).some(
      (e) => e.companyId === cid && (e.nationalIdHash === nationalIdHash || e.email === cleanEmail),
    );
  }

  async createEmployee(emp: EmployeeRecord): Promise<void> {
    assertCompanyId(emp.companyId);
    this.employees.set(emp.id, emp);
  }

  async updateEmployeeProfile(
    companyId: string,
    employeeId: string,
    patch: {
      fullName?: string;
      fullNameAr?: string;
      jobTitle?: string;
      photoFileId?: string;
      originalPhotoFileId?: string;
      processedPhotoFileId?: string;
      pendingPhotoFileId?: string;
      photoStatus?: EmployeePhotoStatus;
      photoReviewComment?: string;
      photoConsentAcceptedAtUtc?: string;
      photoUpdatedAtUtc?: string;
      photoChinCropRatio?: number;
      photoProcessorName?: string;
      department?: string;
      workSiteId?: string;
      role?: Role;
      assignedProjectIds?: string[];
    },
  ): Promise<EmployeeRecord | null> {
    const cid = assertCompanyId(companyId);
    const existing = this.employees.get(employeeId);
    if (!existing || existing.companyId !== cid) return null;
    const updated: EmployeeRecord = {
      ...existing,
      ...(patch.fullName !== undefined ? { fullName: patch.fullName } : {}),
      ...(patch.fullNameAr !== undefined ? { fullNameAr: patch.fullNameAr } : {}),
      ...(patch.jobTitle !== undefined ? { jobTitle: patch.jobTitle } : {}),
      ...(patch.photoFileId !== undefined ? { photoFileId: patch.photoFileId } : {}),
      ...(patch.originalPhotoFileId !== undefined ? { originalPhotoFileId: patch.originalPhotoFileId } : {}),
      ...(patch.processedPhotoFileId !== undefined ? { processedPhotoFileId: patch.processedPhotoFileId } : {}),
      ...(patch.pendingPhotoFileId !== undefined ? { pendingPhotoFileId: patch.pendingPhotoFileId } : {}),
      ...(patch.photoStatus !== undefined ? { photoStatus: patch.photoStatus } : {}),
      ...(patch.photoReviewComment !== undefined ? { photoReviewComment: patch.photoReviewComment } : {}),
      ...(patch.photoConsentAcceptedAtUtc !== undefined
        ? { photoConsentAcceptedAtUtc: patch.photoConsentAcceptedAtUtc }
        : {}),
      ...(patch.photoUpdatedAtUtc !== undefined ? { photoUpdatedAtUtc: patch.photoUpdatedAtUtc } : {}),
      ...(patch.photoChinCropRatio !== undefined ? { photoChinCropRatio: patch.photoChinCropRatio } : {}),
      ...(patch.photoProcessorName !== undefined ? { photoProcessorName: patch.photoProcessorName } : {}),
      ...(patch.department !== undefined ? { department: patch.department } : {}),
      ...(patch.workSiteId !== undefined ? { workSiteId: patch.workSiteId } : {}),
      ...(patch.role !== undefined ? { role: patch.role } : {}),
      ...(patch.assignedProjectIds !== undefined ? { assignedProjectIds: [...patch.assignedProjectIds] } : {}),
    };
    this.employees.set(employeeId, updated);
    const user = this.users.get(existing.userId);
    if (user) {
      if (patch.fullName) user.fullName = patch.fullName;
      if (patch.role) user.role = patch.role;
      if (patch.assignedProjectIds !== undefined) user.assignedProjectIds = [...patch.assignedProjectIds];
    }
    return updated;
  }

  async listAttendance(companyId: string, employeeIdFilter?: string): Promise<AttendanceRecord[]> {
    const cid = assertCompanyId(companyId);
    return this.attendance.filter((r) => {
      if (r.companyId !== cid) return false;
      if (employeeIdFilter && r.employeeId !== employeeIdFilter) return false;
      return true;
    });
  }

  async findOpenAttendance(companyId: string, employeeId: string): Promise<AttendanceRecord | null> {
    const cid = assertCompanyId(companyId);
    return this.attendance.find((r) => r.companyId === cid && r.employeeId === employeeId && r.checkOutUtc === null) ?? null;
  }

  async getAttendanceById(companyId: string, recordId: string): Promise<AttendanceRecord | null> {
    const cid = assertCompanyId(companyId);
    return this.attendance.find((r) => r.id === recordId && r.companyId === cid) ?? null;
  }

  async createAttendance(rec: AttendanceRecord): Promise<void> {
    assertCompanyId(rec.companyId);
    this.attendance.unshift(rec);
  }

  async updateAttendance(rec: AttendanceRecord): Promise<void> {
    const cid = assertCompanyId(rec.companyId);
    const idx = this.attendance.findIndex((r) => r.id === rec.id && r.companyId === cid);
    if (idx >= 0) {
      this.attendance[idx] = rec;
    }
  }

  async appendAudit(entry: Omit<AuditEntry, 'id' | 'occurredAtUtc'>): Promise<void> {
    assertCompanyId(entry.companyId);
    this.auditLogs.unshift({
      id: uuidv7(),
      ...entry,
      before: redactAuditSnapshot(entry.before),
      after: redactAuditSnapshot(entry.after),
      occurredAtUtc: new Date().toISOString(),
    });
  }

  async queryAudit(params: AuditQueryParams): Promise<AuditPage> {
    const cid = assertCompanyId(params.companyId);
    let items = this.auditLogs.filter((a) => a.companyId === cid);
    if (params.action) {
      items = items.filter((a) => a.action === params.action);
    }
    if (params.cursor) {
      const decodedId = decodeAuditCursor(params.cursor);
      const idx = items.findIndex((a) => a.id === decodedId);
      if (idx >= 0) {
        items = items.slice(idx + 1);
      }
    }
    const hasMore = items.length > params.limit;
    const pageItems = hasMore ? items.slice(0, params.limit) : items;
    const nextCursor =
      hasMore && pageItems.length > 0 ? encodeAuditCursor(pageItems[pageItems.length - 1].id) : undefined;
    return { items: pageItems, nextCursor, hasMore };
  }

  async listHello(companyId: string): Promise<HelloGreeting[]> {
    const cid = assertCompanyId(companyId);
    return this.helloGreetings.filter((g) => g.companyId === cid);
  }

  async createHello(greeting: HelloGreeting): Promise<void> {
    assertCompanyId(greeting.companyId);
    this.helloGreetings.unshift(greeting);
  }

  async getWizardDraft(key: string): Promise<WizardDraftPayload | null> {
    return this.wizardDrafts.get(key) ?? null;
  }

  async saveWizardDraft(key: string, payload: WizardDraftPayload): Promise<void> {
    this.wizardDrafts.set(key, payload);
  }

  async listSchemaMigrations(): Promise<SchemaMigrationRecord[]> {
    return Array.from(this.schemaMigrations.values()).sort((a, b) => a.id.localeCompare(b.id));
  }

  async upsertSchemaMigration(rec: SchemaMigrationRecord): Promise<void> {
    this.schemaMigrations.set(rec.id, {
      ...rec,
      log: [...rec.log],
    });
  }

  async acquireMigrationLock(lockId: string, ownerId: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    const existing = this.schemaLocks.get(lockId);
    if (existing) {
      const expiresMs = Date.parse(existing.expiresAtUtc);
      if (existing.ownerId !== ownerId && Number.isFinite(expiresMs) && expiresMs > now) {
        return false;
      }
    }
    this.schemaLocks.set(lockId, {
      lockId,
      ownerId,
      acquiredAtUtc: new Date(now).toISOString(),
      expiresAtUtc: new Date(now + Math.max(1000, ttlMs)).toISOString(),
    });
    return true;
  }

  async releaseMigrationLock(lockId: string, ownerId: string): Promise<void> {
    const existing = this.schemaLocks.get(lockId);
    if (existing && existing.ownerId === ownerId) {
      this.schemaLocks.delete(lockId);
    }
  }

  async getSystemSchemaState(): Promise<SystemSchemaState | null> {
    return this.systemSchemaState ? { ...this.systemSchemaState } : null;
  }

  async saveSystemSchemaState(state: SystemSchemaState): Promise<void> {
    this.systemSchemaState = { ...state, schemaVersion: state.schemaVersion || BASELINE_SCHEMA_VERSION };
  }

  async listSystemUpdateHistory(): Promise<SystemUpdateHistoryRecord[]> {
    return this.systemUpdateHistory.map((r) => ({ ...r, logs: [...r.logs] }));
  }

  async appendSystemUpdateHistory(rec: SystemUpdateHistoryRecord): Promise<void> {
    this.systemUpdateHistory.unshift({ ...rec, logs: [...rec.logs] });
  }

  async countCollections(): Promise<Record<string, number>> {
    return {
      companies: this.companies.size,
      users: this.users.size,
      refresh_tokens: this.refreshTokens.size,
      worksites: this.worksites.size,
      employees: this.employees.size,
      attendance: this.attendance.length,
      audit_logs: this.auditLogs.length,
      hello_greetings: this.helloGreetings.length,
      schema_migrations: this.schemaMigrations.size,
      update_history: this.systemUpdateHistory.length,
    };
  }

  async exportAllCollections(companyIdFilter?: string): Promise<ExportedCollectionMap> {
    const matchCompany = (cid?: string) => !companyIdFilter || cid === companyIdFilter;
    return {
      companies: Array.from(this.companies.values())
        .filter((c) => !companyIdFilter || c.id === companyIdFilter)
        .map((c) => ({ ...c })),
      users: Array.from(this.users.values())
        .filter((u) => matchCompany(u.companyId))
        .map((u) => ({ ...u })),
      worksites: Array.from(this.worksites.values())
        .filter((w) => matchCompany(w.companyId))
        .map((w) => ({ ...w })),
      employees: Array.from(this.employees.values())
        .filter((e) => matchCompany(e.companyId))
        .map((e) => ({ ...e })),
      attendance: this.attendance
        .filter((a) => matchCompany(a.companyId))
        .map((a) => ({ ...a })),
      audit_logs: this.auditLogs
        .filter((a) => matchCompany(a.companyId))
        .map((a) => ({ ...a })),
      hello_greetings: this.helloGreetings
        .filter((h) => matchCompany(h.companyId))
        .map((h) => ({ ...h })),
      schema_migrations: companyIdFilter ? [] : Array.from(this.schemaMigrations.values()).map((m) => ({ ...m })),
      schema_state: companyIdFilter ? [] : this.systemSchemaState ? [{ ...this.systemSchemaState }] : [],
      update_history: companyIdFilter ? [] : this.systemUpdateHistory.map((h) => ({ ...h })),
    };
  }

  async clearCollections(opts?: { companyIdFilter?: string }): Promise<void> {
    const cid = opts?.companyIdFilter;
    if (!cid) {
      this.companies.clear();
      this.users.clear();
      this.refreshTokens.clear();
      this.worksites.clear();
      this.employees.clear();
      this.attendance = [];
      this.auditLogs = [];
      this.helloGreetings = [];
      return;
    }
    this.companies.delete(cid);
    for (const [k, v] of this.users.entries()) {
      if (v.companyId === cid) this.users.delete(k);
    }
    for (const [k, v] of this.refreshTokens.entries()) {
      if (v.companyId === cid) this.refreshTokens.delete(k);
    }
    for (const [k, v] of this.worksites.entries()) {
      if (v.companyId === cid) this.worksites.delete(k);
    }
    for (const [k, v] of this.employees.entries()) {
      if (v.companyId === cid) this.employees.delete(k);
    }
    this.attendance = this.attendance.filter((a) => a.companyId !== cid);
    this.auditLogs = this.auditLogs.filter((a) => a.companyId !== cid);
    this.helloGreetings = this.helloGreetings.filter((h) => h.companyId !== cid);
  }

  async importCollectionRecords(
    collectionName: string,
    records: Record<string, unknown>[],
    opts?: { mode?: 'replace' | 'merge'; companyIdFilter?: string },
  ): Promise<number> {
    const cid = opts?.companyIdFilter;
    const filtered = cid
      ? records.filter((r) => (collectionName === 'companies' ? r.id === cid : r.companyId === cid))
      : records;
    let imported = 0;

    switch (collectionName) {
      case 'companies': {
        if (opts?.mode === 'replace') {
          if (cid) this.companies.delete(cid);
          else this.companies.clear();
        }
        for (const row of filtered) {
          const comp = withCompanyLogoUrl(row as unknown as Company);
          if (comp.id) {
            this.companies.set(comp.id, comp);
            imported++;
          }
        }
        this.persistCompaniesToDisk();
        break;
      }
      case 'users': {
        if (opts?.mode === 'replace') {
          for (const [k, v] of this.users.entries()) {
            if (!cid || v.companyId === cid) this.users.delete(k);
          }
        }
        for (const row of filtered) {
          const u = row as unknown as User;
          if (u.id) {
            this.users.set(u.id, { ...u });
            imported++;
          }
        }
        break;
      }
      case 'worksites': {
        if (opts?.mode === 'replace') {
          for (const [k, v] of this.worksites.entries()) {
            if (!cid || v.companyId === cid) this.worksites.delete(k);
          }
        }
        for (const row of filtered) {
          const w = row as unknown as WorkSite;
          if (w.id) {
            this.worksites.set(w.id, { ...w });
            imported++;
          }
        }
        this.persistWorkSitesToDisk();
        break;
      }
      case 'employees': {
        if (opts?.mode === 'replace') {
          for (const [k, v] of this.employees.entries()) {
            if (!cid || v.companyId === cid) this.employees.delete(k);
          }
        }
        for (const row of filtered) {
          const e = row as unknown as EmployeeRecord;
          if (e.id) {
            this.employees.set(e.id, { ...e });
            imported++;
          }
        }
        break;
      }
      case 'attendance': {
        if (opts?.mode === 'replace') {
          this.attendance = cid ? this.attendance.filter((a) => a.companyId !== cid) : [];
        }
        const byId = new Map(this.attendance.map((a) => [a.id, a]));
        for (const row of filtered) {
          const a = row as unknown as AttendanceRecord;
          if (a.id) {
            byId.set(a.id, { ...a });
            imported++;
          }
        }
        this.attendance = Array.from(byId.values());
        break;
      }
      case 'audit_logs': {
        if (opts?.mode === 'replace') {
          this.auditLogs = cid ? this.auditLogs.filter((a) => a.companyId !== cid) : [];
        }
        const byId = new Map(this.auditLogs.map((a) => [a.id, a]));
        for (const row of filtered) {
          const a = row as unknown as AuditEntry;
          if (a.id) {
            byId.set(a.id, { ...a });
            imported++;
          }
        }
        this.auditLogs = Array.from(byId.values());
        break;
      }
      case 'hello_greetings': {
        if (opts?.mode === 'replace') {
          this.helloGreetings = cid ? this.helloGreetings.filter((h) => h.companyId !== cid) : [];
        }
        const byId = new Map(this.helloGreetings.map((h) => [h.id, h]));
        for (const row of filtered) {
          const h = row as unknown as HelloGreeting;
          if (h.id) {
            byId.set(h.id, { ...h });
            imported++;
          }
        }
        this.helloGreetings = Array.from(byId.values());
        break;
      }
      case 'schema_migrations': {
        if (!cid) {
          for (const row of filtered) {
            const m = row as unknown as SchemaMigrationRecord;
            if (m.id) {
              this.schemaMigrations.set(m.id, { ...m, log: Array.isArray(m.log) ? [...m.log] : [] });
              imported++;
            }
          }
        }
        break;
      }
      case 'schema_state': {
        if (!cid && filtered.length > 0) {
          this.systemSchemaState = { ...(filtered[0] as unknown as SystemSchemaState) };
          imported = 1;
        }
        break;
      }
      case 'update_history': {
        if (!cid) {
          const byId = new Map(this.systemUpdateHistory.map((h) => [h.id, h]));
          for (const row of filtered) {
            const h = row as unknown as SystemUpdateHistoryRecord;
            if (h.id) {
              byId.set(h.id, { ...h, logs: Array.isArray(h.logs) ? [...h.logs] : [] });
              imported++;
            }
          }
          this.systemUpdateHistory = Array.from(byId.values());
        }
        break;
      }
    }
    return imported;
  }
}

export async function seedInitialCompaniesAndData(
  store: DataStore,
  primaryCompanyId: string,
  adminUserId: string,
  adminName: string,
  adminEmail: string,
  cipher: FieldCipher,
): Promise<{
  primaryCompanyId: string;
  riyadhSiteId: string;
  khuraisSiteId: string;
  jeddahSiteId: string;
  managerUserId: string;
  projectAdminUserId: string;
  employeeUserId: string;
  secondCompanyId: string;
  yanbuSiteId: string;
}> {
  const now = new Date();
  const nowIso = now.toISOString();
  const retentionIso = new Date(now.getTime() + 365 * 86400_000).toISOString();

  const existingPrimarySites = await store.listWorkSites(primaryCompanyId);
  const findSite = (code: string, fallbackName: string) =>
    existingPrimarySites.find(
      (s) =>
        (s.code && s.code.toUpperCase() === code) ||
        s.name.trim().toLowerCase() === fallbackName.toLowerCase(),
    );

  const existingRiyadh = findSite('RUH-HQ', 'Riyadh Olaya HQ');
  const riyadhSiteId = existingRiyadh?.id ?? uuidv7();
  if (!existingRiyadh) {
    await store.createWorkSite({
      id: riyadhSiteId,
      companyId: primaryCompanyId,
      code: 'RUH-HQ',
      name: 'Riyadh Olaya HQ',
      nameAr: 'المقر الرئيسي - العليا الرياض',
      address: 'Olaya Towers, King Fahd Road, Riyadh',
      department: 'Executive Operations',
      siteType: 'office',
      timezone: 'Asia/Riyadh',
      latitude: 24.7136,
      longitude: 46.6753,
      radiusMeters: 300,
      verificationMode: 'geofence',
      shiftStartLocal: '08:30',
      shiftEndLocal: '17:00',
      contactPhone: '+966 11 400 1000',
      active: true,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    });
  }

  const existingKhurais = findSite('KHR-01', 'Khurais Remote Field Camp');
  const khuraisSiteId = existingKhurais?.id ?? uuidv7();
  if (!existingKhurais) {
    await store.createWorkSite({
      id: khuraisSiteId,
      companyId: primaryCompanyId,
      code: 'KHR-01',
      name: 'Khurais Remote Field Camp',
      nameAr: 'معسكر خريص الميداني',
      address: 'Khurais Sector Gate 2, Eastern Province',
      department: 'Field Maintenance',
      siteType: 'remote_area',
      timezone: 'Asia/Riyadh',
      latitude: 25.072,
      longitude: 48.055,
      radiusMeters: 800,
      verificationMode: 'remote_reason',
      shiftStartLocal: '07:00',
      shiftEndLocal: '15:30',
      active: true,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    });
  }

  const existingJeddah = findSite('JED-01', 'Jeddah Red Sea Depot');
  const jeddahSiteId = existingJeddah?.id ?? uuidv7();
  if (!existingJeddah) {
    await store.createWorkSite({
      id: jeddahSiteId,
      companyId: primaryCompanyId,
      code: 'JED-01',
      name: 'Jeddah Red Sea Depot',
      nameAr: 'مستودع البحر الأحمر - جدة',
      address: 'Al Hamra Corniche District, Jeddah',
      department: 'HR',
      siteType: 'office',
      timezone: 'Asia/Riyadh',
      latitude: 21.4858,
      longitude: 39.1925,
      radiusMeters: 350,
      verificationMode: 'geofence',
      webPunchPolicy: 'allow',
      shiftStartLocal: '08:30',
      shiftEndLocal: '17:00',
      active: true,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    });
  }

  const existingDemoManager = await store.findUserByCompanyIdentifier(primaryCompanyId, 'MGR-001');
  const managerUserId = existingDemoManager?.id ?? uuidv7();
  if (!existingDemoManager) {
    await store.createUser({
      id: managerUserId,
      companyId: primaryCompanyId,
      email: 'faisal.mgr@demo.sa',
      employeeCode: 'MGR-001',
      fullName: 'Faisal Al-Harbi',
      passwordHash: hashPassword('DemoMgr@123'),
      role: 'Manager',
      assignedProjectIds: [riyadhSiteId, khuraisSiteId],
      active: true,
      mustChangePassword: false,
      themePreference: 'system',
      createdAtUtc: nowIso,
    });
  }

  const existingProjectAdmin = await store.findUserByCompanyIdentifier(primaryCompanyId, 'PJM-001');
  const projectAdminUserId = existingProjectAdmin?.id ?? uuidv7();
  if (!existingProjectAdmin) {
    await store.createUser({
      id: projectAdminUserId,
      companyId: primaryCompanyId,
      email: 'nadia.proj@demo.sa',
      employeeCode: 'PJM-001',
      fullName: 'Nadia Al-Dosari',
      passwordHash: hashPassword('DemoProj@123'),
      role: 'ProjectAdmin',
      assignedProjectIds: [jeddahSiteId],
      active: true,
      mustChangePassword: false,
      themePreference: 'system',
      createdAtUtc: nowIso,
    });
  }

  const existingProjectManager = await store.findUserByCompanyIdentifier(primaryCompanyId, 'PMG-001');
  const projectManagerUserId = existingProjectManager?.id ?? uuidv7();
  if (!existingProjectManager) {
    await store.createUser({
      id: projectManagerUserId,
      companyId: primaryCompanyId,
      email: 'tarek.pm@demo.sa',
      employeeCode: 'PMG-001',
      fullName: 'Tarek Al-Otaibi',
      passwordHash: hashPassword('DemoPm@123'),
      role: 'ProjectManager',
      assignedProjectIds: [riyadhSiteId, khuraisSiteId],
      active: true,
      mustChangePassword: false,
      themePreference: 'system',
      createdAtUtc: nowIso,
    });
  }

  const existingDemoEmployee = await store.findUserByCompanyIdentifier(primaryCompanyId, 'EMP-001');
  const employeeUserId = existingDemoEmployee?.id ?? uuidv7();
  if (!existingDemoEmployee) {
    await store.createUser({
      id: employeeUserId,
      companyId: primaryCompanyId,
      email: 'sara@demo.sa',
      employeeCode: 'EMP-001',
      fullName: 'Sara Al-Qahtani',
      passwordHash: hashPassword('DemoEmp@123'),
      role: 'Employee',
      active: true,
      mustChangePassword: false,
      themePreference: 'system',
      createdAtUtc: nowIso,
    });
  }

  const primaryEmployees = await store.listEmployees(primaryCompanyId, '', '');
  const hasEmpUser = (uid: string) => primaryEmployees.some((e) => e.userId === uid);

  if (!hasEmpUser(adminUserId)) {
    const adminUser = await store.getUserById(adminUserId);
    await store.createEmployee({
      id: uuidv7(),
      companyId: primaryCompanyId,
      userId: adminUserId,
      employeeCode: adminUser?.employeeCode || 'ADMIN',
      fullName: adminName,
      fullNameAr: 'مدير النسخة التجريبية',
      email: adminEmail,
      role: adminUser?.role || 'CompanyAdmin',
      department: 'Executive Operations',
      workSiteId: riyadhSiteId,
      nationalIdEncrypted: cipher.encrypt('1000000001'),
      nationalIdHash: cipher.searchHash('1000000001'),
      nationalIdMasked: cipher.maskTail('1000000001', 4),
      mobileEncrypted: cipher.encrypt('+966500000001'),
      mobileHash: cipher.searchHash('+966500000001'),
      mobileMasked: cipher.maskTail('+966500000001', 4),
      consentRecordedAtUtc: nowIso,
      consentVersion: 'v1.0',
      retentionUntilUtc: retentionIso,
      active: true,
      createdAtUtc: nowIso,
    });
  }

  if (!hasEmpUser(managerUserId)) {
    await store.createEmployee({
      id: uuidv7(),
      companyId: primaryCompanyId,
      userId: managerUserId,
      employeeCode: 'MGR-001',
      fullName: 'Faisal Al-Harbi',
      fullNameAr: 'فيصل الحربي',
      email: 'faisal.mgr@demo.sa',
      role: 'Manager',
      assignedProjectIds: [riyadhSiteId, khuraisSiteId],
      department: 'Field Maintenance',
      workSiteId: riyadhSiteId,
      nationalIdEncrypted: cipher.encrypt('1087342290'),
      nationalIdHash: cipher.searchHash('1087342290'),
      nationalIdMasked: cipher.maskTail('1087342290', 4),
      mobileEncrypted: cipher.encrypt('+966558899112'),
      mobileHash: cipher.searchHash('+966558899112'),
      mobileMasked: cipher.maskTail('+966558899112', 4),
      consentRecordedAtUtc: nowIso,
      consentVersion: 'v1.0',
      retentionUntilUtc: retentionIso,
      active: true,
      createdAtUtc: nowIso,
    });
  }

  if (!hasEmpUser(projectAdminUserId)) {
    await store.createEmployee({
      id: uuidv7(),
      companyId: primaryCompanyId,
      userId: projectAdminUserId,
      employeeCode: 'PJM-001',
      fullName: 'Nadia Al-Dosari',
      fullNameAr: 'نادية الدوسري',
      email: 'nadia.proj@demo.sa',
      role: 'ProjectAdmin',
      assignedProjectIds: [jeddahSiteId],
      department: 'Operations',
      workSiteId: jeddahSiteId,
      managerId: adminUserId,
      nationalIdEncrypted: cipher.encrypt('1066554433'),
      nationalIdHash: cipher.searchHash('1066554433'),
      nationalIdMasked: cipher.maskTail('1066554433', 4),
      mobileEncrypted: cipher.encrypt('+966509988776'),
      mobileHash: cipher.searchHash('+966509988776'),
      mobileMasked: cipher.maskTail('+966509988776', 4),
      consentRecordedAtUtc: nowIso,
      consentVersion: 'v1.0',
      retentionUntilUtc: retentionIso,
      active: true,
      createdAtUtc: nowIso,
    });
  }

  if (!hasEmpUser(projectManagerUserId)) {
    await store.createEmployee({
      id: uuidv7(),
      companyId: primaryCompanyId,
      userId: projectManagerUserId,
      employeeCode: 'PMG-001',
      fullName: 'Tarek Al-Otaibi',
      fullNameAr: 'طارق العتيبي',
      email: 'tarek.pm@demo.sa',
      role: 'ProjectManager',
      assignedProjectIds: [riyadhSiteId, khuraisSiteId],
      department: 'Field Engineering',
      workSiteId: riyadhSiteId,
      managerId: adminUserId,
      nationalIdEncrypted: cipher.encrypt('1055443322'),
      nationalIdHash: cipher.searchHash('1055443322'),
      nationalIdMasked: cipher.maskTail('1055443322', 4),
      mobileEncrypted: cipher.encrypt('+966507766554'),
      mobileHash: cipher.searchHash('+966507766554'),
      mobileMasked: cipher.maskTail('+966507766554', 4),
      consentRecordedAtUtc: nowIso,
      consentVersion: 'v1.0',
      retentionUntilUtc: retentionIso,
      active: true,
      createdAtUtc: nowIso,
    });
  }

  if (!hasEmpUser(employeeUserId)) {
    await store.createEmployee({
      id: uuidv7(),
      companyId: primaryCompanyId,
      userId: employeeUserId,
      employeeCode: 'EMP-001',
      fullName: 'Sara Al-Qahtani',
      fullNameAr: 'سارة القحطاني',
      email: 'sara@demo.sa',
      role: 'Employee',
      department: 'Field Maintenance',
      workSiteId: khuraisSiteId,
      managerId: managerUserId,
      nationalIdEncrypted: cipher.encrypt('1048291042'),
      nationalIdHash: cipher.searchHash('1048291042'),
      nationalIdMasked: cipher.maskTail('1048291042', 4),
      mobileEncrypted: cipher.encrypt('+966501234567'),
      mobileHash: cipher.searchHash('+966501234567'),
      mobileMasked: cipher.maskTail('+966501234567', 4),
      consentRecordedAtUtc: nowIso,
      consentVersion: 'v1.0',
      retentionUntilUtc: retentionIso,
      active: true,
      createdAtUtc: nowIso,
    });
  }

  const existingPrimaryAtt = await store.listAttendance(primaryCompanyId);
  if (existingPrimaryAtt.length === 0) {
    const threeHoursAgo = new Date(now.getTime() - 3 * 3600_000).toISOString();
    const twoHoursAgo = new Date(now.getTime() - 2 * 3600_000).toISOString();

    await store.createAttendance({
      id: uuidv7(),
      companyId: primaryCompanyId,
      employeeId: employeeUserId,
      employeeName: 'Sara Al-Qahtani',
      workSiteId: khuraisSiteId,
      workSiteName: 'Khurais Remote Field Camp',
      siteTimezone: 'Asia/Riyadh',
      checkInUtc: threeHoursAgo,
      checkOutUtc: null,
      mode: 'remote_no_biometric',
      status: 'on_time',
      approvalStatus: 'pending_review',
      distanceMeters: null,
      remoteNote: 'Pipeline Valve Station B inspection — no biometric device on site',
      workedMinutes: 0,
    });

    await store.createAttendance({
      id: uuidv7(),
      companyId: primaryCompanyId,
      employeeId: managerUserId,
      employeeName: 'Faisal Al-Harbi',
      workSiteId: riyadhSiteId,
      workSiteName: 'Riyadh Olaya HQ',
      siteTimezone: 'Asia/Riyadh',
      checkInUtc: twoHoursAgo,
      checkOutUtc: null,
      mode: 'office_geofence',
      status: 'on_time',
      approvalStatus: 'auto_verified',
      distanceMeters: 42,
      remoteNote: '',
      workedMinutes: 0,
    });
  }

  // Seed second non-demo tenant company: TDC (allowSeededCode exception for 'TDC')
  const existingSecond = (await store.findCompanyByCode('TDC')) ?? (await store.findCompanyBySlug('tdc'));
  const secondCompanyId = existingSecond?.id || uuidv7();
  if (!existingSecond) {
    await store.createCompany({
      id: secondCompanyId,
      name: 'TDC',
      nameAr: 'تي دي سي',
      slug: 'tdc',
      code: 'TDC',
      appName: DEFAULT_APP_NAME,
      workSiteLabel: DEFAULT_WORK_SITE_LABEL,
      isDemo: false,
      registrationNumber: 'CR-4030998877',
      address: 'King Abdulaziz Industrial City, Yanbu, Saudi Arabia',
      contactEmail: 'ops@tdc.sa',
      contactPhone: '+966 14 391 0200',
      defaultTimezone: 'Asia/Riyadh',
      ...defaultCompanyPolicies(),
      weekendDays: ['FRI', 'SAT'],
      retentionDays: 730,
      enabledModules: [...ALL_DEFAULT_MODULES],
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    });
  }

  const existingSecondSites = await store.listWorkSites(secondCompanyId);
  const existingYanbu = existingSecondSites.find(
    (s) => (s.code && s.code.toUpperCase() === 'YNB-01') || s.name.trim().toLowerCase() === 'tdc yanbu project',
  );
  const yanbuSiteId = existingYanbu?.id ?? uuidv7();
  if (!existingYanbu) {
    await store.createWorkSite({
      id: yanbuSiteId,
      companyId: secondCompanyId,
      code: 'YNB-01',
      name: 'TDC Yanbu Project',
      nameAr: 'مشروع ينبع - تي دي سي',
      address: 'King Abdulaziz Industrial City, Yanbu',
      department: 'Grid Telemetry',
      siteType: 'remote_area',
      timezone: 'Asia/Riyadh',
      latitude: 24.0895,
      longitude: 38.0618,
      radiusMeters: 600,
      verificationMode: 'supervisor_approval',
      shiftStartLocal: '07:30',
      shiftEndLocal: '16:00',
      active: true,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    });
  }

  const existingTdcAdmin = await store.findUserByCompanyIdentifier(secondCompanyId, 'TDC-ADMIN');
  const tdcAdminUserId = existingTdcAdmin?.id ?? uuidv7();
  if (!existingTdcAdmin) {
    await store.createUser({
      id: tdcAdminUserId,
      companyId: secondCompanyId,
      email: 'admin@tdc.sa',
      employeeCode: 'TDC-ADMIN',
      fullName: 'TDC Operations Admin',
      passwordHash: hashPassword('TdcAdmin@123'),
      role: 'CompanyAdmin',
      active: true,
      mustChangePassword: false,
      themePreference: 'system',
      createdAtUtc: nowIso,
    });
  }

  const existingTdcEmp = await store.findUserByCompanyIdentifier(secondCompanyId, 'TDC-001');
  const tdcEmpUserId = existingTdcEmp?.id ?? uuidv7();
  if (!existingTdcEmp) {
    await store.createUser({
      id: tdcEmpUserId,
      companyId: secondCompanyId,
      email: 'khaled@tdc.sa',
      employeeCode: 'TDC-001',
      fullName: 'Khaled Al-Zahrani',
      passwordHash: hashPassword('TdcEmp@123'),
      role: 'Employee',
      active: true,
      mustChangePassword: false,
      themePreference: 'system',
      createdAtUtc: nowIso,
    });
  }

  const existingSysAdmin = await store.findUserByCompanyIdentifier(secondCompanyId, 'SYSADMIN');
  if (!existingSysAdmin) {
    const sysAdminPassword = process.env.DEFAULT_SUPERADMIN_PASSWORD || 'SuperAdmin@123';
    await store.createUser({
      id: uuidv7(),
      companyId: secondCompanyId,
      email: 'superadmin@workspace.local',
      employeeCode: 'SYSADMIN',
      fullName: 'Platform SuperAdmin',
      passwordHash: hashPassword(sysAdminPassword),
      role: 'SuperAdmin',
      active: true,
      mustChangePassword: false,
      themePreference: 'system',
      createdAtUtc: nowIso,
    });
  }

  const tdcEmployees = await store.listEmployees(secondCompanyId, '', '');
  if (!tdcEmployees.some((e) => e.userId === tdcAdminUserId)) {
    await store.createEmployee({
      id: uuidv7(),
      companyId: secondCompanyId,
      userId: tdcAdminUserId,
      employeeCode: 'TDC-ADMIN',
      fullName: 'TDC Operations Admin',
      fullNameAr: 'مدير عمليات تي دي سي',
      email: 'admin@tdc.sa',
      role: 'CompanyAdmin',
      department: 'Operations',
      workSiteId: yanbuSiteId,
      nationalIdEncrypted: cipher.encrypt('1099001122'),
      nationalIdHash: cipher.searchHash('1099001122'),
      nationalIdMasked: cipher.maskTail('1099001122', 4),
      mobileEncrypted: cipher.encrypt('+966541100220'),
      mobileHash: cipher.searchHash('+966541100220'),
      mobileMasked: cipher.maskTail('+966541100220', 4),
      consentRecordedAtUtc: nowIso,
      consentVersion: 'v1.0',
      retentionUntilUtc: new Date(now.getTime() + 730 * 86400_000).toISOString(),
      active: true,
      createdAtUtc: nowIso,
    });
  }

  if (!tdcEmployees.some((e) => e.userId === tdcEmpUserId)) {
    await store.createEmployee({
      id: uuidv7(),
      companyId: secondCompanyId,
      userId: tdcEmpUserId,
      employeeCode: 'TDC-001',
      fullName: 'Khaled Al-Zahrani',
      fullNameAr: 'خالد الزهراني',
      email: 'khaled@tdc.sa',
      role: 'Employee',
      department: 'Grid Telemetry',
      workSiteId: yanbuSiteId,
      managerId: tdcAdminUserId,
      nationalIdEncrypted: cipher.encrypt('1099112233'),
      nationalIdHash: cipher.searchHash('1099112233'),
      nationalIdMasked: cipher.maskTail('1099112233', 4),
      mobileEncrypted: cipher.encrypt('+966541122334'),
      mobileHash: cipher.searchHash('+966541122334'),
      mobileMasked: cipher.maskTail('+966541122334', 4),
      consentRecordedAtUtc: nowIso,
      consentVersion: 'v1.0',
      retentionUntilUtc: new Date(now.getTime() + 730 * 86400_000).toISOString(),
      active: true,
      createdAtUtc: nowIso,
    });
  }

  await store.appendAudit({
    companyId: primaryCompanyId,
    actorUserId: adminUserId,
    actorRole: 'CompanyAdmin',
    action: 'workspace.seeded',
    targetType: 'company',
    targetId: primaryCompanyId,
    summary: 'Initialized isolated DEMO and TDC tenants with site and role assignments',
    after: { defaultTimezone: 'Asia/Riyadh', retentionDays: 365 },
    reason: 'Initial multi-tenant bootstrap',
  });

  return {
    primaryCompanyId,
    riyadhSiteId,
    khuraisSiteId,
    jeddahSiteId,
    managerUserId,
    projectAdminUserId,
    employeeUserId,
    secondCompanyId,
    yanbuSiteId,
  };
}

export async function resetDemoCompany(store: DataStore, cipher: FieldCipher): Promise<void> {
  const demo = (await store.findCompanyByCode(DEMO_COMPANY_CODE)) ?? (await store.findCompanyBySlug('demo'));
  if (!demo || !demo.isDemo) return;

  const nowIso = new Date().toISOString();
  demo.name = 'Demo';
  demo.nameAr = 'نسخة تجريبية';
  demo.slug = 'demo';
  demo.code = DEMO_COMPANY_CODE;
  demo.appName = DEFAULT_APP_NAME;
  demo.workSiteLabel = DEFAULT_WORK_SITE_LABEL;
  demo.isDemo = true;
  demo.updatedAtUtc = nowIso;
  await store.updateCompany(demo);

  if (store instanceof MemoryStore) {
    store.attendance = store.attendance.filter((r) => r.companyId !== demo.id);
    store.helloGreetings = store.helloGreetings.filter((g) => g.companyId !== demo.id);
    for (const [empId, emp] of store.employees.entries()) {
      if (emp.companyId === demo.id) {
        store.employees.delete(empId);
      }
    }
    for (const [uid, usr] of store.users.entries()) {
      if (usr.companyId === demo.id) {
        store.users.delete(uid);
      }
    }
  }

  let demoAdmin = await store.findUserByCompanyIdentifier(demo.id, 'ADMIN');
  if (!demoAdmin) {
    demoAdmin = {
      id: uuidv7(),
      companyId: demo.id,
      email: 'admin@demo.sa',
      employeeCode: 'ADMIN',
      fullName: 'Demo Administrator',
      passwordHash: hashPassword('DemoAdmin@123'),
      role: 'CompanyAdmin',
      active: true,
      mustChangePassword: false,
      themePreference: 'system',
      createdAtUtc: nowIso,
    };
    await store.createUser(demoAdmin);
  } else {
    await store.updateUserPassword(demoAdmin.id, hashPassword('DemoAdmin@123'), false);
  }

  await seedInitialCompaniesAndData(store, demo.id, demoAdmin.id, demoAdmin.fullName, demoAdmin.email, cipher);
  await store.appendAudit({
    companyId: demo.id,
    actorUserId: 'system',
    actorRole: 'System',
    action: 'demo.nightly_reset',
    targetType: 'company',
    targetId: demo.id,
    summary: 'Demo company baseline restored',
  });
}

export async function seedBootstrapFromEnv(store: DataStore, cipher: FieldCipher): Promise<void> {
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) return;
  if ((await store.countUsers()) > 0) return;

  const companyId = uuidv7();
  const nowIso = new Date().toISOString();
  await store.createCompany({
    id: companyId,
    name: 'Demo',
    nameAr: 'نسخة تجريبية',
    slug: 'demo',
    code: DEMO_COMPANY_CODE,
    appName: DEFAULT_APP_NAME,
    workSiteLabel: DEFAULT_WORK_SITE_LABEL,
    isDemo: true,
    defaultTimezone: process.env.DEFAULT_TIMEZONE || 'Asia/Riyadh',
    ...defaultCompanyPolicies(),
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    enabledModules: [...ALL_DEFAULT_MODULES],
    createdAtUtc: nowIso,
    updatedAtUtc: nowIso,
  });

  const userId = uuidv7();
  await store.createUser({
    id: userId,
    companyId,
    email,
    employeeCode: 'ADMIN',
    fullName: 'Workspace Administrator',
    passwordHash: hashPassword(password),
    role: 'SuperAdmin',
    active: true,
    mustChangePassword: false,
    themePreference: 'system',
    createdAtUtc: nowIso,
  });

  await seedInitialCompaniesAndData(store, companyId, userId, 'Workspace Administrator', email, cipher);
}

export async function ensureDefaultAdminSeed(store: DataStore, cipher: FieldCipher): Promise<void> {
  const existingDemo = (await store.findCompanyByCode(DEMO_COMPANY_CODE)) ?? (await store.findCompanyBySlug('demo'));
  const existingDemoAdmin = existingDemo ? await store.findUserByCompanyIdentifier(existingDemo.id, 'ADMIN') : null;
  if (existingDemo && existingDemoAdmin) return;

  const userCount = await store.countUsers();
  const nowIso = new Date().toISOString();

  let companyId = existingDemo?.id;
  if (!companyId) {
    companyId = uuidv7();
    await store.createCompany({
      id: companyId,
      name: 'Demo',
      nameAr: 'نسخة تجريبية',
      slug: 'demo',
      code: DEMO_COMPANY_CODE,
      appName: DEFAULT_APP_NAME,
      workSiteLabel: DEFAULT_WORK_SITE_LABEL,
      isDemo: true,
      defaultTimezone: process.env.DEFAULT_TIMEZONE || 'Asia/Riyadh',
      ...defaultCompanyPolicies(),
      weekendDays: ['FRI', 'SAT'],
      retentionDays: 365,
      enabledModules: [...ALL_DEFAULT_MODULES],
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    });
  }

  const adminEmail = (process.env.DEFAULT_ADMIN_EMAIL || 'admin@demo.sa').trim().toLowerCase();
  const adminPassword = process.env.DEFAULT_ADMIN_PASSWORD || 'DemoAdmin@123';
  const adminUserId = uuidv7();
  await store.createUser({
    id: adminUserId,
    companyId,
    email: adminEmail,
    employeeCode: 'ADMIN',
    fullName: 'Demo Administrator',
    passwordHash: hashPassword(adminPassword),
    role: 'CompanyAdmin',
    active: true,
    mustChangePassword: false,
    themePreference: 'system',
    createdAtUtc: nowIso,
  });

  if (userCount === 0 || (await store.listEmployees(companyId, '', '')).length === 0) {
    await seedInitialCompaniesAndData(store, companyId, adminUserId, 'Demo Administrator', adminEmail, cipher);
  }
}
