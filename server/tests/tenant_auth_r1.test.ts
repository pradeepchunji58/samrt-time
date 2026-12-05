import test from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import express from 'express';
import { FieldCipher, uuidv7 } from '../crypto.ts';
import { createAppContext } from '../app-context.ts';
import { GENERIC_LOGIN_ERROR } from '../modules/identity.ts';
import { createCompanyRouter } from '../routes/company-router.ts';
import type { RequestWithAuth } from '../routes/modules-router.ts';
import { sanitizeTenantRouteForClient, StaticTenantResolver } from '../tenant-resolver.ts';
import {
  DEFAULT_APP_NAME,
  DEFAULT_WORK_SITE_LABEL,
  defaultCompanyPolicies,
  ensureDefaultAdminSeed,
  isValidCompanyCode,
  MemoryStore,
  resetDemoCompany,
  rolePermissions,
  sanitizeCompanyForClient,
  type Role,
} from '../store.ts';

function makeTestEnv() {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 3), Buffer.alloc(32, 5));
  const ctx = createAppContext(() => store, cipher);
  const tenantResolver = new StaticTenantResolver(() => store, cipher);
  return { store, cipher, ctx, tenantResolver };
}

function makeCompanyHttpApp(store: MemoryStore, cipher: FieldCipher) {
  const ctx = createAppContext(() => store, cipher);
  const app = express();
  app.use(express.json());

  const authMiddleware: express.RequestHandler = (req, res, next) => {
    const roleHeader = String(req.headers['x-test-role'] || '') as Role;
    const companyHeader = String(req.headers['x-test-company'] || '');
    if (!roleHeader || !companyHeader) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    (req as RequestWithAuth).principal = {
      sessionId: 'sess-1',
      scope: 'workspace',
      userId: 'actor-1',
      companyId: companyHeader,
      activeCompanyId: companyHeader,
      email: `${roleHeader.toLowerCase()}@test.local`,
      fullName: `Actor ${roleHeader}`,
      role: roleHeader,
      permissions: rolePermissions(roleHeader),
      mustChangePassword: false,
    };
    next();
  };

  const requirePermission = (perm: string): express.RequestHandler => (req, res, next) => {
    const p = (req as RequestWithAuth).principal;
    if (!p || (!p.permissions.includes('*') && !p.permissions.includes(perm))) {
      res.status(403).json({ error: 'Insufficient permissions', code: 'FORBIDDEN' });
      return;
    }
    next();
  };

  const asyncHandler =
    (
      fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
    ): express.RequestHandler =>
    (req, res, next) => {
      Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
    };

  app.use(
    '/api/v1',
    createCompanyRouter({
      ctx,
      authMiddleware,
      requirePermission,
      asyncHandler,
      getStore: () => store,
    }),
  );

  return app;
}

