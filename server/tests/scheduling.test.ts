import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEmployeeSchedule, SchedulingStore } from '../modules/scheduling.ts';

test('Scheduling table tests: fixed, midnight, remote rotation, holiday, and Ramadan', () => {
  const store = new SchedulingStore();
  const companyId = 'comp-sched-1';
  store.ensureDefaultsForCompany(companyId);

  const shifts = store.listShifts(companyId);
  const dayShift = shifts.find((s) => s.type === 'fixed')!;
  const nightShift = shifts.find((s) => s.type === 'night_cross_midnight')!;
  const remoteShift = shifts.find((s) => s.type === 'remote_rotation')!; // 14 on / 7 off from 2026-01-01

  // Assign shifts to 3 employees
  store.assignShift({
    companyId,
    employeeId: 'emp-day',
    shiftId: dayShift.id,
    effectiveFrom: '2026-01-01',
    weeklyOffDays: ['FRI', 'SAT'],
    published: true,
  });
  store.assignShift({
    companyId,
    employeeId: 'emp-night',
    shiftId: nightShift.id,
    effectiveFrom: '2026-01-01',
    weeklyOffDays: ['FRI', 'SAT'],
    published: true,
  });
  store.assignShift({
    companyId,
    employeeId: 'emp-remote',
    shiftId: remoteShift.id,
    effectiveFrom: '2026-01-01',
    weeklyOffDays: [],
    published: true,
  });

  // Site holiday on 2026-09-23 (Saudi National Day)
  store.addHoliday({
    companyId,
    siteId: 'site-hq',
    date: '2026-09-23',
    name: 'Saudi National Day',
    paid: true,
  });

  // Ramadan config 2026-02-18..2026-03-19 eligible only to emp-day
  store.addRamadanSchedule({
    companyId,
    name: 'Ramadan 1447',
    startDate: '2026-02-18',
    endDate: '2026-03-19',
    dailyMinutes: 360,
    weeklyMinutes: 2160,
    eligibility: 'selected',
    eligibleEmployeeIds: ['emp-day'],
  });

  const cases = [
    {
      name: 'Regular weekday day shift',
      employeeId: 'emp-day',
      dateStr: '2026-01-05', // Monday
      siteId: 'site-hq',
      expectedStatus: 'Working',
      expectedMinutes: 480,
      expectedCrossMidnight: false,
      expectedRamadan: false,
    },
    {
      name: 'Friday weekly off for day shift',
      employeeId: 'emp-day',
      dateStr: '2026-01-09', // Friday
      siteId: 'site-hq',
      expectedStatus: 'WeeklyOff',
      expectedMinutes: 0,
      expectedCrossMidnight: false,
      expectedRamadan: false,
    },
    {
      name: 'Night shift crossing midnight on Monday',
      employeeId: 'emp-night',
      dateStr: '2026-01-05',
      siteId: 'site-hq',
      expectedStatus: 'Working',
      expectedMinutes: 480,
      expectedCrossMidnight: true,
      expectedRamadan: false,
    },
    {
      name: 'Remote rotation day 14 (still On)',
      employeeId: 'emp-remote',
      dateStr: '2026-01-14', // delta 13 < 14
      siteId: 'site-remote',
      expectedStatus: 'Working',
      expectedMinutes: 480,
      expectedCrossMidnight: false,
      expectedRamadan: false,
    },
    {
      name: 'Remote rotation day 15 (first Off day)',
      employeeId: 'emp-remote',
      dateStr: '2026-01-15', // delta 14 >= 14
      siteId: 'site-remote',
      expectedStatus: 'RemoteOff',
      expectedMinutes: 0,
      expectedCrossMidnight: false,
      expectedRamadan: false,
    },
    {
      name: 'Remote rotation cycle wrap day 22 (back On)',
      employeeId: 'emp-remote',
      dateStr: '2026-01-22', // delta 21 % 21 == 0 -> Working
      siteId: 'site-remote',
      expectedStatus: 'Working',
      expectedMinutes: 480,
      expectedCrossMidnight: false,
      expectedRamadan: false,
    },
    {
      name: 'Site holiday overrides working day',
      employeeId: 'emp-day',
      dateStr: '2026-09-23',
      siteId: 'site-hq',
      expectedStatus: 'Holiday',
      expectedMinutes: 0,
      expectedCrossMidnight: false,
      expectedRamadan: false,
    },
    {
      name: 'Holiday on HQ does not affect another site',
      employeeId: 'emp-day',
      dateStr: '2026-09-23', // Wednesday
      siteId: 'site-other',
      expectedStatus: 'Working',
      expectedMinutes: 480,
      expectedCrossMidnight: false,
      expectedRamadan: false,
    },
    {
      name: 'Ramadan reduces eligible employee to 6h/day (360m)',
      employeeId: 'emp-day',
      dateStr: '2026-02-23', // Monday in Ramadan
      siteId: 'site-hq',
      expectedStatus: 'Working',
      expectedMinutes: 360,
      expectedCrossMidnight: false,
      expectedRamadan: true,
    },
    {
      name: 'Non-eligible employee keeps standard 8h during Ramadan',
      employeeId: 'emp-night',
      dateStr: '2026-02-23',
      siteId: 'site-hq',
      expectedStatus: 'Working',
      expectedMinutes: 480,
      expectedCrossMidnight: true,
      expectedRamadan: false,
    },
  ] as const;

  for (const tc of cases) {
    const res = resolveEmployeeSchedule({
      store,
      companyId,
      employeeId: tc.employeeId,
      dateStr: tc.dateStr,
      siteId: tc.siteId,
    });
    assert.equal(res.status, tc.expectedStatus, tc.name);
    assert.equal(res.expectedMinutes, tc.expectedMinutes, tc.name);
    assert.equal(res.isNightCrossMidnight, tc.expectedCrossMidnight, tc.name);
    assert.equal(res.isRamadan, tc.expectedRamadan, tc.name);
  }
});

