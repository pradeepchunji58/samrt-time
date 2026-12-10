import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { FieldCipher, uuidv7 } from '../crypto.ts';
import { createAppContext, seedModuleSampleData } from '../app-context.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import { createMobileRouter } from '../routes/mobile-router.ts';
import { createModulesRouter, type RequestWithAuth } from '../routes/modules-router.ts';
import { ServerConfigStore } from '../server-config.ts';
import {
  ALL_DEFAULT_MODULES,
  DEMO_COMPANY_CODE,
  MemoryStore,
  authorizeMenuRoute,
  defaultCompanyPolicies,
  ensureDefaultAdminSeed,
  rolePermissions,
} from '../store.ts';
import { defaultFeatureFlagsMap } from '../version.ts';

interface E1E5Harness {
  baseUrl: string;
  store: MemoryStore;
  ctx: ReturnType<typeof createAppContext>;
  tmpDir: string;
  close: () => Promise<void>;
}

async function createE1E5Harness(): Promise<E1E5Harness> {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 17), Buffer.alloc(32, 29));
  await ensureDefaultAdminSeed(store, cipher);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-e1e5-'));
  const serverConfig = new ServerConfigStore(path.join(tmpDir, 'server-config.json'), cipher);
  const ctx = createAppContext(() => store, cipher, {
    geofenceFilePath: path.join(tmpDir, 'geofence-zones.json'),
    serverConfig,
  });
  ctx.fileStorage = new LocalFileStorage(tmpDir);
  await seedModuleSampleData(ctx);

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  const asyncHandler = (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ): express.RequestHandler => {
    return (req, res, next) => {
      Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
    };
  };

  const authMiddleware: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const rawCookie = req.headers.cookie || '';
    const m = rawCookie.match(/sa_session_id=([^;]+)/);
    const sid = m ? decodeURIComponent(m[1]) : '';
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const token = bearer || sid;
    if (!token) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    const validation = ctx.sessions.validateAndTouch(token);
    if (!validation.ok) {
      res.status(401).json({ error: 'Session invalid', code: validation.reason });
      return;
    }
    const sess = validation.session;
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

  const requirePermission = (perm: string): express.RequestHandler => (req, res, next) => {
    const p = (req as RequestWithAuth).principal;
    if (!p || (!p.permissions.includes('*') && !p.permissions.includes(perm))) {
      res.status(403).json({ error: `Missing permission: ${perm}`, code: 'FORBIDDEN' });
      return;
    }
    next();
  };

  const noOpMiddleware: express.RequestHandler = (_req, _res, next) => next();

  app.use(
    '/api/v1/mobile',
    createMobileRouter(ctx, {
      asyncHandler,
      checkCompositeLoginLimit: () => true,
      getClientMeta: (req) => ({
        userAgent: String(req.headers['user-agent'] || 'node-test'),
        ipAddress: '127.0.0.1',
      }),
      authMiddleware,
      requirePermission,
    }),
  );

  app.use(
    '/api/v1',
    createModulesRouter(ctx, {
      authMiddleware,
      onboardingMiddleware: noOpMiddleware,
      optionalSessionMiddleware: noOpMiddleware,
      requirePermission,
      requireModule: () => noOpMiddleware,
      asyncHandler,
      setSessionCookie: () => undefined,
      setCsrfCookie: () => undefined,
    }),
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    store,
    ctx,
    tmpDir,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function makeCompanyForRouteTest() {
  const now = new Date().toISOString();
  return {
    id: uuidv7(),
    name: 'Route Co',
    slug: 'routeco',
    code: 'ROUT',
    defaultTimezone: 'Asia/Riyadh',
    ...defaultCompanyPolicies(),
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    enabledModules: [...ALL_DEFAULT_MODULES],
    featureFlags: defaultFeatureFlagsMap(),
    createdAtUtc: now,
    updatedAtUtc: now,
  };
}

test('TASK E1: Hosted PUBLIC_APP_URL packaging writes valid ZIP archive and downloadable endpoint', async () => {
  const h = await createE1E5Harness();
  const appEnvPath = path.resolve(process.cwd(), 'mobile/app.env');
  const distDir = path.resolve(process.cwd(), 'mobile/dist');
  const dlDir = path.resolve(process.cwd(), 'server/downloads');
  const prevAppEnv = fs.existsSync(appEnvPath) ? fs.readFileSync(appEnvPath, 'utf8') : null;
  const distExistsBefore = fs.existsSync(distDir);
  const dlExistsBefore = fs.existsSync(dlDir);
  try {
    const demoCo = await h.store.findCompanyByCode(DEMO_COMPANY_CODE);
    assert.ok(demoCo);
    const adminUser = await h.store.findUserByCompanyIdentifier(demoCo.id, 'ADMIN');
    assert.ok(adminUser);

    const adminSession = h.ctx.sessions.createWorkspaceSession({
      user: adminUser,
      userAgent: 'test',
      ipAddress: '127.0.0.1',
    });

    // Reject invalid URL
    const badRes = await fetch(`${h.baseUrl}/api/v1/mobile/package`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSession.rawToken}`,
      },
      body: JSON.stringify({ publicAppUrl: 'ftp://invalid-scheme' }),
    });
    assert.equal(badRes.status, 400);
    const badJson = (await badRes.json()) as { code: string };
    assert.equal(badJson.code, 'INVALID_PUBLIC_URL');

    // Valid hosted URL build
    const hostedUrl = 'https://attendance.acme.example.com/';
    const buildRes = await fetch(`${h.baseUrl}/api/v1/mobile/package`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSession.rawToken}`,
      },
      body: JSON.stringify({ publicAppUrl: hostedUrl }),
    });
    assert.equal(buildRes.status, 200);
    const buildJson = (await buildRes.json()) as {
      ok: boolean;
      publicAppUrl: string;
      downloadUrl: string;
      packageInfo: { zipFileName: string; sha256: string; sizeBytes: number };
    };
    assert.equal(buildJson.ok, true);
    assert.equal(buildJson.publicAppUrl, 'https://attendance.acme.example.com');
    assert.equal(buildJson.downloadUrl, 'https://attendance.acme.example.com/api/v1/mobile/download');
    assert.match(buildJson.packageInfo.zipFileName, /^smart-attendance-android-v.+\.zip$/);

    // Confirm mobile/app.env received the updated URL
    const appEnv = fs.readFileSync(appEnvPath, 'utf8');
    assert.ok(appEnv.includes('PUBLIC_APP_URL=https://attendance.acme.example.com'));
    assert.ok(appEnv.includes('API_BASE_URL=https://attendance.acme.example.com'));

    // GET /app-info reflects packageReady + publicAppUrl
    const infoRes = await fetch(`${h.baseUrl}/api/v1/mobile/app-info`);
    assert.equal(infoRes.status, 200);
    const infoJson = (await infoRes.json()) as {
      packageReady: boolean;
      publicAppUrl: string;
      packageInfo: { zipFileName: string } | null;
    };
    assert.equal(infoJson.packageReady, true);
    assert.equal(infoJson.publicAppUrl, 'https://attendance.acme.example.com');
    assert.equal(infoJson.packageInfo?.zipFileName, buildJson.packageInfo.zipFileName);

    // GET /download serves valid PKZIP stream with embedded files
    const dlRes = await fetch(`${h.baseUrl}/api/v1/mobile/download`);
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('content-type'), 'application/zip');
    const buf = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(buf[0], 0x50); // 'P'
    assert.equal(buf[1], 0x4b); // 'K'
    assert.ok(buf.includes('version.json'));
    assert.ok(buf.includes('app-config.json'));
    assert.ok(buf.includes('INSTALL_README.md'));
    assert.ok(buf.includes('SHA256SUMS.txt'));
  } finally {
    if (prevAppEnv === null) {
      fs.rmSync(appEnvPath, { force: true });
    } else {
      fs.writeFileSync(appEnvPath, prevAppEnv, 'utf8');
    }
    if (!distExistsBefore && fs.existsSync(distDir)) {
      fs.rmSync(distDir, { recursive: true, force: true });
    }
    if (!dlExistsBefore && fs.existsSync(dlDir)) {
      fs.rmSync(dlDir, { recursive: true, force: true });
    }
    await h.close();
  }
});

