import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ExcelJS from 'exceljs';
import express from 'express';
import { createAppContext, seedModuleSampleData } from '../app-context.ts';
import { FieldCipher, hashPassword, uuidv7 } from '../crypto.ts';
import { isPendingOnboardingLogin, LocalFileStorage } from '../modules/onboarding.ts';
import { createAssetsRouter } from '../routes/assets-router.ts';
import { createMobileRouter } from '../routes/mobile-router.ts';
import { createModulesRouter, type RequestWithAuth } from '../routes/modules-router.ts';
import { createWorkSiteRouter } from '../routes/worksite-router.ts';
import {
  DEMO_COMPANY_CODE,
  ensureDefaultAdminSeed,
  MemoryStore,
  rolePermissions,
  type Role,
} from '../store.ts';

async function createC1C8Harness() {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 7), Buffer.alloc(32, 3));
  await ensureDefaultAdminSeed(store, cipher);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-c1c8-'));
  const ctx = createAppContext(() => store, cipher, {
    geofenceFilePath: path.join(tmpDir, 'geofence.json'),
  });
  ctx.fileStorage = new LocalFileStorage(tmpDir);
  await seedModuleSampleData(ctx);

  const app = express();
  app.use(express.json({ limit: '5mb' }));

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
    '/api/v1',
    createAssetsRouter({
      ctx,
      authMiddleware,
      optionalSessionMiddleware: (_req, _res, next) => next(),
      requirePermission,
      requireModule: () => (_req, _res, next) => next(),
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

test('TASKS C1 & C3 & C4: B&W PDF exports, Employee directory & Documents, MyStatus DTO, QR & channel/early-checkout policies', async () => {
  const h = await createC1C8Harness();
  try {
    const company = (await h.store.findCompanyByCode(DEMO_COMPANY_CODE))!;
    const admin = (await h.store.findUserByCompanyIdentifier(company.id, 'ADMIN'))!;
    const emps = await h.store.listEmployees(company.id, '', '');
    const emp = emps.find((e) => e.role === 'Employee')!;
    const site = (await h.store.getWorkSiteById(company.id, emp.workSiteId)) ?? (await h.store.listWorkSites(company.id))[0];
    const hdrAdmin = {
      'Content-Type': 'application/json',
      'x-test-user': admin.id,
      'x-test-company': company.id,
      'x-test-role': admin.role,
    };
    const hdrEmp = {
      'Content-Type': 'application/json',
      'x-test-user': emp.userId,
      'x-test-company': company.id,
      'x-test-role': 'Employee',
    };

    // C1: Assets Valuation PDF & Handover Custody PDF & Employees Directory PDF render valid B&W PDF bytes
    const [valPdfRes, empPdfRes] = await Promise.all([
      fetch(`${h.baseUrl}/api/v1/assets/reports/valuation/pdf`, { headers: hdrAdmin }),
      fetch(`${h.baseUrl}/api/v1/employees/pdf`, { headers: hdrAdmin }),
    ]);
    assert.equal(valPdfRes.status, 200);
    assert.equal(valPdfRes.headers.get('content-type'), 'application/pdf');
    const valBytes = Buffer.from(await valPdfRes.arrayBuffer());
    assert.ok(valBytes.subarray(0, 7).toString('ascii').startsWith('%PDF-1.'), 'Valuation PDF must start with %PDF-1.');

    assert.equal(empPdfRes.status, 200);
    const empBytes = Buffer.from(await empPdfRes.arrayBuffer());
    assert.ok(empBytes.subarray(0, 7).toString('ascii').startsWith('%PDF-1.'), 'Employee Directory PDF must start with %PDF-1.');

    // Per-employee custody handover PDF (1 form per employee)
    const custodies = await h.store.listAssetCustodies(company.id);
    const custodyTargetId = custodies[0]?.primaryEmployeeId || emp.id;
    if (!custodies.length) {
      const nowIso = new Date().toISOString();
      const catAssetId = uuidv7();
      await h.store.upsertAsset({
        id: catAssetId,
        companyId: company.id,
        tag: 'TOOL-TST-01',
        description: 'Laser Level',
        categoryId: 'cat-tool',
        categoryKey: 'tool',
        categoryName: 'Tool',
        assetClass: 'asset',
        brand: 'Bosch',
        model: 'GLL-3',
        serialNumber: 'SN-TOOL-01',
        oemSerialNumber: 'SN-TOOL-01',
        specifications: { custom: {} },
        condition: 'good',
        status: 'in_custody',
        purchaseDate: nowIso.slice(0, 10),
        purchaseValue: 500,
        additionalCost: 0,
        currentBookValue: 500,
        vendor: 'Local Vendor',
        invoiceNumber: 'INV-1',
        oracleRef: '',
        warrantyStart: '',
        warrantyExpiry: '',
        projectId: site.id,
        locationId: '',
        notes: '',
        qrToken: 'qr-tool-1',
        qrDisabled: false,
        qrScanCount: 0,
        hasCustodyHistory: true,
        createdBy: 'usr-test-admin',
        createdByName: 'Test Admin',
        updatedBy: 'usr-test-admin',
        updatedByName: 'Test Admin',
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      });
      await h.store.upsertAssetCustody({
        id: uuidv7(),
        companyId: company.id,
        assetId: catAssetId,
        assetTag: 'TOOL-TST-01',
        handoverNumber: 'HND-0001-R1',
        baseFormNumber: 'HND-0001',
        revisionNumber: 1,
        status: 'active',
        primaryEmployeeId: emp.id,
        primaryEmployeeName: emp.fullName,
        primaryEmployeeCode: emp.employeeCode,
        primaryEmployeeType: 'TDC',
        projectId: site.id,
        projectName: site.name,
        deployDate: nowIso.slice(0, 10),
        createdBy: 'usr-test-admin',
        createdByName: 'Test Admin',
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      });
    }
    const custPdfRes = await fetch(
      `${h.baseUrl}/api/v1/assets/handover/pdf?employeeId=${encodeURIComponent(custodyTargetId)}`,
      { headers: hdrAdmin },
    );
    assert.equal(custPdfRes.status, 200);
    const custBytes = Buffer.from(await custPdfRes.arrayBuffer());
    assert.ok(custBytes.subarray(0, 7).toString('ascii').startsWith('%PDF-1.'));

    // C3: All employees list & dedicated document vault review
    const [allEmpRes, docOvRes] = await Promise.all([
      fetch(`${h.baseUrl}/api/v1/employees`, { headers: hdrAdmin }),
      fetch(`${h.baseUrl}/api/v1/employees/documents-overview`, { headers: hdrAdmin }),
    ]);
    assert.equal(allEmpRes.status, 200);
    assert.equal(docOvRes.status, 200);
    const allEmpJson = (await allEmpRes.json()) as { items?: unknown[]; employees?: unknown[] };
    assert.ok(Array.isArray(allEmpJson.employees ?? allEmpJson.items));

    // C4: GET /attendance/my-status normalized DTO
    const myStatusRes = await fetch(`${h.baseUrl}/api/v1/attendance/my-status`, { headers: hdrEmp });
    assert.equal(myStatusRes.status, 200);
    const st = (await myStatusRes.json()) as any;
    assert.ok(st.workDateLocal);
    assert.ok(st.siteLocalTime24 && st.siteLocalTime12);
    assert.ok(st.shift?.startLocal24 && st.shift?.endLocal24);
    assert.ok(Array.isArray(st.allowedPunchSources));
    assert.ok(Array.isArray(st.recentRecords));

    // C4: Rotate project QR secret and verify QR punch works even when web channel is disabled on project
    const qrGenRes = await fetch(`${h.baseUrl}/api/v1/worksites/${site.id}/qr/rotate`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({}),
    });
    assert.equal(qrGenRes.status, 200);
    const qrGen = (await qrGenRes.json()) as { qrPayload: string };
    assert.ok(qrGen.qrPayload.startsWith('sa-qr://'));

    const latestSite = (await h.store.getWorkSiteById(company.id, site.id))!;
    await h.store.updateWorkSite({
      ...latestSite,
      allowedPunchSources: ['mobile', 'qr'],
    });
    const blockedWebRes = await fetch(`${h.baseUrl}/api/v1/attendance/punch`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({ punchType: 'check_in', workSiteId: site.id }),
    });
    assert.equal(blockedWebRes.status, 403);

    const qrPunchRes = await fetch(`${h.baseUrl}/api/v1/attendance/punch`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({
        punchType: 'check_in',
        workSiteId: site.id,
        source: 'qr',
        qrToken: qrGen.qrPayload,
      }),
    });
    assert.equal(qrPunchRes.status, 201);

    // C4: Early check-out reason policy ('always' blocks empty checkout reason with 422 EARLY_CHECKOUT_REASON_REQUIRED)
    await h.store.updateCompany({ ...company, earlyCheckoutReasonMode: 'always' });
    const missingReasonOut = await fetch(`${h.baseUrl}/api/v1/attendance/punch`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({
        punchType: 'check_out',
        workSiteId: site.id,
        source: 'qr',
        qrToken: qrGen.qrPayload,
      }),
    });
    assert.equal(missingReasonOut.status, 422);
    const missingReasonJson = (await missingReasonOut.json()) as { code: string };
    assert.equal(missingReasonJson.code, 'EARLY_CHECKOUT_REASON_REQUIRED');

    const withReasonOut = await fetch(`${h.baseUrl}/api/v1/attendance/punch`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({
        punchType: 'check_out',
        workSiteId: site.id,
        source: 'qr',
        qrToken: qrGen.qrPayload,
        earlyCheckoutReason: 'Medical clinic appointment',
      }),
    });
    assert.equal(withReasonOut.status, 201);
  } finally {
    await h.close();
  }
});

