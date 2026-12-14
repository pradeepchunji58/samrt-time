import { generateOpaqueToken, sha256Hex, uuidv7, verifyPassword } from '../crypto.ts';
import type { Company, DataStore, EmployeeRecord, PersistedSessionRecord, Role, ThemePreference, User } from '../store.ts';
import { normalizeCompanyCode, rolePermissions } from '../store.ts';
import type { RedisCallLog, ResilientCacheService } from './cache.ts';

export const GENERIC_LOGIN_ERROR = 'Invalid company code, identifier, or password';

export interface PasswordCredentials {
  companyCode?: string;
  identifier: string;
  password: string;
  nowMs?: number;
  preResolvedCompany?: Company | null;
}

export interface AuthStepTimings {
  companyLookupMs: number;
  userQueryMs: number;
  passwordCheckMs: number;
}

export interface AuthResult {
  ok: boolean;
  user?: User;
  company?: Company;
  code?: 'INVALID_CREDENTIALS' | 'LOCKED' | 'COMPANY_NOT_FOUND' | 'POLICY_DENIED' | 'TENANT_FORBIDDEN' | 'USER_INACTIVE';
  error?: string;
  retryAfterSeconds?: number;
  timings?: AuthStepTimings;
}

/**
 * AuthProvider defines the authentication abstraction.
 * Only PasswordAuthProvider is implemented (no JWT, OAuth, Google, or SSO).
 */
export interface AuthProvider {
  readonly name: 'password';
  authenticate(creds: PasswordCredentials): Promise<AuthResult>;
}

export const MOBILE_SESSION_IDLE_MS = 90 * 24 * 60 * 60 * 1000;
export const MOBILE_SESSION_ABSOLUTE_MS = 365 * 24 * 60 * 60 * 1000;

export interface ServerSession {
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

export interface PublicSessionDevice {
  id: string;
  sessionKind: 'web' | 'mobile';
  deviceLabel: string;
  deviceId?: string;
  platform?: string;
  appVersion?: string;
  hasPushToken: boolean;
  ipAddress: string;
  createdAtUtc: string;
  lastSeenAtUtc: string;
  idleExpiresAtUtc: string;
  absoluteExpiresAtUtc: string;
  current: boolean;
  revoked: boolean;
}

export class LockoutTracker {
  private readonly records = new Map<string, { failures: number; lockedUntilMs: number }>();
  private readonly maxFailures: number;
  private readonly lockoutMs: number;

  constructor(maxFailures = 5, lockoutMs = 15 * 60 * 1000) {
    this.maxFailures = maxFailures;
    this.lockoutMs = lockoutMs;
  }

  private key(companyId: string, identifier: string): string {
    return `${companyId}:${identifier.trim().toLowerCase()}`;
  }

  check(companyId: string, identifier: string, nowMs = Date.now()): { locked: boolean; retryAfterSeconds?: number } {
    const k = this.key(companyId, identifier);
    const rec = this.records.get(k);
    if (!rec) return { locked: false };
    if (rec.lockedUntilMs > nowMs) {
      return { locked: true, retryAfterSeconds: Math.ceil((rec.lockedUntilMs - nowMs) / 1000) };
    }
    if (rec.lockedUntilMs > 0 && rec.lockedUntilMs <= nowMs) {
      this.records.delete(k);
    }
    return { locked: false };
  }

  recordFailure(companyId: string, identifier: string, nowMs = Date.now()): { locked: boolean; failures: number; retryAfterSeconds?: number } {
    const k = this.key(companyId, identifier);
    const cur = this.records.get(k) ?? { failures: 0, lockedUntilMs: 0 };
    if (cur.lockedUntilMs > nowMs) {
      return { locked: true, failures: cur.failures, retryAfterSeconds: Math.ceil((cur.lockedUntilMs - nowMs) / 1000) };
    }
    const failures = cur.failures + 1;
    if (failures >= this.maxFailures) {
      const lockedUntilMs = nowMs + this.lockoutMs;
      this.records.set(k, { failures, lockedUntilMs });
      return { locked: true, failures, retryAfterSeconds: Math.ceil(this.lockoutMs / 1000) };
    }
    this.records.set(k, { failures, lockedUntilMs: 0 });
    return { locked: false, failures };
  }

