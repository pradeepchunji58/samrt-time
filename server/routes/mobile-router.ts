import path from 'node:path';
import express from 'express';
import type { AppContext } from '../app-context.ts';
import { hashPassword, sha256Hex, uuidv7, verifyPassword } from '../crypto.ts';
import {
  composeRoutePublicUrl,
  DEFAULT_PUBLIC_APP_URL,
  getConfiguredBasePath,
  normalizePublicAppUrlInput,
} from '../server-config.ts';
import { composePublicAppUrl, joinBasePath } from '../../shared/base-path.ts';
import {
  fetchAndCountCurrentReleaseZip,
  makeMobileReleaseCurrent,
  MINIMUM_ANDROID_VERSION,
  MINIMUM_MOBILE_APP_VERSION,
  MOBILE_RELEASE_MAX_BYTES,
  MOBILE_RELEASE_RETENTION_LIMIT,
  MobileReleaseError,
  publishUploadedMobileZip,
  readPubspecVersion,
  resolvePublicMobileState,
  writeMobileAppEnv,
} from '../modules/mobile-releases.ts';
import {
  evaluateGeofenceCheck,
  type GeofenceZone,
  type LatLng,
} from '../modules/geofence.ts';
import {
  GENERIC_LOGIN_ERROR,
  MOBILE_SESSION_IDLE_MS,
  type ServerSession,
} from '../modules/identity.ts';
import { isPendingOnboardingLogin } from '../modules/onboarding.ts';
import {
  buildMobileCalendar,
  buildMobileProfileRequirements,
  formatLocalTimeHHMM,
  localDateInTz,
  mapAttendanceStatusToMobile,
  type MobileHomeStatus,
  type MobileProfileDocument,
} from '../modules/mobile.ts';
import {
  DEFAULT_CHIN_CROP_RATIO,
  MAX_PHOTO_UPLOAD_BYTES,
  PHOTO_CONSENT_LINE,
  PLACEHOLDER_PORTRAIT_SVG,
  processEmployeePhoto,
  STANDARD_CHIN_CROP_RATIONALE,
  type PhotoAdjustments,
} from '../modules/photo-pipeline.ts';
import { VaultProviderError } from '../modules/document-vault.ts';
import {
  FIELD_ACTIVITY_CATEGORIES,
  getLocalMinutesOfDay,
  StandardPunchSource,
  type ApprovalExceptionCode,
  type FieldActivityCategory,
  type PunchSourceType,
  type PunchType,
} from '../modules/attendance_engine.ts';
import {
  formatUtcTime12h,
  getTimezoneOffsetLabel,
  isCheckOutBeforeShiftEnd,
  resolveEarlyCheckoutMode,
  resolveEffectivePunchSources,
  resolveGreetingPeriod,
  verifyWorkSiteQrToken,
} from '../modules/attendance-policies.ts';
import { formatHHMM24To12Label } from '../modules/bulk_attendance.ts';
import { createAttendanceAppealSubmission } from './attendance-appeals-router.ts';
import { resolveEmployeeSchedule } from '../modules/scheduling.ts';
import {
  DEMO_COMPANY_CODE,
  defaultCompanyPolicies,
  defaultPhotoSettings,
  normalizeCompanyCode,
  withCompanyLogoUrl,
  type Company,
  type DataStore,
  type EmployeeRecord,
  type Role,
  type WorkSite,
} from '../store.ts';
import type { RequestPrincipal, RequestWithAuth } from './modules-router.ts';

export interface MobileRouterDeps {
  asyncHandler: (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ) => express.RequestHandler;
  checkCompositeLoginLimit: (ip: string, companyCode: string, identifier: string) => boolean;
  getClientMeta: (req: express.Request) => { userAgent: string; ipAddress: string };
  authMiddleware?: express.RequestHandler;
  requirePermission?: (permission: string) => express.RequestHandler;
}

const SUPPORTED_LANGUAGES: Array<'en' | 'ar'> = ['en', 'ar'];

function deriveRequestOrigin(req: express.Request): string {
  const protoRaw = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const proto = protoRaw === 'https' ? 'https' : 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : '';
}

function parseMultipartZipUpload(
  bodyBuf: Buffer,
  contentType: string,
): { fileBuffer: Buffer; fileName?: string; version?: string } | null {
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  const boundary = match?.[1] || match?.[2];
  if (!boundary) return null;

  const delim = Buffer.from(`--${boundary}`, 'latin1');
  const crlfCrlf = Buffer.from('\r\n\r\n', 'latin1');
  let fileBuffer: Buffer | null = null;
  let fileName: string | undefined;
  let version: string | undefined;

  let pos = bodyBuf.indexOf(delim);
  while (pos >= 0) {
    const partStart = pos + delim.length;
    if (bodyBuf[partStart] === 0x2d && bodyBuf[partStart + 1] === 0x2d) {
      break;
    }
    const afterSep =
      bodyBuf[partStart] === 0x0d && bodyBuf[partStart + 1] === 0x0a
        ? partStart + 2
        : partStart;
    const nextPos = bodyBuf.indexOf(delim, afterSep);
    if (nextPos < 0) break;

    const headerEnd = bodyBuf.indexOf(crlfCrlf, afterSep);
    if (headerEnd > 0 && headerEnd < nextPos) {
      const headersRaw = bodyBuf.subarray(afterSep, headerEnd).toString('utf8');
      const dataStart = headerEnd + 4;
      let dataEnd = nextPos;
      if (dataEnd >= 2 && bodyBuf[dataEnd - 2] === 0x0d && bodyBuf[dataEnd - 1] === 0x0a) {
        dataEnd -= 2;
      }
      const partData = bodyBuf.subarray(dataStart, Math.max(dataStart, dataEnd));
      const dispLine = headersRaw
        .split(/\r?\n/)
        .find((l) => /^content-disposition:/i.test(l)) || '';
      const nameMatch = dispLine.match(/name="([^"]+)"/i);
      const fileMatch = dispLine.match(/filename="([^"]*)"/i);
      const fieldName = nameMatch?.[1] || '';

      if (fileMatch || fieldName === 'file' || fieldName === 'package' || fieldName === 'zip') {
        fileBuffer = partData;
        if (fileMatch?.[1]) {
          fileName = fileMatch[1];
        }
      } else if (fieldName === 'version') {
        version = partData.toString('utf8').trim();
      }
    }
    pos = nextPos;
  }

  if (!fileBuffer) return null;
  return { fileBuffer, fileName, version };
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

function createMobileRateLimiter(maxPerMinute = 180): express.RequestHandler {
  const hits = new Map<string, { count: number; resetAtMs: number }>();
  return (req, res, next) => {
    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || 'unknown';
    const nowMs = Date.now();
    const cur = hits.get(ip);
    if (!cur || nowMs >= cur.resetAtMs) {
      hits.set(ip, { count: 1, resetAtMs: nowMs + 60_000 });
      next();
      return;
    }
    cur.count += 1;
    if (cur.count > maxPerMinute) {
      res.status(429).json({ error: 'Too many mobile API requests; retry shortly', code: 'RATE_LIMITED' });
      return;
    }
    next();
  };
}

function extractBearerToken(req: express.Request): string {
  const auth = String(req.headers.authorization || '').trim();
  if (!auth) return '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

async function resolveCompanyFromRequest(
  store: DataStore,
  req: express.Request,
  explicitCode?: string,
): Promise<{ ok: true; company: Company } | { ok: false; error: string }> {
  const rawExplicit = (explicitCode || '').trim();
  const queryOrHeader =
    rawExplicit ||
    String(req.query.companyCode || req.query.company || req.headers['x-company-code'] || '').trim();

  if (queryOrHeader) {
    const found =
      (await store.findCompanyByCode(normalizeCompanyCode(queryOrHeader))) ??
      (await store.findCompanyBySlug(queryOrHeader.toLowerCase())) ??
      (await store.getCompanyById(queryOrHeader));
    if (!found) {
      return { ok: false, error: 'Company not found for the supplied server URL or company code' };
    }
    return { ok: true, company: found };
  }

  // Try host subdomain slug detection (e.g. tdc.example.com -> tdc)
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0].toLowerCase();
  const firstLabel = hostHeader.split('.')[0] || '';
  if (firstLabel && !['localhost', '127', '0', 'api', 'app', 'www'].includes(firstLabel)) {
    const bySubdomain =
      (await store.findCompanyBySlug(firstLabel)) ??
      (await store.findCompanyByCode(firstLabel.toUpperCase()));
    if (bySubdomain) {
      return { ok: true, company: bySubdomain };
    }
  }

  const demo = (await store.findCompanyByCode(DEMO_COMPANY_CODE)) ?? (await store.findCompanyBySlug('demo'));
  if (demo) {
    return { ok: true, company: demo };
  }
  const all = await store.listCompanies();
  if (all.length > 0) {
    return { ok: true, company: all[0] };
  }
  return { ok: false, error: 'No workspace company initialized on this server' };
}

function buildFallbackSiteZone(companyId: string, site: WorkSite): GeofenceZone {
  return {
    id: `site:${site.id}`,
    companyId,
    workSiteId: site.id,
    name: site.name,
    shape: 'circle',
    centerLat: site.latitude,
    centerLng: site.longitude,
    radiusMeters: Math.max(20, site.radiusMeters || 250),
    vertices: [],
    outsidePolicy:
      site.verificationMode === 'remote_reason' || site.verificationMode === 'supervisor_approval'
        ? 'require_reason_and_approval'
        : 'allow_and_flag',
    maxAccuracyMeters: 150,
    rejectOnLowAccuracy: false,
    temporary: false,
    assignedEmployeeIds: [],
    assignedDepartments: [],
    assignedShiftIds: [],
    active: true,
    createdAtUtc: site.createdAtUtc,
  };
}

async function resolveEmployeeAndSite(
  store: DataStore,
  companyId: string,
  userId: string,
  overrideSiteId?: string,
): Promise<{
  employee: EmployeeRecord | null;
  site: WorkSite | null;
}> {
  const [employees, sites] = await Promise.all([
    store.listEmployees(companyId, '', ''),
    store.listWorkSites(companyId),
  ]);
  const employee = employees.find((e) => e.userId === userId) ?? null;
  const preferredSiteId = overrideSiteId || employee?.workSiteId || '';
  const site =
    (preferredSiteId ? sites.find((s) => s.id === preferredSiteId) : undefined) ??
    sites.find((s) => s.active) ??
    sites[0] ??
    null;
  return { employee, site };
}

function parsePunchType(raw: unknown): 'check_in' | 'check_out' | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase();
  if (clean === 'check-in' || clean === 'check_in' || clean === 'checkin') return 'check_in';
  if (clean === 'check-out' || clean === 'check_out' || clean === 'checkout') return 'check_out';
  return null;
}

function parseMobilePhotoAdjustments(raw: unknown): PhotoAdjustments {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  return {
    zoom: num(r.zoom),
    offsetX: num(r.offsetX),
    offsetY: num(r.offsetY),
    rotationDeg: num(r.rotationDeg),
    brightness: num(r.brightness),
  };
}

function resolveMobilePhotoUrl(emp: EmployeeRecord | null | undefined, profilePhotoFileId?: string): string | null {
  if (emp?.photoStatus === 'needs_review') {
    return '/api/v1/mobile/files/placeholder';
  }
  const fileId = emp?.processedPhotoFileId || profilePhotoFileId || emp?.photoFileId;
  if (!fileId) return null;
  return `/api/v1/mobile/files/${encodeURIComponent(fileId)}`;
}

function buildEmployeeStub(company: Company, p: RequestPrincipal, site: WorkSite | null): EmployeeRecord {
  const nowIso = new Date().toISOString();
  return {
    id: p.userId,
    companyId: company.id,
    userId: p.userId,
    fullName: p.fullName,
    email: p.email,
    role: p.role,
    department: 'Operations',
    workSiteId: site?.id || '',
    nationalIdEncrypted: '',
    nationalIdHash: '',
    nationalIdMasked: '',
    mobileEncrypted: '',
    mobileHash: '',
    mobileMasked: '',
    consentRecordedAtUtc: nowIso,
    consentVersion: 'v1.0',
    retentionUntilUtc: nowIso,
    active: true,
    createdAtUtc: nowIso,
  };
}

function computeDayRecordResponse(params: {
  company: Company;
  employee: EmployeeRecord;
  site: WorkSite | null;
  ctx: AppContext;
  dateStr: string;
  legacyAttendance: Awaited<ReturnType<DataStore['listAttendance']>>;
}) {
  const tz = params.site?.timezone || params.company.defaultTimezone || 'Asia/Riyadh';
  const sched = resolveEmployeeSchedule({
    store: params.ctx.scheduling,
    companyId: params.company.id,
    employeeId: params.employee.userId,
    dateStr: params.dateStr,
    siteId: params.site?.id,
    companyWeekendDays: params.company.weekendDays,
  });
  const summaries = params.ctx.attendanceEngine.listSummaries(
    params.company.id,
    params.employee.userId,
    params.dateStr.slice(0, 7),
  );
  const summary = summaries.find((s) => s.workDateLocal === params.dateStr);
  const rawPunches = params.ctx.attendanceEngine
    .listPunches(params.company.id, params.employee.userId, params.dateStr)
    .slice()
    .sort((a, b) => a.serverTimeUtc.localeCompare(b.serverTimeUtc));
  const leaves = params.ctx.attendanceEngine.leaves.filter(
    (l) => l.companyId === params.company.id && l.employeeId === params.employee.userId,
  );
  const onLeave = leaves.some((l) => l.startDate <= params.dateStr && l.endDate >= params.dateStr);
  const legacyRecord = params.legacyAttendance.find(
    (r) => localDateInTz(new Date(r.checkInUtc), tz) === params.dateStr,
  );

  const status: MobileHomeStatus = mapAttendanceStatusToMobile({
    summary,
    legacyRecord,
    scheduleStatus: sched.status,
    onLeave,
    startLocal: sched.effectiveStartLocal,
    lateGraceMinutes: sched.lateGraceMinutes,
    timeZone: tz,
    rawPunchesToday: rawPunches,
  });

  const openLegacy = params.legacyAttendance.find((r) => r.checkOutUtc === null) ?? null;
  const lastRaw = rawPunches.length > 0 ? rawPunches[rawPunches.length - 1] : null;
  const checkedIn = lastRaw
    ? lastRaw.punchType !== 'check_out'
    : Boolean(openLegacy);

  const actualPunches =
    rawPunches.length > 0
      ? rawPunches.map((ev) => ({
          id: ev.id,
          type: ev.punchType === 'check_out' ? 'check-out' : ev.punchType === 'check_in' ? 'check-in' : ev.punchType,
          serverTimeUtc: ev.serverTimeUtc,
          localTime: formatLocalTimeHHMM(ev.serverTimeUtc, tz),
          zoneId: ev.checkedZoneId ?? null,
          zoneName: ev.checkedZoneName ?? params.site?.name ?? null,
          distanceMeters: ev.distanceMeters ?? null,
          insideZone: ev.geofenceInside ?? true,
          riskFlags: ev.riskFlags,
          needsReview: ev.needsReview,
          source: ev.source,
          sourceLabel: ev.sourceLabel ?? (ev.isEmulator ? 'Emulator (test)' : undefined),
          isEmulator: Boolean(ev.isEmulator),
        }))
      : legacyRecord
        ? [
            {
              id: `${legacyRecord.id}:in`,
              type: 'check-in',
              serverTimeUtc: legacyRecord.checkInUtc,
              localTime: formatLocalTimeHHMM(legacyRecord.checkInUtc, tz),
              zoneId: legacyRecord.checkedZoneId ?? null,
              zoneName: legacyRecord.checkedZoneName ?? legacyRecord.workSiteName,
              distanceMeters: legacyRecord.distanceMeters,
              insideZone: legacyRecord.approvalStatus === 'auto_verified',
              riskFlags: legacyRecord.approvalStatus === 'pending_review' ? ['outside_zone'] : [],
              needsReview: legacyRecord.approvalStatus === 'pending_review',
              source: legacyRecord.source ?? 'mobile',
              sourceLabel: legacyRecord.sourceLabel,
              isEmulator: Boolean(legacyRecord.isEmulator),
            },
            ...(legacyRecord.checkOutUtc
              ? [
                  {
                    id: `${legacyRecord.id}:out`,
                    type: 'check-out',
                    serverTimeUtc: legacyRecord.checkOutUtc,
                    localTime: formatLocalTimeHHMM(legacyRecord.checkOutUtc, tz),
                    zoneId: legacyRecord.checkedZoneId ?? null,
                    zoneName: legacyRecord.checkedZoneName ?? legacyRecord.workSiteName,
                    distanceMeters: legacyRecord.distanceMeters,
                    insideZone: legacyRecord.approvalStatus === 'auto_verified',
                    riskFlags: [],
                    needsReview: false,
                    source: legacyRecord.source ?? 'mobile',
                    sourceLabel: legacyRecord.sourceLabel,
                    isEmulator: Boolean(legacyRecord.isEmulator),
                  },
                ]
              : []),
          ]
        : [];

  let zoneStatus: 'inside' | 'outside' | 'flagged' | 'unknown' = 'unknown';
  if (lastRaw) {
    if (lastRaw.geofenceInside === false) zoneStatus = 'outside';
    else if (lastRaw.riskFlags.length > 0 || lastRaw.needsReview) zoneStatus = 'flagged';
    else zoneStatus = 'inside';
  } else if (legacyRecord) {
    zoneStatus = legacyRecord.approvalStatus === 'auto_verified' ? 'inside' : 'flagged';
  }

  return {
    date: params.dateStr,
    timezone: tz,
    assignedShift: {
      id: sched.shift?.id ?? null,
      name: sched.shift?.name ?? 'Default Shift',
      type: sched.shift?.type ?? 'fixed',
      startLocal: sched.effectiveStartLocal,
      endLocal: sched.effectiveEndLocal,
      ramadanAdjusted: sched.isRamadan,
    },
    scheduledCheckIn: sched.effectiveStartLocal,
    scheduledCheckOut: sched.effectiveEndLocal,
    status,
    checkedIn,
    firstInUtc: summary?.firstCheckInUtc ?? (legacyRecord ? legacyRecord.checkInUtc : null),
    lastOutUtc: summary?.lastCheckOutUtc ?? (legacyRecord ? legacyRecord.checkOutUtc : null),
    workedMinutes:
      summary?.workedMinutes ??
      (legacyRecord?.workedMinutes || 0),
    lateMinutes: summary?.lateMinutes ?? 0,
    earlyLeaveMinutes: summary?.earlyLeaveMinutes ?? 0,
    actualPunches,
    zoneStatus,
  };
}

