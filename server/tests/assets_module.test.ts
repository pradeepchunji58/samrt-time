import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createAppContext, seedModuleSampleData } from '../app-context.ts';
import { FieldCipher, hashPassword, uuidv7 } from '../crypto.ts';
import {
  computeAssetFlags,
  computeBookValue,
  defaultAssetCategoriesSeed,
  defaultAssetConfig,
  parseCsvMatrix,
  renderAssetPattern,
  sanitizePublicAssetView,
  stripMonetaryFromAssetDto,
  type AssetRecord,
} from '../modules/assets.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import { createAssetsRouter } from '../routes/assets-router.ts';
import { createCompanyRouter } from '../routes/company-router.ts';
import {
  createModulesRouter,
  type RequestPrincipal,
  type RequestWithAuth,
} from '../routes/modules-router.ts';
import {
  ALL_DEFAULT_MODULES,
  defaultCompanyPolicies,
  ensureDefaultAdminSeed,
  MemoryStore,
  rolePermissions,
  type Company,
  type EmployeeRecord,
  type Role,
  type WorkSite,
} from '../store.ts';
import { defaultFeatureFlagsMap } from '../version.ts';

async function setupAssetsHarness() {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 4), Buffer.alloc(32, 9));
  await ensureDefaultAdminSeed(store, cipher);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-attendance-assets-test-'));
  const ctx = createAppContext(() => store, cipher, {
    geofenceFilePath: path.join(tmpDir, 'geofence.json'),
  });
  ctx.fileStorage = new LocalFileStorage(tmpDir);

  const now = new Date().toISOString();
  const policies = defaultCompanyPolicies();
  const c1Id = 'comp-a1';
  const c2Id = 'comp-a2';
  const c1: Company = {
    id: c1Id,
    name: 'Assets Alpha Ltd',
    slug: 'assets-alpha',
    code: 'ALP',
    appName: 'Alpha Workspace',
    defaultTimezone: 'Asia/Riyadh',
    defaultLanguage: policies.defaultLanguage,
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 90,
    enabledModules: [...ALL_DEFAULT_MODULES],
    departments: ['IT', 'Operations'],
    defaultShift: policies.defaultShift,
    signInPolicy: policies.signInPolicy,
    emailSettings: policies.emailSettings,
    onboardingConfig: policies.onboardingConfig,
    photoSettings: policies.photoSettings,
    attendanceWorkflow: policies.attendanceWorkflow,
    featureFlags: defaultFeatureFlagsMap(),
    createdAtUtc: now,
    updatedAtUtc: now,
  };
  const c2: Company = {
    ...c1,
    id: c2Id,
    name: 'Assets Beta Ltd',
    slug: 'assets-beta',
    code: 'BET',
  };
  await store.createCompany(c1);
  await store.createCompany(c2);

  const ws1: WorkSite = {
    id: 'ws-a1',
    companyId: c1Id,
    code: 'RUH-1',
    name: 'Riyadh HQ',
    address: 'Riyadh',
    siteType: 'office',
    timezone: 'Asia/Riyadh',
    latitude: 24.7136,
    longitude: 46.6753,
    radiusMeters: 250,
    verificationMode: 'geofence',
    shiftStartLocal: '08:30',
    shiftEndLocal: '17:00',
    active: true,
    createdAtUtc: now,
  };
  const ws2: WorkSite = {
    ...ws1,
    id: 'ws-a2',
    code: 'JED-2',
    name: 'Jeddah Camp',
  };
  await store.createWorkSite(ws1);
  await store.createWorkSite(ws2);

  await store.upsertContractor({
    id: 'con-1',
    companyId: c1Id,
    companyName: 'Gulf Tech Contractors',
    active: true,
    createdAtUtc: now,
    updatedAtUtc: now,
  });

  const makeEmp = (
    id: string,
    name: string,
    role: Role,
    workSiteId: string,
    employeeType: 'TDC' | 'Contractor' = 'TDC',
    contractorId?: string,
    assignedProjectIds?: string[],
  ): EmployeeRecord => ({
    id,
    userId: `usr-${id}`,
    companyId: c1Id,
    employeeCode: `EMP-${id}`,
    fullName: name,
    email: `${id}@alpha.local`,
    department: 'IT',
    workSiteId,
    role,
    assignedProjectIds: assignedProjectIds || [workSiteId],
    employeeType,
    contractorId,
    nationalIdEncrypted: 'enc',
    mobileEncrypted: 'enc',
    nationalIdMasked: '10***',
    mobileMasked: '05***',
    nationalIdHash: `h-${id}`,
    mobileHash: `m-${id}`,
    consentAcceptedAtUtc: undefined,
    consentRecordedAtUtc: now,
    consentVersion: 'v1.0',
    retentionUntilUtc: '2030-01-01T00:00:00Z',
    active: true,
    photoStatus: 'approved',
    createdAtUtc: now,
  } as EmployeeRecord);

  const empTdc = makeEmp('tdc-1', 'Tariq TDC', 'Employee', 'ws-a1', 'TDC');
  const empCon = makeEmp('con-staff-1', 'Samir Contractor', 'Employee', 'ws-a1', 'Contractor', 'con-1');
  const empProjectIt = makeEmp('pit-1', 'Reem ProjectIT', 'ProjectITAdmin', 'ws-a1', 'TDC', undefined, ['ws-a1']);
  await store.createEmployee(empTdc);
  await store.createEmployee(empCon);
  await store.createEmployee(empProjectIt);

  const users: Record<string, RequestPrincipal> = {
    admin: {
      sessionId: 'sess-admin',
      scope: 'workspace',
      userId: 'usr-admin',
      companyId: c1Id,
      activeCompanyId: c1Id,
      role: 'CompanyAdmin',
      fullName: 'Company Admin',
      email: 'admin@alpha.local',
      permissions: rolePermissions('CompanyAdmin'),
      assignedProjectIds: [],
      mustChangePassword: false,
    },
    auditor: {
      sessionId: 'sess-aud',
      scope: 'workspace',
      userId: 'usr-aud',
      companyId: c1Id,
      activeCompanyId: c1Id,
      role: 'Auditor',
      fullName: 'Asset Auditor',
      email: 'auditor@alpha.local',
      permissions: rolePermissions('Auditor'),
      assignedProjectIds: [],
      mustChangePassword: false,
    },
    projectIt: {
      sessionId: 'sess-pit',
      scope: 'workspace',
      userId: empProjectIt.userId,
      companyId: c1Id,
      activeCompanyId: c1Id,
      role: 'ProjectITAdmin',
      fullName: empProjectIt.fullName,
      email: empProjectIt.email,
      permissions: rolePermissions('ProjectITAdmin'),
      assignedProjectIds: ['ws-a1'],
      mustChangePassword: false,
    },
    otherTenantAdmin: {
      sessionId: 'sess-beta',
      scope: 'workspace',
      userId: 'usr-beta-admin',
      companyId: c2Id,
      activeCompanyId: c2Id,
      role: 'CompanyAdmin',
      fullName: 'Beta Admin',
      email: 'admin@beta.local',
      permissions: rolePermissions('CompanyAdmin'),
      assignedProjectIds: [],
      mustChangePassword: false,
    },
  };

  let currentActor: RequestPrincipal | undefined = users.admin;

  const app = express();
  app.use(express.json({ limit: '5mb' }));

  const optionalSessionMiddleware: express.RequestHandler = (req, _res, next) => {
    const reqAuth = req as RequestWithAuth;
    const hdr = String(req.headers['x-test-actor'] || '');
    if (hdr === 'public') {
      reqAuth.principal = undefined;
    } else if (hdr && users[hdr]) {
      reqAuth.principal = users[hdr];
    } else {
      reqAuth.principal = currentActor;
    }
    next();
  };

  const authMiddleware: express.RequestHandler = (req, res, next) => {
    const reqAuth = req as RequestWithAuth;
    const hdr = String(req.headers['x-test-actor'] || '');
    reqAuth.principal = hdr && users[hdr] ? users[hdr] : currentActor;
    if (!reqAuth.principal) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    next();
  };

  const requireModule =
    (_moduleId: string): express.RequestHandler =>
    (_req, _res, next) =>
      next();

  const requirePermission =
    (permission: string): express.RequestHandler =>
    (req, res, next) => {
      const p = (req as RequestWithAuth).principal;
      if (!p || (!p.permissions.includes('*') && !p.permissions.includes(permission))) {
        res.status(403).json({ error: `Missing permission ${permission}` });
        return;
      }
      next();
    };

  const asyncHandler =
    (fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void): express.RequestHandler =>
    (req, res, next) => {
      Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
    };

  await store.createUser({
    id: empTdc.userId,
    companyId: c1Id,
    role: 'Employee',
    fullName: empTdc.fullName,
    email: empTdc.email,
    passwordHash: await hashPassword('Pass123!'),
    active: true,
    createdAtUtc: now,
  });

  app.use(
    '/api/v1',
    createAssetsRouter({
      ctx,
      authMiddleware,
      optionalSessionMiddleware,
      requireModule,
      requirePermission,
      asyncHandler,
      getStore: () => store,
    }),
  );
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
    createModulesRouter(ctx, {
      authMiddleware,
      onboardingMiddleware: authMiddleware,
      optionalSessionMiddleware,
      requireModule,
      requirePermission,
      asyncHandler,
      setSessionCookie: () => undefined,
      setCsrfCookie: () => undefined,
    }),
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  async function apiCall(p: string, init: RequestInit & { actor?: string } = {}) {
    const { actor = 'admin', headers, ...rest } = init;
    const res = await fetch(`${baseUrl}${p}`, {
      ...rest,
      headers: {
        'Content-Type': 'application/json',
        'X-Test-Actor': actor,
        ...(headers || {}),
      },
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, data: json as Record<string, any> };
  }

  return {
    store,
    server,
    tmpDir,
    c1Id,
    c2Id,
    empTdc,
    empCon,
    apiCall,
    setActor: (actorKey: string) => {
      currentActor = users[actorKey];
    },
  };
}

