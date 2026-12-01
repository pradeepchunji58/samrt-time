import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import express from 'express';
import { MongoClient } from 'mongodb';
import mysql, { type RowDataPacket } from 'mysql2/promise';
import { createServer as createViteServer } from 'vite';
import {
  FieldCipher,
  hashPassword,
  sha256Hex,
  signJwt,
  uuidv7,
  verifyJwt,
  verifyPassword,
} from './server/crypto.ts';
import { MongoStore } from './server/mongo-store.ts';
import { MysqlStore } from './server/mysql-store.ts';
import {
  isBlockedExternalHost,
  loadOrCreateServerKey,
  maskConnectionUri,
  ServerConfigStore,
  SetupTokenManager,
  type DbAdapterKind,
} from './server/server-config.ts';
import {
  defaultCompanyPolicies,
  ensureDefaultAdminSeed,
  MemoryStore,
  REGISTERED_MODULES,
  rolePermissions,
  seedBootstrapFromEnv,
  seedInitialCompaniesAndData,
  type Company,
  type DataStore,
  type Role,
  type WizardDraftPayload,
} from './server/store.ts';

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const JWT_SECRET = process.env.JWT_SECRET ? Buffer.from(process.env.JWT_SECRET) : crypto.randomBytes(32);
const DATA_ENC_KEY = loadOrCreateServerKey(process.env.DATA_ENCRYPTION_KEY, '.smart-attendance.key');
const SEARCH_HASH_KEY = loadOrCreateServerKey(process.env.SEARCH_HASH_KEY, '.smart-attendance.hash.key');

const REFRESH_COOKIE = 'sa_refresh_token';
const CSRF_COOKIE = 'sa_csrf_token';
const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_MS = 7 * 24 * 3600 * 1000;
const SETUP_WIZARD_ENABLED = process.env.ENABLE_SETUP_WIZARD === 'true';

const cipher = new FieldCipher(DATA_ENC_KEY, SEARCH_HASH_KEY);
const serverCfg = new ServerConfigStore(process.env.SERVER_CONFIG_FILE || '.smart-attendance.config.enc.json', cipher);
const setupTokenMgr = new SetupTokenManager(process.env.SETUP_TOKEN);
const rateBuckets = new Map<string, { tokens: number; updatedAt: number }>();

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
  return typeof proto === 'string' && proto.split(',')[0].trim() === 'https';
}

function setRefreshCookie(req: express.Request, res: express.Response, value: string, maxAgeSeconds: number): void {
  const secure = isHttpsRequest(req);
  const attrs = [
    `${REFRESH_COOKIE}=${encodeURIComponent(value)}`,
    'Path=/api/v1/auth',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

function setCsrfCookie(req: express.Request, res: express.Response, value: string): void {
  const secure = isHttpsRequest(req);
  const attrs = [
    `${CSRF_COOKIE}=${encodeURIComponent(value)}`,
    'Path=/',
    'Max-Age=3600',
  ];
  if (secure) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

function verifyCsrf(req: express.Request, res: express.Response, next: express.NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    next();
    return;
  }
  if (
    req.path === '/auth/bootstrap' ||
    req.path === '/auth/login' ||
    req.path.startsWith('/setup/')
  ) {
    next();
    return;
  }
  const cookies = parseCookies(req);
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

interface RequestWithAuth extends express.Request {
  principal?: {
    userId: string;
    companyId: string;
    activeCompanyId: string;
    email: string;
    fullName: string;
    role: Role;
    permissions: string[];
  };
}

function requireAuth(storeRef: StoreRef): express.RequestHandler {
  return asyncHandler(async (req: RequestWithAuth, res, next) => {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing bearer token', code: 'UNAUTHORIZED' });
      return;
    }
    const claims = verifyJwt(authHeader.slice(7).trim(), JWT_SECRET);
    if (!claims) {
      res.status(401).json({ error: 'Invalid or expired access token', code: 'INVALID_TOKEN' });
      return;
    }
    const requestedCid = String(req.headers['x-company-id'] || '').trim();
    let activeCompanyId = claims.cid;
    if (requestedCid) {
      if (claims.role !== 'SuperAdmin' && requestedCid !== claims.cid) {
        res.status(403).json({ error: 'Cross-company access denied', code: 'TENANT_FORBIDDEN' });
        return;
      }
      const company = await storeRef.current.getCompanyById(requestedCid);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'COMPANY_NOT_FOUND' });
        return;
      }
      activeCompanyId = requestedCid;
    }
    req.principal = {
      userId: claims.sub,
      companyId: claims.cid,
      activeCompanyId,
      email: claims.email,
      fullName: claims.name,
      role: claims.role as Role,
      permissions: claims.perms,
    };
    next();
  });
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

