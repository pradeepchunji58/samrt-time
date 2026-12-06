import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { createAppContext } from '../app-context.ts';
import { FieldCipher, uuidv7 } from '../crypto.ts';
import { buildBuiltinMigrations, MigrationRunner } from '../modules/migrations.ts';
import { createModulesRouter, type RequestWithAuth, type RouterDeps } from '../routes/modules-router.ts';
import {
  ALL_DEFAULT_MODULES,
  defaultCompanyPolicies,
  filterMenuForPrincipal,
  MemoryStore,
  rolePermissions,
  type Company,
  type EmployeeRecord,
  type Role,
  type WorkSite,
} from '../store.ts';
import { defaultFeatureFlagsMap } from '../version.ts';

async function createBulkHarness() {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 5), Buffer.alloc(32, 2));
  const now = new Date().toISOString();

  const company: Company = {
    id: uuidv7(),
    name: 'Bulk Test Co',
    slug: 'bulktest',
    code: 'BULK',
    defaultTimezone: 'Asia/Riyadh',
    ...defaultCompanyPolicies(),
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    enabledModules: [...ALL_DEFAULT_MODULES],
    featureFlags: defaultFeatureFlagsMap(),
    allowFutureBulkAttendance: false,
    createdAtUtc: now,
    updatedAtUtc: now,
  };
  await store.createCompany(company);

  const siteA: WorkSite = {
    id: 'site-a',
    companyId: company.id,
    code: 'SITE-A',
    name: 'Riyadh HQ',
    siteType: 'office',
    timezone: 'Asia/Riyadh',
    latitude: 24.7136,
    longitude: 46.6753,
    radiusMeters: 200,
    verificationMode: 'geofence',
    shiftStartLocal: '08:30',
    shiftEndLocal: '17:00',
    active: true,
    createdAtUtc: now,
  };
  const siteB: WorkSite = {
    id: 'site-b',
    companyId: company.id,
    code: 'SITE-B',
    name: 'Desert Rig B',
    siteType: 'remote_area',
    timezone: 'Asia/Riyadh',
    latitude: 25.2,
    longitude: 47.1,
    radiusMeters: 400,
    verificationMode: 'remote_reason',
    shiftStartLocal: '07:00',
    shiftEndLocal: '15:30',
    active: true,
    createdAtUtc: now,
  };
  await store.createWorkSite(siteA);
  await store.createWorkSite(siteB);

  const ctx = createAppContext(() => store, cipher);

  // Add a second night shift for Site B / Employee testing
  const { shift: nightShift } = ctx.scheduling.createShift({
    companyId: company.id,
    name: 'Night Rig Shift',
    type: 'night_cross_midnight',
    startLocal: '22:00',
    endLocal: '06:30',
    requiredMinutes: 480,
    breakMinutes: 30,
    lateGraceMinutes: 10,
    earlyLeaveGraceMinutes: 10,
    halfDayThresholdMinutes: 240,
    overtimeEnabled: true,
    overtimeMultiplier: 1.5,
    maxContinuousMinutes: 600,
    minBreakMinutes: 30,
    punchWindowBeforeMinutes: 60,
    punchWindowAfterMinutes: 60,
    active: true,
  });

  const makeEmp = async (opts: {
    userId: string;
    code: string;
    fullName: string;
    dept: string;
    workSiteId: string;
    role?: Role;
    shiftId?: string;
    assignedProjectIds?: string[];
  }): Promise<EmployeeRecord> => {
    const emp: EmployeeRecord = {
      id: `emp-${opts.userId}`,
      companyId: company.id,
      userId: opts.userId,
      employeeCode: opts.code,
      fullName: opts.fullName,
      email: `${opts.userId}@bulk.test`,
      role: opts.role || 'Employee',
      department: opts.dept,
      workSiteId: opts.workSiteId,
      shiftId: opts.shiftId,
      assignedProjectIds: opts.assignedProjectIds,
      nationalIdHash: `hash-${opts.userId}`,
      nationalIdMasked: '100***99',
      nationalIdEncrypted: 'enc',
      mobileHash: `mhash-${opts.userId}`,
      mobileEncrypted: 'enc',
      mobileMasked: '+9665***00',
      consentRecordedAtUtc: now,
      consentVersion: 'v1.0',
      retentionUntilUtc: new Date(Date.now() + 365 * 86400_000).toISOString(),
      active: true,
      createdAtUtc: now,
    };
    await store.createEmployee(emp);
    return emp;
  };

  await makeEmp({
    userId: 'emp-1',
    code: 'EMP-001',
    fullName: 'Tariq Al-Harbi',
    dept: 'Engineering',
    workSiteId: siteA.id,
  });
  await makeEmp({
    userId: 'emp-2',
    code: 'EMP-002',
    fullName: 'Nadia Al-Qahtani',
    dept: 'Operations',
    workSiteId: siteB.id,
    shiftId: nightShift.id,
  });
  await makeEmp({
    userId: 'emp-3',
    code: 'EMP-003',
    fullName: 'Faisal Al-Otaibi',
    dept: 'Engineering',
    workSiteId: siteA.id,
  });
  await makeEmp({
    userId: 'padmin-1',
    code: 'PA-001',
    fullName: 'Omar ProjectAdmin',
    dept: 'Engineering',
    workSiteId: siteA.id,
    role: 'ProjectAdmin',
    assignedProjectIds: [siteA.id],
  });
  await makeEmp({
    userId: 'pm-1',
    code: 'PM-001',
    fullName: 'Saud ProjectManager',
    dept: 'Engineering',
    workSiteId: siteA.id,
    role: 'ProjectManager',
    assignedProjectIds: [siteA.id],
  });
  await makeEmp({
    userId: 'hr-1',
    code: 'HR-001',
    fullName: 'Reem HR',
    dept: 'HR',
    workSiteId: siteA.id,
    role: 'HR',
  });

  // Add a public holiday in 2025-05-01 (Thu)
  ctx.scheduling.addHoliday({
    companyId: company.id,
    siteId: 'all',
    date: '2025-05-01',
    name: 'Foundation Observance',
    paid: true,
  });

  // Add an approved leave for emp-3 on 2025-05-05 (Mon)
  ctx.attendanceEngine.leaves.push({
    id: 'leave-emp3',
    companyId: company.id,
    employeeId: 'emp-3',
    startDate: '2025-05-05',
    endDate: '2025-05-05',
    type: 'Annual Leave',
  });

  const app = express();
  app.use(express.json({ limit: '5mb' }));

  const asyncHandler: RouterDeps['asyncHandler'] = (fn) => (req, res, next) => {
    Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
  };

  const authMiddleware: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const role = String(req.headers['x-test-role'] || '') as Role;
    const userId = String(req.headers['x-test-user'] || '');
    if (!role || !userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    req.principal = {
      sessionId: `sess-${userId}`,
      scope: 'workspace',
      userId,
      companyId: company.id,
      activeCompanyId: company.id,
      email: `${userId}@bulk.test`,
      fullName: userId,
      role,
      assignedProjectIds: role === 'ProjectAdmin' || role === 'ProjectManager' ? [siteA.id] : undefined,
      permissions: rolePermissions(role),
      mustChangePassword: false,
    };
    next();
  });

  const requireModule = (moduleId: string): express.RequestHandler =>
    asyncHandler(async (req, res, next) => {
      const c = await store.getCompanyById(req.principal!.activeCompanyId);
      if (!c || !c.enabledModules.includes(moduleId)) {
        res.status(404).json({ error: 'Module disabled', code: 'MODULE_DISABLED' });
        return;
      }
      next();
    });

  const requirePermission = (perm: string): express.RequestHandler =>
    (req, res, next) => {
      const p = (req as RequestWithAuth).principal!;
      if (!p.permissions.includes('*') && !p.permissions.includes(perm)) {
        res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
        return;
      }
      next();
    };

  const deps: RouterDeps = {
    authMiddleware,
    onboardingMiddleware: authMiddleware,
    optionalSessionMiddleware: authMiddleware,
    requireModule,
    requirePermission,
    asyncHandler,
    setSessionCookie: () => undefined,
    setCsrfCookie: () => undefined,
  };

  app.use('/api/v1', createModulesRouter(ctx, deps));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  return {
    store,
    ctx,
    company,
    siteA,
    siteB,
    nightShift,
    makeEmp,
    baseUrl,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test('TASK N2: Menu places Bulk Attendance after Attendances and grants attendance.bulk to HR, Admin, ProjectAdmin, ProjectManager (not Employee or Manager)', async () => {
  const h = await createBulkHarness();
  try {
    for (const role of ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager'] as Role[]) {
      const { menuGroups } = filterMenuForPrincipal({
        role,
        permissions: rolePermissions(role),
        company: h.company,
      });
      const attItems = menuGroups.find((g) => g.groupId === 'attendance')?.items ?? [];
      const labels = attItems.map((i) => i.labelEn);
      const attIdx = labels.indexOf('Attendances');
      const bulkIdx = labels.indexOf('Bulk Attendance');
      assert.ok(attIdx >= 0 && bulkIdx === attIdx + 1, `${role} should see Bulk Attendance right after Attendances`);
    }

    for (const deniedRole of ['Employee', 'Manager'] as Role[]) {
      const { menu } = filterMenuForPrincipal({
        role: deniedRole,
        permissions: rolePermissions(deniedRole),
        company: h.company,
      });
      assert.equal(menu.some((m) => m.path === '/attendance/bulk'), false);
      const res = await fetch(`${h.baseUrl}/attendance/bulk/grid?dates=2025-05-04`, {
        headers: { 'x-test-role': deniedRole, 'x-test-user': 'emp-1' },
      });
      assert.equal(res.status, 403);
    }

    // ProjectAdmin scoped strictly to Site A: cannot filter Site B or save for Site B employee
    const pAdminSiteB = await fetch(`${h.baseUrl}/attendance/bulk/grid?dates=2025-05-04&workSiteId=${h.siteB.id}`, {
      headers: { 'x-test-role': 'ProjectAdmin', 'x-test-user': 'padmin-1' },
    });
    assert.equal(pAdminSiteB.status, 403);

    const pAdminSiteA = await fetch(`${h.baseUrl}/attendance/bulk/grid?dates=2025-05-04`, {
      headers: { 'x-test-role': 'ProjectAdmin', 'x-test-user': 'padmin-1' },
    });
    assert.equal(pAdminSiteA.status, 200);
    const pAdminBody = (await pAdminSiteA.json()) as { items: Array<{ employeeId: string; workSiteId: string }> };
    assert.equal(pAdminBody.items.some((i) => i.workSiteId === h.siteB.id), false);
    assert.equal(pAdminBody.items.some((i) => i.employeeId === 'emp-1'), true);

    const crossSiteSave = await fetch(`${h.baseUrl}/attendance/bulk/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'ProjectManager',
        'x-test-user': 'pm-1',
      },
      body: JSON.stringify({
        idempotencyKey: 'cross-site-1',
        bulkNote: 'Attempt out of scope',
        overwrite: false,
        entries: [{ employeeId: 'emp-2', workDateLocal: '2025-05-04', status: 'Full Day' }],
      }),
    });
    assert.equal(crossSiteSave.status, 403);
    const crossErr = (await crossSiteSave.json()) as { code: string };
    assert.equal(crossErr.code, 'PROJECT_FORBIDDEN');
  } finally {
    await h.close();
  }
});

test('TASK N2: Feature flag bulk_attendance disables bulk attendance endpoints cleanly', async () => {
  const h = await createBulkHarness();
  try {
    await h.store.updateCompany({
      ...h.company,
      featureFlags: { ...h.company.featureFlags, bulk_attendance: false },
    });

    const res = await fetch(`${h.baseUrl}/attendance/bulk/grid?dates=2025-05-04`, {
      headers: { 'x-test-role': 'HR', 'x-test-user': 'hr-1' },
    });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'FEATURE_FLAG_DISABLED');
  } finally {
    await h.close();
  }
});

test('TASK N2: Full Day, Off Day, Absent, shift fallback, overnight, rules engine, logs, audit & idempotency work end-to-end', async () => {
  const h = await createBulkHarness();
  try {
    // Calendar meta marks weekly offs (FRI/SAT) and holiday (2025-05-01)
    const metaRes = await fetch(`${h.baseUrl}/attendance/bulk/calendar-meta?yearMonth=2025-05`, {
      headers: { 'x-test-role': 'HR', 'x-test-user': 'hr-1' },
    });
    assert.equal(metaRes.status, 200);
    const metaBody = (await metaRes.json()) as { days: Array<{ date: string; isWeeklyOff: boolean; isHoliday: boolean; holidayName?: string }> };
    const may1 = metaBody.days.find((d) => d.date === '2025-05-01')!;
    const may2 = metaBody.days.find((d) => d.date === '2025-05-02')!;
    assert.equal(may1.isHoliday, true);
    assert.equal(may1.holidayName, 'Foundation Observance');
    assert.equal(may2.isWeeklyOff, true);

    // Save batch:
    // - emp-1 on 2025-05-04 (Sun): Full Day using explicit late check-in 09:15 -> 17:30 (rowNote appended)
    // - emp-2 on 2025-05-04 (Sun): Full Day omitting times -> falls back to emp-2's night shift 22:00 -> 06:30 (+1d overnight!)
    // - emp-3 on 2025-05-04 (Sun): Off Day
    // - emp-1 on 2025-05-06 (Tue): Absent
    // - emp-3 on 2025-05-05 (Mon): Full Day while On Leave (overwrite=false -> skipped!)
    const saveRes = await fetch(`${h.baseUrl}/attendance/bulk/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'HR',
        'x-test-user': 'hr-1',
      },
      body: JSON.stringify({
        idempotencyKey: 'batch-n2-001',
        bulkNote: 'Monthly field backfill',
        overwrite: false,
        entries: [
          { employeeId: 'emp-1', workDateLocal: '2025-05-04', status: 'Full Day', checkInLocal: '09:15', checkOutLocal: '17:30', note: 'Traffic delay' },
          { employeeId: 'emp-2', workDateLocal: '2025-05-04', status: 'Full Day' },
          { employeeId: 'emp-3', workDateLocal: '2025-05-04', status: 'Off Day' },
          { employeeId: 'emp-1', workDateLocal: '2025-05-06', status: 'Absent' },
          { employeeId: 'emp-3', workDateLocal: '2025-05-05', status: 'Full Day', checkInLocal: '08:30', checkOutLocal: '17:00' },
        ],
      }),
    });
    assert.equal(saveRes.status, 200);
    const batch = (await saveRes.json()) as {
      created: number;
      replaced: number;
      skipped: number;
      failed: number;
      deduplicated: boolean;
      items: Array<{ employeeId: string; workDateLocal: string; action: string; calculatedStatus?: string; lateMinutes?: number; workedMinutes?: number }>;
    };
    assert.equal(batch.deduplicated, false);
    assert.equal(batch.created, 4);
    assert.equal(batch.replaced, 0);
    assert.equal(batch.skipped, 1);
    assert.equal(batch.failed, 0);

    const emp1Sun = batch.items.find((i) => i.employeeId === 'emp-1' && i.workDateLocal === '2025-05-04')!;
    assert.equal(emp1Sun.calculatedStatus, 'Late');
    assert.equal(emp1Sun.lateMinutes, 45);
    assert.equal(emp1Sun.workedMinutes, 495);

    const emp2Night = batch.items.find((i) => i.employeeId === 'emp-2' && i.workDateLocal === '2025-05-04')!;
    assert.equal(emp2Night.action, 'created');
    assert.equal(emp2Night.workedMinutes, 510);

    const emp3LeaveSkip = batch.items.find((i) => i.employeeId === 'emp-3' && i.workDateLocal === '2025-05-05')!;
    assert.equal(emp3LeaveSkip.action, 'skipped');

    // Duplicate idempotencyKey returns cached deduplicated response with no extra writes
    const dupRes = await fetch(`${h.baseUrl}/attendance/bulk/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'HR',
        'x-test-user': 'hr-1',
      },
      body: JSON.stringify({
        idempotencyKey: 'batch-n2-001',
        bulkNote: 'Monthly field backfill',
        overwrite: false,
        entries: [{ employeeId: 'emp-1', workDateLocal: '2025-05-04', status: 'Full Day' }],
      }),
    });
    assert.equal(dupRes.status, 200);
    const dupBody = (await dupRes.json()) as { deduplicated: boolean; created: number };
    assert.equal(dupBody.deduplicated, true);
    assert.equal(dupBody.created, 4);

    // Check-in/Check-out Logs store & timeline show sourceLabel "Manual (Bulk)" and combined note
    const attItems = await h.store.listAttendance(h.company.id);
    const emp1Log = attItems.find((l) => l.employeeId === 'emp-1' && l.remoteNote.includes('Traffic delay'))!;
    assert.ok(emp1Log);
    assert.equal(emp1Log.sourceLabel, 'Manual (Bulk)');
    assert.match(emp1Log.remoteNote, /Monthly field backfill — Traffic delay/);

    const timelineRes = await fetch(`${h.baseUrl}/attendance/timeline?yearMonth=2025-05`, {
      headers: { 'x-test-role': 'HR', 'x-test-user': 'hr-1' },
    });
    assert.equal(timelineRes.status, 200);
    const timelineBody = (await timelineRes.json()) as {
      punches: Array<{ employeeId: string; sourceLabel?: string; remoteNote?: string }>;
      summaries: Array<{ employeeId: string; workDateLocal: string; status: string }>;
    };
    assert.ok(timelineBody.punches.some((p) => p.employeeId === 'emp-1' && p.sourceLabel === 'Manual (Bulk)'));
    assert.ok(timelineBody.summaries.some((s) => s.employeeId === 'emp-1' && s.workDateLocal === '2025-05-04' && s.status === 'Late'));

    // Audit log recorded attendance.bulk_saved with reason
    const auditLogs = await h.store.queryAudit({
      companyId: h.company.id,
      limit: 50,
      action: 'attendance.bulk_saved',
    });
    assert.equal(auditLogs.items.length, 1);
    assert.equal(auditLogs.items[0].reason, 'Monthly field backfill');
  } finally {
    await h.close();
  }
});

test('TASK N2: Overwrite keeps replaced records in history, blocks equal times / future dates (unless enabled) / locked days', async () => {
  const h = await createBulkHarness();
  try {
    // 1. Seed initial record for emp-1 on 2025-05-04
    await fetch(`${h.baseUrl}/attendance/bulk/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'HR', 'x-test-user': 'hr-1' },
      body: JSON.stringify({
        idempotencyKey: 'seed-ow-1',
        bulkNote: 'Initial entry',
        overwrite: false,
        entries: [{ employeeId: 'emp-1', workDateLocal: '2025-05-04', status: 'Full Day', checkInLocal: '08:30', checkOutLocal: '17:00' }],
      }),
    });

    // 2. Overwrite off preserves existing record
    const skipRes = await fetch(`${h.baseUrl}/attendance/bulk/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'HR', 'x-test-user': 'hr-1' },
      body: JSON.stringify({
        idempotencyKey: 'seed-ow-2',
        bulkNote: 'Should skip',
        overwrite: false,
        entries: [{ employeeId: 'emp-1', workDateLocal: '2025-05-04', status: 'Absent' }],
      }),
    });
    const skipBody = (await skipRes.json()) as { skipped: number; replaced: number };
    assert.equal(skipBody.skipped, 1);
    assert.equal(skipBody.replaced, 0);

    // 3. Overwrite on replaces existing record AND approved leave, keeping old record in history (NOT deleted)
    const owRes = await fetch(`${h.baseUrl}/attendance/bulk/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'HR', 'x-test-user': 'hr-1' },
      body: JSON.stringify({
        idempotencyKey: 'seed-ow-3',
        bulkNote: 'Correction with overwrite',
        overwrite: true,
        entries: [
          { employeeId: 'emp-1', workDateLocal: '2025-05-04', status: 'Absent' },
          { employeeId: 'emp-3', workDateLocal: '2025-05-05', status: 'Full Day', checkInLocal: '08:30', checkOutLocal: '17:00' },
        ],
      }),
    });
    const owBody = (await owRes.json()) as { replaced: number; failed: number };
    assert.equal(owBody.replaced, 2);
    assert.equal(owBody.failed, 0);

    const allAtt = await h.store.listAttendance(h.company.id);
    const emp1Atts = allAtt.filter((a) => a.employeeId === 'emp-1' && a.workDateLocal === '2025-05-04');
    assert.equal(emp1Atts.length, 2, 'Replaced record must stay preserved alongside new record');
    assert.equal(emp1Atts.filter((a) => Boolean(a.supersededAtUtc)).length, 1);
    assert.equal(h.ctx.attendanceEngine.bulkHistory.length, 1);

    // 4. Reject equal times, future date (when setting off), and month-locked / finally-approved day
    h.ctx.attendanceEngine.lockMonth(h.company.id, '2025-04', 'hr-1');
    const sumKeyLocked = h.ctx.attendanceEngine.summaryKey(h.company.id, 'emp-1', '2025-05-07');
    h.ctx.attendanceEngine.upsertDailyApproval({
      companyId: h.company.id,
      employeeId: 'emp-1',
      employeeName: 'Tariq Al-Harbi',
      workSiteId: h.siteA.id,
      workSiteName: h.siteA.name,
      workDateLocal: '2025-05-07',
      stagesRequired: 2,
      exceptionFlags: [],
      workedMinutes: 480,
      source: 'web',
    });
    const ap = h.ctx.attendanceEngine.dailyApprovals.get(sumKeyLocked)!;
    ap.state = 'Approved by Project Manager';
    ap.lockedForPayroll = true;

    const futureDate = '2099-01-15';
    const failRes = await fetch(`${h.baseUrl}/attendance/bulk/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'HR', 'x-test-user': 'hr-1' },
      body: JSON.stringify({
        idempotencyKey: 'fail-checks-1',
        bulkNote: 'Validation tests',
        overwrite: true,
        entries: [
          { employeeId: 'emp-1', workDateLocal: '2025-05-08', status: 'Full Day', checkInLocal: '09:00', checkOutLocal: '09:00' },
          { employeeId: 'emp-1', workDateLocal: futureDate, status: 'Full Day', checkInLocal: '08:30', checkOutLocal: '17:00' },
          { employeeId: 'emp-1', workDateLocal: '2025-04-10', status: 'Full Day' },
          { employeeId: 'emp-1', workDateLocal: '2025-05-07', status: 'Absent' },
        ],
      }),
    });
    const failBody = (await failRes.json()) as { failed: number; failures: Array<{ workDateLocal: string; reason: string }> };
    assert.equal(failBody.failed, 4);
    assert.ok(failBody.failures.some((f) => f.workDateLocal === '2025-05-08' && /same/i.test(f.reason)));
    assert.ok(failBody.failures.some((f) => f.workDateLocal === futureDate && /Future date/i.test(f.reason)));
    assert.ok(failBody.failures.some((f) => f.workDateLocal === '2025-04-10' && /locked/i.test(f.reason)));
    assert.ok(failBody.failures.some((f) => f.workDateLocal === '2025-05-07' && /locked/i.test(f.reason)));

    // 5. Enable allowFutureBulkAttendance -> future date succeeds
    await h.store.updateCompany({ ...h.company, allowFutureBulkAttendance: true });
    const futureOkRes = await fetch(`${h.baseUrl}/attendance/bulk/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'HR', 'x-test-user': 'hr-1' },
      body: JSON.stringify({
        idempotencyKey: 'future-ok-1',
        bulkNote: 'Scheduled standby shift',
        overwrite: false,
        entries: [{ employeeId: 'emp-1', workDateLocal: futureDate, status: 'Full Day' }],
      }),
    });
    const futureOk = (await futureOkRes.json()) as { created: number; failed: number };
    assert.equal(futureOk.created, 1);
    assert.equal(futureOk.failed, 0);
  } finally {
    await h.close();
  }
});