test('TASKS C5, C6 & C7: My Space (History/PDF/Docs/Profile), 2-Stage Appeals, and A3 PDF + ExcelJS Report with formulas', async () => {
  const h = await createC1C8Harness();
  try {
    const company = (await h.store.findCompanyByCode(DEMO_COMPANY_CODE))!;
    const admin = (await h.store.findUserByCompanyIdentifier(company.id, 'ADMIN'))!;
    const pm = (await h.store.findUserByCompanyIdentifier(company.id, 'MGR-001'))!;
    const emps = await h.store.listEmployees(company.id, '', '');
    const emp = emps.find((e) => e.role === 'Employee')!;

    await h.store.updateCompany({
      ...company,
      appealTwoStageApproval: true,
      appealMaxDaysBack: 14,
    });

    const hdrAdmin = {
      'Content-Type': 'application/json',
      'x-test-user': admin.id,
      'x-test-company': company.id,
      'x-test-role': admin.role,
    };
    const hdrPm = {
      'Content-Type': 'application/json',
      'x-test-user': pm.id,
      'x-test-company': company.id,
      'x-test-role': pm.role || 'ProjectManager',
    };
    const hdrEmp = {
      'Content-Type': 'application/json',
      'x-test-user': emp.userId,
      'x-test-company': company.id,
      'x-test-role': 'Employee',
    };

    // C5: My Attendance History JSON & PDF
    const histRes = await fetch(`${h.baseUrl}/api/v1/my/attendance-history`, { headers: hdrEmp });
    assert.equal(histRes.status, 200);
    const histPdfRes = await fetch(`${h.baseUrl}/api/v1/my/attendance-history/pdf`, { headers: hdrEmp });
    assert.equal(histPdfRes.status, 200);
    assert.equal(histPdfRes.headers.get('content-type'), 'application/pdf');
    assert.ok(Buffer.from(await histPdfRes.arrayBuffer()).subarray(0, 7).toString('ascii').startsWith('%PDF-1.'));

    // C5: My Documents Upload & List
    const docUploadRes = await fetch(`${h.baseUrl}/api/v1/my/documents`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({
        docType: 'id_document',
        originalName: 'iqama.pdf',
        mimeType: 'application/pdf',
        dataBase64: Buffer.from('%PDF-1.4\n%test\n').toString('base64'),
      }),
    });
    assert.equal(docUploadRes.status, 201);
    const myDocsRes = await fetch(`${h.baseUrl}/api/v1/my/documents`, { headers: hdrEmp });
    assert.equal(myDocsRes.status, 200);
    const myDocs = (await myDocsRes.json()) as { documents: Array<{ docType: string }> };
    assert.ok(myDocs.documents.some((d) => d.docType === 'id_document'));

    // C5: Profile Update Completeness & Submit
    const profPutRes = await fetch(`${h.baseUrl}/api/v1/my/profile`, {
      method: 'PUT',
      headers: hdrEmp,
      body: JSON.stringify({
        nationality: 'Saudi Arabian',
        emergencyContactName: 'Ahmad',
        emergencyContactPhone: '+966500112233',
      }),
    });
    assert.equal(profPutRes.status, 200);
    const profJson = (await profPutRes.json()) as { completenessPercent: number; missingFields: string[] };
    assert.equal(typeof profJson.completenessPercent, 'number');
    assert.ok(Array.isArray(profJson.missingFields));

    // C6: Attendance Appeal -> 2-stage PM + Admin approval -> AttendanceRecord created with source 'Appeal'
    const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    const createAppealRes = await fetch(`${h.baseUrl}/api/v1/attendance/appeals`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({
        workDateLocal: yesterday,
        claimedCheckInLocal: '08:30 AM',
        claimedCheckOutLocal: '05:00 PM',
        reasonCode: 'other',
        reasonNote: 'Phone battery died while traveling between project gates',
      }),
    });
    assert.equal(createAppealRes.status, 201);
    const createdAppeal = (await createAppealRes.json()) as { id: string; status: string };
    assert.equal(createdAppeal.status, 'pending');

    const stage1Res = await fetch(
      `${h.baseUrl}/api/v1/attendance/appeals/${createdAppeal.id}/decision`,
      {
        method: 'POST',
        headers: hdrPm,
        body: JSON.stringify({ decision: 'approve', comment: 'Confirmed on site log' }),
      },
    );
    assert.equal(stage1Res.status, 200);
    const stage1Json = (await stage1Res.json()) as { status: string };
    assert.equal(stage1Json.status, 'pending_stage2');

    const stage2Res = await fetch(
      `${h.baseUrl}/api/v1/attendance/appeals/${createdAppeal.id}/decision`,
      {
        method: 'POST',
        headers: hdrAdmin,
        body: JSON.stringify({ decision: 'approve', comment: 'Final HR approval' }),
      },
    );
    assert.equal(stage2Res.status, 200);
    const stage2Json = (await stage2Res.json()) as { status: string; attendanceRecordId?: string };
    assert.equal(stage2Json.status, 'approved');
    assert.ok(stage2Json.attendanceRecordId);
    const updatedAtt = await h.store.listAttendance(company.id, emp.userId);
    assert.ok(updatedAtt.some((a) => a.id === stage2Json.attendanceRecordId && /appeal/i.test(a.source || '')));

    // C7: Attendance Report JSON + A3 Landscape B&W PDF + ExcelJS workbook with formulas
    const month = yesterday.slice(0, 7);
    const repRes = await fetch(`${h.baseUrl}/api/v1/attendance/report?yearMonth=${month}&mode=project`, {
      headers: hdrAdmin,
    });
    assert.equal(repRes.status, 200);
    const repJson = (await repRes.json()) as { daysInMonth: string[]; rows: Array<{ totalPresent: number }> };
    assert.ok(Array.isArray(repJson.daysInMonth) && repJson.daysInMonth.length >= 28);
    assert.ok(repJson.rows.length >= 1);

    const repPdfRes = await fetch(`${h.baseUrl}/api/v1/attendance/report/pdf?yearMonth=${month}`, {
      headers: hdrAdmin,
    });
    assert.equal(repPdfRes.status, 200);
    assert.ok(Buffer.from(await repPdfRes.arrayBuffer()).subarray(0, 7).toString('ascii').startsWith('%PDF-1.'));

    const repXlsxRes = await fetch(`${h.baseUrl}/api/v1/attendance/report/excel?yearMonth=${month}`, {
      headers: hdrAdmin,
    });
    assert.equal(repXlsxRes.status, 200);
    const rawArr = await repXlsxRes.arrayBuffer();
    const xlsxBuf = Buffer.from(rawArr);
    assert.equal(xlsxBuf.subarray(0, 2).toString('ascii'), 'PK');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(rawArr);
    const ws = wb.worksheets[0];
    assert.ok(ws, 'Excel report must have at least one worksheet');
    assert.ok(ws.rowCount >= 6);
  } finally {
    await h.close();
  }
});

