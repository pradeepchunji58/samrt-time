import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { FieldCipher, uuidv7 } from '../crypto.ts';
import { createAppContext, seedModuleSampleData } from '../app-context.ts';
import { createMobileRouter } from '../routes/mobile-router.ts';
import { createAttendanceReportRouter } from '../routes/attendance-report-router.ts';
import { createModulesRouter, type RequestWithAuth } from '../routes/modules-router.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import {
  MemoryStore,
  REGISTERED_MODULES,
  ensureDefaultAdminSeed,
  rolePermissions,
} from '../store.ts';
import {
  createSeedRolesForCompany,
  resolveEffectiveRbac,
  syncRolesAndMatrixWithCatalog,
} from '../modules/rbac.ts';

function collectFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

test('TASK D4: /src/mobile-ui/ is strictly isolated with zero portal cross-imports and zero navigator.geolocation usage', () => {
  const mobileUiDir = path.resolve(process.cwd(), 'src/mobile-ui');
  assert.ok(fs.existsSync(mobileUiDir), 'src/mobile-ui directory must exist');
  const files = collectFilesRecursive(mobileUiDir);
  assert.ok(files.length >= 10, 'Expected isolated mobile UI screens, client, tokens, and shell');

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      /navigator\.geolocation/.test(content),
      false,
      `${file} must never call navigator.geolocation`,
    );

    const importMatches = [...content.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of importMatches) {
      if (spec === 'react' || spec === 'lucide-react') continue;
      assert.ok(
        spec.startsWith('./') || spec.startsWith('../'),
        `${file} imports disallowed external package "${spec}"`,
      );
      const resolved = path.resolve(path.dirname(file), spec);
      assert.ok(
        resolved.startsWith(mobileUiDir + path.sep) || resolved === mobileUiDir,
        `${file} imports "${spec}" resolving outside /src/mobile-ui/ (${resolved})`,
      );
    }
  }
});

