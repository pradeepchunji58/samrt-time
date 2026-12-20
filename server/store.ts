import fs from 'node:fs';
import path from 'node:path';
import { FieldCipher, hashPassword, uuidv7 } from './crypto.ts';
import { BASELINE_SCHEMA_VERSION, defaultFeatureFlagsMap } from './version.ts';
import type { CompanyRole, CompanyPermissionMatrix } from './modules/rbac.ts';
export type { CompanyRole, CompanyPermissionMatrix };
import { createSeedRolesForCompany } from './modules/rbac.ts';
import type { DocumentVaultConfigRecord, StoredDocumentRecord, VaultProvider } from './modules/document-vault.ts';
export type { DocumentVaultConfigRecord, StoredDocumentRecord, VaultProvider };
import type { RawSchemaInspection } from './modules/db-lifecycle.ts';

import type {
  AssetActivityRecord,
  AssetAuditCycle,
  AssetAuditEntry,
  AssetCategory,
  AssetConfig,
  AssetCustodyRecord,
  AssetDocumentRecord,
  AssetRecord,
  AssetRequestRecord,
  AssetServiceRecord,
  AssetStatusHistoryRecord,
  Contractor,
  ProjectLocation,
} from './modules/assets.ts';
export type {
  AssetActivityRecord,
  AssetAuditCycle,
  AssetAuditEntry,
  AssetCategory,
  AssetConfig,
  AssetCustodyRecord,
  AssetDocumentRecord,
  AssetRecord,
  AssetRequestRecord,
  AssetServiceRecord,
  AssetStatusHistoryRecord,
  Contractor,
  ProjectLocation,
};

export type Role =
  | 'SuperAdmin'
  | 'CompanyAdmin'
  | 'ProjectAdmin'
  | 'ProjectManager'
  | 'HR'
  | 'Manager'
  | 'Employee'
  | 'User'
  | 'AssetManager'
  | 'StoreKeeper'
  | 'ProjectITAdmin'
  | 'DepartmentHead'
  | 'Auditor';
export type ThemePreference = 'light' | 'dark' | 'system';

export const DEFAULT_APP_NAME = 'Workspace';
export const DEFAULT_WORK_SITE_LABEL = 'Project';
export const DEFAULT_TDC_COMPANY_NAME = 'TDC Head Office';
export const DEFAULT_TDC_COMPANY_NAME_AR = 'المقر الرئيسي لـ TDC';
export const LEGACY_DEFAULT_COMPANY_NAMES = [
  'tdc',
  'yanbu',
  'tdc yanbu',
  'tdc yanbu project',
  'workspace hq',
  'workspace',
];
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

export type PunchChannel = 'web' | 'mobile' | 'qr';
export type EarlyCheckoutReasonMode = 'early_only' | 'always' | 'never';

export interface ShiftConfig {
  startLocal: string;
  endLocal: string;
  graceMinutes: number;
}

export interface CompanyShift {
  id: string;
  companyId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  type: 'day' | 'night' | 'flexible';
  startLocal: string;
  endLocal: string;
  crossMidnight: boolean;
  graceMinutes: number;
  overtimeAllowed: boolean;
  allowedPunchSources?: PunchChannel[];
  effectiveFrom: string;
  effectiveTo?: string;
  workSiteId?: string;
  active: boolean;
  createdAtUtc: string;
  updatedAtUtc?: string;
}

