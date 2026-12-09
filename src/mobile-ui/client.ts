import type {
  MobileApiCallLog,
  MobileAppealsDTO,
  MobileCalendarDTO,
  MobileDocumentsDTO,
  MobileHomeDTO,
  MobileLang,
  MobileMeDTO,
  MobileNotificationsDTO,
  MobilePlatform,
  MobileProfileDTO,
  MobilePunchPrecheckDTO,
  MobilePunchResponseDTO,
  MobileSessionState,
} from './types';

export interface MobileClientOptions {
  baseUrl: string;
  token?: string;
  online: boolean;
  onLog?: (entry: MobileApiCallLog) => void;
}

export class MobileClientError extends Error {
  status: number;
  code?: string;
  data?: unknown;
  constructor(message: string, status: number, code?: string, data?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

function buildCurlCommand(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown,
): string {
  const parts = [`curl -X ${method} '${url}'`];
  for (const [k, v] of Object.entries(headers)) {
    const safeVal = k.toLowerCase() === 'authorization' ? 'Bearer <TOKEN>' : v;
    parts.push(`  -H '${k}: ${safeVal}'`);
  }
  if (body !== undefined && method !== 'GET') {
    const raw = JSON.stringify(body).replace(/'/g, "'\\''");
    parts.push(`  -d '${raw}'`);
  }
  return parts.join(' \\\n');
}

export class MobileApiClient {
  private baseUrl: string;
  private token?: string;
  private online: boolean;
  private onLog?: (entry: MobileApiCallLog) => void;

  constructor(opts: MobileClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.token = opts.token;
    this.online = opts.online;
    this.onLog = opts.onLog;
  }

  private async request<T>(method: string, subPath: string, body?: unknown, skipAuth = false): Promise<T> {
    const normalizedPath = subPath.startsWith('/') ? subPath : `/${subPath}`;
    const fullUrl = `${this.baseUrl}/api/v1/mobile${normalizedPath}`;
    const headers: Record<string, string> = {
      'x-mobile-emulator': '1',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (!skipAuth && this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const curl = buildCurlCommand(method, fullUrl, headers, body);

    if (!this.online) {
      const offlineErr = { error: 'Simulated offline mode in emulator', code: 'OFFLINE_SIMULATED' };
      this.onLog?.({
        id,
        timestamp: new Date().toISOString(),
        method,
        path: `/api/v1/mobile${normalizedPath}`,
        url: fullUrl,
        status: 0,
        durationMs: 0,
        requestHeaders: headers,
        requestBody: body ?? null,
        responseBody: offlineErr,
        curl,
      });
      throw new MobileClientError(offlineErr.error, 0, offlineErr.code, offlineErr);
    }

    const res = await fetch(fullUrl, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const durationMs = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started),
    );
    const json = await res.json().catch(() => ({}));
    this.onLog?.({
      id,
      timestamp: new Date().toISOString(),
      method,
      path: `/api/v1/mobile${normalizedPath}`,
      url: fullUrl,
      status: res.status,
      durationMs,
      requestHeaders: headers,
      requestBody: body ?? null,
      responseBody: json,
      curl,
    });

    if (!res.ok) {
      const payload = json as { error?: string; code?: string };
      throw new MobileClientError(payload.error || `HTTP ${res.status}`, res.status, payload.code, json);
    }
    return json as T;
  }

  getConfig(companyCode: string) {
    return this.request<Record<string, unknown>>(
      'GET',
      `/config?companyCode=${encodeURIComponent(companyCode)}`,
      undefined,
      true,
    );
  }

  login(params: {
    companyCode: string;
    employeeId: string;
    password: string;
    platform: MobilePlatform;
  }) {
    return this.request<MobileSessionState>(
      'POST',
      '/auth/login',
      {
        companyCode: params.companyCode,
        employeeId: params.employeeId,
        password: params.password,
        deviceId: `emulator-${params.platform}-${params.employeeId}`,
        deviceName: params.platform === 'ios' ? 'Mobile Emulator (iOS)' : 'Mobile Emulator (Android)',
        platform: params.platform,
        appVersion: 'emulator-1.0.0',
      },
      true,
    );
  }

  logout() {
    return this.request<{ ok: boolean }>('POST', '/auth/logout', {});
  }

  me() {
    return this.request<MobileMeDTO>('GET', '/me');
  }

  setLanguage(language: MobileLang) {
    return this.request<{ ok: boolean; languagePreference: MobileLang }>('PUT', '/me/language', { language });
  }

  home() {
    return this.request<MobileHomeDTO>('GET', '/home');
  }

  calendar(month: string) {
    return this.request<MobileCalendarDTO>('GET', `/calendar?month=${encodeURIComponent(month)}`);
  }

  zones() {
    return this.request<{ workSite: Record<string, unknown> | null; zones: Array<Record<string, unknown>> }>('GET', '/zones');
  }

  precheckPunch(params: { latitude: number; longitude: number; accuracy: number; workSiteId?: string }) {
    return this.request<MobilePunchPrecheckDTO>('POST', '/punch/precheck', params);
  }

  submitPunch(params: {
    type: 'check-in' | 'check-out';
    latitude: number;
    longitude: number;
    accuracy: number;
    mockedLocation: boolean;
    deviceId: string;
    reason?: string;
    earlyCheckoutReason?: string;
    fieldActivityCategory?: string;
    fieldActivityComment?: string;
  }) {
    return this.request<MobilePunchResponseDTO>('POST', '/punch', {
      ...params,
      isEmulator: true,
      idempotencyKey: `emu-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    });
  }

  documents() {
    return this.request<MobileDocumentsDTO>('GET', '/documents');
  }

  uploadDocument(params: { kind: string; originalName: string; mimeType: string; dataBase64: string }) {
    return this.request<Record<string, unknown>>('POST', '/profile/documents', params);
  }

  profile() {
    return this.request<MobileProfileDTO>('GET', '/profile');
  }

  updateProfile(body: Record<string, unknown>) {
    return this.request<MobileProfileDTO>('PUT', '/profile', body);
  }

  appeals() {
    return this.request<MobileAppealsDTO>('GET', '/appeals');
  }

  submitAppeal(body: {
    workDateLocal: string;
    claimedCheckInLocal: string;
    claimedCheckOutLocal: string;
    reasonCode: string;
    reasonNote?: string;
  }) {
    return this.request<Record<string, unknown>>('POST', '/appeals', body);
  }

  notifications() {
    return this.request<MobileNotificationsDTO>('GET', '/notifications');
  }

  markNotificationsRead(all = true, ids?: string[]) {
    return this.request<{ markedCount: number; unreadCount: number }>('POST', '/notifications/read', {
      all,
      ...(ids ? { notificationIds: ids } : {}),
    });
  }
}