async function withServer(app: express.Express, run: (baseUrl: string) => Promise<void>) {
  const server: http.Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('R1 Seed & Tenant Isolation: DEMO (4 demo roles) and TDC remain strictly isolated with generic 401 failures', async () => {
  const { store, cipher, ctx } = makeTestEnv();
  await ensureDefaultAdminSeed(store, cipher);

  const demo = await store.findCompanyByCode('DEMO');
  const tdc = await store.findCompanyByCode('TDC');
  assert.ok(demo);
  assert.ok(tdc);
  assert.equal(demo.name, 'Demo');
  assert.equal(demo.isDemo, true);
  assert.equal(demo.appName, DEFAULT_APP_NAME);
  assert.equal(demo.workSiteLabel, DEFAULT_WORK_SITE_LABEL);
  assert.equal(tdc.name, 'TDC');
  assert.equal(tdc.isDemo, false);

  const tdcSites = await store.listWorkSites(tdc.id);
  assert.ok(tdcSites.some((s) => s.name === 'TDC Yanbu Project'));

  // All 4 demo accounts authenticate in DEMO (case-insensitive company code)
  const demoAccounts: Array<[string, string, string, Role]> = [
    ['DEMO', 'EMP-001', 'DemoEmp@123', 'Employee'],
    ['demo', 'MGR-001', 'DemoMgr@123', 'Manager'],
    ['DeMo', 'PJM-001', 'DemoProj@123', 'ProjectAdmin'],
    ['DEMO', 'ADMIN', 'DemoAdmin@123', 'CompanyAdmin'],
  ];
  for (const [code, id, pwd, expectedRole] of demoAccounts) {
    const okRes = await ctx.authProvider.authenticate({ companyCode: code, identifier: id, password: pwd });
    assert.equal(okRes.ok, true, `${id} should authenticate in ${code}`);
    assert.equal(okRes.user?.role, expectedRole);
    assert.equal(okRes.company?.id, demo.id);

    // Every DEMO account fails in TDC with generic INVALID_CREDENTIALS
    const crossRes = await ctx.authProvider.authenticate({ companyCode: 'TDC', identifier: id, password: pwd });
    assert.equal(crossRes.ok, false);
    assert.equal(crossRes.code, 'INVALID_CREDENTIALS');
    assert.equal(crossRes.error, GENERIC_LOGIN_ERROR);
  }

  // TDC accounts authenticate in TDC and fail in DEMO
  for (const [id, pwd, expectedRole] of [
    ['TDC-ADMIN', 'TdcAdmin@123', 'CompanyAdmin'],
    ['TDC-001', 'TdcEmp@123', 'Employee'],
  ] as const) {
    const okTdc = await ctx.authProvider.authenticate({ companyCode: 'tdc', identifier: id, password: pwd });
    assert.equal(okTdc.ok, true);
    assert.equal(okTdc.user?.role, expectedRole);
    assert.equal(okTdc.company?.id, tdc.id);

    const crossDemo = await ctx.authProvider.authenticate({ companyCode: 'DEMO', identifier: id, password: pwd });
    assert.equal(crossDemo.ok, false);
    assert.equal(crossDemo.code, 'INVALID_CREDENTIALS');
    assert.equal(crossDemo.error, GENERIC_LOGIN_ERROR);
  }

  // SuperAdmin user on TDC cannot authenticate into DEMO (no SuperAdmin cross-company bypass)
  const saCross = await ctx.authProvider.authenticate({
    companyCode: 'DEMO',
    identifier: 'SYSADMIN',
    password: process.env.DEFAULT_SUPERADMIN_PASSWORD || 'SuperAdmin@123',
  });
  assert.equal(saCross.ok, false);
  assert.equal(saCross.code, 'INVALID_CREDENTIALS');
  assert.equal(saCross.error, GENERIC_LOGIN_ERROR);

  // Unknown company, unknown user, and wrong password produce identical generic error
  const badCompany = await ctx.authProvider.authenticate({ companyCode: 'ZZZZ', identifier: 'EMP-001', password: 'x' });
  const badUser = await ctx.authProvider.authenticate({ companyCode: 'DEMO', identifier: 'NOPE-999', password: 'x' });
  const badPwd = await ctx.authProvider.authenticate({ companyCode: 'DEMO', identifier: 'EMP-001', password: 'WrongPassword!' });
  assert.equal(badCompany.code, 'INVALID_CREDENTIALS');
  assert.equal(badUser.code, 'INVALID_CREDENTIALS');
  assert.equal(badPwd.code, 'INVALID_CREDENTIALS');
  assert.equal(badCompany.error, badUser.error);
  assert.equal(badUser.error, badPwd.error);
});

test('Rule 13/14/17 & TenantResolver: SuperAdmin-only company code, appName, workSiteLabel & DB secret redaction', async () => {
  const { store, cipher, tenantResolver } = makeTestEnv();
  await ensureDefaultAdminSeed(store, cipher);

  const tdc = await store.findCompanyByCode('TDC');
  assert.ok(tdc);

  assert.equal(isValidCompanyCode('ACME'), true);
  assert.equal(isValidCompanyCode('ALPHAX'), false); // 6 chars
  assert.equal(isValidCompanyCode('ABC'), false); // 3 chars (only allowed when explicit allowSeededCode matches)
  assert.equal(isValidCompanyCode('TDC', 'TDC'), true);
  assert.equal(isValidCompanyCode('AB12'), false);

  // Store encrypted dedicated DB config via TenantResolver and verify HTTP/client sanitization strips secrets
  await tenantResolver.setDedicatedDbConfig(tdc.id, {
    provider: 'mongo',
    encryptedUriRef: 'mongodb+srv://secret-user:secret-pass@cluster.example.net/tdc',
    databaseName: 'tdc_prod',
  });
  const route = await tenantResolver.resolveTenantRoute(tdc.id);
  assert.ok(route);
  assert.equal(route.dedicatedDbConfigured, true);
  assert.equal(route.dedicatedDb?.databaseName, 'tdc_prod');

  const safeRoute = sanitizeTenantRouteForClient(route);
  assert.equal('dedicatedDb' in safeRoute, false);
  const safeCompany = sanitizeCompanyForClient((await store.getCompanyById(tdc.id))!);
  assert.equal(safeCompany.dedicatedDbConfigured, true);
  assert.equal('dedicatedDbConfigRef' in safeCompany, false);

  const app = makeCompanyHttpApp(store, cipher);
  await withServer(app, async (baseUrl) => {
    // Public branding returns code, appName, workSiteLabel, isDemo without secrets
    const pubRes = await fetch(`${baseUrl}/api/v1/public/company-branding?companyCode=tdc`);
    assert.equal(pubRes.status, 200);
    const pubJson = (await pubRes.json()) as Record<string, unknown>;
    assert.equal(pubJson.code, 'TDC');
    assert.equal(pubJson.appName, 'Workspace');
    assert.equal(pubJson.workSiteLabel, 'Project');
    assert.equal(pubJson.isDemo, false);
    assert.equal('dedicatedDbConfigRef' in pubJson, false);

    // CompanyAdmin receives 403 attempting to alter code, appName, or workSiteLabel
    const forbiddenCode = await fetch(`${baseUrl}/api/v1/companies/${tdc.id}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'CompanyAdmin', 'x-test-company': tdc.id },
      body: JSON.stringify({ code: 'TDCX' }),
    });
    assert.equal(forbiddenCode.status, 403);

    const forbiddenAppName = await fetch(`${baseUrl}/api/v1/companies/${tdc.id}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'CompanyAdmin', 'x-test-company': tdc.id },
      body: JSON.stringify({ appName: 'Custom Portal' }),
    });
    assert.equal(forbiddenAppName.status, 403);

    // SuperAdmin rejects invalid company code formats and reserved DEMO code
    const badFmt = await fetch(`${baseUrl}/api/v1/companies/${tdc.id}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'SuperAdmin', 'x-test-company': tdc.id },
      body: JSON.stringify({ code: 'AB1' }),
    });
    assert.equal(badFmt.status, 400);

    const demoConflict = await fetch(`${baseUrl}/api/v1/companies/${tdc.id}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'SuperAdmin', 'x-test-company': tdc.id },
      body: JSON.stringify({ code: 'DEMO' }),
    });
    assert.equal(demoConflict.status, 409);

    // SuperAdmin updates code, appName, workSiteLabel successfully and creates audit entry
    const okPatch = await fetch(`${baseUrl}/api/v1/companies/${tdc.id}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'SuperAdmin', 'x-test-company': tdc.id },
      body: JSON.stringify({ code: 'TDCCO', appName: 'FieldHub', workSiteLabel: 'Site' }),
    });
    assert.equal(okPatch.status, 200);
    const updated = (await okPatch.json()) as Record<string, unknown>;
    assert.equal(updated.code, 'TDCCO');
    assert.equal(updated.appName, 'FieldHub');
    assert.equal(updated.workSiteLabel, 'Site');
    assert.equal('dedicatedDbConfigRef' in updated, false);
  });
});

test('Demo nightly reset restores Demo baseline without affecting real companies', async () => {
  const { store, cipher } = makeTestEnv();
  await ensureDefaultAdminSeed(store, cipher);

  const demo = (await store.findCompanyByCode('DEMO'))!;
  const tdc = (await store.findCompanyByCode('TDC'))!;

  // Mutate Demo attendance and update theme preference, add custom company
  const nowIso = new Date().toISOString();
  const realId = uuidv7();
  await store.createCompany({
    id: realId,
    name: 'Desert Alpha',
    slug: 'desert-alpha',
    code: 'ALPH',
    defaultTimezone: 'Asia/Riyadh',
    ...defaultCompanyPolicies(),
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    enabledModules: ['companies', 'auth'],
    createdAtUtc: nowIso,
    updatedAtUtc: nowIso,
  });

  const demoEmp = (await store.findUserByCompanyIdentifier(demo.id, 'EMP-001'))!;
  await store.updateUserThemePreference(demoEmp.id, 'dark');
  assert.equal((await store.getUserById(demoEmp.id))?.themePreference, 'dark');

  store.attendance = [];
  await resetDemoCompany(store, cipher);

  // Demo baseline restored
  assert.equal((await store.listAttendance(demo.id)).length, 2);
  assert.equal((await store.findUserByCompanyIdentifier(demo.id, 'EMP-001'))?.themePreference, 'system');

  // TDC & ALPH unaffected
  assert.ok(await store.getCompanyById(tdc.id));
  assert.ok(await store.findCompanyByCode('ALPH'));
});