export interface ShiftRosterAssignment {
  id: string;
  companyId: string;
  employeeId: string;
  employeeName: string;
  shiftId: string;
  shiftCode: string;
  workDateLocal: string;
  status: 'draft' | 'published' | 'off' | 'locked';
  assignedBy: string;
  assignedByName: string;
  updatedAtUtc: string;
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
  locationTrackingEnabled?: boolean;
  enabledModules: string[];
  departments: string[];
  defaultShift: ShiftConfig;
  signInPolicy: SignInPolicy;
  emailSettings: EmailSettings;
  onboardingConfig?: OnboardingConfig;
  photoSettings?: PhotoSettings;
  attendanceWorkflow?: AttendanceWorkflowConfig;
  featureFlags?: Record<string, boolean>;
  hideSoonBadges?: boolean;
  allowFutureBulkAttendance?: boolean;
  allowEmulatorPunches?: boolean;
  earlyCheckoutReasonMode?: EarlyCheckoutReasonMode;
  appealMaxDaysBack?: number;
  appealTwoStageApproval?: boolean;
  allowedPunchSources?: PunchChannel[];
  menuVersion?: string;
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
  baselineVersion?: string;
  baselineChecksum?: string;
  baselineRecordedAtUtc?: string;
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
    hideSoonBadges: Boolean(c.hideSoonBadges),
    ...(c.allowFutureBulkAttendance !== undefined
      ? { allowFutureBulkAttendance: Boolean(c.allowFutureBulkAttendance) }
      : {}),
    allowEmulatorPunches: c.allowEmulatorPunches !== undefined ? Boolean(c.allowEmulatorPunches) : Boolean(c.isDemo),
    earlyCheckoutReasonMode: c.earlyCheckoutReasonMode || 'never',
    appealMaxDaysBack:
      typeof c.appealMaxDaysBack === 'number' && Number.isFinite(c.appealMaxDaysBack) && c.appealMaxDaysBack >= 1
        ? Math.min(90, Math.round(c.appealMaxDaysBack))
        : 7,
    appealTwoStageApproval: Boolean(c.appealTwoStageApproval),
    allowedPunchSources:
      Array.isArray(c.allowedPunchSources) && c.allowedPunchSources.length > 0
        ? c.allowedPunchSources
        : ['web', 'mobile', 'qr'],
    locationTrackingEnabled: c.locationTrackingEnabled !== false,
    menuVersion: c.menuVersion,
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
  allowedPunchSources?: PunchChannel[];
  qrSecret?: string;
  qrUpdatedAtUtc?: string;
  defaultShiftId?: string;
  shiftStartLocal: string;
  shiftEndLocal: string;
  weekendDaysOverride?: string[];
  managerId?: string;
  managerName?: string;
  contactPhone?: string;
  notes?: string;
  isSample?: boolean;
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
  designation?: string;
  dob?: string;
  nationality?: string;
  gender?: string;
  address?: string;
  secondaryPhone?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  emergencyContactRelation?: string;
  profileSubmissionStatus?: 'Draft' | 'Submitted' | 'ChangesRequested' | 'Approved' | 'Rejected';
  profileReviewComment?: string;
  profileUpdatedAtUtc?: string;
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
  employeeType?: 'TDC' | 'Contractor';
  contractorId?: string;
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
    adapter: 'memory' | 'duckdb' | 'mongo' | 'mysql' | 'postgres';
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
  'leave',
  'payroll',
  'offboarding',
  'projects',
  'assets',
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

export function getEnvSmtpDefaults(): EmailSettings {
  const host = (process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT || 587) || 587;
  const username = (process.env.SMTP_USER || process.env.SMTP_USERNAME || '').trim();
  const fromEmail = (process.env.SMTP_FROM || username || '').trim();
  const useTls =
    process.env.SMTP_SECURE !== undefined
      ? process.env.SMTP_SECURE === 'true' || process.env.SMTP_TLS !== 'false'
      : port === 465 || port === 587;
  return {
    enabled: Boolean(host && fromEmail),
    provider: 'smtp',
    host,
    port,
    username,
    fromEmail,
    useTls,
    hasPassword: Boolean(process.env.SMTP_PASS || process.env.SMTP_PASSWORD),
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
  | 'locationTrackingEnabled'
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
    emailSettings: getEnvSmtpDefaults(),
    onboardingConfig: defaultOnboardingConfig(),
    locationRetentionDays: 30,
    locationTrackingEnabled: true,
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
  source?: 'web' | 'mobile' | 'manual' | 'biometric' | 'kiosk' | 'qr' | 'Appeal' | 'emulator';
  sourceLabel?: string;
  isEmulator?: boolean;
  workDateLocal?: string;
  bulkStatus?: 'Full Day' | 'Off Day' | 'Absent';
  bulkBatchId?: string;
  bulkActorUserId?: string;
  bulkActorName?: string;
  bulkSavedAtUtc?: string;
  idempotencyKey?: string;
  supersededAtUtc?: string;
  supersededById?: string;
  supersededByUserId?: string;
  fieldActivityId?: string;
  fieldActivityCategory?: 'Field visit' | 'Government office' | 'Client site' | 'Other';
  fieldActivityStatus?: 'pending' | 'approved' | 'rejected';
  earlyCheckoutReason?: string;
  appealId?: string;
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

export interface TableColumnPreference {
  id: string;
  companyId: string;
  userId: string;
  tableKey: string;
  visibleColumns: string[];
  columnOrder: string[];
  updatedAtUtc: string;
}

export type AttendanceAppealReasonCode =
  | 'forgot_punch'
  | 'gps_signal_issue'
  | 'device_issue'
  | 'field_visit'
  | 'shift_exception'
  | 'other';

export type AttendanceAppealStatus =
  | 'pending'
  | 'pending_stage2'
  | 'approved'
  | 'rejected'
  | 'returned';

export interface AttendanceAppealRecord {
  id: string;
  companyId: string;
  employeeId: string;
  employeeUserId: string;
  employeeName: string;
  employeeCode?: string;
  workSiteId: string;
  workSiteName: string;
  siteTimezone: string;
  workDateLocal: string;
  claimedCheckInLocal: string;
  claimedCheckOutLocal: string;
  claimedCheckInUtc: string;
  claimedCheckOutUtc: string;
  workedMinutes: number;
  reasonCode: AttendanceAppealReasonCode;
  reasonNote: string;
  proofDocumentId?: string;
  proofFileName?: string;
  status: AttendanceAppealStatus;
  stage1By?: string;
  stage1ByName?: string;
  stage1AtUtc?: string;
  stage1Note?: string;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAtUtc?: string;
  decisionComment?: string;
  attendanceRecordId?: string;
  createdAtUtc: string;
  updatedAtUtc: string;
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

export interface PersistedSessionRecord {
  id: string;
  tokenHash: string;
  scope: 'workspace' | 'onboarding';
  sessionKind: 'web' | 'mobile';
  userId: string;
  companyId: string;
  activeCompanyId: string;
  invitationId?: string;
  email: string;
  fullName: string;
  role: Role;
  projectScope?: 'all' | 'assigned';
  assignedProjectIds?: string[];
  permissions: string[];
  mustChangePassword: boolean;
  themePreference: ThemePreference;
  languagePreference?: 'en' | 'ar';
  deviceLabel: string;
  deviceId?: string;
  platform?: string;
  appVersion?: string;
  pushToken?: string;
  userAgent: string;
  ipAddress: string;
  createdAtMs: number;
  lastSeenAtMs: number;
  idleExpiresAtMs: number;
  absoluteExpiresAtMs: number;
  customIdleMs?: number;
  revokedAtUtc: string | null;
}

export interface LocationPingRecord {
  id: string;
  companyId: string;
  employeeId: string;
  userId: string;
  workSiteId: string;
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  insideZone?: boolean;
  capturedAtUtc: string;
  receivedAtUtc: string;
}

export interface DataStore {
  readonly adapterName: 'memory' | 'duckdb' | 'mongo' | 'mysql' | 'postgres';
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
  findEmployeeByUserId?(companyId: string, userId: string): Promise<EmployeeRecord | null>;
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
      employeeType?: 'TDC' | 'Contractor';
      contractorId?: string | null;
      role?: Role;
      assignedProjectIds?: string[];
      designation?: string;
      dob?: string;
      nationality?: string;
      gender?: string;
      address?: string;
      secondaryPhone?: string;
      emergencyContactName?: string;
      emergencyContactPhone?: string;
      emergencyContactRelation?: string;
      profileSubmissionStatus?: 'Draft' | 'Submitted' | 'ChangesRequested' | 'Approved' | 'Rejected';
      profileReviewComment?: string;
      profileUpdatedAtUtc?: string;
      employeeCode?: string;
      active?: boolean;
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
  ensureSchema?(): Promise<void>;
  inspectRawSchema?(): Promise<RawSchemaInspection>;
  withTransaction?<T>(fn: () => Promise<T>): Promise<T>;
  countCollections(): Promise<Record<string, number>>;
  exportAllCollections(companyIdFilter?: string): Promise<ExportedCollectionMap>;
  importCollectionRecords(
    collectionName: string,
    records: Record<string, unknown>[],
    opts?: { mode?: 'replace' | 'merge'; companyIdFilter?: string },
  ): Promise<number>;
  listCompanyRoles(companyId: string): Promise<CompanyRole[]>;
  getCompanyRoleById(companyId: string, roleId: string): Promise<CompanyRole | null>;
  createCompanyRole(role: CompanyRole): Promise<void>;
  updateCompanyRole(role: CompanyRole): Promise<void>;
  deleteCompanyRole(companyId: string, roleId: string): Promise<boolean>;
  getCompanyPermissionMatrix(companyId: string): Promise<CompanyPermissionMatrix | null>;
  saveCompanyPermissionMatrix(matrix: CompanyPermissionMatrix): Promise<void>;

  listCompanyShifts(companyId: string): Promise<CompanyShift[]>;
  getCompanyShiftById(companyId: string, shiftId: string): Promise<CompanyShift | null>;
  createCompanyShift(shift: CompanyShift): Promise<void>;
  updateCompanyShift(shift: CompanyShift): Promise<void>;
  deleteCompanyShift(companyId: string, shiftId: string): Promise<boolean>;

  listShiftRoster(companyId: string, monthStr?: string): Promise<ShiftRosterAssignment[]>;
  upsertShiftRoster(assignment: ShiftRosterAssignment): Promise<void>;

  listDocumentVaultConfigs(companyId: string): Promise<DocumentVaultConfigRecord[]>;
  getDocumentVaultConfig(companyId: string, provider: VaultProvider): Promise<DocumentVaultConfigRecord | null>;
  upsertDocumentVaultConfig(record: DocumentVaultConfigRecord): Promise<void>;
  deleteDocumentVaultConfig(companyId: string, provider: VaultProvider): Promise<boolean>;

  listStoredDocuments(companyId: string, filter?: { employeeId?: string; docType?: string }): Promise<StoredDocumentRecord[]>;
  getStoredDocumentById(companyId: string, docId: string): Promise<StoredDocumentRecord | null>;
  getStoredDocumentByLegacyFileId(companyId: string, legacyFileId: string): Promise<StoredDocumentRecord | null>;
  createStoredDocument(doc: StoredDocumentRecord): Promise<void>;
  updateStoredDocument(doc: StoredDocumentRecord): Promise<void>;

  getAssetConfig(companyId: string): Promise<AssetConfig | null>;
  saveAssetConfig(config: AssetConfig): Promise<void>;

  listAssetCategories(companyId: string): Promise<AssetCategory[]>;
  upsertAssetCategory(cat: AssetCategory): Promise<void>;
  deleteAssetCategory(companyId: string, categoryId: string): Promise<boolean>;

  listProjectLocations(companyId: string, projectId?: string): Promise<ProjectLocation[]>;
  upsertProjectLocation(loc: ProjectLocation): Promise<void>;
  deleteProjectLocation(companyId: string, locationId: string): Promise<boolean>;

  listContractors(companyId: string): Promise<Contractor[]>;
  upsertContractor(contractor: Contractor): Promise<void>;
  deleteContractor(companyId: string, contractorId: string): Promise<boolean>;

  listAssets(companyId: string): Promise<AssetRecord[]>;
  getAssetById(companyId: string, assetId: string): Promise<AssetRecord | null>;
  findAssetByQrToken(qrToken: string): Promise<AssetRecord | null>;
  upsertAsset(asset: AssetRecord): Promise<void>;
  deleteAsset(companyId: string, assetId: string): Promise<boolean>;

  listAssetCustodies(companyId: string, assetId?: string): Promise<AssetCustodyRecord[]>;
  upsertAssetCustody(custody: AssetCustodyRecord): Promise<void>;

  listAssetStatusHistory(companyId: string, assetId?: string): Promise<AssetStatusHistoryRecord[]>;
  appendAssetStatusHistory(rec: AssetStatusHistoryRecord): Promise<void>;

  listAssetServices(companyId: string, assetId?: string): Promise<AssetServiceRecord[]>;
  upsertAssetService(svc: AssetServiceRecord): Promise<void>;
  deleteAssetService(companyId: string, serviceId: string): Promise<boolean>;

  listAssetDocuments(companyId: string, assetId?: string): Promise<AssetDocumentRecord[]>;
  upsertAssetDocument(doc: AssetDocumentRecord): Promise<void>;
  deleteAssetDocument(companyId: string, docId: string): Promise<boolean>;

  listAssetAuditCycles(companyId: string): Promise<AssetAuditCycle[]>;
  upsertAssetAuditCycle(cycle: AssetAuditCycle): Promise<void>;
  listAssetAuditEntries(companyId: string, cycleId?: string): Promise<AssetAuditEntry[]>;
  upsertAssetAuditEntry(entry: AssetAuditEntry): Promise<void>;

  listAssetActivities(companyId: string, assetId?: string): Promise<AssetActivityRecord[]>;
  appendAssetActivity(act: AssetActivityRecord): Promise<void>;

  listAssetRequests(companyId: string): Promise<AssetRequestRecord[]>;
  upsertAssetRequest(req: AssetRequestRecord): Promise<void>;

  getTableColumnPreference(companyId: string, userId: string, tableKey: string): Promise<TableColumnPreference | null>;
  saveTableColumnPreference(pref: TableColumnPreference): Promise<void>;
  deleteTableColumnPreference(companyId: string, userId: string, tableKey: string): Promise<boolean>;

  listAttendanceAppeals(
    companyId: string,
    filter?: { employeeId?: string; status?: AttendanceAppealStatus },
  ): Promise<AttendanceAppealRecord[]>;
  getAttendanceAppealById(companyId: string, appealId: string): Promise<AttendanceAppealRecord | null>;
  upsertAttendanceAppeal(appeal: AttendanceAppealRecord): Promise<void>;

  clearCollections(opts?: { companyIdFilter?: string }): Promise<void>;

  saveLocationPing(ping: LocationPingRecord): Promise<void>;
  listLocationPings(
    companyId: string,
    opts?: { employeeId?: string; sinceUtc?: string; limit?: number },
  ): Promise<LocationPingRecord[]>;
  purgeLocationPingsBefore(companyId: string, cutoffUtc: string): Promise<number>;

  saveSessionRecord?(rec: PersistedSessionRecord): Promise<void>;
  getSessionRecordByTokenHash?(tokenHash: string): Promise<PersistedSessionRecord | null>;
  revokeSessionRecordByTokenHash?(tokenHash: string): Promise<void>;
}

export interface MenuEntryDescriptor {
  id: string;
  moduleId?: string;
  groupId: string;
  groupLabelEn: string;
  groupLabelAr: string;
  groupIcon: string;
  groupOrder: number;
  subGroup?: string;
  subGroupAr?: string;
  labelEn: string;
  labelAr: string;
  icon: string;
  path: string;
  permission: string;
  defaultRoles?: Role[];
  featureFlag?: string;
  status: 'built' | 'placeholder';
  hidden?: boolean;
  order: number;
}

export interface MenuGroupDTO {
  groupId: string;
  labelEn: string;
  labelAr: string;
  icon: string;
  order: number;
  subGroup?: string;
  subGroupAr?: string;
  items: MenuEntryDescriptor[];
}

export interface ModuleDescriptor {
  id: string;
  name: string;
  dependencies: string[];
  permissions: { code: string; description: string }[];
  menuEntries: MenuEntryDescriptor[];
}

export const LEGACY_ROUTE_REDIRECTS: Record<string, string> = {
  '/monitoring': '/projects/dashboard',
  '/attendance': '/attendance/records',
  '/scheduling': '/attendance/time-policy',
  '/geofence': '/settings/work-sites-geofences',
  '/employees': '/teams/employees',
  '/teams/employees/add': '/onboarding/candidates',
  '/invitations': '/onboarding/dashboard',
  '/onboarding/tasks': '/my-space/documents',
  '/worksites': '/settings/work-sites-geofences',
  '/settings': '/settings/company-profile',
  '/assets': '/assets/dashboard',
  '/assets/register': '/assets/list',
};

export function resolveLegacyRoute(rawPath: string, role?: Role): string {
  const clean = (rawPath || '/').split('?')[0].replace(/\/+$/, '') || '/';
  if (clean === '/') {
    return role === 'Employee' ? '/attendance/my' : '/attendance/dashboard';
  }
  return LEGACY_ROUTE_REDIRECTS[clean] || clean;
}

export const REGISTERED_MODULES: ModuleDescriptor[] = [
  {
    id: 'companies',
    name: 'Companies & Tenant Settings',
    dependencies: [],
    permissions: [
      { code: 'companies:read', description: 'View company configuration and access roles' },
      { code: 'companies:settings', description: 'Update company timezone, weekend, retention, and modules' },
      { code: 'mobile_emulator:use', description: 'Use mobile emulator' },
    ],
    menuEntries: [
      {
        id: 'settings-company-profile',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Company Profile',
        labelAr: 'ملف الشركة',
        icon: 'building',
        path: '/settings/company-profile',
        permission: 'companies:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        status: 'built',
        order: 91,
      },
      {
        id: 'settings-email',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Email (SMTP)',
        labelAr: 'البريد الإلكتروني',
        icon: 'mail',
        path: '/settings/email',
        permission: 'companies:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        status: 'built',
        order: 93,
      },
      {
        id: 'settings-roles',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Roles and Access',
        labelAr: 'الأدوار والصلاحيات',
        icon: 'shield',
        path: '/settings/roles-access',
        permission: 'companies:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        status: 'built',
        order: 94,
      },
      {
        id: 'settings-document-vault',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Document Vault',
        labelAr: 'خزنة المستندات',
        icon: 'lock',
        path: '/settings/document-vault',
        permission: 'companies:settings',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin'],
        featureFlag: 'documentVault',
        status: 'built',
        order: 94.5,
      },
      {
        id: 'settings-mobile-emulator',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Mobile Emulator',
        labelAr: 'محاكي الجوال',
        icon: 'smartphone',
        path: '/settings/mobile-emulator',
        permission: 'mobile_emulator:use',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin'],
        status: 'built',
        order: 97,
      },
      {
        id: 'management-presentation',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Management Presentation',
        labelAr: 'العرض التقديمي للإدارة',
        icon: 'presentation',
        path: '/management-presentation',
        permission: 'companies:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        status: 'built',
        hidden: true,
        order: 97.5,
      },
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
    id: 'worksites',
    name: 'Work Sites & Geofence Zones',
    dependencies: ['companies'],
    permissions: [
      { code: 'worksites:read', description: 'View office and remote-area work sites' },
      { code: 'worksites:write', description: 'Create and configure work sites' },
    ],
    menuEntries: [
      {
        id: 'settings-sites-geofences',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Work Sites and Geofence Zones',
        labelAr: 'مواقع العمل والنطاقات الجغرافية',
        icon: 'mapPin',
        path: '/settings/work-sites-geofences',
        permission: 'worksites:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin'],
        status: 'built',
        order: 92,
      },
    ],
  },
  {
    id: 'employees',
    name: 'Teams & Employees',
    dependencies: ['companies', 'worksites'],
    permissions: [
      { code: 'employees:read', description: 'View and search employee directory' },
      { code: 'employees:write', description: 'Onboard employees with encrypted PII and consent' },
      { code: 'employees:view_sensitive', description: 'View full National ID / Iqama numbers' },
      { code: 'profile:self', description: 'Manage own profile update draft and personal documents' },
    ],
    menuEntries: [
      {
        id: 'my-space-documents',
        groupId: 'my_space',
        groupLabelEn: 'My Space',
        groupLabelAr: 'مساحتي',
        groupIcon: 'userCheck',
        groupOrder: 5,
        labelEn: 'My Documents',
        labelAr: 'مستنداتي',
        icon: 'fileText',
        path: '/my-space/documents',
        permission: 'profile:self',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager', 'Employee'],
        featureFlag: 'my_space',
        status: 'built',
        order: 5.3,
      },
      {
        id: 'my-space-profile',
        groupId: 'my_space',
        groupLabelEn: 'My Space',
        groupLabelAr: 'مساحتي',
        groupIcon: 'userCheck',
        groupOrder: 5,
        labelEn: 'Profile Update',
        labelAr: 'تحديث الملف الشخصي',
        icon: 'userCog',
        path: '/my-space/profile',
        permission: 'profile:self',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager', 'Employee'],
        featureFlag: 'my_space',
        status: 'built',
        order: 5.4,
      },
      {
        id: 'teams-employees-all',
        groupId: 'teams',
        groupLabelEn: 'Teams',
        groupLabelAr: 'الفرق',
        groupIcon: 'users',
        groupOrder: 10,
        subGroup: 'Employees',
        subGroupAr: 'الموظفون',
        labelEn: 'All employees',
        labelAr: 'جميع الموظفين',
        icon: 'users',
        path: '/teams/employees',
        permission: 'employees:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        status: 'built',
        order: 11,
      },
      {
        id: 'teams-employees-documents',
        groupId: 'teams',
        groupLabelEn: 'Teams',
        groupLabelAr: 'الفرق',
        groupIcon: 'users',
        groupOrder: 10,
        subGroup: 'Employees',
        subGroupAr: 'الموظفون',
        labelEn: 'Documents',
        labelAr: 'المستندات',
        icon: 'fileText',
        path: '/teams/employees/documents',
        permission: 'employees:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        status: 'built',
        order: 13,
      },
      {
        id: 'teams-employees-profile-updates',
        groupId: 'teams',
        groupLabelEn: 'Teams',
        groupLabelAr: 'الفرق',
        groupIcon: 'users',
        groupOrder: 10,
        subGroup: 'Employees',
        subGroupAr: 'الموظفون',
        labelEn: 'Profile updates',
        labelAr: 'تحديثات الملف الشخصي',
        icon: 'userCheck',
        path: '/teams/employees/profile-updates',
        permission: 'employees:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        status: 'built',
        order: 14,
      },
    ],
  },
  {
    id: 'attendance',
    name: 'Attendance & Rules Engine',
    dependencies: ['companies', 'worksites', 'employees'],
    permissions: [
      { code: 'attendance:read', description: 'View attendance punches and daily timeline' },
      { code: 'attendance:checkin', description: 'Check in, break, and check out' },
      { code: 'attendance.bulk', description: 'Bulk mark or replace attendance across multiple employees and days' },
      { code: 'attendance:review', description: 'Approve/reject punches, lock payroll months, and run auto-close' },
      { code: 'attendance:approve_stage1', description: 'Stage 1 project daily attendance approval and bulk verification' },
      { code: 'attendance:approve_stage2', description: 'Stage 2 project manager period approval, return, and field activity decisions' },
      { code: 'attendance:appeal_own', description: 'Submit and view own attendance appeals' },
      { code: 'attendance:appeals_read', description: 'View employee attendance appeals queue' },
      { code: 'attendance:appeals_approve', description: 'Approve, reject, or return employee attendance appeals' },
      { code: 'attendance:report_read', description: 'View and export multi-month attendance reports' },
    ],
    menuEntries: [
      {
        id: 'attendance-my',
        groupId: 'my_space',
        groupLabelEn: 'My Space',
        groupLabelAr: 'مساحتي',
        groupIcon: 'userCheck',
        groupOrder: 5,
        labelEn: 'My Attendance',
        labelAr: 'حضوري',
        icon: 'clock',
        path: '/attendance/my',
        permission: 'attendance:checkin',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager', 'Employee'],
        status: 'built',
        order: 5.1,
      },
      {
        id: 'my-space-attendance-history',
        groupId: 'my_space',
        groupLabelEn: 'My Space',
        groupLabelAr: 'مساحتي',
        groupIcon: 'userCheck',
        groupOrder: 5,
        labelEn: 'My Attendance History',
        labelAr: 'سجل حضوري',
        icon: 'history',
        path: '/my-space/attendance-history',
        permission: 'attendance:checkin',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager', 'Employee'],
        featureFlag: 'my_space',
        status: 'built',
        order: 5.2,
      },
      {
        id: 'attendance-dashboard',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Attendance Dashboard',
        labelAr: 'لوحة الحضور',
        icon: 'layoutDashboard',
        path: '/attendance/dashboard',
        permission: 'attendance:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        status: 'built',
        order: 20,
      },
      {
        id: 'attendance-list',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Attendances',
        labelAr: 'سجلات الحضور',
        icon: 'listChecks',
        path: '/attendance/records',
        permission: 'attendance:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        status: 'built',
        order: 21,
      },
      {
        id: 'attendance-bulk',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Bulk Attendance',
        labelAr: 'التحضير الجماعي',
        icon: 'checkSquare',
        path: '/attendance/bulk',
        permission: 'attendance.bulk',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager'],
        featureFlag: 'bulk_attendance',
        status: 'built',
        order: 22,
      },
      {
        id: 'attendance-appeals',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Attendance Appeals',
        labelAr: 'تظلمات الحضور',
        icon: 'rotateCcw',
        path: '/attendance/appeals',
        permission: 'attendance:appeals_read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        featureFlag: 'attendance_appeals',
        status: 'built',
        order: 23,
      },
      {
        id: 'attendance-requests',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Attendance Requests',
        labelAr: 'طلبات الحضور',
        icon: 'fileCheck',
        path: '/attendance/requests',
        permission: 'attendance:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        status: 'built',
        order: 24,
      },
      {
        id: 'attendance-report',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Attendance Report',
        labelAr: 'تقرير الحضور',
        icon: 'fileSpreadsheet',
        path: '/attendance/report',
        permission: 'attendance:report_read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        featureFlag: 'attendance_report',
        status: 'built',
        order: 25,
      },
      {
        id: 'attendance-late',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Late Arrivals',
        labelAr: 'المتأخرون',
        icon: 'alertTriangle',
        path: '/attendance/late-arrivals',
        permission: 'attendance:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        status: 'built',
        order: 26,
      },
      {
        id: 'attendance-early',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Early Departures',
        labelAr: 'المغادرون مبكراً',
        icon: 'logOut',
        path: '/attendance/early-departures',
        permission: 'attendance:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        status: 'built',
        order: 27,
      },
      {
        id: 'attendance-monthly',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Monthly Summary',
        labelAr: 'الملخص الشهري',
        icon: 'barChart',
        path: '/attendance/monthly-summary',
        permission: 'attendance:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        status: 'built',
        order: 28,
      },
      {
        id: 'attendance-logs',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Check-in/Check-out Logs',
        labelAr: 'سجل الدخول والخروج',
        icon: 'fingerprint',
        path: '/attendance/logs',
        permission: 'attendance:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        status: 'built',
        order: 29,
      },
      {
        id: 'attendance-shifts',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Shifts',
        labelAr: 'الورديات',
        icon: 'calendarDays',
        path: '/attendance/shifts',
        permission: 'scheduling:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin'],
        featureFlag: 'attendance_shifts',
        status: 'built',
        order: 29.1,
      },
      {
        id: 'attendance-shift-roster',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Shift Roster',
        labelAr: 'جدول الورديات',
        icon: 'table',
        path: '/attendance/shift-roster',
        permission: 'scheduling:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager'],
        featureFlag: 'attendance_shift_roster',
        status: 'built',
        order: 29.2,
      },
    ],
  },
  {
    id: 'scheduling',
    name: 'Time Policy, Roster & Holidays',
    dependencies: ['companies', 'employees'],
    permissions: [
      { code: 'scheduling:read', description: 'View shifts, roster calendar, holidays, and Ramadan schedules' },
      { code: 'scheduling:write', description: 'Create shifts, assign schedules, publish rosters, and approve swaps' },
    ],
    menuEntries: [
      {
        id: 'attendance-time-policy',
        groupId: 'attendance',
        groupLabelEn: 'Attendance',
        groupLabelAr: 'الحضور',
        groupIcon: 'clock',
        groupOrder: 20,
        labelEn: 'Time Policy',
        labelAr: 'سياسة الوقت',
        icon: 'sliders',
        path: '/attendance/time-policy',
        permission: 'scheduling:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        featureFlag: 'scheduling',
        status: 'built',
        order: 29.3,
      },
      {
        id: 'leave-public-holidays',
        groupId: 'leave',
        groupLabelEn: 'Leave',
        groupLabelAr: 'الإجازات',
        groupIcon: 'calendar',
        groupOrder: 30,
        labelEn: 'Public Holidays',
        labelAr: 'العطلات الرسمية',
        icon: 'calendarDays',
        path: '/leave/public-holidays',
        permission: 'scheduling:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        featureFlag: 'menu_leave',
        status: 'built',
        order: 37,
      },
    ],
  },
  {
    id: 'leave',
    name: 'Leave Management',
    dependencies: ['companies', 'employees'],
    permissions: [
      { code: 'leave:request_own', description: 'Submit and view own leave requests' },
      { code: 'leave:read', description: 'View team/company leave dashboard, requests, and balances' },
      { code: 'leave:manage', description: 'Configure leave allocations, restricted periods, and policies' },
    ],
    menuEntries: [
      {
        id: 'leave-dashboard',
        groupId: 'leave',
        groupLabelEn: 'Leave',
        groupLabelAr: 'الإجازات',
        groupIcon: 'calendar',
        groupOrder: 30,
        labelEn: 'Leave Dashboard',
        labelAr: 'لوحة الإجازات',
        icon: 'layoutDashboard',
        path: '/leave/dashboard',
        permission: 'leave:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        featureFlag: 'menu_leave',
        status: 'placeholder',
        order: 31,
      },
      {
        id: 'leave-my-requests',
        groupId: 'leave',
        groupLabelEn: 'Leave',
        groupLabelAr: 'الإجازات',
        groupIcon: 'calendar',
        groupOrder: 30,
        labelEn: 'My Leave Requests',
        labelAr: 'طلباتي للإجازات',
        icon: 'calendarPlus',
        path: '/leave/my-requests',
        permission: 'leave:request_own',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager', 'Employee'],
        featureFlag: 'menu_leave',
        status: 'placeholder',
        order: 32,
      },
      {
        id: 'leave-requests',
        groupId: 'leave',
        groupLabelEn: 'Leave',
        groupLabelAr: 'الإجازات',
        groupIcon: 'calendar',
        groupOrder: 30,
        labelEn: 'Leave Requests',
        labelAr: 'طلبات الإجازات',
        icon: 'clipboardCheck',
        path: '/leave/requests',
        permission: 'leave:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        featureFlag: 'menu_leave',
        status: 'placeholder',
        order: 33,
      },
      {
        id: 'leave-allocation',
        groupId: 'leave',
        groupLabelEn: 'Leave',
        groupLabelAr: 'الإجازات',
        groupIcon: 'calendar',
        groupOrder: 30,
        labelEn: 'Leave Allocation Requests',
        labelAr: 'طلبات تخصيص الإجازات',
        icon: 'layers',
        path: '/leave/allocation-requests',
        permission: 'leave:manage',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        featureFlag: 'menu_leave',
        status: 'placeholder',
        order: 34,
      },
      {
        id: 'leave-balance',
        groupId: 'leave',
        groupLabelEn: 'Leave',
        groupLabelAr: 'الإجازات',
        groupIcon: 'calendar',
        groupOrder: 30,
        labelEn: 'Leave Balance',
        labelAr: 'رصيد الإجازات',
        icon: 'scale',
        path: '/leave/balance',
        permission: 'leave:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        featureFlag: 'menu_leave',
        status: 'placeholder',
        order: 35,
      },
      {
        id: 'leave-restricted',
        groupId: 'leave',
        groupLabelEn: 'Leave',
        groupLabelAr: 'الإجازات',
        groupIcon: 'calendar',
        groupOrder: 30,
        labelEn: 'Restricted Leave Period',
        labelAr: 'فترات حظر الإجازات',
        icon: 'ban',
        path: '/leave/restricted-periods',
        permission: 'leave:manage',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        featureFlag: 'menu_leave',
        status: 'placeholder',
        order: 36,
      },
      {
        id: 'leave-config',
        groupId: 'leave',
        groupLabelEn: 'Leave',
        groupLabelAr: 'الإجازات',
        groupIcon: 'calendar',
        groupOrder: 30,
        labelEn: 'Configuration',
        labelAr: 'إعدادات الإجازات',
        icon: 'settings',
        path: '/leave/configuration',
        permission: 'leave:manage',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        featureFlag: 'menu_leave',
        status: 'placeholder',
        order: 38,
      },
    ],
  },
  {
    id: 'payroll',
    name: 'Payroll & Compensation',
    dependencies: ['companies', 'employees', 'attendance'],
    permissions: [
      { code: 'payroll:payslips_own', description: 'View own pay slips' },
      { code: 'payroll:requests_own', description: 'Submit and track own loans, advances, and reimbursements' },
      { code: 'payroll:read', description: 'View payroll dashboard, contracts, and visa expiry tracking' },
      { code: 'payroll:reports', description: 'Export payroll and attendance summary reports' },
      { code: 'payroll:manage', description: 'Configure payroll rules and run payroll batches' },
    ],
    menuEntries: [
      {
        id: 'payroll-dashboard',
        groupId: 'payroll',
        groupLabelEn: 'Payroll',
        groupLabelAr: 'الرواتب',
        groupIcon: 'wallet',
        groupOrder: 40,
        labelEn: 'Payroll Dashboard',
        labelAr: 'لوحة الرواتب',
        icon: 'layoutDashboard',
        path: '/payroll/dashboard',
        permission: 'payroll:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        featureFlag: 'menu_payroll',
        status: 'placeholder',
        order: 41,
      },
      {
        id: 'payroll-payslips',
        groupId: 'payroll',
        groupLabelEn: 'Payroll',
        groupLabelAr: 'الرواتب',
        groupIcon: 'wallet',
        groupOrder: 40,
        labelEn: 'Pay Slips',
        labelAr: 'قسائم الراتب',
        icon: 'receipt',
        path: '/payroll/payslips',
        permission: 'payroll:payslips_own',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager', 'Employee'],
        featureFlag: 'menu_payroll',
        status: 'placeholder',
        order: 42,
      },
      {
        id: 'payroll-loans',
        groupId: 'payroll',
        groupLabelEn: 'Payroll',
        groupLabelAr: 'الرواتب',
        groupIcon: 'wallet',
        groupOrder: 40,
        labelEn: 'Loans and Salary Advances',
        labelAr: 'القروض والسلف',
        icon: 'banknote',
        path: '/payroll/loans',
        permission: 'payroll:requests_own',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager', 'Employee'],
        featureFlag: 'menu_payroll',
        status: 'placeholder',
        order: 43,
      },
      {
        id: 'payroll-reimbursements',
        groupId: 'payroll',
        groupLabelEn: 'Payroll',
        groupLabelAr: 'الرواتب',
        groupIcon: 'wallet',
        groupOrder: 40,
        labelEn: 'Reimbursements',
        labelAr: 'المصروفات المستردة',
        icon: 'creditCard',
        path: '/payroll/reimbursements',
        permission: 'payroll:requests_own',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager', 'Employee'],
        featureFlag: 'menu_payroll',
        status: 'placeholder',
        order: 44,
      },
      {
        id: 'payroll-contracts',
        groupId: 'payroll',
        groupLabelEn: 'Payroll',
        groupLabelAr: 'الرواتب',
        groupIcon: 'wallet',
        groupOrder: 40,
        labelEn: 'Contracts',
        labelAr: 'العقود',
        icon: 'fileSignature',
        path: '/payroll/contracts',
        permission: 'payroll:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        featureFlag: 'menu_payroll',
        status: 'placeholder',
        order: 45,
      },
      {
        id: 'payroll-contract-details',
        groupId: 'payroll',
        groupLabelEn: 'Payroll',
        groupLabelAr: 'الرواتب',
        groupIcon: 'wallet',
        groupOrder: 40,
        labelEn: 'Contract Details',
        labelAr: 'تفاصيل العقد',
        icon: 'fileText',
        path: '/payroll/contract-details',
        permission: 'payroll:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        featureFlag: 'menu_payroll',
        status: 'placeholder',
        order: 46,
      },
      {
        id: 'payroll-visa-expiring',
        groupId: 'payroll',
        groupLabelEn: 'Payroll',
        groupLabelAr: 'الرواتب',
        groupIcon: 'wallet',
        groupOrder: 40,
        labelEn: 'Visa Expiring',
        labelAr: 'انتهاء التأشيرات',
        icon: 'badgeAlert',
        path: '/payroll/visa-expiring',
        permission: 'payroll:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        featureFlag: 'menu_payroll',
        status: 'placeholder',
        order: 47,
      },
      {
        id: 'payroll-reports',
        groupId: 'payroll',
        groupLabelEn: 'Payroll',
        groupLabelAr: 'الرواتب',
        groupIcon: 'wallet',
        groupOrder: 40,
        labelEn: 'Reports',
        labelAr: 'التقارير',
        icon: 'barChart',
        path: '/payroll/reports',
        permission: 'payroll:reports',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        featureFlag: 'menu_payroll',
        status: 'built',
        order: 48,
      },
      {
        id: 'payroll-config',
        groupId: 'payroll',
        groupLabelEn: 'Payroll',
        groupLabelAr: 'الرواتب',
        groupIcon: 'wallet',
        groupOrder: 40,
        labelEn: 'Configuration',
        labelAr: 'إعدادات الرواتب',
        icon: 'settings',
        path: '/payroll/configuration',
        permission: 'payroll:manage',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        featureFlag: 'menu_payroll',
        status: 'placeholder',
        order: 49,
      },
    ],
  },
  {
    id: 'invitations',
    name: 'Onboarding & Invitations',
    dependencies: ['companies', 'auth'],
    permissions: [
      { code: 'onboarding:tasks_own', description: 'View and complete own onboarding tasks and portrait status' },
      { code: 'invitations:read', description: 'View invitation allowlist and onboarding queue' },
      { code: 'invitations:write', description: 'Create/import invitations, issue activation codes, and review onboarding' },
    ],
    menuEntries: [
      {
        id: 'onboarding-dashboard',
        groupId: 'onboarding',
        groupLabelEn: 'Onboarding and Offboarding',
        groupLabelAr: 'التأهيل وإنهاء الخدمة',
        groupIcon: 'userPlus',
        groupOrder: 50,
        labelEn: 'Onboarding Dashboard',
        labelAr: 'لوحة التهيئة',
        icon: 'layoutDashboard',
        path: '/onboarding/dashboard',
        permission: 'invitations:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin'],
        status: 'built',
        order: 51,
      },
      {
        id: 'onboarding-candidates',
        groupId: 'onboarding',
        groupLabelEn: 'Onboarding and Offboarding',
        groupLabelAr: 'التأهيل وإنهاء الخدمة',
        groupIcon: 'userPlus',
        groupOrder: 50,
        labelEn: 'Candidates',
        labelAr: 'المرشحون',
        icon: 'users',
        path: '/onboarding/candidates',
        permission: 'invitations:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin'],
        status: 'built',
        order: 52,
      },
    ],
  },
  {
    id: 'offboarding',
    name: 'Employee Offboarding',
    dependencies: ['companies', 'employees'],
    permissions: [
      { code: 'offboarding:read', description: 'View and manage employee offboarding workflows' },
    ],
    menuEntries: [
      {
        id: 'offboarding-dashboard',
        groupId: 'onboarding',
        groupLabelEn: 'Onboarding and Offboarding',
        groupLabelAr: 'التأهيل وإنهاء الخدمة',
        groupIcon: 'userPlus',
        groupOrder: 50,
        labelEn: 'Offboarding Dashboard',
        labelAr: 'لوحة إنهاء الخدمة',
        icon: 'userMinus',
        path: '/offboarding/dashboard',
        permission: 'offboarding:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        featureFlag: 'menu_offboarding',
        status: 'placeholder',
        order: 53,
      },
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
      {
        id: 'projects-dashboard',
        groupId: 'projects',
        groupLabelEn: 'Projects',
        groupLabelAr: 'المشاريع',
        groupIcon: 'folderKanban',
        groupOrder: 70,
        labelEn: 'Project Dashboard',
        labelAr: 'لوحة المشاريع',
        icon: 'layoutDashboard',
        path: '/projects/dashboard',
        permission: 'monitoring:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        featureFlag: 'menu_projects',
        status: 'built',
        order: 71,
      },
      {
        id: 'projects-timesheets',
        groupId: 'projects',
        groupLabelEn: 'Projects',
        groupLabelAr: 'المشاريع',
        groupIcon: 'folderKanban',
        groupOrder: 70,
        labelEn: 'Timesheets',
        labelAr: 'جداول الدوام',
        icon: 'table',
        path: '/projects/timesheets',
        permission: 'attendance:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager', 'Employee'],
        featureFlag: 'menu_projects',
        status: 'built',
        order: 73,
      },
    ],
  },
  {
    id: 'projects',
    name: 'Projects & Tasks',
    dependencies: ['companies', 'worksites'],
    permissions: [
      { code: 'projects:tasks_read', description: 'View project tasks and milestones' },
    ],
    menuEntries: [
      {
        id: 'projects-tasks',
        groupId: 'projects',
        groupLabelEn: 'Projects',
        groupLabelAr: 'المشاريع',
        groupIcon: 'folderKanban',
        groupOrder: 70,
        labelEn: 'Project Tasks',
        labelAr: 'مهام المشاريع',
        icon: 'checkSquare',
        path: '/projects/tasks',
        permission: 'projects:tasks_read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'],
        featureFlag: 'menu_projects',
        status: 'placeholder',
        order: 72,
      },
    ],
  },
  {
    id: 'assets',
    name: 'Assets & Custody',
    dependencies: ['companies', 'employees'],
    permissions: [
      { code: 'assets:request_own', description: 'Submit and track own asset requests' },
      { code: 'assets:read', description: 'View company assets, locations, custody, and audit history' },
      { code: 'assets:manage', description: 'Add/edit/dispose assets, deploy & return handovers, upload documents, and log repairs' },
      { code: 'assets:config', description: 'Configure asset tag patterns, categories, depreciation, locations, contractors, and handover templates' },
      { code: 'assets:audit', description: 'Verify physical assets, mark not found, and reset audit cycles' },
      { code: 'assets:transfer', description: 'Transfer asset custody between people or projects' },
      { code: 'assets:approve_transfer', description: 'Override incomplete asset warnings during deploy or transfer' },
      { code: 'assets:view_value', description: 'View financial values, spare part costs, and book values' },
      { code: 'assets:view_documents', description: 'View and download asset documents from Document Vault' },
      { code: 'assets:view_custodian', description: 'View custodian details and assignments' },
      { code: 'assets:manage_qr', description: 'Regenerate or disable asset QR tokens' },
      { code: 'assets:manage_qr_visibility', description: 'Configure QR visibility tiers' },
      { code: 'assets:export', description: 'Export Asset CSV, QR labels, and A4 PDF reports' },
      { code: 'assets:import', description: 'Bulk import assets via CSV' },
    ],
    menuEntries: [
      {
        id: 'assets-dashboard',
        groupId: 'assets',
        groupLabelEn: 'Assets',
        groupLabelAr: 'الأصول والعهد',
        groupIcon: 'package',
        groupOrder: 80,
        labelEn: 'Asset Dashboard',
        labelAr: 'لوحة الأصول',
        icon: 'layoutDashboard',
        path: '/assets/dashboard',
        permission: 'assets:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'AssetManager', 'StoreKeeper', 'ProjectITAdmin', 'DepartmentHead', 'Auditor', 'ProjectAdmin', 'ProjectManager'],
        featureFlag: 'menu_assets',
        status: 'built',
        order: 81,
      },
      {
        id: 'assets-list',
        groupId: 'assets',
        groupLabelEn: 'Assets',
        groupLabelAr: 'الأصول والعهد',
        groupIcon: 'package',
        groupOrder: 80,
        labelEn: 'Asset Register',
        labelAr: 'سجل الأصول',
        icon: 'package',
        path: '/assets/list',
        permission: 'assets:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'AssetManager', 'StoreKeeper', 'ProjectITAdmin', 'DepartmentHead', 'Auditor', 'ProjectAdmin', 'ProjectManager'],
        featureFlag: 'menu_assets',
        status: 'built',
        order: 82,
      },
      {
        id: 'assets-handover',
        groupId: 'assets',
        groupLabelEn: 'Assets',
        groupLabelAr: 'الأصول والعهد',
        groupIcon: 'package',
        groupOrder: 80,
        labelEn: 'Deploy and Handover',
        labelAr: 'التسليم والعهدة',
        icon: 'share2',
        path: '/assets/handover',
        permission: 'assets:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'AssetManager', 'StoreKeeper', 'ProjectITAdmin', 'DepartmentHead', 'ProjectAdmin', 'ProjectManager'],
        featureFlag: 'menu_assets',
        status: 'built',
        order: 83,
      },
      {
        id: 'assets-audit',
        groupId: 'assets',
        groupLabelEn: 'Assets',
        groupLabelAr: 'الأصول والعهد',
        groupIcon: 'package',
        groupOrder: 80,
        labelEn: 'Physical Audit',
        labelAr: 'الجرد الفعلي',
        icon: 'checkSquare',
        path: '/assets/audit',
        permission: 'assets:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'AssetManager', 'StoreKeeper', 'ProjectITAdmin', 'Auditor', 'ProjectAdmin', 'ProjectManager'],
        featureFlag: 'menu_assets',
        status: 'built',
        order: 84,
      },
      {
        id: 'assets-requests',
        groupId: 'assets',
        groupLabelEn: 'Assets',
        groupLabelAr: 'الأصول والعهد',
        groupIcon: 'package',
        groupOrder: 80,
        labelEn: 'Asset Requests',
        labelAr: 'طلبات الأصول',
        icon: 'clipboardList',
        path: '/assets/requests',
        permission: 'assets:request_own',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'AssetManager', 'StoreKeeper', 'ProjectITAdmin', 'DepartmentHead', 'ProjectAdmin', 'ProjectManager', 'Manager', 'Employee'],
        featureFlag: 'menu_assets',
        status: 'built',
        order: 85,
      },
      {
        id: 'assets-reports-valuation',
        groupId: 'assets',
        groupLabelEn: 'Assets',
        groupLabelAr: 'الأصول والعهد',
        groupIcon: 'package',
        groupOrder: 80,
        labelEn: 'Valuation Report',
        labelAr: 'تقرير التقييم والأصول',
        icon: 'barChart2',
        path: '/assets/reports/valuation',
        permission: 'assets:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'AssetManager', 'DepartmentHead', 'Auditor', 'ProjectAdmin', 'ProjectManager'],
        featureFlag: 'menu_assets',
        status: 'built',
        order: 86,
      },
      {
        id: 'assets-document-vault',
        groupId: 'assets',
        groupLabelEn: 'Assets',
        groupLabelAr: 'الأصول والعهد',
        groupIcon: 'package',
        groupOrder: 80,
        labelEn: 'Document Vault',
        labelAr: 'خزنة مستندات الأصول',
        icon: 'fileText',
        path: '/assets/document-vault',
        permission: 'assets:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'AssetManager', 'StoreKeeper', 'ProjectITAdmin', 'Auditor'],
        featureFlag: 'menu_assets',
        status: 'built',
        order: 87,
      },
      {
        id: 'assets-system-log',
        groupId: 'assets',
        groupLabelEn: 'Assets',
        groupLabelAr: 'الأصول والعهد',
        groupIcon: 'package',
        groupOrder: 80,
        labelEn: 'System Log',
        labelAr: 'سجل نظام الأصول',
        icon: 'history',
        path: '/assets/system-log',
        permission: 'assets:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'AssetManager', 'ProjectITAdmin', 'Auditor'],
        featureFlag: 'menu_assets',
        status: 'built',
        order: 88,
      },
      {
        id: 'assets-configuration',
        groupId: 'assets',
        groupLabelEn: 'Assets',
        groupLabelAr: 'الأصول والعهد',
        groupIcon: 'package',
        groupOrder: 80,
        labelEn: 'Configuration',
        labelAr: 'إعدادات الأصول',
        icon: 'sliders',
        path: '/assets/configuration',
        permission: 'assets:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR', 'AssetManager'],
        featureFlag: 'menu_assets',
        status: 'built',
        order: 89,
      },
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
    menuEntries: [],
  },
  {
    id: 'audit',
    name: 'Audit Trail',
    dependencies: ['companies'],
    permissions: [{ code: 'audit:read', description: 'View redacted audit logs' }],
    menuEntries: [
      {
        id: 'audit',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Audit Log',
        labelAr: 'سجل التدقيق',
        icon: 'shield',
        path: '/audit',
        permission: 'audit:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        status: 'built',
        hidden: true,
        order: 98,
      },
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
      {
        id: 'hello',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Hello Sample',
        labelAr: 'وحدة مرحبا',
        icon: 'sparkles',
        path: '/hello',
        permission: 'hello:read',
        defaultRoles: ['SuperAdmin', 'CompanyAdmin', 'HR'],
        status: 'built',
        hidden: true,
        order: 99,
      },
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
      {
        id: 'settings-system-updates',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'System Updates',
        labelAr: 'تحديثات النظام',
        icon: 'refreshCw',
        path: '/system/updates',
        permission: 'system:updates',
        defaultRoles: ['SuperAdmin'],
        status: 'built',
        order: 95,
      },
      {
        id: 'settings-data-connections',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Data Connections',
        labelAr: 'اتصالات البيانات',
        icon: 'database',
        path: '/settings/data-connections',
        permission: 'system:updates',
        defaultRoles: ['SuperAdmin'],
        status: 'built',
        order: 96,
      },
      {
        id: 'settings-performance',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Performance',
        labelAr: 'الأداء',
        icon: 'gauge',
        path: '/settings/performance',
        permission: 'system:updates',
        defaultRoles: ['SuperAdmin'],
        status: 'built',
        order: 97,
      },
      {
        id: 'settings-mobile-application',
        groupId: 'settings',
        groupLabelEn: 'Settings',
        groupLabelAr: 'الإعدادات',
        groupIcon: 'settings',
        groupOrder: 90,
        labelEn: 'Mobile Application',
        labelAr: 'تطبيق الجوال',
        icon: 'smartphone',
        path: '/settings/mobile-application',
        permission: 'system:updates',
        defaultRoles: ['SuperAdmin'],
        status: 'built',
        order: 96.5,
      },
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
        'onboarding:tasks_own',
        'profile:self',
        'worksites:read',
        'worksites:write',
        'employees:read',
        'scheduling:read',
        'scheduling:write',
        'attendance:read',
        'attendance:checkin',
        'attendance.bulk',
        'attendance:review',
        'attendance:approve_stage1',
        'attendance:appeal_own',
        'attendance:appeals_read',
        'attendance:appeals_approve',
        'attendance:report_read',
        'leave:request_own',
        'leave:read',
        'payroll:payslips_own',
        'payroll:requests_own',
        'projects:tasks_read',
        'assets:request_own',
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
        'onboarding:tasks_own',
        'profile:self',
        'worksites:read',
        'employees:read',
        'scheduling:read',
        'scheduling:write',
        'attendance:read',
        'attendance:checkin',
        'attendance.bulk',
        'attendance:review',
        'attendance:approve_stage2',
        'attendance:appeal_own',
        'attendance:appeals_read',
        'attendance:appeals_approve',
        'attendance:report_read',
        'leave:request_own',
        'leave:read',
        'payroll:payslips_own',
        'payroll:requests_own',
        'projects:tasks_read',
        'assets:request_own',
        'geofence:read',
        'monitoring:read',
        'monitoring:heartbeat',
        'audit:read',
        'hello:read',
        'hello:write',
      ];
    case 'HR':
      // Note: HR excludes companies:settings mutation, system:updates, and mobile_emulator:use by default
      return allCodes.filter((c) => c !== 'companies:settings' && c !== 'system:updates' && c !== 'mobile_emulator:use');
    case 'Manager':
      return [
        'companies:read',
        'auth:session',
        'onboarding:tasks_own',
        'profile:self',
        'worksites:read',
        'employees:read',
        'scheduling:read',
        'scheduling:write',
        'attendance:read',
        'attendance:checkin',
        'attendance:review',
        'attendance:approve_stage2',
        'attendance:appeal_own',
        'attendance:appeals_read',
        'attendance:appeals_approve',
        'attendance:report_read',
        'leave:request_own',
        'leave:read',
        'payroll:payslips_own',
        'payroll:requests_own',
        'projects:tasks_read',
        'assets:request_own',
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
        'attendance:appeal_own',
        'profile:self',
        'leave:request_own',
        'payroll:payslips_own',
        'payroll:requests_own',
        'onboarding:tasks_own',
        'assets:request_own',
        'geofence:read',
        'monitoring:heartbeat',
        'hello:read',
      ];
    case 'AssetManager':
      return [
        'companies:read',
        'auth:session',
        'worksites:read',
        'employees:read',
        'assets:read',
        'assets:manage',
        'assets:config',
        'assets:audit',
        'assets:transfer',
        'assets:approve_transfer',
        'assets:view_value',
        'assets:view_documents',
        'assets:view_custodian',
        'assets:manage_qr',
        'assets:manage_qr_visibility',
        'assets:export',
        'assets:import',
        'assets:request_own',
      ];
    case 'StoreKeeper':
      return [
        'companies:read',
        'auth:session',
        'worksites:read',
        'employees:read',
        'assets:read',
        'assets:manage',
        'assets:audit',
        'assets:transfer',
        'assets:approve_transfer',
        'assets:view_documents',
        'assets:view_custodian',
        'assets:manage_qr',
        'assets:export',
        'assets:import',
        'assets:request_own',
      ];
    case 'ProjectITAdmin':
      return [
        'companies:read',
        'auth:session',
        'worksites:read',
        'employees:read',
        'assets:read',
        'assets:manage',
        'assets:audit',
        'assets:transfer',
        'assets:view_documents',
        'assets:view_custodian',
        'assets:manage_qr',
        'assets:export',
        'assets:request_own',
      ];
    case 'DepartmentHead':
      return [
        'companies:read',
        'auth:session',
        'worksites:read',
        'employees:read',
        'assets:read',
        'assets:view_value',
        'assets:view_custodian',
        'assets:export',
        'assets:request_own',
      ];
    case 'Auditor':
      return [
        'companies:read',
        'auth:session',
        'worksites:read',
        'employees:read',
        'assets:read',
        'assets:audit',
        'assets:view_value',
        'assets:view_documents',
        'assets:view_custodian',
        'assets:export',
      ];
    case 'User':
    default:
      return ['auth:session', 'companies:read'];
  }
}