test('TASK E3 / E4: authorizeMenuRoute allows dynamic employee detail & transfer routes cleanly', () => {
  const company = makeCompanyForRouteTest();
  assert.equal(
    authorizeMenuRoute({
      rawPath: '/teams/employees/emp-123',
      role: 'HR',
      permissions: rolePermissions('HR'),
      company,
    }).allowed,
    true,
  );
  assert.equal(
    authorizeMenuRoute({
      rawPath: '/teams/employees/emp-123/transfer',
      role: 'ProjectAdmin',
      permissions: rolePermissions('ProjectAdmin'),
      company,
    }).allowed,
    true,
  );
  assert.equal(
    authorizeMenuRoute({
      rawPath: '/teams/employees/emp-123',
      role: 'Employee',
      permissions: rolePermissions('Employee'),
      company,
    }).allowed,
    false,
  );
});

test('TASK E4: GET /api/v1/employees/:id returns custody details and enforces sensitive masking', async () => {
  const h = await createE1E5Harness();
  try {
    const demoCo = await h.store.findCompanyByCode(DEMO_COMPANY_CODE);
    assert.ok(demoCo);
    const employees = await h.store.listEmployees(demoCo.id, '', '');
    const targetEmp = employees[0];
    assert.ok(targetEmp);
    const adminUser = await h.store.findUserByCompanyIdentifier(demoCo.id, 'ADMIN');
    assert.ok(adminUser);

    const adminSession = h.ctx.sessions.createWorkspaceSession({
      user: adminUser,
      userAgent: 'test',
      ipAddress: '127.0.0.1',
    });

    const detailRes = await fetch(`${h.baseUrl}/api/v1/employees/${encodeURIComponent(targetEmp.id)}`, {
      headers: { Authorization: `Bearer ${adminSession.rawToken}` },
    });
    assert.equal(detailRes.status, 200);
    const detailJson = (await detailRes.json()) as {
      id: string;
      outstandingCustodiesCount: number;
      outstandingAssets: unknown[];
      canViewSensitive: boolean;
      canUnmaskPhone: boolean;
      nationalId?: string;
    };
    assert.equal(detailJson.id, targetEmp.id);
    assert.equal(typeof detailJson.outstandingCustodiesCount, 'number');
    assert.ok(Array.isArray(detailJson.outstandingAssets));
    assert.equal(detailJson.canViewSensitive, true);
    assert.equal(detailJson.canUnmaskPhone, true);

    // ProjectManager without sensitive/unmask permissions gets masked phone & no National ID
    const pmUser = await h.store.findUserByCompanyIdentifier(demoCo.id, 'PMG-001');
    assert.ok(pmUser);
    const maskedSession = h.ctx.sessions.createWorkspaceSession({
      user: pmUser,
      userAgent: 'test',
      ipAddress: '127.0.0.1',
    });
    const maskedRes = await fetch(`${h.baseUrl}/api/v1/employees/${encodeURIComponent(targetEmp.id)}`, {
      headers: { Authorization: `Bearer ${maskedSession.rawToken}` },
    });
    assert.equal(maskedRes.status, 200);
    const maskedJson = (await maskedRes.json()) as {
      mobile?: string;
      nationalId?: string;
      canViewSensitive: boolean;
    };
    assert.equal(maskedJson.canViewSensitive, false);
    assert.equal(maskedJson.nationalId, undefined);
    assert.equal(maskedJson.mobile, undefined);
  } finally {
    await h.close();
  }
});