async function issueSessionTokens(
  store: DataStore,
  req: RequestWithAuth,
  res: express.Response,
  user: { id: string; companyId: string; email: string; fullName: string; role: Role },
  familyId?: string,
) {
  const perms = rolePermissions(user.role);
  const accessToken = signJwt(
    { sub: user.id, cid: user.companyId, email: user.email, name: user.fullName, role: user.role, perms },
    JWT_SECRET,
    ACCESS_TTL_SECONDS,
  );
  const rawRefresh = crypto.randomBytes(32).toString('hex');
  await store.saveRefreshToken({
    id: uuidv7(),
    familyId: familyId || uuidv7(),
    userId: user.id,
    companyId: user.companyId,
    tokenHash: sha256Hex(rawRefresh),
    expiresAtMs: Date.now() + REFRESH_TTL_MS,
    revokedAtUtc: null,
  });
  setRefreshCookie(req, res, rawRefresh, Math.floor(REFRESH_TTL_MS / 1000));
  return {
    accessToken,
    user: {
      userId: user.id,
      companyId: user.companyId,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      permissions: perms,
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
      name: 'Arabian Desert Operations',
      slug: 'arabian-desert-ops',
      defaultTimezone: process.env.DEFAULT_TIMEZONE || 'Asia/Riyadh',
      defaultLanguage: 'en',
      weekendDays: ['FRI', 'SAT'],
      retentionDays: 365,
    },
    enabledModules: ['companies', 'auth', 'worksites', 'employees', 'attendance', 'audit', 'hello'],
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
  if (clean === 'mongo' || clean === 'mysql') return clean;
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
}): Promise<{ ok: boolean; message: string }> {
  const cleanAdapter = (params.adapter || 'memory').trim().toLowerCase();
  if (cleanAdapter === 'memory') {
    return { ok: true, message: 'In-memory persistence ready (development fallback)' };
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
      conn = await mysql.createConnection({
        host,
        port,
        database,
        user,
        password,
        connectTimeout: 6000,
        timezone: 'Z',
      });
      const [rows] = await conn.query<RowDataPacket[]>('SELECT VERSION() AS ver, DATABASE() AS db');
      const ver = rows[0]?.ver ? ` (${String(rows[0].ver)})` : '';
      return {
        ok: true,
        message: `Connected and pinged MySQL database "${database}" on ${host}:${port}${ver}`,
      };
    } catch (err) {
      return {
        ok: false,
        message: `MySQL connection failed (${host}:${port}/${database}): ${err instanceof Error ? err.message : String(err)}`,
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
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 6000 });
    await client.connect();
    await client.db(mongoDb).command({ ping: 1 });
    return { ok: true, message: `Connected and pinged MongoDB database "${mongoDb}"` };
  } catch (err) {
    return { ok: false, message: `MongoDB connection failed: ${err instanceof Error ? err.message : String(err)}` };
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
  let company: Company;
  if (existing) {
    company = {
      ...existing,
      name: draft.company.name,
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
  for (const ws of draft.workSites) {
    if (existingNames.has(ws.name.trim().toLowerCase())) continue;
    await store.createWorkSite({
      id: uuidv7(),
      companyId: company.id,
      name: ws.name,
      siteType: ws.siteType,
      timezone: ws.timezone || company.defaultTimezone,
      latitude: ws.latitude,
      longitude: ws.longitude,
      radiusMeters: ws.radiusMeters,
      verificationMode: ws.verificationMode,
      shiftStartLocal: draft.defaultShift.startLocal,
      shiftEndLocal: draft.defaultShift.endLocal,
      active: true,
      createdAtUtc: nowIso,
    });
    existingNames.add(ws.name.trim().toLowerCase());
  }
  return company;
}

async function createDataStore(): Promise<DataStore> {
  const mongoCfg = serverCfg.getDecryptedMongoConfig();
  const mysqlCfg = serverCfg.getDecryptedMysqlConfig();
  const requestedAdapter = (
    process.env.DB_ADAPTER ||
    mongoCfg.adapter ||
    (mysqlCfg.host ? 'mysql' : mongoCfg.mongoUri ? 'mongo' : 'memory')
  )
    .trim()
    .toLowerCase();
  const dbName = mongoCfg.mongoDb || 'smart_attendance';

  if (requestedAdapter === 'mysql' && mysqlCfg.host && mysqlCfg.user) {
    try {
      const store = await MysqlStore.connect(mysqlCfg);
      console.log(`Connected to MySQL database "${mysqlCfg.database}" on ${mysqlCfg.host}:${mysqlCfg.port}`);
      return store;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`MySQL connection failed (${message}); falling back to in-memory store`);
    }
  }

  if (requestedAdapter === 'mongo' && mongoCfg.mongoUri) {
    try {
      const store = await MongoStore.connect(mongoCfg.mongoUri, dbName);
      console.log(`Connected to MongoDB database "${dbName}"`);
      return store;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`MongoDB connection failed (${message}); falling back to in-memory store`);
    }
  }
  return new MemoryStore();
}