export function isMenuEntryAllowedForPrincipal(params: {
  entry: MenuEntryDescriptor;
  moduleId: string;
  role: Role;
  permissions: string[];
  enabledModules: Set<string>;
  featureFlags: Record<string, boolean>;
  includeHidden?: boolean;
  pageMatrix?: Record<string, { view?: boolean }>;
}): { allowed: boolean; reason?: 'MODULE_DISABLED' | 'FEATURE_FLAG_DISABLED' | 'FORBIDDEN'; statusCode?: number; message?: string } {
  const { entry, moduleId, role, permissions, enabledModules, featureFlags, includeHidden, pageMatrix } = params;
  if (entry.hidden && !includeHidden) {
    return { allowed: false, reason: 'FORBIDDEN', statusCode: 403, message: 'Hidden utility entry' };
  }
  if (moduleId === 'system') {
    if (role !== 'SuperAdmin') {
      return { allowed: false, reason: 'FORBIDDEN', statusCode: 403, message: 'System Updates is restricted to SuperAdmin' };
    }
  } else if (!enabledModules.has(moduleId)) {
    return { allowed: false, reason: 'MODULE_DISABLED', statusCode: 404, message: `Module "${moduleId}" is disabled for this company` };
  }

  if (entry.featureFlag && featureFlags[entry.featureFlag] === false) {
    return {
      allowed: false,
      reason: 'FEATURE_FLAG_DISABLED',
      statusCode: 403,
      message: `Feature flag "${entry.featureFlag}" is disabled for this company`,
    };
  }

  if (entry.permission === 'system:updates' && role !== 'SuperAdmin') {
    return { allowed: false, reason: 'FORBIDDEN', statusCode: 403, message: 'SuperAdmin role required' };
  }

  if (role !== 'SuperAdmin' && pageMatrix && Object.prototype.hasOwnProperty.call(pageMatrix, entry.id)) {
    if (pageMatrix[entry.id]?.view) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: 'FORBIDDEN',
      statusCode: 403,
      message: `Role "${role}" does not have view permission for ${entry.labelEn}`,
    };
  }

  if (entry.defaultRoles && entry.defaultRoles.length > 0 && !entry.defaultRoles.includes(role)) {
    return {
      allowed: false,
      reason: 'FORBIDDEN',
      statusCode: 403,
      message: `Role "${role}" does not have access to ${entry.labelEn}`,
    };
  }

  const hasPerm = permissions.includes('*') || permissions.includes(entry.permission);
  if (!hasPerm) {
    return {
      allowed: false,
      reason: 'FORBIDDEN',
      statusCode: 403,
      message: `Missing required permission "${entry.permission}"`,
    };
  }

  return { allowed: true };
}

