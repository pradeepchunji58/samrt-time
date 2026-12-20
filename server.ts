import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import express from 'express';
import { MongoClient } from 'mongodb';
import mysql, { type RowDataPacket } from 'mysql2/promise';
import {
  composePublicAppUrl,
  getBasePrefix,
  normalizeBasePath,
  normalizeOriginOrUrl,
} from './shared/base-path.ts';
import {
  applyBasePathToIndexHtml,
  buildServiceWorkerScript,
  buildWebManifest,
} from './shared/pwa-assets.ts';
import {
  FieldCipher,
  hashPassword,
  uuidv7,
  verifyPassword,
} from './server/crypto.ts';
import { createAppContext, seedModuleSampleData, type AppContext } from './server/app-context.ts';
import {
  classifyConnectionError,
  sanitizeConnectionMessage,
  withTimeout,
  type ConnectionFailureType,
  type ConnectionTestStep,
  type RedisCallLog,
} from './server/modules/cache.ts';
import {
  GENERIC_LOGIN_ERROR,
  getAllowedProjectIds,
  getVisibleTeamUserIds,
  LockoutTracker,
  PasswordAuthProvider,
} from './server/modules/identity.ts';
import { isPendingOnboardingLogin } from './server/modules/onboarding.ts';
import { PHOTO_CONSENT_LINE } from './server/modules/photo-pipeline.ts';
import {
  createModulesRouter,
  type RequestWithAuth,
} from './server/routes/modules-router.ts';
import { createMobileRouter } from './server/routes/mobile-router.ts';
import { createCompanyRouter } from './server/routes/company-router.ts';
import { createWorkSiteRouter } from './server/routes/worksite-router.ts';
import { createSystemRouter, type SafeSwitchVerification } from './server/routes/system-router.ts';
import { createAssetsRouter } from './server/routes/assets-router.ts';
import { createPresentationRouter } from './server/routes/presentation-router.ts';
import { resolveEffectiveRbac, syncRolesAndMatrixWithCatalog } from './server/modules/rbac.ts';
import {
  classifyLoginMaintenanceCode,
  createUnreachableDataStore,
  executeUnifiedMigrationLifecycle,
  inspectNonSqlStoreSchema,
  isMissingSchemaOrTableError,
  performVerifyAndSwitchDatabase,
  seedSafeBaseData,
  type SchemaDiffReport,
} from './server/modules/db-lifecycle.ts';
import { evaluateStartupGate } from './server/modules/migrations.ts';
import { getBuildMetadata, getCodeVersion } from './server/version.ts';
import { MongoStore } from './server/mongo-store.ts';
import { MysqlStore } from './server/mysql-store.ts';
import { PostgresStore, testPostgresConnection } from './server/postgres-store.ts';
import { createDefaultLocalStore, DuckDbStore } from './server/duckdb-store.ts';
import { createDuckDbVaultBackup } from './server/modules/duckdb-backup.ts';
import {
  isBlockedExternalHost,
  loadOrCreateServerKey,
  maskConnectionUri,
  ServerConfigStore,
  SetupTokenManager,
  type DbAdapterKind,
} from './server/server-config.ts';
import { StaticTenantResolver } from './server/tenant-resolver.ts';
import {
  ALL_DEFAULT_MODULES,
  DEFAULT_APP_NAME,
  DEFAULT_WORK_SITE_LABEL,
  defaultCompanyPolicies,
  DEMO_COMPANY_CODE,
  ensureDefaultAdminSeed,
  filterMenuForPrincipal,
  isValidCompanyCode,
  MemoryStore,
  normalizeCompanyCode,
  REGISTERED_MODULES,
  resetDemoCompany,
  rolePermissions,
  sanitizeCompanyForClient,
  seedBootstrapFromEnv,
  seedInitialCompaniesAndData,
  type Company,
  type DataStore,
  type Role,
  type ThemePreference,
  type User,
  type WizardDraftPayload,
} from './server/store.ts';

function readCliArg(flag: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const cur = args[i];
    if (cur === flag && i + 1 < args.length) return args[i + 1];
    if (cur.startsWith(`${flag}=`)) return cur.slice(flag.length + 1);
  }
  return undefined;
}

const IS_PROD = process.env.NODE_ENV === 'production';
const CLI_PORT = Number(readCliArg('--port'));
const ENV_PORT = Number(process.env.PORT);
const DEFAULT_DEV_PORT = Number(process.env.DEFAULT_APP_PORT || 3000);
const PORT =
  Number.isInteger(CLI_PORT) && CLI_PORT > 0 && CLI_PORT <= 65535
    ? CLI_PORT
    : !IS_PROD && process.env.NGINX_PORT && String(ENV_PORT) === String(process.env.NGINX_PORT)
      ? DEFAULT_DEV_PORT
      : Number.isInteger(ENV_PORT) && ENV_PORT > 0 && ENV_PORT <= 65535
        ? ENV_PORT
        : DEFAULT_DEV_PORT;
const HOST = readCliArg('--host') || process.env.HOST || '0.0.0.0';

const RAW_ENC_KEY = process.env.ENCRYPTION_KEY || process.env.DATA_ENCRYPTION_KEY;
const DATA_ENC_KEY = loadOrCreateServerKey(RAW_ENC_KEY, '.smart-attendance.key');
const SEARCH_HASH_KEY = loadOrCreateServerKey(process.env.SEARCH_HASH_KEY || process.env.SESSION_SECRET, '.smart-attendance.hash.key');
const SESSION_SECRET_KEY =
  process.env.SESSION_SECRET?.trim() ||
  process.env.JWT_SECRET?.trim() ||
  DATA_ENC_KEY.toString('hex');
if (SESSION_SECRET_KEY && !process.env.SESSION_SECRET) {
  process.env.SESSION_SECRET = SESSION_SECRET_KEY;
}

const SESSION_COOKIE = 'sa_session_id';
const CSRF_COOKIE = 'sa_csrf_token';
const SESSION_COOKIE_MAX_AGE = 12 * 3600;
const SETUP_WIZARD_ENABLED = process.env.ENABLE_SETUP_WIZARD === 'true';
const DIRECT_WORKSPACE_ENABLED = process.env.REQUIRE_AUTH !== 'true';
const BASE_PATH = normalizeBasePath(process.env.BASE_PATH);
const BASE_PREFIX = getBasePrefix(BASE_PATH);
const COOKIE_PATH = normalizeBasePath(process.env.COOKIE_PATH || BASE_PATH);
const COOKIE_DOMAIN = (process.env.COOKIE_DOMAIN || '').trim();
const COOKIE_SAMESITE = (process.env.COOKIE_SAMESITE || '').trim().toLowerCase();
const ALLOWED_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => normalizeOriginOrUrl(s))
    .filter(Boolean),
);
const DEFAULT_COMPANY_CODE = (process.env.DEFAULT_COMPANY_CODE || '').trim().toUpperCase();

const cipher = new FieldCipher(DATA_ENC_KEY, SEARCH_HASH_KEY);
const serverCfg = new ServerConfigStore(process.env.SERVER_CONFIG_FILE || '.smart-attendance.config.enc.json', cipher);
const setupTokenMgr = new SetupTokenManager(process.env.SETUP_TOKEN);
const rateBuckets = new Map<string, { tokens: number; updatedAt: number }>();
const loginCompositeBuckets = new Map<string, { count: number; windowStartMs: number }>();

function checkCompositeLoginLimit(ip: string, companyCode: string, identifier: string, nowMs = Date.now()): boolean {
  const windowMs = 5 * 60 * 1000;
  const normCode = normalizeCompanyCode(companyCode) || '_';
  const normId = (identifier || '').trim().toLowerCase() || '_';
  const rules: Array<[string, number]> = [
    [`ip:${ip}`, 30],
    [`code:${normCode}`, 40],
    [`cid:${normCode}|${normId}`, 12],
    [`triple:${ip}|${normCode}|${normId}`, 10],
  ];
  for (const [key, maxCount] of rules) {
    const rec = loginCompositeBuckets.get(key);
    if (!rec || nowMs - rec.windowStartMs > windowMs) {
      loginCompositeBuckets.set(key, { count: 1, windowStartMs: nowMs });
    } else {
      rec.count += 1;
      if (rec.count > maxCount) {
        return false;
      }
    }
  }
  return true;
}

interface StoreRef {
  current: DataStore;
}

function asyncHandler(
  fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
): express.RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
  };
}

function rateLimit(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || 'unknown';
  const now = Date.now();
  const bucket = rateBuckets.get(ip) ?? { tokens: 80, updatedAt: now };
  const elapsedSec = (now - bucket.updatedAt) / 1000;
  bucket.tokens = Math.min(80, bucket.tokens + elapsedSec * 2);
  bucket.updatedAt = now;
  if (bucket.tokens < 1) {
    rateBuckets.set(ip, bucket);
    res.status(429).json({ error: 'Too many requests, retry shortly', code: 'RATE_LIMITED' });
    return;
  }
  bucket.tokens -= 1;
  rateBuckets.set(ip, bucket);
  next();
}

function parseCookies(req: express.Request): Record<string, string> {
  const raw = req.headers.cookie;
  if (!raw) return {};
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function isHttpsRequest(req: express.Request): boolean {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',').some((p) => p.trim().toLowerCase() === 'https')) {
    return true;
  }
  const scheme = req.headers['x-forwarded-scheme'];
  if (typeof scheme === 'string' && scheme.trim().toLowerCase() === 'https') {
    return true;
  }
  if (String(req.headers['x-forwarded-ssl'] || '').trim().toLowerCase() === 'on') {
    return true;
  }
  const forwarded = req.headers['forwarded'];
  if (typeof forwarded === 'string' && /\bproto=https\b/i.test(forwarded)) {
    return true;
  }
  const origin = req.headers['origin'];
  if (typeof origin === 'string' && origin.trim().toLowerCase().startsWith('https://')) {
    return true;
  }
  const referer = req.headers['referer'];
  if (typeof referer === 'string' && referer.trim().toLowerCase().startsWith('https://')) {
    return true;
  }
  const host = String(req.headers['x-forwarded-host'] || req.headers['host'] || '').toLowerCase();
  if (host.includes('.run.app')) {
    return true;
  }
  return false;
}

