export type Role = 'SuperAdmin' | 'CompanyAdmin' | 'HR' | 'Manager' | 'Employee';

export interface Principal {
  userId: string;
  companyId: string;
  email: string;
  fullName: string;
  role: Role;
  permissions: string[];
  mustChangePassword?: boolean;
}

export interface SessionDeviceDTO {
  id: string;
  deviceLabel: string;
  ipAddress: string;
  createdAtUtc: string;
  lastSeenAtUtc: string;
  idleExpiresAtUtc: string;
  absoluteExpiresAtUtc: string;
  current: boolean;
  revoked: boolean;
}

export interface MenuEntry {
  id: string;
  labelEn: string;
  labelAr: string;
  path: string;
  permission: string;
  order: number;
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
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface PublicCompanyBrandingDTO {
  id: string;
  slug: string;
  name: string;
  nameAr?: string;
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