export function filterMenuForPrincipal(params: {
  role: Role;
  permissions: string[];
  company: Company | null | undefined;
  pageMatrix?: Record<string, { view?: boolean }>;
}): { menu: MenuEntryDescriptor[]; menuGroups: MenuGroupDTO[] } {
  const enabledModules = new Set(params.company?.enabledModules ?? ALL_DEFAULT_MODULES);
  const featureFlags = defaultFeatureFlagsMap(params.company?.featureFlags);

  const visible: MenuEntryDescriptor[] = [];
  for (const mod of REGISTERED_MODULES) {
    for (const entry of mod.menuEntries) {
      const check = isMenuEntryAllowedForPrincipal({
        entry,
        moduleId: mod.id,
        role: params.role,
        permissions: params.permissions,
        enabledModules,
        featureFlags,
        includeHidden: false,
        pageMatrix: params.pageMatrix,
      });
      if (check.allowed) {
        visible.push({ ...entry, moduleId: mod.id });
      }
    }
  }

  visible.sort((a, b) => a.order - b.order);

  const groupMap = new Map<string, MenuGroupDTO>();
  for (const item of visible) {
    const existing = groupMap.get(item.groupId);
    if (!existing) {
      groupMap.set(item.groupId, {
        groupId: item.groupId,
        labelEn: item.groupLabelEn,
        labelAr: item.groupLabelAr,
        icon: item.groupIcon,
        order: item.groupOrder,
        ...(item.subGroup ? { subGroup: item.subGroup, subGroupAr: item.subGroupAr } : {}),
        items: [item],
      });
    } else {
      existing.items.push(item);
    }
  }

  const menuGroups = Array.from(groupMap.values())
    .map((g) => ({
      ...g,
      items: [...g.items].sort((a, b) => a.order - b.order),
    }))
    .sort((a, b) => a.order - b.order);

  return { menu: visible, menuGroups };
}