test('ASSETS UNIT: pattern rendering, straight-line depreciation, missing flags, and monetary stripping', () => {
  const tag = renderAssetPattern('AST-{CAT}-{SEQ4}', { categoryKey: 'lt', seq: 7 });
  assert.equal(tag, 'AST-LT-0007');

  // 12000 purchase + 1200 additional = 13200; 10% salvage = 1320; depreciable = 11880; 12/36 months -> 13200 - 3960 = 9240
  const bv = computeBookValue({
    purchaseDate: '2025-01-01',
    purchaseValue: 12000,
    additionalCost: 1200,
    usefulLifeMonths: 36,
    salvageValuePct: 10,
    asOfDate: new Date('2026-01-01T00:00:00Z'),
  });
  assert.equal(bv, 9240);

  const cfg = defaultAssetConfig('comp-1');
  const cats = defaultAssetCategoriesSeed('comp-1');
  const uuidA = uuidv7();
  const uuidB = uuidv7();
  const catsA = defaultAssetCategoriesSeed(uuidA);
  const catsB = defaultAssetCategoriesSeed(uuidB);
  assert.notEqual(uuidA, uuidB);
  assert.notEqual(catsA[0].id, catsB[0].id);
  const asset: AssetRecord = {
    id: `ast-${uuidv7()}`,
    companyId: 'comp-1',
    tag,
    description: 'Dell Latitude',
    categoryId: cats[0].id,
    categoryKey: cats[0].key,
    categoryName: cats[0].nameEn,
    assetClass: 'Movable',
    brand: 'Dell',
    model: '7440',
    serialNumber: 'SN-1',
    oemSerialNumber: '',
    specifications: { custom: {} },
    condition: 'Good',
    status: 'In store',
    purchaseDate: '2025-01-01',
    purchaseValue: 5000,
    additionalCost: 0,
    currentBookValue: 4000,
    vendor: 'Jarir',
    invoiceNumber: '',
    oracleRef: '',
    warrantyStart: '2025-01-01',
    warrantyExpiry: '2026-12-20',
    projectId: 'ws-1',
    locationId: '',
    notes: 'Sensitive note',
    qrToken: 'tok-123',
    qrDisabled: false,
    qrScanCount: 0,
    hasCustodyHistory: false,
    createdBy: 'u1',
    createdByName: 'Admin',
    createdAtUtc: '2025-01-01T00:00:00Z',
    updatedBy: 'u1',
    updatedByName: 'Admin',
    updatedAtUtc: '2025-01-01T00:00:00Z',
  };

  const flags = computeAssetFlags(asset, cfg, cats[0], new Date('2026-12-07T00:00:00Z'));
  assert.equal(flags.missingBill, true);
  assert.equal(flags.missingOracle, true);
  assert.equal(flags.warrantyStatus, 'critical');
  assert.equal(flags.warrantyColorToken, 'red');
  assert.equal(flags.missingMandatoryDetails, true);

  const stripped = stripMonetaryFromAssetDto(
    { tag: asset.tag, purchaseValue: 5000, currentBookValue: 4000, totalCostValue: 5000 },
    false,
  );
  assert.equal(stripped.purchaseValue, undefined);
  assert.equal(stripped.currentBookValue, undefined);

  const publicView = sanitizePublicAssetView({
    asset,
    flags,
    config: cfg,
    companyName: 'Alpha',
    projectName: 'Riyadh HQ',
    viewer: { isAuthenticated: false, canViewValue: false, canViewCustodian: false, sameCompany: false },
  });
  assert.equal(publicView.tag, tag);
  assert.equal(publicView.notes, undefined);
  assert.equal(publicView.purchaseValue, undefined);
});

