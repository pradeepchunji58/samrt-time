import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { FieldCipher, hashPassword, uuidv7 } from '../crypto.ts';
import { createAppContext, seedModuleSampleData } from '../app-context.ts';
import { createModulesRouter, type RequestWithAuth } from '../routes/modules-router.ts';
import { createMobileRouter } from '../routes/mobile-router.ts';
import { createWorkSiteRouter } from '../routes/worksite-router.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import {
  MemoryStore,
  ensureDefaultAdminSeed,
  rolePermissions,
  type Role,
} from '../store.ts';

async function createR9Harness() {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 6), Buffer.alloc(32, 2));
  await ensureDefaultAdminSeed(store, cipher);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-r9-'));
  const ctx = createAppContext(() => store, cipher, {
    geofenceFilePath: path.join(tmpDir, 'geofence.json'),
  });
  ctx.fileStorage = new LocalFileStorage(tmpDir);
  await seedModuleSampleData(ctx);

  const app = express();
  app.use(express.json({ limit: '4mb' }));

  const asyncHandler = (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ): express.RequestHandler => (req, res, next) => {
    Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
  };

  const authMiddleware: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const uid = String(req.headers['x-test-user'] || '');
    const cid = String(req.headers['x-test-company'] || '');
    const role = (String(req.headers['x-test-role'] || '') || 'CompanyAdmin') as Role;
    if (!uid || !cid) {
      res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
      return;
    }
    const user = await store.getUserById(uid);
    req.principal = {
      sessionId: `sess-${uid}`,
      scope: 'workspace',
      userId: uid,
      companyId: cid,
      activeCompanyId: cid,
      email: user?.email || `${uid}@test.local`,
      fullName: user?.fullName || uid,
      role,
      permissions: rolePermissions(role),
      mustChangePassword: false,
    };
    next();
  });

  const requirePermission = (perm: string): express.RequestHandler => (req, res, next) => {
    const p = (req as RequestWithAuth).principal;
    if (!p || (!p.permissions.includes('*') && !p.permissions.includes(perm))) {
      res.status(403).json({ error: `Missing permission ${perm}`, code: 'FORBIDDEN' });
      return;
    }
    next();
  };

  app.use(
    '/api/v1',
    createWorkSiteRouter({
      ctx,
      authMiddleware,
      requireModule: () => (_req, _res, next) => next(),
      requirePermission,
      asyncHandler,
      getStore: () => store,
    }),
  );

  app.use(
    '/api/v1/mobile',
    createMobileRouter(ctx, {
      asyncHandler,
      checkCompositeLoginLimit: () => true,
      getClientMeta: () => ({ userAgent: 'test', ipAddress: '127.0.0.1' }),
    }),
  );

  app.use(
    '/api/v1',
    createModulesRouter(ctx, {
      authMiddleware,
      onboardingMiddleware: (_req, _res, next) => next(),
      optionalSessionMiddleware: (_req, _res, next) => next(),
      requirePermission,
      requireModule: () => (_req, _res, next) => next(),
      asyncHandler,
      setSessionCookie: () => undefined,
      setCsrfCookie: () => undefined,
    }),
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    store,
    ctx,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('TASK R9: Attendance Overview tiles, web coordinate-free source lock, per-project webPunchPolicy, and client/mobile static guards', async () => {
  const h = await createR9Harness();
  try {
    const company = (await h.store.listCompanies())[0];
    const sites = await h.store.listWorkSites(company.id);
    const site = sites[0];
    const employees = await h.store.listEmployees(company.id, '', '');
    const admin = employees.find((e) => e.role === 'CompanyAdmin') || employees[0];

    const empUid = uuidv7();
    const nowIso = new Date().toISOString();
    await h.store.createUser({
      id: empUid,
      companyId: company.id,
      email: 'r9-emp@demo.sa',
      employeeCode: 'R9-EMP',
      fullName: 'R9 Mobile Employee',
      role: 'Employee',
      passwordHash: hashPassword('StrongPass123!'),
      mustChangePassword: false,
      active: true,
      createdAtUtc: nowIso,
    });
    const templateEmp = employees[0];
    await h.store.createEmployee({
      id: uuidv7(),
      companyId: company.id,
      userId: empUid,
      employeeCode: 'R9-EMP',
      fullName: 'R9 Mobile Employee',
      email: 'r9-emp@demo.sa',
      role: 'Employee',
      department: 'Operations',
      workSiteId: site.id,
      nationalIdEncrypted: templateEmp.nationalIdEncrypted,
      nationalIdHash: 'r9',
      nationalIdMasked: '***',
      mobileEncrypted: templateEmp.mobileEncrypted,
      mobileHash: 'r9-mob',
      mobileMasked: '***',
      consentRecordedAtUtc: nowIso,
      consentVersion: 'v1',
      retentionUntilUtc: new Date(Date.now() + 86400_000 * 365).toISOString(),
      active: true,
      createdAtUtc: nowIso,
    });

    const hdrAdmin = { 'Content-Type': 'application/json', 'x-test-user': admin.userId, 'x-test-company': company.id, 'x-test-role': 'CompanyAdmin' };
    const hdrEmp = { 'Content-Type': 'application/json', 'x-test-user': empUid, 'x-test-company': company.id, 'x-test-role': 'Employee' };

    // 1. Overview KPI structure
    const ov1Res = await fetch(`${h.baseUrl}/api/v1/attendance/overview`, { headers: hdrAdmin });
    assert.equal(ov1Res.status, 200);
    const ov1 = (await ov1Res.json()) as any;
    assert.equal(typeof ov1.tiles.todayCheckedIn, 'number');
    assert.equal(typeof ov1.tiles.todayCheckedOut, 'number');
    assert.equal(typeof ov1.tiles.pendingRemoteReviews, 'number');
    assert.equal(typeof ov1.tiles.activeEmployees, 'number');
    assert.equal(typeof ov1.tiles.configuredSites, 'number');
    assert.equal(ov1.punchSource, 'web');

    // 2. Web punch ignores spoofed source/lat/lng and stores source='web' with no coordinates
    const webInRes = await fetch(`${h.baseUrl}/api/v1/attendance/punch`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({
        punchType: 'check_in',
        workSiteId: site.id,
        source: 'mobile',
        latitude: 24.9999,
        longitude: 46.9999,
      }),
    });
    assert.equal(webInRes.status, 201);
    const webIn = (await webInRes.json()) as any;
    assert.equal(webIn.source, 'web');
    assert.equal(webIn.punch.source, 'web');
    assert.equal(webIn.punch.latitude, undefined);
    assert.equal(webIn.punch.longitude, undefined);

    // 3. Per-project webPunchPolicy = 'require_mobile_app' blocks web punch with friendly Workspace app CTA
    const setMobileOnlyRes = await fetch(`${h.baseUrl}/api/v1/worksites/${site.id}`, {
      method: 'PATCH',
      headers: hdrAdmin,
      body: JSON.stringify({ webPunchPolicy: 'require_mobile_app' }),
    });
    assert.equal(setMobileOnlyRes.status, 200);

    const blockedWebRes = await fetch(`${h.baseUrl}/api/v1/attendance/punch`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({ punchType: 'check_out', workSiteId: site.id }),
    });
    assert.equal(blockedWebRes.status, 403);
    const blockedBody = (await blockedWebRes.json()) as any;
    assert.equal(blockedBody.error, 'Open the Workspace app to punch');
    assert.equal(blockedBody.appLink, '/mobile');

    // 4. allow_network_only: blocked CIDR rejects; matching localhost CIDR allows
    await fetch(`${h.baseUrl}/api/v1/worksites/${site.id}`, {
      method: 'PATCH',
      headers: hdrAdmin,
      body: JSON.stringify({
        webPunchPolicy: 'allow_network_only',
        allowedNetworkCidrs: ['10.99.0.0/16'],
      }),
    });
    const blockedIpRes = await fetch(`${h.baseUrl}/api/v1/attendance/punch`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({ punchType: 'check_out', workSiteId: site.id }),
    });
    assert.equal(blockedIpRes.status, 403);
    assert.equal(((await blockedIpRes.json()) as any).error, 'Open the Workspace app to punch');

    await fetch(`${h.baseUrl}/api/v1/worksites/${site.id}`, {
      method: 'PATCH',
      headers: hdrAdmin,
      body: JSON.stringify({
        webPunchPolicy: 'allow_network_only',
        allowedNetworkCidrs: ['127.0.0.0/8'],
      }),
    });
    const allowedIpRes = await fetch(`${h.baseUrl}/api/v1/attendance/punch`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({ punchType: 'check_out', workSiteId: site.id }),
    });
    assert.equal(allowedIpRes.status, 201);

    // 5. Recent punches in Overview are newest-first
    const ov2Res = await fetch(`${h.baseUrl}/api/v1/attendance/overview`, { headers: hdrAdmin });
    const ov2 = (await ov2Res.json()) as any;
    assert.ok(ov2.recentPunches.length >= 2);
    assert.ok(ov2.recentPunches[0].occurredAtUtc >= ov2.recentPunches[1].occurredAtUtc);

    // 6. Static checks for Web & Flutter location rules
    const dashboardSrc = fs.readFileSync(path.join(process.cwd(), 'src/pages/DashboardPage.tsx'), 'utf8');
    assert.equal(dashboardSrc.includes('navigator.geolocation'), false);

    const mobileHomeSrc = fs.readFileSync(path.join(process.cwd(), 'mobile/lib/screens/home_screen.dart'), 'utf8');
    assert.ok(mobileHomeSrc.includes('locationPermissionDenied'));
    assert.ok(mobileHomeSrc.includes('LocationAccuracy.best'));
    assert.ok(mobileHomeSrc.includes('getPositionStream'));
    assert.equal(mobileHomeSrc.includes('testLocationBtn'), false);
  } finally {
    await h.close();
  }
});