export function createMobileRouter(ctx: AppContext, deps: MobileRouterDeps): express.Router {
  const router = express.Router();
  const { asyncHandler, checkCompositeLoginLimit, getClientMeta } = deps;

  router.use(createMobileRateLimiter(180));

  interface MobileRequest extends RequestWithAuth {
    mobileSession?: ServerSession;
    mobileRawToken?: string;
  }

  const mobileAuth: express.RequestHandler = asyncHandler(async (req: MobileRequest, res, next) => {
    const rawTok = extractBearerToken(req);
    if (!rawTok) {
      res.status(401).json({ error: 'Bearer device session token required', code: 'UNAUTHORIZED' });
      return;
    }
    const validation = await ctx.sessions.validateAndTouchAsync(rawTok);
    if (!validation.ok) {
      res.status(401).json({
        error: `Mobile session invalid or expired (${validation.reason})`,
        code: validation.reason,
      });
      return;
    }
    const sess = validation.session;
    if (sess.scope !== 'workspace' || sess.sessionKind !== 'mobile') {
      res.status(401).json({ error: 'Invalid mobile device session token', code: 'UNAUTHORIZED' });
      return;
    }
    if (
      sess.mustChangePassword &&
      !['/auth/change-password', '/auth/logout', '/me', '/me/language'].some((p) => req.path === p)
    ) {
      res.status(403).json({
        error: 'Temporary password must be changed before accessing mobile workspace',
        code: 'PASSWORD_CHANGE_REQUIRED',
      });
      return;
    }

    const store = ctx.getStore();
    const company = await store.getCompanyById(sess.companyId);
    if (!company) {
      res.status(401).json({ error: 'Session company is no longer active', code: 'SESSION_STALE' });
      return;
    }

    req.mobileSession = sess;
    req.mobileRawToken = rawTok;
    req.principal = {
      sessionId: sess.id,
      scope: sess.scope,
      userId: sess.userId,
      companyId: sess.companyId,
      activeCompanyId: sess.companyId,
      email: sess.email,
      fullName: sess.fullName,
      role: sess.role,
      permissions: sess.permissions,
      mustChangePassword: sess.mustChangePassword,
    };
    next();
  });

  // -------------------------------------------------------------------------
  // 1. Public Server Configuration, Release Info & APK Download
  // -------------------------------------------------------------------------
  router.get(
    '/config',
    asyncHandler(async (req, res) => {
      const store = ctx.getStore();
      const resolved = await resolveCompanyFromRequest(store, req);
      if (!resolved.ok) {
        res.status(404).json({ error: resolved.error, code: 'COMPANY_NOT_FOUND' });
        return;
      }
      const c = withCompanyLogoUrl(resolved.company);
      const reqOrigin = deriveRequestOrigin(req);
      const state = await resolvePublicMobileState(ctx, reqOrigin, c.id);
      res.json({
        companyId: c.id,
        companyCode: c.code || null,
        companySlug: c.slug,
        companyName: c.name,
        companyNameAr: c.nameAr || c.name,
        appName: c.appName || 'Smart Attendance',
        logoUrl: c.logoUrl || null,
        publicAppUrl: state.publicAppUrl,
        downloadUrl: state.fullDownloadUrl,
        publicPageUrl: state.fullPublicPageUrl,
        supportedLanguages: SUPPORTED_LANGUAGES,
        defaultLanguage: c.defaultLanguage || 'en',
        minimumAppVersion: state.minimumAppVersion,
        minimumAndroidVersion: state.minimumAndroidVersion,
        signInPolicy: {
          allowEmail: c.signInPolicy?.allowEmail !== false,
          allowEmployeeId: c.signInPolicy?.allowEmployeeId !== false,
          minPasswordLength: c.signInPolicy?.minPasswordLength ?? 10,
          requireUppercase: c.signInPolicy?.requireUppercase !== false,
          requireNumber: c.signInPolicy?.requireNumber !== false,
        },
      });
    }),
  );

  // Public mobile app metadata (no sign-in required)
  router.get(
    '/app-info',
    asyncHandler(async (req, res) => {
      const reqOrigin = deriveRequestOrigin(req);
      const state = await resolvePublicMobileState(ctx, reqOrigin);
      res.json({
        appName: state.appName,
        version: state.version,
        buildNumber: state.buildNumber,
        minimumAppVersion: state.minimumAppVersion,
        minimumAndroidVersion: state.minimumAndroidVersion,
        publicAppUrl: state.publicAppUrl,
        downloadUrl: state.downloadUrl,
        publicPageUrl: state.publicPageUrl,
        packageReady: state.packageReady,
        downloadCount: state.downloadCount,
        source: state.source,
        packageInfo: state.packageInfo,
      });
    }),
  );

  // Public APK-only ZIP download stream with persistent download counting
  router.get(
    '/download',
    asyncHandler(async (_req, res) => {
      const downloaded = await fetchAndCountCurrentReleaseZip(ctx);
      if (!downloaded) {
        res.status(404).json({
          error: 'No Android APK release is published yet. Upload one in Settings > Mobile Application or place the APK-only ZIP in public/downloads.',
          code: 'PACKAGE_NOT_FOUND',
        });
        return;
      }

      const safeFileName = path.basename(downloaded.zipFileName).replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
      res.setHeader('Content-Length', String(downloaded.buffer.length));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.send(downloaded.buffer);
    }),
  );

  // SuperAdmin enforcement helper for Settings > Mobile Application
  const requireSuperAdmin: express.RequestHandler = (req: MobileRequest, res, next) => {
    const p = req.principal;
    if (!p || p.role !== 'SuperAdmin') {
      res.status(403).json({
        error: 'Only SuperAdmin can manage Mobile Application releases',
        code: 'SUPERADMIN_REQUIRED',
      });
      return;
    }
    next();
  };

  const superAdminHandlers: express.RequestHandler[] = [];
  if (deps.authMiddleware) superAdminHandlers.push(deps.authMiddleware);
  if (deps.requirePermission) superAdminHandlers.push(deps.requirePermission('system:updates'));
  superAdminHandlers.push(requireSuperAdmin);

  const rawZipUploadMiddleware: express.RequestHandler = (req, res, next) => {
    if (Buffer.isBuffer(req.body)) {
      next();
      return;
    }
    express.raw({
      limit: MOBILE_RELEASE_MAX_BYTES + 2 * 1024 * 1024,
      type: () => true,
    })(req, res, (err) => {
      if (err) {
        const type = (err as { type?: string }).type;
        if (type === 'entity.too.large') {
          res.status(413).json({
            error: 'Uploaded ZIP exceeds the maximum allowed size of 200 MB.',
            code: 'FILE_TOO_LARGE',
          });
          return;
        }
        res.status(400).json({ error: 'Invalid upload request payload', code: 'INVALID_UPLOAD' });
        return;
      }
      next();
    });
  };

  router.get(
    '/releases',
    ...superAdminHandlers,
    asyncHandler(async (req: MobileRequest, res) => {
      const reqOrigin = deriveRequestOrigin(req);
      const state = await resolvePublicMobileState(ctx, reqOrigin, req.principal?.activeCompanyId);
      res.json({
        publicAppUrl: state.publicAppUrl,
        defaultPublicAppUrl: DEFAULT_PUBLIC_APP_URL,
        publicPageUrl: state.publicPageUrl,
        downloadUrl: state.downloadUrl,
        maxUploadBytes: MOBILE_RELEASE_MAX_BYTES,
        maxRetained: MOBILE_RELEASE_RETENTION_LIMIT,
        currentRelease: state.currentRelease,
        packageInfo: state.packageInfo,
        releases: state.releases,
        fallbackRelease: state.fallbackRelease
          ? {
              version: state.fallbackRelease.version,
              apkFileName: state.fallbackRelease.apkFileName,
              zipFileName: state.fallbackRelease.zipFileName,
              sizeBytes: state.fallbackRelease.sizeBytes,
              sha256: state.fallbackRelease.sha256,
              releasedAtUtc: state.fallbackRelease.releasedAtUtc,
              downloadCount: state.fallbackRelease.downloadCount,
            }
          : null,
        storage: state.storage,
      });
    }),
  );

  router.post(
    '/releases/upload',
    ...superAdminHandlers,
    rawZipUploadMiddleware,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      const rawBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

      let zipBuffer = rawBuf;
      let originalFileName = String(
        req.headers['x-file-name'] || req.query.fileName || '',
      ).trim();
      if (originalFileName) {
        try {
          originalFileName = decodeURIComponent(originalFileName);
        } catch {
          // use as-is
        }
      }
      let explicitVersion = String(
        req.headers['x-app-version'] || req.query.version || '',
      ).trim();

      if (contentType.includes('multipart/form-data')) {
        const parsed = parseMultipartZipUpload(rawBuf, String(req.headers['content-type'] || ''));
        if (!parsed) {
          res.status(400).json({
            error: 'Multipart upload must include a .zip file field.',
            code: 'INVALID_UPLOAD',
          });
          return;
        }
        zipBuffer = parsed.fileBuffer;
        if (parsed.fileName) originalFileName = parsed.fileName;
        if (parsed.version && !explicitVersion) explicitVersion = parsed.version;
      }

      try {
        const result = await publishUploadedMobileZip(ctx, {
          buffer: zipBuffer,
          originalFileName,
          explicitVersion,
          preferredCompanyId: p.activeCompanyId,
          actorUserId: p.userId,
          actorName: p.fullName,
        });

        await ctx.getStore().appendAudit({
          companyId: p.activeCompanyId,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'mobile.release_uploaded',
          targetType: 'mobile_release',
          targetId: result.release.id,
          summary: `Published Android release v${result.release.version} (${result.release.zipFileName}) to ${result.vaultTarget.providerLabel}`,
          after: {
            version: result.release.version,
            sizeBytes: result.release.sizeBytes,
            sha256: result.release.sha256,
            storageProvider: result.release.storageProvider,
            storageKey: result.release.storageKey,
          },
        });

        const state = await resolvePublicMobileState(ctx, deriveRequestOrigin(req), p.activeCompanyId);
        res.status(201).json({
          ok: true,
          release: result.release,
          releases: state.releases,
          storage: state.storage,
          packageInfo: state.packageInfo,
        });
      } catch (err) {
        if (err instanceof MobileReleaseError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        throw err;
      }
    }),
  );

  router.post(
    '/releases/:releaseId/make-current',
    ...superAdminHandlers,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const releaseId = String(req.params.releaseId || '').trim();
      try {
        const result = await makeMobileReleaseCurrent(ctx, releaseId);
        await ctx.getStore().appendAudit({
          companyId: p.activeCompanyId,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'mobile.release_activated',
          targetType: 'mobile_release',
          targetId: releaseId,
          summary: `Set Android release v${result.current.version} as current`,
          after: { version: result.current.version, sha256: result.current.sha256 },
        });
        const state = await resolvePublicMobileState(ctx, deriveRequestOrigin(req), p.activeCompanyId);
        res.json({
          ok: true,
          currentRelease: result.current,
          releases: state.releases,
          packageInfo: state.packageInfo,
        });
      } catch (err) {
        if (err instanceof MobileReleaseError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }
    }),
  );

  router.put(
    '/public-url',
    ...superAdminHandlers,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const rawUrl = typeof req.body?.publicAppUrl === 'string' ? req.body.publicAppUrl.trim() : '';
      const targetUrl = rawUrl || DEFAULT_PUBLIC_APP_URL;
      const normalized = normalizePublicAppUrlInput(targetUrl);
      if (!normalized) {
        res.status(400).json({
          error: 'Hosted URL must be a valid http:// or https:// address',
          code: 'INVALID_PUBLIC_URL',
        });
        return;
      }
      const savedUrl = ctx.serverConfig ? ctx.serverConfig.setPublicAppUrl(normalized) : normalized;
      const pubspec = readPubspecVersion();
      writeMobileAppEnv(savedUrl, pubspec.version, pubspec.buildNumber);

      await ctx.getStore().appendAudit({
        companyId: p.activeCompanyId,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'mobile.public_url_updated',
        targetType: 'server_config',
        targetId: 'PUBLIC_APP_URL',
        summary: `Updated PUBLIC_APP_URL to ${savedUrl}`,
        after: { publicAppUrl: savedUrl },
      });

      const state = await resolvePublicMobileState(ctx, deriveRequestOrigin(req), p.activeCompanyId);
      res.json({
        ok: true,
        publicAppUrl: savedUrl,
        packageInfo: state.packageInfo,
      });
    }),
  );

  const packageAuthHandlers: express.RequestHandler[] = [];
  if (deps.authMiddleware) packageAuthHandlers.push(deps.authMiddleware);
  if (deps.requirePermission) packageAuthHandlers.push(deps.requirePermission('companies:settings'));

  router.post(
    '/package',
    ...packageAuthHandlers,
    asyncHandler(async (req: MobileRequest, res) => {
      const body = (req.body ?? {}) as { publicAppUrl?: unknown };
      let nextUrl = ctx.serverConfig?.getPublicAppUrl() || DEFAULT_PUBLIC_APP_URL;
      if (typeof body.publicAppUrl === 'string' && body.publicAppUrl.trim()) {
        const normalized = normalizePublicAppUrlInput(body.publicAppUrl);
        if (!normalized) {
          res.status(400).json({
            error: 'Hosted URL must be a valid http:// or https:// address',
            code: 'INVALID_PUBLIC_URL',
          });
          return;
        }
        nextUrl = ctx.serverConfig ? ctx.serverConfig.setPublicAppUrl(normalized) : normalized;
      }

      const pubspec = readPubspecVersion();
      writeMobileAppEnv(nextUrl, pubspec.version, pubspec.buildNumber);

      const p = req.principal;
      if (p) {
        await ctx.getStore().appendAudit({
          companyId: p.activeCompanyId,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'mobile.public_url_updated',
          targetType: 'mobile_package',
          targetId: 'PUBLIC_APP_URL',
          summary: `Updated PUBLIC_APP_URL to ${nextUrl}`,
          after: { publicAppUrl: nextUrl },
        });
      }

      const basePath = getConfiguredBasePath();
      const effectiveUrl = composePublicAppUrl(nextUrl, basePath) || nextUrl;
      const state = await resolvePublicMobileState(ctx, deriveRequestOrigin(req), p?.activeCompanyId);
      res.json({
        ok: true,
        publicAppUrl: effectiveUrl,
        downloadUrl: composeRoutePublicUrl(nextUrl, '/api/v1/mobile/download', basePath),
        relativeDownloadUrl: joinBasePath(basePath, '/api/v1/mobile/download'),
        packageReady: state.packageReady,
        packageInfo: state.packageInfo,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // 2. Device Session Auth (POST /auth/login, POST /auth/logout, POST /auth/change-password)
  // -------------------------------------------------------------------------
  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const store = ctx.getStore();
      const body = req.body ?? {};
      const rawCompanyCode = typeof body.companyCode === 'string' ? body.companyCode.trim() : '';
      const rawIdentifier =
        typeof body.employeeId === 'string' && body.employeeId.trim()
          ? body.employeeId.trim()
          : typeof body.identifier === 'string' && body.identifier.trim()
            ? body.identifier.trim()
            : typeof body.email === 'string' && body.email.trim()
              ? body.email.trim()
              : typeof body.username === 'string'
                ? body.username.trim()
                : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
      const deviceName = typeof body.deviceName === 'string' ? body.deviceName.trim() : '';
      const platform = typeof body.platform === 'string' ? body.platform.trim() : '';
      const appVersion = typeof body.appVersion === 'string' ? body.appVersion.trim() : '';
      const pushToken = typeof body.pushToken === 'string' ? body.pushToken.trim() : '';

      const tStart = performance.now();
      const meta = getClientMeta(req);
      const tRate0 = performance.now();
      const rlRes = await ctx.cache.checkRateLimit(`rl:mobile_login:${meta.ipAddress}`, 60, 300);
      const compositeOk = checkCompositeLoginLimit(meta.ipAddress, rawCompanyCode || 'default', rawIdentifier);
      const rateLimitMs = Math.round(performance.now() - tRate0);
      const redisCalls = rlRes.redisCall ? [rlRes.redisCall] : [];

      if (!rlRes.allowed || !compositeOk) {
        ctx.recordLoginDiagnostic({
          timestampUtc: new Date().toISOString(),
          companyCode: rawCompanyCode || 'default',
          outcome: 'rate_limited',
          totalMs: Math.round(performance.now() - tStart),
          rateLimitMs,
          companyLookupMs: 0,
          userQueryMs: 0,
          passwordCheckMs: 0,
          onboardingCheckMs: 0,
          sessionCreateMs: 0,
          auditWriteMs: 0,
          sessionBackend: 'none',
          redisCalls,
          note: 'Mobile login rate limit exceeded',
        });
        res.status(429).json({ error: 'Too many login attempts, retry shortly', code: 'RATE_LIMITED' });
        return;
      }

      const tCompany0 = performance.now();
      const resolved = await resolveCompanyFromRequest(store, req, rawCompanyCode || undefined);
      const companyLookupMs = Math.round(performance.now() - tCompany0);
      if (!resolved.ok) {
        ctx.recordLoginDiagnostic({
          timestampUtc: new Date().toISOString(),
          companyCode: rawCompanyCode || 'default',
          outcome: 'failed',
          totalMs: Math.round(performance.now() - tStart),
          rateLimitMs,
          companyLookupMs,
          userQueryMs: 0,
          passwordCheckMs: 0,
          onboardingCheckMs: 0,
          sessionCreateMs: 0,
          auditWriteMs: 0,
          sessionBackend: 'none',
          redisCalls,
          note: 'Mobile company not found',
        });
        res.status(401).json({ error: GENERIC_LOGIN_ERROR, code: 'INVALID_CREDENTIALS' });
        return;
      }
      const company = resolved.company;

      const authResult = await ctx.authProvider.authenticate({
        companyCode: company.code || company.slug || company.id,
        identifier: rawIdentifier,
        password,
        preResolvedCompany: company,
      });
      const userQueryMs = authResult.timings?.userQueryMs ?? 0;
      const passwordCheckMs = authResult.timings?.passwordCheckMs ?? 0;

      if (!authResult.ok || !authResult.user) {
        const tOnb0 = performance.now();
        if (!authResult.code || authResult.code === 'INVALID_CREDENTIALS') {
          const pendingCheck = await isPendingOnboardingLogin({
            invitations: ctx.invitations,
            companyId: company.id,
            identifier: rawIdentifier,
          });
          if (pendingCheck.blocked) {
            const onboardingCheckMs = Math.round(performance.now() - tOnb0);
            const tAudit0 = performance.now();
            await store
              .appendAudit({
                companyId: company.id,
                actorUserId: 'anonymous',
                actorRole: 'Anonymous',
                action: 'mobile.onboarding_blocked',
                targetType: 'mobile_session',
                targetId: company.code || company.slug,
                summary: `Blocked mobile login for pending onboarding candidate (${rawIdentifier})`,
              })
              .catch(() => undefined);
            const auditWriteMs = Math.round(performance.now() - tAudit0);
            ctx.recordLoginDiagnostic({
              timestampUtc: new Date().toISOString(),
              companyCode: company.code || company.slug,
              outcome: 'blocked',
              totalMs: Math.round(performance.now() - tStart),
              rateLimitMs,
              companyLookupMs,
              userQueryMs,
              passwordCheckMs,
              onboardingCheckMs,
              sessionCreateMs: 0,
              auditWriteMs,
              sessionBackend: 'none',
              redisCalls,
            });
            res.status(403).json({
              error: pendingCheck.reason || 'Your onboarding is pending approval.',
              code: 'ONBOARDING_PENDING_APPROVAL',
            });
            return;
          }
        }
        const onboardingCheckMs = Math.round(performance.now() - tOnb0);
        const tAudit0 = performance.now();
        await store
          .appendAudit({
            companyId: company.id,
            actorUserId: 'anonymous',
            actorRole: 'Anonymous',
            action: 'mobile.login_failed',
            targetType: 'mobile_session',
            targetId: company.code || company.slug,
            summary: `Failed mobile login attempt (${authResult.code || 'INVALID_CREDENTIALS'})`,
            after: {
              companyCode: company.code || company.slug,
              identifier: rawIdentifier,
              reason: authResult.code || 'INVALID_CREDENTIALS',
            },
          })
          .catch(() => undefined);
        const auditWriteMs = Math.round(performance.now() - tAudit0);
        ctx.recordLoginDiagnostic({
          timestampUtc: new Date().toISOString(),
          companyCode: company.code || company.slug,
          outcome: 'failed',
          totalMs: Math.round(performance.now() - tStart),
          rateLimitMs,
          companyLookupMs,
          userQueryMs,
          passwordCheckMs,
          onboardingCheckMs,
          sessionCreateMs: 0,
          auditWriteMs,
          sessionBackend: 'none',
          redisCalls,
          note: authResult.code,
        });

        const status = authResult.code === 'LOCKED' ? 423 : authResult.code === 'POLICY_DENIED' ? 403 : 401;
        res.status(status).json({
          error: status === 401 ? GENERIC_LOGIN_ERROR : authResult.error || GENERIC_LOGIN_ERROR,
          code: status === 401 ? 'INVALID_CREDENTIALS' : authResult.code || 'INVALID_CREDENTIALS',
          retryAfterSeconds: authResult.retryAfterSeconds,
        });
        return;
      }

      const tOnb0 = performance.now();
      const matchedEmp =
        (await store.findEmployeeByUserId?.(company.id, authResult.user.id).catch(() => null)) ??
        (await store.listEmployees(company.id, '', '').then((rows) => rows.find((e) => e.userId === authResult.user!.id) ?? null).catch(() => null));
      const pendingUserCheck = await isPendingOnboardingLogin({
        invitations: ctx.invitations,
        companyId: company.id,
        identifier: rawIdentifier,
        userEmail: authResult.user.email,
        userId: authResult.user.id,
        employees: matchedEmp ? [matchedEmp] : [],
      });
      const onboardingCheckMs = Math.round(performance.now() - tOnb0);
      if (pendingUserCheck.blocked) {
        res.status(403).json({
          error: pendingUserCheck.reason || 'Your onboarding is pending approval.',
          code: 'ONBOARDING_PENDING_APPROVAL',
        });
        return;
      }

      const tSess0 = performance.now();
      const { rawToken, session } = ctx.sessions.createMobileSession({
        user: authResult.user,
        deviceId,
        deviceName,
        platform,
        appVersion,
        pushToken,
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
      });
      const persistRes = await ctx.sessions.persistSessionAsync(session);
      if (persistRes.redisCall) redisCalls.push(persistRes.redisCall);
      const sessionCreateMs = Math.round(performance.now() - tSess0);

      if (pushToken && session.deviceId) {
        ctx.mobile.registerPushToken({
          companyId: company.id,
          userId: authResult.user.id,
          deviceId: session.deviceId,
          sessionId: session.id,
          platform: platform || 'unknown',
          pushToken,
        });
      }

      const tAudit0 = performance.now();
      await store
        .appendAudit({
          companyId: company.id,
          actorUserId: authResult.user.id,
          actorRole: authResult.user.role,
          action: 'mobile.login_succeeded',
          targetType: 'mobile_session',
          targetId: session.id,
          summary: `Mobile device session created (${session.deviceLabel})`,
          after: {
            sessionId: session.id,
            deviceId: session.deviceId,
            platform: session.platform || 'unknown',
            idleDays: 90,
          },
        })
        .catch(() => undefined);
      const auditWriteMs = Math.round(performance.now() - tAudit0);

      const totalMs = Math.round(performance.now() - tStart);
      const diagEntry = {
        timestampUtc: new Date().toISOString(),
        companyCode: company.code || company.slug,
        outcome: 'success' as const,
        totalMs,
        rateLimitMs,
        companyLookupMs,
        userQueryMs,
        passwordCheckMs,
        onboardingCheckMs,
        sessionCreateMs,
        auditWriteMs,
        sessionBackend: persistRes.backend,
        redisCalls,
        note: 'mobile',
      };
      ctx.recordLoginDiagnostic(diagEntry);
      console.log(`[MOBILE_LOGIN_TIMING] ${JSON.stringify(diagEntry)}`);

      const enrichedCompany = withCompanyLogoUrl(company);
      res.status(200).json({
        token: rawToken,
        tokenType: 'Bearer',
        sessionId: session.id,
        deviceId: session.deviceId,
        expiresAtUtc: new Date(session.idleExpiresAtMs).toISOString(),
        absoluteExpiresAtUtc: new Date(session.absoluteExpiresAtMs).toISOString(),
        idleDays: Math.round(MOBILE_SESSION_IDLE_MS / 86400_000),
        mustChangePassword: session.mustChangePassword,
        user: {
          userId: authResult.user.id,
          employeeCode: authResult.user.employeeCode || null,
          fullName: authResult.user.fullName,
          email: authResult.user.email,
          role: authResult.user.role,
          languagePreference: authResult.user.languagePreference || company.defaultLanguage || 'en',
        },
        company: {
          id: enrichedCompany.id,
          code: enrichedCompany.code || null,
          name: enrichedCompany.name,
          nameAr: enrichedCompany.nameAr || enrichedCompany.name,
          logoUrl: enrichedCompany.logoUrl || null,
        },
      });
    }),
  );

  router.post(
    '/auth/logout',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const raw = req.mobileRawToken || '';
      if (raw) {
        ctx.sessions.revokeByRawToken(raw);
      }
      await ctx.getStore().appendAudit({
        companyId: p.activeCompanyId,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'mobile.logout',
        targetType: 'mobile_session',
        targetId: p.sessionId,
        summary: 'Mobile user revoked current device session',
      });
      res.status(204).end();
    }),
  );

  router.post(
    '/auth/change-password',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const { currentPassword, newPassword } = req.body ?? {};
      if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
        res.status(400).json({ error: 'currentPassword and newPassword are required', code: 'INVALID_INPUT' });
        return;
      }
      const store = ctx.getStore();
      const user = await store.getUserById(p.userId);
      if (!user || !verifyPassword(currentPassword, user.passwordHash)) {
        res.status(401).json({ error: 'Current password is incorrect', code: 'INVALID_CREDENTIALS' });
        return;
      }
      if (currentPassword === newPassword) {
        res.status(400).json({ error: 'New password must differ from temporary or current password', code: 'SAME_PASSWORD' });
        return;
      }
      const company = await store.getCompanyById(user.companyId);
      const policy = company?.signInPolicy ?? defaultCompanyPolicies().signInPolicy;
      const pwdErr = validatePasswordAgainstPolicy(newPassword, policy);
      if (pwdErr) {
        res.status(400).json({ error: pwdErr, code: 'WEAK_PASSWORD' });
        return;
      }
      await store.updateUserPassword(user.id, hashPassword(newPassword), false);
      ctx.sessions.setMustChangePassword(user.id, false);
      await store.appendAudit({
        companyId: p.activeCompanyId,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'mobile.password_changed',
        targetType: 'user',
        targetId: user.id,
        summary: 'Mobile user updated password and cleared forced-change lock',
      });
      res.json({ ok: true, mustChangePassword: false });
    }),
  );

  // -------------------------------------------------------------------------
  // 3. Employee Identity & Language Preference (GET /me, PUT /me/language)
  // -------------------------------------------------------------------------
  router.get(
    '/me',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const [company, user, resolved] = await Promise.all([
        store.getCompanyById(p.activeCompanyId),
        store.getUserById(p.userId),
        resolveEmployeeAndSite(store, p.activeCompanyId, p.userId),
      ]);
      const emp = resolved.employee;
      const site = resolved.site;
      const profile = emp ? ctx.mobile.getOrCreateProfile(p.activeCompanyId, emp) : null;
      const photoUrl = resolveMobilePhotoUrl(emp, profile?.photoFileId);
      const ps = company?.photoSettings ?? defaultPhotoSettings();

      const lang: 'en' | 'ar' =
        user?.languagePreference ||
        req.mobileSession?.languagePreference ||
        company?.defaultLanguage ||
        'en';

      res.json({
        userId: p.userId,
        employeeId: emp?.employeeCode || user?.employeeCode || emp?.id || p.userId,
        employeeRecordId: emp?.id || null,
        photoUrl,
        processedPhotoUrl: photoUrl,
        photoStatus: emp?.photoStatus ?? 'none',
        photoReviewComment: emp?.photoReviewComment ?? null,
        photoConsentLine: ps.consentLine || PHOTO_CONSENT_LINE,
        photoChinCropRatio: ps.chinCropRatio ?? DEFAULT_CHIN_CROP_RATIO,
        nameEn: profile?.fullNameEn || emp?.fullName || p.fullName,
        nameAr: profile?.fullNameAr || emp?.fullNameAr || emp?.fullName || p.fullName,
        designation: profile?.designation || emp?.jobTitle || emp?.role || p.role,
        department: profile?.department || emp?.department || 'Operations',
        site: site
          ? {
              id: site.id,
              name: site.name,
              nameAr: site.nameAr || site.name,
              timezone: site.timezone,
            }
          : null,
        languagePreference: lang,
        role: p.role,
        mustChangePassword: p.mustChangePassword,
      });
    }),
  );

  router.put(
    '/me/language',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const rawLang = String(req.body?.language || req.body?.languagePreference || '').trim().toLowerCase();
      if (rawLang !== 'en' && rawLang !== 'ar') {
        res.status(400).json({ error: 'language must be "en" or "ar"', code: 'INVALID_LANGUAGE' });
        return;
      }
      const store = ctx.getStore();
      await store.updateUserLanguagePreference(p.userId, rawLang);
      ctx.sessions.setLanguagePreference(p.userId, rawLang);
      await store.appendAudit({
        companyId: p.activeCompanyId,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'mobile.language_updated',
        targetType: 'user',
        targetId: p.userId,
        summary: `Updated mobile language preference to ${rawLang}`,
        after: { languagePreference: rawLang },
      });
      res.json({ languagePreference: rawLang });
    }),
  );

  // -------------------------------------------------------------------------
  // 4. Home Summary & Monthly Calendar (GET /home, GET /calendar)
  // -------------------------------------------------------------------------
  router.get(
    '/home',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const [company, resolved, legacyAttendance, shifts, appeals] = await Promise.all([
        store.getCompanyById(p.activeCompanyId),
        resolveEmployeeAndSite(store, p.activeCompanyId, p.userId),
        store.listAttendance(p.activeCompanyId, p.userId),
        store.listCompanyShifts(p.activeCompanyId),
        store.listAttendanceAppeals(p.activeCompanyId),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const emp = resolved.employee ?? buildEmployeeStub(company, p, resolved.site);
      const tz = resolved.site?.timezone || company.defaultTimezone || 'Asia/Riyadh';
      const now = new Date();
      const nowIso = now.toISOString();
      const todayLocal = localDateInTz(now, tz);
      const dayRecord = computeDayRecordResponse({
        company,
        employee: emp,
        site: resolved.site,
        ctx,
        dateStr: todayLocal,
        legacyAttendance,
      });
      const matchedShift =
        shifts.find((s) => s.id === emp.shiftId || s.id === resolved.site?.defaultShiftId) ?? null;
      const allowedPunchSources = resolveEffectivePunchSources({
        site: resolved.site,
        shift: matchedShift,
        company,
      });
      const earlyCheckoutReasonMode = resolveEarlyCheckoutMode(company);
      const earlyCheckoutRequiredNow =
        earlyCheckoutReasonMode === 'always' ||
        (earlyCheckoutReasonMode === 'early_only' &&
          isCheckOutBeforeShiftEnd({
            checkOutTimeUtc: nowIso,
            timeZone: tz,
            shiftStartLocal: dayRecord.scheduledCheckIn,
            shiftEndLocal: dayRecord.scheduledCheckOut,
            crossMidnight: Boolean(matchedShift?.crossMidnight),
          }));
      const { minutes } = getLocalMinutesOfDay(nowIso, tz);

      res.json({
        ...dayRecord,
        serverNowUtc: nowIso,
        siteLocalTime12h: formatUtcTime12h(now, tz),
        timezoneOffsetLabel: getTimezoneOffsetLabel(now, tz),
        greetingPeriod: resolveGreetingPeriod(minutes),
        scheduledCheckIn12h: formatHHMM24To12Label(dayRecord.scheduledCheckIn),
        scheduledCheckOut12h: formatHHMM24To12Label(dayRecord.scheduledCheckOut),
        allowedPunchSources,
        earlyCheckoutReasonMode,
        earlyCheckoutRequiredNow,
        appealMaxDaysBack: company.appealMaxDaysBack ?? 7,
        appealTwoStageApproval: Boolean(company.appealTwoStageApproval),
        siteQrEnabled: Boolean(resolved.site?.qrSecret),
        recentAppeals: appeals
          .filter((a) => a.employeeUserId === p.userId)
          .sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc))
          .slice(0, 10),
      });
    }),
  );

  router.get(
    '/calendar',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const [company, resolved, legacyAttendance] = await Promise.all([
        store.getCompanyById(p.activeCompanyId),
        resolveEmployeeAndSite(store, p.activeCompanyId, p.userId),
        store.listAttendance(p.activeCompanyId, p.userId),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const emp = resolved.employee ?? buildEmployeeStub(company, p, resolved.site);
      const tz = resolved.site?.timezone || company.defaultTimezone || 'Asia/Riyadh';
      const defaultMonth = localDateInTz(new Date(), tz).slice(0, 7);
      const requestedMonth = typeof req.query.month === 'string' && req.query.month.trim()
        ? req.query.month.trim()
        : defaultMonth;
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth)) {
        res.status(400).json({ error: 'month must be in YYYY-MM format', code: 'INVALID_MONTH' });
        return;
      }
      const summaries = ctx.attendanceEngine.listSummaries(company.id, p.userId, requestedMonth);
      const leaves = ctx.attendanceEngine.leaves.filter(
        (l) => l.companyId === company.id && l.employeeId === p.userId,
      );
      const rawPunches = ctx.attendanceEngine.listPunches(company.id, p.userId);
      const calendar = buildMobileCalendar({
        company,
        employee: emp,
        site: resolved.site,
        month: requestedMonth,
        scheduling: ctx.scheduling,
        summaries,
        leaves,
        legacyAttendance,
        rawPunches,
      });
      res.json(calendar);
    }),
  );

  // -------------------------------------------------------------------------
  // 5. Geofence Zones & Precheck (GET /zones, POST /punch/precheck)
  // -------------------------------------------------------------------------
  router.get(
    '/zones',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const resolved = await resolveEmployeeAndSite(store, p.activeCompanyId, p.userId);
      const site = resolved.site;
      const emp = resolved.employee;

      let zones: GeofenceZone[] = [];
      if (site) {
        zones = ctx.geofence
          .getApplicableZones({
            companyId: p.activeCompanyId,
            workSiteId: site.id,
            employeeId: p.userId,
            department: emp?.department,
            shiftId: emp?.shiftId,
          })
          .filter((z) => {
            if (!z.active) return false;
            if (z.temporary && z.expiresAtUtc && Date.parse(z.expiresAtUtc) < Date.now()) return false;
            return true;
          });
        if (zones.length === 0) {
          zones = [buildFallbackSiteZone(p.activeCompanyId, site)];
        }
      }

      res.json({
        workSite: site
          ? {
              id: site.id,
              name: site.name,
              nameAr: site.nameAr || site.name,
              siteType: site.siteType,
              timezone: site.timezone,
              latitude: site.latitude,
              longitude: site.longitude,
              radiusMeters: site.radiusMeters,
              verificationMode: site.verificationMode,
            }
          : null,
        zones: zones.map((z) => ({
          id: z.id,
          name: z.name,
          shape: z.shape,
          centerLat: z.centerLat,
          centerLng: z.centerLng,
          radiusMeters: z.radiusMeters,
          vertices: z.vertices,
          entryRule: z.outsidePolicy,
          accuracyLimitMeters: z.maxAccuracyMeters,
          rejectOnLowAccuracy: Boolean(z.rejectOnLowAccuracy),
          temporary: z.temporary,
          expiresAtUtc: z.expiresAtUtc || null,
        })),
      });
    }),
  );

  router.post(
    '/punch/precheck',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const b = req.body ?? {};
      if (typeof b.latitude !== 'number' || typeof b.longitude !== 'number') {
        res.status(400).json({ error: 'latitude and longitude numbers are required', code: 'INVALID_LOCATION' });
        return;
      }
      const accuracyMeters = typeof b.accuracy === 'number'
        ? b.accuracy
        : typeof b.accuracyMeters === 'number'
          ? b.accuracyMeters
          : undefined;

      const store = ctx.getStore();
      const resolved = await resolveEmployeeAndSite(
        store,
        p.activeCompanyId,
        p.userId,
        typeof b.workSiteId === 'string' ? b.workSiteId : undefined,
      );
      const site = resolved.site;
      const emp = resolved.employee;

      if (!site) {
        res.status(404).json({ error: 'No active work site assigned to employee', code: 'WORKSITE_NOT_FOUND' });
        return;
      }

      let zones = ctx.geofence.getApplicableZones({
        companyId: p.activeCompanyId,
        workSiteId: site.id,
        employeeId: p.userId,
        department: emp?.department,
        shiftId: emp?.shiftId,
      });
      if (zones.length === 0) {
        zones = [buildFallbackSiteZone(p.activeCompanyId, site)];
      }

      const decision = evaluateGeofenceCheck({
        zones,
        point: { lat: b.latitude, lng: b.longitude },
        accuracyMeters,
        nowMs: Date.now(),
      });

      const allowed = decision.policyAction !== 'block';
      const reasonRequired = !decision.inside && decision.policyAction === 'require_reason';
      const message = decision.inside
        ? decision.accuracyOk
          ? `Inside zone "${decision.matchedZoneName}"`
          : `Inside zone "${decision.matchedZoneName}" with low GPS accuracy`
        : decision.policyAction === 'block'
          ? `Outside "${decision.matchedZoneName || site.name}" (${decision.distanceToNearestEdgeMeters}m past zone edge). Punching is blocked.`
          : reasonRequired
            ? `Outside "${decision.matchedZoneName || site.name}" (${decision.distanceToNearestEdgeMeters}m past zone edge). Reason required.`
            : `Outside "${decision.matchedZoneName || site.name}" (${decision.distanceToNearestEdgeMeters}m past zone edge). Punch allowed and flagged for review.`;

      res.json({
        inside: decision.inside,
        outside: !decision.inside,
        distanceMeters: decision.distanceMeters,
        distanceToNearestEdgeMeters: decision.distanceToNearestEdgeMeters,
        nearestZoneId: decision.matchedZoneId,
        nearestZoneName: decision.matchedZoneName || site.name,
        entryRule: decision.outsidePolicy,
        accuracyMeters: accuracyMeters ?? null,
        accuracyLimitMeters: decision.maxAccuracyMeters,
        accuracyOk: decision.accuracyOk,
        allowed,
        reasonRequired,
        fieldActivityRequired: !decision.inside && reasonRequired,
        fieldActivityRecommended: !decision.inside,
        fieldActivityCategories: FIELD_ACTIVITY_CATEGORIES,
        riskFlags: decision.riskFlags,
        message,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // 6. Authoritative Mobile Punch (POST /punch)
  // -------------------------------------------------------------------------
  router.post(
    '/punch',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const b = req.body ?? {};
      const punchType = parsePunchType(b.type ?? b.punchType);
      if (!punchType) {
        res.status(400).json({ error: 'type must be "check-in" or "check-out"', code: 'INVALID_PUNCH_TYPE' });
        return;
      }

      const store = ctx.getStore();
      const [company, resolved, shifts] = await Promise.all([
        store.getCompanyById(cid),
        resolveEmployeeAndSite(
          store,
          cid,
          p.userId,
          typeof b.workSiteId === 'string' ? b.workSiteId : undefined,
        ),
        store.listCompanyShifts(cid),
      ]);
      if (!company || !resolved.site) {
        res.status(404).json({ error: 'Assigned work site or company not found', code: 'WORKSITE_NOT_FOUND' });
        return;
      }
      const site = resolved.site;
      const emp = resolved.employee ?? buildEmployeeStub(company, p, site);

      if (punchType === 'check_in' && !site.active) {
        res.status(400).json({
          error: 'This work site is inactive and cannot accept new check-ins.',
          code: 'WORKSITE_INACTIVE',
        });
        return;
      }

      const qrTokenRaw = typeof b.qrToken === 'string' ? b.qrToken.trim() : '';
      let sourceType: PunchSourceType = 'mobile';
      if (qrTokenRaw) {
        if (!verifyWorkSiteQrToken(site, qrTokenRaw)) {
          res.status(403).json({ error: 'Invalid or expired project QR code token', code: 'INVALID_QR_TOKEN' });
          return;
        }
        sourceType = 'qr';
      }
      const matchedShift =
        shifts.find((s) => s.id === emp.shiftId || s.id === site.defaultShiftId) ?? null;
      const allowedChannels = resolveEffectivePunchSources({ site, shift: matchedShift, company });
      if (!allowedChannels.includes(sourceType === 'qr' ? 'qr' : 'mobile')) {
        res.status(403).json({
          error:
            sourceType === 'qr'
              ? 'QR attendance punching is disabled for this project or shift'
              : 'Mobile punching is disabled for this project or shift',
          code: 'SOURCE_NOT_ALLOWED',
          allowedPunchSources: allowedChannels,
        });
        return;
      }

      const now = new Date();
      const serverTimeUtc = now.toISOString();
      const workDateLocal = localDateInTz(now, site.timezone);

      if (ctx.attendanceEngine.isMonthLocked(cid, workDateLocal)) {
        res.status(409).json({
          error: `Payroll month ${workDateLocal.slice(0, 7)} is locked; punches are disabled`,
          code: 'MONTH_LOCKED',
        });
        return;
      }

      const earlyCheckoutMode = resolveEarlyCheckoutMode(company);
      const earlyCheckoutReason =
        typeof b.earlyCheckoutReason === 'string' && b.earlyCheckoutReason.trim()
          ? b.earlyCheckoutReason.trim()
          : typeof b.reason === 'string' && b.reason.trim()
            ? b.reason.trim()
            : '';
      if (punchType === 'check_out') {
        const sched = resolveEmployeeSchedule({
          store: ctx.scheduling,
          companyId: cid,
          employeeId: p.userId,
          dateStr: workDateLocal,
          siteId: site.id,
          companyWeekendDays: company.weekendDays,
        });
        const needsEarlyReason =
          earlyCheckoutMode === 'always' ||
          (earlyCheckoutMode === 'early_only' &&
            isCheckOutBeforeShiftEnd({
              checkOutTimeUtc: serverTimeUtc,
              timeZone: site.timezone,
              shiftStartLocal: sched.effectiveStartLocal,
              shiftEndLocal: sched.effectiveEndLocal,
              crossMidnight: Boolean(matchedShift?.crossMidnight),
            }));
        if (needsEarlyReason && earlyCheckoutReason.length < 3) {
          res.status(422).json({
            status: 'early-checkout-reason-required',
            code: 'EARLY_CHECKOUT_REASON_REQUIRED',
            earlyCheckoutReasonMode: earlyCheckoutMode,
            error:
              earlyCheckoutMode === 'always'
                ? 'Please provide a check-out reason before clocking out.'
                : 'Early check-out requires a reason before your shift end time.',
          });
          return;
        }
      }

      const rawDeviceTime = typeof b.deviceTime === 'string'
        ? b.deviceTime
        : typeof b.deviceTimeUtc === 'string'
          ? b.deviceTimeUtc
          : serverTimeUtc;
      const accuracyMeters = typeof b.accuracy === 'number'
        ? b.accuracy
        : typeof b.accuracyMeters === 'number'
          ? b.accuracyMeters
          : undefined;
      const deviceId = typeof b.deviceId === 'string' && b.deviceId.trim()
        ? b.deviceId.trim()
        : req.mobileSession?.deviceId || 'mobile-device';
      const isEmulatorRequest =
        String(req.headers['x-mobile-emulator'] || '').trim() === '1' ||
        Boolean(b.isEmulator) ||
        String(b.source || '').trim().toLowerCase() === 'emulator';
      const mockedLocation = Boolean(b.mockedLocation ?? b.isMockedLocation);
      if (mockedLocation && !isEmulatorRequest) {
        await store.appendAudit({
          companyId: cid,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'attendance.mobile_punch_mocked_rejected',
          targetType: 'mobile_punch',
          targetId: site.id,
          summary: `Rejected real mobile ${punchType} punch with mockedLocation=true`,
          after: { punchType, siteId: site.id, deviceId, mockedLocation: true },
          reason: 'Mocked location rejected for real punches',
        });
        res.status(403).json({
          status: 'rejected',
          code: 'MOCKED_LOCATION_REJECTED',
          error: 'Mocked locations are rejected for real punches and accepted only in emulator-tagged requests.',
          message: 'Mocked locations are rejected for real punches and accepted only in emulator-tagged requests.',
        });
        return;
      }

      const effectiveRecordSource: PunchSourceType = isEmulatorRequest ? 'emulator' : sourceType;
      const effectiveSourceLabel = isEmulatorRequest ? 'Emulator (test)' : undefined;

      const idempotencyKey = typeof b.idempotencyKey === 'string' && b.idempotencyKey.trim()
        ? b.idempotencyKey.trim()
        : `${punchType}:${workDateLocal}:${Math.floor(now.getTime() / 5000)}`;
      const reason = typeof b.reason === 'string'
        ? b.reason.trim()
        : typeof b.remoteNote === 'string'
          ? b.remoteNote.trim()
          : '';

      const point: LatLng | null =
        typeof b.latitude === 'number' && typeof b.longitude === 'number'
          ? { lat: b.latitude, lng: b.longitude }
          : null;

      let zones = ctx.geofence.getApplicableZones({
        companyId: cid,
        workSiteId: site.id,
        employeeId: p.userId,
        department: emp.department,
        shiftId: emp.shiftId,
      });
      if (zones.length === 0) {
        zones = [buildFallbackSiteZone(cid, site)];
      }

      // Check idempotency BEFORE rejecting or mutating state
      const existingPunch = ctx.attendanceEngine
        .listPunches(cid, p.userId)
        .find((ev) => ev.idempotencyKey === idempotencyKey);
      if (existingPunch) {
        const legacyAttendance = await store.listAttendance(cid, p.userId);
        const dayRecord = computeDayRecordResponse({
          company,
          employee: emp,
          site,
          ctx,
          dateStr: existingPunch.workDateLocal,
          legacyAttendance,
        });
        const status = existingPunch.needsReview ? 'flagged' : 'accepted';
        res.status(200).json({
          status,
          source: existingPunch.isEmulator ? 'emulator' : existingPunch.source || 'mobile',
          sourceLabel: existingPunch.sourceLabel ?? (existingPunch.isEmulator ? 'Emulator (test)' : undefined),
          isEmulator: Boolean(existingPunch.isEmulator),
          message: 'Punch already recorded (idempotent replay)',
          zoneName: existingPunch.checkedZoneName ?? site.name,
          distance: existingPunch.distanceMeters ?? 0,
          distanceMeters: existingPunch.distanceMeters ?? 0,
          geofence: {
            inside: existingPunch.geofenceInside ?? true,
            distanceMeters: existingPunch.distanceMeters ?? 0,
            matchedZoneId: existingPunch.checkedZoneId ?? null,
            matchedZoneName: existingPunch.checkedZoneName ?? site.name,
            matchedZone: existingPunch.checkedZoneSnapshot ?? null,
          },
          riskFlags: existingPunch.riskFlags,
          dayRecord,
          punchId: existingPunch.id,
          deduplicated: true,
        });
        return;
      }

      const lastPunch = ctx.attendanceEngine.getLastPunchForEmployee(cid, p.userId);
      const hasPunchedBefore = ctx.attendanceEngine.listPunches(cid, p.userId).length > 0;
      const sessionDeviceId = req.mobileSession?.deviceId || '';
      const isNewDevice =
        (hasPunchedBefore && !ctx.attendanceEngine.hasSeenDevice(cid, p.userId, deviceId)) ||
        (Boolean(sessionDeviceId) && deviceId !== sessionDeviceId && !ctx.attendanceEngine.hasSeenDevice(cid, p.userId, deviceId));

      const geoDecision = evaluateGeofenceCheck({
        zones,
        point,
        accuracyMeters,
        deviceTimeUtc: rawDeviceTime,
        serverTimeUtc,
        previousPunch:
          lastPunch && typeof lastPunch.latitude === 'number' && typeof lastPunch.longitude === 'number'
            ? { lat: lastPunch.latitude, lng: lastPunch.longitude, timeUtc: lastPunch.serverTimeUtc }
            : null,
        isNewDevice,
        isMockedSignal: mockedLocation,
        nowMs: now.getTime(),
      });

      const legacyBefore = await store.listAttendance(cid, p.userId);
      const currentDayRecord = computeDayRecordResponse({
        company,
        employee: emp,
        site,
        ctx,
        dateStr: workDateLocal,
        legacyAttendance: legacyBefore,
      });

      // Rejected punch (outside block zone or low-accuracy block) MUST still be logged for audit!
      if (geoDecision.policyAction === 'block') {
        const rejectReason =
          !geoDecision.accuracyOk
            ? `GPS accuracy (${accuracyMeters ?? 'unknown'}m) exceeds zone threshold (${geoDecision.maxAccuracyMeters}m).`
            : `Outside geofence "${geoDecision.matchedZoneName || site.name}" (${geoDecision.distanceToNearestEdgeMeters}m beyond edge).`;
        await store.appendAudit({
          companyId: cid,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'attendance.mobile_punch_rejected',
          targetType: 'mobile_punch',
          targetId: geoDecision.matchedZoneId || site.id,
          summary: `Rejected mobile ${punchType}: ${rejectReason}`,
          after: {
            punchType,
            zoneId: geoDecision.matchedZoneId,
            zoneName: geoDecision.matchedZoneName || site.name,
            distanceMeters: geoDecision.distanceMeters,
            distanceToNearestEdgeMeters: geoDecision.distanceToNearestEdgeMeters,
            riskFlags: geoDecision.riskFlags,
            deviceId,
          },
          reason: rejectReason,
        });
        ctx.mobile.addNotification({
          companyId: cid,
          userId: p.userId,
          title: 'Punch rejected by geofence policy',
          titleAr: 'تم رفض تسجيل الحضور حسب سياسة النطاق',
          body: rejectReason,
          bodyAr: rejectReason,
          category: 'punch',
        });
        res.status(403).json({
          status: 'rejected',
          code: 'GEOFENCE_BLOCKED',
          error: rejectReason,
          message: rejectReason,
          zoneName: geoDecision.matchedZoneName || site.name,
          distance: geoDecision.distanceMeters,
          distanceMeters: geoDecision.distanceMeters,
          distanceToNearestEdgeMeters: geoDecision.distanceToNearestEdgeMeters,
          riskFlags: geoDecision.riskFlags,
          dayRecord: currentDayRecord,
        });
        return;
      }

      const rawFieldCategory = typeof b.fieldActivityCategory === 'string' ? b.fieldActivityCategory.trim() : '';
      const validFieldCategory = FIELD_ACTIVITY_CATEGORIES.includes(rawFieldCategory as FieldActivityCategory)
        ? (rawFieldCategory as FieldActivityCategory)
        : null;
      if (rawFieldCategory && !validFieldCategory) {
        res.status(400).json({
          error: `fieldActivityCategory must be one of: ${FIELD_ACTIVITY_CATEGORIES.join(', ')}`,
          code: 'INVALID_FIELD_ACTIVITY_CATEGORY',
        });
        return;
      }
      const fieldComment =
        typeof b.fieldActivityComment === 'string' && b.fieldActivityComment.trim()
          ? b.fieldActivityComment.trim()
          : reason;
      const fieldAttachmentName =
        typeof b.fieldActivityAttachmentName === 'string' ? b.fieldActivityAttachmentName.trim() : '';
      const fieldAttachmentDataUrl =
        typeof b.fieldActivityAttachmentDataUrl === 'string' ? b.fieldActivityAttachmentDataUrl.trim() : '';

      // Reason required when outside a require_reason_and_approval zone and reason is missing
      if (!geoDecision.inside && geoDecision.policyAction === 'require_reason' && fieldComment.length < 5) {
        const msg = 'Outside assigned geofence zone: field activity category and comment (min 5 characters) are required.';
        await store.appendAudit({
          companyId: cid,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'attendance.mobile_punch_reason_required',
          targetType: 'mobile_punch',
          targetId: geoDecision.matchedZoneId || site.id,
          summary: `Mobile ${punchType} requires field activity reason outside "${geoDecision.matchedZoneName || site.name}"`,
          after: {
            punchType,
            zoneId: geoDecision.matchedZoneId,
            zoneName: geoDecision.matchedZoneName || site.name,
            distanceMeters: geoDecision.distanceMeters,
            distanceToNearestEdgeMeters: geoDecision.distanceToNearestEdgeMeters,
            riskFlags: geoDecision.riskFlags,
          },
        });
        res.status(422).json({
          status: 'reason-required',
          code: 'REASON_REQUIRED',
          fieldActivityRequired: true,
          allowedCategories: FIELD_ACTIVITY_CATEGORIES,
          error: msg,
          message: msg,
          zoneName: geoDecision.matchedZoneName || site.name,
          distance: geoDecision.distanceMeters,
          distanceMeters: geoDecision.distanceMeters,
          distanceToNearestEdgeMeters: geoDecision.distanceToNearestEdgeMeters,
          geofence: geoDecision,
          riskFlags: geoDecision.riskFlags,
          dayRecord: currentDayRecord,
        });
        return;
      }

      const effectiveRemoteNote = fieldComment || earlyCheckoutReason || reason;
      const needsReview = !geoDecision.inside || geoDecision.riskFlags.length > 0;
      const punchSource = new StandardPunchSource(effectiveRecordSource);
      const normalized = punchSource.normalize({
        companyId: cid,
        employeeId: p.userId,
        workSiteId: site.id,
        workDateLocal,
        siteTimezone: site.timezone,
        punchType,
        deviceTimeUtc: rawDeviceTime,
        serverTimeUtc,
        sourceLabel: effectiveSourceLabel,
        isEmulator: isEmulatorRequest,
        latitude: point?.lat,
        longitude: point?.lng,
        accuracyMeters,
        deviceId,
        idempotencyKey,
        remoteNote: effectiveRemoteNote,
        isMockedLocation: mockedLocation,
      });

      const recorded = ctx.attendanceEngine.recordPunch({
        ...normalized,
        riskFlags: geoDecision.riskFlags,
        geofenceInside: geoDecision.inside,
        distanceMeters: geoDecision.distanceMeters,
        checkedZoneId: geoDecision.matchedZoneId,
        checkedZoneName: geoDecision.matchedZoneName || site.name,
        checkedZoneSnapshot: geoDecision.matchedZone ?? null,
        needsReview,
      });

      let fieldActivityRequest = null;
      if (!geoDecision.inside && (validFieldCategory || geoDecision.policyAction === 'require_reason' || effectiveRemoteNote.length >= 5)) {
        const category: FieldActivityCategory = validFieldCategory ?? 'Other';
        const approverRole = company.attendanceWorkflow?.fieldActivityApprover ?? 'ProjectManager';
        fieldActivityRequest = ctx.attendanceEngine.createFieldActivity({
          companyId: cid,
          employeeId: p.userId,
          employeeName: p.fullName,
          employeeCode: emp.employeeCode,
          workSiteId: site.id,
          workSiteName: site.name,
          workDateLocal,
          punchId: recorded.event.id,
          punchType,
          category,
          comment: effectiveRemoteNote || 'Outside zone punch submitted for approval',
          attachmentName: fieldAttachmentName || undefined,
          attachmentDataUrl: fieldAttachmentDataUrl || undefined,
          latitude: point?.lat,
          longitude: point?.lng,
          distanceMeters: geoDecision.distanceMeters,
          approverRole,
        });

        const allCompanyEmps = await store.listEmployees(cid, '', '');
        const approvers = allCompanyEmps.filter((candidate) => {
          if (candidate.userId === p.userId) return false;
          if (candidate.role === 'CompanyAdmin') return true;
          if (candidate.role === approverRole) {
            const assigned = candidate.assignedProjectIds && candidate.assignedProjectIds.length > 0
              ? candidate.assignedProjectIds
              : candidate.workSiteId
                ? [candidate.workSiteId]
                : [];
            return assigned.length === 0 || assigned.includes(site.id);
          }
          return false;
        });

        ctx.attendanceEngine.pushNotification({
          companyId: cid,
          recipientUserId: p.userId,
          title: `Field activity submitted (${category})`,
          message: `Your outside-zone ${punchType === 'check_in' ? 'check-in' : 'check-out'} at ${site.name} is pending ${approverRole} approval.`,
          category: 'field_activity',
          relatedId: fieldActivityRequest.id,
        });
        for (const approver of approvers) {
          ctx.attendanceEngine.pushNotification({
            companyId: cid,
            recipientUserId: approver.userId,
            title: `Field activity approval needed: ${p.fullName}`,
            message: `${category} at ${site.name} (${geoDecision.distanceMeters}m outside zone): "${fieldActivityRequest.comment}"`,
            category: 'field_activity',
            relatedId: fieldActivityRequest.id,
          });
        }
      }

      const schedule = resolveEmployeeSchedule({
        store: ctx.scheduling,
        companyId: cid,
        employeeId: p.userId,
        dateStr: workDateLocal,
        siteId: site.id,
        companyWeekendDays: company.weekendDays,
      });

      const summaryRes = ctx.attendanceEngine.recalculateDaily({
        companyId: cid,
        employeeId: p.userId,
        workDateLocal,
        schedule,
        reason: `Mobile ${punchType} punch`,
      });

      let attendanceRecordId: string | undefined;
      if (punchType === 'check_in') {
        const open = await store.findOpenAttendance(cid, p.userId);
        if (!open) {
          attendanceRecordId = `${recorded.event.id}:att`;
          await store.createAttendance({
            id: attendanceRecordId,
            companyId: cid,
            employeeId: p.userId,
            employeeName: p.fullName,
            workSiteId: site.id,
            workSiteName: site.name,
            siteTimezone: site.timezone,
            checkInUtc: serverTimeUtc,
            checkOutUtc: null,
            mode: site.siteType === 'remote_area' || !geoDecision.inside ? 'remote_no_biometric' : 'office_geofence',
            status: summaryRes.ok && summaryRes.summary.status === 'Late' ? 'late' : 'on_time',
            approvalStatus: needsReview ? 'pending_review' : 'auto_verified',
            distanceMeters: geoDecision.distanceMeters,
            checkedZoneId: geoDecision.matchedZoneId,
            checkedZoneName: geoDecision.matchedZoneName || site.name,
            checkedZoneSnapshot: geoDecision.matchedZone ?? null,
            remoteNote: effectiveRemoteNote,
            workedMinutes: 0,
            source: effectiveRecordSource,
            ...(effectiveSourceLabel ? { sourceLabel: effectiveSourceLabel } : {}),
            ...(isEmulatorRequest ? { isEmulator: true } : {}),
            checkInLatitude: point?.lat,
            checkInLongitude: point?.lng,
            checkInAccuracyMeters: accuracyMeters,
            fieldActivityId: fieldActivityRequest?.id,
            fieldActivityCategory: fieldActivityRequest?.category,
            fieldActivityStatus: fieldActivityRequest ? 'pending' : undefined,
          });
        } else {
          attendanceRecordId = open.id;
        }
      } else {
        const open = await store.findOpenAttendance(cid, p.userId);
        if (open) {
          attendanceRecordId = open.id;
          open.checkOutUtc = serverTimeUtc;
          open.workedMinutes = summaryRes.ok
            ? summaryRes.summary.workedMinutes
            : Math.max(1, Math.round((now.getTime() - Date.parse(open.checkInUtc)) / 60000));
          open.status = 'checked_out';
          open.checkOutLatitude = point?.lat;
          open.checkOutLongitude = point?.lng;
          open.checkOutAccuracyMeters = accuracyMeters;
          open.checkOutDistanceMeters = geoDecision.distanceMeters;
          open.checkOutInsideZone = geoDecision.inside;
          if (isEmulatorRequest) {
            open.isEmulator = true;
            open.source = 'emulator';
            open.sourceLabel = 'Emulator (test)';
          }
          if (earlyCheckoutReason) {
            open.earlyCheckoutReason = earlyCheckoutReason;
          }
          if (fieldActivityRequest && !open.fieldActivityId) {
            open.fieldActivityId = fieldActivityRequest.id;
            open.fieldActivityCategory = fieldActivityRequest.category;
            open.fieldActivityStatus = 'pending';
          }
          if (needsReview && open.approvalStatus === 'auto_verified') {
            open.approvalStatus = 'pending_review';
          }
          if (effectiveRemoteNote) {
            open.remoteNote = open.remoteNote ? `${open.remoteNote} | Out: ${effectiveRemoteNote}` : effectiveRemoteNote;
          }
          await store.updateAttendance(open);
        }
      }

      const exceptionFlags: ApprovalExceptionCode[] = [];
      if (!geoDecision.inside) exceptionFlags.push('outside_zone');
      if (fieldActivityRequest) exceptionFlags.push('field_activity');
      if (!geoDecision.accuracyOk) exceptionFlags.push('low_accuracy');
      if (geoDecision.riskFlags.length > 0) exceptionFlags.push('flagged_risk');
      ctx.attendanceEngine.upsertDailyApproval({
        companyId: cid,
        employeeId: p.userId,
        employeeName: p.fullName,
        employeeCode: emp.employeeCode,
        workSiteId: site.id,
        workSiteName: site.name,
        workDateLocal,
        attendanceRecordId,
        stagesRequired: company.attendanceWorkflow?.approvalStages ?? 2,
        exceptionFlags,
        workedMinutes: summaryRes.ok ? summaryRes.summary.workedMinutes : 0,
        source: effectiveRecordSource,
        ...(effectiveSourceLabel ? { sourceLabel: effectiveSourceLabel } : {}),
        ...(isEmulatorRequest ? { isEmulator: true } : {}),
      });

      // Live monitoring & headcount update
      ctx.monitoring.appendEvent(
        {
          companyId: cid,
          employeeId: p.userId,
          employeeName: p.fullName,
          department: emp.department,
          workSiteId: site.id,
          workSiteName: site.name,
          shiftId: emp.shiftId,
          type: punchType as PunchType,
          occurredAtUtc: serverTimeUtc,
          latitude: point?.lat,
          longitude: point?.lng,
          accuracyMeters,
          insideZone: geoDecision.inside,
          riskFlags: geoDecision.riskFlags,
        },
        'punch',
      );
      if (punchType === 'check_in' && summaryRes.ok && summaryRes.summary.lateMinutes > 0) {
        ctx.monitoring.appendEvent(
          {
            companyId: cid,
            employeeId: p.userId,
            employeeName: p.fullName,
            department: emp.department,
            workSiteId: site.id,
            workSiteName: site.name,
            shiftId: emp.shiftId,
            type: 'late',
            occurredAtUtc: serverTimeUtc,
          },
          'alert',
        );
      }

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: `attendance.mobile_${punchType}`,
        targetType: 'mobile_punch',
        targetId: recorded.event.id,
        summary: `Mobile ${punchType} recorded (inside=${geoDecision.inside}, flags=${geoDecision.riskFlags.join(',') || 'none'})`,
        after: {
          punchId: recorded.event.id,
          zoneId: geoDecision.matchedZoneId,
          zoneName: geoDecision.matchedZoneName || site.name,
          distanceMeters: geoDecision.distanceMeters,
          riskFlags: geoDecision.riskFlags,
          needsReview,
          deviceId,
        },
        reason: reason || undefined,
      });

      if (needsReview) {
        ctx.mobile.addNotification({
          companyId: cid,
          userId: p.userId,
          title: 'Punch flagged for supervisor review',
          titleAr: 'تم تسجيل الحركة مع ملاحظة للمراجعة',
          body: `Your ${punchType === 'check_in' ? 'check-in' : 'check-out'} was recorded and flagged (${geoDecision.riskFlags.join(', ')}).`,
          bodyAr: 'تم تسجيل الحضور وإرساله لمراجعة المشرف.',
          category: 'punch',
        });
      }

      const legacyAfter = await store.listAttendance(cid, p.userId);
      const updatedDayRecord = computeDayRecordResponse({
        company,
        employee: emp,
        site,
        ctx,
        dateStr: workDateLocal,
        legacyAttendance: legacyAfter,
      });

      const finalStatus = needsReview ? 'flagged' : 'accepted';
      const msg =
        finalStatus === 'flagged'
          ? `${punchType === 'check_in' ? 'Check-in' : 'Check-out'} recorded and flagged for review`
          : `${punchType === 'check_in' ? 'Check-in' : 'Check-out'} accepted`;

      res.status(201).json({
        status: finalStatus,
        source: effectiveRecordSource,
        ...(effectiveSourceLabel ? { sourceLabel: effectiveSourceLabel } : {}),
        isEmulator: isEmulatorRequest,
        message: msg,
        zoneName: geoDecision.matchedZoneName || site.name,
        distance: geoDecision.distanceMeters,
        distanceMeters: geoDecision.distanceMeters,
        distanceToNearestEdgeMeters: geoDecision.distanceToNearestEdgeMeters,
        geofence: geoDecision,
        fieldActivity: fieldActivityRequest,
        riskFlags: geoDecision.riskFlags,
        dayRecord: updatedDayRecord,
        punchId: recorded.event.id,
        deduplicated: false,
      });
    }),
  );

  // Mobile C6 Attendance Appeals
  router.get(
    '/appeals',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const [company, allAppeals] = await Promise.all([
        store.getCompanyById(p.activeCompanyId),
        store.listAttendanceAppeals(p.activeCompanyId),
      ]);
      const items = allAppeals
        .filter((a) => a.employeeUserId === p.userId)
        .sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
      res.json({
        items,
        maxDaysBack: company?.appealMaxDaysBack ?? 7,
        twoStageApproval: Boolean(company?.appealTwoStageApproval),
      });
    }),
  );

  router.post(
    '/appeals',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const result = await createAttendanceAppealSubmission({
        ctx,
        store,
        principal: p,
        body: (req.body ?? {}) as Record<string, unknown>,
        sourceChannel: 'mobile',
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.status(201).json(result.appeal);
    }),
  );

  // -------------------------------------------------------------------------
  // 7. Notifications & Push Token Registration
  // -------------------------------------------------------------------------
  router.get(
    '/notifications',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const items = ctx.mobile.listNotifications(p.activeCompanyId, p.userId);
      const unreadCount = items.filter((n) => !n.read).length;
      res.json({ items, unreadCount });
    }),
  );

  router.post(
    '/notifications/read',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const ids = Array.isArray(req.body?.notificationIds)
        ? req.body.notificationIds.map(String)
        : Array.isArray(req.body?.ids)
          ? req.body.ids.map(String)
          : undefined;
      const markAll = req.body?.all === true || (!ids && req.body?.all !== false);
      const markedCount = ctx.mobile.markNotificationsRead(p.activeCompanyId, p.userId, ids, markAll);
      const items = ctx.mobile.listNotifications(p.activeCompanyId, p.userId);
      const unreadCount = items.filter((n) => !n.read).length;
      res.json({ markedCount, unreadCount });
    }),
  );

  router.post(
    '/notifications/push-token',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const pushToken = typeof req.body?.pushToken === 'string' ? req.body.pushToken.trim() : '';
      const platform = typeof req.body?.platform === 'string' && req.body.platform.trim()
        ? req.body.platform.trim()
        : req.mobileSession?.platform || 'unknown';
      const deviceId = typeof req.body?.deviceId === 'string' && req.body.deviceId.trim()
        ? req.body.deviceId.trim()
        : req.mobileSession?.deviceId || p.sessionId;

      if (!pushToken || pushToken.length < 8 || pushToken.length > 1024) {
        res.status(400).json({ error: 'Valid pushToken is required', code: 'INVALID_PUSH_TOKEN' });
        return;
      }

      ctx.sessions.setPushToken(p.sessionId, pushToken, platform);
      const reg = ctx.mobile.registerPushToken({
        companyId: p.activeCompanyId,
        userId: p.userId,
        deviceId,
        sessionId: p.sessionId,
        platform,
        pushToken,
      });

      await ctx.getStore().appendAudit({
        companyId: p.activeCompanyId,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'mobile.push_token_registered',
        targetType: 'mobile_session',
        targetId: p.sessionId,
        summary: `Registered push token for ${platform} device ${deviceId}`,
        after: { deviceId, platform, tokenHashPrefix: sha256Hex(pushToken).slice(0, 12) },
      });

      res.json({
        registered: true,
        deviceId: reg.deviceId,
        platform: reg.platform,
        updatedAtUtc: reg.updatedAtUtc,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // 8. Employee Profile, Configurable Required Fields & Documents, HR Approval
  // -------------------------------------------------------------------------
  router.get(
    '/profile',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const [company, resolved] = await Promise.all([
        store.getCompanyById(p.activeCompanyId),
        resolveEmployeeAndSite(store, p.activeCompanyId, p.userId),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const emp = resolved.employee ?? buildEmployeeStub(company, p, resolved.site);
      const profile = ctx.mobile.getOrCreateProfile(company.id, emp);
      const schema = buildMobileProfileRequirements(company);
      const ps = company.photoSettings ?? defaultPhotoSettings();
      const resolvedPhoto = resolveMobilePhotoUrl(resolved.employee, profile.photoFileId);

      const requiredOnly = schema.requiredFields.filter((f) => f.required);
      const missingFields: string[] = [];
      for (const field of requiredOnly) {
        if (field.key.startsWith('customFields.')) {
          const subKey = field.key.slice('customFields.'.length);
          if (!profile.customFields?.[subKey]?.trim()) missingFields.push(field.key);
        } else {
          const val = (profile as unknown as Record<string, unknown>)[field.key];
          if (typeof val !== 'string' || !val.trim()) missingFields.push(field.key);
        }
      }
      const completenessPercent = requiredOnly.length === 0
        ? 100
        : Math.round(((requiredOnly.length - missingFields.length) / requiredOnly.length) * 100);

      res.json({
        profile: {
          ...profile,
          photoUrl: resolvedPhoto,
          processedPhotoUrl: resolvedPhoto,
          photoStatus: resolved.employee?.photoStatus ?? 'none',
          photoReviewComment: resolved.employee?.photoReviewComment ?? null,
        },
        photoSettings: {
          chinCropRatio: ps.chinCropRatio ?? DEFAULT_CHIN_CROP_RATIO,
          chinCropRationale: ps.chinCropRationale || STANDARD_CHIN_CROP_RATIONALE,
          requireHrApproval: Boolean(ps.requireHrApproval),
          consentLine: ps.consentLine || PHOTO_CONSENT_LINE,
        },
        requiredFields: schema.requiredFields,
        requiredDocuments: schema.requiredDocuments,
        completenessPercent,
        missingFields,
        submissionStatus: profile.submissionStatus,
        hrComments: profile.hrComments,
        latestHrComment: profile.latestHrComment || null,
      });
    }),
  );

  router.put(
    '/profile',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const [company, resolved] = await Promise.all([
        store.getCompanyById(p.activeCompanyId),
        resolveEmployeeAndSite(store, p.activeCompanyId, p.userId),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const emp = resolved.employee ?? buildEmployeeStub(company, p, resolved.site);
      const profile = ctx.mobile.getOrCreateProfile(company.id, emp);
      const b = req.body ?? {};
      const submitForReview = b.submit !== false;

      if (typeof b.fullNameEn === 'string' && b.fullNameEn.trim()) profile.fullNameEn = b.fullNameEn.trim();
      if (typeof b.fullNameAr === 'string') profile.fullNameAr = b.fullNameAr.trim();
      if (typeof b.designation === 'string') profile.designation = b.designation.trim();
      if (typeof b.department === 'string' && b.department.trim()) profile.department = b.department.trim();
      if (typeof b.dateOfBirth === 'string') profile.dateOfBirth = b.dateOfBirth.trim();
      if (typeof b.nationality === 'string') profile.nationality = b.nationality.trim();
      if (typeof b.gender === 'string') profile.gender = b.gender.trim();
      if (typeof b.address === 'string') profile.address = b.address.trim();
      if (typeof b.emergencyContactName === 'string') profile.emergencyContactName = b.emergencyContactName.trim();
      if (typeof b.emergencyContactPhone === 'string') profile.emergencyContactPhone = b.emergencyContactPhone.trim();
      if (typeof b.emergencyContactRelation === 'string') profile.emergencyContactRelation = b.emergencyContactRelation.trim();
      if (b.customFields && typeof b.customFields === 'object' && !Array.isArray(b.customFields)) {
        for (const [k, v] of Object.entries(b.customFields as Record<string, unknown>)) {
          profile.customFields[String(k)] = String(v ?? '').trim();
        }
      }

      const schema = buildMobileProfileRequirements(company);
      if (submitForReview) {
        const missing: string[] = [];
        for (const field of schema.requiredFields) {
          if (!field.required) continue;
          if (field.key.startsWith('customFields.')) {
            const subKey = field.key.slice('customFields.'.length);
            if (!profile.customFields[subKey]) missing.push(field.key);
          } else {
            const val = (profile as unknown as Record<string, unknown>)[field.key];
            if (typeof val !== 'string' || !val.trim()) missing.push(field.key);
          }
        }
        for (const docSpec of schema.requiredDocuments) {
          if (!docSpec.required) continue;
          const hasDoc =
            (docSpec.kind === 'photo' && Boolean(profile.photoFileId)) ||
            (docSpec.kind === 'id_document' && Boolean(profile.idDocumentFileId)) ||
            profile.documents.some((d) => d.kind === docSpec.kind);
          if (!hasDoc && req.body?.enforceDocuments === true) {
            missing.push(`document:${docSpec.kind}`);
          }
        }
        if (missing.length > 0) {
          res.status(400).json({
            error: `Required profile fields missing: ${missing.join(', ')}`,
            code: 'MISSING_REQUIRED_FIELDS',
            missingFields: missing,
          });
          return;
        }
        profile.submissionStatus = 'Submitted';
        profile.submittedAtUtc = new Date().toISOString();
      } else {
        profile.submissionStatus = 'Draft';
      }

      profile.updatedAtUtc = new Date().toISOString();
      ctx.mobile.updateProfile(company.id, p.userId, profile);

      await store.appendAudit({
        companyId: company.id,
        actorUserId: p.userId,
        actorRole: p.role,
        action: submitForReview ? 'mobile.profile_submitted' : 'mobile.profile_draft_saved',
        targetType: 'mobile_profile',
        targetId: emp.id,
        summary: submitForReview
          ? 'Submitted mobile profile changes for HR review'
          : 'Saved mobile profile draft',
        after: { submissionStatus: profile.submissionStatus },
      });

      res.json({
        profile: {
          ...profile,
          photoUrl: profile.photoFileId ? `/api/v1/mobile/files/${encodeURIComponent(profile.photoFileId)}` : null,
        },
        requiredFields: schema.requiredFields,
        requiredDocuments: schema.requiredDocuments,
        submissionStatus: profile.submissionStatus,
        hrComments: profile.hrComments,
        latestHrComment: profile.latestHrComment || null,
      });
    }),
  );

  // Standard R6 portrait photo upload / preview / resubmit from Flutter app
  async function handleMobilePhotoUpload(req: MobileRequest, res: express.Response, reuseOriginal = false) {
    const p = req.principal!;
    const cid = p.activeCompanyId;
    const store = ctx.getStore();
    const [company, resolved] = await Promise.all([
      store.getCompanyById(cid),
      resolveEmployeeAndSite(store, cid, p.userId),
    ]);
    if (!company || !resolved.employee) {
      res.status(404).json({ error: 'Employee or company not found', code: 'NOT_FOUND' });
      return;
    }
    const emp = resolved.employee;
    const profile = ctx.mobile.getOrCreateProfile(cid, emp);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const previewOnly = Boolean(b.previewOnly);
    const consentAccepted = b.consentAccepted !== false;
    if (!consentAccepted) {
      res.status(400).json({ error: 'Photo consent acknowledgement is required', code: 'CONSENT_REQUIRED' });
      return;
    }

    let buffer: Buffer | null = null;
    let cleanMime = 'image/jpeg';
    let originalName = typeof b.originalName === 'string' && b.originalName.trim() ? b.originalName.trim() : 'mobile-portrait.jpg';
    if (reuseOriginal) {
      if (!emp.originalPhotoFileId) {
        res.status(404).json({ error: 'No saved original photo found', code: 'ORIGINAL_PHOTO_NOT_FOUND' });
        return;
      }
      try {
        const origDoc = await ctx.documentVault.readDocumentBytesByFileId(cid, emp.originalPhotoFileId);
        if (!origDoc) {
          res.status(404).json({ error: 'Original photo missing from storage', code: 'ORIGINAL_PHOTO_NOT_FOUND' });
          return;
        }
        buffer = origDoc.buffer;
        cleanMime = origDoc.mimeType;
        originalName = origDoc.originalName;
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        buffer = null;
      }
    } else {
      const rawData =
        typeof b.dataBase64 === 'string'
          ? b.dataBase64
          : typeof b.photoDataUrl === 'string'
            ? b.photoDataUrl
            : '';
      if (!rawData.trim()) {
        res.status(400).json({ error: 'dataBase64 or photoDataUrl is required', code: 'EMPTY_PHOTO' });
        return;
      }
      let base64Str = rawData.trim();
      const match = base64Str.match(/^data:([^;]+);base64,(.+)$/i);
      if (match) {
        cleanMime = match[1].toLowerCase();
        base64Str = match[2];
      } else if (typeof b.mimeType === 'string' && b.mimeType.trim()) {
        cleanMime = b.mimeType.trim().toLowerCase();
      }
      if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(cleanMime)) {
        res.status(415).json({ error: 'Photo must be JPEG, PNG, or WEBP', code: 'UNSUPPORTED_MEDIA_TYPE' });
        return;
      }
      if (cleanMime === 'image/jpg') cleanMime = 'image/jpeg';
      if (base64Str.length > Math.ceil((MAX_PHOTO_UPLOAD_BYTES * 4) / 3) + 128) {
        res.status(413).json({ error: 'Photo size must not exceed 2 MB', code: 'PHOTO_TOO_LARGE' });
        return;
      }
      buffer = Buffer.from(base64Str, 'base64');
      if (buffer.length === 0 || buffer.length > MAX_PHOTO_UPLOAD_BYTES) {
        res.status(413).json({ error: 'Photo size must be 2 MB or less', code: 'PHOTO_TOO_LARGE' });
        return;
      }
    }

    if (!buffer) {
      res.status(400).json({ error: 'Photo bytes could not be loaded', code: 'EMPTY_PHOTO' });
      return;
    }

    const ps = company.photoSettings ?? defaultPhotoSettings();
    const chinCropRatio =
      typeof b.chinCropRatio === 'number' && b.chinCropRatio >= 0.35 && b.chinCropRatio <= 1.5
        ? b.chinCropRatio
        : ps.chinCropRatio;
    const outcome = await processEmployeePhoto({
      buffer,
      mimeType: cleanMime,
      adjustments: parseMobilePhotoAdjustments(b.adjustments),
      chinCropRatio,
      processor: ctx.imageProcessor,
    });
    const consentLine = ps.consentLine || PHOTO_CONSENT_LINE;

    if (previewOnly) {
      res.json({
        previewOnly: true,
        status: outcome.status,
        checks: outcome.quality.checks,
        failures: outcome.quality.failures,
        quality: outcome.quality,
        beforePreviewDataUrl: outcome.beforePreviewDataUrl,
        afterPreviewDataUrl: outcome.afterPreviewDataUrl ?? null,
        chinCropRatio: outcome.chinCropRatio,
        chinCropRationale: ps.chinCropRationale || outcome.chinCropRationale,
        consentLine,
      });
      return;
    }

    if (outcome.status === 'rejected') {
      res.status(422).json({
        status: 'rejected',
        code: 'PHOTO_QUALITY_FAILED',
        error: outcome.failureReason || outcome.quality.failures[0] || 'Photo failed quality checks',
        checks: outcome.quality.checks,
        failures: outcome.quality.failures,
        beforePreviewDataUrl: outcome.beforePreviewDataUrl,
        afterPreviewDataUrl: null,
        consentLine,
      });
      return;
    }

    const useDocumentVault = Boolean(company.featureFlags?.documentVault);
    const nowIso = new Date().toISOString();
    let originalFileId = emp.originalPhotoFileId;
    if (!reuseOriginal) {
      if (useDocumentVault) {
        try {
          const origDoc = await ctx.documentVault.storeUploadedDocument({
            company,
            employeeId: p.userId,
            docType: 'profile_photo_original',
            originalName,
            mimeType: cleanMime,
            buffer: outcome.originalBuffer,
            uploaderUserId: p.userId,
            imagesOnly: true,
            skipValidationForSystemProcessed: true,
          });
          originalFileId = origDoc.id;
        } catch (err) {
          if (err instanceof VaultProviderError) {
            res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
            return;
          }
          res.status(502).json({ error: err instanceof Error ? err.message : 'Photo upload failed', code: 'PROVIDER_ERROR' });
          return;
        }
      } else {
        const origMeta = await ctx.fileStorage.put({
          companyId: cid,
          ownerInvitationId: `employee:${p.userId}`,
          purpose: 'onboarding',
          originalName,
          mimeType: cleanMime,
          buffer: outcome.originalBuffer,
        });
        originalFileId = origMeta.id;
      }
    }

    if (outcome.status === 'needs_review' || !outcome.processedBuffer) {
      await store.updateEmployeeProfile(cid, emp.id, {
        originalPhotoFileId: originalFileId,
        processedPhotoFileId: '',
        pendingPhotoFileId: '',
        photoFileId: '',
        photoStatus: 'needs_review',
        photoReviewComment: outcome.failureReason || 'Photo needs review',
        photoConsentAcceptedAtUtc: nowIso,
        photoUpdatedAtUtc: nowIso,
        photoChinCropRatio: outcome.chinCropRatio,
        photoProcessorName: outcome.processorName,
      });
      res.status(200).json({
        status: 'needs_review',
        photoStatus: 'needs_review',
        message: 'Photo saved privately and marked "photo needs review".',
        processedPhotoUrl: '/api/v1/mobile/files/placeholder',
        photoUrl: '/api/v1/mobile/files/placeholder',
        beforePreviewDataUrl: outcome.beforePreviewDataUrl,
        afterPreviewDataUrl: null,
        consentLine,
      });
      return;
    }

    let procFileId = '';
    if (useDocumentVault) {
      try {
        const procDoc = await ctx.documentVault.storeUploadedDocument({
          company,
          employeeId: p.userId,
          docType: 'profile_photo',
          originalName: 'processed-portrait.jpg',
          mimeType: 'image/jpeg',
          buffer: outcome.processedBuffer,
          uploaderUserId: p.userId,
          imagesOnly: true,
          skipValidationForSystemProcessed: true,
        });
        procFileId = procDoc.id;
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(502).json({ error: err instanceof Error ? err.message : 'Photo upload failed', code: 'PROVIDER_ERROR' });
        return;
      }
    } else {
      const procMeta = await ctx.fileStorage.put({
        companyId: cid,
        ownerInvitationId: `employee:${p.userId}`,
        purpose: 'onboarding',
        originalName: 'processed-portrait.jpg',
        mimeType: 'image/jpeg',
        buffer: outcome.processedBuffer,
      });
      procFileId = procMeta.id;
    }
    const requiresHr = Boolean(ps.requireHrApproval);
    const nextPhotoStatus = requiresHr ? ('pending_hr' as const) : ('approved' as const);
    const updated = await store.updateEmployeeProfile(cid, emp.id, {
      originalPhotoFileId: originalFileId,
      ...(requiresHr
        ? {
            pendingPhotoFileId: procFileId,
            photoStatus: nextPhotoStatus,
            photoReviewComment: 'Awaiting optional HR approval',
          }
        : {
            processedPhotoFileId: procFileId,
            pendingPhotoFileId: '',
            photoFileId: procFileId,
            photoStatus: nextPhotoStatus,
            photoReviewComment: 'Approved standard portrait (600x750 on white)',
          }),
      photoConsentAcceptedAtUtc: nowIso,
      photoUpdatedAtUtc: nowIso,
      photoChinCropRatio: outcome.chinCropRatio,
      photoProcessorName: outcome.processorName,
    });
    if (!requiresHr) {
      profile.photoFileId = procFileId;
      profile.updatedAtUtc = nowIso;
      ctx.mobile.updateProfile(cid, p.userId, profile);
    }
    res.status(200).json({
      status: nextPhotoStatus,
      photoStatus: nextPhotoStatus,
      photoUrl: resolveMobilePhotoUrl(updated, profile.photoFileId),
      processedPhotoUrl: resolveMobilePhotoUrl(updated, profile.photoFileId),
      beforePreviewDataUrl: outcome.beforePreviewDataUrl,
      afterPreviewDataUrl: outcome.afterPreviewDataUrl,
      checks: outcome.quality.checks,
      chinCropRatio: outcome.chinCropRatio,
      chinCropRationale: ps.chinCropRationale || outcome.chinCropRationale,
      consentLine,
    });
  }

  router.post(
    '/profile/photo',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      await handleMobilePhotoUpload(req, res, false);
    }),
  );

  router.post(
    '/profile/photo/reprocess',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      await handleMobilePhotoUpload(req, res, true);
    }),
  );

  router.get(
    '/documents',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const [company, resolved, storedDocs] = await Promise.all([
        store.getCompanyById(p.activeCompanyId),
        resolveEmployeeAndSite(store, p.activeCompanyId, p.userId),
        store.listStoredDocuments(p.activeCompanyId, { employeeId: p.userId }),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const emp = resolved.employee ?? buildEmployeeStub(company, p, resolved.site);
      const profile = ctx.mobile.getOrCreateProfile(company.id, emp);
      const schema = buildMobileProfileRequirements(company);
      const excluded = new Set(['profile_photo', 'profile_photo_original', 'system_logo', 'asset_document']);
      const seen = new Set<string>();
      const docs: Array<{
        id: string;
        docType: string;
        originalName: string;
        mimeType: string;
        sizeBytes: number;
        uploadedAtUtc: string;
        reviewStatus: string;
        reviewComment?: string;
        url: string;
      }> = [];
      for (const d of storedDocs) {
        const cleanType = (d.docType || '').trim().toLowerCase();
        if (!cleanType || excluded.has(cleanType) || cleanType.startsWith('system_')) continue;
        seen.add(d.legacyFileId || d.id);
        seen.add(d.id);
        docs.push({
          id: d.id,
          docType: d.docType,
          originalName: d.originalName,
          mimeType: d.mimeType,
          sizeBytes: d.sizeBytes,
          uploadedAtUtc: d.uploadedAtUtc,
          reviewStatus: d.reviewStatus || 'pending',
          reviewComment: d.reviewComment,
          url: `/api/v1/mobile/files/${encodeURIComponent(d.id)}`,
        });
      }
      for (const md of profile.documents) {
        const cleanType = (md.kind || '').trim().toLowerCase();
        if (!cleanType || excluded.has(cleanType)) continue;
        if (seen.has(md.fileId) || seen.has(md.id)) continue;
        seen.add(md.fileId);
        docs.push({
          id: md.fileId,
          docType: md.kind,
          originalName: md.fileName,
          mimeType: md.mimeType,
          sizeBytes: md.sizeBytes,
          uploadedAtUtc: md.uploadedAtUtc,
          reviewStatus: 'pending',
          url: `/api/v1/mobile/files/${encodeURIComponent(md.fileId)}`,
        });
      }
      const uploadedKinds = new Set(docs.map((d) => d.docType.toLowerCase()));
      const requiredDocuments = schema.requiredDocuments
        .filter((rd) => rd.kind !== 'photo')
        .map((rd) => ({
          kind: rd.kind,
          label: rd.label,
          labelAr: rd.labelAr,
          required: rd.required,
          uploaded: uploadedKinds.has(rd.kind.toLowerCase()),
        }));
      res.json({
        documents: docs.sort((a, b) => b.uploadedAtUtc.localeCompare(a.uploadedAtUtc)),
        requiredDocuments,
        missingMandatoryDocuments: requiredDocuments.filter((r) => r.required && !r.uploaded).map((r) => r.kind),
      });
    }),
  );

  router.post(
    '/profile/documents',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const [company, resolved] = await Promise.all([
        store.getCompanyById(p.activeCompanyId),
        resolveEmployeeAndSite(store, p.activeCompanyId, p.userId),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const emp = resolved.employee ?? buildEmployeeStub(company, p, resolved.site);
      const profile = ctx.mobile.getOrCreateProfile(company.id, emp);

      const { kind, originalName, mimeType, dataBase64 } = req.body ?? {};
      const cleanKind = typeof kind === 'string' && kind.trim() ? kind.trim() : 'id_document';
      const cleanMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
      const rawB64 = typeof dataBase64 === 'string' ? dataBase64.replace(/^data:[^;]+;base64,/, '') : '';
      if (!rawB64) {
        res.status(400).json({ error: 'dataBase64 file payload is required', code: 'INVALID_UPLOAD' });
        return;
      }
      const buf = Buffer.from(rawB64, 'base64');
      try {
        let storedSummary: {
          id: string;
          originalName: string;
          mimeType: string;
          sizeBytes: number;
          createdAtUtc: string;
        };
        if (company.featureFlags?.documentVault) {
          const rec = await ctx.documentVault.storeUploadedDocument({
            company,
            employeeId: p.userId,
            docType: cleanKind,
            originalName: typeof originalName === 'string' && originalName.trim() ? originalName.trim() : `${cleanKind}.bin`,
            mimeType: cleanMime,
            buffer: buf,
            uploaderUserId: p.userId,
            imagesOnly: cleanKind === 'photo',
          });
          storedSummary = {
            id: rec.id,
            originalName: rec.originalName,
            mimeType: rec.mimeType,
            sizeBytes: rec.sizeBytes,
            createdAtUtc: rec.uploadedAtUtc,
          };
        } else {
          const stored = await ctx.fileStorage.put({
            companyId: company.id,
            ownerInvitationId: `employee:${p.userId}`,
            purpose: 'onboarding',
            originalName: typeof originalName === 'string' && originalName.trim() ? originalName.trim() : `${cleanKind}.bin`,
            mimeType: cleanMime,
            buffer: buf,
          });
          storedSummary = {
            id: stored.id,
            originalName: stored.originalName,
            mimeType: stored.mimeType,
            sizeBytes: stored.sizeBytes,
            createdAtUtc: stored.createdAtUtc,
          };
        }
        const url = `/api/v1/mobile/files/${encodeURIComponent(storedSummary.id)}`;
        const docEntry: MobileProfileDocument = {
          id: storedSummary.id,
          kind: cleanKind,
          fileId: storedSummary.id,
          fileName: storedSummary.originalName,
          mimeType: storedSummary.mimeType,
          sizeBytes: storedSummary.sizeBytes,
          url,
          uploadedAtUtc: storedSummary.createdAtUtc,
        };
        profile.documents = profile.documents.filter((d) => d.kind !== cleanKind);
        profile.documents.push(docEntry);
        if (cleanKind === 'photo') {
          profile.photoFileId = storedSummary.id;
        } else if (cleanKind === 'id_document') {
          profile.idDocumentFileId = storedSummary.id;
        }
        profile.updatedAtUtc = new Date().toISOString();
        ctx.mobile.updateProfile(company.id, p.userId, profile);

        await store.appendAudit({
          companyId: company.id,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'mobile.profile_document_uploaded',
          targetType: 'mobile_profile',
          targetId: storedSummary.id,
          summary: `Uploaded mobile profile ${cleanKind} (${storedSummary.mimeType}, ${storedSummary.sizeBytes} bytes)`,
        });

        res.status(201).json({
          document: docEntry,
          photoUrl: profile.photoFileId ? `/api/v1/mobile/files/${encodeURIComponent(profile.photoFileId)}` : null,
          submissionStatus: profile.submissionStatus,
        });
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        const msg = err instanceof Error ? err.message : 'Document upload rejected';
        const status = /Unsupported file type/i.test(msg)
          ? 415
          : /5 MB|File size/i.test(msg)
            ? 413
            : 400;
        res.status(status).json({
          error: msg,
          code: status === 415 ? 'UNSUPPORTED_MEDIA_TYPE' : status === 413 ? 'PAYLOAD_TOO_LARGE' : 'UPLOAD_FAILED',
        });
      }
    }),
  );

  // HR approval / review endpoint under mobile or web integration for employee profiles
  router.post(
    '/profile/review',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      if (!['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role)) {
        res.status(403).json({ error: 'Only HR or Admins can review employee profile submissions', code: 'FORBIDDEN' });
        return;
      }
      const { userId, decision, comment } = req.body ?? {};
      const targetUserId = typeof userId === 'string' ? userId.trim() : '';
      const cleanDecision = typeof decision === 'string' ? decision.trim().toLowerCase() : '';
      if (!targetUserId || !['approve', 'request_changes', 'reject'].includes(cleanDecision)) {
        res.status(400).json({
          error: 'userId and decision (approve | request_changes | reject) are required',
          code: 'INVALID_REVIEW',
        });
        return;
      }
      const store = ctx.getStore();
      const [company, resolved] = await Promise.all([
        store.getCompanyById(p.activeCompanyId),
        resolveEmployeeAndSite(store, p.activeCompanyId, targetUserId),
      ]);
      if (!company || !resolved.employee) {
        res.status(404).json({ error: 'Employee not found in active company', code: 'NOT_FOUND' });
        return;
      }
      const emp = resolved.employee;
      const profile = ctx.mobile.getOrCreateProfile(company.id, emp);
      const nextStatus =
        cleanDecision === 'approve'
          ? 'Approved'
          : cleanDecision === 'request_changes'
            ? 'ChangesRequested'
            : 'Rejected';
      const nowIso = new Date().toISOString();
      const cleanComment = typeof comment === 'string' ? comment.trim() : '';

      profile.submissionStatus = nextStatus;
      profile.reviewedBy = p.userId;
      profile.reviewedAtUtc = nowIso;
      profile.latestHrComment = cleanComment || `Marked as ${nextStatus}`;
      profile.updatedAtUtc = nowIso;
      profile.hrComments.unshift({
        id: `${emp.id}:${Date.now()}`,
        authorUserId: p.userId,
        authorName: p.fullName,
        decision: nextStatus,
        comment: cleanComment || `Marked as ${nextStatus}`,
        createdAtUtc: nowIso,
      });
      ctx.mobile.updateProfile(company.id, targetUserId, profile);

      if (nextStatus === 'Approved') {
        await store.updateEmployeeProfile(company.id, emp.id, {
          fullName: profile.fullNameEn,
          fullNameAr: profile.fullNameAr,
          jobTitle: profile.designation,
          photoFileId: profile.photoFileId,
          department: profile.department,
        });
      }

      ctx.mobile.addNotification({
        companyId: company.id,
        userId: targetUserId,
        title: `Profile ${nextStatus === 'Approved' ? 'approved' : nextStatus === 'ChangesRequested' ? 'requires changes' : 'rejected'}`,
        titleAr: nextStatus === 'Approved' ? 'تمت الموافقة على تحديث الملف الشخصي' : 'مراجعة مطلوبة للملف الشخصي',
        body: cleanComment || `HR marked your profile update as ${nextStatus}.`,
        bodyAr: cleanComment || `قام قسم الموارد البشرية بتحديث حالة الملف إلى ${nextStatus}.`,
        category: 'profile',
      });

      await store.appendAudit({
        companyId: company.id,
        actorUserId: p.userId,
        actorRole: p.role,
        action: `mobile.profile_${cleanDecision}`,
        targetType: 'mobile_profile',
        targetId: emp.id,
        summary: `HR reviewed mobile profile for ${emp.employeeCode || emp.fullName}: ${nextStatus}`,
        reason: cleanComment || undefined,
      });

      res.json({
        submissionStatus: profile.submissionStatus,
        hrComments: profile.hrComments,
        latestHrComment: profile.latestHrComment,
      });
    }),
  );

  // Foreground shift location ping + Redis 3-point trail (Task E5)
  router.post(
    '/location-pings',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const company = await store.getCompanyById(cid);
      if (company?.locationTrackingEnabled === false) {
        res.status(403).json({
          error: 'Location tracking is disabled by company privacy policy',
          code: 'LOCATION_TRACKING_DISABLED',
        });
        return;
      }

      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.userId === p.userId || e.id === p.userId);
      if (!emp || !emp.consentRecordedAtUtc) {
        res.status(403).json({
          error: 'Location consent has not been recorded; location ping rejected',
          code: 'CONSENT_REQUIRED',
        });
        return;
      }

      const openAttendance = await store.findOpenAttendance(cid, p.userId);
      const lastPunch = ctx.attendanceEngine.getLastPunchForEmployee(cid, p.userId);
      const hasActiveShift =
        Boolean(openAttendance) ||
        Boolean(lastPunch && ['check_in', 'break_start', 'break_end'].includes(lastPunch.punchType));
      if (!hasActiveShift) {
        res.status(409).json({
          error: 'Location pings are only accepted while clocked in on shift',
          code: 'NOT_ON_SHIFT',
        });
        return;
      }

      const rawPings = Array.isArray(req.body?.pings) ? req.body.pings : [req.body ?? {}];
      if (rawPings.length === 0) {
        res.status(400).json({ error: 'At least one location ping is required', code: 'EMPTY_PINGS' });
        return;
      }

      const siteId = openAttendance?.workSiteId || emp.workSiteId;
      const site = siteId ? await store.getWorkSiteById(cid, siteId) : null;
      const zones = ctx.geofence.getApplicableZones({
        companyId: cid,
        workSiteId: siteId,
        employeeId: p.userId,
        department: emp.department,
        shiftId: emp.shiftId,
      });

      const acceptedPings = [];
      let latestTrail = await ctx.cache.getLocationTrail(cid, p.userId);
      for (const raw of rawPings) {
        const lat = Number(raw?.latitude);
        const lng = Number(raw?.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
          continue;
        }
        const accuracyMeters =
          typeof raw?.accuracyMeters === 'number' && Number.isFinite(raw.accuracyMeters)
            ? raw.accuracyMeters
            : undefined;
        const recordedAtUtc =
          typeof raw?.capturedAtUtc === 'string' && !Number.isNaN(Date.parse(raw.capturedAtUtc))
            ? new Date(raw.capturedAtUtc).toISOString()
            : typeof raw?.recordedAtUtc === 'string' && !Number.isNaN(Date.parse(raw.recordedAtUtc))
              ? new Date(raw.recordedAtUtc).toISOString()
              : new Date().toISOString();

        const geo = evaluateGeofenceCheck({
          zones,
          point: { lat, lng },
          accuracyMeters,
          isMockedSignal: Boolean(raw?.isMockedLocation),
        });

        const pingRecord = {
          id: uuidv7(),
          companyId: cid,
          employeeId: p.userId,
          userId: p.userId,
          workSiteId: siteId || '',
          latitude: lat,
          longitude: lng,
          ...(accuracyMeters !== undefined ? { accuracyMeters } : {}),
          insideZone: geo.inside,
          capturedAtUtc: recordedAtUtc,
          receivedAtUtc: new Date().toISOString(),
        };
        await store.saveLocationPing(pingRecord);
        latestTrail = await ctx.cache.recordLocationTrailPoint(
          cid,
          p.userId,
          {
            latitude: lat,
            longitude: lng,
            ...(accuracyMeters !== undefined ? { accuracyMeters } : {}),
            insideZone: geo.inside,
            recordedAtUtc,
          },
          3,
          2700,
        );
        ctx.monitoring.appendEvent(
          {
            companyId: cid,
            employeeId: p.userId,
            employeeName: emp.fullName,
            department: emp.department,
            workSiteId: siteId,
            workSiteName: site?.name || openAttendance?.workSiteName || 'Site',
            shiftId: emp.shiftId,
            type: 'heartbeat',
            occurredAtUtc: recordedAtUtc,
            latitude: lat,
            longitude: lng,
            accuracyMeters,
            insideZone: geo.inside,
            riskFlags: geo.riskFlags,
          },
          'heartbeat',
        );
        acceptedPings.push(pingRecord);
      }

      if (acceptedPings.length === 0) {
        res.status(400).json({ error: 'Valid latitude and longitude coordinates are required', code: 'INVALID_COORDINATES' });
        return;
      }

      res.status(202).json({
        acceptedCount: acceptedPings.length,
        ping: acceptedPings[acceptedPings.length - 1],
        trail: latestTrail,
      });
    }),
  );

  // Authorized file download for profile photos / uploaded documents
  router.get(
    '/files/:fileId',
    mobileAuth,
    asyncHandler(async (req: MobileRequest, res) => {
      const p = req.principal!;
      const fileId = String(req.params.fileId || '');
      if (fileId === 'placeholder') {
        res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
        res.send(PLACEHOLDER_PORTRAIT_SVG);
        return;
      }
      const store = ctx.getStore();
      const meta = ctx.fileStorage.getMeta(fileId);
      const storedDoc =
        (await store.getStoredDocumentById(p.activeCompanyId, fileId)) ??
        (await store.getStoredDocumentByLegacyFileId(p.activeCompanyId, fileId));
      if ((!meta || meta.companyId !== p.activeCompanyId) && !storedDoc) {
        res.status(404).json({ error: 'File not found', code: 'NOT_FOUND' });
        return;
      }
      const employees = await store.listEmployees(p.activeCompanyId, '', '');
      const ownerOfOriginal = employees.find(
        (e) =>
          e.originalPhotoFileId === fileId &&
          e.processedPhotoFileId !== fileId &&
          e.pendingPhotoFileId !== fileId &&
          e.photoFileId !== fileId,
      );
      const isHrOrAdmin = ['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role);
      if (ownerOfOriginal && ownerOfOriginal.userId !== p.userId && !isHrOrAdmin) {
        res.status(403).json({ error: 'Original uploaded photo is private', code: 'FORBIDDEN' });
        return;
      }
      const callerEmp = employees.find((e) => e.userId === p.userId);
      const isOwner =
        (meta && meta.ownerInvitationId === `employee:${p.userId}`) ||
        Boolean(
          storedDoc &&
            (storedDoc.employeeId === p.userId || (callerEmp && storedDoc.employeeId === callerEmp.id)),
        );
      const ownerOfProcessed = employees.find(
        (e) => e.processedPhotoFileId === fileId || e.photoFileId === fileId,
      );
      if (!isOwner && !isHrOrAdmin && !ownerOfProcessed) {
        res.status(403).json({ error: 'Forbidden to access this employee document', code: 'FORBIDDEN' });
        return;
      }
      try {
        const doc = await ctx.documentVault.readDocumentBytesByFileId(p.activeCompanyId, fileId);
        if (!doc) {
          res.status(404).json({ error: 'File bytes unavailable', code: 'NOT_FOUND' });
          return;
        }
        res.setHeader('Content-Type', doc.mimeType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(doc.buffer);
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(502).json({ error: 'File bytes unavailable', code: 'PROVIDER_ERROR' });
      }
    }),
  );

  if (deps.authMiddleware && deps.requirePermission) {
    router.get(
      '/emulator/context',
      deps.authMiddleware,
      deps.requirePermission('mobile_emulator:use'),
      asyncHandler(async (req, res) => {
        const p = req.principal!;
        const store = ctx.getStore();
        const requestedCode = typeof req.query.companyCode === 'string' ? req.query.companyCode.trim() : '';
        let company = requestedCode
          ? (await store.findCompanyByCode(normalizeCompanyCode(requestedCode))) ??
            (await store.findCompanyBySlug(requestedCode.toLowerCase()))
          : await store.getCompanyById(p.activeCompanyId);
        if (!company && !requestedCode) {
          company = await store.getCompanyById(p.companyId);
        }
        if (!company) {
          res.status(404).json({ error: 'Company not found', code: 'COMPANY_NOT_FOUND' });
          return;
        }
        if (p.role !== 'SuperAdmin' && company.id !== p.activeCompanyId && company.id !== p.companyId) {
          res.status(403).json({ error: 'Cross-company emulator inspection denied', code: 'TENANT_FORBIDDEN' });
          return;
        }
        const [employees, sites] = await Promise.all([
          store.listEmployees(company.id, '', ''),
          store.listWorkSites(company.id),
        ]);
        const zones = ctx.geofence.listZones(company.id);
        const zoneBySite = new Map<string, GeofenceZone[]>();
        for (const z of zones) {
          const list = zoneBySite.get(z.workSiteId) ?? [];
          list.push(z);
          zoneBySite.set(z.workSiteId, list);
        }

        const isDemo = Boolean(company.isDemo);
        const demoAccounts = isDemo
          ? employees
              .filter((e) => e.active)
              .map((e) => ({
                userId: e.userId,
                employeeCode: e.employeeCode || e.id,
                email: e.email,
                fullName: e.fullName,
                role: e.role,
                department: e.department,
                workSiteId: e.workSiteId,
              }))
          : [];

        res.json({
          company: {
            id: company.id,
            code: company.code || null,
            slug: company.slug,
            name: company.name,
            nameAr: company.nameAr || company.name,
            isDemo,
            allowEmulatorPunches: Boolean(company.allowEmulatorPunches),
          },
          sites: sites.map((s) => {
            const siteZones = zoneBySite.get(s.id) ?? [];
            const z0 = siteZones[0];
            return {
              id: s.id,
              code: s.code || s.id,
              name: s.name,
              nameAr: s.nameAr || s.name,
              latitude: z0?.centerLat ?? s.latitude,
              longitude: z0?.centerLng ?? s.longitude,
              radiusMeters: z0?.radiusMeters ?? s.radiusMeters,
              shape: z0?.shape ?? 'circle',
              active: s.active,
            };
          }),
          demoAccounts,
        });
      }),
    );

    router.post(
      '/emulator/demo-login',
      deps.authMiddleware,
      deps.requirePermission('mobile_emulator:use'),
      asyncHandler(async (req, res) => {
        const p = req.principal!;
        const store = ctx.getStore();
        const body = req.body ?? {};
        const companyCode = typeof body.companyCode === 'string' ? body.companyCode.trim() : '';
        const company = companyCode
          ? (await store.findCompanyByCode(normalizeCompanyCode(companyCode))) ??
            (await store.findCompanyBySlug(companyCode.toLowerCase()))
          : await store.getCompanyById(p.activeCompanyId);
        if (!company) {
          res.status(404).json({ error: 'Company not found', code: 'COMPANY_NOT_FOUND' });
          return;
        }
        if (p.role !== 'SuperAdmin' && company.id !== p.activeCompanyId && company.id !== p.companyId) {
          res.status(403).json({ error: 'Cross-company emulator login denied', code: 'TENANT_FORBIDDEN' });
          return;
        }
        if (!company.isDemo) {
          res.status(403).json({
            error: 'One-click emulator account switching is restricted to the DEMO company',
            code: 'DEMO_ONLY',
          });
          return;
        }
        const targetId = String(body.userId || body.employeeCode || '').trim();
        const targetUser =
          (await store.getUserById(targetId)) ??
          (await store.findUserByCompanyIdentifier(company.id, targetId));
        if (!targetUser || targetUser.companyId !== company.id || !targetUser.active) {
          res.status(404).json({ error: 'DEMO account not found', code: 'USER_NOT_FOUND' });
          return;
        }

        const meta = getClientMeta(req);
        const platform = typeof body.platform === 'string' ? body.platform.trim() : 'android';
        const deviceId = typeof body.deviceId === 'string' && body.deviceId.trim()
          ? body.deviceId.trim()
          : `emulator-${platform}-${targetUser.employeeCode || targetUser.id.slice(-6)}`;

        const { rawToken, session } = ctx.sessions.createMobileSession({
          user: targetUser,
          deviceId,
          deviceName: platform === 'ios' ? 'Mobile Emulator (iOS)' : 'Mobile Emulator (Android)',
          platform,
          appVersion: 'emulator-1.0.0',
          userAgent: meta.userAgent,
          ipAddress: meta.ipAddress,
        });

        await store.appendAudit({
          companyId: company.id,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'mobile.emulator_demo_login',
          targetType: 'mobile_session',
          targetId: session.id,
          summary: `Emulator quick-logged in as DEMO account ${targetUser.employeeCode || targetUser.email}`,
        });

        const enrichedCompany = withCompanyLogoUrl(company);
        res.status(200).json({
          token: rawToken,
          tokenType: 'Bearer',
          sessionId: session.id,
          deviceId: session.deviceId,
          expiresAtUtc: new Date(session.idleExpiresAtMs).toISOString(),
          absoluteExpiresAtUtc: new Date(session.absoluteExpiresAtMs).toISOString(),
          idleDays: Math.round(MOBILE_SESSION_IDLE_MS / 86400_000),
          mustChangePassword: session.mustChangePassword,
          user: {
            userId: targetUser.id,
            employeeCode: targetUser.employeeCode || null,
            fullName: targetUser.fullName,
            email: targetUser.email,
            role: targetUser.role,
            languagePreference: targetUser.languagePreference || company.defaultLanguage || 'en',
          },
          company: {
            id: enrichedCompany.id,
            code: enrichedCompany.code || null,
            name: enrichedCompany.name,
            nameAr: enrichedCompany.nameAr || enrichedCompany.name,
            logoUrl: enrichedCompany.logoUrl || null,
          },
        });
      }),
    );
  }

  return router;
}