  clear(companyId: string, identifier: string): void {
    this.records.delete(this.key(companyId, identifier));
  }
}

export function summarizeUserAgent(ua: string): string {
  const clean = (ua || '').trim();
  if (!clean) return 'Unknown browser';
  const browser = clean.includes('Edg/')
    ? 'Edge'
    : clean.includes('Chrome/')
      ? 'Chrome'
      : clean.includes('Firefox/')
        ? 'Firefox'
        : clean.includes('Safari/')
          ? 'Safari'
          : 'Client';
  const os = clean.includes('iPhone') || clean.includes('iPad')
    ? 'iOS'
    : clean.includes('Android')
      ? 'Android'
      : clean.includes('Mac OS')
        ? 'macOS'
        : clean.includes('Windows')
          ? 'Windows'
          : clean.includes('Linux')
            ? 'Linux'
            : 'Device';
  return `${browser} on ${os}`;
}

export class ServerSessionStore {
  private readonly byId = new Map<string, ServerSession>();
  private readonly idByTokenHash = new Map<string, string>();
  private readonly defaultIdleMs: number;
  private readonly defaultAbsoluteMs: number;
  private backing?: { cache: ResilientCacheService; getStore: () => DataStore };

  constructor(defaultIdleMs = 30 * 60 * 1000, defaultAbsoluteMs = 12 * 60 * 60 * 1000) {
    this.defaultIdleMs = defaultIdleMs;
    this.defaultAbsoluteMs = defaultAbsoluteMs;
  }

  setBackingStores(backing: { cache: ResilientCacheService; getStore: () => DataStore }): void {
    this.backing = backing;
  }

  createWorkspaceSession(params: {
    user: User;
    companyIdleMinutes?: number;
    userAgent: string;
    ipAddress: string;
    nowMs?: number;
  }): { rawToken: string; session: ServerSession } {
    const nowMs = params.nowMs ?? Date.now();
    const idleMs = Math.max(5, params.companyIdleMinutes || 30) * 60 * 1000;
    const rawToken = generateOpaqueToken(32);
    const tokenHash = sha256Hex(rawToken);
    const id = uuidv7();
    const session: ServerSession = {
      id,
      tokenHash,
      scope: 'workspace',
      sessionKind: 'web',
      userId: params.user.id,
      companyId: params.user.companyId,
      activeCompanyId: params.user.companyId,
      email: params.user.email,
      fullName: params.user.fullName,
      role: params.user.role,
      ...(Array.isArray(params.user.assignedProjectIds)
        ? { assignedProjectIds: [...params.user.assignedProjectIds] }
        : {}),
      permissions: rolePermissions(params.user.role),
      mustChangePassword: Boolean(params.user.mustChangePassword),
      themePreference: params.user.themePreference ?? 'system',
      languagePreference: params.user.languagePreference,
      deviceLabel: summarizeUserAgent(params.userAgent),
      userAgent: params.userAgent,
      ipAddress: params.ipAddress,
      createdAtMs: nowMs,
      lastSeenAtMs: nowMs,
      idleExpiresAtMs: nowMs + (idleMs || this.defaultIdleMs),
      absoluteExpiresAtMs: nowMs + this.defaultAbsoluteMs,
      revokedAtUtc: null,
    };
    this.byId.set(id, session);
    this.idByTokenHash.set(tokenHash, id);
    return { rawToken, session };
  }