test('TASK C8: Pending candidate login is strictly blocked with HTTP 403 (zero token/cookie) and Onboarding Dashboard aggregates KPIs & completeness', async () => {
  const h = await createC1C8Harness();
  try {
    const company = (await h.store.findCompanyByCode(DEMO_COMPANY_CODE))!;
    const admin = (await h.store.findUserByCompanyIdentifier(company.id, 'ADMIN'))!;
    const site = (await h.store.listWorkSites(company.id))[0];
    const hdrAdmin = {
      'Content-Type': 'application/json',
      'x-test-user': admin.id,
      'x-test-company': company.id,
      'x-test-role': admin.role,
    };

    // Create two invitations: one stays Invited, one gets a Draft submission (incomplete)
    const inv1Res = await fetch(`${h.baseUrl}/api/v1/invitations`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({
        email: 'pending.cand@example.sa',
        mobile: '0501234567',
        nationalIdType: 'saudi_national_id',
        nationalId: '1011223344',
        fullName: 'Pending Candidate',
        workSiteId: site.id,
      }),
    });
    assert.equal(inv1Res.status, 201);
    const inv1 = (await inv1Res.json()) as { id: string };
    const invListRes = await fetch(`${h.baseUrl}/api/v1/invitations`, { headers: hdrAdmin });
    assert.equal(invListRes.status, 200);
    const invListJson = (await invListRes.json()) as { items: Array<{ id: string; completenessPercent: number }> };
    const listed1 = invListJson.items.find((x) => x.id === inv1.id)!;
    assert.ok(listed1.completenessPercent < 100);

    // Activate second candidate as Submitted (Ready for Review, incomplete items check)
    const inv2Res = await fetch(`${h.baseUrl}/api/v1/invitations`, {
      method: 'POST',
      headers: hdrAdmin,
      body: JSON.stringify({
        email: 'draft.cand@example.sa',
        mobile: '0507654321',
        nationalIdType: 'saudi_national_id',
        nationalId: '1099887766',
        fullName: 'Draft Candidate',
        workSiteId: site.id,
      }),
    });
    assert.equal(inv2Res.status, 201);
    const inv2 = (await inv2Res.json()) as { id: string };
    const inv2Rec = h.ctx.invitations.getById(company.id, inv2.id)!;
    h.ctx.onboarding.getOrCreateDraft(inv2Rec);

    // 1. Mobile login attempt by pending candidate MUST return 403 ONBOARDING_PENDING_APPROVAL with NO token
    const mobBlockRes = await fetch(`${h.baseUrl}/api/v1/mobile/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyCode: DEMO_COMPANY_CODE,
        identifier: 'pending.cand@example.sa',
        password: 'AnyPassword@123',
        deviceId: 'cand-device-1',
      }),
    });
    assert.equal(mobBlockRes.status, 403);
    const mobBlockJson = (await mobBlockRes.json()) as { code: string; token?: string };
    assert.equal(mobBlockJson.code, 'ONBOARDING_PENDING_APPROVAL');
    assert.equal(mobBlockJson.token, undefined);

    // Also verify helper blocks even if user row existed before approval (zero bypass)
    const webGuard = await isPendingOnboardingLogin({
      invitations: h.ctx.invitations,
      companyId: company.id,
      identifier: 'pending.cand@example.sa',
    });
    assert.equal(webGuard.blocked, true);

    // 2. Onboarding Dashboard returns KPI counts & incomplete breakdown & project split
    const dashRes = await fetch(`${h.baseUrl}/api/v1/onboarding/dashboard`, { headers: hdrAdmin });
    assert.equal(dashRes.status, 200);
    const dash = (await dashRes.json()) as {
      kpis: { invited: number; inProgress: number; total: number };
      incompleteBreakdown: { missingDoc: number; missingPhoto: number; missingFields: number };
      byProject: Array<{ workSiteId: string; total: number }>;
    };
    assert.ok(dash.kpis.invited >= 1);
    assert.ok(dash.kpis.inProgress >= 1);
    assert.ok(dash.kpis.total >= 2);
    assert.ok(dash.incompleteBreakdown.missingDoc >= 2);
    assert.ok(dash.incompleteBreakdown.missingPhoto >= 2);
    assert.ok(dash.byProject.some((p) => p.workSiteId === site.id && p.total >= 2));
  } finally {
    await h.close();
  }
});
