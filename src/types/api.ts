export type Role =
  | 'SuperAdmin'
  | 'CompanyAdmin'
  | 'HR'
  | 'Manager'
  | 'ProjectAdmin'
  | 'ProjectManager'
  | 'Employee'
  | 'User'
  | 'AssetManager'
  | 'StoreKeeper'
  | 'ProjectITAdmin'
  | 'DepartmentHead'
  | 'Auditor';

export type ThemeMode = 'light' | 'dark' | 'system';

export type PhotoStatus = 'none' | 'approved' | 'pending_hr' | 'needs_review' | 'rejected';

export interface PhotoSettings {
  chinCropRatio: number;
  chinCropRationale?: string;
  requireHrApproval: boolean;
  consentLine?: string;
}

export interface AttendanceWorkflowConfig {
  approvalStages: 1 | 2;
  fieldActivityApprover: 'ProjectManager' | 'ProjectAdmin' | 'HR';
}

export interface PhotoAdjustments {
  zoom?: number;
  offsetX?: number;
  offsetY?: number;
  rotationDeg?: number;
  brightness?: number;
}

export interface PhotoQualityCheckItem {
  key: string;
  label: string;
  passed: boolean;
  message: string;
}

export interface PhotoPipelineResponse {
  previewOnly?: boolean;
  status: string;
  photoStatus?: PhotoStatus;
  processedPhotoFileId?: string | null;
  pendingPhotoFileId?: string | null;
  processedPhotoUrl?: string | null;
  pendingPhotoUrl?: string | null;
  beforePreviewDataUrl?: string;
  afterPreviewDataUrl?: string | null;
  failureReason?: string;
  message?: string;
  checks?: PhotoQualityCheckItem[];
  failures?: string[];
  chinCropRatio?: number;
  chinCropRationale?: string;
  consentLine?: string;
  processorName?: string;
}

export interface PhotoReviewItemDTO {
  employeeId: string;
  userId: string;
  employeeCode?: string;
  fullName: string;
  department: string;
  workSiteId: string;
  photoStatus: PhotoStatus;
  photoReviewComment: string | null;
  photoUpdatedAtUtc: string | null;
  photoChinCropRatio: number | null;
  photoProcessorName: string | null;
  processedPhotoUrl: string | null;
  pendingPhotoUrl: string | null;
  originalPhotoUrl: string | null;
}

export interface Principal {
  userId: string;
  companyId: string;
  email: string;
  fullName: string;
  role: Role;
  permissions: string[];
  mustChangePassword?: boolean;
  themePreference?: ThemeMode;
  assignedProjectIds?: string[];
  projectScope?: 'all' | 'assigned';
  departmentScope?: 'all' | 'assigned' | 'specific';
  allowedDepartments?: string[];
  sensitiveData?: {
    salaryPayroll: boolean;
    nationalId: boolean;
    contactInfo: boolean;
    gpsLocation: boolean;
    confidentialDocs: boolean;
  };
  pageMatrix?: Record<string, string[]>;
  processedPhotoUrl?: string | null;
  photoStatus?: PhotoStatus;
  photoConsentLine?: string;
  featureFlags?: Record<string, boolean>;
}

export interface SessionDeviceDTO {
  id: string;
  sessionKind?: 'web' | 'mobile';
  deviceLabel: string;
  deviceId?: string;
  platform?: string;
  appVersion?: string;
  hasPushToken?: boolean;
  ipAddress: string;
  createdAtUtc: string;
  lastSeenAtUtc: string;
  idleExpiresAtUtc: string;
  absoluteExpiresAtUtc: string;
  current: boolean;
  revoked: boolean;
}

export interface MobileProfileDocumentDTO {
  id: string;
  kind: string;
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAtUtc: string;
  url: string;
}

export interface MobileProfileHRCommentDTO {
  id: string;
  authorUserId: string;
  authorName: string;
  decision: 'Submitted' | 'Approved' | 'ChangesRequested' | 'Rejected' | 'Comment';
  comment: string;
  createdAtUtc: string;
}

export interface MobileProfileReviewItemDTO {
  companyId: string;
  userId: string;
  employeeId: string;
  fullNameEn: string;
  fullNameAr: string;
  designation: string;
  department: string;
  dateOfBirth: string;
  nationality: string;
  gender: string;
  address: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  emergencyContactRelation: string;
  customFields: Record<string, string>;
  photoFileId?: string;
  photoUrl: string | null;
  idDocumentFileId?: string;
  documents: MobileProfileDocumentDTO[];
  submissionStatus: 'Draft' | 'Submitted' | 'ChangesRequested' | 'Approved' | 'Rejected';
  hrComments: MobileProfileHRCommentDTO[];
  latestHrComment?: string;
  submittedAtUtc?: string;
  reviewedBy?: string;
  reviewedAtUtc?: string;
  updatedAtUtc: string;
}

export interface MenuEntry {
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
  items: MenuEntry[];
}