async function startServer() {
  const storeRef: StoreRef = { current: await createDataStore() };
  await seedBootstrapFromEnv(storeRef.current, cipher);
  if (!SETUP_WIZARD_ENABLED) {
    await ensureDefaultAdminSeed(storeRef.current, cipher);
  }

  const initialUserCount = await storeRef.current.countUsers();
  if (SETUP_WIZARD_ENABLED && initialUserCount === 0 && !serverCfg.isLocked()) {
    console.log('');
    console.log('=== SMART ATTENDANCE ONE-TIME SETUP TOKEN ===');
    console.log(setupTokenMgr.getToken());
    console.log('============================================');
    console.log('');
  } else {
    setupTokenMgr.markLocked();
  }

  const authMiddleware = requireAuth(storeRef);
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    const reqId = String(req.headers['x-request-id'] || '') || uuidv7();
    res.setHeader('X-Request-ID', reqId);
    next();
  });
  app.use('/api/v1', rateLimit, verifyCsrf);

  app.get('/api/v1/health', (_req, res) => {
    res.json({ status: 'ok', adapter: storeRef.current.adapterName, requestId: res.getHeader('X-Request-ID') });
  });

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
  app.get(
    '/api/v1/setup/status',
    asyncHandler(async (_req, res) => {
      const userCount = await storeRef.current.countUsers();
      const locked = !SETUP_WIZARD_ENABLED || serverCfg.isLocked() || userCount > 0;
      res.json({
        needsSetup: SETUP_WIZARD_ENABLED && !locked,
        locked,
        wizardEnabled: SETUP_WIZARD_ENABLED,
        tokenRequired: SETUP_WIZARD_ENABLED && !locked,
        config: serverCfg.status(),
      });
    }),
  );

  async function requireSetupGate(req: express.Request, res: express.Response): Promise<boolean> {
    if (!SETUP_WIZARD_ENABLED) {
      res.status(409).json({
        error: 'Initialization wizard is temporarily disabled; sign in with admin credentials or set ENABLE_SETUP_WIZARD=true',
        code: 'SETUP_DISABLED',
      });
      return false;
    }
    const userCount = await storeRef.current.countUsers();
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
      const session = await issueSessionTokens(storeRef.current, req, res, user);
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
      const cName = typeof companyName === 'string' && companyName.trim() ? companyName.trim() : 'Arabian Desert Operations';
      const cSlug = slugifyName(cName);
      await storeRef.current.createCompany({
        id: companyId,
        name: cName,
        slug: cSlug,
        defaultTimezone: process.env.DEFAULT_TIMEZONE || 'Asia/Riyadh',
        ...defaultCompanyPolicies(),
        weekendDays: ['FRI', 'SAT'],
        retentionDays: 365,
        enabledModules: ['companies', 'auth', 'worksites', 'employees', 'attendance', 'audit', 'hello'],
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
      const session = await issueSessionTokens(storeRef.current, req, res, user);
      res.status(201).json({ ...session, csrfToken: csrfTok });
    }),
  );

  app.get('/api/v1/auth/csrf', (req, res) => {
    const tok = crypto.randomBytes(24).toString('hex');
    setCsrfCookie(req, res, tok);
    res.json({ csrfToken: tok });
  });

  app.post(
    '/api/v1/auth/login',
    asyncHandler(async (req, res) => {
      const { identifier, username, email, password } = req.body ?? {};
      const loginKey =
        typeof identifier === 'string' && identifier.trim()
          ? identifier.trim()
          : typeof username === 'string' && username.trim()
            ? username.trim()
            : typeof email === 'string'
              ? email.trim()
              : '';
      if (!loginKey || typeof password !== 'string') {
        res.status(400).json({ error: 'Username / Email / Employee ID and password are required', code: 'INVALID_INPUT' });
        return;
      }
      const looksLikeEmail = loginKey.includes('@');
      const user = looksLikeEmail
        ? await storeRef.current.findUserByEmail(loginKey)
        : (await storeRef.current.findUserByEmployeeCode(loginKey)) ?? (await storeRef.current.findUserByEmail(loginKey));

      if (!user || !user.active || !verifyPassword(password, user.passwordHash)) {
        res.status(401).json({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
        return;
      }
      const isDefaultAdminLogin = user.role === 'SuperAdmin' && loginKey.toLowerCase() === 'admin';
      const company = await storeRef.current.getCompanyById(user.companyId);
      if (company?.signInPolicy && !isDefaultAdminLogin) {
        if (looksLikeEmail && !company.signInPolicy.allowEmail) {
          res.status(403).json({ error: 'Email sign-in is disabled by company policy; sign in with Employee ID', code: 'POLICY_DENIED' });
          return;
        }
        if (!looksLikeEmail && !company.signInPolicy.allowEmployeeId) {
          res.status(403).json({ error: 'Employee ID sign-in is disabled by company policy; sign in with Email', code: 'POLICY_DENIED' });
          return;
        }
      }
      const csrfTok = crypto.randomBytes(24).toString('hex');
      setCsrfCookie(req, res, csrfTok);
      const session = await issueSessionTokens(storeRef.current, req, res, user);
      await storeRef.current.appendAudit({
        companyId: user.companyId,
        actorUserId: user.id,
        actorRole: user.role,
        action: 'auth.user_logged_in',
        targetType: 'session',
        targetId: user.id,
        summary: looksLikeEmail ? 'User signed in via email' : 'User signed in via Employee ID',
      });
      res.json({ ...session, csrfToken: csrfTok });
    }),
  );

  app.post(
    '/api/v1/auth/refresh',
    asyncHandler(async (req, res) => {
      const cookies = parseCookies(req);
      const raw = cookies[REFRESH_COOKIE];
      if (!raw) {
        res.status(401).json({ error: 'Missing refresh cookie', code: 'NO_REFRESH_TOKEN' });
        return;
      }
      const stored = await storeRef.current.findRefreshTokenByHash(sha256Hex(raw));
      if (!stored) {
        res.status(401).json({ error: 'Invalid refresh token', code: 'REFRESH_INVALID' });
        return;
      }
      if (stored.revokedAtUtc) {
        await storeRef.current.revokeRefreshFamily(stored.familyId);
        setRefreshCookie(req, res, '', -1);
        res.status(401).json({ error: 'Refresh token reuse detected; family revoked', code: 'REFRESH_REUSE' });
        return;
      }
      if (Date.now() > stored.expiresAtMs) {
        await storeRef.current.revokeRefreshTokenById(stored.id);
        setRefreshCookie(req, res, '', -1);
        res.status(401).json({ error: 'Refresh token expired', code: 'REFRESH_EXPIRED' });
        return;
      }
      await storeRef.current.revokeRefreshTokenById(stored.id);
      const user = await storeRef.current.getUserById(stored.userId);
      if (!user || !user.active) {
        res.status(401).json({ error: 'User inactive', code: 'USER_INACTIVE' });
        return;
      }
      const session = await issueSessionTokens(storeRef.current, req, res, user, stored.familyId);
      res.json(session);
    }),
  );

  app.post(
    '/api/v1/auth/logout',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const cookies = parseCookies(req);
      const raw = cookies[REFRESH_COOKIE];
      if (raw) {
        const stored = await storeRef.current.findRefreshTokenByHash(sha256Hex(raw));
        if (stored) {
          await storeRef.current.revokeRefreshFamily(stored.familyId);
        }
      }
      setRefreshCookie(req, res, '', -1);
      res.status(204).end();
    }),
  );

  app.get(
    '/api/v1/auth/me',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const company = await storeRef.current.getCompanyById(p.activeCompanyId);
      const enabled = new Set(company?.enabledModules ?? []);
      const menu = REGISTERED_MODULES
        .filter((m) => enabled.has(m.id))
        .flatMap((m) => m.menuEntries)
        .filter((entry) => p.permissions.includes('*') || p.permissions.includes(entry.permission))
        .sort((a, b) => a.order - b.order);

      res.json({
        user: {
          userId: p.userId,
          companyId: p.activeCompanyId,
          email: p.email,
          fullName: p.fullName,
          role: p.role,
          permissions: p.permissions,
        },
        menu,
      });
    }),
  );

  app.get('/api/v1/modules', authMiddleware, (_req, res) => {
    res.json({ items: REGISTERED_MODULES });
  });

  // --- SuperAdmin Live Database Engine & Connection Endpoints (MongoDB / MySQL / In-Memory) ---
  app.get(
    '/api/v1/system/database',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (_req, res) => {
      res.json({
        activeAdapter: storeRef.current.adapterName,
        activeDatabase: storeRef.current.databaseName,
        config: serverCfg.status(),
      });
    }),
  );

  app.post(
    '/api/v1/system/database/test',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (req, res) => {
      const { adapter, mongoUri, mongoDb, mysqlHost, mysqlPort, mysqlDatabase, mysqlUser, mysqlPassword } = req.body ?? {};
      const decryptedMongo = serverCfg.getDecryptedMongoConfig();
      const decryptedMysql = serverCfg.getDecryptedMysqlConfig();
      const effectiveUri = typeof mongoUri === 'string' && mongoUri.trim() ? mongoUri.trim() : decryptedMongo.mongoUri;
      const effectiveDb = typeof mongoDb === 'string' && mongoDb.trim() ? mongoDb.trim() : decryptedMongo.mongoDb;
      const effectiveMysqlPassword =
        typeof mysqlPassword === 'string' && mysqlPassword.length > 0 ? mysqlPassword : decryptedMysql.password;

      const result = await testDatabaseConnectivity({
        adapter: String(adapter || serverCfg.status().dbAdapter || 'memory'),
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
    '/api/v1/system/database/apply',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const body = req.body ?? {};
      const targetAdapter = normalizeAdapterKind(body.adapter);
      const decryptedMongo = serverCfg.getDecryptedMongoConfig();
      const decryptedMysql = serverCfg.getDecryptedMysqlConfig();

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

      let nextStore: DataStore;
      if (targetAdapter === 'mongo') {
        if (!effMongoUri) {
          res.status(400).json({ error: 'MongoDB URI is required for MongoDB adapter', code: 'DB_URI_REQUIRED' });
          return;
        }
        try {
          nextStore = await MongoStore.connect(effMongoUri, effMongoDb);
        } catch (err) {
          res.status(400).json({
            error: `Could not connect to MongoDB: ${err instanceof Error ? err.message : String(err)}`,
            code: 'DB_CONNECT_FAILED',
          });
          return;
        }
      } else if (targetAdapter === 'mysql') {
        if (!effMysqlHost || !effMysqlUser || !effMysqlDatabase) {
          res.status(400).json({
            error: 'MySQL host, database name, and username are required',
            code: 'DB_CONFIG_REQUIRED',
          });
          return;
        }
        try {
          nextStore = await MysqlStore.connect({
            host: effMysqlHost,
            port: effMysqlPort,
            database: effMysqlDatabase,
            user: effMysqlUser,
            password: effMysqlPwd,
          });
        } catch (err) {
          res.status(400).json({
            error: `Could not connect to MySQL (${effMysqlHost}:${effMysqlPort}/${effMysqlDatabase}): ${
              err instanceof Error ? err.message : String(err)
            }`,
            code: 'DB_CONNECT_FAILED',
          });
          return;
        }
      } else {
        nextStore = new MemoryStore();
      }

      serverCfg.saveDatabaseConfig({
        adapter: targetAdapter,
        mongoDb: effMongoDb,
        mongoUri: rawMongoUri || undefined,
        mysqlHost: effMysqlHost,
        mysqlPort: effMysqlPort,
        mysqlDatabase: effMysqlDatabase,
        mysqlUser: effMysqlUser,
        mysqlPassword: rawMysqlPwd || undefined,
      });

      const prevAdapter = storeRef.current.adapterName;
      const prevStore = storeRef.current;
      storeRef.current = nextStore;
      await prevStore.close().catch(() => undefined);

      await seedBootstrapFromEnv(storeRef.current, cipher);
      if (!SETUP_WIZARD_ENABLED) {
        await ensureDefaultAdminSeed(storeRef.current, cipher);
      }

      const companies = await storeRef.current.listCompanies();
      const auditCompanyId = companies[0]?.id || p.activeCompanyId;
      if (auditCompanyId) {
        await storeRef.current
          .appendAudit({
            companyId: auditCompanyId,
            actorUserId: p.userId,
            actorRole: p.role,
            action: 'system.database_switched',
            targetType: 'database',
            targetId: targetAdapter,
            summary: `Switched active database adapter from ${prevAdapter} to ${nextStore.adapterName} (${nextStore.databaseName})`,
            before: { adapter: prevAdapter },
            after: { adapter: nextStore.adapterName, database: nextStore.databaseName },
          })
          .catch(() => undefined);
      }

      res.json({
        activeAdapter: storeRef.current.adapterName,
        activeDatabase: storeRef.current.databaseName,
        config: serverCfg.status(),
        message: `Active database switched to ${storeRef.current.adapterName} (${storeRef.current.databaseName})`,
      });
    }),
  );

  app.get(
    '/api/v1/companies',
    authMiddleware,
    requirePermission('companies:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (p.role === 'SuperAdmin') {
        res.json({ items: await storeRef.current.listCompanies() });
        return;
      }
      const c = await storeRef.current.getCompanyById(p.companyId);
      res.json({ items: c ? [c] : [] });
    }),
  );

  app.post(
    '/api/v1/companies',
    authMiddleware,
    requirePermission('*'),
    asyncHandler(async (req, res) => {
      const { name, slug, defaultTimezone, weekendDays, retentionDays } = req.body ?? {};
      if (typeof name !== 'string' || !name.trim() || typeof slug !== 'string' || !slug.trim()) {
        res.status(400).json({ error: 'Company name and slug are required', code: 'INVALID_COMPANY' });
        return;
      }
      const cleanSlug = slug.trim().toLowerCase();
      if (await storeRef.current.findCompanyBySlug(cleanSlug)) {
        res.status(409).json({ error: 'Company slug already exists', code: 'DUPLICATE_SLUG' });
        return;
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
        defaultTimezone: tz,
        ...defaultCompanyPolicies(),
        weekendDays: Array.isArray(weekendDays) && weekendDays.length ? weekendDays.map(String) : ['FRI', 'SAT'],
        retentionDays: typeof retentionDays === 'number' && retentionDays >= 30 ? retentionDays : 365,
        enabledModules: ['companies', 'auth', 'worksites', 'employees', 'attendance', 'audit', 'hello'],
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };
      await storeRef.current.createCompany(company);
      await storeRef.current.appendAudit({
        companyId: company.id,
        actorUserId: req.principal!.userId,
        actorRole: req.principal!.role,
        action: 'companies.created',
        targetType: 'company',
        targetId: company.id,
        summary: `Created tenant company ${company.name}`,
      });
      res.status(201).json(company);
    }),
  );

  app.patch(
    '/api/v1/companies/:companyId/settings',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const p = req.principal!;
      if (p.role !== 'SuperAdmin' && p.companyId !== companyId) {
        res.status(403).json({ error: 'Cannot update another company', code: 'TENANT_FORBIDDEN' });
        return;
      }
      const existing = await storeRef.current.getCompanyById(companyId);
      if (!existing) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const beforeSnapshot = {
        defaultTimezone: existing.defaultTimezone,
        defaultLanguage: existing.defaultLanguage,
        weekendDays: [...existing.weekendDays],
        retentionDays: existing.retentionDays,
        enabledModules: [...existing.enabledModules],
      };
      const {
        name,
        logoDataUrl,
        defaultTimezone,
        defaultLanguage,
        weekendDays,
        retentionDays,
        enabledModules,
        departments,
        defaultShift,
        signInPolicy,
        emailSettings,
        reason,
      } = req.body ?? {};
      if (typeof name === 'string' && name.trim()) {
        existing.name = name.trim();
      }
      if (logoDataUrl !== undefined) {
        existing.logoDataUrl = sanitizeLogoDataUrl(logoDataUrl);
      }
      if (typeof defaultTimezone === 'string') {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: defaultTimezone });
          existing.defaultTimezone = defaultTimezone;
        } catch {
          res.status(400).json({ error: 'Invalid IANA timezone', code: 'INVALID_TIMEZONE' });
          return;
        }
      }
      if (defaultLanguage === 'en' || defaultLanguage === 'ar') {
        existing.defaultLanguage = defaultLanguage;
      }
      if (Array.isArray(weekendDays)) {
        existing.weekendDays = weekendDays.map((d) => String(d).toUpperCase());
      }
      if (typeof retentionDays === 'number' && retentionDays >= 30) {
        existing.retentionDays = retentionDays;
      }
      if (Array.isArray(enabledModules)) {
        const next = new Set(enabledModules.map(String));
        next.add('companies');
        next.add('auth');
        existing.enabledModules = Array.from(next);
      }
      if (Array.isArray(departments)) {
        existing.departments = departments.map((d) => String(d).trim()).filter(Boolean);
      }
      if (defaultShift && typeof defaultShift === 'object') {
        existing.defaultShift = {
          startLocal: String(defaultShift.startLocal || existing.defaultShift.startLocal),
          endLocal: String(defaultShift.endLocal || existing.defaultShift.endLocal),
          graceMinutes: Number(defaultShift.graceMinutes ?? existing.defaultShift.graceMinutes),
        };
      }
      if (signInPolicy && typeof signInPolicy === 'object') {
        existing.signInPolicy = {
          allowEmail: signInPolicy.allowEmail !== false,
          allowEmployeeId: signInPolicy.allowEmployeeId !== false,
          minPasswordLength: Math.max(8, Number(signInPolicy.minPasswordLength) || existing.signInPolicy.minPasswordLength),
          requireUppercase: signInPolicy.requireUppercase !== false,
          requireNumber: signInPolicy.requireNumber !== false,
          sessionTimeoutMinutes: Math.max(5, Number(signInPolicy.sessionTimeoutMinutes) || existing.signInPolicy.sessionTimeoutMinutes),
          ssoStatus: 'coming_soon',
        };
      }
      if (emailSettings && typeof emailSettings === 'object') {
        existing.emailSettings = {
          enabled: Boolean(emailSettings.enabled),
          provider: String(emailSettings.provider || existing.emailSettings.provider || 'smtp'),
          host: String(emailSettings.host || ''),
          port: Number(emailSettings.port || 587),
          username: String(emailSettings.username || ''),
          fromEmail: String(emailSettings.fromEmail || ''),
          useTls: emailSettings.useTls !== false,
          hasPassword: Boolean(emailSettings.hasPassword || existing.emailSettings.hasPassword),
        };
      }
      existing.updatedAtUtc = new Date().toISOString();
      await storeRef.current.updateCompany(existing);
      await storeRef.current.appendAudit({
        companyId: existing.id,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'companies.settings_updated',
        targetType: 'company',
        targetId: existing.id,
        summary: 'Updated company timezone, weekend, retention, policies, or enabled modules',
        before: beforeSnapshot,
        after: {
          defaultTimezone: existing.defaultTimezone,
          defaultLanguage: existing.defaultLanguage,
          weekendDays: [...existing.weekendDays],
          retentionDays: existing.retentionDays,
          enabledModules: [...existing.enabledModules],
        },
        reason: typeof reason === 'string' && reason.trim() ? reason.trim() : 'Company configuration updated',
      });
      res.json(existing);
    }),
  );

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

  app.get(
    '/api/v1/worksites',
    authMiddleware,
    requireModule(storeRef, 'worksites'),
    requirePermission('worksites:read'),
    asyncHandler(async (req, res) => {
      const items = await storeRef.current.listWorkSites(req.principal!.activeCompanyId);
      res.json({ items });
    }),
  );

  app.post(
    '/api/v1/worksites',
    authMiddleware,
    requireModule(storeRef, 'worksites'),
    requirePermission('worksites:write'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const { name, siteType, timezone, latitude, longitude, radiusMeters, verificationMode, shiftStartLocal, shiftEndLocal } = req.body ?? {};
      if (typeof name !== 'string' || !name.trim()) {
        res.status(400).json({ error: 'Work site name is required', code: 'INVALID_WORKSITE' });
        return;
      }
      const tz = typeof timezone === 'string' && timezone.trim() ? timezone.trim() : 'Asia/Riyadh';
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
      } catch {
        res.status(400).json({ error: 'Invalid IANA timezone', code: 'INVALID_TIMEZONE' });
        return;
      }
      const ws = {
        id: uuidv7(),
        companyId: cid,
        name: name.trim(),
        siteType: siteType === 'remote_area' ? ('remote_area' as const) : ('office' as const),
        timezone: tz,
        latitude: Number(latitude) || 24.7136,
        longitude: Number(longitude) || 46.6753,
        radiusMeters: Math.max(50, Number(radiusMeters) || 250),
        verificationMode: (['geofence', 'remote_reason', 'supervisor_approval'].includes(verificationMode)
          ? verificationMode
          : 'geofence') as 'geofence' | 'remote_reason' | 'supervisor_approval',
        shiftStartLocal: typeof shiftStartLocal === 'string' && shiftStartLocal ? shiftStartLocal : '08:30',
        shiftEndLocal: typeof shiftEndLocal === 'string' && shiftEndLocal ? shiftEndLocal : '17:00',
        active: true,
        createdAtUtc: new Date().toISOString(),
      };
      await storeRef.current.createWorkSite(ws);
      await storeRef.current.appendAudit({
        companyId: cid,
        actorUserId: req.principal!.userId,
        actorRole: req.principal!.role,
        action: 'worksites.created',
        targetType: 'worksite',
        targetId: ws.id,
        summary: `Created ${ws.siteType} work site ${ws.name}`,
      });
      res.status(201).json(ws);
    }),
  );

  app.get(
    '/api/v1/employees',
    authMiddleware,
    requireModule(storeRef, 'employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const searchHash = q ? cipher.searchHash(q) : '';
      const rows = await storeRef.current.listEmployees(cid, q, searchHash);
      const items = rows.map((e) => ({
        id: e.id,
        companyId: e.companyId,
        userId: e.userId,
        employeeCode: e.employeeCode,
        fullName: e.fullName,
        email: e.email,
        role: e.role,
        department: e.department,
        workSiteId: e.workSiteId,
        nationalIdMasked: e.nationalIdMasked,
        mobileMasked: e.mobileMasked,
        consentRecordedAtUtc: e.consentRecordedAtUtc,
        consentVersion: e.consentVersion,
        retentionUntilUtc: e.retentionUntilUtc,
        active: e.active,
      }));
      res.json({ items });
    }),
  );

  app.post(
    '/api/v1/employees',
    authMiddleware,
    requireModule(storeRef, 'employees'),
    requirePermission('employees:write'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const { fullName, email, employeeCode, role, department, workSiteId, nationalId, mobile, consentAccepted, consentVersion, password } = req.body ?? {};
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
      const company = await storeRef.current.getCompanyById(cid);
      const now = new Date();
      const nowIso = now.toISOString();
      const retentionUntilUtc = new Date(now.getTime() + (company?.retentionDays || 365) * 86400_000).toISOString();
      const assignedRole: Role = (['CompanyAdmin', 'HR', 'Manager', 'Employee'].includes(role) ? role : 'Employee') as Role;
      const cleanCode = typeof employeeCode === 'string' && employeeCode.trim() ? employeeCode.trim().toUpperCase() : undefined;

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
        department: typeof department === 'string' && department.trim() ? department.trim() : 'Operations',
        workSiteId: typeof workSiteId === 'string' ? workSiteId : '',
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
        department: emp.department,
        workSiteId: emp.workSiteId,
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
      const items = await storeRef.current.listAttendance(cid, p.role === 'Employee' ? p.userId : undefined);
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
      const rec = await storeRef.current.getAttendanceById(cid, recordId);
      if (!rec) {
        res.status(404).json({ error: 'Attendance record not found', code: 'NOT_FOUND' });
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
      const limitRaw = Number(req.query.limit || 50);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(200, Math.floor(limitRaw)) : 50;

      const page = await storeRef.current.queryAudit({
        companyId: cid,
        action: actionFilter || undefined,
        cursor: cursorRaw || undefined,
        limit,
      });
      res.json(page);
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

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: message, code: 'INTERNAL_ERROR', requestId: res.getHeader('X-Request-ID') });
  });

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Smart Attendance server listening on http://0.0.0.0:${PORT} (adapter=${storeRef.current.adapterName}, db=${storeRef.current.databaseName})`,
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
