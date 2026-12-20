import type {
  AttendanceOverviewDTO,
  AttendanceRecord,
  AttendanceWorkflowConfig,
  AuditEntry,
  Company,
  CompanyTemplate,
  DailyApprovalRecordDTO,
  DailyApprovalState,
  DailySummaryDTO,
  DatabaseConfigInput,
  DatabaseConfigState,
  EmailSettings,
  EmployeeDTO,
  EmployeeDetailDTO,
  EmployeeDocumentOverviewItemDTO,
  FieldActivityRequestDTO,
  GeocodeResponseDTO,
  GeofenceDecisionDTO,
  GeofenceZoneDTO,
  HolidayEntryDTO,
  ImportRowResult,
  InvitationDTO,
  LiveDashboardSnapshotDTO,
  MapProviderConfig,
  MenuEntry,
  MenuGroupDTO,
  MobileProfileReviewItemDTO,
  ModuleDescriptor,
  NationalIdType,
  OnboardingConfig,
  OnboardingSubmissionDTO,
  OutsideZonePolicy,
  PageResult,
  PhotoAdjustments,
  PhotoPipelineResponse,
  PhotoReviewItemDTO,
  PhotoSettings,
  Principal,
  PublicCompanyBrandingDTO,
  RamadanScheduleDTO,
  RawPunchEventDTO,
  ResolvedDayScheduleDTO,
  SchedulingPolicyDTO,
  SessionDeviceDTO,
  SetupStatus,
  ShiftConfig,
  ShiftDefinitionDTO,
  ShiftSwapRequestDTO,
  ShiftType,
  SignInPolicy,
  TableColumnPreferenceDTO,
  TestResult,
  ThemeMode,
  WizardDraftPayload,
  WorkflowNotificationDTO,
  WorkSite,
  LatLng,
  ApplyUpdateJobDTO,
  BackupMetadataDTO,
  DeploymentSlotStateDTO,
  MigrationDryRunResultDTO,
  RestoreValidationReportDTO,
  SystemUpdateHistoryDTO,
  SystemVersionStatusDTO,
  UploadedReleaseResponseDTO,
  WebPackageBuildJobDTO,
  WebPackageBuildResultDTO,
  WebPackageEnvironmentStatusDTO,
  WebPackageFileEntryDTO,
  WebPackageStatusResponseDTO,
  BulkCalendarDayMetaDTO,
  BulkAttendanceGridResponse,
  BulkAttendanceSaveEntryInput,
  BulkAttendanceSaveBatchResult,
  DocumentVaultOverviewDTO,
  EmployeeStoredDocumentDTO,
  GoogleDriveAccessMode,
  GoogleDriveSharingInfoDTO,
  UnassignedDriveFileRecord,
  UnassignedDriveFilesResponseDTO,
  UnassignedDriveSyncStateDTO,
  VaultMigrationJobDTO,
  VaultProvider,
  VaultProviderSummaryDTO,
  AssetActivityDTO,
  AssetAuditCycleDTO,
  AssetAuditEntryDTO,
  AssetCategoryDTO,
  AssetConfigDTO,
  AssetCustodyDTO,
  AssetDetailResponseDTO,
  AssetDocumentDTO,
  AssetDocumentType,
  AssetDTO,
  AssetRequestDTO,
  AssetsDashboardDTO,
  AssetServiceDTO,
  AssetsListResponseDTO,
  AssetSparePartDTO,
  AssetValuationReportDTO,
  ContractorDTO,
  ProjectLocationDTO,
  PublicAssetQrDTO,
} from '../types/api';
import { apiUrl } from '../config/runtime';

let csrfToken: string | null = null;
let activeCompanyHeader: string | null = null;
let directWorkspaceMode = false;
let directWorkspaceRole: 'SuperAdmin' | 'Manager' | 'ProjectAdmin' | 'ProjectManager' | 'Employee' = 'SuperAdmin';

export function setActiveCompanyHeader(companyId: string | null) {
  activeCompanyHeader = companyId;
}

export function isDirectWorkspace(): boolean {
  return directWorkspaceMode;
}

export function clearAuthMemory() {
  csrfToken = null;
  activeCompanyHeader = null;
  directWorkspaceMode = false;
  directWorkspaceRole = 'SuperAdmin';
}

async function ensureCsrf(): Promise<string> {
  if (csrfToken) return csrfToken;
  const res = await fetch(apiUrl('/auth/csrf'), { credentials: 'include' });
  const data = (await res.json()) as { csrfToken?: string };
  csrfToken = data.csrfToken || '';
  return csrfToken;
}

export interface ApiError extends Error {
  code?: string;
  appLink?: string;
  policy?: string;
  status?: number;
  isNetworkError?: boolean;
  attemptedUrl?: string;
  dependency?: string;
  errorType?: import('../types/api').ConnectionFailureType;
  advice?: string;
  requiresAdopt?: boolean;
  schemaDiff?: import('../types/api').SchemaDiffReportDTO;
  verification?: import('../types/api').SafeSwitchVerificationDTO;
  outstandingAssets?: Array<{
    id: string;
    assetTag: string;
    description: string;
    custodyNumber: string;
    role: string;
  }>;
  incompleteAssets?: Array<{ id: string; tag: string; missingFields: string[] }>;
  missingTools?: string[];
  fallbackCommand?: string;
  fallbackFiles?: string[];
}

async function fetchWithTarget(targetUrl: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(targetUrl, init);
  } catch (cause) {
    const baseMsg = cause instanceof Error ? cause.message : 'Network error';
    const err = new Error(
      `Cannot reach backend server at ${targetUrl} (${baseMsg})`,
    ) as ApiError;
    err.code = 'SERVER_UNREACHABLE';
    err.isNetworkError = true;
    err.attemptedUrl = targetUrl;
    throw err;
  }
}

async function request<T>(path: string, init: RequestInit = {}, allowCompanyRetry = true): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const sentCompanyHeader = Boolean(activeCompanyHeader);
  if (activeCompanyHeader) {
    headers.set('X-Company-ID', activeCompanyHeader);
  }
  if (directWorkspaceMode) {
    headers.set('X-Direct-Workspace', '1');
    headers.set('X-Direct-Role', directWorkspaceRole);
  }
  const isSetupPublic = path.startsWith('/setup/');
  if (
    !['GET', 'HEAD', 'OPTIONS'].includes(method) &&
    !path.endsWith('/auth/login') &&
    !path.endsWith('/auth/bootstrap') &&
    !path.endsWith('/auth/direct-workspace') &&
    !path.endsWith('/activation/verify') &&
    !isSetupPublic
  ) {
    const tok = await ensureCsrf().catch(() => '');
    if (tok) {
      headers.set('X-CSRF-Token', tok);
    }
  }

  const targetUrl = apiUrl(path);
  const res = await fetchWithTarget(targetUrl, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const pObj = payload as {
      error?: string;
      code?: string;
      appLink?: string;
      policy?: string;
      dependency?: string;
      errorType?: ApiError['errorType'];
      advice?: string;
      requiresAdopt?: boolean;
      schemaDiff?: ApiError['schemaDiff'];
      verification?: ApiError['verification'];
      outstandingAssets?: ApiError['outstandingAssets'];
      incompleteAssets?: ApiError['incompleteAssets'];
      missingTools?: string[];
      fallbackCommand?: string;
      fallbackFiles?: string[];
    };
    const code = pObj.code;
    if (allowCompanyRetry && res.status === 404 && code === 'COMPANY_NOT_FOUND' && sentCompanyHeader) {
      activeCompanyHeader = null;
      const retryHeaders = new Headers(init.headers);
      retryHeaders.delete('X-Company-ID');
      return request<T>(path, { ...init, headers: retryHeaders }, false);
    }
    const err = new Error(pObj.error || `Request failed (${res.status})`) as ApiError;
    err.code = code;
    err.appLink = pObj.appLink;
    err.policy = pObj.policy;
    err.status = res.status;
    err.dependency = pObj.dependency;
    err.errorType = pObj.errorType;
    err.advice = pObj.advice;
    err.requiresAdopt = pObj.requiresAdopt;
    err.schemaDiff = pObj.schemaDiff;
    err.verification = pObj.verification;
    err.outstandingAssets = pObj.outstandingAssets;
    err.incompleteAssets = pObj.incompleteAssets;
    err.missingTools = pObj.missingTools;
    err.fallbackCommand = pObj.fallbackCommand;
    err.fallbackFiles = pObj.fallbackFiles;
    throw err;
  }
  return payload as T;
}

export async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function tryRestoreSession(): Promise<boolean> {
  try {
    const res = await fetch(apiUrl('/auth/me'), { credentials: 'include' });
    if (!res.ok) return false;
    await ensureCsrf();
    return true;
  } catch {
    return false;
  }
}

