import type {
  AttendanceRecord,
  AuditEntry,
  Company,
  CompanyTemplate,
  DatabaseConfigInput,
  DatabaseConfigState,
  EmailSettings,
  EmployeeDTO,
  MenuEntry,
  ModuleDescriptor,
  PageResult,
  Principal,
  SetupStatus,
  ShiftConfig,
  SignInPolicy,
  TestResult,
  WizardDraftPayload,
  WorkSite,
} from '../types/api';

let accessToken: string | null = null;
let csrfToken: string | null = null;
let activeCompanyHeader: string | null = null;

export function setActiveCompanyHeader(companyId: string | null) {
  activeCompanyHeader = companyId;
}

export function clearAuthMemory() {
  accessToken = null;
}

async function ensureCsrf(): Promise<string> {
  if (csrfToken) return csrfToken;
  const res = await fetch('/api/v1/auth/csrf', { credentials: 'include' });
  const data = (await res.json()) as { csrfToken: string };
  csrfToken = data.csrfToken;
  return csrfToken;
}

async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }
  if (activeCompanyHeader) {
    headers.set('X-Company-ID', activeCompanyHeader);
  }
  const isSetupPublic = path.startsWith('/setup/');
  if (
    !['GET', 'HEAD', 'OPTIONS'].includes(method) &&
    !path.endsWith('/auth/login') &&
    !path.endsWith('/auth/bootstrap') &&
    !isSetupPublic
  ) {
    headers.set('X-CSRF-Token', await ensureCsrf());
  }

  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && retry && !path.startsWith('/auth/') && !isSetupPublic) {
    const refreshed = await tryRefresh();
    if (refreshed) {
      return request<T>(path, init, false);
    }
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((payload as { error?: string }).error || `Request failed (${res.status})`);
  }
  return payload as T;
}

export async function tryRefresh(): Promise<boolean> {
  try {
    const tok = await ensureCsrf();
    const res = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-CSRF-Token': tok },
    });
    if (!res.ok) {
      accessToken = null;
      return false;
    }
    const data = (await res.json()) as { accessToken: string };
    accessToken = data.accessToken;
    return true;
  } catch {
    accessToken = null;
    return false;
  }
}