function buildCookieAttributes(
  req: express.Request,
  name: string,
  value: string,
  maxAgeSeconds: number,
  httpOnly: boolean,
): string[] {
  const secure = isHttpsRequest(req);
  const clearing = maxAgeSeconds <= 0;
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${COOKIE_PATH}`,
  ];
  if (COOKIE_DOMAIN) {
    attrs.push(`Domain=${COOKIE_DOMAIN}`);
  }
  if (httpOnly) {
    attrs.push('HttpOnly');
  }
  attrs.push(`Max-Age=${clearing ? 0 : maxAgeSeconds}`);
  if (clearing) {
    attrs.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  }
  const useLax = COOKIE_SAMESITE === 'lax' || (Boolean(COOKIE_DOMAIN) && COOKIE_SAMESITE !== 'none') || !secure;
  if (secure) {
    attrs.push('Secure');
  }
  if (useLax) {
    attrs.push('SameSite=Lax');
  } else {
    attrs.push('SameSite=None', 'Partitioned');
  }
  return attrs;
}

function setSessionCookie(req: express.Request, res: express.Response, value: string, maxAgeSeconds: number): void {
  res.append('Set-Cookie', buildCookieAttributes(req, SESSION_COOKIE, value, maxAgeSeconds, true).join('; '));
}

function setCsrfCookie(
  req: express.Request,
  res: express.Response,
  value: string,
  maxAgeSeconds = 43200,
): void {
  res.append('Set-Cookie', buildCookieAttributes(req, CSRF_COOKIE, value, maxAgeSeconds, false).join('; '));
}

function verifyCsrf(req: express.Request, res: express.Response, next: express.NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    next();
    return;
  }
  if (
    req.path === '/auth/bootstrap' ||
    req.path === '/auth/login' ||
    req.path === '/auth/direct-workspace' ||
    req.path === '/activation/verify' ||
    req.path.startsWith('/setup/')
  ) {
    next();
    return;
  }
  const cookies = parseCookies(req);
  if (
    (req.path === '/mobile' || req.path.startsWith('/mobile/')) &&
    (req.path === '/mobile/auth/login' ||
      String(req.headers.authorization || '').trim().toLowerCase().startsWith('bearer ') ||
      !cookies[SESSION_COOKIE])
  ) {
    next();
    return;
  }
  if (DIRECT_WORKSPACE_ENABLED && !cookies[SESSION_COOKIE] && req.headers['x-direct-workspace'] === '1') {
    next();
    return;
  }
  const cookieTok = cookies[CSRF_COOKIE] || '';
  const headerTok = String(req.headers['x-csrf-token'] || '');
  if (!cookieTok || !headerTok || cookieTok.length !== headerTok.length) {
    res.status(403).json({ error: 'Missing or invalid CSRF token', code: 'CSRF_INVALID' });
    return;
  }
  if (!crypto.timingSafeEqual(Buffer.from(cookieTok), Buffer.from(headerTok))) {
    res.status(403).json({ error: 'Missing or invalid CSRF token', code: 'CSRF_INVALID' });
    return;
  }
  next();
}

function getClientMeta(req: express.Request): { userAgent: string; ipAddress: string } {
  const userAgent = String(req.headers['user-agent'] || '');
  const ipAddress = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || 'unknown';
  return { userAgent, ipAddress };
}

async function resolveDirectWorkspaceUser(store: DataStore, requestedRole?: string) {
  const roleKey = (requestedRole || 'SuperAdmin').trim();
  const candidates =
    roleKey === 'Employee'
      ? ['EMP-001', 'sara@demo.sa', 'ADMIN']
      : roleKey === 'Manager'
        ? ['MGR-001', 'faisal.mgr@demo.sa', 'ADMIN']
        : roleKey === 'ProjectAdmin'
          ? ['PJM-001', 'nadia.proj@demo.sa', 'ADMIN']
          : roleKey === 'ProjectManager'
            ? ['PMG-001', 'tarek.pm@demo.sa', 'ADMIN']
            : ['SYSADMIN', 'superadmin@workspace.local', 'ADMIN', 'admin@demo.sa'];
  for (const key of candidates) {
    const user = key.includes('@')
      ? await store.findUserByEmail(key)
      : await store.findUserByEmployeeCode(key);
    if (user && user.active) return user;
  }
  return null;
}

function createSessionMiddleware(
  storeRef: StoreRef,
  ctx: AppContext,
  allowedScope: 'workspace' | 'onboarding' | 'any',
): express.RequestHandler {
  return asyncHandler(async (req: RequestWithAuth, res, next) => {
    const resolveFallbackCompanyId = async (): Promise<string | null> => {
      const preferred =
        (await storeRef.current.findCompanyByCode(DEMO_COMPANY_CODE)) ??
        (await storeRef.current.findCompanyBySlug('demo'));
      if (preferred) return preferred.id;
      const all = await storeRef.current.listCompanies();
      return all[0]?.id ?? null;
    };

    const cookies = parseCookies(req);
    const rawTok = cookies[SESSION_COOKIE] || '';
    if (!rawTok) {
      if (DIRECT_WORKSPACE_ENABLED && allowedScope !== 'onboarding' && req.headers['x-direct-workspace'] === '1') {
        const directUser = await resolveDirectWorkspaceUser(
          storeRef.current,
          String(req.headers['x-direct-role'] || 'SuperAdmin'),
        );
        if (directUser) {
          let activeCompanyId = directUser.companyId;
          const requestedCid = String(req.headers['x-company-id'] || '').trim();
          if (requestedCid) {
            if (directUser.role !== 'SuperAdmin' && requestedCid !== directUser.companyId) {
              res.status(403).json({ error: 'Cross-company access denied', code: 'TENANT_FORBIDDEN' });
              return;
            }
            const company = await storeRef.current.getCompanyById(requestedCid);
            if (company) {
              activeCompanyId = requestedCid;
            } else if (directUser.role !== 'SuperAdmin') {
              res.status(404).json({ error: 'Company not found', code: 'COMPANY_NOT_FOUND' });
              return;
            }
            // For SuperAdmin with a stale X-Company-ID (e.g. after DB switch/restart), keep valid directUser.companyId
          }
          const principal: NonNullable<RequestWithAuth['principal']> = {
            sessionId: `direct:${directUser.id}`,
            scope: 'workspace',
            userId: directUser.id,
            companyId: directUser.companyId,
            activeCompanyId,
            email: directUser.email,
            fullName: directUser.fullName,
            role: directUser.role,
            assignedProjectIds: directUser.assignedProjectIds,
            permissions: rolePermissions(directUser.role),
            mustChangePassword: false,
          };
          await hydratePrincipalRbac(storeRef.current, principal);
          req.principal = principal;
          next();
          return;
        }
      }
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    const validation = await ctx.sessions.validateAndTouchAsync(rawTok);
    if (!validation.ok) {
      setSessionCookie(req, res, '', -1);
      res.status(401).json({ error: `Session invalid or expired (${validation.reason})`, code: validation.reason });
      return;
    }
    const sess = validation.session;
    if (allowedScope !== 'any' && sess.scope !== allowedScope) {
      res.status(403).json({
        error:
          sess.scope === 'onboarding'
            ? 'Restricted onboarding session cannot access workspace routes'
            : 'Invalid session scope for onboarding portal',
        code: 'ONBOARDING_SESSION_RESTRICTED',
      });
      return;
    }

    if (
      sess.scope === 'workspace' &&
      sess.mustChangePassword &&
      !['/auth/me', '/auth/logout', '/auth/change-password', '/auth/sessions'].some((allowed) => req.path.startsWith(allowed))
    ) {
      res.status(403).json({
        error: 'Temporary password must be changed before continuing',
        code: 'PASSWORD_CHANGE_REQUIRED',
      });
      return;
    }

    let activeCompanyId = sess.activeCompanyId || sess.companyId;
    let baseCompanyId = sess.companyId;
    if (sess.scope === 'workspace') {
      const existingBase = await storeRef.current.getCompanyById(baseCompanyId);
      if (!existingBase) {
        if (sess.role === 'SuperAdmin') {
          const fallbackCid = await resolveFallbackCompanyId();
          if (fallbackCid) {
            const matchedUser =
              (await storeRef.current.findUserByEmail(sess.email)) ??
              (await storeRef.current.findUserByEmployeeCode('ADMIN'));
            ctx.sessions.remapSessionContext(sess.id, {
              userId: matchedUser?.id,
              companyId: fallbackCid,
              activeCompanyId: fallbackCid,
            });
            baseCompanyId = fallbackCid;
            activeCompanyId = fallbackCid;
          }
        } else {
          setSessionCookie(req, res, '', -1);
          res.status(401).json({ error: 'Session company is no longer active; please sign in again', code: 'SESSION_STALE' });
          return;
        }
      }

      const requestedCid = String(req.headers['x-company-id'] || '').trim();
      if (requestedCid) {
        if (sess.role !== 'SuperAdmin' && requestedCid !== baseCompanyId) {
          res.status(403).json({ error: 'Cross-company access denied', code: 'TENANT_FORBIDDEN' });
          return;
        }
        const company = await storeRef.current.getCompanyById(requestedCid);
        if (company) {
          activeCompanyId = requestedCid;
          ctx.sessions.setActiveCompany(sess.id, activeCompanyId);
        } else if (sess.role === 'SuperAdmin') {
          // Stale X-Company-ID (e.g. after switching DB engine or restart): gracefully snap to active store's valid company
          activeCompanyId = baseCompanyId;
          ctx.sessions.setActiveCompany(sess.id, activeCompanyId);
        } else {
          res.status(404).json({ error: 'Company not found', code: 'COMPANY_NOT_FOUND' });
          return;
        }
      } else {
        const activeComp = await storeRef.current.getCompanyById(activeCompanyId);
        if (!activeComp) {
          activeCompanyId = baseCompanyId;
          ctx.sessions.setActiveCompany(sess.id, activeCompanyId);
        }
      }
    }

    const principal: NonNullable<RequestWithAuth['principal']> = {
      sessionId: sess.id,
      scope: sess.scope,
      invitationId: sess.invitationId,
      userId: sess.userId,
      companyId: baseCompanyId,
      activeCompanyId,
      email: sess.email,
      fullName: sess.fullName,
      role: sess.role,
      assignedProjectIds: sess.assignedProjectIds,
      permissions: sess.permissions,
      mustChangePassword: sess.mustChangePassword,
    };
    if (sess.scope === 'workspace') {
      await hydratePrincipalRbac(storeRef.current, principal);
    }
    req.principal = principal;
    next();
  });
}

async function hydratePrincipalRbac(
  store: DataStore,
  principal: NonNullable<RequestWithAuth['principal']>,
): Promise<void> {
  if (principal.role === 'SuperAdmin') {
    principal.permissions = ['*'];
    principal.projectScope = 'all';
    principal.departmentScope = 'all';
    principal.allowedDepartments = [];
    principal.sensitiveData = {
      salaryPayroll: true,
      nationalId: true,
      contactInfo: true,
      gpsLocation: true,
      confidentialDocs: true,
    };
    return;
  }
  const [roles, existingMatrix, company] = await Promise.all([
    store.listCompanyRoles(principal.activeCompanyId),
    store.getCompanyPermissionMatrix(principal.activeCompanyId),
    store.getCompanyById(principal.activeCompanyId),
  ]);
  if (!roles || roles.length === 0 || !existingMatrix) {
    if (roles && roles.length > 0) {
      const matched = roles.find((r) => r.key === principal.role);
      if (matched) {
        principal.projectScope = matched.dataScope?.projectScope ?? matched.projectScope;
        principal.departmentScope = matched.dataScope?.departmentScope ?? 'all';
        principal.allowedDepartments = matched.dataScope?.allowedDepartments ?? [];
        principal.sensitiveData = matched.sensitiveData;
      }
    }
    return;
  }
  const sync = syncRolesAndMatrixWithCatalog({
    companyId: principal.activeCompanyId,
    roles,
    matrix: existingMatrix,
    modules: REGISTERED_MODULES,
    legacyRolePermissionsFn: rolePermissions,
  });
  const effective = resolveEffectiveRbac({
    principalRole: principal.role,
    companyRoles: sync.roles,
    matrix: sync.matrix,
    modules: REGISTERED_MODULES,
    company,
  });
  principal.permissions = effective.permissions;
  principal.projectScope = effective.projectScope;
  principal.departmentScope = effective.departmentScope;
  principal.allowedDepartments = effective.allowedDepartments;
  principal.sensitiveData = effective.sensitiveData;
  principal.pageMatrix = effective.pageMatrix;
}

function requirePermission(perm: string): express.RequestHandler {
  return (req: RequestWithAuth, res, next) => {
    const p = req.principal;
    if (!p) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    if (!p.permissions.includes('*') && !p.permissions.includes(perm)) {
      res.status(403).json({ error: 'Insufficient permissions', code: 'FORBIDDEN' });
      return;
    }
    next();
  };
}

function requireModule(storeRef: StoreRef, moduleId: string): express.RequestHandler {
  return asyncHandler(async (req: RequestWithAuth, res, next) => {
    const cid = req.principal?.activeCompanyId;
    if (!cid) {
      res.status(403).json({ error: 'Company scope required', code: 'TENANT_REQUIRED' });
      return;
    }
    const company = await storeRef.current.getCompanyById(cid);
    if (!company || !company.enabledModules.includes(moduleId)) {
      res.status(404).json({ error: 'Resource not found', code: 'NOT_FOUND', requestId: res.getHeader('X-Request-ID') });
      return;
    }
    next();
  });
}

function issueWorkspaceSession(
  ctx: AppContext,
  req: express.Request,
  res: express.Response,
  user: {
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
    createdAtUtc: string;
  },
  companyIdleMinutes?: number,
) {
  const meta = getClientMeta(req);
  const { rawToken, session } = ctx.sessions.createWorkspaceSession({
    user,
    companyIdleMinutes,
    userAgent: meta.userAgent,
    ipAddress: meta.ipAddress,
  });
  setSessionCookie(req, res, rawToken, SESSION_COOKIE_MAX_AGE);
  return {
    user: {
      userId: user.id,
      companyId: user.companyId,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      assignedProjectIds: session.assignedProjectIds,
      permissions: session.permissions,
      mustChangePassword: session.mustChangePassword,
      themePreference: session.themePreference,
    },
  };
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getLocalWeekdayCode(date: Date, timeZone: string): string {
  const short = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(date);
  return short.slice(0, 3).toUpperCase();
}

function isLateInTimezone(date: Date, timeZone: string, shiftStartLocal: string): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hh = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const mm = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const [sh, sm] = shiftStartLocal.split(':').map(Number);
  return hh * 60 + mm > sh * 60 + sm + 10;
}

function sanitizeLogoDataUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 262144) return undefined;
  if (
    trimmed.startsWith('data:image/png;base64,') ||
    trimmed.startsWith('data:image/jpeg;base64,') ||
    trimmed.startsWith('data:image/webp;base64,')
  ) {
    return trimmed;
  }
  return undefined;
}

function slugifyName(name: string, slug?: string): string {
  const base = (slug && slug.trim() ? slug : name)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  return base || 'primary-company';
}

function defaultWizardDraft(): WizardDraftPayload {
  const cfgStatus = serverCfg.status();
  const defaults = defaultCompanyPolicies();
  return {
    currentStep: 1,
    database: {
      adapter: cfgStatus.dbAdapter,
      mongoDb: cfgStatus.mongoDb,
      hasUri: cfgStatus.hasMongoUri,
      uriMasked: cfgStatus.uriMasked,
      mysqlHost: cfgStatus.mysqlHost || '',
      mysqlPort: cfgStatus.mysqlPort || 3306,
      mysqlDatabase: cfgStatus.mysqlDatabase || 'time_db',
      mysqlUser: cfgStatus.mysqlUser || '',
      mysqlHasPassword: cfgStatus.mysqlHasPassword,
    },
    admin: {
      fullName: 'Amina Al-Mansoor',
      email: '',
    },
    company: {
      name: 'Demo',
      slug: 'demo',
      code: DEMO_COMPANY_CODE,
      appName: DEFAULT_APP_NAME,
      workSiteLabel: DEFAULT_WORK_SITE_LABEL,
      defaultTimezone: process.env.DEFAULT_TIMEZONE || 'Asia/Riyadh',
      defaultLanguage: 'en',
      weekendDays: ['FRI', 'SAT'],
      retentionDays: 365,
    },
    enabledModules: [...ALL_DEFAULT_MODULES],
    workSites: [
      {
        name: 'Riyadh Olaya HQ',
        siteType: 'office',
        timezone: 'Asia/Riyadh',
        latitude: 24.7136,
        longitude: 46.6753,
        radiusMeters: 300,
        verificationMode: 'geofence',
      },
      {
        name: 'Khurais Remote Field Camp',
        siteType: 'remote_area',
        timezone: 'Asia/Riyadh',
        latitude: 25.072,
        longitude: 48.055,
        radiusMeters: 800,
        verificationMode: 'remote_reason',
      },
    ],
    departments: defaults.departments,
    defaultShift: defaults.defaultShift,
    signInPolicy: defaults.signInPolicy,
    email: { ...defaults.emailSettings },
    seedSampleWorkspace: true,
  };
}

function normalizeAdapterKind(raw: unknown): DbAdapterKind {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (clean === 'postgres' || clean === 'postgresql') return 'postgres';
  if (clean === 'duckdb' || clean === 'mongo' || clean === 'mysql') return clean;
  return 'memory';
}

function sanitizeDraftSecrets(raw: Partial<WizardDraftPayload>): WizardDraftPayload {
  const base = defaultWizardDraft();
  const dbIn = raw.database ?? base.database;
  const mongoUri = typeof dbIn.mongoUri === 'string' ? dbIn.mongoUri.trim() : '';
  const mysqlPwd = typeof dbIn.mysqlPassword === 'string' ? dbIn.mysqlPassword : '';
  const emailIn = raw.email ?? base.email;
  const emailPwd = typeof emailIn.password === 'string' ? emailIn.password : '';

  const cfgStatus = serverCfg.status();
  return {
    currentStep: typeof raw.currentStep === 'number' && raw.currentStep >= 1 && raw.currentStep <= 9 ? raw.currentStep : 1,
    database: {
      adapter: normalizeAdapterKind(dbIn.adapter),
      mongoDb: typeof dbIn.mongoDb === 'string' && dbIn.mongoDb.trim() ? dbIn.mongoDb.trim() : base.database.mongoDb,
      hasUri: Boolean(mongoUri || dbIn.hasUri || cfgStatus.hasMongoUri),
      uriMasked: mongoUri ? maskConnectionUri(mongoUri) : dbIn.uriMasked || cfgStatus.uriMasked,
      mysqlHost: typeof dbIn.mysqlHost === 'string' ? dbIn.mysqlHost.trim() : (base.database.mysqlHost ?? ''),
      mysqlPort:
        typeof dbIn.mysqlPort === 'number' && dbIn.mysqlPort > 0 && dbIn.mysqlPort <= 65535
          ? dbIn.mysqlPort
          : (base.database.mysqlPort ?? 3306),
      mysqlDatabase:
        typeof dbIn.mysqlDatabase === 'string' && dbIn.mysqlDatabase.trim()
          ? dbIn.mysqlDatabase.trim()
          : (base.database.mysqlDatabase ?? 'time_db'),
      mysqlUser: typeof dbIn.mysqlUser === 'string' ? dbIn.mysqlUser.trim() : (base.database.mysqlUser ?? ''),
      mysqlHasPassword: Boolean(mysqlPwd || dbIn.mysqlHasPassword || cfgStatus.mysqlHasPassword),
    },
    admin: {
      fullName: typeof raw.admin?.fullName === 'string' ? raw.admin.fullName.trim() : base.admin.fullName,
      email: typeof raw.admin?.email === 'string' ? raw.admin.email.trim().toLowerCase() : '',
    },
    company: {
      name: typeof raw.company?.name === 'string' && raw.company.name.trim() ? raw.company.name.trim() : base.company.name,
      slug: slugifyName(raw.company?.name || base.company.name, raw.company?.slug),
      code:
        typeof raw.company?.code === 'string' && raw.company.code.trim()
          ? normalizeCompanyCode(raw.company.code)
          : undefined,
      appName:
        typeof raw.company?.appName === 'string' && raw.company.appName.trim()
          ? raw.company.appName.trim()
          : DEFAULT_APP_NAME,
      workSiteLabel:
        typeof raw.company?.workSiteLabel === 'string' && raw.company.workSiteLabel.trim()
          ? raw.company.workSiteLabel.trim()
          : DEFAULT_WORK_SITE_LABEL,
      logoDataUrl: sanitizeLogoDataUrl(raw.company?.logoDataUrl),
      defaultTimezone:
        typeof raw.company?.defaultTimezone === 'string' && raw.company.defaultTimezone.trim()
          ? raw.company.defaultTimezone.trim()
          : base.company.defaultTimezone,
      defaultLanguage: raw.company?.defaultLanguage === 'ar' ? 'ar' : 'en',
      weekendDays:
        Array.isArray(raw.company?.weekendDays) && raw.company.weekendDays.length
          ? raw.company.weekendDays.map((d) => String(d).toUpperCase())
          : base.company.weekendDays,
      retentionDays:
        typeof raw.company?.retentionDays === 'number' && raw.company.retentionDays >= 30
          ? raw.company.retentionDays
          : base.company.retentionDays,
    },
    enabledModules: Array.from(
      new Set([
        'companies',
        'auth',
        ...(Array.isArray(raw.enabledModules) && raw.enabledModules.length ? raw.enabledModules.map(String) : base.enabledModules),
      ]),
    ),
    workSites:
      Array.isArray(raw.workSites) && raw.workSites.length
        ? raw.workSites
            .filter((ws) => ws && typeof ws.name === 'string' && ws.name.trim())
            .map((ws) => ({
              name: ws.name.trim(),
              siteType: ws.siteType === 'remote_area' ? ('remote_area' as const) : ('office' as const),
              timezone: typeof ws.timezone === 'string' && ws.timezone.trim() ? ws.timezone.trim() : 'Asia/Riyadh',
              latitude: Number(ws.latitude) || 24.7136,
              longitude: Number(ws.longitude) || 46.6753,
              radiusMeters: Math.max(50, Number(ws.radiusMeters) || 250),
              verificationMode: (['geofence', 'remote_reason', 'supervisor_approval'].includes(ws.verificationMode)
                ? ws.verificationMode
                : 'geofence') as 'geofence' | 'remote_reason' | 'supervisor_approval',
            }))
        : base.workSites,
    departments:
      Array.isArray(raw.departments) && raw.departments.length
        ? raw.departments.map((d) => String(d).trim()).filter(Boolean)
        : base.departments,
    defaultShift: {
      startLocal: typeof raw.defaultShift?.startLocal === 'string' && raw.defaultShift.startLocal ? raw.defaultShift.startLocal : '08:30',
      endLocal: typeof raw.defaultShift?.endLocal === 'string' && raw.defaultShift.endLocal ? raw.defaultShift.endLocal : '17:00',
      graceMinutes: typeof raw.defaultShift?.graceMinutes === 'number' ? Math.max(0, raw.defaultShift.graceMinutes) : 10,
    },
    signInPolicy: {
      allowEmail: raw.signInPolicy?.allowEmail !== false,
      allowEmployeeId: raw.signInPolicy?.allowEmployeeId !== false,
      minPasswordLength: Math.max(8, Number(raw.signInPolicy?.minPasswordLength) || 10),
      requireUppercase: raw.signInPolicy?.requireUppercase !== false,
      requireNumber: raw.signInPolicy?.requireNumber !== false,
      sessionTimeoutMinutes: Math.max(5, Number(raw.signInPolicy?.sessionTimeoutMinutes) || 15),
      ssoStatus: 'coming_soon',
    },
    email: {
      enabled: Boolean(emailIn.enabled),
      provider: typeof emailIn.provider === 'string' && emailIn.provider.trim() ? emailIn.provider.trim() : 'smtp',
      host: typeof emailIn.host === 'string' ? emailIn.host.trim() : '',
      port: Number(emailIn.port) || 587,
      username: typeof emailIn.username === 'string' ? emailIn.username.trim() : '',
      fromEmail: typeof emailIn.fromEmail === 'string' ? emailIn.fromEmail.trim() : '',
      useTls: emailIn.useTls !== false,
      hasPassword: Boolean(emailPwd || emailIn.hasPassword),
    },
    seedSampleWorkspace: raw.seedSampleWorkspace !== false,
  };
}

function validatePasswordAgainstPolicy(password: string, policy: Company['signInPolicy']): string | null {
  if (password.length < policy.minPasswordLength) {
    return `Password must be at least ${policy.minPasswordLength} characters per company sign-in policy`;
  }
  if (policy.requireUppercase && !/[A-Z]/.test(password)) {
    return 'Password must include at least one uppercase letter per company sign-in policy';
  }
  if (policy.requireNumber && !/[0-9]/.test(password)) {
    return 'Password must include at least one number per company sign-in policy';
  }
  return null;
}

async function testDatabaseConnectivity(params: {
  adapter: string;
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
}): Promise<{
  ok: boolean;
  message: string;
  latencyMs?: number;
  errorType?: ConnectionFailureType;
  advice?: string;
  steps?: ConnectionTestStep[];
}> {
  const startedAt = Date.now();
  const cleanAdapter = normalizeAdapterKind(params.adapter);
  if (cleanAdapter === 'memory') {
    return { ok: true, message: 'In-memory persistence ready (development fallback)', latencyMs: Date.now() - startedAt };
  }
  if (cleanAdapter === 'postgres') {
    const pgRes = await testPostgresConnection({
      uri: params.postgresUri,
      directUri: params.postgresDirectUri,
      host: params.postgresHost,
      port: params.postgresPort,
      database: params.postgresDatabase,
      user: params.postgresUser,
      password: params.postgresPassword,
      tls: params.postgresTls,
      allowSelfSigned: params.postgresAllowSelfSigned,
      maxConnections: params.postgresMaxConnections,
    });
    return {
      ok: pgRes.ok,
      message: pgRes.ok
        ? pgRes.serverVersion
          ? `Connected to ${pgRes.serverVersion}`
          : 'PostgreSQL connection OK'
        : pgRes.error || 'PostgreSQL connection failed',
      latencyMs: pgRes.latencyMs,
      errorType: pgRes.errorType,
      advice: pgRes.advice,
      steps: pgRes.steps,
    };
  }
  if (cleanAdapter === 'mysql') {
    const host = (params.mysqlHost || '').trim();
    const port = Number(params.mysqlPort) || 3306;
    const database = (params.mysqlDatabase || '').trim() || 'time_db';
    const user = (params.mysqlUser || '').trim();
    const password = params.mysqlPassword ?? '';
    if (!host || !user || !database) {
      return { ok: false, message: 'MySQL host, database name, and username are required' };
    }
    let conn: mysql.Connection | null = null;
    try {
      const tConn = Date.now();
      conn = await mysql.createConnection({
        host,
        port,
        database,
        user,
        password,
        ...(params.mysqlTls ? { ssl: { rejectUnauthorized: false } } : {}),
        connectTimeout: 6000,
        timezone: 'Z',
      });
      const authMs = Date.now() - tConn;
      const tSel = Date.now();
      const [rows] = await conn.query<RowDataPacket[]>('SELECT VERSION() AS ver, DATABASE() AS db');
      const selectMs = Date.now() - tSel;
      const ver = rows[0]?.ver ? String(rows[0].ver) : undefined;
      return {
        ok: true,
        message: `Connected and pinged MySQL database "${database}" on ${host}:${port}${ver ? ` (${ver})` : ''}`,
        latencyMs: Date.now() - startedAt,
        steps: [
          { step: 'auth', label: 'TCP + Authentication', ok: true, durationMs: authMs, detail: `${host}:${port} (${user})` },
          { step: 'select_1', label: 'SELECT VERSION()', ok: true, durationMs: selectMs, detail: ver || 'OK' },
        ],
      };
    } catch (err) {
      const classified = classifyConnectionError(err);
      return {
        ok: false,
        message: `MySQL connection failed (${host}:${port}/${database}): ${classified.message}`,
        latencyMs: Date.now() - startedAt,
        errorType: classified.errorType,
        advice: classified.advice,
        steps: [
          {
            step: 'auth',
            label: 'MySQL Connect & Query',
            ok: false,
            durationMs: Date.now() - startedAt,
            detail: classified.message,
            errorType: classified.errorType,
            advice: classified.advice,
          },
        ],
      };
    } finally {
      if (conn) {
        await conn.end().catch(() => undefined);
      }
    }
  }
  if (cleanAdapter !== 'mongo') {
    return { ok: false, message: `Unsupported database adapter "${cleanAdapter}"` };
  }
  const mongoUri = (params.mongoUri || '').trim();
  const mongoDb = (params.mongoDb || '').trim() || 'smart_attendance';
  if (!mongoUri) {
    return { ok: false, message: 'MongoDB URI is required' };
  }
  if (!mongoUri.startsWith('mongodb://') && !mongoUri.startsWith('mongodb+srv://')) {
    return { ok: false, message: 'MongoDB URI must start with mongodb:// or mongodb+srv://' };
  }
  let client: MongoClient | null = null;
  try {
    const tConn = Date.now();
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 6000 });
    await client.connect();
    const authMs = Date.now() - tConn;
    const tPing = Date.now();
    await client.db(mongoDb).command({ ping: 1 });
    const pingMs = Date.now() - tPing;
    return {
      ok: true,
      message: `Connected and pinged MongoDB database "${mongoDb}"`,
      latencyMs: Date.now() - startedAt,
      steps: [
        { step: 'auth', label: 'MongoDB Connect & Auth', ok: true, durationMs: authMs, detail: mongoDb },
        { step: 'ping', label: 'Database ping', ok: true, durationMs: pingMs, detail: 'ping: 1 OK' },
      ],
    };
  } catch (err) {
    const classified = classifyConnectionError(err);
    return {
      ok: false,
      message: `MongoDB connection failed: ${classified.message}`,
      latencyMs: Date.now() - startedAt,
      errorType: classified.errorType,
      advice: classified.advice,
      steps: [
        {
          step: 'auth',
          label: 'MongoDB Connect & Ping',
          ok: false,
          durationMs: Date.now() - startedAt,
          detail: classified.message,
          errorType: classified.errorType,
          advice: classified.advice,
        },
      ],
    };
  } finally {
    if (client) {
      await client.close().catch(() => undefined);
    }
  }
}

async function testEmailConnectivity(email: WizardDraftPayload['email']): Promise<{ ok: boolean; message: string }> {
  if (!email.enabled) {
    return { ok: true, message: 'Email delivery is disabled; notifications will remain paused' };
  }
  const host = (email.host || '').trim();
  const port = Number(email.port) || 587;
  if (!host || !email.fromEmail.includes('@')) {
    return { ok: false, message: 'Provide a valid SMTP host and From email address' };
  }
  if (![25, 465, 587, 2525].includes(port)) {
    return { ok: false, message: 'SMTP port must be 25, 465, 587, or 2525' };
  }
  if (await isBlockedExternalHost(host)) {
    return { ok: false, message: 'Blocked internal, loopback, or link-local SMTP host' };
  }
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port, timeout: 3500 }, () => {
      socket.destroy();
      resolve({ ok: true, message: `SMTP endpoint ${host}:${port} is reachable` });
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve({ ok: false, message: `SMTP connection timed out reaching ${host}:${port}` });
    });
    socket.on('error', (err) => {
      socket.destroy();
      resolve({ ok: false, message: `SMTP connection failed: ${err.message}` });
    });
  });
}

async function applyCompanyAndSites(store: DataStore, draft: WizardDraftPayload): Promise<Company> {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: draft.company.defaultTimezone });
  } catch {
    throw new Error('Invalid IANA time zone');
  }
  const nowIso = new Date().toISOString();
  const existing = await store.findCompanyBySlug(draft.company.slug);
  const requestedCode = draft.company.code ? normalizeCompanyCode(draft.company.code) : undefined;
  if (requestedCode && !isValidCompanyCode(requestedCode, draft.company.slug === 'demo' ? DEMO_COMPANY_CODE : undefined)) {
    throw new Error('Company code must be 4 to 5 uppercase letters (A-Z)');
  }
  let company: Company;
  if (existing) {
    company = {
      ...existing,
      name: draft.company.name,
      ...(requestedCode ? { code: requestedCode } : {}),
      appName: draft.company.appName || existing.appName || DEFAULT_APP_NAME,
      workSiteLabel: draft.company.workSiteLabel || existing.workSiteLabel || DEFAULT_WORK_SITE_LABEL,
      logoDataUrl: draft.company.logoDataUrl ?? existing.logoDataUrl,
      defaultTimezone: draft.company.defaultTimezone,
      defaultLanguage: draft.company.defaultLanguage,
      weekendDays: draft.company.weekendDays,
      retentionDays: draft.company.retentionDays,
      enabledModules: draft.enabledModules,
      departments: draft.departments,
      defaultShift: draft.defaultShift,
      signInPolicy: draft.signInPolicy,
      emailSettings: draft.email,
      updatedAtUtc: nowIso,
    };
    await store.updateCompany(company);
  } else {
    company = {
      id: uuidv7(),
      name: draft.company.name,
      slug: draft.company.slug,
      ...(requestedCode ? { code: requestedCode } : {}),
      appName: draft.company.appName || DEFAULT_APP_NAME,
      workSiteLabel: draft.company.workSiteLabel || DEFAULT_WORK_SITE_LABEL,
      isDemo: draft.company.slug === 'demo' && requestedCode === DEMO_COMPANY_CODE,
      logoDataUrl: draft.company.logoDataUrl,
      defaultTimezone: draft.company.defaultTimezone,
      defaultLanguage: draft.company.defaultLanguage,
      weekendDays: draft.company.weekendDays,
      retentionDays: draft.company.retentionDays,
      enabledModules: draft.enabledModules,
      departments: draft.departments,
      defaultShift: draft.defaultShift,
      signInPolicy: draft.signInPolicy,
      emailSettings: draft.email,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    };
    await store.createCompany(company);
  }

  const existingSites = await store.listWorkSites(company.id);
  const existingNames = new Set(existingSites.map((s) => s.name.trim().toLowerCase()));
  const existingCodes = new Set(existingSites.map((s) => (s.code || '').trim().toUpperCase()).filter(Boolean));
  let siteSeq = existingSites.length + 1;
  for (const ws of draft.workSites) {
    if (existingNames.has(ws.name.trim().toLowerCase())) continue;
    let code = `SITE-${String(siteSeq).padStart(2, '0')}`;
    while (existingCodes.has(code)) {
      siteSeq += 1;
      code = `SITE-${String(siteSeq).padStart(2, '0')}`;
    }
    existingCodes.add(code);
    await store.createWorkSite({
      id: uuidv7(),
      companyId: company.id,
      code,
      name: ws.name,
      siteType: ws.siteType,
      timezone: ws.timezone || company.defaultTimezone,
      latitude: ws.latitude,
      longitude: ws.longitude,
      radiusMeters: Math.max(20, ws.radiusMeters || 250),
      verificationMode: ws.verificationMode,
      shiftStartLocal: draft.defaultShift.startLocal,
      shiftEndLocal: draft.defaultShift.endLocal,
      active: true,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    });
    existingNames.add(ws.name.trim().toLowerCase());
  }
  return company;
}

async function createDataStore(): Promise<DataStore> {
  const mongoCfg = serverCfg.getDecryptedMongoConfig();
  const mysqlCfg = serverCfg.getDecryptedMysqlConfig();
  const pgCfg = serverCfg.getDecryptedPostgresConfig();
  const requestedAdapter = normalizeAdapterKind(
    process.env.DB_ADAPTER ||
      mongoCfg.adapter ||
      (pgCfg.uri || pgCfg.host ? 'postgres' : mysqlCfg.host ? 'mysql' : mongoCfg.mongoUri ? 'mongo' : 'memory'),
  );
  const dbName = mongoCfg.mongoDb || 'smart_attendance';

  const skipAutoSchemaOnBoot = IS_PROD || process.env.STRICT_SCHEMA_GATE === 'true';
  if (requestedAdapter === 'postgres' && (pgCfg.uri || (pgCfg.host && pgCfg.user))) {
    try {
      const store = await PostgresStore.connect(pgCfg, { skipAutoSchema: skipAutoSchemaOnBoot });
      console.log(`Connected to PostgreSQL database "${store.databaseName}"`);
      return store;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`PostgreSQL connection failed (${message}); preserving postgres adapter in unreachable maintenance mode`);
      return createUnreachableDataStore('postgres', pgCfg.database || 'postgres', err);
    }
  }

  if (requestedAdapter === 'mysql' && mysqlCfg.host && mysqlCfg.user) {
    try {
      const store = await MysqlStore.connect(mysqlCfg, { skipAutoSchema: skipAutoSchemaOnBoot });
      console.log(`Connected to MySQL database "${mysqlCfg.database}" on ${mysqlCfg.host}:${mysqlCfg.port}`);
      return store;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`MySQL connection failed (${message}); preserving mysql adapter in unreachable maintenance mode`);
      return createUnreachableDataStore('mysql', mysqlCfg.database || 'time_db', err);
    }
  }

  if (requestedAdapter === 'mongo' && mongoCfg.mongoUri) {
    try {
      const store = await MongoStore.connect(mongoCfg.mongoUri, dbName);
      console.log(`Connected to MongoDB database "${dbName}"`);
      return store;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`MongoDB connection failed (${message}); preserving mongo adapter in unreachable maintenance mode`);
      return createUnreachableDataStore('mongo', dbName, err);
    }
  }
  const duckCfg = serverCfg.getDuckDbConfig();
  if (requestedAdapter === 'duckdb' || (requestedAdapter === 'memory' && process.env.FORCE_MEMORY_ADAPTER !== 'true')) {
    const localRes = await createDefaultLocalStore({
      mode: duckCfg.mode,
      filePath: duckCfg.path,
      memoryLimit: duckCfg.memoryLimit,
      threads: duckCfg.threads,
      tempDir: duckCfg.tempDir,
    });
    if (localRes.usedFallback) {
      console.warn(`Started with in-memory fallback adapter: ${localRes.warning}`);
    } else {
      console.log(`Connected to DuckDB embedded database (${duckCfg.mode}: ${localRes.store.databaseName})`);
    }
    return localRes.store;
  }
  return new MemoryStore('./data/companies.json');
}

function isEphemeralLocalStore(store: DataStore): boolean {
  if (store.adapterName === 'memory') return true;
  if (store.adapterName === 'duckdb') {
    const mode = (store as { mode?: string }).mode;
    return mode === 'memory' || store.databaseName === ':memory:';
  }
  return false;
}

async function startServer() {
  const storeRef: StoreRef = { current: new MemoryStore() };
  const ctx = createAppContext(() => storeRef.current, cipher, {
    serverConfig: serverCfg,
  });
  ctx.cache.setOnStatusChange((status) => {
    const classified = status.lastError ? classifyConnectionError(status.lastError, 'redis') : undefined;
    serverCfg.recordConnectionTest(
      'redis',
      {
        status: !status.configured ? 'not_configured' : status.connected ? 'connected' : 'error',
        latencyMs: status.latencyMs ?? null,
        testedAtUtc: new Date().toISOString(),
        message: status.lastError || (status.connected ? 'Redis connected' : 'Redis unreachable; using fallback'),
        errorType: status.connected ? undefined : classified?.errorType,
        advice: status.connected ? undefined : classified?.advice,
      },
      'redis',
      'skip',
    );
  });
  const tenantResolver = new StaticTenantResolver(() => storeRef.current, cipher);

  const strictSchemaGate = process.env.STRICT_SCHEMA_GATE === 'true';
  type GateResult = Awaited<ReturnType<typeof evaluateStartupGate>>;
  let cachedGate: { expiresAt: number; result: GateResult } | null = null;
  const invalidateGateCache = () => {
    cachedGate = null;
  };
  async function evaluateLiveMaintenanceGate(forceFresh = false): Promise<GateResult> {
    const now = Date.now();
    if (!forceFresh && cachedGate && now < cachedGate.expiresAt) {
      return cachedGate.result;
    }
    const codeVersion = ctx.updates.getActiveCodeVersion();
    try {
      const gate = await evaluateStartupGate({
        store: storeRef.current,
        runner: ctx.migrations,
        codeVersion,
        isProduction: IS_PROD,
        strictGate: strictSchemaGate,
        autoBaselineInNonProd: false,
      });
      cachedGate = { expiresAt: now + 5_000, result: gate };
      return gate;
    } catch (err) {
      const msg = sanitizeConnectionMessage(err instanceof Error ? err.message : String(err));
      const fallback: GateResult = {
        status: 'maintenance',
        codeVersion,
        dbSchemaVersion: null,
        targetSchemaVersion: ctx.migrations.getTargetSchemaVersion(),
        pendingCount: 0,
        reason: isMissingSchemaOrTableError(err) ? 'SCHEMA_NOT_INITIALIZED' : 'DB_UNREACHABLE',
        message: isMissingSchemaOrTableError(err)
          ? 'Database schema is not initialized or baselined yet.'
          : `Unable to reach configured database: ${msg}`,
      };
      cachedGate = { expiresAt: now + 2_000, result: fallback };
      return fallback;
    }
  }
  let initDone = false;
  let initError: Error | null = null;

  const initReady = (async () => {
    const redisCfg = serverCfg.getDecryptedRedisConfig();
    if (redisCfg) {
      await ctx.cache.reconfigure(redisCfg).catch(() => undefined);
      ctx.realtimePublisher.reconfigure(redisCfg);
    }
    const realStore = await createDataStore();
    storeRef.current = realStore;
    const isReachable = (realStore as unknown as { unreachable?: boolean }).unreachable !== true;
    if (isReachable) {
      await seedBootstrapFromEnv(storeRef.current, cipher).catch((err) => {
        console.warn('[STARTUP SEED] seedBootstrapFromEnv failed:', err);
      });
      if (!SETUP_WIZARD_ENABLED && (isEphemeralLocalStore(storeRef.current) || process.env.ALLOW_DEFAULT_SEED === 'true')) {
        await ensureDefaultAdminSeed(storeRef.current, cipher).catch((err) => {
          console.error('[STARTUP SEED] ensureDefaultAdminSeed failed:', err);
        });
      }
      await seedModuleSampleData(ctx).catch((err) => {
        console.warn('[STARTUP SEED] seedModuleSampleData failed:', err);
      });
    }

    // U1 Startup Gate + G1 empty-DB auto-migration/baseline:
    // - On an empty configured cloud DB (MySQL/Postgres/MongoDB/DuckDB file) in non-strict mode, initialize DDL, run migrations,
    //   record schema baseline, and seed safe base data (never default passwords) so first-run setup opens cleanly.
    // - Non-empty unbaselined or outdated DBs continue into Task D5d maintenance mode cleanly.
    const codeVersion = getCodeVersion();
    if (isReachable && !isEphemeralLocalStore(storeRef.current) && !strictSchemaGate) {
      try {
        const rawInspect = storeRef.current.inspectRawSchema
          ? await storeRef.current.inspectRawSchema()
          : await inspectNonSqlStoreSchema(storeRef.current);
        if (rawInspect.kind === 'empty') {
          const bootRunner = ctx.migrations;
          await executeUnifiedMigrationLifecycle({
            store: storeRef.current,
            runner: bootRunner,
            mode: 'migrate',
            executedBy: 'system:first-boot-init',
            codeVersion,
            ensureBaseSchema: async () => {
              if (storeRef.current.ensureSchema) {
                await storeRef.current.ensureSchema();
              }
            },
            seedBaseData: async () => {
              await seedSafeBaseData(storeRef.current, { strictSafeSeed: true });
            },
          });
          console.log(
            `[STARTUP INIT] Empty ${storeRef.current.adapterName} database initialized, migrated, and baselined at v${codeVersion}.`,
          );
        }
      } catch (autoInitErr) {
        console.warn('[STARTUP INIT] Empty-database auto-baseline deferred to maintenance mode:', autoInitErr);
      }
    }
    if (isReachable && isEphemeralLocalStore(storeRef.current) && !strictSchemaGate) {
      await ctx.migrations.runUp({
        executedBy: 'system:ephemeral-init',
        targetVersion: codeVersion,
      });
    }
    const startupGate = isReachable
      ? await evaluateStartupGate({
          store: storeRef.current,
          runner: ctx.migrations,
          codeVersion,
          isProduction: IS_PROD,
          strictGate: strictSchemaGate,
          autoBaselineInNonProd: !IS_PROD && !strictSchemaGate,
        }).catch(() => evaluateLiveMaintenanceGate(true))
      : await evaluateLiveMaintenanceGate(true);
    if (startupGate.status === 'refuse_start') {
      console.error(`[STARTUP GATE REFUSED] ${startupGate.message}`);
      process.exit(1);
    }
    if (startupGate.status === 'maintenance') {
      console.warn(`[STARTUP GATE MAINTENANCE] ${startupGate.message}`);
    }
    cachedGate = { expiresAt: Date.now() + 5_000, result: startupGate };

    const initialUserCount = isReachable ? await storeRef.current.countUsers().catch(() => 0) : 0;
    const autoWizardOnEmptyProd =
      IS_PROD &&
      !strictSchemaGate &&
      process.env.ENABLE_SETUP_WIZARD !== 'false' &&
      !isEphemeralLocalStore(storeRef.current) &&
      initialUserCount === 0 &&
      !serverCfg.isLocked();
    if ((SETUP_WIZARD_ENABLED || autoWizardOnEmptyProd) && initialUserCount === 0 && !serverCfg.isLocked()) {
      console.log('');
      console.log('=== SMART ATTENDANCE ONE-TIME SETUP TOKEN ===');
      console.log(setupTokenMgr.getToken());
      console.log('============================================');
      console.log('');
    } else {
      setupTokenMgr.markLocked();
    }
    initDone = true;
    void ctx.healthMonitor.checkNow('background').catch(() => undefined);
    ctx.healthMonitor.start(Number(process.env.CONNECTION_HEALTH_INTERVAL_MS || 30_000) || 30_000);
    if (serverCfg.getDuckDbConfig().useFastReportingStore) {
      ctx.reportingStore.start();
      void ctx.reportingStore.syncAllCompanies().catch(() => undefined);
    }
  })().catch((err) => {
    initError = err instanceof Error ? err : new Error(String(err));
    console.error('Background store initialization failed:', err);
  });

  let lastResetUtcDay = new Date().toISOString().slice(0, 10);
  setInterval(() => {
    if (!initDone) return;
    const todayUtc = new Date().toISOString().slice(0, 10);
    if (todayUtc !== lastResetUtcDay) {
      lastResetUtcDay = todayUtc;
      resetDemoCompany(storeRef.current, cipher).catch(() => undefined);
    }
  }, 60_000).unref();

  const authMiddleware = createSessionMiddleware(storeRef, ctx, 'workspace');
  const onboardingMiddleware = createSessionMiddleware(storeRef, ctx, 'onboarding');
  const optionalSessionMiddleware = createSessionMiddleware(storeRef, ctx, 'any');
  const hostApp = express();
  hostApp.set('trust proxy', true);
  hostApp.use(express.json({ limit: '25mb' }));
  hostApp.use((req, res, next) => {
    const reqId = String(req.headers['x-request-id'] || '') || uuidv7();
    res.setHeader('X-Request-ID', reqId);
    const rawOrigin = typeof req.headers.origin === 'string' ? normalizeOriginOrUrl(req.headers.origin) : '';
    if (rawOrigin) {
      res.append('Vary', 'Origin');
      if (ALLOWED_ORIGINS.has(rawOrigin)) {
        res.setHeader('Access-Control-Allow-Origin', rawOrigin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-CSRF-Token,X-Direct-Workspace,Authorization,X-Request-ID');
        if (req.method === 'OPTIONS') {
          res.status(204).end();
          return;
        }
      }
    }
    next();
  });

  const handleApiHealth: express.RequestHandler = (_req, res) => {
    res.json({
      status: 'ok',
      initializing: !initDone,
      version: ctx.updates.getActiveCodeVersion(),
      adapter: storeRef.current.adapterName,
      basePath: BASE_PATH,
      requestId: res.getHeader('X-Request-ID'),
    });
  };

  const handleHealthz = asyncHandler(async (_req, res) => {
    const buildMeta = getBuildMetadata();
    const t0 = Date.now();
    let dbConnected = false;
    try {
      dbConnected = await storeRef.current.ping();
    } catch {
      dbConnected = false;
    }
    const latencyMs = Date.now() - t0;
    const gate = initDone ? await evaluateLiveMaintenanceGate().catch(() => null) : null;
    const unreachableStore = (storeRef.current as unknown as { unreachable?: boolean }).unreachable === true;
    const degraded = Boolean(initError) || unreachableStore || !dbConnected;
    res.status(degraded ? 503 : 200).json({
      status: degraded ? 'degraded' : initDone ? 'ok' : 'initializing',
      version: ctx.updates.getActiveCodeVersion(),
      buildDateUtc: buildMeta.buildDateUtc,
      nodeVersion: process.version,
      basePath: BASE_PATH,
      environment: process.env.APP_ENV || process.env.NODE_ENV || 'development',
      uptimeSeconds: Math.round(process.uptime()),
      database: {
        adapter: storeRef.current.adapterName,
        databaseName: storeRef.current.databaseName,
        connected: dbConnected && !unreachableStore,
        latencyMs,
        schemaVersion: gate?.dbSchemaVersion ?? null,
        maintenanceMode: gate?.status === 'maintenance',
      },
      timestampUtc: new Date().toISOString(),
    });
  });

  if (BASE_PREFIX) {
    hostApp.get('/healthz', handleHealthz);
    hostApp.get('/api/v1/health', handleApiHealth);
    hostApp.get('/', (_req, res) => {
      res.redirect(302, BASE_PATH);
    });
  }

  const app: express.Router = BASE_PREFIX ? express.Router() : hostApp;

  app.get('/config.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json({
      mode: 'full',
      basePath: BASE_PATH,
      apiBaseUrl: '',
      defaultCompanyCode: DEFAULT_COMPANY_CODE,
      publicAppUrl: composePublicAppUrl(serverCfg.getPublicAppUrl(), BASE_PATH),
    });
  });

  app.get('/manifest.webmanifest', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.send(buildWebManifest(BASE_PATH));
  });

  app.get('/sw.js', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Service-Worker-Allowed', BASE_PATH);
    res.send(buildServiceWorkerScript(BASE_PATH));
  });

  app.get('/api/v1/health', handleApiHealth);
  app.get('/healthz', handleHealthz);

  // Keep every server request timeout shorter than the hosting platform's proxy timeout so users receive JSON 503 instead of a bare 408
  const defaultReqTimeoutMs = Math.min(20_000, Math.max(4_000, Number(process.env.REQUEST_TIMEOUT_MS || 12_000) || 12_000));
  app.use('/api', (req, res, next) => {
    const isMobileUpload = req.path.includes('/mobile/releases/upload');
    const isLongControlOp =
      req.path.includes('/data-connections/database/verify-and-switch') ||
      req.path.includes('/data-connections/migrate/') ||
      req.path.includes('/system/backups') ||
      req.path.includes('/system/updates');
    const budgetMs = isMobileUpload
      ? Math.max(defaultReqTimeoutMs, 120_000)
      : isLongControlOp
        ? Math.max(defaultReqTimeoutMs, 22_000)
        : req.path === '/v1/auth/login'
          ? Math.min(defaultReqTimeoutMs, 8_000)
          : defaultReqTimeoutMs;
    const timer = setTimeout(() => {
      if (res.headersSent || res.writableEnded) return;
      const dep = storeRef.current.adapterName || 'server';
      res.status(503).json({
        error: `Dependency "${dep}" did not respond within ${budgetMs}ms`,
        code: 'DEPENDENCY_TIMEOUT',
        dependency: dep,
        errorType: 'timeout',
        advice: 'Check Data Connections health or Diagnostics; the database or cache endpoint took too long to answer.',
        requestId: res.getHeader('X-Request-ID'),
      });
    }, budgetMs);
    const cleanup = () => clearTimeout(timer);
    res.once('finish', cleanup);
    res.once('close', cleanup);
    next();
  });

  // Ensure API requests wait cleanly if initial DB connection & gate check are still finishing
  app.use(
    '/api',
    asyncHandler(async (_req, res, next) => {
      if (!initDone) {
        await initReady;
      }
      if (initError) {
        res.status(503).json({
          error: initError.message || 'Server initialization failed',
          code: 'INIT_FAILED',
          dependency: storeRef.current.adapterName,
          requestId: res.getHeader('X-Request-ID'),
        });
        return;
      }
      next();
    }),
  );

  // Dynamic maintenance mode middleware: SPA login & static assets always stay reachable so SuperAdmin can sign in
  app.use(
    asyncHandler(async (req, res, next) => {
      if (!initDone) {
        next();
        return;
      }
      const p = req.path;
      const isControlRoute = p.startsWith('/api/v1/system') || p.startsWith('/api/v1/setup');
      if (isControlRoute && req.method !== 'GET' && req.method !== 'HEAD') {
        res.on('finish', invalidateGateCache);
      }
      const gate = await evaluateLiveMaintenanceGate(isControlRoute);
      if (gate.status !== 'maintenance') {
        next();
        return;
      }
      // Allow all non-API GET routes (SPA login page, /system/updates, /settings/data-connections, static assets)
      if (!p.startsWith('/api/')) {
        next();
        return;
      }
      const alwaysAllowedApi =
        p === '/api/v1/health' ||
        p === '/api/v1/ready' ||
        p.startsWith('/api/v1/system') ||
        p.startsWith('/api/v1/auth/') ||
        p.startsWith('/api/v1/setup/') ||
        p === '/api/v1/companies/public' ||
        p === '/api/v1/modules' ||
        p === '/api/v1/menu/authorize' ||
        p === '/api/v1/mobile/app-info' ||
        p === '/api/v1/mobile/download';
      if (alwaysAllowedApi) {
        next();
        return;
      }
      res.status(503).json({
        error: gate.message,
        code: 'MAINTENANCE_MODE',
        reason: gate.reason,
        schemaVersion: gate.dbSchemaVersion,
        codeVersion: gate.codeVersion,
      });
    }),
  );

  app.use('/api/v1', rateLimit, verifyCsrf);
  app.use('/api/companies/:companyId/document-vault', rateLimit, verifyCsrf);

  app.get(
    '/api/v1/ready',
    asyncHandler(async (_req, res) => {
      const ok = await storeRef.current.ping();
      if (!ok) {
        res.status(503).json({
          status: 'not_ready',
          adapter: storeRef.current.adapterName,
          database: storeRef.current.databaseName,
          requestId: res.getHeader('X-Request-ID'),
        });
        return;
      }
      res.json({
        status: 'ready',
        adapter: storeRef.current.adapterName,
        database: storeRef.current.databaseName,
        requestId: res.getHeader('X-Request-ID'),
      });
    }),
  );

  // --- First-Run Setup Wizard Endpoints (token-gated, lock after completion) ---
  function isSetupWizardActiveForCount(userCount: number): boolean {
    if (SETUP_WIZARD_ENABLED) return true;
    return (
      IS_PROD &&
      !strictSchemaGate &&
      process.env.ENABLE_SETUP_WIZARD !== 'false' &&
      !isEphemeralLocalStore(storeRef.current) &&
      !serverCfg.isLocked() &&
      userCount === 0
    );
  }

  app.get(
    '/api/v1/setup/status',
    asyncHandler(async (_req, res) => {
      const userCount = await storeRef.current.countUsers().catch(() => 0);
      const wizardEnabled = isSetupWizardActiveForCount(userCount);
      const locked = !wizardEnabled || serverCfg.isLocked() || userCount > 0;
      const gate = await evaluateLiveMaintenanceGate();
      res.json({
        needsSetup: wizardEnabled && !locked,
        locked,
        wizardEnabled,
        tokenRequired: wizardEnabled && !locked,
        config: serverCfg.status(),
        maintenance: {
          active: gate.status === 'maintenance',
          reason: gate.reason ?? null,
          message: gate.status === 'maintenance' ? gate.message : '',
          schemaVersion: gate.dbSchemaVersion,
          targetSchemaVersion: gate.targetSchemaVersion,
          codeVersion: gate.codeVersion,
        },
      });
    }),
  );

  async function requireSetupGate(req: express.Request, res: express.Response): Promise<boolean> {
    const userCount = await storeRef.current.countUsers().catch(() => 0);
    const wizardEnabled = isSetupWizardActiveForCount(userCount);
    if (!wizardEnabled) {
      res.status(409).json({
        error: 'Initialization wizard is temporarily disabled; sign in with admin credentials or set ENABLE_SETUP_WIZARD=true',
        code: 'SETUP_DISABLED',
      });
      return false;
    }
    if (serverCfg.isLocked() || userCount > 0) {
      res.status(409).json({ error: 'Initial setup is already completed and locked', code: 'SETUP_LOCKED' });
      return false;
    }
    const headerTok = String(req.headers['x-setup-token'] || req.body?.setupToken || '');
    if (!setupTokenMgr.verify(headerTok)) {
      res.status(403).json({ error: 'Invalid or missing one-time setup token (check server stdout)', code: 'INVALID_SETUP_TOKEN' });
      return false;
    }
    return true;
  }

  app.post(
    '/api/v1/setup/verify-token',
    asyncHandler(async (req, res) => {
      if (!(await requireSetupGate(req, res))) return;
      res.json({ valid: true });
    }),
  );

  app.get(
    '/api/v1/setup/draft',
    asyncHandler(async (req, res) => {
      if (!(await requireSetupGate(req, res))) return;
      const saved = await storeRef.current.getWizardDraft('first-run');
      res.json(saved ? sanitizeDraftSecrets(saved) : defaultWizardDraft());
    }),
  );

  app.put(
    '/api/v1/setup/draft',
    asyncHandler(async (req, res) => {
      if (!(await requireSetupGate(req, res))) return;
      const body = (req.body ?? {}) as Partial<WizardDraftPayload>;
      if (body.database) {
        serverCfg.saveDatabaseConfig({
          adapter: normalizeAdapterKind(body.database.adapter),
          mongoDb: body.database.mongoDb || 'smart_attendance',
          mongoUri: typeof body.database.mongoUri === 'string' ? body.database.mongoUri : undefined,
          mysqlHost: typeof body.database.mysqlHost === 'string' ? body.database.mysqlHost : undefined,
          mysqlPort: typeof body.database.mysqlPort === 'number' ? body.database.mysqlPort : undefined,
          mysqlDatabase: typeof body.database.mysqlDatabase === 'string' ? body.database.mysqlDatabase : undefined,
          mysqlUser: typeof body.database.mysqlUser === 'string' ? body.database.mysqlUser : undefined,
          mysqlPassword: typeof body.database.mysqlPassword === 'string' ? body.database.mysqlPassword : undefined,
        });
      }
      if (body.email?.password && body.company?.slug) {
        serverCfg.saveSmtpPassword(body.company.slug, body.email.password);
      }
      const clean = sanitizeDraftSecrets(body);
      await storeRef.current.saveWizardDraft('first-run', clean);
      res.json(clean);
    }),
  );

  app.post(
    '/api/v1/setup/test-db',
    asyncHandler(async (req, res) => {
      if (!(await requireSetupGate(req, res))) return;
      const { adapter, mongoUri, mongoDb, mysqlHost, mysqlPort, mysqlDatabase, mysqlUser, mysqlPassword } = req.body ?? {};
      const decryptedMongo = serverCfg.getDecryptedMongoConfig();
      const decryptedMysql = serverCfg.getDecryptedMysqlConfig();
      const effectiveUri = typeof mongoUri === 'string' && mongoUri.trim() ? mongoUri.trim() : decryptedMongo.mongoUri;
      const effectiveDb = typeof mongoDb === 'string' && mongoDb.trim() ? mongoDb.trim() : decryptedMongo.mongoDb;
      const effectiveMysqlPassword =
        typeof mysqlPassword === 'string' && mysqlPassword.length > 0 ? mysqlPassword : decryptedMysql.password;
      const result = await testDatabaseConnectivity({
        adapter: String(adapter || 'memory'),
        mongoUri: effectiveUri,
        mongoDb: effectiveDb,
        mysqlHost: typeof mysqlHost === 'string' && mysqlHost.trim() ? mysqlHost.trim() : decryptedMysql.host,
        mysqlPort: typeof mysqlPort === 'number' && mysqlPort > 0 ? mysqlPort : decryptedMysql.port,
        mysqlDatabase:
          typeof mysqlDatabase === 'string' && mysqlDatabase.trim() ? mysqlDatabase.trim() : decryptedMysql.database,
        mysqlUser: typeof mysqlUser === 'string' && mysqlUser.trim() ? mysqlUser.trim() : decryptedMysql.user,
        mysqlPassword: effectiveMysqlPassword,
      });
      res.json(result);
    }),
  );

  app.post(
    '/api/v1/setup/test-email',
    asyncHandler(async (req, res) => {
      if (!(await requireSetupGate(req, res))) return;
      const clean = sanitizeDraftSecrets({ email: req.body }).email;
      const result = await testEmailConnectivity(clean);
      res.json(result);
    }),
  );

  app.post(
    '/api/v1/setup/apply',
    asyncHandler(async (req, res) => {
      if (!(await requireSetupGate(req, res))) return;
      const raw = (req.body ?? {}) as Partial<WizardDraftPayload>;
      const draft = sanitizeDraftSecrets(raw);
      const adminName = draft.admin.fullName;
      const adminEmail = draft.admin.email;
      const adminPassword = typeof raw.admin?.password === 'string' ? raw.admin.password : '';

      if (!adminName || adminName.length < 2 || !adminEmail.includes('@')) {
        res.status(400).json({ error: 'Valid SuperAdmin name and email are required', code: 'INVALID_ADMIN' });
        return;
      }
      const pwdErr = validatePasswordAgainstPolicy(adminPassword, draft.signInPolicy);
      if (pwdErr) {
        res.status(400).json({ error: pwdErr, code: 'WEAK_PASSWORD' });
        return;
      }

      // Persist encrypted DB credentials & switch active store if MongoDB or MySQL was configured
      const rawMongoUri = typeof raw.database?.mongoUri === 'string' ? raw.database.mongoUri.trim() : '';
      const rawMysqlPassword = typeof raw.database?.mysqlPassword === 'string' ? raw.database.mysqlPassword : '';
      const decryptedMongo = serverCfg.getDecryptedMongoConfig();
      const decryptedMysql = serverCfg.getDecryptedMysqlConfig();
      const effectiveUri = rawMongoUri || decryptedMongo.mongoUri;

      serverCfg.saveDatabaseConfig({
        adapter: draft.database.adapter,
        mongoDb: draft.database.mongoDb,
        mongoUri: rawMongoUri || undefined,
        mysqlHost: draft.database.mysqlHost,
        mysqlPort: draft.database.mysqlPort,
        mysqlDatabase: draft.database.mysqlDatabase,
        mysqlUser: draft.database.mysqlUser,
        mysqlPassword: rawMysqlPassword || undefined,
      });

      if (draft.database.adapter === 'mongo') {
        if (!effectiveUri) {
          res.status(400).json({ error: 'MongoDB URI is required for Mongo adapter', code: 'DB_URI_REQUIRED' });
          return;
        }
        if (storeRef.current.adapterName !== 'mongo' || rawMongoUri) {
          try {
            const nextStore = await MongoStore.connect(effectiveUri, draft.database.mongoDb);
            const prevStore = storeRef.current;
            storeRef.current = nextStore;
            await prevStore.close().catch(() => undefined);
          } catch (err) {
            res.status(400).json({
              error: `Could not connect to MongoDB: ${err instanceof Error ? err.message : String(err)}`,
              code: 'DB_CONNECT_FAILED',
            });
            return;
          }
        }
      } else if (draft.database.adapter === 'mysql') {
        const effHost = draft.database.mysqlHost || decryptedMysql.host;
        const effPort = draft.database.mysqlPort || decryptedMysql.port;
        const effDb = draft.database.mysqlDatabase || decryptedMysql.database;
        const effUser = draft.database.mysqlUser || decryptedMysql.user;
        const effPwd = rawMysqlPassword || decryptedMysql.password;
        if (!effHost || !effUser || !effDb) {
          res.status(400).json({ error: 'MySQL host, database name, and username are required', code: 'DB_CONFIG_REQUIRED' });
          return;
        }
        try {
          const nextStore = await MysqlStore.connect({
            host: effHost,
            port: effPort,
            database: effDb,
            user: effUser,
            password: effPwd,
          });
          const prevStore = storeRef.current;
          storeRef.current = nextStore;
          await prevStore.close().catch(() => undefined);
        } catch (err) {
          res.status(400).json({
            error: `Could not connect to MySQL: ${err instanceof Error ? err.message : String(err)}`,
            code: 'DB_CONNECT_FAILED',
          });
          return;
        }
      }

      if (raw.email?.password) {
        serverCfg.saveSmtpPassword(draft.company.slug, raw.email.password);
      }

      const company = await applyCompanyAndSites(storeRef.current, draft);
      let user = await storeRef.current.findUserByEmail(adminEmail);
      const nowIso = new Date().toISOString();
      if (!user) {
        user = {
          id: uuidv7(),
          companyId: company.id,
          email: adminEmail,
          employeeCode: 'SA-0001',
          fullName: adminName,
          passwordHash: hashPassword(adminPassword),
          role: 'SuperAdmin',
          active: true,
          createdAtUtc: nowIso,
        };
        await storeRef.current.createUser(user);
      }

      if (draft.seedSampleWorkspace) {
        const existingEmps = await storeRef.current.listEmployees(company.id, '', '');
        if (existingEmps.length === 0) {
          await seedInitialCompaniesAndData(storeRef.current, company.id, user.id, user.fullName, user.email, cipher);
        }
      }

      await storeRef.current.saveWizardDraft('first-run', draft);
      await executeUnifiedMigrationLifecycle({
        store: storeRef.current,
        runner: ctx.migrations,
        mode: 'migrate',
        executedBy: user.email,
        codeVersion: ctx.updates.getActiveCodeVersion(),
        ensureBaseSchema: storeRef.current.ensureSchema ? () => storeRef.current.ensureSchema!() : undefined,
      }).catch(() => undefined);
      invalidateGateCache();
      await storeRef.current.appendAudit({
        companyId: company.id,
        actorUserId: user.id,
        actorRole: 'SuperAdmin',
        action: 'setup.completed',
        targetType: 'company',
        targetId: company.id,
        summary: 'Completed 9-step first-run onboarding wizard and locked setup',
      });

      serverCfg.markLocked();
      setupTokenMgr.markLocked();

      const csrfTok = crypto.randomBytes(24).toString('hex');
      setCsrfCookie(req, res, csrfTok);
      const session = issueWorkspaceSession(ctx, req, res, user, company.signInPolicy.sessionTimeoutMinutes);
      await seedModuleSampleData(ctx);
      res.status(201).json({ ...session, company, csrfToken: csrfTok });
    }),
  );

  // --- SuperAdmin Add-Company Onboarding Wizard Endpoints (no DB step) ---
  app.get(
    '/api/v1/onboarding/draft',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (req, res) => {
      const key = `company:${req.principal!.userId}`;
      const saved = await storeRef.current.getWizardDraft(key);
      if (saved) {
        res.json(sanitizeDraftSecrets(saved));
        return;
      }
      const d = defaultWizardDraft();
      d.currentStep = 3;
      d.company = { ...d.company, name: '', slug: '' };
      d.admin = { fullName: '', email: '' };
      d.seedSampleWorkspace = false;
      res.json(d);
    }),
  );

  app.put(
    '/api/v1/onboarding/draft',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (req, res) => {
      const key = `company:${req.principal!.userId}`;
      const body = (req.body ?? {}) as Partial<WizardDraftPayload>;
      if (body.email?.password && body.company?.slug) {
        serverCfg.saveSmtpPassword(body.company.slug, body.email.password);
      }
      const clean = sanitizeDraftSecrets(body);
      await storeRef.current.saveWizardDraft(key, clean);
      res.json(clean);
    }),
  );

  app.post(
    '/api/v1/onboarding/test-email',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (req, res) => {
      const clean = sanitizeDraftSecrets({ email: req.body }).email;
      const result = await testEmailConnectivity(clean);
      res.json(result);
    }),
  );

  app.post(
    '/api/v1/onboarding/apply',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (req, res) => {
      const raw = (req.body ?? {}) as Partial<WizardDraftPayload>;
      if (!raw.company?.name || !raw.company.name.trim()) {
        res.status(400).json({ error: 'Company name is required', code: 'INVALID_COMPANY' });
        return;
      }
      const draft = sanitizeDraftSecrets(raw);
      if (raw.email?.password) {
        serverCfg.saveSmtpPassword(draft.company.slug, raw.email.password);
      }
      const company = await applyCompanyAndSites(storeRef.current, draft);

      // Optional CompanyAdmin user creation if provided in onboarding draft
      if (draft.admin.email && draft.admin.email.includes('@') && typeof raw.admin?.password === 'string' && raw.admin.password) {
        const pwdErr = validatePasswordAgainstPolicy(raw.admin.password, draft.signInPolicy);
        if (pwdErr) {
          res.status(400).json({ error: pwdErr, code: 'WEAK_PASSWORD' });
          return;
        }
        const existingUser = await storeRef.current.findUserByEmail(draft.admin.email);
        if (!existingUser) {
          await storeRef.current.createUser({
            id: uuidv7(),
            companyId: company.id,
            email: draft.admin.email,
            fullName: draft.admin.fullName || `${company.name} Admin`,
            passwordHash: hashPassword(raw.admin.password),
            role: 'CompanyAdmin',
            active: true,
            createdAtUtc: new Date().toISOString(),
          });
        }
      }

      await storeRef.current.saveWizardDraft(`company:${req.principal!.userId}`, draft);
      await storeRef.current.appendAudit({
        companyId: company.id,
        actorUserId: req.principal!.userId,
        actorRole: req.principal!.role,
        action: 'onboarding.company_applied',
        targetType: 'company',
        targetId: company.id,
        summary: `Applied onboarding wizard for company ${company.name}`,
      });
      res.status(201).json(company);
    }),
  );

  app.get(
    '/api/v1/auth/bootstrap-status',
    asyncHandler(async (_req, res) => {
      res.json({ needsBootstrap: SETUP_WIZARD_ENABLED && (await storeRef.current.countUsers()) === 0 });
    }),
  );

  app.post(
    '/api/v1/auth/bootstrap',
    asyncHandler(async (req, res) => {
      if ((await storeRef.current.countUsers()) > 0 || serverCfg.isLocked()) {
        res.status(409).json({ error: 'Workspace is already initialized', code: 'ALREADY_BOOTSTRAPPED' });
        return;
      }
      const { fullName, email, password, companyName, seedSampleWorkspace } = req.body ?? {};
      if (
        typeof fullName !== 'string' ||
        fullName.trim().length < 2 ||
        typeof email !== 'string' ||
        !email.includes('@') ||
        typeof password !== 'string' ||
        password.length < 10
      ) {
        res.status(400).json({ error: 'Provide full name, valid email, and password (min 10 chars)', code: 'INVALID_INPUT' });
        return;
      }
      const nowIso = new Date().toISOString();
      const companyId = uuidv7();
      const cName = typeof companyName === 'string' && companyName.trim() ? companyName.trim() : 'Demo';
      const cSlug = slugifyName(cName);
      await storeRef.current.createCompany({
        id: companyId,
        name: cName,
        slug: cSlug,
        appName: DEFAULT_APP_NAME,
        workSiteLabel: DEFAULT_WORK_SITE_LABEL,
        defaultTimezone: process.env.DEFAULT_TIMEZONE || 'Asia/Riyadh',
        ...defaultCompanyPolicies(),
        weekendDays: ['FRI', 'SAT'],
        retentionDays: 365,
        enabledModules: [...ALL_DEFAULT_MODULES],
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      });

      const userId = uuidv7();
      const cleanEmail = email.trim().toLowerCase();
      const user = {
        id: userId,
        companyId,
        email: cleanEmail,
        employeeCode: 'SA-0001',
        fullName: fullName.trim(),
        passwordHash: hashPassword(password),
        role: 'SuperAdmin' as Role,
        active: true,
        createdAtUtc: nowIso,
      };
      await storeRef.current.createUser(user);

      if (seedSampleWorkspace !== false) {
        await seedInitialCompaniesAndData(storeRef.current, companyId, userId, user.fullName, user.email, cipher);
      }
      await seedModuleSampleData(ctx);

      serverCfg.markLocked();
      setupTokenMgr.markLocked();

      await storeRef.current.appendAudit({
        companyId,
        actorUserId: userId,
        actorRole: 'SuperAdmin',
        action: 'auth.bootstrapped',
        targetType: 'user',
        targetId: userId,
        summary: 'Initial SuperAdmin account claimed',
      });

      const csrfTok = crypto.randomBytes(24).toString('hex');
      setCsrfCookie(req, res, csrfTok);
      const session = issueWorkspaceSession(ctx, req, res, user, 30);
      res.status(201).json({ ...session, csrfToken: csrfTok });
    }),
  );

  app.get('/api/v1/auth/csrf', (req, res) => {
    const tok = crypto.randomBytes(24).toString('hex');
    setCsrfCookie(req, res, tok);
    res.json({ csrfToken: tok });
  });

  app.post(
    '/api/v1/auth/direct-workspace',
    asyncHandler(async (req, res) => {
      if (!DIRECT_WORKSPACE_ENABLED) {
        res.status(403).json({ error: 'Direct workspace access is disabled', code: 'FORBIDDEN' });
        return;
      }
      const requestedRole = typeof req.body?.role === 'string' ? req.body.role : 'SuperAdmin';
      const user = await resolveDirectWorkspaceUser(storeRef.current, requestedRole);
      if (!user) {
        res.status(404).json({ error: 'Seeded workspace account unavailable', code: 'NOT_FOUND' });
        return;
      }
      const company = await storeRef.current.getCompanyById(user.companyId);
      const csrfTok = crypto.randomBytes(24).toString('hex');
      setCsrfCookie(req, res, csrfTok);
      const session = issueWorkspaceSession(ctx, req, res, user, company?.signInPolicy?.sessionTimeoutMinutes);
      res.json({ ...session, csrfToken: csrfTok, directWorkspace: true });
    }),
  );

  app.post(
    '/api/v1/auth/login',
    asyncHandler(async (req, res) => {
      const tStart = performance.now();
      const { companyCode, identifier, username, email, password } = req.body ?? {};
      const loginKey =
        typeof identifier === 'string' && identifier.trim()
          ? identifier.trim()
          : typeof username === 'string' && username.trim()
            ? username.trim()
            : typeof email === 'string'
              ? email.trim()
              : '';
      const rawCompanyCode = typeof companyCode === 'string' ? companyCode.trim() : '';
      const meta = getClientMeta(req);
      const redisCalls: RedisCallLog[] = [];

      const tRate0 = performance.now();
      const rlRes = await ctx.cache.checkRateLimit(`rl:login:${meta.ipAddress}`, 60, 300);
      if (rlRes.redisCall) redisCalls.push(rlRes.redisCall);
      const compositeOk = checkCompositeLoginLimit(meta.ipAddress, rawCompanyCode, loginKey);
      const rateLimitMs = Math.round(performance.now() - tRate0);

      if (!rlRes.allowed || !compositeOk) {
        const entry = {
          timestampUtc: new Date().toISOString(),
          companyCode: normalizeCompanyCode(rawCompanyCode) || rawCompanyCode || '_',
          outcome: 'rate_limited' as const,
          totalMs: Math.round(performance.now() - tStart),
          rateLimitMs,
          companyLookupMs: 0,
          userQueryMs: 0,
          passwordCheckMs: 0,
          onboardingCheckMs: 0,
          sessionCreateMs: 0,
          auditWriteMs: 0,
          sessionBackend: 'none' as const,
          redisCalls,
        };
        ctx.recordLoginDiagnostic(entry);
        console.log(`[AUTH_LOGIN_TIMING] ${JSON.stringify(entry)}`);
        res.status(429).json({ error: 'Too many login attempts, retry shortly', code: 'RATE_LIMITED' });
        return;
      }

      const activeDep = storeRef.current.adapterName || 'database';
      const gate = await evaluateLiveMaintenanceGate(true);
      if (gate.reason === 'DB_UNREACHABLE') {
        res.status(503).json({
          error: 'Unable to reach the configured database. Please check database connectivity or credentials.',
          code: 'DB_UNREACHABLE',
          dependency: activeDep,
          requestId: res.getHeader('X-Request-ID'),
        });
        return;
      }

      const tCompany0 = performance.now();
      let resolvedCompany: Company | null = null;
      try {
        resolvedCompany = rawCompanyCode
          ? await withTimeout(
              tenantResolver.resolveByCodeOrSlug(rawCompanyCode),
              5000,
              `Database (${activeDep}) company lookup timed out`,
            )
          : null;
      } catch (err) {
        const companyLookupMs = Math.round(performance.now() - tCompany0);
        const missingSchema = isMissingSchemaOrTableError(err);
        const c = classifyConnectionError(err);
        const entry = {
          timestampUtc: new Date().toISOString(),
          companyCode: normalizeCompanyCode(rawCompanyCode) || rawCompanyCode || '_',
          outcome: 'error' as const,
          totalMs: Math.round(performance.now() - tStart),
          rateLimitMs,
          companyLookupMs,
          userQueryMs: 0,
          passwordCheckMs: 0,
          onboardingCheckMs: 0,
          sessionCreateMs: 0,
          auditWriteMs: 0,
          sessionBackend: 'none' as const,
          redisCalls,
          note: missingSchema ? 'SCHEMA_NOT_BASELINED' : `companyLookup ${c.errorType}`,
        };
        ctx.recordLoginDiagnostic(entry);
        console.error(`[AUTH_LOGIN_TIMING] ${JSON.stringify(entry)}`);
        res.status(503).json({
          error: missingSchema
            ? 'Database schema is not initialized or baselined yet. Run migrations or restore the previous connection.'
            : c.message || `Database (${activeDep}) is unreachable during sign-in`,
          code: missingSchema ? 'SCHEMA_NOT_BASELINED' : 'DB_UNREACHABLE',
          dependency: activeDep,
          errorType: missingSchema ? undefined : c.errorType,
          advice: missingSchema
            ? 'Open System Updates or run `npm run migrate -- --baseline` to initialize the schema baseline.'
            : c.advice,
          requestId: res.getHeader('X-Request-ID'),
        });
        return;
      }
      const companyLookupMs = Math.round(performance.now() - tCompany0);

      let result: Awaited<ReturnType<typeof ctx.authProvider.authenticate>>;
      try {
        result = await withTimeout(
          ctx.authProvider.authenticate({
            companyCode: rawCompanyCode,
            identifier: loginKey,
            password: typeof password === 'string' ? password : '',
            preResolvedCompany: resolvedCompany,
          }),
          5000,
          `Database (${activeDep}) user authentication query timed out`,
        );
      } catch (err) {
        const missingSchema = isMissingSchemaOrTableError(err);
        const c = classifyConnectionError(err);
        const entry = {
          timestampUtc: new Date().toISOString(),
          companyCode: normalizeCompanyCode(rawCompanyCode) || rawCompanyCode || '_',
          outcome: 'error' as const,
          totalMs: Math.round(performance.now() - tStart),
          rateLimitMs,
          companyLookupMs,
          userQueryMs: Math.round(performance.now() - tCompany0 - companyLookupMs),
          passwordCheckMs: 0,
          onboardingCheckMs: 0,
          sessionCreateMs: 0,
          auditWriteMs: 0,
          sessionBackend: 'none' as const,
          redisCalls,
          note: missingSchema ? 'SCHEMA_NOT_BASELINED' : `userQuery ${c.errorType}`,
        };
        ctx.recordLoginDiagnostic(entry);
        console.error(`[AUTH_LOGIN_TIMING] ${JSON.stringify(entry)}`);
        res.status(503).json({
          error: missingSchema
            ? 'Database schema is not initialized or baselined yet. Run migrations or restore the previous connection.'
            : c.message || `Database (${activeDep}) is unreachable during sign-in`,
          code: missingSchema ? 'SCHEMA_NOT_BASELINED' : 'DB_UNREACHABLE',
          dependency: activeDep,
          errorType: missingSchema ? undefined : c.errorType,
          advice: missingSchema
            ? 'Open System Updates or run `npm run migrate -- --baseline` to initialize the schema baseline.'
            : c.advice,
          requestId: res.getHeader('X-Request-ID'),
        });
        return;
      }

      const userQueryMs = result.timings?.userQueryMs ?? 0;
      const passwordCheckMs = result.timings?.passwordCheckMs ?? 0;

      if (!result.ok || !result.user) {
        if (gate.status === 'maintenance') {
          const totalUsers = await storeRef.current.countUsers().catch(() => -1);
          if (totalUsers === 0) {
            const maintCode = classifyLoginMaintenanceCode(gate);
            res.status(503).json({
              error:
                maintCode === 'SCHEMA_NOT_BASELINED'
                  ? 'Database schema is not baselined and no administrator account exists yet. Run migrations with --baseline or complete first-run setup.'
                  : gate.message,
              code: maintCode,
              reason: gate.reason,
              schemaVersion: gate.dbSchemaVersion,
              codeVersion: gate.codeVersion,
              dependency: activeDep,
              requestId: res.getHeader('X-Request-ID'),
            });
            return;
          }
        }
        const tOnb0 = performance.now();
        if (resolvedCompany && (!result.code || result.code === 'INVALID_CREDENTIALS')) {
          const pendingCheck = await isPendingOnboardingLogin({
            invitations: ctx.invitations,
            companyId: resolvedCompany.id,
            identifier: loginKey,
          });
          if (pendingCheck.blocked) {
            const onboardingCheckMs = Math.round(performance.now() - tOnb0);
            const tAudit0 = performance.now();
            await withTimeout(
              storeRef.current.appendAudit({
                companyId: resolvedCompany.id,
                actorUserId: 'anonymous',
                actorRole: 'Anonymous',
                action: 'auth.onboarding_blocked',
                targetType: 'session',
                targetId: normalizeCompanyCode(rawCompanyCode) || 'unknown',
                summary: `Blocked login for pending onboarding candidate (${loginKey})`,
              }),
              2000,
              'Audit timeout',
            ).catch(() => undefined);
            const auditWriteMs = Math.round(performance.now() - tAudit0);
            const entry = {
              timestampUtc: new Date().toISOString(),
              companyCode: normalizeCompanyCode(rawCompanyCode) || rawCompanyCode || '_',
              outcome: 'blocked' as const,
              totalMs: Math.round(performance.now() - tStart),
              rateLimitMs,
              companyLookupMs,
              userQueryMs,
              passwordCheckMs,
              onboardingCheckMs,
              sessionCreateMs: 0,
              auditWriteMs,
              sessionBackend: 'none' as const,
              redisCalls,
            };
            ctx.recordLoginDiagnostic(entry);
            console.log(`[AUTH_LOGIN_TIMING] ${JSON.stringify(entry)}`);
            res.status(403).json({
              error: pendingCheck.reason || 'Your onboarding is pending approval.',
              code: 'ONBOARDING_PENDING_APPROVAL',
            });
            return;
          }
        }
        const onboardingCheckMs = Math.round(performance.now() - tOnb0);
        const auditCompanyId = resolvedCompany?.id ?? 'unknown';
        const tAudit0 = performance.now();
        await withTimeout(
          storeRef.current.appendAudit({
            companyId: auditCompanyId,
            actorUserId: 'anonymous',
            actorRole: 'Anonymous',
            action: 'auth.login_failed',
            targetType: 'session',
            targetId: normalizeCompanyCode(rawCompanyCode) || 'unknown',
            summary: `Failed sign-in attempt (${result.code || 'INVALID_CREDENTIALS'})`,
            after: {
              companyCode: normalizeCompanyCode(rawCompanyCode),
              identifier: loginKey,
              reason: result.code || 'INVALID_CREDENTIALS',
            },
          }),
          2000,
          'Audit timeout',
        ).catch(() => undefined);
        const auditWriteMs = Math.round(performance.now() - tAudit0);

        const entry = {
          timestampUtc: new Date().toISOString(),
          companyCode: normalizeCompanyCode(rawCompanyCode) || rawCompanyCode || '_',
          outcome: 'failed' as const,
          totalMs: Math.round(performance.now() - tStart),
          rateLimitMs,
          companyLookupMs,
          userQueryMs,
          passwordCheckMs,
          onboardingCheckMs,
          sessionCreateMs: 0,
          auditWriteMs,
          sessionBackend: 'none' as const,
          redisCalls,
          note: result.code,
        };
        ctx.recordLoginDiagnostic(entry);
        console.log(`[AUTH_LOGIN_TIMING] ${JSON.stringify(entry)}`);

        const status = result.code === 'LOCKED' ? 423 : result.code === 'POLICY_DENIED' ? 403 : 401;
        res.status(status).json({
          error:
            status === 401
              ? GENERIC_LOGIN_ERROR
              : result.error || GENERIC_LOGIN_ERROR,
          code: status === 401 ? 'INVALID_CREDENTIALS' : result.code || 'INVALID_CREDENTIALS',
          retryAfterSeconds: result.retryAfterSeconds,
        });
        return;
      }

      // Maintenance mode: SuperAdmin is always allowed to sign in to fix migrations/connections; non-SuperAdmin sees maintenance code
      if (gate.status === 'maintenance' && result.user.role !== 'SuperAdmin') {
        const maintCode = classifyLoginMaintenanceCode(gate);
        const entry = {
          timestampUtc: new Date().toISOString(),
          companyCode: normalizeCompanyCode(rawCompanyCode) || rawCompanyCode || '_',
          outcome: 'blocked' as const,
          totalMs: Math.round(performance.now() - tStart),
          rateLimitMs,
          companyLookupMs,
          userQueryMs,
          passwordCheckMs,
          onboardingCheckMs: 0,
          sessionCreateMs: 0,
          auditWriteMs: 0,
          sessionBackend: 'none' as const,
          redisCalls,
          note: `maintenance:${maintCode}`,
        };
        ctx.recordLoginDiagnostic(entry);
        res.status(503).json({
          error:
            maintCode === 'SCHEMA_NOT_BASELINED'
              ? 'System is in maintenance mode because the database schema has not been baselined yet. Please contact your SuperAdmin.'
              : 'System is temporarily in maintenance mode while database updates run. Please check back shortly.',
          code: maintCode,
          reason: gate.reason,
          schemaVersion: gate.dbSchemaVersion,
          codeVersion: gate.codeVersion,
          dependency: activeDep,
          requestId: res.getHeader('X-Request-ID'),
        });
        return;
      }

      const tOnb0 = performance.now();
      const emp = storeRef.current.findEmployeeByUserId
        ? await withTimeout(
            storeRef.current.findEmployeeByUserId(result.user.companyId, result.user.id),
            3000,
            'Employee lookup timed out',
          ).catch(() => null)
        : await storeRef.current
            .listEmployees(result.user.companyId, '', '')
            .then((rows) => rows.find((e) => e.userId === result.user!.id) ?? null)
            .catch(() => null);
      const pendingUserCheck = await isPendingOnboardingLogin({
        invitations: ctx.invitations,
        companyId: result.user.companyId,
        identifier: loginKey,
        userEmail: result.user.email,
        userId: result.user.id,
        employees: emp ? [emp] : [],
      });
      const onboardingCheckMs = Math.round(performance.now() - tOnb0);
      if (pendingUserCheck.blocked) {
        const entry = {
          timestampUtc: new Date().toISOString(),
          companyCode: normalizeCompanyCode(rawCompanyCode) || rawCompanyCode || '_',
          outcome: 'blocked' as const,
          totalMs: Math.round(performance.now() - tStart),
          rateLimitMs,
          companyLookupMs,
          userQueryMs,
          passwordCheckMs,
          onboardingCheckMs,
          sessionCreateMs: 0,
          auditWriteMs: 0,
          sessionBackend: 'none' as const,
          redisCalls,
        };
        ctx.recordLoginDiagnostic(entry);
        console.log(`[AUTH_LOGIN_TIMING] ${JSON.stringify(entry)}`);
        res.status(403).json({
          error: pendingUserCheck.reason || 'Your onboarding is pending approval.',
          code: 'ONBOARDING_PENDING_APPROVAL',
        });
        return;
      }

      const tSess0 = performance.now();
      const csrfTok = crypto.randomBytes(24).toString('hex');
      setCsrfCookie(req, res, csrfTok);
      const { rawToken, session: createdSession } = ctx.sessions.createWorkspaceSession({
        user: result.user,
        companyIdleMinutes: result.company?.signInPolicy?.sessionTimeoutMinutes,
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
      });
      setSessionCookie(req, res, rawToken, SESSION_COOKIE_MAX_AGE);
      const persistRes = await ctx.sessions.persistSessionAsync(createdSession);
      if (persistRes.redisCall) redisCalls.push(persistRes.redisCall);
      const sessionCreateMs = Math.round(performance.now() - tSess0);

      const tAudit0 = performance.now();
      await withTimeout(
        storeRef.current.appendAudit({
          companyId: result.user.companyId,
          actorUserId: result.user.id,
          actorRole: result.user.role,
          action: 'auth.user_logged_in',
          targetType: 'session',
          targetId: result.user.id,
          summary: `User signed in via ${ctx.authProvider.name} provider (backend=${persistRes.backend})`,
        }),
        2500,
        'Login audit write timed out',
      ).catch(() => undefined);
      const auditWriteMs = Math.round(performance.now() - tAudit0);

      const entry = {
        timestampUtc: new Date().toISOString(),
        companyCode: result.company?.code || normalizeCompanyCode(rawCompanyCode) || rawCompanyCode || '_',
        outcome: 'success' as const,
        totalMs: Math.round(performance.now() - tStart),
        rateLimitMs,
        companyLookupMs,
        userQueryMs,
        passwordCheckMs,
        onboardingCheckMs,
        sessionCreateMs,
        auditWriteMs,
        sessionBackend: persistRes.backend,
        redisCalls,
      };
      ctx.recordLoginDiagnostic(entry);
      console.log(`[AUTH_LOGIN_TIMING] ${JSON.stringify(entry)}`);

      res.json({
        user: {
          userId: result.user.id,
          companyId: result.user.companyId,
          email: result.user.email,
          fullName: result.user.fullName,
          role: result.user.role,
          assignedProjectIds: createdSession.assignedProjectIds,
          permissions: createdSession.permissions,
          mustChangePassword: createdSession.mustChangePassword,
          themePreference: createdSession.themePreference,
        },
        csrfToken: csrfTok,
        maintenance:
          gate.status === 'maintenance'
            ? {
                active: true,
                reason: gate.reason ?? null,
                message: gate.message,
                dbSchemaVersion: gate.dbSchemaVersion,
                targetSchemaVersion: gate.targetSchemaVersion,
                codeVersion: gate.codeVersion,
              }
            : { active: false },
      });
    }),
  );

  app.post(
    '/api/v1/auth/logout',
    optionalSessionMiddleware,
    asyncHandler(async (req, res) => {
      const cookies = parseCookies(req);
      const raw = cookies[SESSION_COOKIE];
      if (raw) {
        await ctx.sessions.revokeByRawTokenAsync(raw);
      }
      setSessionCookie(req, res, '', -1);
      setCsrfCookie(req, res, '', -1);
      res.status(204).end();
    }),
  );

  const MAINTENANCE_ALLOWED_MENU_PATHS = new Set(['/system/updates', '/settings/data-connections']);

  app.get(
    '/api/v1/auth/me',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const [company, userRecord, emp, gate] = await Promise.all([
        storeRef.current.getCompanyById(p.activeCompanyId).catch(() => null),
        storeRef.current.getUserById(p.userId).catch(() => null),
        storeRef.current.findEmployeeByUserId
          ? storeRef.current.findEmployeeByUserId(p.activeCompanyId, p.userId).catch(() => null)
          : storeRef.current
              .listEmployees(p.activeCompanyId, '', '')
              .then((rows) => rows.find((e) => e.userId === p.userId) ?? null)
              .catch(() => null),
        evaluateLiveMaintenanceGate(),
      ]);
      const photoStatus = emp?.photoStatus ?? 'none';
      const processedPhotoUrl =
        photoStatus === 'needs_review'
          ? '/api/v1/employees/photos/placeholder'
          : emp?.processedPhotoFileId
            ? `/api/v1/employees/photos/${encodeURIComponent(emp.processedPhotoFileId)}`
            : emp?.photoFileId
              ? `/api/v1/employees/photos/${encodeURIComponent(emp.photoFileId)}`
              : null;

      const {
        filterMenuForPrincipal,
        authorizeMenuRoute,
        LEGACY_ROUTE_REDIRECTS,
      } = await import('./server/store.ts');
      const { defaultFeatureFlagsMap } = await import('./server/version.ts');
      const flags = defaultFeatureFlagsMap(company?.featureFlags);
      let { menu, menuGroups } = filterMenuForPrincipal({
        role: p.role,
        permissions: p.permissions,
        company,
        pageMatrix: p.pageMatrix,
      });

      const maintenanceActive = gate.status === 'maintenance';
      if (maintenanceActive) {
        if (p.role === 'SuperAdmin') {
          menu = menu.filter((item) => MAINTENANCE_ALLOWED_MENU_PATHS.has(item.path));
          menuGroups = menuGroups
            .map((grp) => ({
              ...grp,
              items: grp.items.filter((item) => MAINTENANCE_ALLOWED_MENU_PATHS.has(item.path)),
            }))
            .filter((grp) => grp.items.length > 0);
        } else {
          menu = [];
          menuGroups = [];
        }
      }

      res.json({
        user: {
          userId: p.userId,
          companyId: p.activeCompanyId,
          email: p.email,
          fullName: p.fullName,
          role: p.role,
          projectScope: p.projectScope,
          departmentScope: p.departmentScope,
          allowedDepartments: p.allowedDepartments,
          sensitiveData: p.sensitiveData,
          assignedProjectIds: p.assignedProjectIds ?? emp?.assignedProjectIds ?? userRecord?.assignedProjectIds,
          permissions: p.permissions,
          pageMatrix: p.pageMatrix,
          mustChangePassword: p.mustChangePassword,
          themePreference: userRecord?.themePreference ?? 'system',
          processedPhotoUrl,
          photoStatus,
          photoConsentLine: company?.photoSettings?.consentLine || PHOTO_CONSENT_LINE,
          featureFlags: flags,
        },
        featureFlags: flags,
        hideSoonBadges: Boolean(company?.hideSoonBadges),
        menu,
        menuGroups,
        legacyRedirects: LEGACY_ROUTE_REDIRECTS,
        authorizeRouteSupported: typeof authorizeMenuRoute === 'function',
        maintenance: {
          active: maintenanceActive,
          reason: gate.reason ?? null,
          message: maintenanceActive ? gate.message : '',
          dbSchemaVersion: gate.dbSchemaVersion,
          targetSchemaVersion: gate.targetSchemaVersion,
          codeVersion: gate.codeVersion,
        },
      });
    }),
  );

  app.get(
    '/api/v1/menu/authorize',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const rawPath = String(req.query.path || '/');
      const [company, gate] = await Promise.all([
        storeRef.current.getCompanyById(p.activeCompanyId).catch(() => null),
        evaluateLiveMaintenanceGate(),
      ]);
      const { authorizeMenuRoute } = await import('./server/store.ts');
      const result = authorizeMenuRoute({
        rawPath,
        role: p.role,
        permissions: p.permissions,
        company,
        pageMatrix: p.pageMatrix,
      });
      if (!result.allowed) {
        res.status(result.statusCode).json({
          allowed: false,
          code: result.code,
          error: result.error,
          canonicalPath: result.canonicalPath,
          redirectedFrom: result.redirectedFrom,
        });
        return;
      }
      if (gate.status === 'maintenance') {
        if (p.role !== 'SuperAdmin') {
          res.status(503).json({
            allowed: false,
            code: 'MAINTENANCE_MODE',
            error: gate.message,
            canonicalPath: '/',
          });
          return;
        }
        const canonical = result.canonicalPath || rawPath;
        if (!MAINTENANCE_ALLOWED_MENU_PATHS.has(canonical)) {
          res.status(403).json({
            allowed: false,
            code: 'MAINTENANCE_MODE',
            error: 'Maintenance mode active: only System Updates and Data Connections are accessible.',
            canonicalPath: '/system/updates',
          });
          return;
        }
      }
      res.json({
        allowed: true,
        canonicalPath: result.canonicalPath,
        redirectedFrom: result.redirectedFrom,
        entry: result.entry,
      });
    }),
  );

  app.put(
    '/api/v1/auth/preferences',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const rawTheme = String(req.body?.themePreference || '').trim().toLowerCase();
      if (rawTheme !== 'light' && rawTheme !== 'dark' && rawTheme !== 'system') {
        res.status(400).json({ error: 'themePreference must be light, dark, or system', code: 'INVALID_THEME' });
        return;
      }
      const themePreference = rawTheme as ThemePreference;
      await storeRef.current.updateUserThemePreference(p.userId, themePreference);
      ctx.sessions.setThemePreference(p.userId, themePreference);
      await storeRef.current
        .appendAudit({
          companyId: p.activeCompanyId,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'auth.preferences_updated',
          targetType: 'user',
          targetId: p.userId,
          summary: `Updated theme preference to ${themePreference}`,
          after: { themePreference },
        })
        .catch(() => undefined);
      res.json({ themePreference });
    }),
  );

  app.get('/api/v1/modules', authMiddleware, (_req, res) => {
    res.json({ items: REGISTERED_MODULES });
  });

  async function testDatabaseDelegate(body: Record<string, unknown>) {
    const decryptedMongo = serverCfg.getDecryptedMongoConfig();
    const decryptedMysql = serverCfg.getDecryptedMysqlConfig();
    const decryptedPg = serverCfg.getDecryptedPostgresConfig();
    const effectiveUri =
      typeof body.mongoUri === 'string' && body.mongoUri.trim() ? body.mongoUri.trim() : decryptedMongo.mongoUri;
    const effectiveDb =
      typeof body.mongoDb === 'string' && body.mongoDb.trim() ? body.mongoDb.trim() : decryptedMongo.mongoDb;
    const effectiveMysqlPassword =
      typeof body.mysqlPassword === 'string' && body.mysqlPassword.length > 0
        ? body.mysqlPassword
        : decryptedMysql.password;
    const effectivePgPassword =
      typeof body.postgresPassword === 'string' && body.postgresPassword.length > 0
        ? body.postgresPassword
        : decryptedPg.password;

    return testDatabaseConnectivity({
      adapter: String(body.adapter || serverCfg.status().dbAdapter || 'memory'),
      mongoUri: effectiveUri,
      mongoDb: effectiveDb,
      mysqlHost:
        typeof body.mysqlHost === 'string' && body.mysqlHost.trim() ? body.mysqlHost.trim() : decryptedMysql.host,
      mysqlPort: typeof body.mysqlPort === 'number' && body.mysqlPort > 0 ? body.mysqlPort : decryptedMysql.port,
      mysqlDatabase:
        typeof body.mysqlDatabase === 'string' && body.mysqlDatabase.trim()
          ? body.mysqlDatabase.trim()
          : decryptedMysql.database,
      mysqlUser:
        typeof body.mysqlUser === 'string' && body.mysqlUser.trim() ? body.mysqlUser.trim() : decryptedMysql.user,
      mysqlPassword: effectiveMysqlPassword,
      mysqlTls: typeof body.mysqlTls === 'boolean' ? body.mysqlTls : decryptedMysql.tls,
      postgresUri:
        typeof body.postgresUri === 'string' && body.postgresUri.trim() ? body.postgresUri.trim() : decryptedPg.uri,
      postgresDirectUri:
        typeof body.postgresDirectUri === 'string' && body.postgresDirectUri.trim()
          ? body.postgresDirectUri.trim()
          : decryptedPg.directUri,
      postgresHost:
        typeof body.postgresHost === 'string' && body.postgresHost.trim() ? body.postgresHost.trim() : decryptedPg.host,
      postgresPort:
        typeof body.postgresPort === 'number' && body.postgresPort > 0 ? body.postgresPort : decryptedPg.port,
      postgresDatabase:
        typeof body.postgresDatabase === 'string' && body.postgresDatabase.trim()
          ? body.postgresDatabase.trim()
          : decryptedPg.database,
      postgresUser:
        typeof body.postgresUser === 'string' && body.postgresUser.trim() ? body.postgresUser.trim() : decryptedPg.user,
      postgresPassword: effectivePgPassword,
      postgresTls: typeof body.postgresTls === 'boolean' ? body.postgresTls : decryptedPg.tls,
      postgresAllowSelfSigned:
        typeof body.postgresAllowSelfSigned === 'boolean'
          ? body.postgresAllowSelfSigned
          : decryptedPg.allowSelfSigned,
      postgresMaxConnections:
        typeof body.postgresMaxConnections === 'number' && body.postgresMaxConnections > 0
          ? body.postgresMaxConnections
          : decryptedPg.maxConnections,
    });
  }

  async function verifyAndSwitchDatabase(
    body: Record<string, unknown>,
    actor: { userId: string; sessionId: string; email: string; role: string; activeCompanyId: string },
  ): Promise<{
    adapter: DbAdapterKind;
    databaseName: string;
    activeCompanyId?: string;
    requiresAdopt?: boolean;
    schemaDiff?: SchemaDiffReport;
    message?: string;
    verification: SafeSwitchVerification;
  }> {
    const targetAdapter = normalizeAdapterKind(body.adapter);
    const decryptedMongo = serverCfg.getDecryptedMongoConfig();
    const decryptedMysql = serverCfg.getDecryptedMysqlConfig();
    const decryptedPg = serverCfg.getDecryptedPostgresConfig();

    const rawMongoUri = typeof body.mongoUri === 'string' ? body.mongoUri.trim() : '';
    const effMongoDb =
      typeof body.mongoDb === 'string' && body.mongoDb.trim() ? body.mongoDb.trim() : decryptedMongo.mongoDb;
    const effMongoUri = rawMongoUri || decryptedMongo.mongoUri;

    const effMysqlHost =
      typeof body.mysqlHost === 'string' && body.mysqlHost.trim() ? body.mysqlHost.trim() : decryptedMysql.host;
    const effMysqlPort =
      typeof body.mysqlPort === 'number' && body.mysqlPort > 0 && body.mysqlPort <= 65535
        ? body.mysqlPort
        : decryptedMysql.port;
    const effMysqlDatabase =
      typeof body.mysqlDatabase === 'string' && body.mysqlDatabase.trim()
        ? body.mysqlDatabase.trim()
        : decryptedMysql.database;
    const effMysqlUser =
      typeof body.mysqlUser === 'string' && body.mysqlUser.trim() ? body.mysqlUser.trim() : decryptedMysql.user;
    const rawMysqlPwd = typeof body.mysqlPassword === 'string' ? body.mysqlPassword : '';
    const effMysqlPwd = rawMysqlPwd || decryptedMysql.password;
    const effMysqlTls = typeof body.mysqlTls === 'boolean' ? body.mysqlTls : Boolean(decryptedMysql.tls);

    const rawPgUri = typeof body.postgresUri === 'string' ? body.postgresUri.trim() : '';
    const effPgUri = rawPgUri || decryptedPg.uri;
    const rawPgDirectUri = typeof body.postgresDirectUri === 'string' ? body.postgresDirectUri.trim() : '';
    const effPgDirectUri = rawPgDirectUri || decryptedPg.directUri;
    const effPgHost =
      typeof body.postgresHost === 'string' && body.postgresHost.trim() ? body.postgresHost.trim() : decryptedPg.host;
    const effPgPort =
      typeof body.postgresPort === 'number' && body.postgresPort > 0 && body.postgresPort <= 65535
        ? body.postgresPort
        : decryptedPg.port;
    const effPgDb =
      typeof body.postgresDatabase === 'string' && body.postgresDatabase.trim()
        ? body.postgresDatabase.trim()
        : decryptedPg.database;
    const effPgUser =
      typeof body.postgresUser === 'string' && body.postgresUser.trim() ? body.postgresUser.trim() : decryptedPg.user;
    const rawPgPwd = typeof body.postgresPassword === 'string' ? body.postgresPassword : '';
    const effPgPwd = rawPgPwd || decryptedPg.password;
    const effPgTls = typeof body.postgresTls === 'boolean' ? body.postgresTls : Boolean(decryptedPg.tls);
    const effPgAllowSelfSigned =
      typeof body.postgresAllowSelfSigned === 'boolean' ? body.postgresAllowSelfSigned : Boolean(decryptedPg.allowSelfSigned);
    const effPgMaxConnections =
      typeof body.postgresMaxConnections === 'number' && body.postgresMaxConnections >= 1
        ? body.postgresMaxConnections
        : decryptedPg.maxConnections;

    const prevAdapter = storeRef.current.adapterName as DbAdapterKind;

    return performVerifyAndSwitchDatabase({
      targetAdapter,
      body,
      actor,
      storeRef,
      ctx,
      serverCfg,
      invalidateGateCache,
      connectCandidateStore: async () => {
        if (targetAdapter === 'mongo') {
          if (!effMongoUri) {
            throw Object.assign(new Error('MongoDB URI is required for MongoDB adapter'), { code: 'DB_URI_REQUIRED' });
          }
          return MongoStore.connect(effMongoUri, effMongoDb);
        }
        if (targetAdapter === 'mysql') {
          if (!effMysqlHost || !effMysqlUser || !effMysqlDatabase) {
            throw Object.assign(new Error('MySQL host, database name, and username are required'), {
              code: 'DB_CONFIG_REQUIRED',
            });
          }
          return MysqlStore.connect(
            {
              host: effMysqlHost,
              port: effMysqlPort,
              database: effMysqlDatabase,
              user: effMysqlUser,
              password: effMysqlPwd,
              tls: effMysqlTls,
            },
            { skipAutoSchema: true },
          );
        }
        if (targetAdapter === 'postgres') {
          if (!effPgUri && (!effPgHost || !effPgUser || !effPgDb)) {
            throw Object.assign(new Error('PostgreSQL connection URI or host, database, and user are required'), {
              code: 'DB_CONFIG_REQUIRED',
            });
          }
          return PostgresStore.connect(
            {
              uri: effPgUri || undefined,
              directUri: effPgDirectUri || undefined,
              host: effPgHost,
              port: effPgPort,
              database: effPgDb,
              user: effPgUser,
              password: effPgPwd,
              tls: effPgTls,
              allowSelfSigned: effPgAllowSelfSigned,
              maxConnections: effPgMaxConnections,
            },
            { skipAutoSchema: true },
          );
        }
        if (targetAdapter === 'duckdb') {
          const duckCfg = serverCfg.getDuckDbConfig();
          return DuckDbStore.create({
            mode: duckCfg.mode,
            filePath: duckCfg.path,
            memoryLimit: duckCfg.memoryLimit,
            threads: duckCfg.threads,
            tempDir: duckCfg.tempDir,
          });
        }
        return new MemoryStore('./data/companies.json');
      },
      onPersistConfig: () => {
        serverCfg.saveDatabaseConfig({
          adapter: targetAdapter,
          setActiveAdapter: true,
          recordPreviousAdapter: prevAdapter,
          mongoDb: effMongoDb,
          mongoUri: rawMongoUri || undefined,
          mysqlHost: effMysqlHost,
          mysqlPort: effMysqlPort,
          mysqlDatabase: effMysqlDatabase,
          mysqlUser: effMysqlUser,
          mysqlPassword: rawMysqlPwd || undefined,
          mysqlTls: effMysqlTls,
          postgresUri: rawPgUri || undefined,
          postgresDirectUri: rawPgDirectUri || undefined,
          postgresHost: effPgHost,
          postgresPort: effPgPort,
          postgresDatabase: effPgDb,
          postgresUser: effPgUser,
          postgresPassword: rawPgPwd || undefined,
          postgresTls: effPgTls,
          postgresAllowSelfSigned: effPgAllowSelfSigned,
          postgresMaxConnections: effPgMaxConnections,
        });
      },
      afterSwitchSuccess: async () => {
        if (isEphemeralLocalStore(storeRef.current)) {
          await seedModuleSampleData(ctx);
        }
      },
    });
  }

  async function switchBackDatabase(actor: {
    userId: string;
    sessionId: string;
    email: string;
    role: string;
    activeCompanyId: string;
  }): Promise<{
    adapter: DbAdapterKind;
    databaseName: string;
    activeCompanyId?: string;
    switchedBackFrom?: DbAdapterKind;
  }> {
    const currentAdapter = storeRef.current.adapterName as DbAdapterKind;
    const prevAdapter = serverCfg.status().previousDbAdapter;
    if (!prevAdapter || prevAdapter === currentAdapter) {
      throw Object.assign(new Error('No previous database adapter is available for one-click switch-back.'), {
        code: 'NO_PREVIOUS_ADAPTER',
      });
    }
    const switched = await verifyAndSwitchDatabase({ adapter: prevAdapter }, actor);
    return {
      adapter: switched.adapter,
      databaseName: switched.databaseName,
      activeCompanyId: switched.activeCompanyId,
      switchedBackFrom: currentAdapter,
    };
  }

  // --- SuperAdmin Live Database Engine & Connection Endpoints (MongoDB / MySQL / PostgreSQL / In-Memory) ---
  app.get(
    '/api/v1/system/database',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (_req, res) => {
      res.json({
        activeAdapter: storeRef.current.adapterName,
        activeDatabase: storeRef.current.databaseName,
        previousAdapter: serverCfg.status().previousDbAdapter ?? null,
        config: serverCfg.status(),
      });
    }),
  );

  app.post(
    '/api/v1/system/database/test',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (req, res) => {
      const result = await testDatabaseDelegate((req.body ?? {}) as Record<string, unknown>);
      res.json(result);
    }),
  );

  app.post(
    '/api/v1/system/database/apply',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      try {
        const applied = await verifyAndSwitchDatabase((req.body ?? {}) as Record<string, unknown>, {
          userId: p.userId,
          sessionId: p.sessionId,
          email: p.email,
          role: p.role,
          activeCompanyId: p.activeCompanyId,
        });
        res.json({
          activeAdapter: applied.adapter,
          activeDatabase: applied.databaseName,
          activeCompanyId: applied.activeCompanyId,
          verification: applied.verification,
          config: serverCfg.status(),
          message: `Verified and switched active database to ${applied.adapter} (${applied.databaseName})`,
        });
      } catch (err) {
        const c = classifyConnectionError(err);
        const errCode = (err as { code?: string })?.code || 'DB_CONNECT_FAILED';
        const isConn = c.errorType !== 'unknown';
        res.status(isConn ? 503 : 400).json({
          error: c.message || (err instanceof Error ? err.message : String(err)),
          code: errCode,
          errorType: c.errorType,
          advice: c.advice,
          verification: (err as { verification?: SafeSwitchVerification })?.verification,
        });
      }
    }),
  );

  app.get(
    '/api/v1/companies',
    authMiddleware,
    requirePermission('companies:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (p.role === 'SuperAdmin') {
        const list = await storeRef.current.listCompanies();
        res.json({ items: list.map(sanitizeCompanyForClient) });
        return;
      }
      const c = await storeRef.current.getCompanyById(p.companyId);
      res.json({ items: c ? [sanitizeCompanyForClient(c)] : [] });
    }),
  );

  app.post(
    '/api/v1/companies',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (req, res) => {
      const { name, slug, code, appName, workSiteLabel, defaultTimezone, weekendDays, retentionDays } = req.body ?? {};
      if (typeof name !== 'string' || !name.trim() || typeof slug !== 'string' || !slug.trim()) {
        res.status(400).json({ error: 'Company name and slug are required', code: 'INVALID_COMPANY' });
        return;
      }
      const cleanSlug = slug.trim().toLowerCase();
      if (await storeRef.current.findCompanyBySlug(cleanSlug)) {
        res.status(409).json({ error: 'Company slug already exists', code: 'DUPLICATE_SLUG' });
        return;
      }
      let cleanCode: string | undefined;
      if (code !== undefined && String(code).trim()) {
        cleanCode = normalizeCompanyCode(String(code));
        if (!isValidCompanyCode(cleanCode)) {
          res.status(400).json({ error: 'Company code must be 4 to 5 uppercase letters (A-Z)', code: 'INVALID_COMPANY_CODE' });
          return;
        }
        if (cleanCode === DEMO_COMPANY_CODE) {
          res.status(409).json({ error: 'Company code DEMO is reserved for the demo company', code: 'RESERVED_COMPANY_CODE' });
          return;
        }
        if (await storeRef.current.findCompanyByCode(cleanCode)) {
          res.status(409).json({ error: `Company code ${cleanCode} already exists`, code: 'DUPLICATE_COMPANY_CODE' });
          return;
        }
      }
      const tz = typeof defaultTimezone === 'string' && defaultTimezone.trim() ? defaultTimezone.trim() : 'Asia/Riyadh';
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
      } catch {
        res.status(400).json({ error: 'Invalid IANA timezone', code: 'INVALID_TIMEZONE' });
        return;
      }
      const nowIso = new Date().toISOString();
      const company: Company = {
        id: uuidv7(),
        name: name.trim(),
        slug: cleanSlug,
        ...(cleanCode ? { code: cleanCode } : {}),
        appName: typeof appName === 'string' && appName.trim() ? appName.trim() : DEFAULT_APP_NAME,
        workSiteLabel:
          typeof workSiteLabel === 'string' && workSiteLabel.trim() ? workSiteLabel.trim() : DEFAULT_WORK_SITE_LABEL,
        isDemo: false,
        defaultTimezone: tz,
        ...defaultCompanyPolicies(),
        weekendDays: Array.isArray(weekendDays) && weekendDays.length ? weekendDays.map(String) : ['FRI', 'SAT'],
        retentionDays: typeof retentionDays === 'number' && retentionDays >= 30 ? retentionDays : 365,
        enabledModules: [...ALL_DEFAULT_MODULES],
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };
      await storeRef.current.createCompany(company);
      await seedModuleSampleData(ctx);
      await storeRef.current.appendAudit({
        companyId: company.id,
        actorUserId: req.principal!.userId,
        actorRole: req.principal!.role,
        action: 'companies.created',
        targetType: 'company',
        targetId: company.id,
        summary: `Created tenant company ${company.name}`,
      });
      res.status(201).json(sanitizeCompanyForClient(company));
    }),
  );

  const companyRouter = createCompanyRouter({
    ctx,
    authMiddleware,
    requirePermission,
    asyncHandler,
    getStore: () => storeRef.current,
  });
  app.use('/api/v1', companyRouter);
  app.use('/api', (req, res, next) => {
    if (/^\/companies\/[^/]+\/document-vault(\/|$)/.test(req.path)) {
      companyRouter(req, res, next);
      return;
    }
    next();
  });

  app.get(
    '/api/v1/companies/:companyId/template',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const p = req.principal!;
      if (p.role !== 'SuperAdmin' && p.companyId !== companyId) {
        res.status(403).json({ error: 'Cannot export another company template', code: 'TENANT_FORBIDDEN' });
        return;
      }
      const existing = await storeRef.current.getCompanyById(companyId);
      if (!existing) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      res.json({
        schemaVersion: '1.0',
        exportedAtUtc: new Date().toISOString(),
        defaultTimezone: existing.defaultTimezone,
        defaultLanguage: existing.defaultLanguage,
        weekendDays: [...existing.weekendDays],
        retentionDays: existing.retentionDays,
        enabledModules: [...existing.enabledModules],
        departments: [...existing.departments],
        defaultShift: existing.defaultShift,
        signInPolicy: existing.signInPolicy,
        emailSettings: { ...existing.emailSettings, hasPassword: false },
      });
    }),
  );

  app.post(
    '/api/v1/companies/:companyId/template/import',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const p = req.principal!;
      if (p.role !== 'SuperAdmin' && p.companyId !== companyId) {
        res.status(403).json({ error: 'Cannot import template into another company', code: 'TENANT_FORBIDDEN' });
        return;
      }
      const existing = await storeRef.current.getCompanyById(companyId);
      if (!existing) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const tpl = req.body ?? {};
      const tz = typeof tpl.defaultTimezone === 'string' && tpl.defaultTimezone.trim() ? tpl.defaultTimezone.trim() : existing.defaultTimezone;
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
      } catch {
        res.status(400).json({ error: 'Template contains invalid IANA timezone', code: 'INVALID_TIMEZONE' });
        return;
      }
      existing.defaultTimezone = tz;
      existing.defaultLanguage = tpl.defaultLanguage === 'ar' ? 'ar' : 'en';
      if (Array.isArray(tpl.weekendDays) && tpl.weekendDays.length) {
        existing.weekendDays = tpl.weekendDays.map((d: unknown) => String(d).toUpperCase());
      }
      if (typeof tpl.retentionDays === 'number' && tpl.retentionDays >= 30) {
        existing.retentionDays = tpl.retentionDays;
      }
      if (Array.isArray(tpl.enabledModules)) {
        const next = new Set<string>(tpl.enabledModules.map((m: unknown) => String(m)));
        next.add('companies');
        next.add('auth');
        existing.enabledModules = Array.from(next);
      }
      if (Array.isArray(tpl.departments)) {
        existing.departments = tpl.departments.map((d: unknown) => String(d).trim()).filter(Boolean);
      }
      if (tpl.defaultShift && typeof tpl.defaultShift === 'object') {
        existing.defaultShift = {
          startLocal: String(tpl.defaultShift.startLocal || existing.defaultShift.startLocal),
          endLocal: String(tpl.defaultShift.endLocal || existing.defaultShift.endLocal),
          graceMinutes: Number(tpl.defaultShift.graceMinutes ?? existing.defaultShift.graceMinutes),
        };
      }
      if (tpl.signInPolicy && typeof tpl.signInPolicy === 'object') {
        existing.signInPolicy = {
          allowEmail: tpl.signInPolicy.allowEmail !== false,
          allowEmployeeId: tpl.signInPolicy.allowEmployeeId !== false,
          minPasswordLength: Math.max(8, Number(tpl.signInPolicy.minPasswordLength) || 10),
          requireUppercase: tpl.signInPolicy.requireUppercase !== false,
          requireNumber: tpl.signInPolicy.requireNumber !== false,
          sessionTimeoutMinutes: Math.max(5, Number(tpl.signInPolicy.sessionTimeoutMinutes) || 15),
          ssoStatus: 'coming_soon',
        };
      }
      if (tpl.emailSettings && typeof tpl.emailSettings === 'object') {
        existing.emailSettings = {
          enabled: Boolean(tpl.emailSettings.enabled),
          provider: String(tpl.emailSettings.provider || 'smtp'),
          host: String(tpl.emailSettings.host || ''),
          port: Number(tpl.emailSettings.port || 587),
          username: String(tpl.emailSettings.username || ''),
          fromEmail: String(tpl.emailSettings.fromEmail || ''),
          useTls: tpl.emailSettings.useTls !== false,
          hasPassword: existing.emailSettings.hasPassword,
        };
      }
      existing.updatedAtUtc = new Date().toISOString();
      await storeRef.current.updateCompany(existing);
      await storeRef.current.appendAudit({
        companyId: existing.id,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'companies.template_imported',
        targetType: 'company',
        targetId: existing.id,
        summary: 'Imported company configuration template',
      });
      res.json(existing);
    }),
  );

  app.use(
    '/api/v1',
    createWorkSiteRouter({
      ctx,
      authMiddleware,
      requireModule: (moduleId: string) => requireModule(storeRef, moduleId),
      requirePermission,
      asyncHandler,
      getStore: () => storeRef.current,
    }),
  );

  app.post(
    '/api/v1/employees',
    authMiddleware,
    requireModule(storeRef, 'employees'),
    requirePermission('employees:write'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const { fullName, email, employeeCode, role, employeeType, contractorId, assignedProjectIds, department, workSiteId, nationalId, mobile, consentAccepted, consentVersion, password } = req.body ?? {};
      if (!consentAccepted || typeof fullName !== 'string' || !fullName.trim() || typeof nationalId !== 'string' || !nationalId.trim() || typeof mobile !== 'string' || !mobile.trim() || typeof email !== 'string' || !email.includes('@')) {
        res.status(400).json({ error: 'Full name, email, national ID, mobile, and consent confirmation are required', code: 'INVALID_EMPLOYEE' });
        return;
      }
      const nidHash = cipher.searchHash(nationalId);
      const cleanEmail = email.trim().toLowerCase();
      if (await storeRef.current.hasDuplicateEmployee(cid, nidHash, cleanEmail)) {
        res.status(409).json({ error: 'Employee with this national ID or email already exists in company', code: 'DUPLICATE_EMPLOYEE' });
        return;
      }
      const [company, companyRoles] = await Promise.all([
        storeRef.current.getCompanyById(cid),
        storeRef.current.listCompanyRoles(cid),
      ]);
      const activeRoleKeys = new Set(companyRoles.filter((r) => r.active).map((r) => r.key));
      const builtinRoleKeys = new Set([
        'CompanyAdmin',
        'ProjectAdmin',
        'ProjectManager',
        'HR',
        'Manager',
        'Employee',
        'AssetManager',
        'StoreKeeper',
        'ProjectITAdmin',
        'DepartmentHead',
        'Auditor',
      ]);
      const now = new Date();
      const nowIso = now.toISOString();
      const retentionUntilUtc = new Date(now.getTime() + (company?.retentionDays || 365) * 86400_000).toISOString();
      const assignedRole: Role = (
        typeof role === 'string' && (activeRoleKeys.has(role) || builtinRoleKeys.has(role)) ? role : 'Employee'
      ) as Role;
      const resolvedEmpType: 'TDC' | 'Contractor' = employeeType === 'Contractor' ? 'Contractor' : 'TDC';
      const resolvedContractorId =
        resolvedEmpType === 'Contractor' && typeof contractorId === 'string' && contractorId.trim()
          ? contractorId.trim()
          : undefined;
      const cleanCode = typeof employeeCode === 'string' && employeeCode.trim() ? employeeCode.trim().toUpperCase() : undefined;
      const primarySiteId = typeof workSiteId === 'string' ? workSiteId : '';
      const cleanAssignedProjects = Array.isArray(assignedProjectIds)
        ? Array.from(new Set(assignedProjectIds.map(String).filter(Boolean)))
        : (assignedRole === 'ProjectAdmin' || assignedRole === 'ProjectManager' || assignedRole === 'ProjectITAdmin' || assignedRole === 'StoreKeeper' || assignedRole === 'DepartmentHead') && primarySiteId
          ? [primarySiteId]
          : undefined;

      const userId = uuidv7();
      if (typeof password === 'string' && password.length > 0) {
        const policy = company?.signInPolicy ?? defaultCompanyPolicies().signInPolicy;
        const pwdErr = validatePasswordAgainstPolicy(password, policy);
        if (pwdErr) {
          res.status(400).json({ error: pwdErr, code: 'WEAK_PASSWORD' });
          return;
        }
        await storeRef.current.createUser({
          id: userId,
          companyId: cid,
          email: cleanEmail,
          employeeCode: cleanCode,
          fullName: fullName.trim(),
          passwordHash: hashPassword(password),
          role: assignedRole,
          ...(cleanAssignedProjects ? { assignedProjectIds: cleanAssignedProjects } : {}),
          active: true,
          createdAtUtc: nowIso,
        });
      }

      const emp = {
        id: uuidv7(),
        companyId: cid,
        userId,
        employeeCode: cleanCode,
        fullName: fullName.trim(),
        email: cleanEmail,
        role: assignedRole,
        employeeType: resolvedEmpType,
        ...(resolvedContractorId ? { contractorId: resolvedContractorId } : {}),
        ...(cleanAssignedProjects ? { assignedProjectIds: cleanAssignedProjects } : {}),
        department: typeof department === 'string' && department.trim() ? department.trim() : 'Operations',
        workSiteId: primarySiteId,
        nationalIdEncrypted: cipher.encrypt(nationalId),
        nationalIdHash: nidHash,
        nationalIdMasked: cipher.maskTail(nationalId, 4),
        mobileEncrypted: cipher.encrypt(mobile),
        mobileHash: cipher.searchHash(mobile),
        mobileMasked: cipher.maskTail(mobile, 4),
        consentRecordedAtUtc: nowIso,
        consentVersion: typeof consentVersion === 'string' && consentVersion ? consentVersion : 'v1.0',
        retentionUntilUtc,
        active: true,
        photoStatus: 'none' as const,
        createdAtUtc: nowIso,
      };
      await storeRef.current.createEmployee(emp);
      await storeRef.current.appendAudit({
        companyId: cid,
        actorUserId: req.principal!.userId,
        actorRole: req.principal!.role,
        action: 'employees.created',
        targetType: 'employee',
        targetId: emp.id,
        summary: 'Onboarded employee with encrypted PII and recorded consent',
      });
      res.status(201).json({
        id: emp.id,
        companyId: emp.companyId,
        userId: emp.userId,
        employeeCode: emp.employeeCode,
        fullName: emp.fullName,
        email: emp.email,
        role: emp.role,
        employeeType: emp.employeeType,
        contractorId: emp.contractorId ?? null,
        assignedProjectIds: emp.assignedProjectIds,
        department: emp.department,
        workSiteId: emp.workSiteId,
        photoStatus: emp.photoStatus,
        processedPhotoUrl: null,
        nationalIdMasked: emp.nationalIdMasked,
        mobileMasked: emp.mobileMasked,
        consentRecordedAtUtc: emp.consentRecordedAtUtc,
        consentVersion: emp.consentVersion,
        retentionUntilUtc: emp.retentionUntilUtc,
        active: emp.active,
      });
    }),
  );

  app.get(
    '/api/v1/attendance',
    authMiddleware,
    requireModule(storeRef, 'attendance'),
    requirePermission('attendance:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const workSiteFilter = typeof req.query.workSiteId === 'string' && req.query.workSiteId.trim() ? req.query.workSiteId.trim() : '';
      const employees = await storeRef.current.listEmployees(cid, '', '');
      const visibleSet = getVisibleTeamUserIds(p, employees);
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (workSiteFilter && allowedProjects && !allowedProjects.has(workSiteFilter)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const empByUserId = new Map(employees.map((e) => [e.userId, e]));
      const all = await storeRef.current.listAttendance(cid, p.role === 'Employee' ? p.userId : undefined);
      const items = all
        .filter((rec) => {
          if (visibleSet && !visibleSet.has(rec.employeeId)) return false;
          if (allowedProjects && !allowedProjects.has(rec.workSiteId)) return false;
          if (workSiteFilter && rec.workSiteId !== workSiteFilter) return false;
          return true;
        })
        .map((rec) => {
          const emp = empByUserId.get(rec.employeeId);
          const photoStatus = emp?.photoStatus ?? 'none';
          const processedPhotoUrl =
            photoStatus === 'needs_review'
              ? '/api/v1/employees/photos/placeholder'
              : emp?.processedPhotoFileId
                ? `/api/v1/employees/photos/${encodeURIComponent(emp.processedPhotoFileId)}`
                : emp?.photoFileId
                  ? `/api/v1/employees/photos/${encodeURIComponent(emp.photoFileId)}`
                  : null;
          return {
            ...rec,
            source: rec.isEmulator ? 'emulator' : rec.source ?? (rec.mode === 'remote_no_biometric' ? 'mobile' : 'web'),
            sourceLabel: rec.sourceLabel ?? (rec.isEmulator || rec.source === 'emulator' ? 'Emulator (test)' : undefined),
            isEmulator: Boolean(rec.isEmulator || rec.source === 'emulator'),
            photoStatus,
            processedPhotoUrl,
          };
        });
      res.json({ items });
    }),
  );

  app.post(
    '/api/v1/attendance/check-in',
    authMiddleware,
    requireModule(storeRef, 'attendance'),
    requirePermission('attendance:checkin'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const open = await storeRef.current.findOpenAttendance(cid, p.userId);
      if (open) {
        res.status(409).json({ error: 'You already have an active check-in session', code: 'ALREADY_CHECKED_IN' });
        return;
      }
      const { workSiteId, mode, latitude, longitude, remoteNote } = req.body ?? {};
      const site = await storeRef.current.getWorkSiteById(cid, String(workSiteId || ''));
      if (!site) {
        res.status(400).json({ error: 'Select a valid work site for this company', code: 'INVALID_WORKSITE' });
        return;
      }
      if (!site.active) {
        res.status(400).json({ error: 'This work site is inactive and cannot accept new check-ins.', code: 'WORKSITE_INACTIVE' });
        return;
      }
      const isRemote = mode === 'remote_no_biometric' || site.siteType === 'remote_area';
      let distanceMeters: number | null = null;
      let approvalStatus: 'auto_verified' | 'pending_review' = 'auto_verified';

      if (isRemote) {
        if (typeof remoteNote !== 'string' || remoteNote.trim().length < 5) {
          res.status(400).json({ error: 'Remote-area check-in requires a field verification note', code: 'REMOTE_NOTE_REQUIRED' });
          return;
        }
        approvalStatus = 'pending_review';
        if (typeof latitude === 'number' && typeof longitude === 'number') {
          distanceMeters = Math.round(haversineMeters(site.latitude, site.longitude, latitude, longitude));
        }
      } else {
        if (typeof latitude !== 'number' || typeof longitude !== 'number') {
          res.status(400).json({ error: 'Office geofence check-in requires coordinates', code: 'COORDS_REQUIRED' });
          return;
        }
        distanceMeters = Math.round(haversineMeters(site.latitude, site.longitude, latitude, longitude));
        if (distanceMeters > site.radiusMeters) {
          approvalStatus = 'pending_review';
        }
      }

      const siteZones = ctx.geofence.listZones(cid, site.id);
      const primaryZone = siteZones[0];
      const now = new Date();
      const company = await storeRef.current.getCompanyById(cid);
      const weekday = getLocalWeekdayCode(now, site.timezone);
      let status: 'on_time' | 'late' | 'weekend_work' = 'on_time';
      if (company?.weekendDays.includes(weekday)) {
        status = 'weekend_work';
      } else if (isLateInTimezone(now, site.timezone, site.shiftStartLocal)) {
        status = 'late';
      }

      const rec = {
        id: uuidv7(),
        companyId: cid,
        employeeId: p.userId,
        employeeName: p.fullName,
        workSiteId: site.id,
        workSiteName: site.name,
        siteTimezone: site.timezone,
        checkInUtc: now.toISOString(),
        checkOutUtc: null,
        mode: isRemote ? ('remote_no_biometric' as const) : ('office_geofence' as const),
        status,
        approvalStatus,
        distanceMeters,
        checkedZoneId: primaryZone?.id ?? site.id,
        checkedZoneName: primaryZone?.name ?? site.name,
        checkedZoneSnapshot: primaryZone
          ? {
              id: primaryZone.id,
              name: primaryZone.name,
              shape: primaryZone.shape,
              centerLat: primaryZone.centerLat,
              centerLng: primaryZone.centerLng,
              radiusMeters: primaryZone.radiusMeters,
              verticesCount: primaryZone.vertices.length,
              outsidePolicy: primaryZone.outsidePolicy,
              maxAccuracyMeters: primaryZone.maxAccuracyMeters,
            }
          : {
              id: site.id,
              name: site.name,
              shape: 'circle' as const,
              centerLat: site.latitude,
              centerLng: site.longitude,
              radiusMeters: site.radiusMeters,
              verticesCount: 0,
              outsidePolicy: isRemote ? ('require_reason_and_approval' as const) : ('allow_and_flag' as const),
              maxAccuracyMeters: 150,
            },
        remoteNote: typeof remoteNote === 'string' ? remoteNote.trim() : '',
        workedMinutes: 0,
      };
      await storeRef.current.createAttendance(rec);
      await storeRef.current.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.checked_in',
        targetType: 'attendance',
        targetId: rec.id,
        summary: `Employee checked in (${rec.mode})`,
      });
      res.status(201).json(rec);
    }),
  );

  app.post(
    '/api/v1/attendance/check-out',
    authMiddleware,
    requireModule(storeRef, 'attendance'),
    requirePermission('attendance:checkin'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const open = await storeRef.current.findOpenAttendance(cid, p.userId);
      if (!open) {
        res.status(400).json({ error: 'No active check-in session to check out', code: 'NO_OPEN_CHECKIN' });
        return;
      }
      const now = new Date();
      open.checkOutUtc = now.toISOString();
      open.workedMinutes = Math.max(1, Math.round((now.getTime() - new Date(open.checkInUtc).getTime()) / 60000));
      open.status = 'checked_out';
      await storeRef.current.updateAttendance(open);
      await storeRef.current.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.checked_out',
        targetType: 'attendance',
        targetId: open.id,
        summary: `Employee checked out (${open.workedMinutes}m)`,
      });
      res.json(open);
    }),
  );

  app.post(
    '/api/v1/attendance/:recordId/review',
    authMiddleware,
    requireModule(storeRef, 'attendance'),
    requirePermission('attendance:review'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const recordId = String(req.params.recordId || '');
      const [rec, employees] = await Promise.all([
        storeRef.current.getAttendanceById(cid, recordId),
        storeRef.current.listEmployees(cid, '', ''),
      ]);
      if (!rec) {
        res.status(404).json({ error: 'Attendance record not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(rec.workSiteId)) {
        res.status(403).json({ error: 'Cannot review attendance outside your assigned project(s)', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const prevApproval = rec.approvalStatus;
      const approve = Boolean(req.body?.approve);
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Supervisor review decision';
      rec.approvalStatus = approve ? 'approved' : 'rejected';
      rec.reviewedBy = p.userId;
      rec.reviewedAtUtc = new Date().toISOString();
      await storeRef.current.updateAttendance(rec);
      await storeRef.current.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.reviewed',
        targetType: 'attendance',
        targetId: rec.id,
        summary: `Attendance punch marked ${rec.approvalStatus}`,
        before: { approvalStatus: prevApproval },
        after: { approvalStatus: rec.approvalStatus },
        reason,
      });
      res.json(rec);
    }),
  );

  app.get(
    '/api/v1/audit',
    authMiddleware,
    requireModule(storeRef, 'audit'),
    requirePermission('audit:read'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const actionFilter = typeof req.query.action === 'string' ? req.query.action.trim() : undefined;
      const cursorRaw = typeof req.query.cursor === 'string' ? req.query.cursor.trim() : undefined;
      const hasTableQuery =
        req.query.page !== undefined ||
        req.query.pageSize !== undefined ||
        req.query.q !== undefined ||
        req.query.actor !== undefined ||
        req.query.target !== undefined ||
        req.query.summary !== undefined ||
        req.query.diff !== undefined ||
        req.query.reason !== undefined ||
        req.query.dateFrom !== undefined ||
        req.query.dateTo !== undefined ||
        req.query.sortBy !== undefined;

      if (!hasTableQuery) {
        const limitRaw = Number(req.query.limit || 50);
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(500, Math.floor(limitRaw)) : 50;
        const page = await storeRef.current.queryAudit({
          companyId: cid,
          action: actionFilter || undefined,
          cursor: cursorRaw || undefined,
          limit,
        });
        res.json(page);
        return;
      }

      const full = await storeRef.current.queryAudit({
        companyId: cid,
        limit: 5000,
      });
      const allEntries = full.items;

      const actorSet = new Set<string>();
      const actionSet = new Set<string>();
      const targetSet = new Set<string>();
      for (const e of allEntries) {
        if (e.actorUserId) actorSet.add(e.actorUserId);
        if (e.action) actionSet.add(e.action);
        if (e.targetType) targetSet.add(e.targetType);
      }

      const q = String(req.query.q || '').trim().toLowerCase();
      const actorQ = String(req.query.actor || '').trim().toLowerCase();
      const actionQ = String(req.query.action || '').trim().toLowerCase();
      const targetQ = String(req.query.target || '').trim().toLowerCase();
      const summaryQ = String(req.query.summary || '').trim().toLowerCase();
      const diffQ = String(req.query.diff || '').trim().toLowerCase();
      const reasonQ = String(req.query.reason || '').trim().toLowerCase();
      const dateFrom = String(req.query.dateFrom || '').trim();
      const dateTo = String(req.query.dateTo || '').trim();

      const filtered = allEntries.filter((e) => {
        const actorStr = String(e.actorUserId || '');
        const targetStr = `${e.targetType}:${e.targetId}`;
        const diffStr = e.before || e.after ? JSON.stringify({ before: e.before, after: e.after }) : '';
        if (actorQ && actorStr.toLowerCase() !== actorQ && !actorStr.toLowerCase().includes(actorQ)) return false;
        if (actionQ && String(e.action || '').toLowerCase() !== actionQ) return false;
        if (targetQ && String(e.targetType || '').toLowerCase() !== targetQ && !targetStr.toLowerCase().includes(targetQ)) {
          return false;
        }
        if (summaryQ && !String(e.summary || '').toLowerCase().includes(summaryQ)) return false;
        if (diffQ && !diffStr.toLowerCase().includes(diffQ)) return false;
        if (reasonQ && !String(e.reason || '').toLowerCase().includes(reasonQ)) return false;
        if (dateFrom || dateTo) {
          const ymd = String(e.occurredAtUtc || '').slice(0, 10);
          if (!ymd) return false;
          if (dateFrom && ymd < dateFrom) return false;
          if (dateTo && ymd > dateTo) return false;
        }
        if (q) {
          const hay = [e.occurredAtUtc, actorStr, e.action, targetStr, e.summary, diffStr, e.reason]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const sortBy = String(req.query.sortBy || '').trim();
      const sortDir = String(req.query.sortDir || '').trim();
      if (sortBy && sortBy !== 'none' && sortDir && sortDir !== 'none') {
        const mult = sortDir === 'desc' ? -1 : 1;
        filtered.sort((a, b) => {
          const getVal = (row: typeof a): string => {
            switch (sortBy) {
              case 'at':
              case 'occurredAtUtc':
                return row.occurredAtUtc || '';
              case 'actor':
                return row.actorUserId || '';
              case 'action':
                return row.action || '';
              case 'target':
                return `${row.targetType}:${row.targetId}`;
              case 'summary':
                return row.summary || '';
              case 'diff':
                return row.before || row.after ? JSON.stringify({ before: row.before, after: row.after }) : '';
              case 'reason':
                return row.reason || '';
              default:
                return '';
            }
          };
          const va = getVal(a);
          const vb = getVal(b);
          if (sortBy === 'at' || sortBy === 'occurredAtUtc') {
            return (Date.parse(va) - Date.parse(vb)) * mult;
          }
          return va.localeCompare(vb, undefined, { numeric: true, sensitivity: 'base' }) * mult;
        });
      }

      const pageNum = Math.max(1, Number(req.query.page || 1));
      const pageSize = Math.max(1, Math.min(500, Number(req.query.pageSize || 50)));
      const start = (pageNum - 1) * pageSize;
      const items = filtered.slice(start, start + pageSize);
      res.json({
        items,
        total: filtered.length,
        page: pageNum,
        pageSize,
        hasMore: start + pageSize < filtered.length,
        selectOptions: {
          actor: Array.from(actorSet).sort((x, y) => x.localeCompare(y)),
          action: Array.from(actionSet).sort((x, y) => x.localeCompare(y)),
          target: Array.from(targetSet).sort((x, y) => x.localeCompare(y)),
        },
      });
    }),
  );

  app.get(
    '/api/v1/hello',
    authMiddleware,
    requireModule(storeRef, 'hello'),
    requirePermission('hello:read'),
    asyncHandler(async (req, res) => {
      const items = await storeRef.current.listHello(req.principal!.activeCompanyId);
      res.json({ module: 'hello', items });
    }),
  );

  app.post(
    '/api/v1/hello/ping',
    authMiddleware,
    requireModule(storeRef, 'hello'),
    requirePermission('hello:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const message = typeof req.body?.message === 'string' && req.body.message.trim()
        ? req.body.message.trim()
        : 'Hello from Smart Attendance';
      const item = {
        id: uuidv7(),
        companyId: cid,
        message,
        createdBy: p.fullName,
        createdAtUtc: new Date().toISOString(),
      };
      await storeRef.current.createHello(item);
      await storeRef.current.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'hello.pinged',
        targetType: 'hello',
        targetId: item.id,
        summary: 'Hello module ping recorded',
      });
      res.status(201).json(item);
    }),
  );

  app.use(
    '/api/v1/mobile',
    createMobileRouter(ctx, {
      asyncHandler,
      checkCompositeLoginLimit,
      getClientMeta,
      authMiddleware,
      requirePermission,
    }),
  );

  app.use(
    '/api/v1/system',
    createSystemRouter(ctx, {
      authMiddleware,
      asyncHandler,
      onSchemaUpdated: invalidateGateCache,
      testDatabase: testDatabaseDelegate,
      applyDatabase: verifyAndSwitchDatabase,
      verifyAndSwitchDatabase,
      switchBackDatabase,
    }),
  );

  app.use(
    '/api/v1',
    createAssetsRouter({
      ctx,
      authMiddleware,
      optionalSessionMiddleware,
      requireModule: (moduleId: string) => requireModule(storeRef, moduleId),
      requirePermission,
      asyncHandler,
      getStore: () => storeRef.current,
    }),
  );

  app.use(
    '/api/v1',
    createPresentationRouter({
      authMiddleware,
      asyncHandler,
    }),
  );

  app.use(
    '/api/v1',
    createModulesRouter(ctx, {
      authMiddleware,
      onboardingMiddleware,
      optionalSessionMiddleware,
      requirePermission,
      requireModule: (moduleId: string) => requireModule(storeRef, moduleId),
      asyncHandler,
      setSessionCookie,
      setCsrfCookie,
    }),
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found', code: 'NOT_FOUND' });
  });

  const globalErrorMiddleware: express.ErrorRequestHandler = (err, _req, res, _next) => {
    if (res.headersSent) {
      return _next(err);
    }
    const c = classifyConnectionError(err);
    const codeStr = typeof (err as { code?: unknown })?.code === 'string' ? String((err as { code?: string }).code) : '';
    const isDepError =
      c.errorType !== 'unknown' ||
      codeStr.startsWith('DEPENDENCY') ||
      codeStr === 'ETIMEDOUT' ||
      codeStr === 'ECONNREFUSED' ||
      codeStr === 'ECONNRESET' ||
      codeStr === 'ENOTFOUND';
    if (isDepError) {
      const dep = storeRef.current.adapterName || 'database';
      res.status(503).json({
        error: c.message || 'Dependency unavailable or timed out',
        code: codeStr || 'DEPENDENCY_UNAVAILABLE',
        dependency: dep,
        errorType: c.errorType,
        advice: c.advice,
        requestId: res.getHeader('X-Request-ID'),
      });
      return;
    }
    const message = sanitizeConnectionMessage(err instanceof Error ? err.message : 'Internal server error');
    res.status(500).json({ error: message, code: 'INTERNAL_ERROR', requestId: res.getHeader('X-Request-ID') });
  };

  app.use(globalErrorMiddleware);

  let viteInstance: { middlewares: express.RequestHandler; close: () => Promise<void> } | null = null;
  if (!IS_PROD) {
    if (BASE_PREFIX) {
      hostApp.use(BASE_PREFIX, app);
    }
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const viteReady = import('vite')
      .then(({ createServer: createViteServer }) =>
        createViteServer({
          server: {
            middlewareMode: true,
            allowedHosts: true,
            ...(hmrDisabled ? { hmr: false, ws: false, watch: null } : {}),
          },
          appType: 'spa',
        }),
      )
      .then((v) => {
        viteInstance = v;
        return v;
      })
      .catch((err) => {
        console.error('Vite dev server failed to initialize:', err);
        process.exit(1);
      });
    hostApp.use((req, res, next) => {
      if (viteInstance) {
        viteInstance.middlewares(req, res, next);
        return;
      }
      viteReady
        .then((v) => v.middlewares(req, res, next))
        .catch(next);
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const distAssetsDir = path.join(distDir, 'assets');
    if (fs.existsSync(distAssetsDir)) {
      app.use('/assets', express.static(distAssetsDir, { maxAge: '1y', immutable: true }));
      if (BASE_PREFIX) {
        hostApp.use('/assets', express.static(distAssetsDir, { maxAge: '1y', immutable: true }));
      }
    }
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders(res, filePath) {
          if (filePath.endsWith('index.html') || filePath.endsWith('config.json') || filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        const html = applyBasePathToIndexHtml(fs.readFileSync(indexFile, 'utf8'), BASE_PATH);
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(html);
      } else {
        res.status(404).send('Build output not found');
      }
    });
    if (BASE_PREFIX) {
      hostApp.use(BASE_PREFIX, app);
    }
  }

  hostApp.use(globalErrorMiddleware);

  const httpServer = hostApp.listen(PORT, HOST, () => {
    console.log(
      `Smart Attendance server listening on http://${HOST}:${PORT}${BASE_PREFIX || ''} (adapter=${storeRef.current.adapterName}, db=${storeRef.current.databaseName}, basePath=${BASE_PATH})`,
    );
  });

  httpServer.on('error', (err) => {
    console.error(`HTTP server failed to bind ${HOST}:${PORT}:`, err);
    process.exit(1);
  });

  const locationPurgeTimer = setInterval(async () => {
    try {
      const store = storeRef.current;
      const companies = await store.listCompanies();
      for (const comp of companies) {
        const retentionDays = Math.max(1, comp.locationRetentionDays ?? 30);
        const cutoffIso = new Date(Date.now() - retentionDays * 86400_000).toISOString();
        ctx.monitoring.purgeExpiredLocations(comp.id, retentionDays);
        await store.purgeLocationPingsBefore(comp.id, cutoffIso).catch(() => 0);
      }
    } catch {
      // ignore background purge transient failure
    }
  }, 24 * 60 * 60 * 1000);
  locationPurgeTimer.unref();

  const redisKeepAliveTimer = setInterval(() => {
    void ctx.cache.checkHealth().catch(() => undefined);
  }, 15 * 60 * 1000);
  redisKeepAliveTimer.unref();

  // Daily automated compressed DuckDB backup sent to Document Vault (keeps last 7) in file mode
  const duckDbBackupTimer = setInterval(async () => {
    try {
      const store = storeRef.current;
      const duckCfg = serverCfg.getDuckDbConfig();
      if (!(store instanceof DuckDbStore) || store.mode !== 'file' || !duckCfg.backupEnabled) return;
      const companies = await store.listCompanies();
      const targetCompany = companies[0];
      if (!targetCompany) return;
      await createDuckDbVaultBackup({
        store,
        dataStore: store,
        documentVault: ctx.documentVault,
        companyId: targetCompany.id,
        uploaderUserId: 'system',
        serverConfig: serverCfg,
      });
    } catch (err) {
      console.warn('[DuckDB] Scheduled backup failed:', err instanceof Error ? err.message : String(err));
    }
  }, 24 * 60 * 60 * 1000);
  duckDbBackupTimer.unref();

  ctx.documentVault.startSyncScheduler();

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down Smart Attendance server...`);
    clearInterval(locationPurgeTimer);
    clearInterval(redisKeepAliveTimer);
    clearInterval(duckDbBackupTimer);
    ctx.documentVault.stopSyncScheduler();
    ctx.healthMonitor.stop();
    ctx.reportingStore.stop();
    const cleanupStores = Promise.allSettled([
      ctx.reportingStore.close(),
      storeRef.current.close(),
    ]);
    httpServer.close(() => {
      void cleanupStores.finally(() => {
        if (viteInstance) {
          void viteInstance.close().finally(() => process.exit(0));
        } else {
          process.exit(0);
        }
      });
    });
    httpServer.closeIdleConnections?.();
    httpServer.closeAllConnections?.();
    setTimeout(() => process.exit(0), 2500).unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