export function authorizeMenuRoute(params: {
  rawPath: string;
  role: Role;
  permissions: string[];
  company: Company | null | undefined;
  pageMatrix?: Record<string, { view?: boolean }>;
}): {
  allowed: boolean;
  statusCode: number;
  code?: string;
  error?: string;
  canonicalPath: string;
  redirectedFrom?: string;
  entry?: MenuEntryDescriptor;
} {
  const cleanRaw = (params.rawPath || '/').split('?')[0].replace(/\/+$/, '') || '/';
  const canonicalPath = resolveLegacyRoute(cleanRaw, params.role);
  const redirectedFrom = cleanRaw !== canonicalPath ? cleanRaw : undefined;

  const enabledModules = new Set(params.company?.enabledModules ?? ALL_DEFAULT_MODULES);
  const featureFlags = defaultFeatureFlagsMap(params.company?.featureFlags);

  let matched: { entry: MenuEntryDescriptor; moduleId: string } | null = null;
  for (const mod of REGISTERED_MODULES) {
    for (const entry of mod.menuEntries) {
      if (entry.path === canonicalPath) {
        matched = { entry: { ...entry, moduleId: mod.id }, moduleId: mod.id };
        break;
      }
    }
    if (matched) break;
  }

  // Layered subpath routes (Task H1): keep direct URL navigation valid under parent pages
  if (!matched) {
    const layeredPrefixes: Array<{ prefix: string; entryId: string; moduleId: string }> = [
      { prefix: '/settings/company-profile/', entryId: 'settings-company-profile', moduleId: 'companies' },
      { prefix: '/settings/email/', entryId: 'settings-email', moduleId: 'companies' },
      { prefix: '/settings/roles-access/', entryId: 'settings-roles', moduleId: 'companies' },
      { prefix: '/assets/handover/', entryId: 'assets-handover', moduleId: 'assets' },
    ];
    for (const lp of layeredPrefixes) {
      if (canonicalPath.startsWith(lp.prefix)) {
        const mod = REGISTERED_MODULES.find((m) => m.id === lp.moduleId);
        const regEntry = mod?.menuEntries.find((e) => e.id === lp.entryId);
        if (regEntry) {
          matched = { entry: { ...regEntry, moduleId: lp.moduleId }, moduleId: lp.moduleId };
        }
        break;
      }
    }
  }

  // Dynamic detail & report sub-routes inside Assets
  if (!matched && (canonicalPath.startsWith('/assets/detail/') || canonicalPath === '/assets/reports/warranty')) {
    const assetsMod = REGISTERED_MODULES.find((m) => m.id === 'assets');
    const regEntry = assetsMod?.menuEntries.find((e) => e.id === 'assets-list');
    if (regEntry) {
      matched = { entry: { ...regEntry, moduleId: 'assets' }, moduleId: 'assets' };
    }
  }

  // Dynamic detail & transfer routes inside Teams > Employees
  if (
    !matched &&
    canonicalPath.startsWith('/teams/employees/') &&
    canonicalPath !== '/teams/employees/documents' &&
    canonicalPath !== '/teams/employees/profile-updates' &&
    /^\/teams\/employees\/[^/]+(\/transfer)?$/.test(canonicalPath)
  ) {
    const empMod = REGISTERED_MODULES.find((m) => m.id === 'employees');
    const regEntry = empMod?.menuEntries.find((e) => e.id === 'teams-employees-all');
    if (regEntry) {
      matched = { entry: { ...regEntry, moduleId: 'employees' }, moduleId: 'employees' };
    }
  }

  if (!matched) {
    return {
      allowed: false,
      statusCode: 404,
      code: 'ROUTE_NOT_FOUND',
      error: `Route "${canonicalPath}" is not registered`,
      canonicalPath,
      redirectedFrom,
    };
  }

  const effectiveFlags =
    matched.entry.id === 'settings-document-vault' && params.role === 'SuperAdmin'
      ? { ...featureFlags, documentVault: true }
      : featureFlags;

  const check = isMenuEntryAllowedForPrincipal({
    entry: matched.entry,
    moduleId: matched.moduleId,
    role: params.role,
    permissions: params.permissions,
    enabledModules,
    featureFlags: effectiveFlags,
    includeHidden: true,
    pageMatrix: params.pageMatrix,
  });

  if (!check.allowed) {
    return {
      allowed: false,
      statusCode: check.statusCode ?? 403,
      code: check.reason ?? 'FORBIDDEN',
      error: check.message ?? 'Access denied',
      canonicalPath,
      redirectedFrom,
      entry: matched.entry,
    };
  }

  return {
    allowed: true,
    statusCode: 200,
    canonicalPath,
    redirectedFrom,
    entry: matched.entry,
  };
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
  'accesskeyid',
  'secretaccesskey',
  'serviceaccountjson',
  'clientsecret',
  'encryptedsecrets',
  'private_key',
  'privatekey',
  'qrtoken',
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
  private readonly wizardDraftsStorageFilePath?: string;
  private readonly vaultConfigsStorageFilePath?: string;

  companies = new Map<string, Company>();
  users = new Map<string, User>();
  refreshTokens = new Map<string, RefreshTokenRecord>();
  serverSessions = new Map<string, PersistedSessionRecord>();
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

  companyRoles = new Map<string, CompanyRole[]>();
  companyPermissionMatrices = new Map<string, CompanyPermissionMatrix>();
  companyShifts = new Map<string, CompanyShift[]>();
  shiftRoster = new Map<string, ShiftRosterAssignment[]>();
  documentVaultConfigs = new Map<string, DocumentVaultConfigRecord[]>();
  storedDocuments = new Map<string, StoredDocumentRecord[]>();

  assetConfigs = new Map<string, AssetConfig>();
  assetCategories = new Map<string, AssetCategory[]>();
  projectLocations = new Map<string, ProjectLocation[]>();
  contractors = new Map<string, Contractor[]>();
  assets = new Map<string, AssetRecord[]>();
  assetCustodies = new Map<string, AssetCustodyRecord[]>();
  assetStatusHistory = new Map<string, AssetStatusHistoryRecord[]>();
  assetServices = new Map<string, AssetServiceRecord[]>();
  assetDocuments = new Map<string, AssetDocumentRecord[]>();
  assetAuditCycles = new Map<string, AssetAuditCycle[]>();
  assetAuditEntries = new Map<string, AssetAuditEntry[]>();
  assetActivities = new Map<string, AssetActivityRecord[]>();
  assetRequests = new Map<string, AssetRequestRecord[]>();
  tableColumnPreferences = new Map<string, TableColumnPreference>();
  attendanceAppeals = new Map<string, AttendanceAppealRecord[]>();
  locationPings = new Map<string, LocationPingRecord[]>();

  async listCompanyRoles(companyId: string): Promise<CompanyRole[]> {
    const cid = assertCompanyId(companyId);
    let list = this.companyRoles.get(cid);
    if (!list) {
      list = createSeedRolesForCompany(cid);
      this.companyRoles.set(cid, list);
    }
    return list;
  }
  async getCompanyRoleById(companyId: string, roleId: string): Promise<CompanyRole | null> {
    const roles = await this.listCompanyRoles(companyId);
    return roles.find((r) => r.id === roleId) || null;
  }
  async createCompanyRole(role: CompanyRole): Promise<void> {
    const roles = await this.listCompanyRoles(role.companyId);
    roles.push(role);
  }
  async updateCompanyRole(role: CompanyRole): Promise<void> {
    const roles = await this.listCompanyRoles(role.companyId);
    const idx = roles.findIndex((r) => r.id === role.id);
    if (idx >= 0) roles[idx] = role;
    else roles.push(role);
  }
  async deleteCompanyRole(companyId: string, roleId: string): Promise<boolean> {
    const roles = await this.listCompanyRoles(companyId);
    const idx = roles.findIndex((r) => r.id === roleId);
    if (idx >= 0) {
      roles.splice(idx, 1);
      return true;
    }
    return false;
  }
  async getCompanyPermissionMatrix(companyId: string): Promise<CompanyPermissionMatrix | null> {
    const cid = assertCompanyId(companyId);
    return this.companyPermissionMatrices.get(cid) || null;
  }
  async saveCompanyPermissionMatrix(matrix: CompanyPermissionMatrix): Promise<void> {
    this.companyPermissionMatrices.set(assertCompanyId(matrix.companyId), matrix);
  }

  async listCompanyShifts(companyId: string): Promise<CompanyShift[]> {
    const cid = assertCompanyId(companyId);
    let list = this.companyShifts.get(cid);
    if (!list) {
      list = [
        {
          id: `shift-${cid}-default`,
          companyId: cid,
          code: 'DAY',
          nameEn: 'General Day Shift',
          nameAr: 'وردية العمل النهارية العامة',
          type: 'day',
          startLocal: '08:30',
          endLocal: '17:00',
          crossMidnight: false,
          graceMinutes: 10,
          overtimeAllowed: true,
          effectiveFrom: '2025-01-01',
          active: true,
          createdAtUtc: new Date().toISOString(),
        },
      ];
      this.companyShifts.set(cid, list);
    }
    return list;
  }
  async getCompanyShiftById(companyId: string, shiftId: string): Promise<CompanyShift | null> {
    const shifts = await this.listCompanyShifts(companyId);
    return shifts.find((s) => s.id === shiftId) || null;
  }
  async createCompanyShift(shift: CompanyShift): Promise<void> {
    const shifts = await this.listCompanyShifts(shift.companyId);
    shifts.push(shift);
  }
  async updateCompanyShift(shift: CompanyShift): Promise<void> {
    const shifts = await this.listCompanyShifts(shift.companyId);
    const idx = shifts.findIndex((s) => s.id === shift.id);
    if (idx >= 0) shifts[idx] = shift;
    else shifts.push(shift);
  }
  async deleteCompanyShift(companyId: string, shiftId: string): Promise<boolean> {
    const shifts = await this.listCompanyShifts(companyId);
    const idx = shifts.findIndex((s) => s.id === shiftId);
    if (idx >= 0) {
      shifts.splice(idx, 1);
      return true;
    }
    return false;
  }
  async listShiftRoster(companyId: string, monthStr?: string): Promise<ShiftRosterAssignment[]> {
    const cid = assertCompanyId(companyId);
    let list = this.shiftRoster.get(cid);
    if (!list) {
      list = [];
      this.shiftRoster.set(cid, list);
    }
    if (monthStr) {
      return list.filter((r) => r.workDateLocal.startsWith(monthStr));
    }
    return list;
  }
  async upsertShiftRoster(assignment: ShiftRosterAssignment): Promise<void> {
    const list = await this.listShiftRoster(assignment.companyId);
    const idx = list.findIndex((r) => r.employeeId === assignment.employeeId && r.workDateLocal === assignment.workDateLocal);
    if (idx >= 0) {
      list[idx] = assignment;
    } else {
      list.push(assignment);
    }
  }

  async listDocumentVaultConfigs(companyId: string): Promise<DocumentVaultConfigRecord[]> {
    const cid = assertCompanyId(companyId);
    return (this.documentVaultConfigs.get(cid) ?? []).map((c) => ({ ...c }));
  }

  async getDocumentVaultConfig(companyId: string, provider: VaultProvider): Promise<DocumentVaultConfigRecord | null> {
    const cid = assertCompanyId(companyId);
    const hit = (this.documentVaultConfigs.get(cid) ?? []).find((c) => c.provider === provider);
    return hit ? { ...hit } : null;
  }

  async upsertDocumentVaultConfig(record: DocumentVaultConfigRecord): Promise<void> {
    const cid = assertCompanyId(record.companyId);
    const list = this.documentVaultConfigs.get(cid) ?? [];
    const idx = list.findIndex((c) => c.provider === record.provider);
    if (idx >= 0) list[idx] = { ...record };
    else list.push({ ...record });
    this.documentVaultConfigs.set(cid, list);
    this.persistVaultConfigsToDisk();
  }

  async deleteDocumentVaultConfig(companyId: string, provider: VaultProvider): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const list = this.documentVaultConfigs.get(cid) ?? [];
    const idx = list.findIndex((c) => c.provider === provider);
    if (idx >= 0) {
      list.splice(idx, 1);
      this.documentVaultConfigs.set(cid, list);
      this.persistVaultConfigsToDisk();
      return true;
    }
    return false;
  }

  async listStoredDocuments(
    companyId: string,
    filter?: { employeeId?: string; docType?: string },
  ): Promise<StoredDocumentRecord[]> {
    const cid = assertCompanyId(companyId);
    let rows = this.storedDocuments.get(cid) ?? [];
    if (filter?.employeeId) {
      rows = rows.filter((r) => r.employeeId === filter.employeeId);
    }
    if (filter?.docType) {
      rows = rows.filter((r) => r.docType === filter.docType);
    }
    return rows.map((r) => ({ ...r }));
  }

  async getStoredDocumentById(companyId: string, docId: string): Promise<StoredDocumentRecord | null> {
    const cid = assertCompanyId(companyId);
    const hit = (this.storedDocuments.get(cid) ?? []).find((d) => d.id === docId);
    return hit ? { ...hit } : null;
  }

  async getStoredDocumentByLegacyFileId(companyId: string, legacyFileId: string): Promise<StoredDocumentRecord | null> {
    const cid = assertCompanyId(companyId);
    const hit = (this.storedDocuments.get(cid) ?? []).find((d) => d.legacyFileId === legacyFileId || d.id === legacyFileId);
    return hit ? { ...hit } : null;
  }

  async createStoredDocument(doc: StoredDocumentRecord): Promise<void> {
    const cid = assertCompanyId(doc.companyId);
    const list = this.storedDocuments.get(cid) ?? [];
    list.push({ ...doc });
    this.storedDocuments.set(cid, list);
  }

  async updateStoredDocument(doc: StoredDocumentRecord): Promise<void> {
    const cid = assertCompanyId(doc.companyId);
    const list = this.storedDocuments.get(cid) ?? [];
    const idx = list.findIndex((d) => d.id === doc.id);
    if (idx >= 0) list[idx] = { ...doc };
    else list.push({ ...doc });
    this.storedDocuments.set(cid, list);
  }

  constructor(companyStorageFilePath?: string) {
    this.companyStorageFilePath = companyStorageFilePath;
    this.workSiteStorageFilePath = companyStorageFilePath
      ? path.join(path.dirname(companyStorageFilePath), 'worksites.json')
      : undefined;
    this.wizardDraftsStorageFilePath = companyStorageFilePath
      ? path.join(path.dirname(companyStorageFilePath), 'wizard-drafts.json')
      : undefined;
    this.vaultConfigsStorageFilePath = companyStorageFilePath
      ? path.join(path.dirname(companyStorageFilePath), 'document-vault-configs.json')
      : undefined;
    this.loadCompaniesFromDisk();
    this.loadWorkSitesFromDisk();
    this.loadWizardDraftsFromDisk();
    this.loadVaultConfigsFromDisk();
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

  private loadWizardDraftsFromDisk(): void {
    if (!this.wizardDraftsStorageFilePath) return;
    try {
      if (!fs.existsSync(this.wizardDraftsStorageFilePath)) return;
      const raw = fs.readFileSync(this.wizardDraftsStorageFilePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Record<string, WizardDraftPayload>;
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (k && v && typeof v === 'object') {
            this.wizardDrafts.set(k, v);
          }
        }
      }
    } catch {
      // Ignore corrupt cache file
    }
  }

  private persistWizardDraftsToDisk(): void {
    if (!this.wizardDraftsStorageFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.wizardDraftsStorageFilePath), { recursive: true });
      const tmp = `${this.wizardDraftsStorageFilePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.wizardDrafts.entries()), null, 2), 'utf8');
      fs.renameSync(tmp, this.wizardDraftsStorageFilePath);
    } catch {
      // Non-fatal in read-only test containers
    }
  }

  private loadVaultConfigsFromDisk(): void {
    if (!this.vaultConfigsStorageFilePath) return;
    try {
      if (!fs.existsSync(this.vaultConfigsStorageFilePath)) return;
      const raw = fs.readFileSync(this.vaultConfigsStorageFilePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Record<string, DocumentVaultConfigRecord[]>;
      if (parsed && typeof parsed === 'object') {
        for (const [cid, rows] of Object.entries(parsed)) {
          if (cid && Array.isArray(rows)) {
            this.documentVaultConfigs.set(cid, rows);
          }
        }
      }
    } catch {
      // Ignore corrupt cache file
    }
  }

  private persistVaultConfigsToDisk(): void {
    if (!this.vaultConfigsStorageFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.vaultConfigsStorageFilePath), { recursive: true });
      const tmp = `${this.vaultConfigsStorageFilePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.documentVaultConfigs.entries()), null, 2), 'utf8');
      fs.renameSync(tmp, this.vaultConfigsStorageFilePath);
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

  async findEmployeeByUserId(companyId: string, userId: string): Promise<EmployeeRecord | null> {
    const cid = assertCompanyId(companyId);
    for (const emp of this.employees.values()) {
      if (emp.companyId === cid && emp.userId === userId) {
        return emp;
      }
    }
    return null;
  }

  async saveSessionRecord(rec: PersistedSessionRecord): Promise<void> {
    this.serverSessions.set(rec.tokenHash, { ...rec });
  }

  async getSessionRecordByTokenHash(tokenHash: string): Promise<PersistedSessionRecord | null> {
    const found = this.serverSessions.get(tokenHash);
    return found ? { ...found } : null;
  }

  async revokeSessionRecordByTokenHash(tokenHash: string): Promise<void> {
    const found = this.serverSessions.get(tokenHash);
    if (found && !found.revokedAtUtc) {
      found.revokedAtUtc = new Date().toISOString();
    }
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
      employeeType?: 'TDC' | 'Contractor';
      contractorId?: string | null;
      role?: Role;
      assignedProjectIds?: string[];
      designation?: string;
      dob?: string;
      nationality?: string;
      gender?: string;
      address?: string;
      secondaryPhone?: string;
      emergencyContactName?: string;
      emergencyContactPhone?: string;
      emergencyContactRelation?: string;
      profileSubmissionStatus?: 'Draft' | 'Submitted' | 'ChangesRequested' | 'Approved' | 'Rejected';
      profileReviewComment?: string;
      profileUpdatedAtUtc?: string;
      employeeCode?: string;
      active?: boolean;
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
      ...(patch.designation !== undefined ? { designation: patch.designation } : {}),
      ...(patch.dob !== undefined ? { dob: patch.dob } : {}),
      ...(patch.nationality !== undefined ? { nationality: patch.nationality } : {}),
      ...(patch.gender !== undefined ? { gender: patch.gender } : {}),
      ...(patch.address !== undefined ? { address: patch.address } : {}),
      ...(patch.secondaryPhone !== undefined ? { secondaryPhone: patch.secondaryPhone } : {}),
      ...(patch.emergencyContactName !== undefined ? { emergencyContactName: patch.emergencyContactName } : {}),
      ...(patch.emergencyContactPhone !== undefined ? { emergencyContactPhone: patch.emergencyContactPhone } : {}),
      ...(patch.emergencyContactRelation !== undefined
        ? { emergencyContactRelation: patch.emergencyContactRelation }
        : {}),
      ...(patch.profileSubmissionStatus !== undefined
        ? { profileSubmissionStatus: patch.profileSubmissionStatus }
        : {}),
      ...(patch.profileReviewComment !== undefined ? { profileReviewComment: patch.profileReviewComment } : {}),
      ...(patch.profileUpdatedAtUtc !== undefined ? { profileUpdatedAtUtc: patch.profileUpdatedAtUtc } : {}),
      ...(patch.employeeCode !== undefined ? { employeeCode: patch.employeeCode } : {}),
      ...(patch.active !== undefined ? { active: patch.active } : {}),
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
      ...(patch.employeeType !== undefined ? { employeeType: patch.employeeType } : {}),
      ...(patch.contractorId !== undefined ? { contractorId: patch.contractorId || undefined } : {}),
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
    this.persistWizardDraftsToDisk();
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
    let vaultConfigCount = 0;
    for (const rows of this.documentVaultConfigs.values()) vaultConfigCount += rows.length;
    let storedDocCount = 0;
    for (const rows of this.storedDocuments.values()) storedDocCount += rows.length;
    const countMapLists = <T>(m: Map<string, T[]>) => {
      let sum = 0;
      for (const rows of m.values()) sum += rows.length;
      return sum;
    };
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
      document_vault_configs: vaultConfigCount,
      stored_documents: storedDocCount,
      asset_configs: this.assetConfigs.size,
      asset_categories: countMapLists(this.assetCategories),
      project_locations: countMapLists(this.projectLocations),
      contractors: countMapLists(this.contractors),
      assets: countMapLists(this.assets),
      asset_custodies: countMapLists(this.assetCustodies),
      asset_status_history: countMapLists(this.assetStatusHistory),
      asset_services: countMapLists(this.assetServices),
      asset_documents: countMapLists(this.assetDocuments),
      asset_audit_cycles: countMapLists(this.assetAuditCycles),
      asset_audit_entries: countMapLists(this.assetAuditEntries),
      asset_activities: countMapLists(this.assetActivities),
      asset_requests: countMapLists(this.assetRequests),
      table_column_preferences: this.tableColumnPreferences.size,
      attendance_appeals: countMapLists(this.attendanceAppeals),
      location_pings: countMapLists(this.locationPings),
    };
  }

  async exportAllCollections(companyIdFilter?: string): Promise<ExportedCollectionMap> {
    const matchCompany = (cid?: string) => !companyIdFilter || cid === companyIdFilter;
    const flattenMapLists = <T extends object>(m: Map<string, T[]>): Record<string, unknown>[] => {
      const out: Record<string, unknown>[] = [];
      for (const [cid, rows] of m.entries()) {
        if (matchCompany(cid)) {
          for (const r of rows) out.push({ ...(r as Record<string, unknown>) });
        }
      }
      return out;
    };
    const vaultConfigs = flattenMapLists(this.documentVaultConfigs);
    const storedDocs = flattenMapLists(this.storedDocuments);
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
      document_vault_configs: vaultConfigs,
      stored_documents: storedDocs,
      asset_configs: Array.from(this.assetConfigs.entries())
        .filter(([cid]) => matchCompany(cid))
        .map(([, v]) => ({ ...v })),
      asset_categories: flattenMapLists(this.assetCategories),
      project_locations: flattenMapLists(this.projectLocations),
      contractors: flattenMapLists(this.contractors),
      assets: flattenMapLists(this.assets),
      asset_custodies: flattenMapLists(this.assetCustodies),
      asset_status_history: flattenMapLists(this.assetStatusHistory),
      asset_services: flattenMapLists(this.assetServices),
      asset_documents: flattenMapLists(this.assetDocuments),
      asset_audit_cycles: flattenMapLists(this.assetAuditCycles),
      asset_audit_entries: flattenMapLists(this.assetAuditEntries),
      asset_activities: flattenMapLists(this.assetActivities),
      asset_requests: flattenMapLists(this.assetRequests),
      table_column_preferences: Array.from(this.tableColumnPreferences.values())
        .filter((p) => matchCompany(p.companyId))
        .map((p) => ({ ...p })),
      attendance_appeals: flattenMapLists(this.attendanceAppeals),
      location_pings: flattenMapLists(this.locationPings),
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
      this.documentVaultConfigs.clear();
      this.storedDocuments.clear();
      this.assetConfigs.clear();
      this.assetCategories.clear();
      this.projectLocations.clear();
      this.contractors.clear();
      this.assets.clear();
      this.assetCustodies.clear();
      this.assetStatusHistory.clear();
      this.assetServices.clear();
      this.assetDocuments.clear();
      this.assetAuditCycles.clear();
      this.assetAuditEntries.clear();
      this.assetActivities.clear();
      this.assetRequests.clear();
      this.tableColumnPreferences.clear();
      this.attendanceAppeals.clear();
      this.locationPings.clear();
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
    this.documentVaultConfigs.delete(cid);
    this.storedDocuments.delete(cid);
    this.assetConfigs.delete(cid);
    this.assetCategories.delete(cid);
    this.projectLocations.delete(cid);
    this.contractors.delete(cid);
    this.assets.delete(cid);
    this.assetCustodies.delete(cid);
    this.assetStatusHistory.delete(cid);
    this.assetServices.delete(cid);
    this.assetDocuments.delete(cid);
    this.assetAuditCycles.delete(cid);
    this.assetAuditEntries.delete(cid);
    this.assetActivities.delete(cid);
    this.assetRequests.delete(cid);
    for (const [k, v] of this.tableColumnPreferences.entries()) {
      if (v.companyId === cid) this.tableColumnPreferences.delete(k);
    }
    this.attendanceAppeals.delete(cid);
    this.locationPings.delete(cid);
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
      case 'document_vault_configs': {
        if (opts?.mode === 'replace') {
          if (cid) this.documentVaultConfigs.delete(cid);
          else this.documentVaultConfigs.clear();
        }
        for (const row of filtered) {
          const rec = row as unknown as DocumentVaultConfigRecord;
          if (rec.companyId && rec.provider) {
            await this.upsertDocumentVaultConfig(rec);
            imported++;
          }
        }
        break;
      }
      case 'stored_documents': {
        if (opts?.mode === 'replace') {
          if (cid) this.storedDocuments.delete(cid);
          else this.storedDocuments.clear();
        }
        for (const row of filtered) {
          const doc = row as unknown as StoredDocumentRecord;
          if (doc.companyId && doc.id) {
            await this.updateStoredDocument(doc);
            imported++;
          }
        }
        break;
      }
      case 'asset_configs': {
        for (const row of filtered) {
          const cfg = row as unknown as AssetConfig;
          if (cfg.companyId) {
            await this.saveAssetConfig(cfg);
            imported++;
          }
        }
        break;
      }
      case 'asset_categories':
      case 'project_locations':
      case 'contractors':
      case 'assets':
      case 'asset_custodies':
      case 'asset_status_history':
      case 'asset_services':
      case 'asset_documents':
      case 'asset_audit_cycles':
      case 'asset_audit_entries':
      case 'asset_activities':
      case 'asset_requests': {
        for (const row of filtered) {
          if (!row.companyId) continue;
          if (collectionName === 'asset_categories') await this.upsertAssetCategory(row as unknown as AssetCategory);
          else if (collectionName === 'project_locations') await this.upsertProjectLocation(row as unknown as ProjectLocation);
          else if (collectionName === 'contractors') await this.upsertContractor(row as unknown as Contractor);
          else if (collectionName === 'assets') await this.upsertAsset(row as unknown as AssetRecord);
          else if (collectionName === 'asset_custodies') await this.upsertAssetCustody(row as unknown as AssetCustodyRecord);
          else if (collectionName === 'asset_status_history') await this.appendAssetStatusHistory(row as unknown as AssetStatusHistoryRecord);
          else if (collectionName === 'asset_services') await this.upsertAssetService(row as unknown as AssetServiceRecord);
          else if (collectionName === 'asset_documents') await this.upsertAssetDocument(row as unknown as AssetDocumentRecord);
          else if (collectionName === 'asset_audit_cycles') await this.upsertAssetAuditCycle(row as unknown as AssetAuditCycle);
          else if (collectionName === 'asset_audit_entries') await this.upsertAssetAuditEntry(row as unknown as AssetAuditEntry);
          else if (collectionName === 'asset_activities') await this.appendAssetActivity(row as unknown as AssetActivityRecord);
          else if (collectionName === 'asset_requests') await this.upsertAssetRequest(row as unknown as AssetRequestRecord);
          imported++;
        }
        break;
      }
      case 'table_column_preferences': {
        for (const row of filtered) {
          const pref = row as unknown as TableColumnPreference;
          if (pref.companyId && pref.userId && pref.tableKey) {
            await this.saveTableColumnPreference(pref);
            imported++;
          }
        }
        break;
      }
      case 'attendance_appeals': {
        for (const row of filtered) {
          const app = row as unknown as AttendanceAppealRecord;
          if (app.companyId && app.id) {
            await this.upsertAttendanceAppeal(app);
            imported++;
          }
        }
        break;
      }
      case 'location_pings': {
        for (const row of filtered) {
          const ping = row as unknown as LocationPingRecord;
          if (ping.companyId && ping.id) {
            await this.saveLocationPing(ping);
            imported++;
          }
        }
        break;
      }
    }
    return imported;
  }

  // --- Assets Module Persistence ---
  private upsertInList<T extends { id: string; companyId: string }>(map: Map<string, T[]>, item: T): void {
    const cid = assertCompanyId(item.companyId);
    const list = map.get(cid) ?? [];
    const idx = list.findIndex((r) => r.id === item.id);
    if (idx >= 0) list[idx] = { ...item };
    else list.push({ ...item });
    map.set(cid, list);
  }

  private deleteFromList<T extends { id: string }>(map: Map<string, T[]>, companyId: string, id: string): boolean {
    const cid = assertCompanyId(companyId);
    const list = map.get(cid);
    if (!list) return false;
    const idx = list.findIndex((r) => r.id === id);
    if (idx < 0) return false;
    list.splice(idx, 1);
    return true;
  }

  async getAssetConfig(companyId: string): Promise<AssetConfig | null> {
    const cid = assertCompanyId(companyId);
    const cfg = this.assetConfigs.get(cid);
    return cfg ? { ...cfg } : null;
  }

  async saveAssetConfig(config: AssetConfig): Promise<void> {
    const cid = assertCompanyId(config.companyId);
    this.assetConfigs.set(cid, { ...config });
  }

  async listAssetCategories(companyId: string): Promise<AssetCategory[]> {
    const cid = assertCompanyId(companyId);
    return [...(this.assetCategories.get(cid) ?? [])];
  }

  async upsertAssetCategory(cat: AssetCategory): Promise<void> {
    this.upsertInList(this.assetCategories, cat);
  }

  async deleteAssetCategory(companyId: string, categoryId: string): Promise<boolean> {
    return this.deleteFromList(this.assetCategories, companyId, categoryId);
  }

  async listProjectLocations(companyId: string, projectId?: string): Promise<ProjectLocation[]> {
    const cid = assertCompanyId(companyId);
    const rows = this.projectLocations.get(cid) ?? [];
    return projectId ? rows.filter((r) => r.projectId === projectId) : [...rows];
  }

  async upsertProjectLocation(loc: ProjectLocation): Promise<void> {
    this.upsertInList(this.projectLocations, loc);
  }

  async deleteProjectLocation(companyId: string, locationId: string): Promise<boolean> {
    return this.deleteFromList(this.projectLocations, companyId, locationId);
  }

  async listContractors(companyId: string): Promise<Contractor[]> {
    const cid = assertCompanyId(companyId);
    return [...(this.contractors.get(cid) ?? [])];
  }

  async upsertContractor(contractor: Contractor): Promise<void> {
    this.upsertInList(this.contractors, contractor);
  }

  async deleteContractor(companyId: string, contractorId: string): Promise<boolean> {
    return this.deleteFromList(this.contractors, companyId, contractorId);
  }

  async listAssets(companyId: string): Promise<AssetRecord[]> {
    const cid = assertCompanyId(companyId);
    return [...(this.assets.get(cid) ?? [])];
  }

  async getAssetById(companyId: string, assetId: string): Promise<AssetRecord | null> {
    const cid = assertCompanyId(companyId);
    return (this.assets.get(cid) ?? []).find((a) => a.id === assetId) ?? null;
  }

  async findAssetByQrToken(qrToken: string): Promise<AssetRecord | null> {
    const tok = String(qrToken || '').trim();
    if (!tok) return null;
    for (const rows of this.assets.values()) {
      const hit = rows.find((a) => a.qrToken === tok);
      if (hit) return { ...hit };
    }
    return null;
  }

  async upsertAsset(asset: AssetRecord): Promise<void> {
    this.upsertInList(this.assets, asset);
  }

  async deleteAsset(companyId: string, assetId: string): Promise<boolean> {
    return this.deleteFromList(this.assets, companyId, assetId);
  }

  async listAssetCustodies(companyId: string, assetId?: string): Promise<AssetCustodyRecord[]> {
    const cid = assertCompanyId(companyId);
    const rows = this.assetCustodies.get(cid) ?? [];
    return assetId ? rows.filter((r) => r.assetId === assetId) : [...rows];
  }

  async upsertAssetCustody(custody: AssetCustodyRecord): Promise<void> {
    this.upsertInList(this.assetCustodies, custody);
  }

  async listAssetStatusHistory(companyId: string, assetId?: string): Promise<AssetStatusHistoryRecord[]> {
    const cid = assertCompanyId(companyId);
    const rows = this.assetStatusHistory.get(cid) ?? [];
    return (assetId ? rows.filter((r) => r.assetId === assetId) : [...rows]).sort((a, b) =>
      b.changedAtUtc.localeCompare(a.changedAtUtc),
    );
  }

  async appendAssetStatusHistory(rec: AssetStatusHistoryRecord): Promise<void> {
    this.upsertInList(this.assetStatusHistory, rec);
  }

  async listAssetServices(companyId: string, assetId?: string): Promise<AssetServiceRecord[]> {
    const cid = assertCompanyId(companyId);
    const rows = this.assetServices.get(cid) ?? [];
    return (assetId ? rows.filter((r) => r.assetId === assetId) : [...rows]).sort((a, b) =>
      b.serviceDate.localeCompare(a.serviceDate),
    );
  }

  async upsertAssetService(svc: AssetServiceRecord): Promise<void> {
    this.upsertInList(this.assetServices, svc);
  }

  async deleteAssetService(companyId: string, serviceId: string): Promise<boolean> {
    return this.deleteFromList(this.assetServices, companyId, serviceId);
  }

  async listAssetDocuments(companyId: string, assetId?: string): Promise<AssetDocumentRecord[]> {
    const cid = assertCompanyId(companyId);
    const rows = this.assetDocuments.get(cid) ?? [];
    return (assetId ? rows.filter((r) => r.assetId === assetId) : [...rows]).sort((a, b) =>
      b.uploadedAtUtc.localeCompare(a.uploadedAtUtc),
    );
  }

  async upsertAssetDocument(doc: AssetDocumentRecord): Promise<void> {
    this.upsertInList(this.assetDocuments, doc);
  }

  async deleteAssetDocument(companyId: string, docId: string): Promise<boolean> {
    return this.deleteFromList(this.assetDocuments, companyId, docId);
  }

  async listAssetAuditCycles(companyId: string): Promise<AssetAuditCycle[]> {
    const cid = assertCompanyId(companyId);
    return [...(this.assetAuditCycles.get(cid) ?? [])].sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
  }

  async upsertAssetAuditCycle(cycle: AssetAuditCycle): Promise<void> {
    this.upsertInList(this.assetAuditCycles, cycle);
  }

  async listAssetAuditEntries(companyId: string, cycleId?: string): Promise<AssetAuditEntry[]> {
    const cid = assertCompanyId(companyId);
    const rows = this.assetAuditEntries.get(cid) ?? [];
    return cycleId ? rows.filter((r) => r.cycleId === cycleId) : [...rows];
  }

  async upsertAssetAuditEntry(entry: AssetAuditEntry): Promise<void> {
    this.upsertInList(this.assetAuditEntries, entry);
  }

  async listAssetActivities(companyId: string, assetId?: string): Promise<AssetActivityRecord[]> {
    const cid = assertCompanyId(companyId);
    const rows = this.assetActivities.get(cid) ?? [];
    return (assetId ? rows.filter((r) => r.assetId === assetId) : [...rows]).sort((a, b) =>
      b.createdAtUtc.localeCompare(a.createdAtUtc),
    );
  }

  async appendAssetActivity(act: AssetActivityRecord): Promise<void> {
    const cid = assertCompanyId(act.companyId);
    const list = this.assetActivities.get(cid) ?? [];
    list.unshift({ ...act });
    this.assetActivities.set(cid, list);
  }

  async listAssetRequests(companyId: string): Promise<AssetRequestRecord[]> {
    const cid = assertCompanyId(companyId);
    return [...(this.assetRequests.get(cid) ?? [])].sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
  }

  async upsertAssetRequest(req: AssetRequestRecord): Promise<void> {
    this.upsertInList(this.assetRequests, req);
  }

  async getTableColumnPreference(
    companyId: string,
    userId: string,
    tableKey: string,
  ): Promise<TableColumnPreference | null> {
    const cid = assertCompanyId(companyId);
    const key = `${cid}:${userId}:${tableKey}`;
    const hit = this.tableColumnPreferences.get(key);
    return hit ? { ...hit, visibleColumns: [...hit.visibleColumns], columnOrder: [...hit.columnOrder] } : null;
  }

  async saveTableColumnPreference(pref: TableColumnPreference): Promise<void> {
    const cid = assertCompanyId(pref.companyId);
    const key = `${cid}:${pref.userId}:${pref.tableKey}`;
    this.tableColumnPreferences.set(key, {
      ...pref,
      companyId: cid,
      visibleColumns: [...pref.visibleColumns],
      columnOrder: [...pref.columnOrder],
    });
  }

  async deleteTableColumnPreference(companyId: string, userId: string, tableKey: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const key = `${cid}:${userId}:${tableKey}`;
    return this.tableColumnPreferences.delete(key);
  }

  async listAttendanceAppeals(
    companyId: string,
    filter?: { employeeId?: string; status?: AttendanceAppealStatus },
  ): Promise<AttendanceAppealRecord[]> {
    const cid = assertCompanyId(companyId);
    let rows = [...(this.attendanceAppeals.get(cid) ?? [])];
    if (filter?.employeeId) {
      rows = rows.filter((a) => a.employeeId === filter.employeeId || a.employeeUserId === filter.employeeId);
    }
    if (filter?.status) {
      rows = rows.filter((a) => a.status === filter.status);
    }
    return rows.sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
  }

  async getAttendanceAppealById(companyId: string, appealId: string): Promise<AttendanceAppealRecord | null> {
    const cid = assertCompanyId(companyId);
    const hit = (this.attendanceAppeals.get(cid) ?? []).find((a) => a.id === appealId);
    return hit ? { ...hit } : null;
  }

  async upsertAttendanceAppeal(appeal: AttendanceAppealRecord): Promise<void> {
    this.upsertInList(this.attendanceAppeals, appeal);
  }

  async saveLocationPing(ping: LocationPingRecord): Promise<void> {
    const cid = assertCompanyId(ping.companyId);
    const list = this.locationPings.get(cid) ?? [];
    const idx = list.findIndex((p) => p.id === ping.id);
    if (idx >= 0) list[idx] = { ...ping };
    else list.unshift({ ...ping });
    if (list.length > 5000) list.length = 5000;
    this.locationPings.set(cid, list);
  }

  async listLocationPings(
    companyId: string,
    opts?: { employeeId?: string; sinceUtc?: string; limit?: number },
  ): Promise<LocationPingRecord[]> {
    const cid = assertCompanyId(companyId);
    let rows = [...(this.locationPings.get(cid) ?? [])];
    if (opts?.employeeId) {
      rows = rows.filter((p) => p.employeeId === opts.employeeId || p.userId === opts.employeeId);
    }
    if (opts?.sinceUtc) {
      rows = rows.filter((p) => p.capturedAtUtc >= opts.sinceUtc!);
    }
    rows.sort((a, b) => b.capturedAtUtc.localeCompare(a.capturedAtUtc));
    if (opts?.limit && opts.limit > 0) {
      rows = rows.slice(0, opts.limit);
    }
    return rows;
  }

  async purgeLocationPingsBefore(companyId: string, cutoffUtc: string): Promise<number> {
    const cid = assertCompanyId(companyId);
    const existing = this.locationPings.get(cid) ?? [];
    const kept = existing.filter((p) => p.capturedAtUtc >= cutoffUtc);
    const purged = existing.length - kept.length;
    this.locationPings.set(cid, kept);
    return purged;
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
      isSample: true,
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
      isSample: true,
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
      isSample: true,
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

  // Seed second non-demo tenant company: TDC Head Office (starts with 0 projects; allowSeededCode exception for 'TDC')
  const existingSecond = (await store.findCompanyByCode('TDC')) ?? (await store.findCompanyBySlug('tdc'));
  const secondCompanyId = existingSecond?.id || uuidv7();
  if (!existingSecond) {
    await store.createCompany({
      id: secondCompanyId,
      name: DEFAULT_TDC_COMPANY_NAME,
      nameAr: DEFAULT_TDC_COMPANY_NAME_AR,
      slug: 'tdc',
      code: 'TDC',
      appName: DEFAULT_APP_NAME,
      workSiteLabel: DEFAULT_WORK_SITE_LABEL,
      isDemo: false,
      registrationNumber: 'CR-4030998877',
      address: 'Olaya District, Riyadh, Saudi Arabia',
      contactEmail: 'ops@tdc.sa',
      contactPhone: '+966 11 400 2000',
      defaultTimezone: 'Asia/Riyadh',
      ...defaultCompanyPolicies(),
      weekendDays: ['FRI', 'SAT'],
      retentionDays: 730,
      enabledModules: [...ALL_DEFAULT_MODULES],
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    });
  }

  // No built-in default project is created for TDC (users add their first project explicitly).
  const yanbuSiteId = '';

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