export interface ModuleDescriptor {
  id: string;
  name: string;
  dependencies: string[];
  permissions: { code: string; description: string }[];
  menuEntries: MenuEntry[];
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

export type PunchChannel = 'web' | 'mobile' | 'qr';
export type EarlyCheckoutReasonMode = 'early_only' | 'always' | 'never';
export type GreetingPeriod = 'morning' | 'afternoon' | 'evening';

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
  locationTrackingEnabled?: boolean;
  locationRetentionDays?: number;
  enabledModules: string[];
  departments: string[];
  defaultShift: ShiftConfig;
  signInPolicy: SignInPolicy;
  emailSettings: EmailSettings;
  onboardingConfig?: OnboardingConfig;
  photoSettings?: PhotoSettings;
  attendanceWorkflow?: AttendanceWorkflowConfig;
  earlyCheckoutReasonMode?: EarlyCheckoutReasonMode;
  appealMaxDaysBack?: number;
  appealTwoStageApproval?: boolean;
  allowedPunchSources?: PunchChannel[];
  allowFutureBulkAttendance?: boolean;
  allowEmulatorPunches?: boolean;
  featureFlags?: Record<string, boolean>;
  hideSoonBadges?: boolean;
  menuVersion?: string;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface PublicCompanyBrandingDTO {
  id: string;
  slug: string;
  code?: string;
  name: string;
  nameAr?: string;
  appName?: string;
  workSiteLabel?: string;
  isDemo?: boolean;
  defaultLanguage?: 'en' | 'ar';
  registrationNumber?: string;
  logoUrl?: string;
  logoVersion: number;
}

export interface CompanyTemplate {
  schemaVersion: string;
  exportedAtUtc?: string;
  defaultTimezone: string;
  defaultLanguage: 'en' | 'ar';
  weekendDays: string[];
  retentionDays: number;
  enabledModules: string[];
  departments: string[];
  defaultShift: ShiftConfig;
  signInPolicy: SignInPolicy;
  emailSettings: EmailSettings;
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
  createdAtUtc?: string;
  updatedAtUtc?: string;
  zones?: GeofenceZoneDTO[];
  zoneSummary?: string;
  assignedEmployeeCount?: number;
  attendanceRecordCount?: number;
  assignedDepartments?: string[];
  canDelete?: boolean;
  webPunchPolicy?: 'allow' | 'allow_network_only' | 'require_mobile_app';
  allowedNetworkCidrs?: string[];
  allowedPunchSources?: PunchChannel[];
  hasQrSecret?: boolean;
  qrUpdatedAtUtc?: string;
  locations?: ProjectLocationDTO[];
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

export type DbAdapterKind = 'memory' | 'duckdb' | 'mongo' | 'mysql' | 'postgres';

export type ConnectionFailureType =
  | 'timeout'
  | 'refused'
  | 'certificate'
  | 'authentication'
  | 'dns'
  | 'unknown';

export interface ConnectionTestStepDTO {
  step:
    | 'dns'
    | 'tcp'
    | 'tls'
    | 'auth'
    | 'ping'
    | 'write_read_del'
    | 'select_1'
    | 'tx_write_rollback'
    | 'connect'
    | 'lock'
    | 'inspect'
    | 'migrate'
    | 'baseline'
    | 'adopt'
    | 'seed_copy'
    | 'smoke_demo'
    | 'smoke_tdc'
    | 'switch'
    | (string & {});
  label?: string;
  ok: boolean;
  durationMs: number;
  detail: string;
  errorType?: ConnectionFailureType;
  advice?: string;
}

export interface DatabaseConfigInput {
  adapter: DbAdapterKind;
  mongoUri?: string;
  mongoDb?: string;
  mysqlHost?: string;
  mysqlPort?: number;
  mysqlDatabase?: string;
  mysqlUser?: string;
  mysqlPassword?: string;
  mysqlTls?: boolean;
  postgresUri?: string;
  postgresDirectUri?: string;
  postgresHost?: string;
  postgresPort?: number;
  postgresDatabase?: string;
  postgresUser?: string;
  postgresPassword?: string;
  postgresTls?: boolean;
  postgresAllowSelfSigned?: boolean;
  postgresMaxConnections?: number;
}

export type ConnectionHealthState = 'connected' | 'degraded' | 'not_configured' | 'error';

export type ConnectionItemKey = 'duckdb' | 'mongo' | 'postgres' | 'mysql' | 'memory' | 'redis' | 'google_sheets';

export interface ItemCheckHistoryEntryDTO {
  checkedAtUtc: string;
  status: ConnectionHealthState;
  latencyMs: number | null;
  message: string;
  errorType?: ConnectionFailureType;
  source: 'manual' | 'background' | 'switch';
  serverVersion?: string;
}

export interface LiveConnectionChipDTO {
  kind: 'database' | 'cache';
  adapter: DbAdapterKind | 'redis' | 'memory';
  label: string;
  status: ConnectionHealthState;
  stateLabel: 'Connected' | 'Slow' | 'Error' | 'Not configured' | 'Cache off';
  live: boolean;
  databaseName?: string;
  schemaName?: string;
  schemaVersion?: string;
  serverVersion?: string;
  latencyMs: number | null;
  hitRate?: number;
  errorType?: ConnectionFailureType;
  usingFallback: boolean;
  message?: string;
  checkedAtUtc: string;
}

export interface LiveTreeItemStatusDTO {
  key: ConnectionItemKey;
  configured: boolean;
  active: boolean;
  enabled?: boolean;
  status: ConnectionHealthState;
  latencyMs: number | null;
  databaseName?: string;
  schemaName?: string;
  schemaVersion?: string;
  serverVersion?: string;
  errorType?: ConnectionFailureType;
  usingFallback?: boolean;
  message?: string;
  lastCheckedAtUtc?: string | null;
}

export interface LiveConnectionsStatusDTO {
  checkedAtUtc: string;
  degradedThresholdDbMs: number;
  degradedThresholdCacheMs: number;
  activeAdapter: DbAdapterKind;
  activeDatabase: string;
  activeSchema: string;
  schemaVersion?: string;
  primaryDb: LiveConnectionChipDTO;
  cache: LiveConnectionChipDTO;
  items: Record<ConnectionItemKey, LiveTreeItemStatusDTO>;
}

export interface ConnectionTestTelemetry {
  status: ConnectionHealthState;
  latencyMs: number | null;
  testedAtUtc: string | null;
  message?: string;
  errorType?: ConnectionFailureType;
  advice?: string;
  serverVersion?: string;
  steps?: ConnectionTestStepDTO[];
}

export interface ServerDatabaseStatus {
  setupLocked: boolean;
  dbAdapter: DbAdapterKind;
  previousDbAdapter?: DbAdapterKind | null;
  mongoDb: string;
  hasMongoUri: boolean;
  uriMasked?: string;
  mysqlHost?: string;
  mysqlPort?: number;
  mysqlDatabase?: string;
  mysqlUser?: string;
  mysqlHasPassword: boolean;
  postgresHost?: string;
  postgresPort?: number;
  postgresDatabase?: string;
  postgresUser?: string;
  postgresHasPassword?: boolean;
  postgresHasUri?: boolean;
  postgresUriMasked?: string;
  postgresHasDirectUri?: boolean;
  postgresDirectUriMasked?: string;
  postgresTls?: boolean;
  postgresAllowSelfSigned?: boolean;
  postgresMaxConnections?: number;
}

export interface PersistenceDiagnosticsDTO {
  persistent: boolean;
  configFilePath: string;
  configFileExists: boolean;
  ephemeralWarning: boolean;
  envDbOverride: boolean;
  advice: string;
}

export interface PublicServerConfigStatus extends ServerDatabaseStatus {
  mysqlTls?: boolean;
  redisEnabled: boolean;
  redisHost?: string;
  redisPort?: number;
  redisDb?: number;
  redisHasPassword: boolean;
  redisHasUrl: boolean;
  redisUrlMasked?: string;
  redisTls: boolean;
  redisAllowSelfSigned?: boolean;
  sheetsEnabled: boolean;
  sheetsSpreadsheetId?: string;
  sheetsServiceAccountEmail?: string;
  sheetsHasPrivateKey: boolean;
  sheetsTabPrefix?: string;
  sheetsSyncIntervalMinutes?: number;
  duckdbMode?: 'memory' | 'file';
  duckdbPath?: string;
  duckdbMemoryLimit?: string;
  duckdbThreads?: number;
  duckdbTempDir?: string;
  duckdbBackupEnabled?: boolean;
  duckdbLastBackupAtUtc?: string;
  duckdbLastBackupFileName?: string;
  useFastReportingStore?: boolean;
  reportingSyncIntervalSeconds?: number;
  reportingMaxStalenessSeconds?: number;
  envOverrides?: {
    database?: boolean;
    redis?: boolean;
    googleSheets?: boolean;
  };
  persistence?: PersistenceDiagnosticsDTO;
  lastTests?: {
    database?: ConnectionTestTelemetry;
    redis?: ConnectionTestTelemetry;
    googleSheets?: ConnectionTestTelemetry;
  };
  tests?: {
    database?: ConnectionTestTelemetry;
    redis?: ConnectionTestTelemetry;
    googleSheets?: ConnectionTestTelemetry;
  };
  itemTests?: Partial<Record<ConnectionItemKey, ConnectionTestTelemetry>>;
  itemHistories?: Partial<Record<ConnectionItemKey, ItemCheckHistoryEntryDTO[]>>;
  publicAppUrl?: string;
  mobilePackageInfo?: MobilePackageInfoDTO | null;
}

export interface MobilePackageInfoDTO {
  releaseId?: string;
  version: string;
  buildNumber: number;
  zipFileName: string;
  apkFileName: string;
  apkIncluded: boolean;
  sha256: string;
  sizeBytes: number;
  publicAppUrl: string;
  minimumAndroidVersion: string;
  minimumAppVersion: string;
  builtAtUtc: string;
  releaseDateUtc?: string;
  downloadCount?: number;
  storageProvider?: VaultProvider;
  storageKey?: string;
  source?: 'vault' | 'public_downloads';
}

export interface MobileAppInfoDTO {
  appName: string;
  version: string;
  buildNumber: number;
  minimumAppVersion: string;
  minimumAndroidVersion: string;
  publicAppUrl: string;
  downloadUrl: string;
  publicPageUrl?: string;
  packageReady: boolean;
  downloadCount?: number;
  source?: 'vault' | 'public_downloads' | 'none';
  packageInfo: MobilePackageInfoDTO | null;
}

export interface MobileReleaseRecordDTO {
  id: string;
  version: string;
  buildNumber: number;
  apkFileName: string;
  zipFileName: string;
  sizeBytes: number;
  sha256: string;
  releasedAtUtc: string;
  isCurrent: boolean;
  downloadCount: number;
  storageProvider: VaultProvider;
  storageKey: string;
  providerRef: string;
  vaultCompanyId: string;
  uploadedBy?: string;
  uploadedByName?: string;
}

export interface MobileReleasesResponseDTO {
  publicAppUrl: string;
  defaultPublicAppUrl: string;
  publicPageUrl: string;
  downloadUrl: string;
  maxUploadBytes: number;
  maxRetained: number;
  currentRelease: MobileReleaseRecordDTO | null;
  packageInfo: MobilePackageInfoDTO | null;
  releases: MobileReleaseRecordDTO[];
  fallbackRelease: {
    version: string;
    apkFileName: string;
    zipFileName: string;
    sizeBytes: number;
    sha256: string;
    releasedAtUtc: string;
    downloadCount: number;
  } | null;
  storage: {
    activeProvider: VaultProvider;
    providerLabel: string;
    externalProviderConfigured: boolean;
    fallbackFolder: string;
    fallbackDetected: boolean;
  };
}

export interface CacheStatsDTO {
  adapter: 'memory' | 'redis';
  configured: boolean;
  connected: boolean;
  fallbackActive: boolean;
  circuitOpen?: boolean;
  circuitOpenUntilUtc?: string | null;
  consecutiveFailures?: number;
  latencyMs: number | null;
  lastError?: string;
  lastCheckedAtUtc?: string;
  hits: number;
  misses: number;
  sets: number;
  deletes: number;
  errors: number;
  fallbacks: number;
  hitRate: number;
}

export interface RedisCircuitBreakerStateDTO {
  open: boolean;
  consecutiveFailures: number;
  openUntilUtc: string | null;
  lastError: string | null;
}

export interface SchemaDiffReportDTO {
  compatible: boolean;
  status: 'match' | 'safe_additive_only' | 'incompatible';
  missingTables: string[];
  missingColumns: Array<{ table: string; column: string }>;
  typeMismatches: Array<{ table: string; column: string; expected: string; actual: string }>;
  extraTables: string[];
  summary: string;
}

export interface MaintenanceStatusDTO {
  active: boolean;
  reason?: string | null;
  message: string;
  schemaVersion?: string | null;
  dbSchemaVersion?: string | null;
  targetSchemaVersion?: string;
  codeVersion?: string;
}

export interface SafeSwitchVerificationDTO {
  steps: ConnectionTestStepDTO[];
  copiedCounts: Record<string, number>;
  caseKind?: 'empty' | 'baselined' | 'unbaselined';
  requiresAdopt?: boolean;
  schemaDiff?: SchemaDiffReportDTO;
  baseline?: {
    version: string;
    checksum: string;
    recordedAtUtc: string;
  };
  smokeTest: {
    demo: { ok: boolean; companyCode: string; identifier: string; durationMs: number; detail: string };
    tdc: { ok: boolean; companyCode: string; identifier: string; durationMs: number; detail: string };
  };
}

export interface LoginDiagnosticEntryDTO {
  recordedAtUtc: string;
  route: 'web' | 'mobile';
  outcome: 'success' | 'invalid_credentials' | 'error';
  totalMs: number;
  steps: {
    rateLimitMs: number;
    companyLookupMs: number;
    userQueryMs: number;
    passwordCheckMs: number;
    onboardingCheckMs: number;
    sessionCreateMs: number;
    auditWriteMs: number;
  };
  sessionBackend: 'redis+db' | 'db_fallback' | 'none';
  redisCalls: number;
  redisSkippedCircuitOpen: boolean;
  error?: string;
}

export interface ConnectionsDiagnoseResponseDTO {
  diagnosedAtUtc: string;
  activeAdapter: DbAdapterKind;
  activeDatabase: string;
  previousAdapter: DbAdapterKind | null;
  database: {
    ok: boolean;
    latencyMs: number;
    errorType?: ConnectionFailureType;
    advice?: string;
    poolConfig: Record<string, unknown> | null;
    steps: ConnectionTestStepDTO[];
  };
  redis: {
    configured: boolean;
    ok: boolean;
    errorType?: ConnectionFailureType;
    advice?: string;
    circuitBreaker: RedisCircuitBreakerStateDTO;
    cacheStats: CacheStatsDTO;
    steps: ConnectionTestStepDTO[];
  };
  loginTimings: LoginDiagnosticEntryDTO[];
  config: PublicServerConfigStatus | null;
}

export interface CollectionMigrationDigest {
  collection: string;
  sourceCount: number;
  targetCount: number;
  sha256: string;
  ndjsonBytes: number;
  verified: boolean;
}

export interface DataMigrationReport {
  id: string;
  dryRun: boolean;
  sourceAdapter: string;
  targetAdapter: string;
  companyIdFilter?: string;
  startedAtUtc: string;
  finishedAtUtc: string;
  durationMs: number;
  totalSourceRecords: number;
  totalTargetRecords: number;
  overallSha256: string;
  rollbackBackupId?: string;
  rollbackPlan: string[];
  collections: CollectionMigrationDigest[];
  ndjsonPreviewSample?: string;
  status: 'dry_run_ready' | 'completed' | 'failed';
  error?: string;
}

export interface DataConnectionsResponseDTO {
  activeAdapter: DbAdapterKind;
  activeDatabase: string;
  activeSchema?: string;
  schemaVersion?: string;
  previousAdapter?: DbAdapterKind | null;
  config: PublicServerConfigStatus | null;
  cacheStats: CacheStatsDTO;
  circuitBreaker?: RedisCircuitBreakerStateDTO;
  collectionCounts: Record<string, number>;
  liveStatus?: LiveConnectionsStatusDTO;
}

export interface MobileEmulatorContextDTO {
  company: {
    id: string;
    code: string | null;
    slug: string;
    name: string;
    nameAr: string;
    isDemo: boolean;
    allowEmulatorPunches: boolean;
  };
  sites: Array<{
    id: string;
    code: string;
    name: string;
    nameAr: string;
    latitude: number;
    longitude: number;
    radiusMeters: number;
    shape: 'circle' | 'polygon';
    active: boolean;
  }>;
  demoAccounts: Array<{
    userId: string;
    employeeCode: string;
    email: string;
    fullName: string;
    role: string;
    department: string;
    workSiteId: string;
  }>;
}

export interface MobileEmulatorDemoLoginResponse {
  token: string;
  tokenType: string;
  sessionId: string;
  deviceId: string;
  expiresAtUtc: string;
  absoluteExpiresAtUtc: string;
  idleDays: number;
  mustChangePassword: boolean;
  user: {
    userId: string;
    employeeCode: string | null;
    fullName: string;
    email: string;
    role: string;
    languagePreference: 'en' | 'ar';
  };
  company: {
    id: string;
    code: string | null;
    name: string;
    nameAr: string;
    logoUrl: string | null;
  };
}

export interface DatabaseConfigState {
  activeAdapter: DbAdapterKind;
  activeDatabase: string;
  activeCompanyId?: string;
  config: ServerDatabaseStatus;
  message?: string;
}

export interface WizardDraftPayload {
  currentStep: number;
  database: {
    adapter: DbAdapterKind;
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

export interface SetupStatus {
  needsSetup: boolean;
  locked: boolean;
  wizardEnabled?: boolean;
  tokenRequired: boolean;
  config: ServerDatabaseStatus;
  maintenance?: MaintenanceStatusDTO;
}

export interface TestResult {
  ok: boolean;
  message: string;
}

export interface EmployeeDTO {
  id: string;
  companyId: string;
  userId: string;
  employeeCode?: string;
  fullName: string;
  fullNameAr?: string;
  email: string;
  role: Role;
  department: string;
  workSiteId: string;
  managerId?: string;
  joiningDate?: string;
  shiftId?: string;
  geofenceZoneId?: string;
  nationalIdMasked: string;
  nationalId?: string;
  mobileMasked: string;
  mobile?: string;
  consentRecordedAtUtc: string;
  consentVersion: string;
  retentionUntilUtc: string;
  active: boolean;
  assignedProjectIds?: string[];
  employeeType?: 'TDC' | 'Contractor';
  contractorId?: string;
  jobTitle?: string;
  designation?: string;
  workSiteName?: string;
  processedPhotoUrl?: string | null;
  photoStatus?: PhotoStatus;
  photoReviewComment?: string;
  createdAtUtc?: string;
}

export interface OutstandingCustodyAssetDTO {
  id: string;
  assetTag: string;
  description: string;
  custodyNumber: string;
  role: string;
}

export interface EmployeeDetailDTO extends EmployeeDTO {
  processedPhotoFileId?: string | null;
  pendingPhotoFileId?: string | null;
  photoFileId?: string;
  photoUpdatedAtUtc?: string | null;
  photoChinCropRatio?: number;
  outstandingCustodiesCount: number;
  outstandingAssets: OutstandingCustodyAssetDTO[];
  documentsCount: number;
  activeSessionsCount: number;
  profileSubmissionStatus?: string;
  canViewSensitive?: boolean;
  canUnmaskPhone?: boolean;
}

export interface CheckedZoneSnapshot {
  id: string;
  name: string;
  shape: 'circle' | 'polygon';
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  verticesCount: number;
  outsidePolicy: OutsideZonePolicy;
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
  source?: string;
  sourceLabel?: string;
  isEmulator?: boolean;
  workDateLocal?: string;
  bulkStatus?: 'Full Day' | 'Off Day' | 'Absent';
  supersededAtUtc?: string;
  bulkActorName?: string;
  bulkSavedAtUtc?: string;
  fieldActivityId?: string;
  fieldActivityCategory?: string;
  fieldActivityStatus?: 'pending' | 'approved' | 'rejected';
  checkInLatitude?: number;
  checkInLongitude?: number;
  checkOutLatitude?: number;
  checkOutLongitude?: number;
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

export interface PageResult<T> {
  items: T[];
  nextCursor?: string;
  hasMore: boolean;
  total?: number;
  page?: number;
  pageSize?: number;
  selectOptions?: Record<string, string[]>;
}

// --- Task 5 & 6: Invitations & Onboarding ---
export type NationalIdType = 'saudi_national_id' | 'iqama' | 'passport';
export type InvitationStatus =
  | 'Invited'
  | 'Verified'
  | 'Submitted'
  | 'ChangesRequested'
  | 'Approved'
  | 'Rejected'
  | 'Revoked'
  | 'Expired';

export interface InvitationDTO {
  id: string;
  companyId: string;
  email: string;
  mobileMasked: string;
  nationalIdType: NationalIdType;
  nationalIdMasked: string;
  fullName?: string;
  department?: string;
  workSiteId?: string;
  managerId?: string;
  joiningDate?: string;
  status: InvitationStatus;
  invitedBy: string;
  createdAtUtc: string;
  updatedAtUtc: string;
  expiresAtUtc: string;
  lastSentAtUtc: string;
  completenessPercent?: number;
  missingItems?: string[];
}

export interface ImportRowResult {
  rowNumber: number;
  email: string;
  status: 'imported' | 'error';
  error?: string;
  invitationId?: string;
}

export interface OnboardingSubmissionDTO {
  invitationId: string;
  companyId: string;
  consentAccepted: boolean;
  consentVersion: string;
  consentRecordedAtUtc?: string;
  photoFileId?: string;
  idDocumentFileId?: string;
  fullNameEn: string;
  fullNameAr: string;
  dateOfBirth: string;
  nationality: string;
  gender: string;
  address: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  emergencyContactRelation: string;
  department: string;
  jobTitle: string;
  workSiteId: string;
  joiningDate: string;
  customFields: Record<string, string>;
  status: 'Draft' | 'Submitted' | 'ChangesRequested' | 'Approved' | 'Rejected';
  reviewComment?: string;
  reviewedBy?: string;
  reviewedAtUtc?: string;
  createdEmployeeId?: string;
  createdEmployeeCode?: string;
  updatedAtUtc: string;
  completenessPercent?: number;
  missingItems?: string[];
}

// --- Task 7: Scheduling ---
export type ShiftType = 'fixed' | 'flexible' | 'rotating' | 'split' | 'night_cross_midnight' | 'remote_rotation';

export interface ShiftDefinitionDTO {
  id: string;
  companyId: string;
  name: string;
  type: ShiftType;
  startLocal: string;
  endLocal: string;
  requiredMinutes: number;
  breakMinutes: number;
  maxContinuousMinutes: number;
  minBreakMinutes: number;
  lateGraceMinutes: number;
  earlyLeaveGraceMinutes: number;
  halfDayThresholdMinutes: number;
  punchWindowBeforeMinutes: number;
  punchWindowAfterMinutes: number;
  overtimeEnabled: boolean;
  overtimeMultiplier: number;
  rotationOnDays?: number;
  rotationOffDays?: number;
  rotationAnchorDate?: string;
  crossesMidnight: boolean;
  active: boolean;
}

export interface SchedulingPolicyDTO {
  id: string;
  companyId: string;
  effectiveFrom: string;
  dailyHours: number;
  weeklyHours: number;
  ramadanDailyHours: number;
  ramadanWeeklyHours: number;
  overtimeMultiplier: number;
  maxContinuousHours: number;
  minBreakMinutes: number;
}

export interface HolidayEntryDTO {
  id: string;
  companyId: string;
  siteId: string;
  date: string;
  name: string;
  paid: boolean;
}

export interface RamadanScheduleDTO {
  id: string;
  companyId: string;
  name: string;
  startDate: string;
  endDate: string;
  dailyMinutes: number;
  weeklyMinutes: number;
  eligibility: 'all' | 'selected';
  eligibleEmployeeIds: string[];
}

export interface ResolvedDayScheduleDTO {
  employeeId: string;
  date: string;
  weekday: string;
  status: 'Working' | 'WeeklyOff' | 'Holiday' | 'RemoteOff';
  shift: ShiftDefinitionDTO | null;
  effectiveStartLocal: string;
  effectiveEndLocal: string;
  expectedMinutes: number;
  breakMinutes: number;
  isRamadan: boolean;
  isNightCrossMidnight: boolean;
  holidayName?: string;
  published: boolean;
}

export interface ShiftSwapRequestDTO {
  id: string;
  companyId: string;
  requesterUserId: string;
  targetUserId: string;
  date: string;
  requesterShiftId: string;
  targetShiftId: string;
  reason: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  createdAtUtc: string;
}

// --- Task 8 & 9: Attendance Engine & Geofence ---
export type DailyAttendanceStatus =
  | 'Present'
  | 'Late'
  | 'EarlyLeave'
  | 'HalfDay'
  | 'Absent'
  | 'MissingPunch'
  | 'OnLeave'
  | 'Holiday'
  | 'WeeklyOff';

export interface RawPunchEventDTO {
  id: string;
  companyId: string;
  employeeId: string;
  workSiteId: string;
  workDateLocal: string;
  siteTimezone: string;
  punchType: 'check_in' | 'check_out' | 'break_start' | 'break_end';
  serverTimeUtc: string;
  deviceTimeUtc: string;
  source: 'web' | 'mobile' | 'manual' | 'biometric' | 'kiosk' | 'qr';
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  deviceId: string;
  idempotencyKey: string;
  remoteNote?: string;
  riskFlags: string[];
  geofenceInside?: boolean;
  distanceMeters?: number | null;
  checkedZoneId?: string | null;
  checkedZoneName?: string | null;
  checkedZoneSnapshot?: CheckedZoneSnapshot | null;
  needsReview: boolean;
  autoClosed?: boolean;
}

export interface DailySummaryDTO {
  id: string;
  companyId: string;
  employeeId: string;
  workDateLocal: string;
  status: DailyAttendanceStatus;
  workedMinutes: number;
  breakMinutes: number;
  overtimeMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  firstCheckInUtc: string | null;
  lastCheckOutUtc: string | null;
  needsReview: boolean;
  version: number;
  recalculatedAtUtc: string;
  history: Array<{
    version: number;
    calculatedAtUtc: string;
    reason: string;
    status: DailyAttendanceStatus;
    workedMinutes: number;
    breakMinutes: number;
    overtimeMinutes: number;
  }>;
}

export type OutsideZonePolicy = 'block' | 'allow_and_flag' | 'require_reason_and_approval';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface GeofenceZoneDTO {
  id: string;
  companyId: string;
  workSiteId: string;
  name: string;
  shape: 'circle' | 'polygon';
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  vertices: LatLng[];
  outsidePolicy: OutsideZonePolicy;
  maxAccuracyMeters: number;
  temporary: boolean;
  expiresAtUtc?: string;
  assignedEmployeeIds: string[];
  assignedDepartments: string[];
  assignedShiftIds: string[];
  active: boolean;
  createdAtUtc: string;
}

export interface GeofenceDecisionDTO {
  inside: boolean;
  distanceMeters: number;
  matchedZoneId: string | null;
  matchedZoneName: string | null;
  matchedZone?: CheckedZoneSnapshot | null;
  outsidePolicy: OutsideZonePolicy;
  policyAction: 'allow' | 'block' | 'flag' | 'require_reason';
  riskFlags: string[];
}

export interface MapProviderConfig {
  providerName: string;
  tileUrlTemplate: string;
  attribution: string;
  maxZoom: number;
}

export interface GeocodeResultDTO {
  displayName: string;
  lat: number;
  lng: number;
  source: 'coordinates' | 'nominatim';
  type?: string;
}

export interface GeocodeResponseDTO {
  query: string;
  provider: string;
  attribution: string;
  cached: boolean;
  results: GeocodeResultDTO[];
}

// --- Task 10: Live Monitoring ---
export interface LocationTrailPointDTO {
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  insideZone?: boolean;
  recordedAtUtc: string;
}

export interface LiveEmployeeSnapshotDTO {
  employeeId: string;
  employeeName: string;
  department: string;
  workSiteId: string;
  workSiteName: string;
  shiftId?: string;
  state: 'checked_in' | 'on_break' | 'late' | 'absent' | 'on_leave' | 'checked_out' | 'outside_zone' | 'stale';
  isLate: boolean;
  outsideZone: boolean;
  stale: boolean;
  signalStatus?: 'live' | 'stale' | 'no_signal';
  lastSignalUtc: string | null;
  checkInUtc: string | null;
  checkOutUtc: string | null;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  trail?: LocationTrailPointDTO[];
  riskFlags: string[];
}

export interface LiveDashboardSnapshotDTO {
  companyId: string;
  generatedAtUtc: string;
  staleThresholdMinutes: number;
  counts: {
    expected: number;
    checkedIn: number;
    onBreak: number;
    late: number;
    absent: number;
    onLeave: number;
    checkedOut: number;
    outsideZone: number;
    stale: number;
  };
  employees: LiveEmployeeSnapshotDTO[];
}

export type DailyApprovalState =
  | 'Pending'
  | 'Approved by Project Admin'
  | 'Approved by Project Manager'
  | 'Rejected'
  | 'Returned';

export type ApprovalExceptionCode =
  | 'outside_zone'
  | 'field_activity'
  | 'missing_punch'
  | 'low_accuracy'
  | 'flagged_risk';

export interface DailyApprovalRecordDTO {
  id: string;
  companyId: string;
  employeeId: string;
  employeeName: string;
  employeeCode?: string;
  workSiteId: string;
  workSiteName: string;
  workDateLocal: string;
  attendanceRecordId?: string;
  state: DailyApprovalState;
  stagesRequired: 1 | 2;
  hasException: boolean;
  exceptionFlags: ApprovalExceptionCode[];
  workedMinutes: number;
  source?: string;
  stage1ByName?: string;
  stage1AtUtc?: string;
  stage2ByName?: string;
  stage2AtUtc?: string;
  returnedComment?: string;
  rejectedReason?: string;
  lockedForPayroll: boolean;
  lockedAtUtc?: string;
  processedPhotoUrl?: string | null;
  photoStatus?: PhotoStatus;
  corrections: Array<{
    correctedByName: string;
    actorRole: string;
    previousState: DailyApprovalState;
    nextState: DailyApprovalState;
    reason: string;
    correctedAtUtc: string;
  }>;
  updatedAtUtc: string;
}

export type FieldActivityCategory = 'Field visit' | 'Government office' | 'Client site' | 'Other';

export interface FieldActivityRequestDTO {
  id: string;
  companyId: string;
  employeeId: string;
  employeeName: string;
  employeeCode?: string;
  workSiteId: string;
  workSiteName: string;
  workDateLocal: string;
  attendanceRecordId?: string;
  category: FieldActivityCategory;
  comment: string;
  attachmentUrl?: string;
  attachmentName?: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  reviewedByName?: string;
  reviewedAtUtc?: string;
  reviewComment?: string;
  createdAtUtc: string;
  processedPhotoUrl?: string | null;
  photoStatus?: PhotoStatus;
}

export interface WorkflowNotificationDTO {
  id: string;
  companyId: string;
  recipientUserId: string;
  title: string;
  message: string;
  category: 'field_activity' | 'approval' | 'photo';
  relatedId?: string;
  read: boolean;
  createdAtUtc: string;
}

export interface RecentPunchCardDTO {
  id: string;
  employeeId: string;
  employeeName: string;
  employeePhotoUrl: string | null;
  photoStatus: PhotoStatus;
  direction: 'in' | 'out';
  punchType: string;
  occurredAtUtc: string;
  workSiteId: string;
  workSiteName: string;
  source: string;
  status: string;
  insideZone: boolean;
}

export interface AttendanceOverviewDTO {
  tiles: {
    todayCheckedIn: number;
    todayCheckedOut: number;
    todayTotal: number;
    pendingRemoteReviews: number;
    activeEmployees: number;
    configuredSites: number;
  };
  punchSource: 'web';
  selectedProjectId: string | null;
  webPunchAllowed: boolean;
  webPunchBlockedMessage: string | null;
  webPunchAppLink: string;
  projects: Array<{
    id: string;
    code?: string;
    name: string;
    nameAr?: string;
    siteType: 'office' | 'remote_area';
    timezone: string;
    latitude: number;
    longitude: number;
    radiusMeters: number;
    active: boolean;
    webPunchPolicy: 'allow' | 'allow_network_only' | 'require_mobile_app';
    allowedNetworkCidrs: string[];
  }>;
  zones: GeofenceZoneDTO[];
  openAttendance: AttendanceRecord | null;
  recentPunches: RecentPunchCardDTO[];
}

// --- U1-U4: Versioning, Migrations, Backups & System Updates ---
export interface FeatureFlagDescriptorDTO {
  key: string;
  labelEn: string;
  labelAr: string;
  description: string;
  introducedIn: string;
  defaultEnabled: boolean;
}

export interface MigrationDryRunResultDTO {
  affectedCount: number;
  summary: string;
  wouldChangeCollections: string[];
  details: string[];
}

export interface SchemaMigrationRecordDTO {
  id: string;
  version: string;
  name: string;
  checksum: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'rolled_back';
  startedAtUtc: string;
  finishedAtUtc?: string;
  durationMs?: number;
  executedBy: string;
  log: string[];
}

export interface BackupMetadataDTO {
  id: string;
  fileName: string;
  createdAtUtc: string;
  createdBy: string;
  reason: 'manual' | 'pre_migration' | 'pre_update' | 'cli' | 'scheduled';
  appVersion: string;
  schemaVersion: string;
  adapter: string;
  databaseName: string;
  companyIdFilter?: string;
  encryptedBytes: number;
  archiveSha256: string;
  collectionCounts: Record<string, number>;
  uploadedFilesCount: number;
  nativeDumpIncluded: boolean;
  nativeDumpFile?: string;
}

export interface RestoreValidationReportDTO {
  valid: boolean;
  dryRun: boolean;
  backupId?: string;
  archiveAppVersion: string;
  archiveSchemaVersion: string;
  currentCodeVersion: string;
  companyIdFilter?: string;
  checksumVerified: boolean;
  collectionCounts: Record<string, number>;
  actualRecordCounts: Record<string, number>;
  uploadedFilesCount: number;
  restoredCollections?: Record<string, number>;
  restoredFilesCount?: number;
  errors: string[];
  warnings: string[];
}

export interface DeploymentSlotStateDTO {
  mode: 'persistent_disk' | 'stateless_container';
  buildMode: 'full' | 'static';
  activeVersion: string;
  previousVersion?: string;
  publicAppUrl?: string;
  basePath: string;
  apiBaseUrl?: string;
  allowedOrigins: string[];
  cookieDomain?: string;
  cookiePath: string;
  cookieSameSite?: string;
  defaultCompanyCode?: string;
  documentVaultCallbackUrl?: string;
  googleOAuthCallbackUrl?: string;
  packageOutputDir: string;
  nodeVersion?: string;
  databaseEngine?: string;
  databaseName?: string;
  buildDateUtc?: string | null;
  environment?: string;
  stagedVersions: Array<{ version: string; releaseId: string; stagedAtUtc: string; bundleSha256: string }>;
  containerInstructions: string[];
}

export interface WebPackageStepDTO {
  stepNumber: number;
  totalSteps: number;
  key: string;
  label: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  percent: number;
  message: string;
}

export interface WebPackageArtifactDTO {
  kind: 'full' | 'static';
  fileName: string;
  relativePath: string;
  version: string;
  sizeBytes: number;
  sha256: string;
  fileCount: number;
  buildDateUtc: string;
  basePath: string;
  apiBaseUrl: string;
  defaultCompanyCode: string;
  publicAppUrl: string;
  includedTopLevelItems: string[];
  excludedItems: string[];
  prunedOldZips: string[];
}

export interface WebPackageBuildResultDTO extends WebPackageArtifactDTO {
  fullPackage?: WebPackageArtifactDTO;
  staticPackage?: WebPackageArtifactDTO;
}

export interface WebPackageFileEntryDTO {
  kind: 'full' | 'static';
  fileName: string;
  relativePath: string;
  sizeBytes: number;
  sha256: string;
  createdAtUtc: string;
}

export interface WebPackageEnvironmentStatusDTO {
  canBuild: boolean;
  hasVite: boolean;
  hasEsbuild: boolean;
  hasBuildScript: boolean;
  missingTools: string[];
  fallbackCommand: string;
  fallbackFiles: string[];
  message: string;
}

export interface WebPackageBuildJobDTO {
  jobId: string;
  status: 'idle' | 'running' | 'completed' | 'failed';
  startedAtUtc?: string;
  finishedAtUtc?: string;
  percent: number;
  options?: {
    basePath: string;
    apiBaseUrl: string;
    defaultCompanyCode: string;
    publicAppUrl: string;
  };
  steps: WebPackageStepDTO[];
  logs: string[];
  result?: WebPackageBuildResultDTO;
  error?: string;
  errorCode?: string;
  missingTools?: string[];
  fallbackCommand?: string;
  fallbackFiles?: string[];
}

export interface WebPackageStatusResponseDTO {
  environment: WebPackageEnvironmentStatusDTO;
  currentJob: WebPackageBuildJobDTO;
  packages: WebPackageFileEntryDTO[];
}

export interface SystemUpdateHistoryDTO {
  id: string;
  type: 'update' | 'rollback' | 'restore' | 'migration';
  fromVersion: string;
  toVersion: string;
  status: 'completed' | 'failed' | 'rolled_back';
  executedBy: string;
  startedAtUtc: string;
  finishedAtUtc?: string;
  durationMs?: number;
  preUpdateBackupId?: string;
  dryRunAffectedCount?: number;
  logs: string[];
  notes?: string;
}

export interface SystemVersionStatusDTO {
  codeVersion: string;
  schemaVersion: string;
  baselineVersion?: string | null;
  baselineChecksum?: string | null;
  baselineRecordedAtUtc?: string | null;
  targetSchemaVersion: string;
  maintenanceMode: boolean;
  environment: string;
  adapter: string;
  databaseName: string;
  lastUpdateAtUtc: string | null;
  lastUpdate: SystemUpdateHistoryDTO | null;
  pendingMigrations: Array<{
    id: string;
    version: string;
    name: string;
    description: string;
    checksum: string;
  }>;
  appliedMigrations: SchemaMigrationRecordDTO[];
  featureFlagCatalog: FeatureFlagDescriptorDTO[];
  companyFeatureFlags: Array<{
    companyId: string;
    companyName: string;
    companyCode?: string;
    isDemo: boolean;
    featureFlags: Record<string, boolean>;
  }>;
  backupsCount: number;
  deployment: DeploymentSlotStateDTO;
}

export interface PreflightReportDTO {
  compatible: boolean;
  compatibilityReasons: string[];
  currentCodeVersion: string;
  currentSchemaVersion: string;
  targetVersion: string;
  targetSchemaVersion: string;
  signatureVerified: boolean;
  hashesVerified: boolean;
  freeDiskBytes: number;
  estimatedBackupBytes: number;
  diskSpaceSufficient: boolean;
  pendingMigrations: Array<{
    id: string;
    version: string;
    name: string;
    checksum: string;
    dryRun: MigrationDryRunResultDTO;
  }>;
  totalAffectedRecords: number;
  newFeatureFlags: FeatureFlagDescriptorDTO[];
  estimatedDurationSeconds: number;
  deployMode: 'persistent_disk' | 'stateless_container';
}

export interface ApplyWizardStepDTO {
  stepNumber: number;
  key: string;
  title: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  percent: number;
  message: string;
}

export interface ApplyUpdateJobDTO {
  jobId: string;
  releaseId: string;
  fromVersion: string;
  toVersion: string;
  status: 'running' | 'completed' | 'failed' | 'rolled_back';
  executedBy: string;
  startedAtUtc: string;
  finishedAtUtc?: string;
  enableMaintenanceMode: boolean;
  rolloutMode: 'none' | 'all_companies' | 'selected_companies' | 'demo_first';
  selectedCompanyIds: string[];
  preUpdateBackup?: BackupMetadataDTO;
  steps: ApplyWizardStepDTO[];
  logs: string[];
  errorMessage?: string;
}

export interface UploadedReleaseResponseDTO {
  releaseId: string;
  verifiedAtUtc: string;
  manifest: {
    releaseId: string;
    version: string;
    minBaseVersion: string;
    maxBaseVersion: string;
    createdAtUtc: string;
    releaseNotes: string;
    newFeatureFlags: FeatureFlagDescriptorDTO[];
  };
  preflight: PreflightReportDTO;
}

// --- Task N2: Bulk Attendance ---
export type BulkDayStatus = 'Full Day' | 'Off Day' | 'Absent';

export interface BulkCalendarDayMetaDTO {
  date: string;
  weekday: string;
  isWeeklyOff: boolean;
  isHoliday: boolean;
  holidayName?: string;
  isFuture: boolean;
  isMonthLocked: boolean;
}

export interface BulkAttendanceDayCellDTO {
  workDateLocal: string;
  weekday: string;
  hasRecord: boolean;
  currentStatus: string;
  currentKind: 'present' | 'late' | 'off' | 'absent' | 'leave' | 'holiday' | 'unmarked';
  isWeeklyOff: boolean;
  isHoliday: boolean;
  holidayName?: string;
  isOnLeave: boolean;
  isLocked: boolean;
  isFuture: boolean;
  checkInLocal: string;
  checkOutLocal: string;
  note: string;
  sourceLabel?: string;
  crossesMidnight: boolean;
}

export interface BulkAttendanceRowDTO {
  employeeId: string;
  employeeRecordId: string;
  employeeCode: string;
  fullName: string;
  fullNameAr?: string;
  department: string;
  workSiteId: string;
  workSiteName: string;
  siteTimezone: string;
  shiftId: string;
  shiftName: string;
  shiftStartLocal: string;
  shiftEndLocal: string;
  shiftStartDisplay: string;
  shiftEndDisplay: string;
  markedCount: number;
  totalSelectedDates: number;
  summaryText: string;
  primaryStatusKind: BulkAttendanceDayCellDTO['currentKind'];
  defaultCheckInLocal: string;
  defaultCheckOutLocal: string;
  defaultNote: string;
  hasLockedDay: boolean;
  hasOnLeaveDay: boolean;
  days: BulkAttendanceDayCellDTO[];
}

export interface BulkAttendanceGridResponse {
  dates: string[];
  todayLocal: string;
  allowFutureBulkAttendance: boolean;
  recordFilter: 'unmarked' | 'marked';
  departments: string[];
  sites: Array<{ id: string; code?: string; name: string; nameAr?: string; timezone: string }>;
  pagination: {
    page: number;
    pageSize: number;
    totalEmployees: number;
    totalPages: number;
  };
  items: BulkAttendanceRowDTO[];
}

export interface BulkAttendanceSaveEntryInput {
  employeeId: string;
  workDateLocal: string;
  status: BulkDayStatus;
  checkInLocal?: string;
  checkOutLocal?: string;
  note?: string;
}

export interface BulkAttendanceSaveItemOutcomeDTO {
  employeeId: string;
  employeeName?: string;
  workDateLocal: string;
  action: 'created' | 'replaced' | 'skipped' | 'failed';
  status?: BulkDayStatus;
  calculatedStatus?: string;
  workedMinutes?: number;
  lateMinutes?: number;
  overtimeMinutes?: number;
  reason?: string;
  attendanceRecordId?: string;
}

export interface BulkAttendanceSaveBatchResult {
  batchId: string;
  idempotencyKey: string;
  deduplicated: boolean;
  created: number;
  replaced: number;
  skipped: number;
  failed: number;
  items: BulkAttendanceSaveItemOutcomeDTO[];
  failures: Array<{ employeeId: string; employeeName?: string; workDateLocal: string; reason: string }>;
  savedAtUtc: string;
}

// --- Task R10 & E6b: Per-company Document Vault ---
export type VaultProvider = 'builtin' | 'r2' | 'google_drive' | 'onedrive';
export type VaultConnectionHealth = 'connected' | 'not_configured' | 'error';
export type GoogleDriveAuthMode = 'oauth_personal' | 'service_account';
export type GoogleDriveAccessMode = 'app_files_only' | 'full_folder_access';

export interface DriveFolderCollaboratorDTO {
  id: string;
  type: string;
  role: string;
  emailAddress?: string;
  displayName?: string;
}

export interface GoogleDriveSharingInfoDTO {
  authMode: GoogleDriveAuthMode;
  accessMode: GoogleDriveAccessMode;
  connectedEmail: string | null;
  rootFolderId: string;
  rootFolderName: string | null;
  folderUrl: string | null;
  requiresReconnect: boolean;
  collaborators: DriveFolderCollaboratorDTO[];
  permissionsReadable: boolean;
  permissionsNote: string;
}

export interface UnassignedDriveFileRecord {
  id: string;
  companyId: string;
  driveFileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  webViewLink?: string;
  folderPath?: string;
  rootFolderId: string;
  modifiedAtUtc?: string;
  discoveredAtUtc: string;
}

export interface UnassignedDriveSyncStateDTO {
  configured: boolean;
  authMode: GoogleDriveAuthMode | null;
  accessMode: GoogleDriveAccessMode | null;
  rootFolderId: string | null;
  rootFolderName: string | null;
  folderUrl: string | null;
  connectedEmail: string | null;
  requiresReconnect: boolean;
  lastSyncedAtUtc: string | null;
  syncIntervalMinutes: number;
  autoSyncEnabled: boolean;
}

export interface UnassignedDriveFilesResponseDTO {
  items: UnassignedDriveFileRecord[];
  syncState: UnassignedDriveSyncStateDTO;
}

export interface VaultProviderSummaryDTO {
  provider: VaultProvider;
  label: string;
  isActive: boolean;
  isConfigured: boolean;
  canActivate: boolean;
  config: Record<string, string | number | boolean | undefined>;
  secretStatus: {
    hasAccessKeyId?: boolean;
    accessKeyIdMasked?: string;
    hasSecretAccessKey?: boolean;
    secretAccessKeyMasked?: string;
    hasServiceAccountJson?: boolean;
    serviceAccountJsonMasked?: string;
    serviceAccountEmail?: string;
    hasClientSecret?: boolean;
    clientSecretMasked?: string;
    hasOauthToken?: boolean;
    oauthEmail?: string;
    grantedScope?: string;
    requiresReconnect?: boolean;
  };
  lastTestAtUtc: string | null;
  lastTestStatus: 'ok' | 'error' | null;
  lastTestMessage: string | null;
  configVersion: number;
  updatedAtUtc: string | null;
  updatedByName?: string | null;
}

export interface VaultMigrationJobDTO {
  id: string;
  companyId: string;
  sourceFilter: 'all_non_active' | 'builtin_only';
  targetProvider: VaultProvider;
  status: 'idle' | 'running' | 'completed' | 'failed';
  totalFiles: number;
  copiedFiles: number;
  verifiedFiles: number;
  skippedFiles: number;
  failedFiles: number;
  startedAtUtc: string | null;
  finishedAtUtc: string | null;
  startedBy?: string;
  lastError?: string | null;
  note: string;
}

export interface DocumentVaultOverviewDTO {
  companyId: string;
  companyName: string;
  companyCode: string;
  featureEnabled: boolean;
  activeProvider: VaultProvider;
  connectionHealth: VaultConnectionHealth;
  lastTestAtUtc: string | null;
  lastTestStatus: 'ok' | 'error' | null;
  lastTestMessage: string | null;
  stats: {
    filesCount: number;
    totalSizeBytes: number;
  };
  providers: VaultProviderSummaryDTO[];
  migration?: VaultMigrationJobDTO;
}

export interface EmployeeStoredDocumentDTO {
  id: string;
  employeeId: string;
  docType: string;
  provider: VaultProvider;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256?: string;
  uploadedAtUtc: string;
  url: string;
}

// --- Assets & Custody Module (Tasks A1–A8) ---
export type AssetColorToken =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'emerald'
  | 'blue'
  | 'indigo'
  | 'amber'
  | 'slate'
  | 'rose'
  | 'teal';

export type QrVisibilityTier = 'anyone' | 'logged_in' | 'managers' | 'admins';

export type QrFieldKey =
  | 'tag'
  | 'description'
  | 'category'
  | 'brandModel'
  | 'serialNumber'
  | 'oemSerialNumber'
  | 'statusCondition'
  | 'projectLocation'
  | 'custodianName'
  | 'custodianCode'
  | 'custodianCompany'
  | 'warrantyExpiry'
  | 'vendorInvoice'
  | 'purchaseValue'
  | 'bookValue'
  | 'notes';

export interface AssetCategorySpecFieldDTO {
  key: string;
  labelEn: string;
  labelAr: string;
  required?: boolean;
}

export interface AssetCategoryDTO {
  id: string;
  companyId: string;
  key: string;
  nameEn: string;
  nameAr: string;
  defaultClass: string;
  usefulLifeMonths: number;
  specFields: AssetCategorySpecFieldDTO[];
  active: boolean;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface ProjectLocationDTO {
  id: string;
  companyId: string;
  projectId: string;
  type: 'camp' | 'site';
  name: string;
  nameAr?: string;
  code?: string;
  address?: string;
  notes?: string;
  active: boolean;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface ContractorDTO {
  id: string;
  companyId: string;
  companyName: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  contractNumber?: string;
  contractStart?: string;
  contractExpiry?: string;
  notes?: string;
  active: boolean;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface HandoverTemplateSnapshotDTO {
  version: number;
  orientation: 'portrait' | 'landscape';
  assetsPerPage?: 6 | 8;
  showRemarksColumn: 'auto' | 'always' | 'never';
  showValueColumn: boolean;
  showSignatureSection: boolean;
  headerTitleEn: string;
  headerTitleAr: string;
  termsEn: string;
  termsAr: string;
  footerNoteEn: string;
  footerNoteAr: string;
  savedAtUtc: string;
  savedBy: string;
  savedByName: string;
}

export interface AssetWarrantyTiersDTO {
  criticalDays: number;
  warningDays: number;
  noticeDays: number;
  criticalColor: AssetColorToken;
  warningColor: AssetColorToken;
  noticeColor: AssetColorToken;
  expiredColor: AssetColorToken;
  validColor: AssetColorToken;
}

export interface AssetConfigDTO {
  id: string;
  companyId: string;
  tagPattern: string;
  handoverPattern: string;
  depreciationMethod: 'straight_line';
  salvageValuePct: number;
  warrantyTiers: AssetWarrantyTiersDTO;
  customClasses: string[];
  customConditions: string[];
  customStatuses: string[];
  vendors: string[];
  projectMovePolicy: 'block' | 'ask_reason';
  nextTagSeq: number;
  nextHandoverSeq: number;
  qrVisibility: Record<QrFieldKey, QrVisibilityTier>;
  qrShowPublicCompanyBrand: boolean;
  handoverTemplate: {
    version: number;
    orientation: 'portrait' | 'landscape';
    assetsPerPage?: 6 | 8;
    showRemarksColumn: 'auto' | 'always' | 'never';
    showValueColumn: boolean;
    showSignatureSection: boolean;
    headerTitleEn: string;
    headerTitleAr: string;
    termsEn: string;
    termsAr: string;
    footerNoteEn: string;
    footerNoteAr: string;
    history: HandoverTemplateSnapshotDTO[];
  };
  updatedBy?: string;
  updatedByName?: string;
  updatedAtUtc: string;
}

export interface AssetCustodyDTO {
  id: string;
  companyId: string;
  assetId: string;
  assetTag: string;
  handoverNumber: string;
  baseFormNumber?: string;
  revisionNumber?: number;
  status: 'active' | 'transferred' | 'returned';
  primaryEmployeeId: string;
  primaryEmployeeName: string;
  primaryEmployeeCode?: string;
  primaryEmployeeType: 'TDC';
  primaryEmployeeDepartment?: string;
  primaryEmployeeJobTitle?: string;
  primaryEmployeeIqama?: string;
  primaryEmployeePhotoUrl?: string | null;
  secondaryEmployeeId?: string;
  secondaryEmployeeName?: string;
  secondaryEmployeeCode?: string;
  secondaryEmployeeType?: 'TDC' | 'Contractor';
  secondaryEmployeeDepartment?: string;
  secondaryEmployeePhotoUrl?: string | null;
  secondaryContractorId?: string;
  secondaryContractorName?: string;
  projectId: string;
  projectName: string;
  projectCode?: string;
  locationId?: string;
  locationName?: string;
  locationType?: string;
  deployDate: string;
  accessories?: string;
  note?: string;
  remarks?: string;
  incompleteOverrideBy?: string;
  incompleteOverrideReason?: string;
  signedCopyDocId?: string;
  signedCopyName?: string;
  returnedAtUtc?: string;
  returnedBy?: string;
  returnedByName?: string;
  returnCondition?: string;
  returnNote?: string;
  transferReason?: string;
  transferredToCustodyId?: string;
  createdBy: string;
  createdByName: string;
  createdAtUtc: string;
  updatedAtUtc: string;
  // Enriched on /assets/handover
  assetDescription?: string;
  assetBrand?: string;
  assetModel?: string;
  assetSerialNumber?: string;
  assetCategoryName?: string;
  assetStatus?: string;
  assetCondition?: string;
  assetQrToken?: string;
  missingMandatoryDetails?: boolean;
  missingFields?: string[];
  totalCostValue?: number;
  currentBookValue?: number;
}

export interface EmployeeHandoverFormDTO {
  primaryEmployeeId: string;
  primaryEmployeeName: string;
  primaryEmployeeCode?: string;
  primaryEmployeeDepartment?: string;
  primaryEmployeeIqama?: string;
  formNumber: string;
  baseFormNumber: string;
  revisionNumber: number;
  issueDate: string;
  projectId: string;
  projectName: string;
  locationName?: string;
  assetCount: number;
  totalValue?: number;
  custodies: AssetCustodyDTO[];
}

export type WarrantyStatusKind = 'none' | 'valid' | 'notice' | 'warning' | 'critical' | 'expired';

export interface AssetDTO {
  id: string;
  companyId: string;
  tag: string;
  description: string;
  categoryId: string;
  categoryKey: string;
  categoryName: string;
  assetClass: string;
  brand: string;
  model: string;
  serialNumber: string;
  oemSerialNumber: string;
  specifications: {
    processor?: string;
    ram?: string;
    storage?: string;
    os?: string;
    custom: Record<string, string>;
  };
  condition: string;
  status: string;
  purchaseDate: string;
  purchaseValue?: number;
  additionalCost?: number;
  currentBookValue?: number;
  totalCostValue?: number;
  vendor: string;
  invoiceNumber: string;
  oracleRef: string;
  warrantyStart: string;
  warrantyExpiry: string;
  projectId: string;
  projectName: string;
  projectCode?: string;
  locationId: string;
  locationName: string;
  locationType?: string;
  notes: string;
  qrToken: string;
  qrDisabled: boolean;
  qrScanCount: number;
  hasCustodyHistory: boolean;
  activeCustodyId?: string;
  activeCustody?: AssetCustodyDTO | null;
  missingBill: boolean;
  missingOracle: boolean;
  warrantyStatus: WarrantyStatusKind;
  warrantyColorToken: AssetColorToken;
  daysToWarrantyExpiry: number | null;
  missingMandatoryDetails: boolean;
  missingFields: string[];
  disposedAtUtc?: string;
  disposedBy?: string;
  disposedReason?: string;
  createdBy: string;
  createdByName: string;
  createdAtUtc: string;
  updatedBy: string;
  updatedByName: string;
  updatedAtUtc: string;
}

export interface AssetStatusHistoryDTO {
  id: string;
  companyId: string;
  assetId: string;
  fromStatus: string;
  toStatus: string;
  fromCondition?: string;
  toCondition?: string;
  reason?: string;
  changedBy: string;
  changedByName: string;
  changedAtUtc: string;
}

export interface AssetSparePartDTO {
  name: string;
  partNumber?: string;
  qty: number;
  unitCost?: number;
  totalCost?: number;
}

export interface AssetServiceDTO {
  id: string;
  companyId: string;
  assetId: string;
  assetTag: string;
  serviceDate: string;
  serviceType: 'repair' | 'maintenance' | 'upgrade' | 'inspection';
  vendor?: string;
  invoiceNumber?: string;
  summary: string;
  notes?: string;
  laborCost?: number;
  spareParts: AssetSparePartDTO[];
  totalCost?: number;
  attachmentDocId?: string;
  attachmentName?: string;
  createdBy: string;
  createdByName: string;
  createdAtUtc: string;
}

export type AssetDocumentType =
  | 'invoice'
  | 'warranty'
  | 'handover_signed'
  | 'handover_generated'
  | 'repair_receipt'
  | 'photo'
  | 'other';

export interface AssetDocumentDTO {
  id: string;
  companyId: string;
  assetId: string;
  assetTag: string;
  docType: AssetDocumentType;
  title: string;
  storedDocumentId: string;
  legacyFileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  provider: string;
  uploadedBy: string;
  uploadedByName: string;
  uploadedAtUtc: string;
  assetDescription?: string;
  projectId?: string;
  projectName?: string;
  downloadUrl?: string;
}

export interface AssetAuditCycleDTO {
  id: string;
  companyId: string;
  name: string;
  cadence: '1_month' | '3_months' | 'custom';
  startDate: string;
  endDate: string;
  status: 'active' | 'archived';
  archivedAtUtc?: string;
  archivedBy?: string;
  archivedByName?: string;
  totalCountSnapshot?: number;
  verifiedCountSnapshot?: number;
  notFoundCountSnapshot?: number;
  missingBillSnapshot?: number;
  createdBy: string;
  createdByName: string;
  createdAtUtc: string;
}

export interface AssetAuditEntryDTO {
  id: string;
  companyId: string;
  cycleId: string;
  assetId: string;
  assetTag: string;
  projectId: string;
  projectName?: string;
  locationId?: string;
  locationName?: string;
  status: 'pending' | 'verified' | 'not_found';
  scanMethod?: 'usb_scanner' | 'camera_qr' | 'manual';
  verifiedCondition?: string;
  note?: string;
  checkedBy?: string;
  checkedByName?: string;
  checkedAtUtc?: string;
  updatedAtUtc: string;
  description?: string;
  categoryName?: string;
  brand?: string;
  model?: string;
  serialNumber?: string;
  statusInRegister?: string;
  condition?: string;
  custodianName?: string;
  custodianCode?: string;
  missingBill?: boolean;
  missingOracle?: boolean;
  qrToken?: string;
}

export interface AssetActivityDTO {
  id: string;
  companyId: string;
  assetId: string;
  assetTag: string;
  action: string;
  summary: string;
  actorUserId: string;
  actorName: string;
  actorRole: string;
  hasMonetaryMeta?: boolean;
  meta?: Record<string, unknown>;
  createdAtUtc: string;
}

export interface AssetRequestDTO {
  id: string;
  companyId: string;
  requesterUserId: string;
  requesterName: string;
  requesterCode?: string;
  projectId: string;
  categoryKey: string;
  description: string;
  justification: string;
  status: 'pending' | 'approved' | 'rejected' | 'fulfilled';
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAtUtc?: string;
  reviewNote?: string;
  assignedAssetId?: string;
  assignedAssetTag?: string;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface AssetsDashboardDTO {
  canViewValue: boolean;
  totalAssets: number;
  byStatus: Record<string, number>;
  underWarrantyCount: number;
  outOfWarrantyCount: number;
  damagedCount: number;
  underRepairCount: number;
  byCategory: Array<{ categoryKey: string; categoryName: string; count: number }>;
  financialSummary: {
    totalAssetValue: number;
    totalPurchaseValue: number;
    totalAdditionalCost: number;
    totalBookValue: number;
  } | null;
  projectBreakdown: Array<{
    projectId: string;
    projectName: string;
    assetCount: number;
    totalValue?: number;
    bookValue?: number;
  }>;
  expiringSoon: Array<{
    id: string;
    tag: string;
    description: string;
    categoryName: string;
    projectId: string;
    projectName: string;
    warrantyExpiry: string;
    daysRemaining: number;
    warrantyColorToken: AssetColorToken;
    warrantyStatus: WarrantyStatusKind;
  }>;
  locations: ProjectLocationDTO[];
}

export interface AssetsListResponseDTO {
  items: AssetDTO[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summaryCounters: {
    missingBillCount: number;
    missingOracleCount: number;
    totalCount: number;
  };
  canViewValue: boolean;
}

export interface AssetDetailResponseDTO {
  asset: AssetDTO;
  activeCustody: AssetCustodyDTO | null;
  custodies: AssetCustodyDTO[];
  statusHistory: AssetStatusHistoryDTO[];
  services: AssetServiceDTO[];
  documents: AssetDocumentDTO[];
  activities: AssetActivityDTO[];
  permissions: {
    canViewValue: boolean;
    canViewDocuments: boolean;
    canViewCustodian: boolean;
    canManage: boolean;
    canManageQr: boolean;
    canTransfer: boolean;
    canApproveTransfer: boolean;
  };
}

export interface PublicAssetQrDTO {
  available: boolean;
  retired?: boolean;
  status?: string;
  companyName?: string;
  viewerAuthenticated?: boolean;
  tag?: string;
  description?: string;
  categoryName?: string;
  brand?: string;
  model?: string;
  serialNumber?: string;
  oemSerialNumber?: string;
  condition?: string;
  projectName?: string;
  locationName?: string;
  custodianName?: string;
  secondaryCustodianName?: string;
  custodianCode?: string;
  custodianType?: string;
  contractorName?: string;
  warrantyExpiry?: string;
  warrantyStatus?: string;
  vendor?: string;
  invoiceNumber?: string;
  oracleRef?: string;
  purchaseValue?: number;
  additionalCost?: number;
  totalCostValue?: number;
  currentBookValue?: number;
  notes?: string;
}

export interface AssetValuationReportDTO {
  canViewValue: boolean;
  warrantyDays: number;
  projectValues: Array<{
    projectId: string;
    projectName: string;
    assetCount: number;
    movableCount: number;
    fixedCount: number;
    nonMovableCount: number;
    movableValue?: number;
    fixedValue?: number;
    nonMovableValue?: number;
    combinedTotalValue?: number;
    bookValue?: number;
  }>;
  employeeCustody: Array<{
    employeeId: string;
    employeeName: string;
    employeeCode: string;
    department: string;
    projectName: string;
    assetCount: number;
    tags: string[];
    totalValue?: number;
    bookValue?: number;
  }>;
  contractorAssets: Array<{
    contractorId: string;
    contractorName: string;
    liveHardwareCount: number;
    holderCount: number;
    holders: string[];
    tags: string[];
    totalValue?: number;
    bookValue?: number;
  }>;
  warrantyExpiry: Array<{
    assetId: string;
    tag: string;
    description: string;
    categoryName: string;
    projectName: string;
    vendor: string;
    warrantyExpiry: string;
    daysRemaining: number;
    warrantyStatus: WarrantyStatusKind;
    warrantyColorToken: AssetColorToken;
  }>;
  missingDocs: Array<{
    assetId: string;
    tag: string;
    description: string;
    categoryName: string;
    projectName: string;
    locationName: string;
    invoiceNumber: string;
    oracleRef: string;
    missingBill: boolean;
    missingOracle: boolean;
    totalValue?: number;
  }>;
}

export interface TableColumnPreferenceDTO {
  tableKey: string;
  visibleColumns: string[] | null;
  columnOrder: string[] | null;
  updatedAtUtc: string | null;
}

export interface EmployeeDocumentOverviewItemDTO {
  id: string;
  employeeId: string;
  employeeUserId: string;
  employeeCode?: string;
  employeeName: string;
  department: string;
  workSiteId: string;
  workSiteName: string;
  docType: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAtUtc: string;
  reviewStatus: 'pending' | 'approved' | 'rejected';
  reviewComment?: string;
  reviewedByName?: string;
  reviewedAtUtc?: string;
  url: string;
}

export type AttendanceAppealStatus =
  | 'pending'
  | 'pending_stage2'
  | 'approved'
  | 'rejected'
  | 'returned';

export interface AttendanceAppealDTO {
  id: string;
  companyId: string;
  employeeId: string;
  employeeUserId: string;
  employeeName: string;
  employeeCode?: string;
  department: string;
  workSiteId: string;
  workSiteName: string;
  workDateLocal: string;
  requestedCheckInLocal: string;
  requestedCheckOutLocal: string;
  requestedCheckIn12h?: string;
  requestedCheckOut12h?: string;
  reasonCategory: string;
  reasonNote?: string;
  proofDocumentId?: string;
  proofDocumentUrl?: string;
  proofFileName?: string;
  status: AttendanceAppealStatus;
  stage1By?: string;
  stage1ByName?: string;
  stage1AtUtc?: string;
  stage2By?: string;
  stage2ByName?: string;
  stage2AtUtc?: string;
  decisionComment?: string;
  decidedBy?: string;
  decidedAtUtc?: string;
  attendanceRecordId?: string;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface AttendanceMyStatusDTO {
  serverNowUtc: string;
  timezone: string;
  timezoneOffsetLabel: string;
  workDateLocal: string;
  siteLocalTime24: string;
  siteLocalTime12: string;
  greetingPeriod: GreetingPeriod;
  employee: {
    id: string;
    userId: string;
    fullName: string;
    employeeCode?: string;
    department: string;
    workSiteId: string;
    workSiteName: string;
    workSiteCode?: string;
  };
  shift: {
    name: string;
    startLocal24: string;
    endLocal24: string;
    startLocal12: string;
    endLocal12: string;
    graceMinutes: number;
    crossMidnight: boolean;
  };
  allowedPunchSources: PunchChannel[];
  webPunchPolicy: 'allow' | 'allow_network_only' | 'require_mobile_app';
  webPunchAllowed: boolean;
  webPunchBlockedReason?: string | null;
  earlyCheckoutReasonMode: EarlyCheckoutReasonMode;
  earlyCheckoutReasonRequiredNow: boolean;
  appealMaxDaysBack: number;
  appealTwoStageApproval: boolean;
  todayRecord: {
    id: string;
    status: string;
    source?: string;
    checkInUtc?: string;
    checkOutUtc?: string;
    checkInLocal12?: string | null;
    checkOutLocal12?: string | null;
    earlyCheckoutReason?: string;
    workedMinutes?: number;
  } | null;
  lastPunch: {
    id: string;
    punchType: 'check_in' | 'check_out' | 'break_start' | 'break_end';
    source: string;
    occurredAtUtc: string;
    occurredLocal12: string;
  } | null;
  recentRecords: Array<{
    id: string;
    workDateLocal: string;
    status: string;
    source?: string;
    checkInLocal12: string | null;
    checkOutLocal12: string | null;
    workedMinutes: number;
    earlyCheckoutReason?: string;
  }>;
  recentAppeals: AttendanceAppealDTO[];
}

export interface WorkSiteQrDTO {
  workSiteId: string;
  workSiteName: string;
  workSiteCode?: string;
  qrToken: string;
  qrPayload: string;
  qrSvg: string;
  qrPngDataUrl: string;
  qrUpdatedAtUtc: string;
  allowedPunchSources: PunchChannel[];
}

export interface MyAttendanceHistoryDTO {
  yearMonth: string;
  timezone: string;
  employee: {
    id: string;
    fullName: string;
    employeeCode?: string;
    department: string;
    workSiteName: string;
  };
  counts: {
    present: number;
    late: number;
    absent: number;
    leave: number;
    holiday: number;
    off: number;
    appealed: number;
    totalWorkedMinutes: number;
  };
  rows: Array<{
    workDateLocal: string;
    weekday: string;
    status: string;
    code: string;
    source: string;
    checkInLocal24: string | null;
    checkOutLocal24: string | null;
    checkInLocal12: string | null;
    checkOutLocal12: string | null;
    workedMinutes: number;
    lateMinutes: number;
    earlyLeaveMinutes: number;
    earlyCheckoutReason?: string;
    appealId?: string;
    notes?: string;
  }>;
  appeals: AttendanceAppealDTO[];
}

export interface MyDocumentEntryDTO {
  id: string;
  docType: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAtUtc: string;
  reviewStatus: 'pending' | 'approved' | 'rejected';
  reviewComment?: string;
  url: string;
}

export interface MyDocumentsOverviewDTO {
  employee: {
    id: string;
    fullName: string;
    employeeCode?: string;
    workSiteName: string;
  };
  documents: MyDocumentEntryDTO[];
  requiredDocuments: Array<{
    kind: string;
    label: string;
    labelAr: string;
    required: boolean;
    uploaded: boolean;
  }>;
  missingMandatoryDocuments: string[];
}

export interface MyProfileDetailDTO {
  employee: {
    id: string;
    userId: string;
    employeeCode?: string;
    email: string;
    mobile?: string;
    department: string;
    workSiteId: string;
    workSiteName: string;
    role: string;
  };
  profile: {
    fullNameEn: string;
    fullNameAr: string;
    designation: string;
    department: string;
    dateOfBirth: string;
    nationality: string;
    gender: string;
    address: string;
    emergencyContactName: string;
    emergencyContactPhone: string;
    emergencyContactRelation: string;
    customFields: Record<string, string>;
    submissionStatus: 'Draft' | 'Submitted' | 'ChangesRequested' | 'Approved' | 'Rejected';
    hrComments: MobileProfileHRCommentDTO[];
    latestHrComment?: string;
    photoUrl: string | null;
    photoStatus: PhotoStatus;
  };
  requiredFields: Array<{ key: string; label: string; labelAr: string; required: boolean; type: string }>;
  completenessPercent: number;
  missingFields: string[];
}

export interface AttendanceReportColumnDTO {
  key: string;
  label: string;
}

export interface AttendanceReportRowDTO {
  employeeId: string;
  employeeCode: string;
  fullName: string;
  department: string;
  workSiteId: string;
  workSiteName: string;
  days: Record<string, { code: string; workedMinutes: number; overtimeMinutes: number; lateMinutes: number; source?: string }>;
  totals: {
    presentDays: number;
    absentDays: number;
    lateDays: number;
    leaveDays: number;
    holidayDays: number;
    offDays: number;
    workedMinutes: number;
    overtimeMinutes: number;
    lateMinutes: number;
  };
}

export interface AttendanceReportResponseDTO {
  mode: 'project' | 'department';
  yearMonth: string;
  reportType: 'attendance' | 'hourly';
  hourFormat: 'decimal' | 'hhmm' | 'overtime';
  daysInMonth: string[];
  availableColumns: AttendanceReportColumnDTO[];
  visibleColumns: string[];
  rows: AttendanceReportRowDTO[];
  dataSource?: 'duckdb' | 'duckdb_primary' | 'main_db';
  dataAsOfUtc?: string;
  dataAsOfLabel?: string;
  staleFallbackReason?: string;
}

export interface DuckDbDiagnosticsDTO {
  available: boolean;
  active: boolean;
  fallbackToMemory: boolean;
  mode: 'memory' | 'file';
  databaseName: string;
  filePath: string | null;
  fileSizeBytes: number;
  serverVersion: string;
  security: {
    allowUnsignedExtensions: boolean;
    autoinstallKnownExtensions: boolean;
    autoloadKnownExtensions: boolean;
    enableExternalAccess: boolean;
    memoryLimit: string;
    threads: number;
    tempDirectory: string;
  };
  rowCounts: Record<string, number>;
  totalRows: number;
  writeQueueDepth: number;
  pendingWritesSinceCheckpoint: number;
  loadError: string | null;
  backupEnabled: boolean;
  lastBackupAtUtc: string | null;
  lastBackupFileName: string | null;
  useFastReportingStore: boolean;
  reportingSyncIntervalSeconds: number;
  reportingMaxStalenessSeconds: number;
  persistenceWarning: string;
}

export interface DuckDbBackupItemDTO {
  id: string;
  fileName: string;
  provider: string;
  sizeBytes: number;
  checksumSha256: string;
  uploadedAtUtc: string;
  companyId: string;
}

export interface ReportingStoreStatusDTO {
  enabled: boolean;
  duckdbAvailable: boolean;
  usingPrimaryDuckDb: boolean;
  syncIntervalSeconds: number;
  maxStalenessSeconds: number;
  lastGlobalSyncAtUtc: string | null;
  lastError: string | null;
  companies: Array<{
    companyId: string;
    lastSyncedAtUtc: string;
    dataAsOfLabel: string;
    maxUpdatedAtUtc: string | null;
    attendanceRows: number;
    punchesRows: number;
    leaveRows: number;
    overtimeRows: number;
    headcountRows: number;
    isStale: boolean;
  }>;
}

export interface PerformanceBenchmarkResultDTO {
  ranAtUtc: string;
  rowCount: number;
  seedDurationMs: number;
  totalMainDbMs: number;
  totalDuckDbMs: number;
  overallSpeedup: number;
  duckDbVersion: string;
  syntheticOnly: true;
  cleanedUp: boolean;
  metrics: Array<{
    report: string;
    mainDbMs: number;
    duckDbMs: number;
    speedup: number;
    rowCountMatched: boolean;
    rowsProcessed: number;
  }>;
}

export interface OnboardingDashboardDTO {
  kpis: {
    invited: number;
    inProgress: number;
    readyForReview: number;
    approved: number;
    rejectedOrExpired: number;
    total: number;
  };
  incompleteBreakdown: {
    missingDoc: number;
    missingPhoto: number;
    missingFields: number;
  };
  byProject: Array<{
    workSiteId: string;
    workSiteName: string;
    invited: number;
    inProgress: number;
    readyForReview: number;
    approved: number;
    rejectedOrExpired: number;
    total: number;
  }>;
  byStatus: Array<{
    status: string;
    count: number;
  }>;
}



