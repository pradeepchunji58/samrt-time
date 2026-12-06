export type Role = 'SuperAdmin' | 'CompanyAdmin' | 'HR' | 'Manager' | 'ProjectAdmin' | 'ProjectManager' | 'Employee';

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
  locationRetentionDays?: number;
  enabledModules: string[];
  departments: string[];
  defaultShift: ShiftConfig;
  signInPolicy: SignInPolicy;
  emailSettings: EmailSettings;
  onboardingConfig?: OnboardingConfig;
  photoSettings?: PhotoSettings;
  attendanceWorkflow?: AttendanceWorkflowConfig;
  allowFutureBulkAttendance?: boolean;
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

export type DbAdapterKind = 'memory' | 'mongo' | 'mysql';

export interface DatabaseConfigInput {
  adapter: DbAdapterKind;
  mongoUri?: string;
  mongoDb?: string;
  mysqlHost?: string;
  mysqlPort?: number;
  mysqlDatabase?: string;
  mysqlUser?: string;
  mysqlPassword?: string;
}

export interface ServerDatabaseStatus {
  setupLocked: boolean;
  dbAdapter: DbAdapterKind;
  mongoDb: string;
  hasMongoUri: boolean;
  uriMasked?: string;
  mysqlHost?: string;
  mysqlPort?: number;
  mysqlDatabase?: string;
  mysqlUser?: string;
  mysqlHasPassword: boolean;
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
  mobileMasked: string;
  consentRecordedAtUtc: string;
  consentVersion: string;
  retentionUntilUtc: string;
  active: boolean;
  assignedProjectIds?: string[];
  processedPhotoUrl?: string | null;
  photoStatus?: PhotoStatus;
  photoReviewComment?: string;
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
  lastSignalUtc: string | null;
  checkInUtc: string | null;
  checkOutUtc: string | null;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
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
  activeVersion: string;
  previousVersion?: string;
  stagedVersions: Array<{ version: string; releaseId: string; stagedAtUtc: string; bundleSha256: string }>;
  containerInstructions: string[];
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

// --- Task R10: Per-company Document Vault ---
export type VaultProvider = 'builtin' | 'r2' | 'google_drive' | 'onedrive';
export type VaultConnectionHealth = 'connected' | 'not_configured' | 'error';

export interface VaultProviderSummaryDTO {
  provider: VaultProvider;
  label: string;
  isActive: boolean;
  isConfigured: boolean;
  canActivate: boolean;
  config: Record<string, string | undefined>;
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


