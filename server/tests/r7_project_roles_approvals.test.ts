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
import { createCompanyRouter } from '../routes/company-router.ts';
import { createWorkSiteRouter } from '../routes/worksite-router.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import {
  MemoryStore,
  ensureDefaultAdminSeed,
  rolePermissions,
  type Role,
} from '../store.ts';

async function createR7Harness() {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 4), Buffer.alloc(32, 9));
  await ensureDefaultAdminSeed(store, cipher);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-r7-'));
  const ctx = createAppContext(() => store, cipher, {
    geofenceFilePath: path.join(tmpDir, 'geofence.json'),
  });
  ctx.fileStorage = new LocalFileStorage(tmpDir);
  await seedModuleSampleData(ctx);

  const app = express();
  app.use(express.json({ limit: '6mb' }));

  const asyncHandler = (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ): express.RequestHandler => (req, res, next) => {
    Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
  };

  const authMiddleware: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const uid = String(req.headers['x-test-user'] || '');
    const cid = String(req.headers['x-test-company'] || '');
    if (!uid || !cid) {
      res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
      return;
    }
    const user = await store.getUserById(uid);
    const allEmps = await store.listEmployees(cid, '', '');
    const emp = allEmps.find((e) => e.userId === uid);
    const role = (user?.role || String(req.headers['x-test-role'] || 'Employee')) as Role;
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
      assignedProjectIds: emp?.assignedProjectIds ?? user?.assignedProjectIds,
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

  const requireModule = () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next();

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
    createWorkSiteRouter({
      ctx,
      authMiddleware,
      requireModule,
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
      requireModule,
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
    cipher,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('TASK R7: project-scoped visibility enforcement, 1/2-stage daily approvals, payroll locks, reasoned corrections, and outside-zone field activity workflow', { timeout: 15000 }, async () => {
  const h = await createR7Harness();
  try {
    const company = (await h.store.listCompanies())[0];
    const sites = await h.store.listWorkSites(company.id);
    const projA = sites[0];
    let projB = sites[1];
    if (!projB) {
      projB = {
        ...projA,
        id: uuidv7(),
        code: 'PROJ-B',
        name: 'Project Bravo Site',
        latitude: 21.5433,
        longitude: 39.1728,
      };
      await h.store.createWorkSite(projB);
    }

    // Replace seeded office zones on ProjA with a strict require_reason_and_approval zone for Field Activity tests
    h.ctx.geofence.deleteZonesForWorkSite(company.id, projA.id);
    h.ctx.geofence.createZone({
      companyId: company.id,
      workSiteId: projA.id,
      name: 'ProjA Strict Gate',
      shape: 'circle',
      centerLat: projA.latitude,
      centerLng: projA.longitude,
      radiusMeters: 200,
      vertices: [],
      outsidePolicy: 'require_reason_and_approval',
      maxAccuracyMeters: 200,
      temporary: false,
      assignedEmployeeIds: [],
      assignedDepartments: [],
      assignedShiftIds: [],
      active: true,
    });

    const employees = await h.store.listEmployees(company.id, '', '');
    const companyAdmin = employees.find((e) => e.role === 'CompanyAdmin') || employees[0];

    async function createScopedUser(opts: {
      email: string;
      code: string;
      name: string;
      role: Role;
      workSiteId: string;
      assignedProjectIds?: string[];
    }): Promise<string> {
      const uid = uuidv7();
      const nowIso = new Date().toISOString();
      await h.store.createUser({
        id: uid,
        companyId: company.id,
        email: opts.email,
        employeeCode: opts.code,
        fullName: opts.name,
        role: opts.role,
        passwordHash: hashPassword('StrongPass123!'),
        mustChangePassword: false,
        assignedProjectIds: opts.assignedProjectIds,
        active: true,
        createdAtUtc: nowIso,
      });
      await h.store.createEmployee({
        id: uuidv7(),
        companyId: company.id,
        userId: uid,
        employeeCode: opts.code,
        fullName: opts.name,
        email: opts.email,
        role: opts.role,
        department: 'Engineering',
        workSiteId: opts.workSiteId,
        assignedProjectIds: opts.assignedProjectIds,
        nationalIdEncrypted: h.cipher.encrypt(opts.code),
        nationalIdHash: h.cipher.searchHash(opts.code),
        nationalIdMasked: '***',
        mobileEncrypted: h.cipher.encrypt('+966500000001'),
        mobileHash: h.cipher.searchHash('+966500000001'),
        mobileMasked: '***01',
        consentRecordedAtUtc: nowIso,
        consentVersion: 'v1',
        retentionUntilUtc: new Date(Date.now() + 86400_000 * 365).toISOString(),
        active: true,
        createdAtUtc: nowIso,
      });
      return uid;
    }

    // Create ProjectAdmin A, ProjectManager A (scoped only to projA), Employee A1/A2 (projA), Employee B (projB)
    const paId = await createScopedUser({
      email: 'pa-a@demo.sa',
      code: 'PA-A',
      name: 'Project Admin Alpha',
      role: 'ProjectAdmin',
      workSiteId: projA.id,
      assignedProjectIds: [projA.id],
    });
    const pmId = await createScopedUser({
      email: 'pm-a@demo.sa',
      code: 'PM-A',
      name: 'Project Manager Alpha',
      role: 'ProjectManager',
      workSiteId: projA.id,
      assignedProjectIds: [projA.id],
    });
    const empA1Id = await createScopedUser({
      email: 'eng-a1@demo.sa',
      code: 'ENG-A1',
      name: 'Engineer Alpha One',
      role: 'Employee',
      workSiteId: projA.id,
    });
    const empBId = await createScopedUser({
      email: 'eng-b@demo.sa',
      code: 'ENG-B',
      name: 'Engineer Bravo',
      role: 'Employee',
      workSiteId: projB.id,
    });

    const hdrAdmin = { 'Content-Type': 'application/json', 'x-test-user': companyAdmin.userId, 'x-test-company': company.id };
    const hdrPa = { 'Content-Type': 'application/json', 'x-test-user': paId, 'x-test-company': company.id };
    const hdrPm = { 'Content-Type': 'application/json', 'x-test-user': pmId, 'x-test-company': company.id };
    const hdrEmpA1 = { 'Content-Type': 'application/json', 'x-test-user': empA1Id, 'x-test-company': company.id };
    const hdrEmpB = { 'Content-Type': 'application/json', 'x-test-user': empBId, 'x-test-company': company.id };

    // Clean web check-in for Employee B on Project B
    const punchBRes = await fetch(`${h.baseUrl}/api/v1/attendance/punch`, {
      method: 'POST',
      headers: hdrEmpB,
      body: JSON.stringify({ punchType: 'check_in', workSiteId: projB.id }),
    });
    assert.equal(punchBRes.status, 201);

    // 1. Server-side project scoping enforcement: Project Admin A CANNOT see Project B anywhere
    const paEmpRes = await fetch(`${h.baseUrl}/api/v1/employees?search=Bravo`, { headers: hdrPa });
    assert.equal(paEmpRes.status, 200);
    const paEmpBody = (await paEmpRes.json()) as any;
    assert.equal(paEmpBody.items.some((e: any) => e.workSiteId === projB.id), false);

    const paCsvRes = await fetch(`${h.baseUrl}/api/v1/employees/export`, { headers: hdrPa });
    assert.equal(paCsvRes.status, 200);
    const paCsvText = await paCsvRes.text();
    assert.equal(paCsvText.includes('ENG-B'), false);

    const paSitesRes = await fetch(`${h.baseUrl}/api/v1/worksites`, { headers: hdrPa });
    assert.equal(paSitesRes.status, 200);
    const paSitesBody = (await paSitesRes.json()) as any;
    assert.equal(paSitesBody.items.some((s: any) => s.id === projB.id), false);

    const paOverviewB = await fetch(`${h.baseUrl}/api/v1/attendance/overview?workSiteId=${projB.id}`, { headers: hdrPa });
    assert.equal(paOverviewB.status, 403);

    const paZonesB = await fetch(`${h.baseUrl}/api/v1/geofence/zones?workSiteId=${projB.id}`, { headers: hdrPa });
    assert.equal(paZonesB.status, 403);

    const paApprovalsB = await fetch(`${h.baseUrl}/api/v1/attendance/daily/approvals?workSiteId=${projB.id}`, { headers: hdrPa });
    assert.equal(paApprovalsB.status, 403);

    // 2. Clean web punch (check-in + check-out) on Project A & Outside-zone Field Activity punch on Project A
    const cleanPunchA = await fetch(`${h.baseUrl}/api/v1/attendance/punch`, {
      method: 'POST',
      headers: hdrPa,
      body: JSON.stringify({ punchType: 'check_in', workSiteId: projA.id, idempotencyKey: 'pa-clean-in' }),
    });
    assert.equal(cleanPunchA.status, 201);
    const cleanPunchOutA = await fetch(`${h.baseUrl}/api/v1/attendance/punch`, {
      method: 'POST',
      headers: hdrPa,
      body: JSON.stringify({ punchType: 'check_out', workSiteId: projA.id, idempotencyKey: 'pa-clean-out' }),
    });
    assert.equal(cleanPunchOutA.status, 201);

    // Outside-zone punch by Employee A1 via mobile endpoint -> requires Field Activity category + comment
    const loginEmpA1 = await fetch(`${h.baseUrl}/api/v1/mobile/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyCode: company.code || 'DEMO',
        employeeId: 'ENG-A1',
        password: 'StrongPass123!',
        deviceId: 'a1-dev-1',
        deviceLabel: 'Pixel',
        platform: 'android',
      }),
    });
    assert.equal(loginEmpA1.status, 200);
    const mobileToken = ((await loginEmpA1.json()) as any).token;

    const missingReasonRes = await fetch(`${h.baseUrl}/api/v1/mobile/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mobileToken}` },
      body: JSON.stringify({
        type: 'check-in',
        latitude: projA.latitude + 0.05,
        longitude: projA.longitude + 0.05,
        accuracy: 10,
        idempotencyKey: 'a1-missing-reason',
      }),
    });
    assert.equal(missingReasonRes.status, 422);

    const fieldPunchRes = await fetch(`${h.baseUrl}/api/v1/mobile/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mobileToken}` },
      body: JSON.stringify({
        type: 'check-in',
        latitude: projA.latitude + 0.05,
        longitude: projA.longitude + 0.05,
        accuracy: 10,
        idempotencyKey: 'a1-field-client-site',
        fieldActivityCategory: 'Client site',
        fieldActivityComment: 'Inspecting substation switchgear delivery on site',
      }),
    });
    assert.equal(fieldPunchRes.status, 201);
    const fieldPunchBody = (await fieldPunchRes.json()) as any;
    assert.equal(fieldPunchBody.fieldActivity.category, 'Client site');
    assert.equal(fieldPunchBody.fieldActivity.status, 'Pending');

    // Notifications created for both employee & Project Manager A
    const notifPmRes = await fetch(`${h.baseUrl}/api/v1/notifications`, { headers: hdrPm });
    const notifPmBody = (await notifPmRes.json()) as any;
    assert.ok(notifPmBody.items.some((n: any) => n.category === 'field_activity'));

    // Project Manager A approves Field Activity -> marks on duty outside zone & recalculates attendance rules engine
    const reviewFaRes = await fetch(
      `${h.baseUrl}/api/v1/attendance/field-activities/${fieldPunchBody.fieldActivity.id}/review`,
      {
        method: 'POST',
        headers: hdrPm,
        body: JSON.stringify({ decision: 'Approved', comment: 'Verified client site duty' }),
      },
    );
    assert.equal(reviewFaRes.status, 200);
    const reviewFaBody = (await reviewFaRes.json()) as any;
    assert.equal(reviewFaBody.fieldActivity.status, 'Approved');

    const notifEmpRes = await fetch(`${h.baseUrl}/api/v1/notifications`, { headers: hdrEmpA1 });
    const notifEmpBody = (await notifEmpRes.json()) as any;
    assert.ok(notifEmpBody.items.some((n: any) => /approved/i.test(n.title)));

    // 3. Two-stage Daily Approvals: Exceptions first, bulk approve clean, return, finalize & lock, reasoned correction
    const approvalsRes = await fetch(`${h.baseUrl}/api/v1/attendance/daily/approvals`, { headers: hdrPa });
    assert.equal(approvalsRes.status, 200);
    const approvalsBody = (await approvalsRes.json()) as any;
    // Project B records must be completely absent for PA
    assert.equal(approvalsBody.items.some((x: any) => x.workSiteId === projB.id), false);
    assert.ok(approvalsBody.items.length >= 2);
    // Exceptions sorted before clean records
    assert.equal(approvalsBody.items[0].hasException, true);

    const exceptionRec = approvalsBody.items.find((x: any) => x.hasException);
    const cleanRec = approvalsBody.items.find((x: any) => !x.hasException);
    assert.ok(exceptionRec && cleanRec);

    // Stage 1 PA approves exception record individually + PM returns it with comment
    const s1Res = await fetch(`${h.baseUrl}/api/v1/attendance/daily/approve-stage1`, {
      method: 'POST',
      headers: hdrPa,
      body: JSON.stringify({ ids: [exceptionRec.id, cleanRec.id] }),
    });
    assert.equal(s1Res.status, 200);

    const retRes = await fetch(`${h.baseUrl}/api/v1/attendance/daily/return`, {
      method: 'POST',
      headers: hdrPm,
      body: JSON.stringify({ id: exceptionRec.id, comment: 'Attach client gate pass' }),
    });
    assert.equal(retRes.status, 200);
    const retBody = (await retRes.json()) as any;
    assert.equal(retBody.state, 'Returned');

    // Bulk approve remaining clean record & Stage 2 finalize -> locks day for payroll
    const s2Res = await fetch(`${h.baseUrl}/api/v1/attendance/daily/approve-stage2`, {
      method: 'POST',
      headers: hdrPm,
      body: JSON.stringify({ ids: [cleanRec.id] }),
    });
    assert.equal(s2Res.status, 200);
    const s2Body = (await s2Res.json()) as any;
    assert.equal(s2Body.updated[0].state, 'Approved by Project Manager');
    assert.equal(s2Body.updated[0].lockedForPayroll, true);

    // Direct reject on locked record must fail (409 LOCKED_FOR_PAYROLL)
    const lockedRejectRes = await fetch(`${h.baseUrl}/api/v1/attendance/daily/reject`, {
      method: 'POST',
      headers: hdrPm,
      body: JSON.stringify({ id: cleanRec.id, reason: 'Attempt without unlock' }),
    });
    assert.equal(lockedRejectRes.status, 409);

    // Reasoned post-lock correction succeeds & creates correction history
    const corrRes = await fetch(`${h.baseUrl}/api/v1/attendance/daily/correct`, {
      method: 'POST',
      headers: hdrPm,
      body: JSON.stringify({
        id: cleanRec.id,
        nextState: 'Returned',
        reason: 'Payroll audit correction: shift hours adjusted',
      }),
    });
    assert.equal(corrRes.status, 200);
    const corrBody = (await corrRes.json()) as any;
    assert.equal(corrBody.state, 'Returned');
    assert.ok(corrBody.corrections.length >= 1);

    // 4. Configurable 1-stage approval setting makes Stage 1 finalize directly
    await fetch(`${h.baseUrl}/api/v1/companies/${company.id}/settings`, {
      method: 'PATCH',
      headers: hdrAdmin,
      body: JSON.stringify({ attendanceWorkflow: { approvalStages: 1, fieldActivityApprover: 'ProjectAdmin' } }),
    });
    const bulkCleanRes = await fetch(`${h.baseUrl}/api/v1/attendance/daily/bulk-approve`, {
      method: 'POST',
      headers: hdrPa,
      body: JSON.stringify({ ids: [cleanRec.id], workSiteId: projA.id }),
    });
    assert.equal(bulkCleanRes.status, 200);
    const bulkCleanBody = (await bulkCleanRes.json()) as any;
    assert.equal(bulkCleanBody.approved[0].lockedForPayroll, true);
  } finally {
    await h.close();
  }
});