  createMobileSession(params: {
    user: User;
    deviceId: string;
    deviceName?: string;
    platform?: string;
    appVersion?: string;
    pushToken?: string;
    userAgent: string;
    ipAddress: string;
    idleMs?: number;
    absoluteMs?: number;
    nowMs?: number;
  }): { rawToken: string; session: ServerSession } {
    const nowMs = params.nowMs ?? Date.now();
    const idleMs = Math.max(60 * 60 * 1000, params.idleMs ?? MOBILE_SESSION_IDLE_MS);
    const absoluteMs = Math.max(idleMs, params.absoluteMs ?? MOBILE_SESSION_ABSOLUTE_MS);
    const rawToken = generateOpaqueToken(32);
    const tokenHash = sha256Hex(rawToken);
    const id = uuidv7();
    const cleanDeviceId = (params.deviceId || '').trim() || `mobile-${id.slice(-8)}`;
    const cleanPlatform = (params.platform || '').trim();
    const cleanDeviceName = (params.deviceName || '').trim();
    const deviceLabel = cleanDeviceName
      ? cleanPlatform
        ? `${cleanDeviceName} (${cleanPlatform})`
        : cleanDeviceName
      : cleanPlatform
        ? `Mobile app on ${cleanPlatform}`
        : summarizeUserAgent(params.userAgent) || 'Mobile device';
    const session: ServerSession = {
      id,
      tokenHash,
      scope: 'workspace',
      sessionKind: 'mobile',
      userId: params.user.id,
      companyId: params.user.companyId,
      activeCompanyId: params.user.companyId,
      email: params.user.email,
      fullName: params.user.fullName,
      role: params.user.role,
      ...(Array.isArray(params.user.assignedProjectIds)
        ? { assignedProjectIds: [...params.user.assignedProjectIds] }
        : {}),
      permissions: rolePermissions(params.user.role),
      mustChangePassword: Boolean(params.user.mustChangePassword),
      themePreference: params.user.themePreference ?? 'system',
      languagePreference: params.user.languagePreference,
      deviceLabel,
      deviceId: cleanDeviceId,
      platform: cleanPlatform || undefined,
      appVersion: (params.appVersion || '').trim() || undefined,
      pushToken: (params.pushToken || '').trim() || undefined,
      userAgent: params.userAgent,
      ipAddress: params.ipAddress,
      createdAtMs: nowMs,
      lastSeenAtMs: nowMs,
      idleExpiresAtMs: nowMs + idleMs,
      absoluteExpiresAtMs: nowMs + absoluteMs,
      customIdleMs: idleMs,
      revokedAtUtc: null,
    };
    this.byId.set(id, session);
    this.idByTokenHash.set(tokenHash, id);
    return { rawToken, session };
  }

  createOnboardingSession(params: {
    invitationId: string;
    companyId: string;
    email: string;
    fullName: string;
    userAgent: string;
    ipAddress: string;
    nowMs?: number;
  }): { rawToken: string; session: ServerSession } {
    const nowMs = params.nowMs ?? Date.now();
    const rawToken = generateOpaqueToken(32);
    const tokenHash = sha256Hex(rawToken);
    const id = uuidv7();
    const session: ServerSession = {
      id,
      tokenHash,
      scope: 'onboarding',
      sessionKind: 'web',
      userId: `onboarding:${params.invitationId}`,
      companyId: params.companyId,
      activeCompanyId: params.companyId,
      invitationId: params.invitationId,
      email: params.email,
      fullName: params.fullName,
      role: 'Employee',
      permissions: ['onboarding:portal'],
      mustChangePassword: false,
      themePreference: 'system',
      deviceLabel: summarizeUserAgent(params.userAgent),
      userAgent: params.userAgent,
      ipAddress: params.ipAddress,
      createdAtMs: nowMs,
      lastSeenAtMs: nowMs,
      idleExpiresAtMs: nowMs + 60 * 60 * 1000,
      absoluteExpiresAtMs: nowMs + 4 * 60 * 60 * 1000,
      revokedAtUtc: null,
    };
    this.byId.set(id, session);
    this.idByTokenHash.set(tokenHash, id);
    return { rawToken, session };
  }

