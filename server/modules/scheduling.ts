import { uuidv7 } from '../crypto.ts';

export type ShiftType =
  | 'fixed'
  | 'flexible'
  | 'rotating'
  | 'split'
  | 'night_cross_midnight'
  | 'remote_rotation';

export interface ShiftDefinition {
  id: string;
  companyId: string;
  name: string;
  type: ShiftType;
  startLocal: string; // HH:MM
  endLocal: string;   // HH:MM
  splitSecondStartLocal?: string;
  splitSecondEndLocal?: string;
  requiredMinutes: number; // default 480 (8h)
  breakMinutes: number; // default 30
  maxContinuousMinutes: number; // default 300 (5h)
  minBreakMinutes: number; // default 30
  lateGraceMinutes: number;
  earlyLeaveGraceMinutes: number;
  halfDayThresholdMinutes: number;
  punchWindowBeforeMinutes: number;
  punchWindowAfterMinutes: number;
  overtimeEnabled: boolean;
  overtimeMultiplier: number; // default 1.5
  rotationOnDays?: number;  // e.g. 14 days (2 weeks on)
  rotationOffDays?: number; // e.g. 14 days (2 weeks off)
  rotationAnchorDate?: string; // YYYY-MM-DD
  crossesMidnight: boolean;
  active: boolean;
  createdAtUtc: string;
}

export interface SchedulingPolicy {
  id: string;
  companyId: string;
  effectiveFrom: string; // YYYY-MM-DD
  dailyHours: number; // default 8
  weeklyHours: number; // default 48
  ramadanDailyHours: number; // default 6
  ramadanWeeklyHours: number; // default 36
  overtimeMultiplier: number; // default 1.5
  maxContinuousHours: number; // default 5
  minBreakMinutes: number; // default 30
  createdAtUtc: string;
}

export interface HolidayCalendarEntry {
  id: string;
  companyId: string;
  siteId: string; // 'all' or specific workSiteId
  date: string; // YYYY-MM-DD
  name: string;
  paid: boolean;
}

export interface RamadanScheduleConfig {
  id: string;
  companyId: string;
  name: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  dailyMinutes: number; // default 360 (6h)
  weeklyMinutes: number; // default 2160 (36h)
  eligibility: 'all' | 'selected';
  eligibleEmployeeIds: string[];
}

export interface ShiftAssignment {
  id: string;
  companyId: string;
  employeeId: string; // userId
  department?: string;
  shiftId: string;
  effectiveFrom: string; // YYYY-MM-DD
  effectiveTo?: string;  // YYYY-MM-DD
  weeklyOffDays: string[]; // ['FRI', 'SAT']
  published: boolean;
  publishedAtUtc?: string;
  createdAtUtc: string;
}

export interface ShiftSwapRequest {
  id: string;
  companyId: string;
  requesterUserId: string;
  targetUserId: string;
  date: string; // YYYY-MM-DD
  requesterShiftId: string;
  targetShiftId: string;
  reason: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  reviewedBy?: string;
  reviewedAtUtc?: string;
  createdAtUtc: string;
}

export interface ScheduleConflictWarning {
  employeeId: string;
  type: 'OVERLAPPING_ASSIGNMENT' | 'INSUFFICIENT_BREAK' | 'WEEKLY_HOURS_EXCEEDED' | 'CONTINUOUS_HOURS_EXCEEDED';
  message: string;
}

export interface ResolvedEmployeeSchedule {
  employeeId: string;
  date: string;
  weekday: string;
  status: 'Working' | 'WeeklyOff' | 'Holiday' | 'RemoteOff';
  shift: ShiftDefinition | null;
  effectiveStartLocal: string;
  effectiveEndLocal: string;
  expectedMinutes: number;
  breakMinutes: number;
  lateGraceMinutes: number;
  earlyLeaveGraceMinutes: number;
  halfDayThresholdMinutes: number;
  overtimeMultiplier: number;
  isRamadan: boolean;
  isNightCrossMidnight: boolean;
  holidayName?: string;
  published: boolean;
}