test('TASK E5: Shift-only GPS location pings enforce clock-in & PDPL toggle, store 3-point trail, and purge', async () => {
  const h = await createE1E5Harness();
  try {
    const demoCo = await h.store.findCompanyByCode(DEMO_COMPANY_CODE);
    assert.ok(demoCo);
    const sites = await h.store.listWorkSites(demoCo.id);
    const site = sites[0];
    assert.ok(site);
    const testUserId = uuidv7();
    const testEmpUser = {
      id: testUserId,
      companyId: demoCo.id,
      email: 'tracker.test@demo.sa',
      employeeCode: 'TRK-999',
      fullName: 'Location Test Worker',
      passwordHash: 'unused-hash',
      role: 'Employee' as const,
      active: true,
      mustChangePassword: false,
      themePreference: 'system' as const,
      createdAtUtc: new Date().toISOString(),
    };
    await h.store.createUser(testEmpUser);
    await h.store.createEmployee({
      id: uuidv7(),
      companyId: demoCo.id,
      userId: testUserId,
      employeeCode: 'TRK-999',
      fullName: 'Location Test Worker',
      email: 'tracker.test@demo.sa',
      role: 'Employee',
      department: 'Field Ops',
      workSiteId: site.id,
      nationalIdEncrypted: 'enc',
      nationalIdHash: 'hash-trk-999',
      nationalIdMasked: '****9999',
      mobileEncrypted: 'enc',
      mobileHash: 'hash-mob-999',
      mobileMasked: '****9999',
      consentRecordedAtUtc: new Date().toISOString(),
      consentVersion: 'v1.0',
      retentionUntilUtc: new Date(Date.now() + 86400_000 * 365).toISOString(),
      active: true,
      createdAtUtc: new Date().toISOString(),
    });
    const adminUser = await h.store.findUserByCompanyIdentifier(demoCo.id, 'ADMIN');
    assert.ok(adminUser);

    const empSession = h.ctx.sessions.createMobileSession({
      user: testEmpUser,
      deviceId: 'e5-device-1',
      userAgent: 'mobile-test',
      ipAddress: '127.0.0.1',
    });
    const adminSession = h.ctx.sessions.createWorkspaceSession({
      user: adminUser,
      userAgent: 'web-test',
      ipAddress: '127.0.0.1',
    });

    // Reject ping when not clocked in
    const notOnShiftRes = await fetch(`${h.baseUrl}/api/v1/mobile/location-pings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${empSession.rawToken}`,
      },
      body: JSON.stringify({ latitude: 24.7136, longitude: 46.6753, accuracyMeters: 15 }),
    });
    assert.equal(notOnShiftRes.status, 409);
    assert.equal(((await notOnShiftRes.json()) as { code: string }).code, 'NOT_ON_SHIFT');

    // Create active attendance shift record
    await h.store.createAttendance({
      id: uuidv7(),
      companyId: demoCo.id,
      employeeId: testUserId,
      employeeName: testEmpUser.fullName,
      workSiteId: site.id,
      workSiteName: site.name,
      siteTimezone: site.timezone,
      checkInUtc: new Date().toISOString(),
      checkOutUtc: null,
      mode: 'office_geofence',
      status: 'on_time',
      approvalStatus: 'auto_verified',
      distanceMeters: 5,
      remoteNote: '',
      workedMinutes: 10,
    });

    // Send 4 GPS pings while on shift -> last 3 kept in trail
    const coords = [
      [site.latitude + 0.0001, site.longitude + 0.0001],
      [site.latitude + 0.0002, site.longitude + 0.0002],
      [site.latitude + 0.0003, site.longitude + 0.0003],
      [site.latitude + 0.0004, site.longitude + 0.0004],
    ];
    for (const [lat, lng] of coords) {
      const pingRes = await fetch(`${h.baseUrl}/api/v1/mobile/location-pings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${empSession.rawToken}`,
        },
        body: JSON.stringify({ latitude: lat, longitude: lng, accuracyMeters: 12 }),
      });
      assert.equal(pingRes.status, 202);
    }

    // Monitoring dashboard returns zones, signalStatus, and 3-point trail
    const monRes = await fetch(`${h.baseUrl}/api/v1/monitoring/dashboard`, {
      headers: { Authorization: `Bearer ${adminSession.rawToken}` },
    });
    assert.equal(monRes.status, 200);
    const monJson = (await monRes.json()) as {
      zones: unknown[];
      locationTrackingEnabled: boolean;
      snapshot: {
        employees: Array<{
          employeeId: string;
          signalStatus?: string;
          trail?: Array<{ latitude: number; longitude: number }>;
        }>;
      };
    };
    assert.ok(Array.isArray(monJson.zones));
    assert.equal(monJson.locationTrackingEnabled, true);
    const empSnap = monJson.snapshot.employees.find((e) => e.employeeId === testUserId);
    assert.ok(empSnap);
    assert.equal(empSnap.signalStatus, 'live');
    assert.equal(empSnap.trail?.length, 3);
    assert.equal(Number(empSnap.trail?.[2]?.latitude.toFixed(4)), Number(coords[3][0].toFixed(4)));

    // Disable PDPL location tracking -> ping rejected with 403 LOCATION_TRACKING_DISABLED
    await h.store.updateCompany({
      ...demoCo,
      locationTrackingEnabled: false,
      updatedAtUtc: new Date().toISOString(),
    });
    const disabledRes = await fetch(`${h.baseUrl}/api/v1/mobile/location-pings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${empSession.rawToken}`,
      },
      body: JSON.stringify({ latitude: 24.714, longitude: 46.676 }),
    });
    assert.equal(disabledRes.status, 403);
    assert.equal(((await disabledRes.json()) as { code: string }).code, 'LOCATION_TRACKING_DISABLED');

    // Purge location retention endpoint works cleanly
    const purgeRes = await fetch(`${h.baseUrl}/api/v1/monitoring/purge-locations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSession.rawToken}`,
      },
      body: JSON.stringify({ retentionDays: 30 }),
    });
    assert.equal(purgeRes.status, 200);
    const purgeJson = (await purgeRes.json()) as { retentionDays: number };
    assert.equal(purgeJson.retentionDays, 30);
  } finally {
    await h.close();
  }
});