  validateAndTouch(
    rawToken: string,
    nowMs = Date.now(),
    idleMinutesOverride?: number,
  ): { ok: true; session: ServerSession } | { ok: false; reason: 'NOT_FOUND' | 'REVOKED' | 'IDLE_EXPIRED' | 'ABSOLUTE_EXPIRED' } {
    if (!rawToken) return { ok: false, reason: 'NOT_FOUND' };
    const tokenHash = sha256Hex(rawToken);
    const id = this.idByTokenHash.get(tokenHash);
    if (!id) return { ok: false, reason: 'NOT_FOUND' };
    const session = this.byId.get(id);
    if (!session) return { ok: false, reason: 'NOT_FOUND' };
    if (session.revokedAtUtc) return { ok: false, reason: 'REVOKED' };
    if (nowMs > session.absoluteExpiresAtMs) return { ok: false, reason: 'ABSOLUTE_EXPIRED' };
    if (nowMs > session.idleExpiresAtMs) return { ok: false, reason: 'IDLE_EXPIRED' };

    const idleMs =
      session.customIdleMs ??
      (idleMinutesOverride ? Math.max(5, idleMinutesOverride) * 60 * 1000 : this.defaultIdleMs);
    session.lastSeenAtMs = nowMs;
    session.idleExpiresAtMs = Math.min(session.absoluteExpiresAtMs, nowMs + idleMs);
    return { ok: true, session };
  }

  async persistSessionAsync(
    session: ServerSession,
  ): Promise<{ backend: 'redis' | 'database_fallback'; redisCall?: RedisCallLog }> {
    const ttlSeconds = Math.max(60, Math.ceil((session.absoluteExpiresAtMs - Date.now()) / 1000));
    let redisCall: RedisCallLog | undefined;
    let savedToRedis = false;

    if (this.backing?.cache?.isConfigured()) {
      const setRes = await this.backing.cache.setSession(session.tokenHash, session, ttlSeconds);
      savedToRedis = setRes.ok;
      redisCall = setRes.redisCall;
    }

    if (!savedToRedis) {
      const store = this.backing?.getStore();
      if (store?.saveSessionRecord) {
        const rec: PersistedSessionRecord = {
          id: session.id,
          tokenHash: session.tokenHash,
          scope: session.scope,
          sessionKind: session.sessionKind,
          userId: session.userId,
          companyId: session.companyId,
          activeCompanyId: session.activeCompanyId,
          invitationId: session.invitationId,
          email: session.email,
          fullName: session.fullName,
          role: session.role,
          projectScope: session.projectScope,
          assignedProjectIds: session.assignedProjectIds,
          permissions: session.permissions,
          mustChangePassword: session.mustChangePassword,
          themePreference: session.themePreference,
          languagePreference: session.languagePreference,
          deviceLabel: session.deviceLabel,
          deviceId: session.deviceId,
          platform: session.platform,
          appVersion: session.appVersion,
          pushToken: session.pushToken,
          userAgent: session.userAgent,
          ipAddress: session.ipAddress,
          createdAtMs: session.createdAtMs,
          lastSeenAtMs: session.lastSeenAtMs,
          idleExpiresAtMs: session.idleExpiresAtMs,
          absoluteExpiresAtMs: session.absoluteExpiresAtMs,
          customIdleMs: session.customIdleMs,
          revokedAtUtc: session.revokedAtUtc,
        };
        await store.saveSessionRecord(rec).catch(() => undefined);
      }
      return { backend: 'database_fallback', ...(redisCall ? { redisCall } : {}) };
    }

    return { backend: 'redis', ...(redisCall ? { redisCall } : {}) };
  }