test('Scheduling: conflict warnings and shift swap approval', () => {
  const store = new SchedulingStore();
  const cid = 'comp-sched-2';
  store.ensureDefaultsForCompany(cid);
  const { shift } = store.createShift({
    companyId: cid,
    name: 'Long Shift No Break',
    type: 'fixed',
    startLocal: '08:00',
    endLocal: '17:00',
    requiredMinutes: 540, // 9h/day -> 54h on 6 days
    breakMinutes: 10, // violates >=30m after 5h
    maxContinuousMinutes: 300,
    minBreakMinutes: 30,
    lateGraceMinutes: 10,
    earlyLeaveGraceMinutes: 10,
    halfDayThresholdMinutes: 240,
    punchWindowBeforeMinutes: 60,
    punchWindowAfterMinutes: 60,
    overtimeEnabled: true,
    overtimeMultiplier: 1.5,
    active: true,
  });
  const res = store.assignShift({
    companyId: cid,
    employeeId: 'emp-1',
    shiftId: shift.id,
    effectiveFrom: '2026-03-01',
    weeklyOffDays: ['FRI'],
    published: false,
  });
  assert.ok(res.warnings.some((w) => w.type === 'INSUFFICIENT_BREAK'));
  assert.ok(res.warnings.some((w) => w.type === 'WEEKLY_HOURS_EXCEEDED'));

  const dayShift = store.listShifts(cid).find((s) => s.type === 'fixed')!;
  const nightShift = store.listShifts(cid).find((s) => s.type === 'night_cross_midnight')!;
  const swap = store.createSwapRequest({
    companyId: cid,
    requesterUserId: 'emp-1',
    targetUserId: 'emp-2',
    date: '2026-03-10',
    requesterShiftId: dayShift.id,
    targetShiftId: nightShift.id,
    reason: 'Personal errand',
  });
  const approved = store.reviewSwapRequest(cid, swap.id, true, 'mgr-1');
  assert.equal(approved?.status, 'Approved');
  const resolvedEmp1 = resolveEmployeeSchedule({ store, companyId: cid, employeeId: 'emp-1', dateStr: '2026-03-10' });
  assert.equal(resolvedEmp1.shift?.id, nightShift.id);
});