test('ASSETS E2E: register, value permission stripping, TDC custody guard, QR regen, project-move guard, audit cycle & contractor separation', async () => {
  const h = await setupAssetsHarness();
  try {
    // 1. Create complete asset on ws-a1 and incomplete asset on ws-a2
    const createRes = await h.apiCall('/assets', {
      method: 'POST',
      body: JSON.stringify({
        description: 'MacBook Pro 14',
        categoryKey: 'LAP',
        brand: 'Apple',
        model: 'M3 Pro',
        serialNumber: 'SN-MBP-01',
        purchaseDate: '2026-01-01',
        purchaseValue: 8500,
        invoiceNumber: 'INV-101',
        oracleRef: 'ORA-901',
        projectId: 'ws-a1',
        specifications: { processor: 'M3 Pro', ram: '18GB', storage: '512GB' },
      }),
    });
    assert.equal(createRes.status, 201);
    const macId = createRes.data.id;
    const oldQrToken = createRes.data.qrToken;

    const createJedRes = await h.apiCall('/assets', {
      method: 'POST',
      body: JSON.stringify({
        description: 'Jeddah Camp Printer',
        categoryKey: 'PRT',
        brand: 'HP',
        model: 'M404',
        projectId: 'ws-a2',
      }),
    });
    assert.equal(createJedRes.status, 201);

    // 2. ProjectITAdmin is project-scoped to ws-a1 and lacks assets:view_value
    const listScoped = await h.apiCall('/assets', { actor: 'projectIt' });
    assert.equal(listScoped.status, 200);
    assert.equal(listScoped.data.canViewValue, false);
    assert.equal(listScoped.data.items.length, 1);
    assert.equal(listScoped.data.items[0].id, macId);
    assert.equal(listScoped.data.items[0].purchaseValue, undefined);

    // 3. Cross-tenant isolation check
    const crossList = await h.apiCall('/assets', { actor: 'otherTenantAdmin' });
    assert.equal(crossList.status, 200);
    assert.equal(crossList.data.items.length, 0);

    // 4. Reject Contractor as Primary Custodian, then deploy with TDC Primary + Contractor Secondary
    const badDeploy = await h.apiCall('/assets/handover/deploy', {
      method: 'POST',
      body: JSON.stringify({
        assetIds: [macId],
        primaryEmployeeId: h.empCon.id,
        projectId: 'ws-a1',
      }),
    });
    assert.equal(badDeploy.status, 400);

    const goodDeploy = await h.apiCall('/assets/handover/deploy', {
      method: 'POST',
      body: JSON.stringify({
        assetIds: [macId],
        primaryEmployeeId: h.empTdc.id,
        secondaryEmployeeId: h.empCon.id,
        secondaryContractorId: 'con-1',
        projectId: 'ws-a1',
        accessories: 'Charger',
      }),
    });
    assert.equal(goodDeploy.status, 201);
    assert.ok(goodDeploy.data.handoverNumber);
    const custodyId = goodDeploy.data.custodies[0].id;

    // 5. Employee project-move custody guard (ask_reason -> 409 CUSTODY_REASON_REQUIRED, block -> 409 CUSTODY_BLOCKED)
    const askReasonMove = await h.apiCall(`/employees/${h.empTdc.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ workSiteId: 'ws-a2' }),
    });
    assert.equal(askReasonMove.status, 409);
    assert.equal(askReasonMove.data.code, 'CUSTODY_REASON_REQUIRED');
    assert.equal(askReasonMove.data.outstandingAssets.length, 1);

    await h.apiCall('/assets/config', {
      method: 'PUT',
      body: JSON.stringify({ projectMovePolicy: 'block' }),
    });
    const blockedMove = await h.apiCall(`/employees/${h.empTdc.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ workSiteId: 'ws-a2' }),
    });
    assert.equal(blockedMove.status, 409);
    assert.equal(blockedMove.data.code, 'CUSTODY_BLOCKED');
    assert.equal(blockedMove.data.outstandingAssets.length, 1);

    // 6. Valuation report shows separate Contractor Assets section
    const valRes = await h.apiCall('/assets/reports/valuation');
    assert.equal(valRes.status, 200);
    assert.equal(valRes.data.contractorAssets.length, 1);
    assert.equal(valRes.data.contractorAssets[0].contractorName, 'Gulf Tech Contractors');
    assert.equal(valRes.data.contractorAssets[0].liveHardwareCount, 1);

    // 7. Public QR scan + token regeneration + disable toggle
    const qrOk = await h.apiCall(`/public/assets/qr/${oldQrToken}`, { actor: 'public' });
    assert.equal(qrOk.status, 200);
    assert.equal(qrOk.data.purchaseValue, undefined);

    const regen = await h.apiCall(`/assets/${macId}/qr/regenerate`, { method: 'POST', body: '{}' });
    assert.equal(regen.status, 200);
    const newQrToken = regen.data.qrToken;
    assert.notEqual(newQrToken, oldQrToken);

    const oldScan = await h.apiCall(`/public/assets/qr/${oldQrToken}`, { actor: 'public' });
    assert.equal(oldScan.status, 404);

    // 8. Delete blocked when asset has custody history
    const delBlocked = await h.apiCall(`/assets/${macId}`, { method: 'DELETE' });
    assert.equal(delBlocked.status, 409);

    // 9. Physical Audit mark verified + cycle reset & archive
    const markRes = await h.apiCall(`/assets/audit/entries/${macId}/mark`, {
      method: 'POST',
      body: JSON.stringify({ status: 'verified', scanMethod: 'usb_scanner', verifiedCondition: 'Good' }),
    });
    assert.equal(markRes.status, 200);
    assert.equal(markRes.data.entry.status, 'verified');

    const resetRes = await h.apiCall('/assets/audit/cycles/reset', {
      method: 'POST',
      body: JSON.stringify({ cadence: '1_month', name: 'Cycle Q2' }),
    });
    assert.equal(resetRes.status, 201);
    assert.equal(resetRes.data.archivedCycle.status, 'archived');
    assert.equal(resetRes.data.activeCycle.status, 'active');

    // Return asset and verify employee can now move project cleanly
    const retRes = await h.apiCall(`/assets/handover/${custodyId}/return`, {
      method: 'POST',
      body: JSON.stringify({ targetStatus: 'In store', returnCondition: 'Good' }),
    });
    assert.equal(retRes.status, 200);

    const allowedMove = await h.apiCall(`/employees/${h.empTdc.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ workSiteId: 'ws-a2' }),
    });
    assert.equal(allowedMove.status, 200);
  } finally {
    h.server.close();
    fs.rmSync(h.tmpDir, { recursive: true, force: true });
  }
});

test('ASSETS TDC RAK SEED: imports RAK project, contractors, user/employee profiles, 106 assets, and TDC+Contractor custodies idempotently', async () => {
  const cipher = new FieldCipher(Buffer.alloc(32, 4), Buffer.alloc(32, 9));
  const store = new MemoryStore();
  await ensureDefaultAdminSeed(store, cipher);
  const ctx = createAppContext(() => store, cipher);

  await seedModuleSampleData(ctx);
  // Idempotent second run must not duplicate anything
  await seedModuleSampleData(ctx);

  const tdc = await store.findCompanyByCode('TDC');
  assert.ok(tdc);
  const sites = await store.listWorkSites(tdc.id);
  const rak = sites.find((s) => s.code === 'RAK-01' && s.name === 'RAK Project');
  assert.ok(rak, 'RAK Project work site should exist under TDC');

  const contractors = await store.listContractors(tdc.id);
  assert.ok(contractors.length >= 7);
  assert.ok(contractors.some((c) => c.companyName === 'Saudi Reliance'));
  assert.ok(contractors.some((c) => c.companyName === 'Fahad Company'));

  const emps = await store.listEmployees(tdc.id, '', '');
  assert.ok(emps.length >= 150, `Expected >=150 TDC/contractor employees, got ${emps.length}`);
  const pardeepEmp = emps.find((e) => e.employeeCode === '32892');
  assert.ok(pardeepEmp);
  assert.equal(pardeepEmp.employeeType, 'Contractor');
  assert.equal(pardeepEmp.workSiteId, rak.id);

  // Conveyed usernames/employee IDs also have User profiles able to authenticate under TDC
  const authPm = await ctx.authProvider.authenticate({ companyCode: 'TDC', identifier: '548822', password: 'TdcUser@123' });
  assert.equal(authPm.ok, true);
  assert.equal(authPm.user?.role, 'ProjectManager');

  const authIt = await ctx.authProvider.authenticate({ companyCode: 'TDC', identifier: '32892', password: 'TdcUser@123' });
  assert.equal(authIt.ok, true);
  assert.equal(authIt.user?.employeeCode, '32892');

  const assets = await store.listAssets(tdc.id);
  assert.equal(assets.length, 106);
  const rak1 = assets.find((a) => a.tag === 'TDC-RAK00001');
  assert.ok(rak1);
  assert.equal(rak1.projectId, rak.id);
  assert.equal(rak1.purchaseValue, 4100);
  assert.equal(rak1.serialNumber, '10YMS04');

  const rak33 = assets.find((a) => a.tag === 'TDC-RAK00033');
  assert.ok(rak33);
  const custodies = await store.listAssetCustodies(tdc.id, rak33.id);
  assert.equal(custodies.length, 1);
  assert.equal(custodies[0].primaryEmployeeType, 'TDC');
  assert.equal(custodies[0].primaryEmployeeCode, '306786');
  assert.equal(custodies[0].secondaryEmployeeType, 'Contractor');
  assert.equal(custodies[0].secondaryEmployeeCode, '32892');
  assert.equal(custodies[0].secondaryContractorName, 'Saudi Reliance');

  // Verify TSV matrix support in parseCsvMatrix
  const tsv = parseCsvMatrix('tag\tdescription\tcategoryKey\nTDC-X1\tLaptop Test\tLAP');
  assert.equal(tsv.length, 2);
  assert.equal(tsv[1][0], 'TDC-X1');
});