  async validateAndTouchAsync(
    rawToken: string,
    nowMs = Date.now(),
    idleMinutesOverride?: number,
  ): Promise<{ ok: true; session: ServerSession } | { ok: false; reason: 'NOT_FOUND' | 'REVOKED' | 'IDLE_EXPIRED' | 'ABSOLUTE_EXPIRED' }> {
    if (!rawToken) return { ok: false, reason: 'NOT_FOUND' };
    const tokenHash = sha256Hex(rawToken);
    if (!this.idByTokenHash.has(tokenHash) && this.backing) {
      let hydrated: ServerSession | null = null;
      if (this.backing.cache.isConfigured()) {
        const res = await this.backing.cache.getSession<ServerSession>(tokenHash).catch(() => ({ value: null }));
        if (res.value && typeof res.value === 'object') {
          hydrated = res.value;
        }
      }
      if (!hydrated) {
        const store = this.backing.getStore();
        const dbRec = await store.getSessionRecordByTokenHash?.(tokenHash).catch(() => null);
        if (dbRec && dbRec.id && dbRec.tokenHash) {
          hydrated = { ...dbRec };
        }
      }
      if (hydrated && hydrated.id && hydrated.tokenHash) {
        this.byId.set(hydrated.id, hydrated);
        this.idByTokenHash.set(hydrated.tokenHash, hydrated.id);
      }
    }
    return this.validateAndTouch(rawToken, nowMs, idleMinutesOverride);
  }

  setMustChangePassword(userId: string, mustChange: boolean): void {
    for (const s of this.byId.values()) {
      if (s.userId === userId && !s.revokedAtUtc) {
        s.mustChangePassword = mustChange;
      }
    }
  }

  setThemePreference(userId: string, theme: ThemePreference): void {
    for (const s of this.byId.values()) {
      if (s.userId === userId && !s.revokedAtUtc) {
        s.themePreference = theme;
      }
    }
  }

  setLanguagePreference(userId: string, lang: 'en' | 'ar'): void {
    for (const s of this.byId.values()) {
      if (s.userId === userId && !s.revokedAtUtc) {
        s.languagePreference = lang;
      }
    }
  }

  setPushToken(sessionId: string, pushToken: string, platform?: string): boolean {
    const s = this.byId.get(sessionId);
    if (!s || s.revokedAtUtc) return false;
    s.pushToken = pushToken.trim();
    if (platform?.trim()) {
      s.platform = platform.trim();
    }
    return true;
  }

  setActiveCompany(sessionId: string, companyId: string): void {
    const s = this.byId.get(sessionId);
    if (s) {
      s.activeCompanyId = companyId;
      if (s.role === 'SuperAdmin') {
        s.companyId = companyId;
      }
    }
  }

  remapSessionContext(sessionId: string, next: { userId?: string; companyId: string; activeCompanyId?: string }): void {
    const s = this.byId.get(sessionId);
    if (!s) return;
    if (next.userId) s.userId = next.userId;
    s.companyId = next.companyId;
    s.activeCompanyId = next.activeCompanyId || next.companyId;
  }

  remapAllWorkspaceSessions(
    resolver: (s: ServerSession) => { userId?: string; companyId: string; activeCompanyId?: string } | 'revoke' | null,
  ): void {
    const nowIso = new Date().toISOString();
    for (const s of this.byId.values()) {
      if (s.scope !== 'workspace' || s.revokedAtUtc) continue;
      const decision = resolver(s);
      if (decision === 'revoke') {
        s.revokedAtUtc = nowIso;
      } else if (decision) {
        if (decision.userId) s.userId = decision.userId;
        s.companyId = decision.companyId;
        s.activeCompanyId = decision.activeCompanyId || decision.companyId;
      }
    }
  }

  revokeByRawToken(rawToken: string): void {
    if (!rawToken) return;
    const tokenHash = sha256Hex(rawToken);
    const id = this.idByTokenHash.get(tokenHash);
    if (id) {
      const s = this.byId.get(id);
      if (s && !s.revokedAtUtc) s.revokedAtUtc = new Date().toISOString();
    }
  }

  async revokeByRawTokenAsync(rawToken: string): Promise<void> {
    if (!rawToken) return;
    this.revokeByRawToken(rawToken);
    const tokenHash = sha256Hex(rawToken);
    if (this.backing) {
      await this.backing.cache.deleteSession(tokenHash).catch(() => false);
      await this.backing.getStore().revokeSessionRecordByTokenHash?.(tokenHash).catch(() => undefined);
    }
  }

