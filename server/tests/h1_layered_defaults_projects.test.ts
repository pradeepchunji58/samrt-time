import test from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import express from 'express';
import { FieldCipher, uuidv7 } from '../crypto.ts';
import { createAppContext } from '../app-context.ts';
import { getVisibleTeamUserIds } from '../modules/identity.ts';
import { H1_DEFAULTS_AND_PROJECTS_MIGRATION_1_5_0 } from '../modules/migrations.ts';
import { resolveEffectiveRbac } from '../modules/rbac.ts';
import { createAssetsRouter } from '../routes/assets-router.ts';
import { createCompanyRouter } from '../routes/company-router.ts';
import type { RequestWithAuth } from '../routes/modules-router.ts';
import {
  authorizeMenuRoute,
  ensureDefaultAdminSeed,
  MemoryStore,
  REGISTERED_MODULES,
  rolePermissions,
  type Role,
  type WorkSite,
} from '../store.ts';

function makeTestEnv() {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 3), Buffer.alloc(32, 5));
  const ctx = createAppContext(() => store, cipher);
  return { store, cipher, ctx };
}

function makeRouterApp(store: MemoryStore, cipher: FieldCipher) {
  const ctx = createAppContext(() => store, cipher);
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  const authMiddleware: express.RequestHandler = (req, res, next) => {
    const roleHeader = String(req.headers['x-test-role'] || '') as Role;
    const companyHeader = String(req.headers['x-test-company'] || '');
    const userIdHeader = String(req.headers['x-test-userid'] || 'actor-h1');
    if (!roleHeader || !companyHeader) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    (req as RequestWithAuth).principal = {
      sessionId: 'sess-h1',
      scope: 'workspace',
      userId: userIdHeader,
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

  const optionalSessionMiddleware: express.RequestHandler = (_req, _res, next) => next();

  const requirePermission = (perm: string): express.RequestHandler => (req, res, next) => {
    const p = (req as RequestWithAuth).principal;
    if (!p || (!p.permissions.includes('*') && !p.permissions.includes(perm))) {
      res.status(403).json({ error: 'Insufficient permissions', code: 'FORBIDDEN' });
      return;
    }
    next();
  };

  const requireModule = (_moduleId: string): express.RequestHandler => (_req, _res, next) => next();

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

  app.use(
    '/api/v1',
    createAssetsRouter({
      ctx,
      authMiddleware,
      optionalSessionMiddleware,
      requirePermission,
      requireModule,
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

test('TASK H1.1: TDC starts with name "TDC Head Office", zero projects, no Yanbu, and DEMO has sample projects', async () => {
  const { store, cipher } = makeTestEnv();
  await ensureDefaultAdminSeed(store, cipher);

  const tdc = await store.findCompanyByCode('TDC');
  assert.ok(tdc);
  assert.equal(tdc.name, 'TDC Head Office');
  assert.ok(!tdc.address?.toLowerCase().includes('yanbu'));

  const tdcSites = await store.listWorkSites(tdc.id);
  assert.equal(tdcSites.length, 0);

  const tdcEmployees = await store.listEmployees(tdc.id, '', '');
  assert.ok(tdcEmployees.length >= 2);
  for (const emp of tdcEmployees) {
    assert.equal(emp.workSiteId, '');
  }

  const demo = await store.findCompanyByCode('DEMO');
  assert.ok(demo);
  const demoSites = await store.listWorkSites(demo.id);
  assert.ok(demoSites.length >= 1);
  assert.ok(demoSites.every((s) => s.isSample === true));
});

test('TASK H1.2: Migration 0009 renames unedited default TDC names cleanly, keeps custom names, and deletes YNB-01 only if unreferenced', async () => {
  const { store, cipher } = makeTestEnv();
  await ensureDefaultAdminSeed(store, cipher);

  const tdc = await store.findCompanyByCode('TDC');
  assert.ok(tdc);

  // Case A: Simulate legacy unedited TDC record + unreferenced YNB-01 site
  await store.importCollectionRecords(
    'companies',
    [
      {
        ...tdc,
        name: 'TDC',
        address: 'Royal Commission Area, Yanbu, Saudi Arabia',
      },
    ],
    { mode: 'merge' },
  );

  const legacySite: WorkSite = {
    id: uuidv7(),
    companyId: tdc.id,
    code: 'YNB-01',
    name: 'TDC Yanbu Project',
    nameAr: 'مشروع ينبع',
    department: 'Field Operations',
    siteType: 'office',
    address: 'Yanbu',
    timezone: 'Asia/Riyadh',
    latitude: 24.0895,
    longitude: 38.0618,
    radiusMeters: 250,
    verificationMode: 'geofence',
    shiftStartLocal: '08:00',
    shiftEndLocal: '17:00',
    active: true,
    webPunchPolicy: 'allow',
    createdAtUtc: new Date().toISOString(),
  };
  await store.createWorkSite(legacySite);

  const dryA = await H1_DEFAULTS_AND_PROJECTS_MIGRATION_1_5_0.dryRun!({
    store,
  });
  assert.ok(dryA.affectedCount >= 2);

  await H1_DEFAULTS_AND_PROJECTS_MIGRATION_1_5_0.up({
    store,
    batchSize: 100,
  });

  const migratedTdc = await store.getCompanyById(tdc.id);
  assert.equal(migratedTdc?.name, 'TDC Head Office');
  assert.equal(migratedTdc?.address, 'Olaya District, Riyadh, Saudi Arabia');
  const remainingSitesA = await store.listWorkSites(tdc.id);
  assert.equal(remainingSitesA.some((s) => s.id === legacySite.id), false);

  // Case B: Custom company name & referenced YNB-01 must NOT be modified/deleted
  await store.importCollectionRecords(
    'companies',
    [{ ...migratedTdc!, name: 'Custom Horizon Engineering' }],
    { mode: 'merge' },
  );
  const referencedSite: WorkSite = {
    id: uuidv7(),
    companyId: tdc.id,
    code: 'YNB-01',
    name: 'TDC Yanbu Project',
    nameAr: 'مشروع ينبع',
    department: 'Field Operations',
    siteType: 'office',
    address: 'Yanbu',
    timezone: 'Asia/Riyadh',
    latitude: 24.0895,
    longitude: 38.0618,
    radiusMeters: 250,
    verificationMode: 'geofence',
    shiftStartLocal: '08:00',
    shiftEndLocal: '17:00',
    active: true,
    webPunchPolicy: 'allow',
    createdAtUtc: new Date().toISOString(),
  };
  await store.createWorkSite(referencedSite);

  const nowIso = new Date().toISOString();
  await store.upsertAsset({
    id: uuidv7(),
    companyId: tdc.id,
    tag: 'AST-REF-001',
    description: 'Survey Rover',
    categoryId: 'cat-it',
    categoryKey: 'it',
    categoryName: 'IT',
    assetClass: 'Movable',
    brand: 'Trimble',
    model: 'R12',
    serialNumber: 'SN-REF-01',
    oemSerialNumber: '',
    specifications: { custom: {} },
    condition: 'Good',
    status: 'In store',
    purchaseDate: '2026-01-01',
    purchaseValue: 12000,
    additionalCost: 0,
    currentBookValue: 12000,
    vendor: '',
    invoiceNumber: '',
    oracleRef: '',
    warrantyStart: '',
    warrantyExpiry: '',
    projectId: referencedSite.id,
    locationId: '',
    notes: '',
    qrToken: 'qr-ref-1',
    qrDisabled: false,
    qrScanCount: 0,
    hasCustodyHistory: false,
    createdBy: 'seed',
    createdByName: 'Seed',
    createdAtUtc: nowIso,
    updatedBy: 'seed',
    updatedByName: 'Seed',
    updatedAtUtc: nowIso,
  });

  await H1_DEFAULTS_AND_PROJECTS_MIGRATION_1_5_0.up({
    store,
    batchSize: 100,
  });

  const customCompanyAfter = await store.getCompanyById(tdc.id);
  assert.equal(customCompanyAfter?.name, 'Custom Horizon Engineering');
  const sitesAfterB = await store.listWorkSites(tdc.id);
  assert.equal(sitesAfterB.some((s) => s.id === referencedSite.id), true);
});

test('TASK H1.3: Project-free workflows (employee, asset, and handover deploy work with zero projects)', async () => {
  const { store, cipher } = makeTestEnv();
  await ensureDefaultAdminSeed(store, cipher);
  const tdc = await store.findCompanyByCode('TDC');
  assert.ok(tdc);

  const tdcEmployees = await store.listEmployees(tdc.id, '', '');
  const assignee = tdcEmployees[0];
  assert.ok(assignee);

  const app = makeRouterApp(store, cipher);
  await withServer(app, async (baseUrl) => {
    // 1. Create asset without projectId
    const createRes = await fetch(`${baseUrl}/api/v1/assets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'CompanyAdmin',
        'x-test-company': tdc.id,
      },
      body: JSON.stringify({
        description: 'Dell Latitude 7450',
        categoryKey: 'LAP',
        assetClass: 'Movable',
        brand: 'Dell',
        model: 'Latitude 7450',
        serialNumber: 'SN-LAT-7450-H1',
        purchaseDate: '2026-01-15',
        purchaseValue: 5200,
        invoiceNumber: 'INV-H1-001',
        oracleRef: 'ORA-H1-001',
        specifications: {
          processor: 'Intel Core Ultra 7',
          ram: '32GB',
          storage: '1TB NVMe',
          os: 'Windows 11 Pro',
          custom: {},
        },
        condition: 'Good',
        status: 'In store',
        projectId: '',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdAsset = (await createRes.json()) as { id: string; projectId: string; projectName: string };
    assert.equal(createdAsset.projectId, '');

    // 2. Deploy handover without projectId
    const deployRes = await fetch(`${baseUrl}/api/v1/assets/handover/deploy`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'CompanyAdmin',
        'x-test-company': tdc.id,
      },
      body: JSON.stringify({
        primaryEmployeeId: assignee.id,
        assetIds: [createdAsset.id],
        projectId: '',
        note: 'Direct HQ laptop issue',
      }),
    });
    assert.equal(deployRes.status, 201);
    const deployed = (await deployRes.json()) as { handoverNumber: string; custodies: Array<{ projectId: string; primaryEmployeeId: string }> };
    assert.ok(deployed.handoverNumber);
    assert.equal(deployed.custodies.length, 1);
    assert.equal(deployed.custodies[0].projectId, '');
    assert.equal(deployed.custodies[0].primaryEmployeeId, assignee.id);
  });
});

test('TASK H1.4: Role dataScope & sensitiveData persistence and department filtering', async () => {
  const { store, cipher } = makeTestEnv();
  await ensureDefaultAdminSeed(store, cipher);
  const tdc = await store.findCompanyByCode('TDC');
  assert.ok(tdc);

  const app = makeRouterApp(store, cipher);
  await withServer(app, async (baseUrl) => {
    const getRes = await fetch(`${baseUrl}/api/v1/company/roles-permissions`, {
      headers: {
        'x-test-role': 'CompanyAdmin',
        'x-test-company': tdc.id,
      },
    });
    assert.equal(getRes.status, 200);
    const getJson = (await getRes.json()) as {
      roles: Array<{ id: string; key: string }>;
      departments: string[];
    };
    assert.ok(Array.isArray(getJson.departments));

    const mgrRole = getJson.roles.find((r) => r.key === 'HR');
    assert.ok(mgrRole);

    const putRes = await fetch(`${baseUrl}/api/v1/company/roles/${mgrRole.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'CompanyAdmin',
        'x-test-company': tdc.id,
      },
      body: JSON.stringify({
        projectScope: 'assigned',
        dataScope: {
          projectScope: 'assigned',
          departmentScope: 'specific',
          allowedDepartments: ['Operations', 'Engineering'],
        },
        sensitiveData: {
          salaryPayroll: false,
          nationalId: true,
          contactInfo: true,
          gpsLocation: false,
          confidentialDocs: false,
        },
      }),
    });
    assert.equal(putRes.status, 200);
    const updatedRole = (await putRes.json()) as {
      dataScope: { projectScope: string; departmentScope: string; allowedDepartments: string[] };
      sensitiveData: { salaryPayroll: boolean; nationalId: boolean; contactInfo: boolean; gpsLocation: boolean };
    };
    assert.equal(updatedRole.dataScope.departmentScope, 'specific');
    assert.deepEqual(updatedRole.dataScope.allowedDepartments, ['Operations', 'Engineering']);
    assert.equal(updatedRole.sensitiveData.salaryPayroll, false);
    assert.equal(updatedRole.sensitiveData.nationalId, true);
    assert.equal(updatedRole.sensitiveData.contactInfo, true);
    assert.equal(updatedRole.sensitiveData.gpsLocation, false);

    // Check effective RBAC & team department filtering
    const rolesAfter = await store.listCompanyRoles(tdc.id);
    const matrix = await store.getCompanyPermissionMatrix(tdc.id);
    const eff = resolveEffectiveRbac({
      principalRole: 'HR',
      companyRoles: rolesAfter,
      matrix,
      modules: REGISTERED_MODULES,
    });
    assert.equal(eff.departmentScope, 'specific');
    assert.deepEqual(eff.allowedDepartments, ['Operations', 'Engineering']);
    assert.equal(eff.viewSensitiveId, true);
    assert.equal(eff.unmaskPhone, true);
    assert.equal(eff.permissions.includes('payroll:view_salary'), false);

    const visible = getVisibleTeamUserIds(
      {
        userId: 'hr-actor',
        role: 'HR',
        departmentScope: eff.departmentScope,
        allowedDepartments: eff.allowedDepartments,
      },
      [
        {
          id: 'e1',
          companyId: tdc.id,
          userId: 'u-ops',
          fullName: 'Ops User',
          email: 'ops@tdc.local',
          role: 'Employee',
          department: 'Operations',
          workSiteId: '',
          nationalIdEncrypted: 'enc',
          nationalIdHash: 'h1',
          nationalIdMasked: '1***1',
          mobileEncrypted: 'enc',
          mobileHash: 'm1',
          mobileMasked: '+966***1',
          consentVersion: 'v1',
          consentRecordedAtUtc: new Date().toISOString(),
          retentionUntilUtc: new Date(Date.now() + 86400000).toISOString(),
          active: true,
          createdAtUtc: new Date().toISOString(),
        },
        {
          id: 'e2',
          companyId: tdc.id,
          userId: 'u-fin',
          fullName: 'Finance User',
          email: 'fin@tdc.local',
          role: 'Employee',
          department: 'Finance',
          workSiteId: '',
          nationalIdEncrypted: 'enc',
          nationalIdHash: 'h2',
          nationalIdMasked: '1***2',
          mobileEncrypted: 'enc',
          mobileHash: 'm2',
          mobileMasked: '+966***2',
          consentVersion: 'v1',
          consentRecordedAtUtc: new Date().toISOString(),
          retentionUntilUtc: new Date(Date.now() + 86400000).toISOString(),
          active: true,
          createdAtUtc: new Date().toISOString(),
        },
      ],
    );
    assert.ok(visible);
    assert.equal(visible.has('u-ops'), true);
    assert.equal(visible.has('u-fin'), false);
  });
});

test('TASK H1.5: Layered subpaths remain authorized for valid tenant principals', async () => {
  const { store, cipher } = makeTestEnv();
  await ensureDefaultAdminSeed(store, cipher);
  const company = await store.findCompanyByCode('TDC');
  assert.ok(company);

  for (const subpath of [
    '/settings/company-profile/general',
    '/settings/company-profile/email',
    '/settings/roles-access/matrix',
    '/settings/roles-access/scope',
    '/assets/handover/deploy',
    '/assets/handover/custody',
  ]) {
    const authRes = authorizeMenuRoute({
      rawPath: subpath,
      role: 'CompanyAdmin',
      permissions: rolePermissions('CompanyAdmin'),
      company,
    });
    assert.equal(authRes.allowed, true, `Expected layered subpath ${subpath} to be authorized`);
  }
});