test('TASK D4: Mobile Emulator permission gating, mockedLocation safety, and allowEmulatorPunches report isolation', async () => {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 3), Buffer.alloc(32, 4));
  await ensureDefaultAdminSeed(store, cipher);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-d4-'));
  const ctx = createAppContext(() => store, cipher, {
    geofenceFilePath: path.join(tmpDir, 'geofence.json'),
  });
  ctx.fileStorage = new LocalFileStorage(tmpDir);
  await seedModuleSampleData(ctx);

  const companies = await store.listCompanies();
  const demoCompany = companies.find((c) => c.isDemo);
  assert.ok(demoCompany, 'DEMO company should be seeded');
  assert.equal(demoCompany.allowEmulatorPunches, true);

  // Create non-DEMO company (default allowEmulatorPunches=false)
  const nonDemoId = uuidv7();
  const nowIso = new Date().toISOString();
  await store.createCompany({
    ...demoCompany,
    id: nonDemoId,
    name: 'Acme Logistics',
    slug: 'acme-logistics',
    code: 'ACME',
    isDemo: false,
    allowEmulatorPunches: false,
    createdAtUtc: nowIso,
    updatedAtUtc: nowIso,
  });

  const nonDemoRoles = createSeedRolesForCompany(nonDemoId);
  for (const r of nonDemoRoles) await store.createCompanyRole(r);
  const nonDemoSync = syncRolesAndMatrixWithCatalog({
    companyId: nonDemoId,
    roles: nonDemoRoles,
    matrix: null,
    modules: REGISTERED_MODULES,
    legacyRolePermissionsFn: rolePermissions,
  });
  await store.saveCompanyPermissionMatrix(nonDemoSync.matrix);

  const acmeSiteId = uuidv7();
  await store.createWorkSite({
    id: acmeSiteId,
    companyId: nonDemoId,
    name: 'Acme HQ',
    nameAr: 'مقر أكمي',
    siteType: 'office',
    timezone: 'Asia/Riyadh',
    latitude: 24.7136,
    longitude: 46.6753,
    radiusMeters: 250,
    verificationMode: 'geofence',
    shiftStartLocal: '08:30',
    shiftEndLocal: '17:00',
    active: true,
    createdAtUtc: nowIso,
  });

  const empUserId = uuidv7();
  const empId = uuidv7();
  await store.createUser({
    id: empUserId,
    companyId: nonDemoId,
    email: 'emp.acme@example.com',
    employeeCode: 'EMP-900',
    fullName: 'Tariq Acme',
    passwordHash: 'unused',
    role: 'Employee',
    mustChangePassword: false,
    active: true,
    createdAtUtc: nowIso,
  });
  await store.createEmployee({
    id: empId,
    companyId: nonDemoId,
    userId: empUserId,
    employeeCode: 'EMP-900',
    fullName: 'Tariq Acme',
    email: 'emp.acme@example.com',
    role: 'Employee',
    department: 'Field',
    workSiteId: acmeSiteId,
    nationalIdEncrypted: 'enc',
    nationalIdHash: 'hash',
    nationalIdMasked: '****90',
    mobileEncrypted: 'enc',
    mobileHash: 'hash2',
    mobileMasked: '****90',
    consentVersion: 'v1',
    consentRecordedAtUtc: nowIso,
    retentionUntilUtc: nowIso,
    active: true,
    createdAtUtc: nowIso,
  });

  const hrUserId = uuidv7();
  await store.createUser({
    id: hrUserId,
    companyId: nonDemoId,
    email: 'hr.acme@example.com',
    employeeCode: 'HR-900',
    fullName: 'Hana HR',
    passwordHash: 'unused',
    role: 'HR',
    mustChangePassword: false,
    active: true,
    createdAtUtc: nowIso,
  });

  const adminUserId = uuidv7();
  await store.createUser({
    id: adminUserId,
    companyId: nonDemoId,
    email: 'admin.acme@example.com',
    employeeCode: 'ADM-900',
    fullName: 'Adel Admin',
    passwordHash: 'unused',
    role: 'CompanyAdmin',
    mustChangePassword: false,
    active: true,
    createdAtUtc: nowIso,
  });

  const app = express();
  app.use(express.json());
  const asyncHandler = (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ): express.RequestHandler => (req, res, next) => {
    Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
  };
  const authMiddleware: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const uid = String(req.headers['x-test-user'] || '');
    const u = await store.getUserById(uid);
    if (!u) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const [companyRoles, matrix, comp] = await Promise.all([
      store.listCompanyRoles(u.companyId),
      store.getCompanyPermissionMatrix(u.companyId),
      store.getCompanyById(u.companyId),
    ]);
    const rbac = resolveEffectiveRbac({
      principalRole: u.role,
      companyRoles,
      matrix,
      modules: REGISTERED_MODULES,
      company: comp,
    });
    req.principal = {
      sessionId: `sess-${u.id}`,
      scope: 'workspace',
      userId: u.id,
      companyId: u.companyId,
      activeCompanyId: u.companyId,
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      permissions: rbac.permissions,
      mustChangePassword: false,
    };
    next();
  });
  const requirePermission = (perm: string): express.RequestHandler => (req, res, next) => {
    const perms = (req as RequestWithAuth).principal?.permissions ?? [];
    if (!perms.includes('*') && !perms.includes(perm)) {
      res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
      return;
    }
    next();
  };

  const routerDeps = {
    authMiddleware,
    onboardingMiddleware: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
    optionalSessionMiddleware: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
    requirePermission,
    requireModule: (_moduleId: string) => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
    asyncHandler,
    setSessionCookie: () => undefined,
    setCsrfCookie: () => undefined,
  };

  app.use(
    '/api/v1/mobile',
    createMobileRouter(ctx, {
      asyncHandler,
      checkCompositeLoginLimit: () => true,
      getClientMeta: () => ({ userAgent: 'd4-test', ipAddress: '127.0.0.1' }),
      authMiddleware,
      requirePermission,
    }),
  );
  app.use('/api/v1', createModulesRouter(ctx, routerDeps));
  app.use(
    '/api/v1',
    createAttendanceReportRouter({
      ctx,
      authMiddleware: routerDeps.authMiddleware,
      requireModule: routerDeps.requireModule,
      requirePermission: routerDeps.requirePermission,
      asyncHandler: routerDeps.asyncHandler,
    }),
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. HR without permission is blocked (403); CompanyAdmin is allowed (200)
    const hrCtxRes = await fetch(`${baseUrl}/api/v1/mobile/emulator/context`, {
      headers: { 'x-test-user': hrUserId },
    });
    assert.equal(hrCtxRes.status, 403);

    const adminCtxRes = await fetch(`${baseUrl}/api/v1/mobile/emulator/context`, {
      headers: { 'x-test-user': adminUserId },
    });
    assert.equal(adminCtxRes.status, 200);
    const adminCtx = await adminCtxRes.json();
    assert.equal(adminCtx.company.allowEmulatorPunches, false);
    assert.equal(adminCtx.demoAccounts.length, 0);

    // Non-DEMO company rejects demo-login with 403 DEMO_ONLY
    const nonDemoLogin = await fetch(`${baseUrl}/api/v1/mobile/emulator/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': adminUserId },
      body: JSON.stringify({ userId: empUserId, platform: 'android' }),
    });
    assert.equal(nonDemoLogin.status, 403);

    // Real mobile session on empUserId
    const empRecord = await store.getUserById(empUserId);
    assert.ok(empRecord);
    const { rawToken: mobileToken } = ctx.sessions.createMobileSession({
      user: empRecord,
      deviceId: 'real-phone-1',
      deviceName: 'Test Phone',
      platform: 'android',
      appVersion: '1.0.0',
      userAgent: 'test',
      ipAddress: '127.0.0.1',
    });

    // 2. Real punch rejects mockedLocation=true with 403
    const realMockRes = await fetch(`${baseUrl}/api/v1/mobile/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mobileToken}` },
      body: JSON.stringify({
        type: 'check-in',
        latitude: 24.7136,
        longitude: 46.6753,
        accuracy: 10,
        mockedLocation: true,
        deviceId: 'real-phone-1',
        idempotencyKey: 'd4-real-mock',
      }),
    });
    assert.equal(realMockRes.status, 403);
    const realMockJson = await realMockRes.json();
    assert.equal(realMockJson.code, 'MOCKED_LOCATION_REJECTED');

    // 3. Emulator punch accepts mockedLocation=true, tagged source='emulator', sourceLabel='Emulator (test)'
    const emuPunchRes = await fetch(`${baseUrl}/api/v1/mobile/punch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${mobileToken}`,
        'x-mobile-emulator': '1',
      },
      body: JSON.stringify({
        type: 'check-in',
        latitude: 24.7136,
        longitude: 46.6753,
        accuracy: 10,
        mockedLocation: true,
        isEmulator: true,
        deviceId: 'real-phone-1',
        idempotencyKey: 'd4-emu-in',
      }),
    });
    assert.equal(emuPunchRes.status, 201);
    const emuPunchJson = await emuPunchRes.json();
    assert.equal(emuPunchJson.source, 'emulator');
    assert.equal(emuPunchJson.sourceLabel, 'Emulator (test)');
    assert.equal(emuPunchJson.isEmulator, true);

    // 4. Stored Attendance records & daily approvals tag Emulator (test), while Attendance Report excludes it when allowEmulatorPunches=false
    const storedRecords = await store.listAttendance(nonDemoId, empUserId);
    assert.ok(
      storedRecords.some(
        (r) => r.source === 'emulator' && r.sourceLabel === 'Emulator (test)' && r.isEmulator === true,
      ),
    );

    const approvalsOffRes = await fetch(`${baseUrl}/api/v1/attendance/daily/approvals`, {
      headers: { 'x-test-user': adminUserId },
    });
    assert.equal(approvalsOffRes.status, 200);
    const approvalsOffJson = await approvalsOffRes.json();
    assert.equal(
      (approvalsOffJson.items ?? []).some((item: { isEmulator?: boolean; source?: string }) => item.isEmulator || item.source === 'emulator'),
      false,
      'Daily approvals must exclude emulator punches when allowEmulatorPunches=false',
    );

    const yearMonth = new Date().toISOString().slice(0, 7);
    const reportOffRes = await fetch(
      `${baseUrl}/api/v1/attendance/report?mode=project&yearMonth=${yearMonth}`,
      { headers: { 'x-test-user': adminUserId } },
    );
    assert.equal(reportOffRes.status, 200);
    const reportOff = await reportOffRes.json();
    const rowOff = reportOff.rows.find((r: { employeeId: string }) => r.employeeId === empId);
    assert.ok(rowOff);
    assert.equal(
      rowOff.totals.presentDays + rowOff.totals.lateDays,
      0,
      'Emulator punch must be excluded from attendance report when allowEmulatorPunches=false',
    );

    // Toggle allowEmulatorPunches=true -> report & approvals now include it
    const comp = await store.getCompanyById(nonDemoId);
    assert.ok(comp);
    await store.updateCompany({ ...comp, allowEmulatorPunches: true });

    const approvalsOnRes = await fetch(`${baseUrl}/api/v1/attendance/daily/approvals`, {
      headers: { 'x-test-user': adminUserId },
    });
    assert.equal(approvalsOnRes.status, 200);
    const approvalsOnJson = await approvalsOnRes.json();
    assert.ok(
      (approvalsOnJson.items ?? []).some(
        (item: { source?: string; sourceLabel?: string }) =>
          item.source === 'emulator' && item.sourceLabel === 'Emulator (test)',
      ),
    );

    const reportOnRes = await fetch(
      `${baseUrl}/api/v1/attendance/report?mode=project&yearMonth=${yearMonth}`,
      { headers: { 'x-test-user': adminUserId } },
    );
    assert.equal(reportOnRes.status, 200);
    const reportOn = await reportOnRes.json();
    const rowOn = reportOn.rows.find((r: { employeeId: string }) => r.employeeId === empId);
    assert.ok(rowOn);
    assert.equal(
      rowOn.totals.presentDays + rowOn.totals.lateDays,
      1,
      'Emulator punch included when allowEmulatorPunches=true',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