  revokeSessionForUser(sessionId: string, userId: string): boolean {
    const s = this.byId.get(sessionId);
    if (!s || s.userId !== userId) return false;
    if (!s.revokedAtUtc) {
      s.revokedAtUtc = new Date().toISOString();
    }
    return true;
  }

  revokeOtherSessionsForUser(keepSessionId: string, userId: string): number {
    let count = 0;
    const nowIso = new Date().toISOString();
    for (const s of this.byId.values()) {
      if (s.userId === userId && s.id !== keepSessionId && !s.revokedAtUtc) {
        s.revokedAtUtc = nowIso;
        count += 1;
      }
    }
    return count;
  }

  revokeAllForUser(userId: string): void {
    const nowIso = new Date().toISOString();
    for (const s of this.byId.values()) {
      if (s.userId === userId && !s.revokedAtUtc) {
        s.revokedAtUtc = nowIso;
      }
    }
  }

  revokeSessionAsHR(companyId: string, targetUserId: string, sessionId: string): boolean {
    const s = this.byId.get(sessionId);
    if (!s || s.companyId !== companyId || s.userId !== targetUserId) return false;
    if (!s.revokedAtUtc) {
      s.revokedAtUtc = new Date().toISOString();
    }
    return true;
  }

  listDevicesForUser(userId: string, currentSessionId: string, companyIdFilter?: string): PublicSessionDevice[] {
    const list: PublicSessionDevice[] = [];
    for (const s of this.byId.values()) {
      if (s.userId !== userId || s.scope !== 'workspace') continue;
      if (companyIdFilter && s.companyId !== companyIdFilter) continue;
      list.push({
        id: s.id,
        sessionKind: s.sessionKind,
        deviceLabel: s.deviceLabel,
        ...(s.deviceId ? { deviceId: s.deviceId } : {}),
        ...(s.platform ? { platform: s.platform } : {}),
        ...(s.appVersion ? { appVersion: s.appVersion } : {}),
        hasPushToken: Boolean(s.pushToken),
        ipAddress: s.ipAddress,
        createdAtUtc: new Date(s.createdAtMs).toISOString(),
        lastSeenAtUtc: new Date(s.lastSeenAtMs).toISOString(),
        idleExpiresAtUtc: new Date(s.idleExpiresAtMs).toISOString(),
        absoluteExpiresAtUtc: new Date(s.absoluteExpiresAtMs).toISOString(),
        current: s.id === currentSessionId,
        revoked: Boolean(s.revokedAtUtc),
      });
    }
    return list.sort((a, b) => b.lastSeenAtUtc.localeCompare(a.lastSeenAtUtc));
  }
}

export class PasswordAuthProvider implements AuthProvider {
  readonly name = 'password' as const;
  private readonly getStore: () => DataStore;
  private readonly lockouts: LockoutTracker;

  constructor(getStore: () => DataStore, lockouts: LockoutTracker) {
    this.getStore = getStore;
    this.lockouts = lockouts;
  }