export function parseTimeToMinutes(hhmm: string): number {
  const [h, m] = (hhmm || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function minutesToHHMM(totalMin: number): string {
  const norm = ((totalMin % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const m = norm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function weekdayCodeFromDate(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  const names = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  return names[d.getUTCDay()] ?? 'MON';
}

export function diffDaysUtc(dateA: string, dateB: string): number {
  const a = Date.parse(`${dateA}T00:00:00Z`);
  const b = Date.parse(`${dateB}T00:00:00Z`);
  return Math.round((b - a) / 86400_000);
}

export class SchedulingStore {
  readonly shifts = new Map<string, ShiftDefinition>();
  readonly policies: SchedulingPolicy[] = [];
  readonly holidays: HolidayCalendarEntry[] = [];
  readonly ramadanConfigs: RamadanScheduleConfig[] = [];
  readonly assignments: ShiftAssignment[] = [];
  readonly swapRequests: ShiftSwapRequest[] = [];
  readonly notifications: Array<{ id: string; companyId: string; employeeId: string; message: string; createdAtUtc: string }> = [];

  ensureDefaultsForCompany(companyId: string): void {
    const hasShift = Array.from(this.shifts.values()).some((s) => s.companyId === companyId);
    if (!hasShift) {
      const nowIso = new Date().toISOString();
      this.shifts.set(uuidv7(), {
        id: `shift-day-${companyId.slice(0, 8)}`,
        companyId,
        name: 'Standard Day Shift (08:30–17:00)',
        type: 'fixed',
        startLocal: '08:30',
        endLocal: '17:00',
        requiredMinutes: 480,
        breakMinutes: 30,
        maxContinuousMinutes: 300,
        minBreakMinutes: 30,
        lateGraceMinutes: 10,
        earlyLeaveGraceMinutes: 10,
        halfDayThresholdMinutes: 240,
        punchWindowBeforeMinutes: 60,
        punchWindowAfterMinutes: 120,
        overtimeEnabled: true,
        overtimeMultiplier: 1.5,
        crossesMidnight: false,
        active: true,
        createdAtUtc: nowIso,
      });
      // Fix map key to match id
      const first = Array.from(this.shifts.entries()).find(([, s]) => s.companyId === companyId);
      if (first) {
        this.shifts.delete(first[0]);
        this.shifts.set(first[1].id, first[1]);
      }

      const nightId = `shift-night-${companyId.slice(0, 8)}`;
      this.shifts.set(nightId, {
        id: nightId,
        companyId,
        name: 'Night Operations (22:00–06:30)',
        type: 'night_cross_midnight',
        startLocal: '22:00',
        endLocal: '06:30',
        requiredMinutes: 480,
        breakMinutes: 30,
        maxContinuousMinutes: 300,
        minBreakMinutes: 30,
        lateGraceMinutes: 15,
        earlyLeaveGraceMinutes: 10,
        halfDayThresholdMinutes: 240,
        punchWindowBeforeMinutes: 60,
        punchWindowAfterMinutes: 120,
        overtimeEnabled: true,
        overtimeMultiplier: 1.5,
        crossesMidnight: true,
        active: true,
        createdAtUtc: nowIso,
      });

      const remoteRotId = `shift-remote-${companyId.slice(0, 8)}`;
      this.shifts.set(remoteRotId, {
        id: remoteRotId,
        companyId,
        name: 'Field Rotation (14d On / 7d Off)',
        type: 'remote_rotation',
        startLocal: '07:00',
        endLocal: '15:30',
        requiredMinutes: 480,
        breakMinutes: 30,
        maxContinuousMinutes: 300,
        minBreakMinutes: 30,
        lateGraceMinutes: 15,
        earlyLeaveGraceMinutes: 15,
        halfDayThresholdMinutes: 240,
        punchWindowBeforeMinutes: 90,
        punchWindowAfterMinutes: 120,
        overtimeEnabled: true,
        overtimeMultiplier: 1.5,
        rotationOnDays: 14,
        rotationOffDays: 7,
        rotationAnchorDate: '2026-01-01',
        crossesMidnight: false,
        active: true,
        createdAtUtc: nowIso,
      });
    }

    if (!this.policies.some((p) => p.companyId === companyId)) {
      this.policies.push({
        id: uuidv7(),
        companyId,
        effectiveFrom: '2025-01-01',
        dailyHours: 8,
        weeklyHours: 48,
        ramadanDailyHours: 6,
        ramadanWeeklyHours: 36,
        overtimeMultiplier: 1.5,
        maxContinuousHours: 5,
        minBreakMinutes: 30,
        createdAtUtc: new Date().toISOString(),
      });
    }
  }

  getActivePolicy(companyId: string, dateStr: string): SchedulingPolicy {
    this.ensureDefaultsForCompany(companyId);
    const matching = this.policies
      .filter((p) => p.companyId === companyId && p.effectiveFrom <= dateStr)
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
    return matching[0] ?? this.policies.find((p) => p.companyId === companyId)!;
  }

  upsertPolicy(input: Omit<SchedulingPolicy, 'id' | 'createdAtUtc'>): SchedulingPolicy {
    const rec: SchedulingPolicy = {
      id: uuidv7(),
      ...input,
      createdAtUtc: new Date().toISOString(),
    };
    this.policies.push(rec);
    return rec;
  }

  listShifts(companyId: string): ShiftDefinition[] {
    this.ensureDefaultsForCompany(companyId);
    return Array.from(this.shifts.values()).filter((s) => s.companyId === companyId);
  }

  createShift(input: Omit<ShiftDefinition, 'id' | 'createdAtUtc' | 'crossesMidnight'>): { shift: ShiftDefinition; warnings: string[] } {
    const startMin = parseTimeToMinutes(input.startLocal);
    const endMin = parseTimeToMinutes(input.endLocal);
    const crossesMidnight = input.type === 'night_cross_midnight' || endMin < startMin;
    const warnings: string[] = [];
    if (input.requiredMinutes > input.maxContinuousMinutes && input.breakMinutes < input.minBreakMinutes) {
      warnings.push(`Shifts over ${Math.round(input.maxContinuousMinutes / 60)}h must include at least ${input.minBreakMinutes}m break`);
    }
    const shift: ShiftDefinition = {
      ...input,
      id: uuidv7(),
      crossesMidnight,
      createdAtUtc: new Date().toISOString(),
    };
    this.shifts.set(shift.id, shift);
    return { shift, warnings };
  }

  addHoliday(entry: Omit<HolidayCalendarEntry, 'id'>): HolidayCalendarEntry {
    const rec: HolidayCalendarEntry = { id: uuidv7(), ...entry };
    this.holidays.push(rec);
    return rec;
  }

  listHolidays(companyId: string): HolidayCalendarEntry[] {
    return this.holidays.filter((h) => h.companyId === companyId).sort((a, b) => a.date.localeCompare(b.date));
  }

  addRamadanSchedule(cfg: Omit<RamadanScheduleConfig, 'id'>): RamadanScheduleConfig {
    const rec: RamadanScheduleConfig = { id: uuidv7(), ...cfg };
    this.ramadanConfigs.push(rec);
    return rec;
  }

  listRamadanSchedules(companyId: string): RamadanScheduleConfig[] {
    return this.ramadanConfigs.filter((r) => r.companyId === companyId);
  }

  assignShift(input: Omit<ShiftAssignment, 'id' | 'createdAtUtc'>): { assignment: ShiftAssignment; warnings: ScheduleConflictWarning[] } {
    const warnings: ScheduleConflictWarning[] = [];
    const shift = this.shifts.get(input.shiftId);
    const policy = this.getActivePolicy(input.companyId, input.effectiveFrom);

    // Check overlapping assignments
    for (const existing of this.assignments) {
      if (existing.companyId !== input.companyId || existing.employeeId !== input.employeeId) continue;
      const existingEnd = existing.effectiveTo || '9999-12-31';
      const newEnd = input.effectiveTo || '9999-12-31';
      if (existing.effectiveFrom <= newEnd && input.effectiveFrom <= existingEnd) {
        warnings.push({
          employeeId: input.employeeId,
          type: 'OVERLAPPING_ASSIGNMENT',
          message: `Overlaps existing assignment starting ${existing.effectiveFrom}`,
        });
      }
    }

    if (shift) {
      if (shift.requiredMinutes > policy.maxContinuousHours * 60 && shift.breakMinutes < policy.minBreakMinutes) {
        warnings.push({
          employeeId: input.employeeId,
          type: 'INSUFFICIENT_BREAK',
          message: `Shift requires at least ${policy.minBreakMinutes} minutes break after ${policy.maxContinuousHours} continuous hours`,
        });
      }
      const workDaysPerWeek = 7 - (input.weeklyOffDays?.length || 2);
      const weeklyHours = (shift.requiredMinutes / 60) * workDaysPerWeek;
      if (weeklyHours > policy.weeklyHours) {
        warnings.push({
          employeeId: input.employeeId,
          type: 'WEEKLY_HOURS_EXCEEDED',
          message: `Projected ${weeklyHours}h/week exceeds policy cap of ${policy.weeklyHours}h/week`,
        });
      }
    }

    const assignment: ShiftAssignment = {
      id: uuidv7(),
      ...input,
      createdAtUtc: new Date().toISOString(),
    };
    this.assignments.push(assignment);
    return { assignment, warnings };
  }

  publishRoster(companyId: string, employeeIds?: string[]): number {
    let count = 0;
    const nowIso = new Date().toISOString();
    for (const a of this.assignments) {
      if (a.companyId !== companyId) continue;
      if (employeeIds && employeeIds.length > 0 && !employeeIds.includes(a.employeeId)) continue;
      if (!a.published) {
        a.published = true;
        a.publishedAtUtc = nowIso;
        count++;
        this.notifications.unshift({
          id: uuidv7(),
          companyId,
          employeeId: a.employeeId,
          message: `Schedule published effective ${a.effectiveFrom}`,
          createdAtUtc: nowIso,
        });
      }
    }
    return count;
  }

  createSwapRequest(input: Omit<ShiftSwapRequest, 'id' | 'status' | 'createdAtUtc'>): ShiftSwapRequest {
    const req: ShiftSwapRequest = {
      id: uuidv7(),
      ...input,
      status: 'Pending',
      createdAtUtc: new Date().toISOString(),
    };
    this.swapRequests.unshift(req);
    return req;
  }

  reviewSwapRequest(companyId: string, id: string, approve: boolean, reviewerId: string): ShiftSwapRequest | null {
    const req = this.swapRequests.find((s) => s.id === id && s.companyId === companyId);
    if (!req || req.status !== 'Pending') return null;
    req.status = approve ? 'Approved' : 'Rejected';
    req.reviewedBy = reviewerId;
    req.reviewedAtUtc = new Date().toISOString();
    if (approve) {
      this.assignShift({
        companyId,
        employeeId: req.requesterUserId,
        shiftId: req.targetShiftId,
        effectiveFrom: req.date,
        effectiveTo: req.date,
        weeklyOffDays: [],
        published: true,
        publishedAtUtc: req.reviewedAtUtc,
      });
      this.assignShift({
        companyId,
        employeeId: req.targetUserId,
        shiftId: req.requesterShiftId,
        effectiveFrom: req.date,
        effectiveTo: req.date,
        weeklyOffDays: [],
        published: true,
        publishedAtUtc: req.reviewedAtUtc,
      });
    }
    return req;
  }
}

/**
 * Deterministic schedule resolver for any employee and YYYY-MM-DD date.
 */
export function resolveEmployeeSchedule(params: {
  store: SchedulingStore;
  companyId: string;
  employeeId: string;
  dateStr: string;
  siteId?: string;
  companyWeekendDays?: string[];
}): ResolvedEmployeeSchedule {
  const { store, companyId, employeeId, dateStr, siteId } = params;
  store.ensureDefaultsForCompany(companyId);
  const policy = store.getActivePolicy(companyId, dateStr);
  const weekday = weekdayCodeFromDate(dateStr);

  // 1. Check holiday calendar (site-specific or company-wide 'all')
  const holiday = store.holidays.find(
    (h) => h.companyId === companyId && h.date === dateStr && (h.siteId === 'all' || (siteId && h.siteId === siteId)),
  );

  // 2. Find latest effective shift assignment for employee on dateStr
  const matchingAssignments = store.assignments
    .filter(
      (a) =>
        a.companyId === companyId &&
        a.employeeId === employeeId &&
        a.effectiveFrom <= dateStr &&
        (!a.effectiveTo || a.effectiveTo >= dateStr),
    );
  matchingAssignments.reverse(); // most recently added first when timestamps match
  matchingAssignments.sort((a, b) => {
    const tCmp = b.createdAtUtc.localeCompare(a.createdAtUtc);
    if (tCmp !== 0) return tCmp;
    return (b.effectiveTo ? 1 : 0) - (a.effectiveTo ? 1 : 0);
  });

  const assignment = matchingAssignments[0];
  const allShifts = store.listShifts(companyId);
  const shift = assignment ? (store.shifts.get(assignment.shiftId) ?? allShifts[0] ?? null) : (allShifts[0] ?? null);
  const weeklyOffDays = assignment?.weeklyOffDays?.length ? assignment.weeklyOffDays : (params.companyWeekendDays ?? ['FRI', 'SAT']);

  // 3. Ramadan check
  const ramadan = store.ramadanConfigs.find(
    (r) =>
      r.companyId === companyId &&
      r.startDate <= dateStr &&
      r.endDate >= dateStr &&
      (r.eligibility === 'all' || r.eligibleEmployeeIds.includes(employeeId)),
  );
  const isRamadan = Boolean(ramadan);

  const baseStart = shift?.startLocal ?? '08:30';
  const baseRequired = shift?.requiredMinutes ?? policy.dailyHours * 60;
  const breakMin = shift?.breakMinutes ?? policy.minBreakMinutes;
  const expectedMinutes = isRamadan ? Math.min(baseRequired, ramadan!.dailyMinutes) : baseRequired;

  // Adjust endLocal if Ramadan reduced hours on fixed/night shift
  const startMin = parseTimeToMinutes(baseStart);
  const effectiveEndLocal = isRamadan
    ? minutesToHHMM(startMin + expectedMinutes)
    : (shift?.endLocal ?? minutesToHHMM(startMin + expectedMinutes + breakMin));

  const isNightCrossMidnight = Boolean(shift?.crossesMidnight || parseTimeToMinutes(effectiveEndLocal) < startMin);

  if (holiday) {
    return {
      employeeId,
      date: dateStr,
      weekday,
      status: 'Holiday',
      shift,
      effectiveStartLocal: baseStart,
      effectiveEndLocal,
      expectedMinutes: 0,
      breakMinutes: 0,
      lateGraceMinutes: shift?.lateGraceMinutes ?? 10,
      earlyLeaveGraceMinutes: shift?.earlyLeaveGraceMinutes ?? 10,
      halfDayThresholdMinutes: shift?.halfDayThresholdMinutes ?? 240,
      overtimeMultiplier: policy.overtimeMultiplier,
      isRamadan,
      isNightCrossMidnight,
      holidayName: holiday.name,
      published: assignment ? assignment.published : true,
    };
  }

  // 4. Remote-site N-on / M-off rotation check (overrides standard weekend if configured)
  if (shift?.type === 'remote_rotation' && shift.rotationOnDays && shift.rotationOffDays) {
    const anchor = shift.rotationAnchorDate || assignment?.effectiveFrom || '2026-01-01';
    const cycle = shift.rotationOnDays + shift.rotationOffDays;
    const delta = ((diffDaysUtc(anchor, dateStr) % cycle) + cycle) % cycle;
    if (delta >= shift.rotationOnDays) {
      return {
        employeeId,
        date: dateStr,
        weekday,
        status: 'RemoteOff',
        shift,
        effectiveStartLocal: baseStart,
        effectiveEndLocal,
        expectedMinutes: 0,
        breakMinutes: 0,
        lateGraceMinutes: shift.lateGraceMinutes,
        earlyLeaveGraceMinutes: shift.earlyLeaveGraceMinutes,
        halfDayThresholdMinutes: shift.halfDayThresholdMinutes,
        overtimeMultiplier: shift.overtimeMultiplier || policy.overtimeMultiplier,
        isRamadan,
        isNightCrossMidnight,
        published: assignment ? assignment.published : true,
      };
    }
    return {
      employeeId,
      date: dateStr,
      weekday,
      status: 'Working',
      shift,
      effectiveStartLocal: baseStart,
      effectiveEndLocal,
      expectedMinutes,
      breakMinutes: breakMin,
      lateGraceMinutes: shift.lateGraceMinutes,
      earlyLeaveGraceMinutes: shift.earlyLeaveGraceMinutes,
      halfDayThresholdMinutes: shift.halfDayThresholdMinutes,
      overtimeMultiplier: shift.overtimeMultiplier || policy.overtimeMultiplier,
      isRamadan,
      isNightCrossMidnight,
      published: assignment ? assignment.published : true,
    };
  }

  // 5. Weekly off check
  if (weeklyOffDays.includes(weekday)) {
    return {
      employeeId,
      date: dateStr,
      weekday,
      status: 'WeeklyOff',
      shift,
      effectiveStartLocal: baseStart,
      effectiveEndLocal,
      expectedMinutes: 0,
      breakMinutes: 0,
      lateGraceMinutes: shift?.lateGraceMinutes ?? 10,
      earlyLeaveGraceMinutes: shift?.earlyLeaveGraceMinutes ?? 10,
      halfDayThresholdMinutes: shift?.halfDayThresholdMinutes ?? 240,
      overtimeMultiplier: shift?.overtimeMultiplier || policy.overtimeMultiplier,
      isRamadan,
      isNightCrossMidnight,
      published: assignment ? assignment.published : true,
    };
  }

  return {
    employeeId,
    date: dateStr,
    weekday,
    status: 'Working',
    shift,
    effectiveStartLocal: baseStart,
    effectiveEndLocal,
    expectedMinutes,
    breakMinutes: breakMin,
    lateGraceMinutes: shift?.lateGraceMinutes ?? 10,
    earlyLeaveGraceMinutes: shift?.earlyLeaveGraceMinutes ?? 10,
    halfDayThresholdMinutes: shift?.halfDayThresholdMinutes ?? 240,
    overtimeMultiplier: shift?.overtimeMultiplier || policy.overtimeMultiplier,
    isRamadan,
    isNightCrossMidnight,
    published: assignment ? assignment.published : true,
  };
}