export const api = {
  bootstrapStatus: () => request<{ needsBootstrap: boolean }>('/auth/bootstrap-status'),
  bootstrap: async (body: {
    fullName: string;
    email: string;
    password: string;
    companyName: string;
    seedSampleWorkspace: boolean;
  }) => {
    const res = await request<{ csrfToken?: string; user: Principal }>('/auth/bootstrap', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (res.csrfToken) csrfToken = res.csrfToken;
    return res.user;
  },

  // First-Run Setup Wizard endpoints (protected by X-Setup-Token)
  setupStatus: () => request<SetupStatus>('/setup/status'),
  verifySetupToken: (setupToken: string) =>
    request<{ valid: boolean }>('/setup/verify-token', {
      method: 'POST',
      headers: { 'X-Setup-Token': setupToken },
      body: JSON.stringify({ setupToken }),
    }),
  getSetupDraft: (setupToken: string) =>
    request<WizardDraftPayload>('/setup/draft', { headers: { 'X-Setup-Token': setupToken } }),
  saveSetupDraft: (setupToken: string, draft: WizardDraftPayload) =>
    request<WizardDraftPayload>('/setup/draft', {
      method: 'PUT',
      headers: { 'X-Setup-Token': setupToken },
      body: JSON.stringify(draft),
    }),
  testSetupDb: (setupToken: string, body: DatabaseConfigInput) =>
    request<TestResult>('/setup/test-db', {
      method: 'POST',
      headers: { 'X-Setup-Token': setupToken },
      body: JSON.stringify(body),
    }),
  testSetupEmail: (setupToken: string, body: EmailSettings & { password?: string }) =>
    request<TestResult>('/setup/test-email', {
      method: 'POST',
      headers: { 'X-Setup-Token': setupToken },
      body: JSON.stringify(body),
    }),
  applyFirstRunSetup: async (setupToken: string, draft: WizardDraftPayload) => {
    const res = await request<{ csrfToken?: string; user: Principal; company: Company }>('/setup/apply', {
      method: 'POST',
      headers: { 'X-Setup-Token': setupToken },
      body: JSON.stringify(draft),
    });
    if (res.csrfToken) csrfToken = res.csrfToken;
    return res;
  },

  // Authenticated SuperAdmin Add-Company Onboarding Wizard endpoints
  getOnboardingDraft: () => request<WizardDraftPayload>('/onboarding/draft'),
  saveOnboardingDraft: (draft: WizardDraftPayload) =>
    request<WizardDraftPayload>('/onboarding/draft', { method: 'PUT', body: JSON.stringify(draft) }),
  testOnboardingEmail: (body: EmailSettings & { password?: string }) =>
    request<TestResult>('/onboarding/test-email', { method: 'POST', body: JSON.stringify(body) }),
  applyCompanyOnboarding: (draft: WizardDraftPayload) =>
    request<Company>('/onboarding/apply', { method: 'POST', body: JSON.stringify(draft) }),

  // Identity & Direct Workspace Mode
  enterDirectWorkspace: async (
    role: 'SuperAdmin' | 'Manager' | 'ProjectAdmin' | 'ProjectManager' | 'Employee' = 'SuperAdmin',
  ) => {
    directWorkspaceMode = true;
    directWorkspaceRole = role;
    const res = await request<{ csrfToken?: string; user: Principal }>('/auth/direct-workspace', {
      method: 'POST',
      body: JSON.stringify({ role }),
    });
    if (res.csrfToken) csrfToken = res.csrfToken;
    return res.user;
  },
  login: async (identifier: string, password: string, companyCode?: string) => {
    directWorkspaceMode = false;
    const res = await request<{ csrfToken?: string; user: Principal }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ companyCode: companyCode?.trim() || undefined, identifier, email: identifier, password }),
    });
    if (res.csrfToken) csrfToken = res.csrfToken;
    return res.user;
  },
  logout: async () => {
    await request<void>('/auth/logout', { method: 'POST' }).catch(() => undefined);
    clearAuthMemory();
  },
  me: () =>
    request<{
      user: Principal;
      featureFlags?: Record<string, boolean>;
      hideSoonBadges?: boolean;
      menu: MenuEntry[];
      menuGroups?: MenuGroupDTO[];
      legacyRedirects?: Record<string, string>;
      maintenance?: import('../types/api').MaintenanceStatusDTO;
    }>('/auth/me'),
  authorizeMenuPath: (path: string) =>
    request<{
      allowed: boolean;
      canonicalPath: string;
      redirectedFrom?: string;
      entry?: MenuEntry;
    }>(`/menu/authorize?path=${encodeURIComponent(path)}`),
  updatePreferences: (themePreference: ThemeMode) =>
    request<{ themePreference: ThemeMode }>('/auth/preferences', {
      method: 'PUT',
      body: JSON.stringify({ themePreference }),
    }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean; mustChangePassword: boolean }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  sessions: () => request<{ items: SessionDeviceDTO[] }>('/auth/sessions'),
  revokeSession: (sessionId: string) => request<void>(`/auth/sessions/${sessionId}`, { method: 'DELETE' }),
  revokeOtherSessions: () => request<{ revokedCount: number }>('/auth/sessions/revoke-others', { method: 'POST', body: '{}' }),
  permissionsCatalog: () =>
    request<{ allPermissions: Array<{ code: string; moduleId: string; description: string }>; rolePermissions: string[]; role: string }>(
      '/auth/permissions',
    ),
  resetEmployeePassword: (employeeId: string) =>
    request<{ userId: string; employeeId: string; employeeCode?: string; temporaryPassword: string }>(
      `/employees/${employeeId}/reset-password`,
      { method: 'POST', body: '{}' },
    ),
  employeeSessions: (employeeId: string) =>
    request<{ employeeId: string; userId: string; employeeCode?: string; devices: SessionDeviceDTO[] }>(
      `/employees/${encodeURIComponent(employeeId)}/sessions`,
    ),
  revokeEmployeeSession: (employeeId: string, sessionId: string) =>
    request<{ revoked: boolean; sessionId: string; employeeId: string }>(
      `/employees/${encodeURIComponent(employeeId)}/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
    ),
  mobileProfileReviews: () =>
    request<{ items: MobileProfileReviewItemDTO[] }>('/employees/profile-reviews'),
  decideMobileProfileReview: (
    userId: string,
    decision: 'approve' | 'request_changes' | 'reject',
    comment?: string,
  ) =>
    request<{
      profile: MobileProfileReviewItemDTO;
      submissionStatus: MobileProfileReviewItemDTO['submissionStatus'];
      latestHrComment?: string;
    }>(`/employees/profile-reviews/${encodeURIComponent(userId)}`, {
      method: 'POST',
      body: JSON.stringify({ decision, comment: comment?.trim() || undefined }),
    }),

  // Core Admin & Companies
  modules: () => request<{ items: ModuleDescriptor[] }>('/modules'),
  getDatabaseConfig: () => request<DatabaseConfigState>('/system/database'),
  testDatabaseConfig: (body: DatabaseConfigInput) =>
    request<TestResult>('/system/database/test', { method: 'POST', body: JSON.stringify(body) }),
  applyDatabaseConfig: (body: DatabaseConfigInput) =>
    request<DatabaseConfigState>('/system/database/apply', { method: 'POST', body: JSON.stringify(body) }),
  companies: () => request<{ items: Company[] }>('/companies'),
  createCompany: (body: { name: string; slug: string; code?: string; defaultTimezone: string; weekendDays: string[]; retentionDays: number }) =>
    request<Company>('/companies', { method: 'POST', body: JSON.stringify(body) }),
  updateCompanySettings: (
    companyId: string,
    body: {
      name?: string;
      nameAr?: string;
      code?: string;
      appName?: string;
      workSiteLabel?: string;
      registrationNumber?: string;
      address?: string;
      contactEmail?: string;
      contactPhone?: string;
      defaultTimezone?: string;
      defaultLanguage?: 'en' | 'ar';
      weekendDays?: string[];
      retentionDays?: number;
      locationTrackingEnabled?: boolean;
      locationRetentionDays?: number;
      enabledModules?: string[];
      departments?: string[];
      defaultShift?: ShiftConfig;
      signInPolicy?: SignInPolicy;
      emailSettings?: EmailSettings;
      onboardingConfig?: OnboardingConfig;
      photoSettings?: PhotoSettings;
      attendanceWorkflow?: AttendanceWorkflowConfig;
      earlyCheckoutReasonMode?: 'early_only' | 'always' | 'never';
      appealMaxDaysBack?: number;
      appealTwoStageApproval?: boolean;
      allowedPunchSources?: Array<'web' | 'mobile' | 'qr'>;
      allowFutureBulkAttendance?: boolean;
      allowEmulatorPunches?: boolean;
      hideSoonBadges?: boolean;
      reason?: string;
    },
  ) => request<Company>(`/companies/${companyId}/settings`, { method: 'PATCH', body: JSON.stringify(body) }),
  uploadCompanyLogo: async (companyId: string, file: File): Promise<Company> => {
    const buffer = await file.arrayBuffer();
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    const dataBase64 = btoa(binary);
    return request<Company>(`/companies/${companyId}/logo`, {
      method: 'POST',
      body: JSON.stringify({
        originalName: file.name,
        mimeType: file.type,
        dataBase64,
      }),
    });
  },
  removeCompanyLogo: (companyId: string) =>
    request<Company>(`/companies/${companyId}/logo`, { method: 'DELETE' }),
  publicCompanyBranding: (companyCode?: string) =>
    request<PublicCompanyBrandingDTO>(
      `/public/company-branding${companyCode ? `?companyCode=${encodeURIComponent(companyCode.trim())}` : ''}`,
    ),
  exportCompanyTemplate: (companyId: string) => request<CompanyTemplate>(`/companies/${companyId}/template`),
  importCompanyTemplate: (companyId: string, template: CompanyTemplate) =>
    request<Company>(`/companies/${companyId}/template/import`, { method: 'POST', body: JSON.stringify(template) }),

  workSites: () => request<{ items: WorkSite[] }>('/worksites'),
  createWorkSite: (body: {
    code: string;
    name: string;
    nameAr?: string;
    address?: string;
    department?: string;
    siteType: 'office' | 'remote_area';
    timezone: string;
    latitude?: number;
    longitude?: number;
    radiusMeters?: number;
    verificationMode?: 'geofence' | 'remote_reason' | 'supervisor_approval';
    defaultShiftId?: string;
    shiftStartLocal: string;
    shiftEndLocal: string;
    weekendDaysOverride?: string[];
    managerId?: string;
    managerName?: string;
    contactPhone?: string;
    notes?: string;
    active?: boolean;
    webPunchPolicy?: 'allow' | 'allow_network_only' | 'require_mobile_app';
    allowedNetworkCidrs?: string[];
    allowedPunchSources?: Array<'web' | 'mobile' | 'qr'>;
    zones?: Array<{
      id?: string;
      name: string;
      shape: 'circle' | 'polygon';
      centerLat: number;
      centerLng: number;
      radiusMeters: number;
      vertices: LatLng[];
      outsidePolicy: OutsideZonePolicy;
      maxAccuracyMeters: number;
      active?: boolean;
    }>;
  }) => request<WorkSite>('/worksites', { method: 'POST', body: JSON.stringify(body) }),
  updateWorkSite: (
    id: string,
    body: {
      code?: string;
      name?: string;
      nameAr?: string;
      address?: string;
      department?: string;
      siteType?: 'office' | 'remote_area';
      timezone?: string;
      latitude?: number;
      longitude?: number;
      radiusMeters?: number;
      verificationMode?: 'geofence' | 'remote_reason' | 'supervisor_approval';
      defaultShiftId?: string;
      shiftStartLocal?: string;
      shiftEndLocal?: string;
      weekendDaysOverride?: string[];
      managerId?: string;
      managerName?: string;
      contactPhone?: string;
      notes?: string;
      active?: boolean;
      webPunchPolicy?: 'allow' | 'allow_network_only' | 'require_mobile_app';
      allowedNetworkCidrs?: string[];
      allowedPunchSources?: Array<'web' | 'mobile' | 'qr'>;
      zones?: Array<{
        id?: string;
        name: string;
        shape: 'circle' | 'polygon';
        centerLat: number;
        centerLng: number;
        radiusMeters: number;
        vertices: LatLng[];
        outsidePolicy: OutsideZonePolicy;
        maxAccuracyMeters: number;
        active?: boolean;
      }>;
    },
  ) => request<WorkSite>(`/worksites/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  getWorkSiteQr: (id: string) =>
    request<import('../types/api').WorkSiteQrDTO>(`/worksites/${encodeURIComponent(id)}/qr`),
  rotateWorkSiteQr: (id: string) =>
    request<import('../types/api').WorkSiteQrDTO>(`/worksites/${encodeURIComponent(id)}/qr/rotate`, {
      method: 'POST',
      body: '{}',
    }),
  deactivateWorkSite: (id: string) =>
    request<WorkSite>(`/worksites/${encodeURIComponent(id)}/deactivate`, { method: 'POST', body: '{}' }),
  activateWorkSite: (id: string) =>
    request<WorkSite>(`/worksites/${encodeURIComponent(id)}/activate`, { method: 'POST', body: '{}' }),
  deleteWorkSite: (id: string) =>
    request<void>(`/worksites/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  employees: (params?: string | { q?: string; workSiteIds?: string[]; departments?: string[]; sortBy?: string; sortDir?: 'asc' | 'desc' }) => {
    const qs = new URLSearchParams();
    if (typeof params === 'string') {
      if (params) qs.set('q', params);
    } else if (params) {
      if (params.q) qs.set('q', params.q);
      if (params.workSiteIds?.length) qs.set('workSiteIds', params.workSiteIds.join(','));
      if (params.departments?.length) qs.set('departments', params.departments.join(','));
      if (params.sortBy) qs.set('sortBy', params.sortBy);
      if (params.sortDir) qs.set('sortDir', params.sortDir);
    }
    return request<{ items: EmployeeDTO[]; canViewSensitive?: boolean; canUnmaskPhone?: boolean }>(
      `/employees${qs.toString() ? `?${qs.toString()}` : ''}`,
    );
  },
  getEmployeeById: (employeeId: string) =>
    request<EmployeeDetailDTO>(`/employees/${encodeURIComponent(employeeId)}`),
  createEmployee: (body: {
    fullName: string;
    email: string;
    employeeCode?: string;
    role: string;
    department: string;
    workSiteId: string;
    assignedProjectIds?: string[];
    employeeType?: 'TDC' | 'Contractor';
    contractorId?: string;
    nationalId: string;
    mobile: string;
    consentAccepted: boolean;
    consentVersion: string;
    password?: string;
  }) => request<EmployeeDTO>('/employees', { method: 'POST', body: JSON.stringify(body) }),
  updateEmployee: (
    employeeId: string,
    body: {
      fullName?: string;
      fullNameAr?: string;
      department?: string;
      jobTitle?: string;
      workSiteId?: string;
      role?: string;
      assignedProjectIds?: string[];
      employeeType?: 'TDC' | 'Contractor';
      contractorId?: string | null;
      projectMoveReason?: string;
    },
  ) =>
    request<EmployeeDTO>(`/employees/${encodeURIComponent(employeeId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  exportEmployeesCsv: async (
    params?: string | { q?: string; workSiteIds?: string[]; departments?: string[]; sortBy?: string; sortDir?: 'asc' | 'desc'; columns?: string[] },
  ) => {
    const qs = new URLSearchParams();
    if (typeof params === 'string') {
      if (params) qs.set('q', params);
    } else if (params) {
      if (params.q) qs.set('q', params.q);
      if (params.workSiteIds?.length) qs.set('workSiteIds', params.workSiteIds.join(','));
      if (params.departments?.length) qs.set('departments', params.departments.join(','));
      if (params.sortBy) qs.set('sortBy', params.sortBy);
      if (params.sortDir) qs.set('sortDir', params.sortDir);
      if (params.columns?.length) qs.set('columns', params.columns.join(','));
    }
    const res = await fetchWithTarget(apiUrl(`/employees/export${qs.toString() ? `?${qs.toString()}` : ''}`), {
      credentials: 'include',
      headers: activeCompanyHeader ? { 'X-Company-ID': activeCompanyHeader } : undefined,
    });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    return res.text();
  },
  employeesPdfPath: (params?: {
    q?: string;
    workSiteIds?: string[];
    departments?: string[];
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    columns?: string[];
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.workSiteIds?.length) qs.set('workSiteIds', params.workSiteIds.join(','));
    if (params?.departments?.length) qs.set('departments', params.departments.join(','));
    if (params?.sortBy) qs.set('sortBy', params.sortBy);
    if (params?.sortDir) qs.set('sortDir', params.sortDir);
    if (params?.columns?.length) qs.set('columns', params.columns.join(','));
    return `/employees/pdf${qs.toString() ? `?${qs.toString()}` : ''}`;
  },
  getTableColumnPreference: (tableKey: string) =>
    request<TableColumnPreferenceDTO>(`/preferences/table-columns/${encodeURIComponent(tableKey)}`),
  saveTableColumnPreference: (tableKey: string, visibleColumns: string[], columnOrder: string[]) =>
    request<TableColumnPreferenceDTO>(`/preferences/table-columns/${encodeURIComponent(tableKey)}`, {
      method: 'PUT',
      body: JSON.stringify({ visibleColumns, columnOrder }),
    }),
  resetTableColumnPreference: (tableKey: string) =>
    request<{ ok: boolean }>(`/preferences/table-columns/${encodeURIComponent(tableKey)}`, {
      method: 'DELETE',
    }),
  employeeDocumentsOverview: (params?: {
    workSiteIds?: string[];
    employeeId?: string;
    docType?: string;
    reviewStatus?: string;
    q?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.workSiteIds?.length) qs.set('workSiteIds', params.workSiteIds.join(','));
    if (params?.employeeId) qs.set('employeeId', params.employeeId);
    if (params?.docType) qs.set('docType', params.docType);
    if (params?.reviewStatus) qs.set('reviewStatus', params.reviewStatus);
    if (params?.q) qs.set('q', params.q);
    return request<{ items: EmployeeDocumentOverviewItemDTO[] }>(
      `/employees/documents-overview${qs.toString() ? `?${qs.toString()}` : ''}`,
    );
  },
  reviewEmployeeDocument: (
    employeeId: string,
    docId: string,
    decision: 'approve' | 'reject',
    comment?: string,
  ) =>
    request<{
      id: string;
      employeeId: string;
      reviewStatus: 'approved' | 'rejected';
      reviewComment?: string;
      reviewedByName?: string;
      reviewedAtUtc?: string;
    }>(`/employees/${encodeURIComponent(employeeId)}/documents/${encodeURIComponent(docId)}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision, comment }),
    }),
  unassignedDriveDocuments: () =>
    request<UnassignedDriveFilesResponseDTO>('/employees/documents/unassigned'),
  syncUnassignedDriveDocuments: (googleAccessToken?: string) =>
    request<{
      syncedAtUtc: string;
      scannedCount: number;
      unassignedCount: number;
      items: UnassignedDriveFileRecord[];
      syncState: UnassignedDriveSyncStateDTO;
    }>('/employees/documents/unassigned/sync', {
      method: 'POST',
      headers: googleAccessToken ? { 'X-Google-Access-Token': googleAccessToken } : undefined,
      body: '{}',
    }),
  assignUnassignedDriveDocument: (
    itemId: string,
    body: { employeeId: string; docType: string; renameInDrive?: boolean },
    googleAccessToken?: string,
  ) =>
    request<{
      document: EmployeeStoredDocumentDTO;
      renamedInDrive: boolean;
      unassignedCount: number;
    }>(`/employees/documents/unassigned/${encodeURIComponent(itemId)}/assign`, {
      method: 'POST',
      headers: googleAccessToken ? { 'X-Google-Access-Token': googleAccessToken } : undefined,
      body: JSON.stringify(body),
    }),
  fetchProtectedBlob: async (urlPath: string): Promise<Blob> => {
    const url = apiUrl(urlPath);
    const res = await fetchWithTarget(url, {
      credentials: 'include',
      headers: activeCompanyHeader ? { 'X-Company-ID': activeCompanyHeader } : undefined,
    });
    if (!res.ok) throw new Error(`Failed to fetch file (${res.status})`);
    return res.blob();
  },
  photoConfig: () =>
    request<{
      chinCropRatio: number;
      chinCropRationale: string;
      requireHrApproval: boolean;
      consentLine: string;
      processorName: string;
    }>('/employees/photos/config'),
  photoReviews: () => request<{ items: PhotoReviewItemDTO[] }>('/employees/photo-reviews'),
  uploadMyPhoto: (body: {
    dataBase64?: string;
    photoDataUrl?: string;
    mimeType?: string;
    originalName?: string;
    adjustments?: PhotoAdjustments;
    consentAccepted: boolean;
    previewOnly?: boolean;
    chinCropRatio?: number;
  }) =>
    request<PhotoPipelineResponse>('/employees/me/photo', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  uploadEmployeePhoto: (
    userId: string,
    body: {
      dataBase64?: string;
      photoDataUrl?: string;
      mimeType?: string;
      originalName?: string;
      adjustments?: PhotoAdjustments;
      consentAccepted: boolean;
      previewOnly?: boolean;
      chinCropRatio?: number;
    },
  ) =>
    request<PhotoPipelineResponse>(`/employees/${encodeURIComponent(userId)}/photo`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  reprocessEmployeePhoto: (
    userId: string,
    body: {
      adjustments?: PhotoAdjustments;
      consentAccepted?: boolean;
      previewOnly?: boolean;
      chinCropRatio?: number;
    },
  ) =>
    request<PhotoPipelineResponse>(`/employees/${encodeURIComponent(userId)}/photo/reprocess`, {
      method: 'POST',
      body: JSON.stringify({ consentAccepted: true, ...body }),
    }),
  approveEmployeePhoto: (userId: string, decision: 'approve' | 'reject', comment?: string) =>
    request<{ photoStatus: string; processedPhotoUrl: string | null; employee?: EmployeeDTO }>(
      `/employees/${encodeURIComponent(userId)}/photo/approve`,
      {
        method: 'POST',
        body: JSON.stringify({ decision, comment }),
      },
    ),

  // Invitations & Onboarding (Tasks 5 & 6)
  invitations: () => request<{ items: InvitationDTO[] }>('/invitations'),
  createInvitation: (body: {
    email: string;
    mobile: string;
    nationalIdType: NationalIdType;
    nationalId: string;
    fullName?: string;
    department?: string;
    workSiteId?: string;
    managerId?: string;
    joiningDate?: string;
    expiresInDays?: number;
  }) => request<InvitationDTO>('/invitations', { method: 'POST', body: JSON.stringify(body) }),
  importInvitations: (body: { text?: string; base64?: string; filename?: string; expiresInDays?: number }) =>
    request<{ importedCount: number; errorCount: number; results: ImportRowResult[] }>('/invitations/import', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  resendInvitation: (id: string) => request<InvitationDTO>(`/invitations/${id}/resend`, { method: 'POST', body: '{}' }),
  revokeInvitation: (id: string) => request<InvitationDTO>(`/invitations/${id}/revoke`, { method: 'POST', body: '{}' }),
  issueActivation: (id: string, expiresInHours = 48) =>
    request<{ ticketId: string; invitationId: string; code: string; linkToken: string; activationPath: string; expiresAtUtc: string }>(
      `/invitations/${id}/activation`,
      { method: 'POST', body: JSON.stringify({ expiresInHours }) },
    ),
  verifyActivation: async (body: { code: string; linkToken?: string; email: string; mobile: string; nationalId: string }) => {
    const res = await request<{
      csrfToken: string;
      invitation: InvitationDTO;
      draft: OnboardingSubmissionDTO;
      company: {
        id: string;
        name: string;
        onboardingConfig: OnboardingConfig;
        departments: string[];
        workSites: WorkSite[];
      };
    }>('/activation/verify', { method: 'POST', body: JSON.stringify(body) });
    if (res.csrfToken) csrfToken = res.csrfToken;
    return res;
  },
  getOnboardingPortalForm: () =>
    request<{
      invitation: InvitationDTO;
      draft: OnboardingSubmissionDTO;
      company: {
        id: string;
        name: string;
        onboardingConfig: OnboardingConfig;
        departments: string[];
        workSites: WorkSite[];
      };
    }>('/onboarding-portal/form'),
  saveOnboardingPortalDraft: (body: Partial<OnboardingSubmissionDTO>) =>
    request<{ draft: OnboardingSubmissionDTO }>('/onboarding-portal/draft', { method: 'PUT', body: JSON.stringify(body) }),
  uploadOnboardingFile: (body: { originalName: string; mimeType: string; dataBase64: string; kind: 'photo' | 'id_document' }) =>
    request<{ file: { id: string; originalName: string; mimeType: string; sizeBytes: number } }>('/onboarding-portal/upload', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  submitOnboardingPortal: (body: Partial<OnboardingSubmissionDTO>) =>
    request<{ submission: OnboardingSubmissionDTO; invitation: InvitationDTO }>('/onboarding-portal/submit', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  onboardingReviews: () => request<{ items: Array<{ submission: OnboardingSubmissionDTO; invitation: InvitationDTO | null }> }>('/onboarding-reviews'),
  decideOnboardingReview: (
    invitationId: string,
    body: {
      decision: 'approve' | 'reject' | 'request_changes';
      comment?: string;
      workSiteId?: string;
      shiftId?: string;
      geofenceZoneId?: string;
      managerId?: string;
      role?: string;
    },
  ) =>
    request<{
      submission: OnboardingSubmissionDTO;
      invitation: InvitationDTO;
      employeeCode?: string;
      temporaryPassword?: string;
    }>(`/onboarding-reviews/${invitationId}/decision`, { method: 'POST', body: JSON.stringify(body) }),

  // Scheduling (Task 7)
  schedulingShifts: () => request<{ items: ShiftDefinitionDTO[]; activePolicy: SchedulingPolicyDTO }>('/scheduling/shifts'),
  createShift: (body: {
    name: string;
    type: ShiftType;
    startLocal: string;
    endLocal: string;
    requiredMinutes: number;
    breakMinutes: number;
    lateGraceMinutes: number;
    earlyLeaveGraceMinutes: number;
    halfDayThresholdMinutes: number;
    overtimeEnabled: boolean;
    overtimeMultiplier: number;
    rotationOnDays?: number;
    rotationOffDays?: number;
    rotationAnchorDate?: string;
  }) => request<{ shift: ShiftDefinitionDTO; warnings: string[] }>('/scheduling/shifts', { method: 'POST', body: JSON.stringify(body) }),
  schedulingPolicy: () => request<{ active: SchedulingPolicyDTO; history: SchedulingPolicyDTO[] }>('/scheduling/policy'),
  updateSchedulingPolicy: (body: Partial<SchedulingPolicyDTO>) =>
    request<SchedulingPolicyDTO>('/scheduling/policy', { method: 'PUT', body: JSON.stringify(body) }),
  holidays: () => request<{ items: HolidayEntryDTO[] }>('/scheduling/holidays'),
  addHoliday: (body: { siteId: string; date: string; name: string; paid: boolean }) =>
    request<HolidayEntryDTO>('/scheduling/holidays', { method: 'POST', body: JSON.stringify(body) }),
  ramadanSchedules: () => request<{ items: RamadanScheduleDTO[] }>('/scheduling/ramadan'),
  addRamadanSchedule: (body: {
    name: string;
    startDate: string;
    endDate: string;
    dailyMinutes: number;
    weeklyMinutes: number;
    eligibility: 'all' | 'selected';
    eligibleEmployeeIds: string[];
  }) => request<RamadanScheduleDTO>('/scheduling/ramadan', { method: 'POST', body: JSON.stringify(body) }),
  roster: (startDate?: string, days = 7) => {
    const qs = new URLSearchParams();
    if (startDate) qs.set('startDate', startDate);
    qs.set('days', String(days));
    return request<{
      startDate: string;
      days: number;
      dates: string[];
      shifts: ShiftDefinitionDTO[];
      roster: Array<{
        employeeId: string;
        employeeCode?: string;
        fullName: string;
        department: string;
        workSiteId: string;
        days: ResolvedDayScheduleDTO[];
      }>;
      notifications: Array<{ id: string; employeeId: string; message: string; createdAtUtc: string }>;
    }>(`/scheduling/roster?${qs.toString()}`);
  },
  assignShift: (body: {
    employeeId?: string;
    employeeIds?: string[];
    department?: string;
    shiftId: string;
    effectiveFrom: string;
    effectiveTo?: string;
    weeklyOffDays?: string[];
    published?: boolean;
  }) =>
    request<{ assignments: unknown[]; warnings: Array<{ employeeId: string; type: string; message: string }> }>(
      '/scheduling/assign',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  publishRoster: (employeeIds?: string[]) =>
    request<{ publishedCount: number }>('/scheduling/publish', { method: 'POST', body: JSON.stringify({ employeeIds }) }),
  shiftSwaps: () => request<{ items: ShiftSwapRequestDTO[] }>('/scheduling/swaps'),
  createShiftSwap: (body: {
    targetUserId: string;
    date: string;
    requesterShiftId: string;
    targetShiftId: string;
    reason: string;
  }) => request<ShiftSwapRequestDTO>('/scheduling/swaps', { method: 'POST', body: JSON.stringify(body) }),
  reviewShiftSwap: (id: string, approve: boolean) =>
    request<ShiftSwapRequestDTO>(`/scheduling/swaps/${id}/review`, { method: 'POST', body: JSON.stringify({ approve }) }),

  // Attendance & Rules Engine (Tasks 8, 9, R7, R9)
  attendance: () => request<{ items: AttendanceRecord[] }>('/attendance'),
  attendanceOverview: (workSiteId?: string) =>
    request<AttendanceOverviewDTO>(
      `/attendance/overview${workSiteId ? `?workSiteId=${encodeURIComponent(workSiteId)}` : ''}`,
    ),
  checkIn: (body: {
    workSiteId: string;
    mode: 'office_geofence' | 'remote_no_biometric';
    remoteNote?: string;
  }) => request<AttendanceRecord>('/attendance/check-in', { method: 'POST', body: JSON.stringify(body) }),
  checkOut: () => request<AttendanceRecord>('/attendance/check-out', { method: 'POST', body: '{}' }),
  reviewAttendance: (recordId: string, approve: boolean) =>
    request<AttendanceRecord>(`/attendance/${recordId}/review`, { method: 'POST', body: JSON.stringify({ approve }) }),
  attendanceMyStatus: () => request<import('../types/api').AttendanceMyStatusDTO>('/attendance/my-status'),
  punch: (body: {
    workSiteId: string;
    punchType: 'check_in' | 'check_out' | 'break_start' | 'break_end';
    source?: 'web' | 'mobile' | 'manual' | 'biometric' | 'kiosk' | 'qr';
    qrToken?: string;
    earlyCheckoutReason?: string;
    deviceId?: string;
    deviceTimeUtc?: string;
    idempotencyKey: string;
    remoteNote?: string;
    fieldActivityCategory?: string;
    fieldActivityAttachmentUrl?: string;
  }) =>
    request<{
      punch: RawPunchEventDTO;
      source?: string;
      deduplicated: boolean;
      geofence: GeofenceDecisionDTO;
      summary: DailySummaryDTO | null;
    }>('/attendance/punch', { method: 'POST', body: JSON.stringify(body) }),
  listAttendanceAppeals: (params?: {
    scope?: 'my' | 'team' | 'all';
    status?: string;
    workSiteId?: string;
    yearMonth?: string;
    q?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.scope) qs.set('scope', params.scope);
    if (params?.status) qs.set('status', params.status);
    if (params?.workSiteId) qs.set('workSiteId', params.workSiteId);
    if (params?.yearMonth) qs.set('yearMonth', params.yearMonth);
    if (params?.q) qs.set('q', params.q);
    return request<{ items: import('../types/api').AttendanceAppealDTO[]; twoStageApproval: boolean; maxDaysBack: number }>(
      `/attendance/appeals${qs.toString() ? `?${qs.toString()}` : ''}`,
    );
  },
  submitAttendanceAppeal: (body: {
    workDateLocal: string;
    requestedCheckInLocal: string;
    requestedCheckOutLocal: string;
    reasonCategory: string;
    reasonNote?: string;
    proofFile?: { originalName: string; mimeType: string; dataBase64: string };
  }) =>
    request<{ appeal: import('../types/api').AttendanceAppealDTO }>('/attendance/appeals', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  decideAttendanceAppeal: (id: string, body: { decision: 'approve' | 'reject' | 'return'; comment?: string }) =>
    request<{ appeal: import('../types/api').AttendanceAppealDTO }>(`/attendance/appeals/${encodeURIComponent(id)}/decision`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  batchDecideAttendanceAppeals: (body: { ids: string[]; decision: 'approve' | 'reject' | 'return'; comment?: string }) =>
    request<{ updatedCount: number; updated: import('../types/api').AttendanceAppealDTO[] }>('/attendance/appeals/batch-decision', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  dailyApprovals: (params?: {
    workSiteId?: string;
    dateFrom?: string;
    dateTo?: string;
    period?: 'daily' | 'weekly' | 'monthly';
    state?: DailyApprovalState | '';
  }) => {
    const qs = new URLSearchParams();
    if (params?.workSiteId) qs.set('workSiteId', params.workSiteId);
    if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params?.dateTo) qs.set('dateTo', params.dateTo);
    if (params?.period) qs.set('period', params.period);
    if (params?.state) qs.set('state', params.state);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      items: DailyApprovalRecordDTO[];
      stagesRequired: 1 | 2;
      fieldActivityApprover: string;
    }>(`/attendance/daily/approvals${suffix}`);
  },
  exportDailyApprovalsCsv: async (params?: {
    workSiteId?: string;
    dateFrom?: string;
    dateTo?: string;
    period?: 'daily' | 'weekly' | 'monthly';
    state?: DailyApprovalState | '';
  }) => {
    const qs = new URLSearchParams();
    if (params?.workSiteId) qs.set('workSiteId', params.workSiteId);
    if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params?.dateTo) qs.set('dateTo', params.dateTo);
    if (params?.period) qs.set('period', params.period);
    if (params?.state) qs.set('state', params.state);
    qs.set('format', 'csv');
    const res = await fetchWithTarget(apiUrl(`/attendance/daily/approvals?${qs.toString()}`), {
      credentials: 'include',
      headers: activeCompanyHeader ? { 'X-Company-ID': activeCompanyHeader } : undefined,
    });
    if (!res.ok) throw new Error(`CSV export failed (${res.status})`);
    return res.text();
  },
  approveStage1: (ids: string | string[]) =>
    request<{ updatedCount: number; updated: DailyApprovalRecordDTO[] }>('/attendance/daily/approve-stage1', {
      method: 'POST',
      body: JSON.stringify(Array.isArray(ids) ? { ids } : { id: ids }),
    }),
  bulkApproveDaily: (body: {
    ids?: string[];
    rejectIds?: string[];
    reason?: string;
    approveClean?: boolean;
    workSiteId?: string;
    dateFrom?: string;
    dateTo?: string;
  }) =>
    request<{ approvedCount: number; rejectedCount: number; approved: DailyApprovalRecordDTO[]; rejected: DailyApprovalRecordDTO[] }>(
      '/attendance/daily/bulk-approve',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  approveStage2: (body: { ids?: string[]; workSiteId?: string; dateFrom?: string; dateTo?: string }) =>
    request<{ updatedCount: number; updated: DailyApprovalRecordDTO[] }>('/attendance/daily/approve-stage2', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  returnDaily: (id: string, comment: string) =>
    request<DailyApprovalRecordDTO>('/attendance/daily/return', {
      method: 'POST',
      body: JSON.stringify({ id, comment }),
    }),
  rejectDaily: (id: string, reason: string) =>
    request<DailyApprovalRecordDTO>('/attendance/daily/reject', {
      method: 'POST',
      body: JSON.stringify({ id, reason }),
    }),
  correctDaily: (id: string, nextState: DailyApprovalState, reason: string) =>
    request<DailyApprovalRecordDTO>('/attendance/daily/correct', {
      method: 'POST',
      body: JSON.stringify({ id, nextState, reason }),
    }),
  fieldActivities: (status?: 'Pending' | 'Approved' | 'Rejected') =>
    request<{ items: FieldActivityRequestDTO[]; categories: string[] }>(
      `/attendance/field-activities${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),
  reviewFieldActivity: (id: string, decision: 'Approved' | 'Rejected', comment?: string) =>
    request<{ fieldActivity: FieldActivityRequestDTO; summary: DailySummaryDTO | null }>(
      `/attendance/field-activities/${encodeURIComponent(id)}/review`,
      {
        method: 'POST',
        body: JSON.stringify({ decision, comment }),
      },
    ),
  workflowNotifications: () => request<{ items: WorkflowNotificationDTO[] }>('/notifications'),
  attendanceTimeline: (params?: { yearMonth?: string; employeeId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.yearMonth) qs.set('yearMonth', params.yearMonth);
    if (params?.employeeId) qs.set('employeeId', params.employeeId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      punches: RawPunchEventDTO[];
      summaries: DailySummaryDTO[];
      monthLocks: Array<{ companyId: string; yearMonth: string; lockedBy: string; lockedAtUtc: string }>;
      leaves: Array<{ id: string; employeeId: string; startDate: string; endDate: string; type: string }>;
    }>(`/attendance/timeline${suffix}`);
  },
  recalculateDaily: (employeeId: string, workDateLocal: string, reason: string) =>
    request<DailySummaryDTO>('/attendance/recalculate', {
      method: 'POST',
      body: JSON.stringify({ employeeId, workDateLocal, reason }),
    }),
  toggleMonthLock: (yearMonth: string, locked: boolean) =>
    request<{ yearMonth: string; locked: boolean }>('/attendance/month-locks', {
      method: 'POST',
      body: JSON.stringify({ yearMonth, locked }),
    }),
  missedPunchReminders: (maxOpenHours = 12) =>
    request<{
      items: Array<{
        punchId: string;
        employeeId: string;
        employeeName: string;
        workDateLocal: string;
        checkInUtc: string;
        message: string;
      }>;
    }>(`/attendance/reminders?maxOpenHours=${maxOpenHours}`),
  autoCloseMissedPunches: (maxOpenHours = 12) =>
    request<{ closedCount: number; summaries: DailySummaryDTO[] }>('/attendance/auto-close', {
      method: 'POST',
      body: JSON.stringify({ maxOpenHours }),
    }),
  bulkAttendanceCalendarMeta: (yearMonth: string, workSiteId?: string) => {
    const qs = new URLSearchParams({ yearMonth });
    if (workSiteId) qs.set('workSiteId', workSiteId);
    return request<{ yearMonth: string; todayLocal: string; days: BulkCalendarDayMetaDTO[] }>(
      `/attendance/bulk/calendar-meta?${qs.toString()}`,
    );
  },
  bulkAttendanceGrid: (params: {
    dates: string[];
    department?: string;
    workSiteId?: string;
    q?: string;
    recordFilter?: 'unmarked' | 'marked';
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    qs.set('dates', params.dates.join(','));
    if (params.department) qs.set('department', params.department);
    if (params.workSiteId) qs.set('workSiteId', params.workSiteId);
    if (params.q) qs.set('q', params.q);
    if (params.recordFilter) qs.set('recordFilter', params.recordFilter);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return request<BulkAttendanceGridResponse>(`/attendance/bulk/grid?${qs.toString()}`);
  },
  bulkAttendanceSave: (body: {
    idempotencyKey: string;
    bulkNote: string;
    overwrite: boolean;
    entries: BulkAttendanceSaveEntryInput[];
  }) =>
    request<BulkAttendanceSaveBatchResult>('/attendance/bulk/save', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Geofence (Task 9)
  geofenceZones: (workSiteId?: string) =>
    request<{ zones: GeofenceZoneDTO[]; mapProvider: MapProviderConfig; spoofNotice: string }>(
      `/geofence/zones${workSiteId ? `?workSiteId=${encodeURIComponent(workSiteId)}` : ''}`,
    ),
  createGeofenceZone: (body: {
    workSiteId: string;
    name: string;
    shape: 'circle' | 'polygon';
    centerLat: number;
    centerLng: number;
    radiusMeters: number;
    vertices: LatLng[];
    outsidePolicy: OutsideZonePolicy;
    maxAccuracyMeters: number;
    temporary?: boolean;
    expiresAtUtc?: string;
    assignedEmployeeIds?: string[];
    assignedDepartments?: string[];
    assignedShiftIds?: string[];
  }) => request<GeofenceZoneDTO>('/geofence/zones', { method: 'POST', body: JSON.stringify(body) }),
  updateGeofenceZone: (
    id: string,
    body: Partial<{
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
    }>,
  ) => request<GeofenceZoneDTO>(`/geofence/zones/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteGeofenceZone: (id: string) => request<void>(`/geofence/zones/${id}`, { method: 'DELETE' }),
  geocodeLocation: (query: string) =>
    request<GeocodeResponseDTO>(`/geofence/geocode?q=${encodeURIComponent(query)}`),
  evaluateGeofence: (body: { workSiteId: string; latitude?: number; longitude?: number; accuracyMeters?: number }) =>
    request<{ decision: GeofenceDecisionDTO; zones: GeofenceZoneDTO[]; spoofNotice: string }>('/geofence/evaluate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Live Monitoring (Task 10)
  monitoringDashboard: (filters?: { workSiteId?: string; department?: string; shiftId?: string; staleMinutes?: number }) => {
    const qs = new URLSearchParams();
    if (filters?.workSiteId) qs.set('workSiteId', filters.workSiteId);
    if (filters?.department) qs.set('department', filters.department);
    if (filters?.shiftId) qs.set('shiftId', filters.shiftId);
    if (filters?.staleMinutes) qs.set('staleMinutes', String(filters.staleMinutes));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      snapshot: LiveDashboardSnapshotDTO;
      mapProvider: MapProviderConfig;
      workSites: WorkSite[];
      zones?: GeofenceZoneDTO[];
      locationTrackingEnabled?: boolean;
      locationRetentionDays?: number;
    }>(`/monitoring/dashboard${suffix}`);
  },
  sendMonitoringHeartbeat: (pings: Array<{ latitude: number; longitude: number; accuracyMeters?: number; capturedAtUtc?: string }>) =>
    request<{ acceptedCount: number }>('/monitoring/heartbeat', { method: 'POST', body: JSON.stringify({ pings }) }),
  rollCallJson: (filters?: { workSiteId?: string; department?: string }) => {
    const qs = new URLSearchParams();
    if (filters?.workSiteId) qs.set('workSiteId', filters.workSiteId);
    if (filters?.department) qs.set('department', filters.department);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      generatedAtUtc: string;
      counts: LiveDashboardSnapshotDTO['counts'];
      onSitePresent: LiveDashboardSnapshotDTO['employees'];
      unaccountedAbsent: LiveDashboardSnapshotDTO['employees'];
      all: LiveDashboardSnapshotDTO['employees'];
    }>(`/monitoring/roll-call${suffix}`);
  },
  purgeLocations: (retentionDays?: number) =>
    request<{ purgedCount: number; retentionDays: number }>('/monitoring/purge-locations', {
      method: 'POST',
      body: JSON.stringify({ retentionDays }),
    }),

  // Audit & Hello
  auditLogs: (params?: {
    cursor?: string;
    limit?: number;
    page?: number;
    pageSize?: number;
    action?: string;
    q?: string;
    actor?: string;
    target?: string;
    summary?: string;
    diff?: string;
    reason?: string;
    dateFrom?: string;
    dateTo?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc' | 'none';
  }) => {
    const qs = new URLSearchParams();
    if (params?.cursor) qs.set('cursor', params.cursor);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.action) qs.set('action', params.action);
    if (params?.q) qs.set('q', params.q);
    if (params?.actor) qs.set('actor', params.actor);
    if (params?.target) qs.set('target', params.target);
    if (params?.summary) qs.set('summary', params.summary);
    if (params?.diff) qs.set('diff', params.diff);
    if (params?.reason) qs.set('reason', params.reason);
    if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params?.dateTo) qs.set('dateTo', params.dateTo);
    if (params?.sortBy) qs.set('sortBy', params.sortBy);
    if (params?.sortDir) qs.set('sortDir', params.sortDir);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<PageResult<AuditEntry>>(`/audit${suffix}`);
  },
  helloList: () => request<{ module: string; items: { id: string; message: string; createdBy: string; createdAtUtc: string }[] }>('/hello'),
  helloPing: (message: string) =>
    request<{ id: string; message: string; createdBy: string; createdAtUtc: string }>('/hello/ping', {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),

  // U1-U4: SuperAdmin System Updates, Versioning, Migrations & Encrypted Backups
  systemVerifyPassword: (password: string) =>
    request<{ verified: boolean; reauthToken: string; expiresAtUtc: string }>('/system/verify-password', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  systemVersion: () => request<SystemVersionStatusDTO>('/system/version'),
  systemToggleFeatureFlag: (companyId: string, featureFlags: Record<string, boolean>) =>
    request<{ companyId: string; featureFlags: Record<string, boolean> }>(
      `/system/feature-flags/${encodeURIComponent(companyId)}`,
      { method: 'PUT', body: JSON.stringify({ featureFlags }) },
    ),
  systemDryRunMigrations: () =>
    request<{
      pendingCount: number;
      dryRunReports: Array<{ id: string; version: string; name: string; checksum: string; result: MigrationDryRunResultDTO }>;
    }>('/system/migrations/dry-run', { method: 'POST', body: '{}' }),
  systemRunMigrations: (reauthToken: string, batchSize = 100) =>
    request<{
      dryRun: boolean;
      appliedCount: number;
      schemaVersion: string;
      baselineVersion?: string;
      baselineChecksum?: string;
      baselineRecordedAtUtc?: string;
      maintenanceMode?: boolean;
    }>('/system/migrations/run', {
      method: 'POST',
      headers: { 'X-Reauth-Token': reauthToken },
      body: JSON.stringify({ batchSize }),
    }),
  systemMigrationsBaseline: (reauthToken: string, body: { adopt?: boolean; batchSize?: number } = {}) =>
    request<{
      ok: boolean;
      appliedCount: number;
      schemaVersion: string;
      baselineVersion: string;
      baselineChecksum: string;
      baselineRecordedAtUtc: string;
      maintenanceMode: boolean;
      logs: string[];
    }>('/system/migrations/baseline', {
      method: 'POST',
      headers: { 'X-Reauth-Token': reauthToken },
      body: JSON.stringify(body),
    }),
  systemBackups: () => request<{ items: BackupMetadataDTO[] }>('/system/backups'),
  systemCreateBackup: (companyId?: string) =>
    request<BackupMetadataDTO>('/system/backups', {
      method: 'POST',
      body: JSON.stringify({ companyId: companyId || undefined }),
    }),
  systemDownloadBackupUrl: (backupId: string) =>
    apiUrl(`/system/backups/${encodeURIComponent(backupId)}/download`),
  systemVerifyBackup: (backupId: string) =>
    request<RestoreValidationReportDTO>(`/system/backups/${encodeURIComponent(backupId)}/verify`, {
      method: 'POST',
      body: '{}',
    }),
  systemRestoreBackup: (backupId: string, params: { dryRun: boolean; companyId?: string; reauthToken?: string }) =>
    request<RestoreValidationReportDTO>(`/system/backups/${encodeURIComponent(backupId)}/restore`, {
      method: 'POST',
      headers: params.reauthToken ? { 'X-Reauth-Token': params.reauthToken } : undefined,
      body: JSON.stringify({
        dryRun: params.dryRun,
        companyId: params.companyId || undefined,
      }),
    }),
  systemUploadRelease: (pkg: {
    manifest: unknown;
    appBundle: unknown;
    migrationPack: unknown;
    extraFiles?: Array<{ name: string; contentBase64: string }>;
  }) =>
    request<UploadedReleaseResponseDTO>('/system/updates/upload', {
      method: 'POST',
      body: JSON.stringify(pkg),
    }),
  systemApplyRelease: (
    reauthToken: string,
    body: {
      releaseId: string;
      enableMaintenanceMode: boolean;
      rolloutMode: 'none' | 'all_companies' | 'selected_companies' | 'demo_first';
      selectedCompanyIds?: string[];
    },
  ) =>
    request<ApplyUpdateJobDTO>('/system/updates/apply', {
      method: 'POST',
      headers: { 'X-Reauth-Token': reauthToken },
      body: JSON.stringify(body),
    }),
  systemRollbackUpdate: (
    reauthToken: string,
    body: { targetVersion: string; restoreBackupId?: string; reason?: string },
  ) =>
    request<{
      rolledBackMigrations: number;
      restoredBackup: boolean;
      schemaVersion: string;
      dataLossWindowExplanation: string;
    }>('/system/updates/rollback', {
      method: 'POST',
      headers: { 'X-Reauth-Token': reauthToken },
      body: JSON.stringify(body),
    }),
  systemUpdateHistory: () => request<{ items: SystemUpdateHistoryDTO[] }>('/system/updates/history'),
  systemHistoryExportUrl: (format: 'csv' | 'pdf') =>
    apiUrl(`/system/updates/history/export?format=${format}`),
  systemDeployStatus: () => request<DeploymentSlotStateDTO>('/system/deploy/status'),
  systemWebPackageStatus: () => request<WebPackageStatusResponseDTO>('/system/deploy/web-package/status'),
  systemWebPackageBuild: (
    optionsOrAsync:
      | boolean
      | {
          async?: boolean;
          basePath?: string;
          apiBaseUrl?: string;
          defaultCompanyCode?: string;
        } = true,
  ) => {
    const body =
      typeof optionsOrAsync === 'boolean'
        ? { async: optionsOrAsync }
        : { async: true, ...optionsOrAsync };
    return request<{
      job: WebPackageBuildJobDTO;
      package: WebPackageBuildResultDTO | null;
      fullPackage?: WebPackageBuildResultDTO | null;
      staticPackage?: WebPackageBuildResultDTO | null;
      environment: WebPackageEnvironmentStatusDTO;
      packages: WebPackageFileEntryDTO[];
    }>('/system/deploy/web-package/build', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  systemWebPackageDownloadUrl: (fileName?: string) =>
    apiUrl(
      fileName
        ? `/system/deploy/web-package/download?file=${encodeURIComponent(fileName)}`
        : '/system/deploy/web-package/download',
    ),

  // Roles & Permissions (N3)
  getRolesAndPermissions: () =>
    request<{ roles: any[]; pages: any[]; cells: Record<string, Record<string, any>>; departments?: string[]; permissionVersion?: number }>('/company/roles-permissions'),
  createCompanyRole: (body: any) => request<any>('/company/roles', { method: 'POST', body: JSON.stringify(body) }),
  updateCompanyRole: (id: string, body: any) => request<any>(`/company/roles/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  toggleCompanyRole: (id: string, active: boolean) => request<any>(`/company/roles/${id}/toggle`, { method: 'PATCH', body: JSON.stringify({ active }) }),
  deleteCompanyRole: (id: string) => request<void>(`/company/roles/${id}`, { method: 'DELETE' }),
  getRoleUsers: (id: string) => request<{ users: any[] }>(`/company/roles/${id}/users`),
  updatePermissionCell: (body: any) => request<any>('/company/permissions/cell', { method: 'PUT', body: JSON.stringify(body) }),
  updatePermissionBatch: (body: { roleKey: string; pageIds: string[]; selectAll: boolean }) =>
    request<{ ok: boolean; permissionVersion: number; updatedCells: Record<string, any>; lockoutPreserved?: string[] }>(
      '/company/permissions/batch',
      { method: 'PUT', body: JSON.stringify(body) },
    ),

  // Shifts & Roster (N4)
  getCompanyShifts: () => request<{ items: any[] }>('/company/shifts'),
  createCompanyShift: (body: any) => request<any>('/company/shifts', { method: 'POST', body: JSON.stringify(body) }),
  updateCompanyShift: (id: string, body: any) => request<any>(`/company/shifts/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteCompanyShift: (id: string) => request<void>(`/company/shifts/${id}`, { method: 'DELETE' }),
  getShiftRoster: (month: string) => request<{ assignments: Record<string, Record<string, string>> }>(`/company/roster?month=${encodeURIComponent(month)}`),
  saveShiftRosterAssignment: (body: any) => request<any>('/company/roster', { method: 'POST', body: JSON.stringify(body) }),
  publishShiftRoster: (month: string) => request<any>('/company/roster/publish', { method: 'POST', body: JSON.stringify({ month }) }),

  // Document Vault (R10)
  getDocumentVault: (companyId: string) =>
    request<DocumentVaultOverviewDTO>(`/companies/${encodeURIComponent(companyId)}/document-vault`),
  saveDocumentVaultProvider: (companyId: string, provider: VaultProvider, body: Record<string, unknown>) =>
    request<{ provider: VaultProviderSummaryDTO; overview: DocumentVaultOverviewDTO }>(
      `/companies/${encodeURIComponent(companyId)}/document-vault/${encodeURIComponent(provider)}`,
      { method: 'PUT', body: JSON.stringify(body) },
    ),
  testDocumentVaultProvider: (companyId: string, provider: VaultProvider) =>
    request<{ ok: boolean; status: 'ok' | 'error'; message: string; summary: VaultProviderSummaryDTO; overview: DocumentVaultOverviewDTO }>(
      `/companies/${encodeURIComponent(companyId)}/document-vault/${encodeURIComponent(provider)}/test`,
      { method: 'POST', body: '{}' },
    ),
  activateDocumentVaultProvider: (companyId: string, provider: VaultProvider) =>
    request<DocumentVaultOverviewDTO>(
      `/companies/${encodeURIComponent(companyId)}/document-vault/${encodeURIComponent(provider)}/activate`,
      { method: 'POST', body: '{}' },
    ),
  clearDocumentVaultProvider: (companyId: string, provider: VaultProvider) =>
    request<DocumentVaultOverviewDTO>(
      `/companies/${encodeURIComponent(companyId)}/document-vault/${encodeURIComponent(provider)}`,
      { method: 'DELETE' },
    ),
  getDocumentVaultMigrationStatus: (companyId: string) =>
    request<VaultMigrationJobDTO>(
      `/companies/${encodeURIComponent(companyId)}/document-vault/migration/status`,
    ),
  startDocumentVaultMigration: (companyId: string) =>
    request<VaultMigrationJobDTO>(
      `/companies/${encodeURIComponent(companyId)}/document-vault/migration/start`,
      { method: 'POST', body: '{}' },
    ),
  switchGoogleDriveAccessMode: (
    companyId: string,
    accessMode: GoogleDriveAccessMode,
    rootFolderId?: string,
  ) =>
    request<{ provider: VaultProviderSummaryDTO; overview: DocumentVaultOverviewDTO }>(
      `/companies/${encodeURIComponent(companyId)}/document-vault/google_drive/access-mode`,
      {
        method: 'POST',
        body: JSON.stringify({ accessMode, ...(rootFolderId !== undefined ? { rootFolderId } : {}) }),
      },
    ),
  connectPersonalGoogleDrive: (
    companyId: string,
    body: {
      accessToken: string;
      accessMode?: GoogleDriveAccessMode;
      rootFolderId: string;
      grantedScope?: string;
      connectedEmail?: string;
      syncIntervalMinutes?: number;
      autoSyncEnabled?: boolean;
    },
  ) =>
    request<{
      provider: VaultProviderSummaryDTO;
      overview: DocumentVaultOverviewDTO;
      sharing: GoogleDriveSharingInfoDTO;
    }>(`/companies/${encodeURIComponent(companyId)}/document-vault/google_drive/connect`, {
      method: 'POST',
      headers: body.accessToken ? { 'X-Google-Access-Token': body.accessToken } : undefined,
      body: JSON.stringify(body),
    }),
  getGoogleDriveSharing: (companyId: string, googleAccessToken?: string) =>
    request<GoogleDriveSharingInfoDTO>(
      `/companies/${encodeURIComponent(companyId)}/document-vault/google_drive/sharing`,
      {
        headers: googleAccessToken ? { 'X-Google-Access-Token': googleAccessToken } : undefined,
      },
    ),
  syncGoogleDriveFolder: (companyId: string, googleAccessToken?: string) =>
    request<{
      syncedAtUtc: string;
      scannedCount: number;
      unassignedCount: number;
      items: UnassignedDriveFileRecord[];
      overview: DocumentVaultOverviewDTO;
    }>(`/companies/${encodeURIComponent(companyId)}/document-vault/google_drive/sync`, {
      method: 'POST',
      headers: googleAccessToken ? { 'X-Google-Access-Token': googleAccessToken } : undefined,
      body: '{}',
    }),

  // Assets & Custody Module (Tasks A1–A8)
  publicAssetQr: async (token: string): Promise<PublicAssetQrDTO> => {
    const res = await fetchWithTarget(apiUrl(`/public/assets/qr/${encodeURIComponent(token)}`), { credentials: 'include' });
    const data = (await res.json().catch(() => ({}))) as PublicAssetQrDTO & { error?: string };
    if (!res.ok) {
      const err = new Error(data.error || 'Asset QR code unavailable') as ApiError;
      err.status = res.status;
      throw err;
    }
    return data;
  },
  getAssetsConfig: () =>
    request<{
      config: AssetConfigDTO;
      categories: AssetCategoryDTO[];
      locations: ProjectLocationDTO[];
      contractors: ContractorDTO[];
      canManageQrVisibility: boolean;
    }>('/assets/config'),
  updateAssetsConfig: (body: Partial<AssetConfigDTO>) =>
    request<{ config: AssetConfigDTO }>('/assets/config', { method: 'PUT', body: JSON.stringify(body) }),
  listAssetCategories: () => request<{ items: AssetCategoryDTO[] }>('/assets/categories'),
  createAssetCategory: (body: Partial<AssetCategoryDTO>) =>
    request<AssetCategoryDTO>('/assets/categories', { method: 'POST', body: JSON.stringify(body) }),
  updateAssetCategory: (id: string, body: Partial<AssetCategoryDTO>) =>
    request<AssetCategoryDTO>(`/assets/categories/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteAssetCategory: (id: string) =>
    request<void>(`/assets/categories/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listProjectLocations: (projectId?: string) =>
    request<{ items: ProjectLocationDTO[] }>(`/assets/locations${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),
  createProjectLocation: (body: Partial<ProjectLocationDTO>) =>
    request<ProjectLocationDTO>('/assets/locations', { method: 'POST', body: JSON.stringify(body) }),
  updateProjectLocation: (id: string, body: Partial<ProjectLocationDTO>) =>
    request<ProjectLocationDTO>(`/assets/locations/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteProjectLocation: (id: string) =>
    request<void>(`/assets/locations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listContractors: () => request<{ items: ContractorDTO[] }>('/assets/contractors'),
  createContractor: (body: Partial<ContractorDTO>) =>
    request<ContractorDTO>('/assets/contractors', { method: 'POST', body: JSON.stringify(body) }),
  updateContractor: (id: string, body: Partial<ContractorDTO>) =>
    request<ContractorDTO>(`/assets/contractors/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteContractor: (id: string) =>
    request<void>(`/assets/contractors/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  assetsDashboard: (params?: { projectId?: string; locationId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.projectId) qs.set('projectId', params.projectId);
    if (params?.locationId) qs.set('locationId', params.locationId);
    return request<AssetsDashboardDTO>(`/assets/dashboard${qs.toString() ? `?${qs.toString()}` : ''}`);
  },
  listAssets: (params?: {
    q?: string;
    status?: string;
    categoryKey?: string;
    assetClass?: string;
    projectId?: string;
    locationId?: string;
    warrantyTier?: string;
    missingBill?: boolean;
    missingOracle?: boolean;
    missingMandatory?: boolean;
    colTag?: string;
    colDescription?: string;
    colSerial?: string;
    colCategory?: string;
    colStatus?: string;
    colProject?: string;
    colCustodian?: string;
    colWarranty?: string;
    colValue?: string;
    colFlags?: string;
    warrantyFrom?: string;
    warrantyTo?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc' | 'none';
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v));
      }
    }
    return request<AssetsListResponseDTO>(`/assets${qs.toString() ? `?${qs.toString()}` : ''}`);
  },
  downloadAssetsCsv: async (params?: Record<string, string | boolean | undefined>) => {
    const qs = new URLSearchParams();
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v));
      }
    }
    const res = await fetchWithTarget(apiUrl(`/assets/export/csv${qs.toString() ? `?${qs.toString()}` : ''}`), {
      credentials: 'include',
      headers: activeCompanyHeader ? { 'X-Company-ID': activeCompanyHeader } : undefined,
    });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    return res.text();
  },
  assetImportTemplateUrl: () => apiUrl('/assets/import/template'),
  previewAssetImport: (csvText: string) =>
    request<{
      headers: string[];
      previewRows: Array<Record<string, unknown> & { rowNumber: number; errors: string[] }>;
      validCount: number;
      errorCount: number;
      globalError?: string;
    }>('/assets/import/preview', { method: 'POST', body: JSON.stringify({ csvText }) }),
  commitAssetImport: (csvText: string) =>
    request<{ importedCount: number; skippedCount: number; previewRows: unknown[] }>('/assets/import/commit', {
      method: 'POST',
      body: JSON.stringify({ csvText }),
    }),
  createAsset: (body: Record<string, unknown>) =>
    request<AssetDTO>('/assets', { method: 'POST', body: JSON.stringify(body) }),
  updateAsset: (id: string, body: Record<string, unknown>) =>
    request<AssetDTO>(`/assets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  disposeAsset: (id: string, reason: string) =>
    request<{ asset: AssetDTO }>(`/assets/${encodeURIComponent(id)}/dispose`, { method: 'POST', body: JSON.stringify({ reason }) }),
  deleteAsset: (id: string) =>
    request<void>(`/assets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  bulkAssetsAction: (body: { action: 'status' | 'dispose' | 'delete'; assetIds: string[]; status?: string; condition?: string; reason?: string }) =>
    request<{ updatedIds: string[]; blocked: Array<{ id: string; tag: string; reason: string }> }>('/assets/bulk', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getAssetDetail: (id: string) => request<AssetDetailResponseDTO>(`/assets/${encodeURIComponent(id)}`),
  regenerateAssetQr: (id: string) =>
    request<{ qrToken: string }>(`/assets/${encodeURIComponent(id)}/qr/regenerate`, { method: 'POST', body: '{}' }),
  toggleAssetQr: (id: string, qrDisabled: boolean) =>
    request<{ qrDisabled: boolean }>(`/assets/${encodeURIComponent(id)}/qr/toggle`, {
      method: 'PATCH',
      body: JSON.stringify({ qrDisabled }),
    }),
  addAssetService: (
    assetId: string,
    body: {
      serviceDate: string;
      serviceType: AssetServiceDTO['serviceType'];
      vendor?: string;
      invoiceNumber?: string;
      summary: string;
      notes?: string;
      laborCost: number;
      spareParts: AssetSparePartDTO[];
      attachmentDataBase64?: string;
      attachmentOriginalName?: string;
      attachmentMimeType?: string;
    },
  ) =>
    request<{ service: AssetServiceDTO; additionalCost: number; currentBookValue: number }>(
      `/assets/${encodeURIComponent(assetId)}/services`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  deleteAssetService: (assetId: string, serviceId: string) =>
    request<{ ok: boolean; additionalCost: number; currentBookValue: number }>(
      `/assets/${encodeURIComponent(assetId)}/services/${encodeURIComponent(serviceId)}`,
      { method: 'DELETE' },
    ),
  uploadAssetDocument: (
    assetId: string,
    body: { docType: AssetDocumentType; title?: string; originalName: string; mimeType: string; dataBase64: string },
  ) =>
    request<{ document: AssetDocumentDTO }>(`/assets/${encodeURIComponent(assetId)}/documents`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listAssetDocuments: (params?: { assetId?: string; docType?: string; projectId?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.assetId) qs.set('assetId', params.assetId);
    if (params?.docType) qs.set('docType', params.docType);
    if (params?.projectId) qs.set('projectId', params.projectId);
    if (params?.q) qs.set('q', params.q);
    return request<{ items: AssetDocumentDTO[] }>(`/assets/documents${qs.toString() ? `?${qs.toString()}` : ''}`);
  },
  deleteAssetDocument: (docId: string) =>
    request<void>(`/assets/documents/${encodeURIComponent(docId)}`, { method: 'DELETE' }),
  listHandoverCustodies: (params?: { tab?: 'active' | 'history'; projectId?: string; locationId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.tab) qs.set('tab', params.tab);
    if (params?.projectId) qs.set('projectId', params.projectId);
    if (params?.locationId) qs.set('locationId', params.locationId);
    return request<{
      items: AssetCustodyDTO[];
      employeeForms: import('../types/api').EmployeeHandoverFormDTO[];
      storeAssets: AssetDTO[];
      handoverTemplate: AssetConfigDTO['handoverTemplate'];
      canViewValue: boolean;
    }>(`/assets/handover${qs.toString() ? `?${qs.toString()}` : ''}`);
  },
  deployAssetsHandover: (body: {
    assetIds: string[];
    primaryEmployeeId: string;
    secondaryEmployeeId?: string;
    secondaryContractorId?: string;
    projectId: string;
    locationId?: string;
    deployDate?: string;
    accessories?: string;
    note?: string;
    remarks?: string;
    overrideIncomplete?: boolean;
    overrideReason?: string;
  }) => request<{ handoverNumber: string; custodies: AssetCustodyDTO[] }>('/assets/handover/deploy', { method: 'POST', body: JSON.stringify(body) }),
  transferCustodyPerson: (
    custodyId: string,
    body: {
      primaryEmployeeId: string;
      secondaryEmployeeId?: string;
      secondaryContractorId?: string;
      deployDate?: string;
      accessories?: string;
      note?: string;
      remarks?: string;
      reason?: string;
    },
  ) =>
    request<{ handoverNumber: string; custody: AssetCustodyDTO }>(
      `/assets/handover/${encodeURIComponent(custodyId)}/transfer-person`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  transferCustodyProject: (
    custodyId: string,
    body: { projectId: string; locationId?: string; primaryEmployeeId?: string; deployDate?: string; note?: string; reason?: string },
  ) =>
    request<{ handoverNumber: string; custody: AssetCustodyDTO }>(
      `/assets/handover/${encodeURIComponent(custodyId)}/transfer-project`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  returnCustodyAsset: (
    custodyId: string,
    body: { targetStatus?: string; returnCondition?: string; returnNote?: string },
  ) =>
    request<{ custody: AssetCustodyDTO }>(`/assets/handover/${encodeURIComponent(custodyId)}/return`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  uploadHandoverSignedCopy: (
    custodyId: string,
    body: { originalName: string; mimeType: string; dataBase64: string },
  ) =>
    request<{ document: AssetDocumentDTO; custody: AssetCustodyDTO }>(
      `/assets/handover/${encodeURIComponent(custodyId)}/signed-copy`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  listAuditCycles: () => request<{ items: AssetAuditCycleDTO[] }>('/assets/audit/cycles'),
  resetAuditCycle: (body: { name?: string; cadence: '1_month' | '3_months' | 'custom'; startDate?: string; endDate?: string }) =>
    request<{ archivedCycle: AssetAuditCycleDTO; activeCycle: AssetAuditCycleDTO }>('/assets/audit/cycles/reset', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listAuditEntries: (params?: { cycleId?: string; tab?: string; projectId?: string; locationId?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.cycleId) qs.set('cycleId', params.cycleId);
    if (params?.tab) qs.set('tab', params.tab);
    if (params?.projectId) qs.set('projectId', params.projectId);
    if (params?.locationId) qs.set('locationId', params.locationId);
    if (params?.q) qs.set('q', params.q);
    return request<{
      cycle: AssetAuditCycleDTO;
      cycles: AssetAuditCycleDTO[];
      stats: { total: number; verified: number; notFound: number; pending: number; missingBills: number; progressPct: number };
      items: AssetAuditEntryDTO[];
    }>(`/assets/audit/entries${qs.toString() ? `?${qs.toString()}` : ''}`);
  },
  scanAuditCode: (code: string) =>
    request<{ asset: Partial<AssetDTO> & { id: string; tag: string }; cycleId: string; entry?: AssetAuditEntryDTO }>(
      `/assets/audit/scan/${encodeURIComponent(code)}`,
    ),
  markAuditEntry: (
    assetId: string,
    body: { status: 'verified' | 'not_found' | 'pending'; scanMethod?: 'usb_scanner' | 'camera_qr' | 'manual'; verifiedCondition?: string; note?: string },
  ) =>
    request<{ entry: AssetAuditEntryDTO }>(`/assets/audit/entries/${encodeURIComponent(assetId)}/mark`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  downloadAuditCsv: async (cycleId?: string) => {
    const res = await fetchWithTarget(apiUrl(`/assets/audit/export${cycleId ? `?cycleId=${encodeURIComponent(cycleId)}` : ''}`), {
      credentials: 'include',
      headers: activeCompanyHeader ? { 'X-Company-ID': activeCompanyHeader } : undefined,
    });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    return res.text();
  },
  getValuationReport: (params?: { projectId?: string; locationId?: string; warrantyDays?: number }) => {
    const qs = new URLSearchParams();
    if (params?.projectId) qs.set('projectId', params.projectId);
    if (params?.locationId) qs.set('locationId', params.locationId);
    if (params?.warrantyDays) qs.set('warrantyDays', String(params.warrantyDays));
    return request<AssetValuationReportDTO>(`/assets/reports/valuation${qs.toString() ? `?${qs.toString()}` : ''}`);
  },
  downloadValuationCsv: async (params: { tab: string; projectId?: string; locationId?: string; warrantyDays?: number }) => {
    const qs = new URLSearchParams({ tab: params.tab });
    if (params.projectId) qs.set('projectId', params.projectId);
    if (params.locationId) qs.set('locationId', params.locationId);
    if (params.warrantyDays) qs.set('warrantyDays', String(params.warrantyDays));
    const res = await fetchWithTarget(apiUrl(`/assets/reports/valuation/export?${qs.toString()}`), {
      credentials: 'include',
      headers: activeCompanyHeader ? { 'X-Company-ID': activeCompanyHeader } : undefined,
    });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    return res.text();
  },
  listAssetSystemLog: (params?: {
    action?: string;
    assetId?: string;
    assetTag?: string;
    summary?: string;
    actorName?: string;
    dateFrom?: string;
    dateTo?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc' | 'none';
    q?: string;
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.action) qs.set('action', params.action);
    if (params?.assetId) qs.set('assetId', params.assetId);
    if (params?.assetTag) qs.set('assetTag', params.assetTag);
    if (params?.summary) qs.set('summary', params.summary);
    if (params?.actorName) qs.set('actorName', params.actorName);
    if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params?.dateTo) qs.set('dateTo', params.dateTo);
    if (params?.sortBy) qs.set('sortBy', params.sortBy);
    if (params?.sortDir) qs.set('sortDir', params.sortDir);
    if (params?.q) qs.set('q', params.q);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    return request<{ items: AssetActivityDTO[]; total: number; page: number; pageSize: number; actions?: string[] }>(
      `/assets/system-log${qs.toString() ? `?${qs.toString()}` : ''}`,
    );
  },
  downloadSystemLogCsv: async () => {
    const res = await fetchWithTarget(apiUrl('/assets/system-log/export'), {
      credentials: 'include',
      headers: activeCompanyHeader ? { 'X-Company-ID': activeCompanyHeader } : undefined,
    });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    return res.text();
  },
  listAssetRequests: () => request<{ items: AssetRequestDTO[] }>('/assets/requests'),
  createAssetRequest: (body: { categoryKey: string; description: string; justification?: string; projectId?: string }) =>
    request<AssetRequestDTO>('/assets/requests', { method: 'POST', body: JSON.stringify(body) }),
  reviewAssetRequest: (id: string, body: { status: AssetRequestDTO['status']; reviewNote?: string; assignedAssetId?: string; assignedAssetTag?: string }) =>
    request<AssetRequestDTO>(`/assets/requests/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),

  // Shared PDF fetch helper (Task C1)
  fetchPdfBlob: async (path: string): Promise<Blob> => {
    const url = apiUrl(path);
    const headers: Record<string, string> = {};
    if (activeCompanyHeader) headers['X-Company-ID'] = activeCompanyHeader;
    if (directWorkspaceMode) {
      headers['X-Direct-Workspace'] = '1';
      headers['X-Direct-Role'] = directWorkspaceRole;
    }
    const res = await fetchWithTarget(url, {
      credentials: 'include',
      headers,
    });
    if (!res.ok) {
      let msg = `Failed to load PDF (${res.status})`;
      try {
        const d = (await res.json()) as { error?: string };
        if (d.error) msg = d.error;
      } catch {
        // ignore non-json error body
      }
      throw new Error(msg);
    }
    return res.blob();
  },
  employeeHandoverPdfPath: (params: {
    employeeId?: string;
    handoverNumber?: string;
    orientation?: 'portrait' | 'landscape';
    save?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params.employeeId) qs.set('employeeId', params.employeeId);
    if (params.handoverNumber) qs.set('handoverNumber', params.handoverNumber);
    if (params.orientation) qs.set('orientation', params.orientation);
    if (params.save) qs.set('save', '1');
    return `/assets/handover/pdf?${qs.toString()}`;
  },
  valuationReportPdfPath: (params: {
    tab: string;
    projectId?: string;
    locationId?: string;
    warrantyDays?: number;
    orientation?: 'portrait' | 'landscape';
  }) => {
    const qs = new URLSearchParams({ tab: params.tab });
    if (params.projectId) qs.set('projectId', params.projectId);
    if (params.locationId) qs.set('locationId', params.locationId);
    if (params.warrantyDays) qs.set('warrantyDays', String(params.warrantyDays));
    if (params.orientation) qs.set('orientation', params.orientation);
    return `/assets/reports/valuation/pdf?${qs.toString()}`;
  },
  auditReportPdfPath: (params?: { cycleId?: string; orientation?: 'portrait' | 'landscape' }) => {
    const qs = new URLSearchParams();
    if (params?.cycleId) qs.set('cycleId', params.cycleId);
    if (params?.orientation) qs.set('orientation', params.orientation);
    return `/assets/audit/pdf${qs.toString() ? `?${qs.toString()}` : ''}`;
  },
  assetSystemLogPdfPath: () => '/assets/system-log/pdf',

  // My Space (Task C5)
  myAttendanceHistory: (yearMonth?: string) =>
    request<import('../types/api').MyAttendanceHistoryDTO>(
      `/my/attendance-history${yearMonth ? `?yearMonth=${encodeURIComponent(yearMonth)}` : ''}`,
    ),
  myAttendanceHistoryPdfPath: (yearMonth?: string) =>
    `/my/attendance-history/pdf${yearMonth ? `?yearMonth=${encodeURIComponent(yearMonth)}` : ''}`,
  myDocuments: () => request<import('../types/api').MyDocumentsOverviewDTO>('/my/documents'),
  uploadMyDocument: (body: {
    docType: string;
    originalName: string;
    mimeType: string;
    dataBase64: string;
  }) =>
    request<{ document: import('../types/api').MyDocumentEntryDTO }>('/my/documents', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  myProfile: () => request<import('../types/api').MyProfileDetailDTO>('/my/profile'),
  updateMyProfile: (body: Record<string, unknown>) =>
    request<import('../types/api').MyProfileDetailDTO>('/my/profile', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  submitMyProfile: (body: Record<string, unknown>) =>
    request<import('../types/api').MyProfileDetailDTO>('/my/profile/submit', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Attendance Report (Task C7)
  attendanceReport: (params: {
    mode: 'project' | 'department';
    yearMonth: string;
    workSiteIds?: string[];
    departments?: string[];
    q?: string;
    reportType?: 'attendance' | 'hourly';
    hourFormat?: 'decimal' | 'hhmm' | 'overtime';
    columns?: string[];
  }) => {
    const qs = new URLSearchParams({
      mode: params.mode,
      yearMonth: params.yearMonth,
    });
    if (params.workSiteIds?.length) qs.set('workSiteIds', params.workSiteIds.join(','));
    if (params.departments?.length) qs.set('departments', params.departments.join(','));
    if (params.q) qs.set('q', params.q);
    if (params.reportType) qs.set('reportType', params.reportType);
    if (params.hourFormat) qs.set('hourFormat', params.hourFormat);
    if (params.columns?.length) qs.set('columns', params.columns.join(','));
    return request<import('../types/api').AttendanceReportResponseDTO>(`/attendance/report?${qs.toString()}`);
  },
  attendanceReportPdfPath: (params: {
    mode: 'project' | 'department';
    yearMonth: string;
    workSiteIds?: string[];
    departments?: string[];
    q?: string;
    reportType?: 'attendance' | 'hourly';
    hourFormat?: 'decimal' | 'hhmm' | 'overtime';
    columns?: string[];
  }) => {
    const qs = new URLSearchParams({
      mode: params.mode,
      yearMonth: params.yearMonth,
    });
    if (params.workSiteIds?.length) qs.set('workSiteIds', params.workSiteIds.join(','));
    if (params.departments?.length) qs.set('departments', params.departments.join(','));
    if (params.q) qs.set('q', params.q);
    if (params.reportType) qs.set('reportType', params.reportType);
    if (params.hourFormat) qs.set('hourFormat', params.hourFormat);
    if (params.columns?.length) qs.set('columns', params.columns.join(','));
    return `/attendance/report/pdf?${qs.toString()}`;
  },
  downloadAttendanceReportExcel: async (params: {
    mode: 'project' | 'department';
    yearMonth: string;
    workSiteIds?: string[];
    departments?: string[];
    q?: string;
    reportType?: 'attendance' | 'hourly';
    hourFormat?: 'decimal' | 'hhmm' | 'overtime';
    columns?: string[];
  }): Promise<Blob> => {
    const qs = new URLSearchParams({
      mode: params.mode,
      yearMonth: params.yearMonth,
    });
    if (params.workSiteIds?.length) qs.set('workSiteIds', params.workSiteIds.join(','));
    if (params.departments?.length) qs.set('departments', params.departments.join(','));
    if (params.q) qs.set('q', params.q);
    if (params.reportType) qs.set('reportType', params.reportType);
    if (params.hourFormat) qs.set('hourFormat', params.hourFormat);
    if (params.columns?.length) qs.set('columns', params.columns.join(','));
    const res = await fetchWithTarget(apiUrl(`/attendance/report/excel?${qs.toString()}`), {
      credentials: 'include',
      headers: activeCompanyHeader ? { 'X-Company-ID': activeCompanyHeader } : undefined,
    });
    if (!res.ok) throw new Error(`Excel export failed (${res.status})`);
    return res.blob();
  },

  // Onboarding Dashboard (Task C8)
  onboardingDashboard: (workSiteId?: string) =>
    request<import('../types/api').OnboardingDashboardDTO>(
      `/onboarding/dashboard${workSiteId ? `?workSiteId=${encodeURIComponent(workSiteId)}` : ''}`,
    ),

  // TASK D5: Data Connections & MongoDB <-> PostgreSQL NDJSON Migration
  getDataConnections: () =>
    request<import('../types/api').DataConnectionsResponseDTO>('/system/data-connections'),
  getLiveConnectionsStatus: () =>
    request<import('../types/api').LiveConnectionsStatusDTO>('/system/data-connections/live-status'),
  refreshDataConnections: () =>
    request<{
      ok: boolean;
      liveStatus: import('../types/api').LiveConnectionsStatusDTO;
      activeAdapter: import('../types/api').DbAdapterKind;
      activeDatabase: string;
      activeSchema: string;
      schemaVersion?: string;
      config: import('../types/api').PublicServerConfigStatus | null;
      cacheStats: import('../types/api').CacheStatsDTO;
      circuitBreaker?: import('../types/api').RedisCircuitBreakerStateDTO;
    }>('/system/data-connections/refresh', {
      method: 'POST',
      body: '{}',
    }),
  diagnoseConnections: (full = true) =>
    request<import('../types/api').ConnectionsDiagnoseResponseDTO>(
      `/system/connections/diagnose?full=${full ? 'true' : 'false'}`,
    ),
  saveDataConnection: (
    service: 'database' | 'redis' | 'google_sheets',
    body: Record<string, unknown>,
  ) =>
    request<{
      ok: boolean;
      savedOnly?: boolean;
      pendingAdapter?: import('../types/api').DbAdapterKind;
      activeAdapter?: import('../types/api').DbAdapterKind;
      activeDatabase?: string;
      verification?: import('../types/api').SafeSwitchVerificationDTO;
      liveStatus?: import('../types/api').LiveConnectionsStatusDTO;
      config: import('../types/api').PublicServerConfigStatus;
      cacheStats?: import('../types/api').CacheStatsDTO;
    }>(`/system/data-connections/${service}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  verifyAndSwitchDatabase: (body: Record<string, unknown> = {}) =>
    request<{
      ok: boolean;
      activeAdapter: import('../types/api').DbAdapterKind;
      activeDatabase: string;
      activeSchema?: string;
      activeCompanyId?: string;
      verification: import('../types/api').SafeSwitchVerificationDTO;
      liveStatus?: import('../types/api').LiveConnectionsStatusDTO;
      config: import('../types/api').PublicServerConfigStatus;
      message: string;
    }>('/system/data-connections/database/verify-and-switch', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  switchBackDatabase: () =>
    request<{
      ok: boolean;
      activeAdapter: import('../types/api').DbAdapterKind;
      activeDatabase: string;
      activeSchema?: string;
      activeCompanyId?: string;
      switchedBackFrom?: import('../types/api').DbAdapterKind;
      liveStatus?: import('../types/api').LiveConnectionsStatusDTO;
      config: import('../types/api').PublicServerConfigStatus;
      message: string;
    }>('/system/data-connections/database/switch-back', {
      method: 'POST',
      body: '{}',
    }),
  testDataConnection: (
    service: 'database' | 'redis' | 'google_sheets',
    body: Record<string, unknown> = {},
  ) =>
    request<{
      ok: boolean;
      status: import('../types/api').ConnectionHealthState;
      latencyMs: number | null;
      testedAtUtc: string;
      message: string;
      errorType?: import('../types/api').ConnectionFailureType;
      advice?: string;
      serverVersion?: string;
      steps?: import('../types/api').ConnectionTestStepDTO[];
      liveStatus?: import('../types/api').LiveConnectionsStatusDTO;
      config: import('../types/api').PublicServerConfigStatus;
      cacheStats?: import('../types/api').CacheStatsDTO;
    }>(`/system/data-connections/${service}/test`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  clearDataConnection: (
    service: 'database' | 'redis' | 'google_sheets',
    adapter?: import('../types/api').DbAdapterKind,
  ) =>
    request<{
      ok: boolean;
      activeAdapter?: import('../types/api').DbAdapterKind;
      activeDatabase?: string;
      activeSchema?: string;
      liveStatus?: import('../types/api').LiveConnectionsStatusDTO;
      config: import('../types/api').PublicServerConfigStatus;
      cacheStats?: import('../types/api').CacheStatsDTO;
    }>(
      `/system/data-connections/${service}${adapter ? `?adapter=${encodeURIComponent(adapter)}` : ''}`,
      {
        method: 'DELETE',
      },
    ),
  dryRunDataMigration: (body: {
    direction: 'mongo_to_postgres' | 'postgres_to_mongo';
    useActiveAsSource?: boolean;
    companyId?: string;
  }) =>
    request<{
      direction: 'mongo_to_postgres' | 'postgres_to_mongo';
      report: import('../types/api').DataMigrationReport;
    }>('/system/data-connections/migrate/dry-run', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  executeDataMigration: (
    reauthToken: string,
    body: {
      direction: 'mongo_to_postgres' | 'postgres_to_mongo';
      companyId?: string;
    },
  ) =>
    request<{
      direction: 'mongo_to_postgres' | 'postgres_to_mongo';
      report: import('../types/api').DataMigrationReport;
    }>('/system/data-connections/migrate/execute', {
      method: 'POST',
      headers: { 'X-Reauth-Token': reauthToken },
      body: JSON.stringify(body),
    }),

  // TASK I1: DuckDB Embedded, Backups, ReportingStore & Performance Benchmark
  getDuckDbStatus: () =>
    request<import('../types/api').DuckDbDiagnosticsDTO>('/system/connections/duckdb/status'),
  testDuckDbConnection: (body?: {
    mode?: 'memory' | 'file';
    path?: string;
    memoryLimit?: string;
    threads?: number;
    tempDir?: string;
  }) =>
    request<{
      ok: boolean;
      latencyMs: number;
      message: string;
      available: boolean;
      serverVersion?: string;
      security?: import('../types/api').DuckDbDiagnosticsDTO['security'];
    }>('/system/connections/duckdb/test', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  saveDuckDbConfig: (body: {
    mode?: 'memory' | 'file';
    path?: string;
    memoryLimit?: string;
    threads?: number;
    tempDir?: string;
    backupEnabled?: boolean;
    useFastReportingStore?: boolean;
    reportingSyncIntervalSeconds?: number;
    reportingMaxStalenessSeconds?: number;
  }) =>
    request<{
      ok: boolean;
      message: string;
      duckdb: Record<string, unknown>;
    }>('/system/connections/duckdb', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  listDuckDbBackups: () =>
    request<{ items: import('../types/api').DuckDbBackupItemDTO[] }>('/system/connections/duckdb/backups'),
  createDuckDbBackup: () =>
    request<{
      backup: import('../types/api').DuckDbBackupItemDTO;
      prunedCount: number;
      rowCounts: Record<string, number>;
    }>('/system/connections/duckdb/backup', { method: 'POST' }),
  restoreDuckDbBackup: (backupId: string) =>
    request<{
      ok: boolean;
      restoredTables: number;
      restoredRows: number;
      exportedAtUtc: string;
      fileName: string;
    }>('/system/connections/duckdb/restore', {
      method: 'POST',
      body: JSON.stringify({ backupId }),
    }),
  getReportingStoreStatus: () =>
    request<import('../types/api').ReportingStoreStatusDTO>('/system/reporting-store/status'),
  rebuildReportingStore: (companyId?: string) =>
    request<{
      ok: boolean;
      status: import('../types/api').ReportingStoreStatusDTO;
    }>('/system/reporting-store/rebuild', {
      method: 'POST',
      body: JSON.stringify(companyId ? { companyId } : {}),
    }),
  runPerformanceBenchmark: (rowCount = 200_000) =>
    request<import('../types/api').PerformanceBenchmarkResultDTO>('/system/performance/benchmark', {
      method: 'POST',
      body: JSON.stringify({ rowCount }),
    }),

  // TASK D4: Mobile Emulator Portal Helpers
  getMobileEmulatorContext: (companyCode?: string) =>
    request<import('../types/api').MobileEmulatorContextDTO>(
      `/mobile/emulator/context${companyCode ? `?companyCode=${encodeURIComponent(companyCode)}` : ''}`,
    ),
  mobileEmulatorDemoLogin: (body: {
    companyCode?: string;
    userId: string;
    platform: 'android' | 'ios';
    deviceId?: string;
  }) =>
    request<import('../types/api').MobileEmulatorDemoLoginResponse>('/mobile/emulator/demo-login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // TASK E1 & E1b: Mobile App Packaging, Releases, Hosted Public URL & Download
  mobileAppInfo: () => request<import('../types/api').MobileAppInfoDTO>('/mobile/app-info'),
  mobileReleases: () => request<import('../types/api').MobileReleasesResponseDTO>('/mobile/releases'),
  uploadMobileRelease: async (
    file: File,
    version?: string,
    onProgress?: (percent: number) => void,
  ): Promise<{
    ok: boolean;
    release: import('../types/api').MobileReleaseRecordDTO;
    releases: import('../types/api').MobileReleaseRecordDTO[];
    storage: import('../types/api').MobileReleasesResponseDTO['storage'];
    packageInfo: import('../types/api').MobilePackageInfoDTO | null;
  }> => {
    const csrfTok = await ensureCsrf().catch(() => '');
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', apiUrl('/mobile/releases/upload'), true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', 'application/zip');
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
      if (version && version.trim()) {
        xhr.setRequestHeader('X-App-Version', version.trim());
      }
      if (csrfTok) {
        xhr.setRequestHeader('X-CSRF-Token', csrfTok);
      }
      if (activeCompanyHeader) {
        xhr.setRequestHeader('X-Company-ID', activeCompanyHeader);
      }
      if (directWorkspaceMode) {
        xhr.setRequestHeader('X-Direct-Workspace', '1');
        xhr.setRequestHeader('X-Direct-Role', directWorkspaceRole);
      }
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && onProgress) {
          onProgress(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
        }
      };
      xhr.onload = () => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(xhr.responseText || '{}') as Record<string, unknown>;
        } catch {
          // ignore
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(
            parsed as {
              ok: boolean;
              release: import('../types/api').MobileReleaseRecordDTO;
              releases: import('../types/api').MobileReleaseRecordDTO[];
              storage: import('../types/api').MobileReleasesResponseDTO['storage'];
              packageInfo: import('../types/api').MobilePackageInfoDTO | null;
            },
          );
          return;
        }
        const err = new Error(
          typeof parsed.error === 'string' ? parsed.error : `Upload failed (${xhr.status})`,
        ) as ApiError;
        err.code = typeof parsed.code === 'string' ? parsed.code : undefined;
        err.status = xhr.status;
        reject(err);
      };
      xhr.onerror = () => {
        reject(new Error('Network error while uploading the mobile release ZIP'));
      };
      xhr.send(file);
    });
  },
  makeCurrentMobileRelease: (releaseId: string) =>
    request<{
      ok: boolean;
      currentRelease: import('../types/api').MobileReleaseRecordDTO;
      releases: import('../types/api').MobileReleaseRecordDTO[];
      packageInfo: import('../types/api').MobilePackageInfoDTO | null;
    }>(`/mobile/releases/${encodeURIComponent(releaseId)}/make-current`, {
      method: 'POST',
      body: '{}',
    }),
  updateMobilePublicUrl: (publicAppUrl: string) =>
    request<{
      ok: boolean;
      publicAppUrl: string;
      packageInfo: import('../types/api').MobilePackageInfoDTO | null;
    }>('/mobile/public-url', {
      method: 'PUT',
      body: JSON.stringify({ publicAppUrl }),
    }),
  buildMobilePackage: (publicAppUrl?: string) =>
    request<{
      ok: boolean;
      publicAppUrl: string;
      downloadUrl: string;
      relativeDownloadUrl: string;
      packageReady?: boolean;
      packageInfo: import('../types/api').MobilePackageInfoDTO | null;
    }>('/mobile/package', {
      method: 'POST',
      body: JSON.stringify(publicAppUrl?.trim() ? { publicAppUrl: publicAppUrl.trim() } : {}),
    }),
  mobileDownloadUrl: () => apiUrl('/mobile/download'),

  // Management Presentation PDF export (with embedded Figtree & Newsreader fonts)
  downloadPresentationPdf: async (): Promise<Blob> => {
    const headers: Record<string, string> = {};
    if (activeCompanyHeader) headers['X-Company-ID'] = activeCompanyHeader;
    if (directWorkspaceMode) {
      headers['X-Direct-Workspace'] = '1';
      headers['X-Direct-Role'] = directWorkspaceRole;
    }
    const res = await fetchWithTarget(apiUrl('/presentation/pdf'), {
      credentials: 'include',
      headers,
    });
    if (!res.ok) {
      let msg = `Failed to export PDF (${res.status})`;
      try {
        const d = (await res.json()) as { error?: string };
        if (d.error) msg = d.error;
      } catch {
        // ignore non-JSON body
      }
      throw new Error(msg);
    }
    return res.blob();
  },
};