  async authenticate(creds: PasswordCredentials): Promise<AuthResult> {
    const nowMs = creds.nowMs ?? Date.now();
    const store = this.getStore();
    const rawIdentifier = (creds.identifier || '').trim();
    const rawCompanyCode = (creds.companyCode || '').trim();

    if (!rawCompanyCode || !rawIdentifier || typeof creds.password !== 'string' || !creds.password) {
      return {
        ok: false,
        code: 'INVALID_CREDENTIALS',
        error: GENERIC_LOGIN_ERROR,
        timings: { companyLookupMs: 0, userQueryMs: 0, passwordCheckMs: 0 },
      };
    }

    const tCompany0 = performance.now();
    let targetCompany = creds.preResolvedCompany ?? null;
    if (!targetCompany) {
      const normCode = normalizeCompanyCode(rawCompanyCode);
      targetCompany =
        (await store.findCompanyByCode(normCode)) ??
        (await store.findCompanyBySlug(rawCompanyCode.toLowerCase())) ??
        (await store.getCompanyById(rawCompanyCode));
    }
    const companyLookupMs = Math.round(performance.now() - tCompany0);

    if (!targetCompany) {
      return {
        ok: false,
        code: 'INVALID_CREDENTIALS',
        error: GENERIC_LOGIN_ERROR,
        timings: { companyLookupMs, userQueryMs: 0, passwordCheckMs: 0 },
      };
    }

    const lockoutScope = targetCompany.id;
    const lockState = this.lockouts.check(lockoutScope, rawIdentifier, nowMs);
    if (lockState.locked) {
      return {
        ok: false,
        code: 'LOCKED',
        error: `Account temporarily locked after too many failed attempts. Retry in ${lockState.retryAfterSeconds}s.`,
        retryAfterSeconds: lockState.retryAfterSeconds,
        timings: { companyLookupMs, userQueryMs: 0, passwordCheckMs: 0 },
      };
    }

    const looksLikeEmail = rawIdentifier.includes('@');
    const tUser0 = performance.now();
    const user = await store.findUserByCompanyIdentifier(targetCompany.id, rawIdentifier);
    const userQueryMs = Math.round(performance.now() - tUser0);

    const tPwd0 = performance.now();
    const passwordMatches =
      Boolean(user && user.companyId === targetCompany.id && verifyPassword(creds.password, user.passwordHash));
    const passwordCheckMs = Math.round(performance.now() - tPwd0);
    const timings: AuthStepTimings = { companyLookupMs, userQueryMs, passwordCheckMs };

    if (!user || user.companyId !== targetCompany.id || !passwordMatches) {
      const fail = this.lockouts.recordFailure(lockoutScope, rawIdentifier, nowMs);
      if (fail.locked) {
        return {
          ok: false,
          code: 'LOCKED',
          error: `Account temporarily locked after too many failed attempts. Retry in ${fail.retryAfterSeconds}s.`,
          retryAfterSeconds: fail.retryAfterSeconds,
          timings,
        };
      }
      return { ok: false, code: 'INVALID_CREDENTIALS', error: GENERIC_LOGIN_ERROR, timings };
    }

    if (!user.active) {
      return { ok: false, code: 'INVALID_CREDENTIALS', error: GENERIC_LOGIN_ERROR, timings };
    }

    if (targetCompany.signInPolicy) {
      if (looksLikeEmail && !targetCompany.signInPolicy.allowEmail) {
        return {
          ok: false,
          code: 'POLICY_DENIED',
          error: 'Email sign-in is disabled by company policy; sign in with Employee ID',
          timings,
        };
      }
      if (!looksLikeEmail && !targetCompany.signInPolicy.allowEmployeeId) {
        return {
          ok: false,
          code: 'POLICY_DENIED',
          error: 'Employee ID sign-in is disabled by company policy; sign in with Email',
          timings,
        };
      }
    }

    this.lockouts.clear(lockoutScope, rawIdentifier);
    return { ok: true, user, company: targetCompany, timings };
  }
}

export function getAllowedProjectIds(
  principal: { userId: string; role: Role; projectScope?: 'all' | 'assigned'; assignedProjectIds?: string[] },
  employees: EmployeeRecord[],
): Set<string> | null {
  if (
    principal.role === 'SuperAdmin' ||
    principal.role === 'CompanyAdmin' ||
    principal.role === 'HR' ||
    principal.role === 'AssetManager' ||
    principal.role === 'Auditor' ||
    principal.projectScope === 'all'
  ) {
    return null; // unrestricted within company (includes unassigned workSiteId '')
  }
  const emp = employees.find((e) => e.userId === principal.userId);
  if (
    principal.role === 'ProjectAdmin' ||
    principal.role === 'ProjectManager' ||
    principal.role === 'ProjectITAdmin' ||
    principal.role === 'StoreKeeper' ||
    principal.role === 'DepartmentHead' ||
    principal.projectScope === 'assigned'
  ) {
    if (Array.isArray(principal.assignedProjectIds) && principal.assignedProjectIds.length > 0) {
      return new Set(principal.assignedProjectIds);
    }
    if (emp && Array.isArray(emp.assignedProjectIds) && emp.assignedProjectIds.length > 0) {
      return new Set(emp.assignedProjectIds);
    }
    if (emp?.workSiteId) {
      return new Set([emp.workSiteId]);
    }
    if (emp && !emp.workSiteId) {
      // Unassigned employee in a company with no default project yet
      return new Set(['']);
    }
    // Synthetic header test harness with no employee record and no x-test-projects header
    return principal.role === 'ProjectManager' ? new Set<string>() : null;
  }
  if (principal.role === 'Manager') {
    if (Array.isArray(principal.assignedProjectIds) && principal.assignedProjectIds.length > 0) {
      return new Set(principal.assignedProjectIds);
    }
    if (emp && Array.isArray(emp.assignedProjectIds) && emp.assignedProjectIds.length > 0) {
      return new Set(emp.assignedProjectIds);
    }
    return null;
  }
  // Employee / User
  if (emp?.workSiteId) {
    return new Set([emp.workSiteId]);
  }
  return new Set<string>(['']);
}

export function getVisibleTeamUserIds(
  principal: {
    userId: string;
    role: Role;
    assignedProjectIds?: string[];
    departmentScope?: 'all' | 'assigned' | 'specific';
    allowedDepartments?: string[];
  },
  employees: EmployeeRecord[],
): Set<string> | null {
  const empRecord = employees.find((e) => e.userId === principal.userId);
  const deptAllowed = (target: EmployeeRecord): boolean => {
    if (!principal.departmentScope || principal.departmentScope === 'all') return true;
    const tDept = (target.department || '').trim().toLowerCase();
    if (principal.departmentScope === 'specific') {
      const list = new Set((principal.allowedDepartments || []).map((d) => d.trim().toLowerCase()).filter(Boolean));
      return list.size === 0 ? true : list.has(tDept);
    }
    // 'assigned' -> match actor's own department
    if (!empRecord?.department) return true;
    return tDept === empRecord.department.trim().toLowerCase();
  };

  if (
    principal.role === 'SuperAdmin' ||
    principal.role === 'CompanyAdmin' ||
    principal.role === 'HR'
  ) {
    if (principal.departmentScope && principal.departmentScope !== 'all') {
      const ids = new Set<string>([principal.userId]);
      for (const emp of employees) {
        if (deptAllowed(emp)) ids.add(emp.userId);
      }
      return ids;
    }
    return null; // unrestricted within company
  }
  if (principal.role === 'Employee') {
    return new Set([principal.userId]);
  }
  if (principal.role === 'ProjectAdmin' || principal.role === 'ProjectManager') {
    const allowedProjects = getAllowedProjectIds(principal, employees);
    if (!allowedProjects && (!principal.departmentScope || principal.departmentScope === 'all')) {
      return null;
    }
    const ids = new Set<string>([principal.userId]);
    for (const emp of employees) {
      const inProject =
        !allowedProjects ||
        allowedProjects.has(emp.workSiteId) ||
        (Array.isArray(emp.assignedProjectIds) && emp.assignedProjectIds.some((pid) => allowedProjects.has(pid)));
      if (inProject && deptAllowed(emp)) {
        ids.add(emp.userId);
      }
    }
    return ids;
  }
  // Manager sees self + direct reports (+ assigned projects if explicitly configured)
  const ids = new Set<string>([principal.userId]);
  const managerProjects =
    Array.isArray(principal.assignedProjectIds) && principal.assignedProjectIds.length > 0
      ? new Set(principal.assignedProjectIds)
      : empRecord && Array.isArray(empRecord.assignedProjectIds) && empRecord.assignedProjectIds.length > 0
        ? new Set(empRecord.assignedProjectIds)
        : null;
  for (const emp of employees) {
    if (emp.managerId === principal.userId) {
      if (deptAllowed(emp)) ids.add(emp.userId);
    } else if (managerProjects && managerProjects.has(emp.workSiteId) && deptAllowed(emp)) {
      ids.add(emp.userId);
    }
  }
  return ids;
}