export const api = {
  bootstrapStatus: () => request<{ needsBootstrap: boolean }>('/auth/bootstrap-status', {}, false),
  bootstrap: async (body: {
    fullName: string;
    email: string;
    password: string;
    companyName: string;
    seedSampleWorkspace: boolean;
  }) => {
    const res = await request<{ accessToken: string; csrfToken?: string; user: Principal }>(
      '/auth/bootstrap',
      { method: 'POST', body: JSON.stringify(body) },
      false,
    );
    accessToken = res.accessToken;
    if (res.csrfToken) csrfToken = res.csrfToken;
    return res.user;
  },
  // First-Run Setup Wizard endpoints (protected by X-Setup-Token)
  setupStatus: () => request<SetupStatus>('/setup/status', {}, false),
  verifySetupToken: (setupToken: string) =>
    request<{ valid: boolean }>(
      '/setup/verify-token',
      { method: 'POST', headers: { 'X-Setup-Token': setupToken }, body: JSON.stringify({ setupToken }) },
      false,
    ),
  getSetupDraft: (setupToken: string) =>
    request<WizardDraftPayload>('/setup/draft', { headers: { 'X-Setup-Token': setupToken } }, false),
  saveSetupDraft: (setupToken: string, draft: WizardDraftPayload) =>
    request<WizardDraftPayload>(
      '/setup/draft',
      { method: 'PUT', headers: { 'X-Setup-Token': setupToken }, body: JSON.stringify(draft) },
      false,
    ),
  testSetupDb: (setupToken: string, body: DatabaseConfigInput) =>
    request<TestResult>(
      '/setup/test-db',
      { method: 'POST', headers: { 'X-Setup-Token': setupToken }, body: JSON.stringify(body) },
      false,
    ),
  testSetupEmail: (setupToken: string, body: EmailSettings & { password?: string }) =>
    request<TestResult>(
      '/setup/test-email',
      { method: 'POST', headers: { 'X-Setup-Token': setupToken }, body: JSON.stringify(body) },
      false,
    ),
  applyFirstRunSetup: async (setupToken: string, draft: WizardDraftPayload) => {
    const res = await request<{ accessToken: string; csrfToken?: string; user: Principal; company: Company }>(
      '/setup/apply',
      { method: 'POST', headers: { 'X-Setup-Token': setupToken }, body: JSON.stringify(draft) },
      false,
    );
    accessToken = res.accessToken;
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

  login: async (identifier: string, password: string) => {
    const res = await request<{ accessToken: string; csrfToken?: string; user: Principal }>(
      '/auth/login',
      { method: 'POST', body: JSON.stringify({ identifier, email: identifier, password }) },
      false,
    );
    accessToken = res.accessToken;
    if (res.csrfToken) csrfToken = res.csrfToken;
    return res.user;
  },
  logout: async () => {
    await request<void>('/auth/logout', { method: 'POST' }, false).catch(() => undefined);
    accessToken = null;
  },
  me: () => request<{ user: Principal; menu: MenuEntry[] }>('/auth/me'),
  modules: () => request<{ items: ModuleDescriptor[] }>('/modules'),
  getDatabaseConfig: () => request<DatabaseConfigState>('/system/database'),
  testDatabaseConfig: (body: DatabaseConfigInput) =>
    request<TestResult>('/system/database/test', { method: 'POST', body: JSON.stringify(body) }),
  applyDatabaseConfig: (body: DatabaseConfigInput) =>
    request<DatabaseConfigState>('/system/database/apply', { method: 'POST', body: JSON.stringify(body) }),
  companies: () => request<{ items: Company[] }>('/companies'),
  createCompany: (body: { name: string; slug: string; defaultTimezone: string; weekendDays: string[]; retentionDays: number }) =>
    request<Company>('/companies', { method: 'POST', body: JSON.stringify(body) }),
  updateCompanySettings: (
    companyId: string,
    body: {
      name?: string;
      logoDataUrl?: string;
      defaultTimezone?: string;
      defaultLanguage?: 'en' | 'ar';
      weekendDays?: string[];
      retentionDays?: number;
      enabledModules?: string[];
      departments?: string[];
      defaultShift?: ShiftConfig;
      signInPolicy?: SignInPolicy;
      emailSettings?: EmailSettings;
    },
  ) => request<Company>(`/companies/${companyId}/settings`, { method: 'PATCH', body: JSON.stringify(body) }),
  exportCompanyTemplate: (companyId: string) => request<CompanyTemplate>(`/companies/${companyId}/template`),
  importCompanyTemplate: (companyId: string, template: CompanyTemplate) =>
    request<Company>(`/companies/${companyId}/template/import`, { method: 'POST', body: JSON.stringify(template) }),

  workSites: () => request<{ items: WorkSite[] }>('/worksites'),
  createWorkSite: (body: Omit<WorkSite, 'id' | 'companyId' | 'active'>) =>
    request<WorkSite>('/worksites', { method: 'POST', body: JSON.stringify(body) }),
  employees: (q = '') => request<{ items: EmployeeDTO[] }>(`/employees${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  createEmployee: (body: {
    fullName: string;
    email: string;
    employeeCode?: string;
    role: string;
    department: string;
    workSiteId: string;
    nationalId: string;
    mobile: string;
    consentAccepted: boolean;
    consentVersion: string;
    password?: string;
  }) => request<EmployeeDTO>('/employees', { method: 'POST', body: JSON.stringify(body) }),
  attendance: () => request<{ items: AttendanceRecord[] }>('/attendance'),
  checkIn: (body: {
    workSiteId: string;
    mode: 'office_geofence' | 'remote_no_biometric';
    latitude?: number;
    longitude?: number;
    remoteNote?: string;
  }) => request<AttendanceRecord>('/attendance/check-in', { method: 'POST', body: JSON.stringify(body) }),
  checkOut: () => request<AttendanceRecord>('/attendance/check-out', { method: 'POST', body: '{}' }),
  reviewAttendance: (recordId: string, approve: boolean) =>
    request<AttendanceRecord>(`/attendance/${recordId}/review`, { method: 'POST', body: JSON.stringify({ approve }) }),
  auditLogs: (params?: { cursor?: string; limit?: number; action?: string }) => {
    const qs = new URLSearchParams();
    if (params?.cursor) qs.set('cursor', params.cursor);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.action) qs.set('action', params.action);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<PageResult<AuditEntry>>(`/audit${suffix}`);
  },
  helloList: () => request<{ module: string; items: { id: string; message: string; createdBy: string; createdAtUtc: string }[] }>('/hello'),
  helloPing: (message: string) =>
    request<{ id: string; message: string; createdBy: string; createdAtUtc: string }>('/hello/ping', {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
};
