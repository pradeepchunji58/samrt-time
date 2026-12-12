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
import { buildZipBuffer, inspectZipArchive } from '../modules/zip-builder.ts';
import { createMobileRouter } from '../routes/mobile-router.ts';
import { createModulesRouter, type RequestWithAuth } from '../routes/modules-router.ts';
import { DEFAULT_PUBLIC_APP_URL, ServerConfigStore } from '../server-config.ts';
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
  close: (preserveTmpDir?: boolean) => Promise<void>;
}

async function createE1E5Harness(existingTmpDir?: string): Promise<E1E5Harness> {
  const tmpDir = existingTmpDir || fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-e1e5-'));
  const companiesPath = path.join(tmpDir, 'companies.json');
  const store = new MemoryStore(companiesPath);
  const cipher = new FieldCipher(Buffer.alloc(32, 17), Buffer.alloc(32, 29));
  await ensureDefaultAdminSeed(store, cipher);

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
    close: async (preserveTmpDir = false) => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (!preserveTmpDir) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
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

test('TASK E1 / E1b: Default PUBLIC_APP_URL, SuperAdmin APK-only ZIP upload, retention, make-current, download counting, fallback & restart persistence', async () => {
  const h = await createE1E5Harness();
  const appEnvPath = path.resolve(process.cwd(), 'mobile/app.env');
  const publicDownloadsDir = path.resolve(process.cwd(), 'public/downloads');
  const prevAppEnv = fs.existsSync(appEnvPath) ? fs.readFileSync(appEnvPath, 'utf8') : null;
  const publicDownloadsExisted = fs.existsSync(publicDownloadsDir);
  const tempFallbackZipPath = path.join(publicDownloadsDir, 'smart-attendance-android-v0.9.9.zip');

  try {
    const demoCo = await h.store.findCompanyByCode(DEMO_COMPANY_CODE);
    assert.ok(demoCo);
    const allUsers = (await h.store.exportAllCollections()).users ?? [];
    const superAdminUser = allUsers.find((u) => u.role === 'SuperAdmin') as
      | (Awaited<ReturnType<typeof h.store.findUserByCompanyIdentifier>> & NonNullable<unknown>)
      | undefined;
    assert.ok(superAdminUser, 'Expected seeded SuperAdmin user');
    const companyAdminUser = await h.store.findUserByCompanyIdentifier(demoCo.id, 'ADMIN');
    assert.ok(companyAdminUser);

    const adminSession = h.ctx.sessions.createWorkspaceSession({
      user: superAdminUser,
      userAgent: 'test',
      ipAddress: '127.0.0.1',
    });

    // Non-SuperAdmin (CompanyAdmin) cannot access Settings > Mobile Application release APIs
    const caSession = h.ctx.sessions.createWorkspaceSession({
      user: companyAdminUser,
      userAgent: 'test',
      ipAddress: '127.0.0.1',
    });
    const forbiddenRes = await fetch(`${h.baseUrl}/api/v1/mobile/releases`, {
      headers: { Authorization: `Bearer ${caSession.rawToken}` },
    });
    assert.equal(forbiddenRes.status, 403);

    // 1. Default PUBLIC_APP_URL is https://tdc-work.ai.studio and no package ready initially
    const initialInfoRes = await fetch(`${h.baseUrl}/api/v1/mobile/app-info`);
    assert.equal(initialInfoRes.status, 200);
    const initialInfo = (await initialInfoRes.json()) as {
      publicAppUrl: string;
      packageReady: boolean;
      downloadCount: number;
    };
    assert.equal(initialInfo.publicAppUrl, DEFAULT_PUBLIC_APP_URL);
    assert.equal(initialInfo.publicAppUrl, 'https://tdc-work.ai.studio');
    assert.equal(initialInfo.packageReady, false);

    // 2. public/downloads fallback detection when no uploaded release exists
    fs.mkdirSync(publicDownloadsDir, { recursive: true });
    const fallbackApkZip = buildZipBuffer([
      { name: 'smart-attendance-v0.9.9.apk', content: Buffer.from('PK_FAKE_APK_FALLBACK_099') },
    ]);
    fs.writeFileSync(tempFallbackZipPath, fallbackApkZip);

    const fallbackInfoRes = await fetch(`${h.baseUrl}/api/v1/mobile/app-info`);
    assert.equal(fallbackInfoRes.status, 200);
    const fallbackInfo = (await fallbackInfoRes.json()) as {
      packageReady: boolean;
      source: string;
      version: string;
      packageInfo: { zipFileName: string; apkFileName: string } | null;
    };
    assert.equal(fallbackInfo.packageReady, true);
    assert.equal(fallbackInfo.source, 'public_downloads');
    assert.equal(fallbackInfo.version, '0.9.9');

    const fallbackDlRes = await fetch(`${h.baseUrl}/api/v1/mobile/download`);
    assert.equal(fallbackDlRes.status, 200);
    const fallbackDlZip = inspectZipArchive(Buffer.from(await fallbackDlRes.arrayBuffer()));
    assert.equal(fallbackDlZip.valid, true);
    assert.equal(fallbackDlZip.entries.length, 1);
    assert.equal(fallbackDlZip.entries[0].name, 'smart-attendance-v0.9.9.apk');

    // Remove fallback file so vault upload workflow takes over cleanly
    fs.rmSync(tempFallbackZipPath, { force: true });

    // 3. Reject invalid archives (multi-file zip or zero-APK zip)
    const multiFileZip = buildZipBuffer([
      { name: 'smart-attendance-v1.0.0.apk', content: Buffer.from('FAKEAPK1') },
      { name: 'INSTALL_README.md', content: 'not allowed' },
    ]);
    const rejectMultiRes = await fetch(`${h.baseUrl}/api/v1/mobile/releases/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/zip',
        'X-File-Name': 'smart-attendance-android-v1.0.0.zip',
        Authorization: `Bearer ${adminSession.rawToken}`,
      },
      body: new Uint8Array(multiFileZip),
    });
    assert.equal(rejectMultiRes.status, 400);
    const rejectMultiJson = (await rejectMultiRes.json()) as { code: string };
    assert.equal(rejectMultiJson.code, 'INVALID_APK_ZIP');

    const noApkZip = buildZipBuffer([{ name: 'version.json', content: '{}' }]);
    const rejectNoApkRes = await fetch(`${h.baseUrl}/api/v1/mobile/releases/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/zip',
        'X-File-Name': 'bad-v1.0.0.zip',
        Authorization: `Bearer ${adminSession.rawToken}`,
      },
      body: new Uint8Array(noApkZip),
    });
    assert.equal(rejectNoApkRes.status, 400);

    // 4. Upload 5 APK-only ZIPs -> retains current + previous 3 releases (max 4)
    const uploadedIds: Record<string, string> = {};
    for (const ver of ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0']) {
      const zipBuf = buildZipBuffer([
        { name: `smart-attendance-v${ver}.apk`, content: Buffer.from(`ANDROID_APK_BINARY_${ver}`) },
      ]);
      const upRes = await fetch(`${h.baseUrl}/api/v1/mobile/releases/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/zip',
          'X-File-Name': `smart-attendance-android-v${ver}.zip`,
          Authorization: `Bearer ${adminSession.rawToken}`,
        },
        body: new Uint8Array(zipBuf),
      });
      assert.equal(upRes.status, 201);
      const upJson = (await upRes.json()) as {
        ok: boolean;
        release: { id: string; version: string; sha256: string; isCurrent: boolean };
        releases: Array<{ id: string; version: string }>;
        storage: { externalProviderConfigured: boolean; fallbackFolder: string };
      };
      assert.equal(upJson.ok, true);
      assert.equal(upJson.release.version, ver);
      assert.equal(upJson.release.isCurrent, true);
      assert.equal(upJson.storage.externalProviderConfigured, false);
      assert.equal(upJson.storage.fallbackFolder, 'public/downloads');
      uploadedIds[ver] = upJson.release.id;
    }

    const listRes = await fetch(`${h.baseUrl}/api/v1/mobile/releases`, {
      headers: { Authorization: `Bearer ${adminSession.rawToken}` },
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      releases: Array<{ id: string; version: string; isCurrent: boolean }>;
      currentRelease: { version: string } | null;
    };
    assert.equal(listJson.releases.length, 4);
    assert.deepEqual(
      listJson.releases.map((r) => r.version),
      ['1.4.0', '1.3.0', '1.2.0', '1.1.0'],
    );
    assert.equal(listJson.currentRelease?.version, '1.4.0');

    // 5. Make v1.2.0 current
    const switchRes = await fetch(
      `${h.baseUrl}/api/v1/mobile/releases/${encodeURIComponent(uploadedIds['1.2.0'])}/make-current`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminSession.rawToken}` },
      },
    );
    assert.equal(switchRes.status, 200);

    // 6. Unauthenticated download streams APK-only ZIP & increments DB count
    const dlRes1 = await fetch(`${h.baseUrl}/api/v1/mobile/download`);
    assert.equal(dlRes1.status, 200);
    assert.equal(dlRes1.headers.get('content-type'), 'application/zip');
    const dlBuf1 = Buffer.from(await dlRes1.arrayBuffer());
    const dlZip1 = inspectZipArchive(dlBuf1);
    assert.equal(dlZip1.valid, true);
    assert.equal(dlZip1.entries.length, 1);
    assert.equal(dlZip1.entries[0].name, 'smart-attendance-v1.2.0.apk');
    assert.equal(dlBuf1.includes('version.json'), false);
    assert.equal(dlBuf1.includes('SHA256SUMS.txt'), false);
    assert.equal(dlBuf1.includes('README'), false);

    const afterDlInfo = (await (await fetch(`${h.baseUrl}/api/v1/mobile/app-info`)).json()) as {
      version: string;
      downloadCount: number;
      packageInfo: { sha256: string; apkFileName: string } | null;
    };
    assert.equal(afterDlInfo.version, '1.2.0');
    assert.equal(afterDlInfo.downloadCount, 1);

    // 7. Survives server restart with preserved tmpDir persistence
    const savedTmpDir = h.tmpDir;
    await h.close(true);
    const restarted = await createE1E5Harness(savedTmpDir);
    try {
      const infoAfterRestart = (await (
        await fetch(`${restarted.baseUrl}/api/v1/mobile/app-info`)
      ).json()) as {
        version: string;
        packageReady: boolean;
        downloadCount: number;
        packageInfo: { sha256: string } | null;
      };
      assert.equal(infoAfterRestart.packageReady, true);
      assert.equal(infoAfterRestart.version, '1.2.0');
      assert.equal(infoAfterRestart.downloadCount, 1);
      assert.equal(infoAfterRestart.packageInfo?.sha256, afterDlInfo.packageInfo?.sha256);

      const dlAfterRestart = await fetch(`${restarted.baseUrl}/api/v1/mobile/download`);
      assert.equal(dlAfterRestart.status, 200);
      const restartedZip = inspectZipArchive(Buffer.from(await dlAfterRestart.arrayBuffer()));
      assert.equal(restartedZip.valid, true);
      assert.equal(restartedZip.entries.length, 1);
      assert.equal(restartedZip.entries[0].name, 'smart-attendance-v1.2.0.apk');
    } finally {
      await restarted.close(false);
    }
  } finally {
    if (prevAppEnv === null) {
      fs.rmSync(appEnvPath, { force: true });
    } else {
      fs.writeFileSync(appEnvPath, prevAppEnv, 'utf8');
    }
    fs.rmSync(tempFallbackZipPath, { force: true });
    if (!publicDownloadsExisted && fs.existsSync(publicDownloadsDir)) {
      fs.rmSync(publicDownloadsDir, { recursive: true, force: true });
    }
    if (fs.existsSync(h.tmpDir)) {
      await h.close(false);
    }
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
  assert.equal(
    authorizeMenuRoute({
      rawPath: '/settings/document-vault',
      role: 'SuperAdmin',
      permissions: rolePermissions('SuperAdmin'),
      company: { ...company, featureFlags: { ...company.featureFlags, documentVault: false } },
    }).allowed,
    true,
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
