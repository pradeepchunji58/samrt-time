export type MobilePlatform = 'android' | 'ios';
export type MobileTheme = 'light' | 'dark';
export type MobileLang = 'en' | 'ar';
export type MobileTextScale = 'small' | 'normal' | 'large';

export type MobileRouteName =
  | 'login'
  | 'home'
  | 'attendance'
  | 'punch'
  | 'history'
  | 'documents'
  | 'profile'
  | 'appeals'
  | 'notifications';

export interface MobileEmulatorLocation {
  latitude: number;
  longitude: number;
  accuracy: number;
  mockedLocation: boolean;
}

export interface MobileApiCallLog {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  url: string;
  status: number;
  durationMs: number;
  requestHeaders: Record<string, string>;
  requestBody: unknown;
  responseBody: unknown;
  curl: string;
}

export interface MobileSessionState {
  token: string;
  sessionId: string;
  deviceId: string;
  mustChangePassword?: boolean;
  user: {
    userId: string;
    employeeCode: string | null;
    fullName: string;
    email: string;
    role: string;
    languagePreference?: MobileLang;
  };
  company: {
    id: string;
    code: string | null;
    name: string;
    nameAr?: string;
    logoUrl?: string | null;
  };
}

export interface MobileMeDTO {
  userId: string;
  employeeId?: string | null;
  employeeCode?: string | null;
  photoUrl?: string | null;
  nameEn: string;
  nameAr?: string;
  designation?: string;
  department?: string;
  site?: { id: string; name: string; nameAr?: string } | null;
  languagePreference?: MobileLang;
  role: string;
  mustChangePassword?: boolean;
}

export interface MobileHomeDTO {
  date: string;
  timezone: string;
  serverNowUtc: string;
  siteLocalTime12h: string;
  greetingPeriod: string;
  assignedShift?: {
    id: string;
    name: string;
    startLocal: string;
    endLocal: string;
  } | null;
  scheduledCheckIn12h: string;
  scheduledCheckOut12h: string;
  status: string;
  checkedIn: boolean;
  workedMinutes: number;
  lateMinutes: number;
  actualPunches: Array<{
    id: string;
    punchType: string;
    time12h: string;
    source?: string;
    sourceLabel?: string;
    isEmulator?: boolean;
    zoneName?: string | null;
  }>;
  zoneStatus?: {
    workSiteName: string;
    zonesCount: number;
    withinZone?: boolean;
  } | null;
  earlyCheckoutRequiredNow?: boolean;
  allowedPunchSources?: string[];
  siteQrEnabled?: boolean;
  recentAppeals?: Array<{
    id: string;
    workDateLocal: string;
    status: string;
  }>;
}

export interface MobileCalendarDayDTO {
  date: string;
  status: string;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  overtimeMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  isFuture: boolean;
}

export interface MobileCalendarDTO {
  month: string;
  timezone: string;
  days: MobileCalendarDayDTO[];
  totals: {
    present: number;
    absent: number;
    late: number;
    leave: number;
    holiday: number;
  };
}

export interface MobilePunchPrecheckDTO {
  inside: boolean;
  outside: boolean;
  distanceMeters: number;
  distanceToNearestEdgeMeters: number;
  nearestZoneName: string | null;
  allowed: boolean;
  reasonRequired: boolean;
  fieldActivityRequired: boolean;
  fieldActivityCategories?: Array<{ code: string; label: string; labelAr?: string }>;
  riskFlags: string[];
  message: string;
}

export interface MobilePunchResponseDTO {
  status: string;
  source?: string;
  sourceLabel?: string;
  isEmulator?: boolean;
  message: string;
  zoneName?: string | null;
  distanceMeters?: number | null;
  riskFlags?: string[];
  dayRecord?: unknown;
}

export interface MobileDocumentsDTO {
  documents: Array<{
    id: string;
    docType: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    uploadedAtUtc: string;
    reviewStatus: string;
    reviewComment?: string;
    url: string;
  }>;
  requiredDocuments: Array<{
    kind: string;
    label: string;
    labelAr: string;
    required: boolean;
    uploaded: boolean;
  }>;
  missingMandatoryDocuments: string[];
}

export interface MobileProfileDTO {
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
    submissionStatus: string;
    latestHrComment?: string | null;
    hrComments?: Array<{ id: string; authorName: string; decision: string; comment: string; createdAtUtc: string }>;
  };
  requiredFields: Array<{ key: string; label: string; labelAr: string; required: boolean; type: string }>;
  completenessPercent: number;
  missingFields: string[];
  submissionStatus: string;
  latestHrComment?: string | null;
}

export interface MobileAppealsDTO {
  items: Array<{
    id: string;
    workDateLocal: string;
    claimedCheckInLocal: string;
    claimedCheckOutLocal: string;
    reasonCode: string;
    reasonNote?: string;
    status: string;
    createdAtUtc: string;
  }>;
  maxDaysBack: number;
  twoStageApproval: boolean;
}

export interface MobileNotificationsDTO {
  items: Array<{
    id: string;
    title: string;
    titleAr: string;
    body: string;
    bodyAr: string;
    category: string;
    read: boolean;
    createdAtUtc: string;
  }>;
  unreadCount: number;
}