test('TASK N2: Grid filtering (unmarked/marked, dept, site, search), multi-day summary, and server paging across >100 employees x 31 days', async () => {
  const h = await createBulkHarness();
  try {
    // Seed 105 extra employees for server paging & 31-day grid test
    for (let i = 10; i < 115; i++) {
      await h.makeEmp({
        userId: `scale-emp-${i}`,
        code: `SC-${String(i).padStart(3, '0')}`,
        fullName: `Worker Scale ${i}`,
        dept: i % 2 === 0 ? 'Engineering' : 'Operations',
        workSiteId: i % 3 === 0 ? h.siteB.id : h.siteA.id,
      });
    }

    const dates31: string[] = [];
    for (let d = 1; d <= 31; d++) {
      dates31.push(`2025-05-${String(d).padStart(2, '0')}`);
    }

    const page1Res = await fetch(
      `${h.baseUrl}/attendance/bulk/grid?dates=${dates31.join(',')}&recordFilter=unmarked&page=1&pageSize=50`,
      { headers: { 'x-test-role': 'SuperAdmin', 'x-test-user': 'hr-1' } },
    );
    assert.equal(page1Res.status, 200);
    const page1 = (await page1Res.json()) as {
      dates: string[];
      pagination: { page: number; pageSize: number; totalEmployees: number; totalPages: number };
      items: Array<{ employeeId: string; summaryText: string; days: unknown[] }>;
    };
    assert.equal(page1.dates.length, 31);
    assert.equal(page1.items.length, 50);
    assert.ok(page1.pagination.totalEmployees >= 110);
    assert.ok(page1.pagination.totalPages >= 3);
    assert.equal(page1.items[0].days.length, 31);
    assert.match(page1.items[0].summaryText, /of 31 days marked/);

    // Mark emp-1 on 2025-05-04 then verify marked vs unmarked filter
    await fetch(`${h.baseUrl}/attendance/bulk/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'HR', 'x-test-user': 'hr-1' },
      body: JSON.stringify({
        idempotencyKey: 'filter-check-1',
        bulkNote: 'Filter test',
        overwrite: false,
        entries: [{ employeeId: 'emp-1', workDateLocal: '2025-05-04', status: 'Full Day' }],
      }),
    });

    const unmarkedSearch = await fetch(
      `${h.baseUrl}/attendance/bulk/grid?dates=2025-05-04&recordFilter=unmarked&q=EMP-001`,
      { headers: { 'x-test-role': 'HR', 'x-test-user': 'hr-1' } },
    );
    const unmarkedBody = (await unmarkedSearch.json()) as { items: unknown[] };
    assert.equal(unmarkedBody.items.length, 0);

    const markedSearch = await fetch(
      `${h.baseUrl}/attendance/bulk/grid?dates=2025-05-04&recordFilter=marked&q=EMP-001`,
      { headers: { 'x-test-role': 'HR', 'x-test-user': 'hr-1' } },
    );
    const markedBody = (await markedSearch.json()) as { items: Array<{ employeeId: string }> };
    assert.equal(markedBody.items.length, 1);
    assert.equal(markedBody.items[0].employeeId, 'emp-1');
  } finally {
    await h.close();
  }
});

test('TASK N2: Migration 0003_bulk_attendance_1_2_0 supports dryRun, idempotent up, and down without data loss', async () => {
  const store = new MemoryStore();
  const now = new Date().toISOString();
  const company: Company = {
    id: uuidv7(),
    name: 'Legacy Pre-1.2 Co',
    slug: 'legacy12',
    code: 'LG12',
    defaultTimezone: 'Asia/Riyadh',
    ...defaultCompanyPolicies(),
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    enabledModules: [...ALL_DEFAULT_MODULES],
    createdAtUtc: now,
    updatedAtUtc: now,
  };
  await store.createCompany(company);

  const migrations = buildBuiltinMigrations();
  const runner = new MigrationRunner(store, migrations);

  const dry = await runner.dryRunPending();
  const mig0003Dry = dry.find((d) => d.id === '0003_bulk_attendance_1_2_0');
  assert.ok(mig0003Dry);
  assert.equal(mig0003Dry.result.affectedCount, 1);

  const up1 = await runner.runUp({ executedBy: 'test-runner', batchSize: 10 });
  assert.equal(up1.appliedCount, migrations.length);

  const afterUp = await store.getCompanyById(company.id);
  assert.ok(afterUp);
  assert.equal(afterUp.allowFutureBulkAttendance, false);
  assert.equal(afterUp.featureFlags?.bulk_attendance, true);

  // Idempotent re-run applies 0 migrations
  const up2 = await runner.runUp({ executedBy: 'test-runner', batchSize: 10 });
  assert.equal(up2.appliedCount, 0);

  // Down step removes 1.2.0 additive fields cleanly
  const mig0003 = migrations.find((m) => m.id === '0003_bulk_attendance_1_2_0')!;
  await mig0003.down({ store, batchSize: 10 });
  const afterDown = await store.getCompanyById(company.id);
  assert.ok(afterDown);
  assert.equal(afterDown.allowFutureBulkAttendance, undefined);
});
