import { uuidv7 } from '../crypto.ts';
import type { CheckedZoneSnapshot } from '../store.ts';
import type { ResolvedEmployeeSchedule } from './scheduling.ts';
import { parseTimeToMinutes } from './scheduling.ts';

export type PunchSourceType = 'web' | 'mobile' | 'manual' | 'biometric' | 'kiosk' | 'qr';
export type PunchType = 'check_in' | 'check_out' | 'break_start' | 'break_end';

export type DailyAttendanceStatus =
  | 'Present'
  | 'Late'
  | 'EarlyLeave'
  | 'HalfDay'
  | 'Absent'
  | 'MissingPunch'
  | 'OnLeave'
  | 'Holiday'
  | 'WeeklyOff';

export interface RawPunchInput {
  companyId: string;
  employeeId: string;
  workSiteId: string;
  workDateLocal: string; // YYYY-MM-DD
  siteTimezone: string;
  punchType: PunchType;
  deviceTimeUtc: string;
  serverTimeUtc?: string;
  source: PunchSourceType;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  deviceId: string;
  photoDataUrl?: string;
  idempotencyKey: string;
  remoteNote?: string;
  isMockedLocation?: boolean;
}

export interface RawPunchEvent {
  readonly id: string;
  readonly companyId: string;
  readonly employeeId: string;
  readonly workSiteId: string;
  readonly workDateLocal: string;
  readonly siteTimezone: string;
  readonly punchType: PunchType;
  readonly serverTimeUtc: string;
  readonly deviceTimeUtc: string;
  readonly source: PunchSourceType;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly accuracyMeters?: number;
  readonly deviceId: string;
  readonly photoDataUrl?: string;
  readonly idempotencyKey: string;
  readonly remoteNote?: string;
  readonly riskFlags: string[];
  readonly geofenceInside?: boolean;
  readonly distanceMeters?: number | null;
  readonly checkedZoneId?: string | null;
  readonly checkedZoneName?: string | null;
  readonly checkedZoneSnapshot?: CheckedZoneSnapshot | null;
  readonly needsReview: boolean;
  readonly autoClosed?: boolean;
}

/**
 * PunchSource adapter interface for web, mobile, manual, biometric, kiosk, and QR sources.
 */
export interface PunchSource {
  readonly sourceType: PunchSourceType;
  normalize(raw: Omit<RawPunchInput, 'source'>): RawPunchInput;
}

export class StandardPunchSource implements PunchSource {
  readonly sourceType: PunchSourceType;
  constructor(sourceType: PunchSourceType) {
    this.sourceType = sourceType;
  }
  normalize(raw: Omit<RawPunchInput, 'source'>): RawPunchInput {
    return { ...raw, source: this.sourceType };
  }
}

export interface DailyRecalcHistoryEntry {
  version: number;
  calculatedAtUtc: string;
  reason: string;
  status: DailyAttendanceStatus;
  workedMinutes: number;
  breakMinutes: number;
  overtimeMinutes: number;
}

export interface DailyAttendanceSummary {
  id: string;
  companyId: string;
  employeeId: string;
  workDateLocal: string; // YYYY-MM-DD
  status: DailyAttendanceStatus;
  workedMinutes: number;
  breakMinutes: number;
  overtimeMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  firstCheckInUtc: string | null;
  lastCheckOutUtc: string | null;
  needsReview: boolean;
  version: number;
  recalculatedAtUtc: string;
  history: DailyRecalcHistoryEntry[];
}

export interface LeaveRecord {
  id: string;
  companyId: string;
  employeeId: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;
  type: string;
}

export interface MonthLock {
  companyId: string;
  yearMonth: string; // YYYY-MM
  lockedBy: string;
  lockedAtUtc: string;
}

export function getLocalMinutesOfDay(utcIso: string, timeZone: string): { dateStr: string; minutes: number } {
  const date = new Date(utcIso);
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  const timeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hh = Number(timeParts.find((p) => p.type === 'hour')?.value ?? '0');
  const mm = Number(timeParts.find((p) => p.type === 'minute')?.value ?? '0');
  return { dateStr: dateParts, minutes: hh * 60 + mm };
}

/**
 * Deterministic attendance rules engine deriving daily status and durations.
 */
export function evaluateDailyAttendance(params: {
  schedule: ResolvedEmployeeSchedule;
  punches: RawPunchEvent[];
  onLeave: boolean;
  nowUtc?: string;
}): {
  status: DailyAttendanceStatus;
  workedMinutes: number;
  breakMinutes: number;
  overtimeMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  firstCheckInUtc: string | null;
  lastCheckOutUtc: string | null;
  needsReview: boolean;
} {
  const { schedule, punches, onLeave } = params;
  const sorted = [...punches].sort((a, b) => a.serverTimeUtc.localeCompare(b.serverTimeUtc));

  if (onLeave) {
    return {
      status: 'OnLeave',
      workedMinutes: 0,
      breakMinutes: 0,
      overtimeMinutes: 0,
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      firstCheckInUtc: null,
      lastCheckOutUtc: null,
      needsReview: false,
    };
  }

  if (schedule.status === 'Holiday') {
    return {
      status: 'Holiday',
      workedMinutes: 0,
      breakMinutes: 0,
      overtimeMinutes: 0,
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      firstCheckInUtc: null,
      lastCheckOutUtc: null,
      needsReview: false,
    };
  }

  if (schedule.status === 'WeeklyOff' || schedule.status === 'RemoteOff') {
    if (sorted.length === 0) {
      return {
        status: 'WeeklyOff',
        workedMinutes: 0,
        breakMinutes: 0,
        overtimeMinutes: 0,
        lateMinutes: 0,
        earlyLeaveMinutes: 0,
        firstCheckInUtc: null,
        lastCheckOutUtc: null,
        needsReview: false,
      };
    }
  }

  if (sorted.length === 0) {
    return {
      status: 'Absent',
      workedMinutes: 0,
      breakMinutes: 0,
      overtimeMinutes: 0,
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      firstCheckInUtc: null,
      lastCheckOutUtc: null,
      needsReview: false,
    };
  }

  const checkIns = sorted.filter((p) => p.punchType === 'check_in');
  const checkOuts = sorted.filter((p) => p.punchType === 'check_out');
  const firstCheckIn = checkIns[0] ?? null;
  const lastCheckOut = checkOuts[checkOuts.length - 1] ?? null;

  // Compute break minutes from paired break_start / break_end
  let breakMinutes = 0;
  let openBreakStartMs: number | null = null;
  for (const p of sorted) {
    if (p.punchType === 'break_start') {
      openBreakStartMs = Date.parse(p.serverTimeUtc);
    } else if (p.punchType === 'break_end' && openBreakStartMs !== null) {
      breakMinutes += Math.max(0, Math.round((Date.parse(p.serverTimeUtc) - openBreakStartMs) / 60000));
      openBreakStartMs = null;
    }
  }

  const needsReview = sorted.some((p) => p.needsReview || p.autoClosed || p.riskFlags.length > 0);

  if (!firstCheckIn || !lastCheckOut) {
    return {
      status: 'MissingPunch',
      workedMinutes: 0,
      breakMinutes,
      overtimeMinutes: 0,
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      firstCheckInUtc: firstCheckIn?.serverTimeUtc ?? null,
      lastCheckOutUtc: lastCheckOut?.serverTimeUtc ?? null,
      needsReview: true,
    };
  }

  const grossMinutes = Math.max(0, Math.round((Date.parse(lastCheckOut.serverTimeUtc) - Date.parse(firstCheckIn.serverTimeUtc)) / 60000));
  const workedMinutes = Math.max(0, grossMinutes - breakMinutes);

  // Flexible shift evaluates requiredMinutes rather than fixed start/end
  const isFlexible = schedule.shift?.type === 'flexible';
  let lateMinutes = 0;
  let earlyLeaveMinutes = 0;

  if (!isFlexible && schedule.status === 'Working') {
    const tz = firstCheckIn.siteTimezone || 'Asia/Riyadh';
    const schedStartMin = parseTimeToMinutes(schedule.effectiveStartLocal);
    const schedEndMin = parseTimeToMinutes(schedule.effectiveEndLocal);

    const inLocal = getLocalMinutesOfDay(firstCheckIn.serverTimeUtc, tz);
    let inMin = inLocal.minutes;
    if (schedule.isNightCrossMidnight && inMin < 720 && schedStartMin >= 720) {
      inMin += 1440;
    }
    if (inMin > schedStartMin + schedule.lateGraceMinutes) {
      lateMinutes = inMin - schedStartMin;
    }

    const outLocal = getLocalMinutesOfDay(lastCheckOut.serverTimeUtc, tz);
    let outMin = outLocal.minutes;
    let targetEndMin = schedEndMin;
    if (schedule.isNightCrossMidnight || schedEndMin < schedStartMin) {
      targetEndMin = schedEndMin + 1440;
      if (outMin < schedStartMin) outMin += 1440;
    }
    if (outMin < targetEndMin - schedule.earlyLeaveGraceMinutes) {
      earlyLeaveMinutes = targetEndMin - outMin;
    }
  }

  const expectedMinutes = schedule.status === 'WeeklyOff' || schedule.status === 'RemoteOff' ? 0 : schedule.expectedMinutes;
  const overtimeMinutes =
    schedule.shift?.overtimeEnabled !== false && workedMinutes > expectedMinutes
      ? workedMinutes - expectedMinutes
      : 0;

  let status: DailyAttendanceStatus = 'Present';
  if (schedule.status === 'Working' && workedMinutes > 0 && workedMinutes <= schedule.halfDayThresholdMinutes) {
    status = 'HalfDay';
  } else if (lateMinutes > 0) {
    status = 'Late';
  } else if (earlyLeaveMinutes > 0) {
    status = 'EarlyLeave';
  }

  return {
    status,
    workedMinutes,
    breakMinutes,
    overtimeMinutes,
    lateMinutes,
    earlyLeaveMinutes,
    firstCheckInUtc: firstCheckIn.serverTimeUtc,
    lastCheckOutUtc: lastCheckOut.serverTimeUtc,
    needsReview,
  };
}

export class AttendanceEngineStore {
  readonly rawPunches: RawPunchEvent[] = [];
  private readonly byIdempotency = new Map<string, RawPunchEvent>();
  private readonly summaries = new Map<string, DailyAttendanceSummary>();
  readonly leaves: LeaveRecord[] = [];
  readonly monthLocks = new Map<string, MonthLock>();

  private summaryKey(companyId: string, employeeId: string, workDateLocal: string): string {
    return `${companyId}:${employeeId}:${workDateLocal}`;
  }

  private lockKey(companyId: string, yearMonth: string): string {
    return `${companyId}:${yearMonth}`;
  }

  isMonthLocked(companyId: string, dateOrMonth: string): boolean {
    const ym = dateOrMonth.slice(0, 7);
    return this.monthLocks.has(this.lockKey(companyId, ym));
  }

  lockMonth(companyId: string, yearMonth: string, actorUserId: string): MonthLock {
    const lock: MonthLock = {
      companyId,
      yearMonth,
      lockedBy: actorUserId,
      lockedAtUtc: new Date().toISOString(),
    };
    this.monthLocks.set(this.lockKey(companyId, yearMonth), lock);
    return lock;
  }

  unlockMonth(companyId: string, yearMonth: string): boolean {
    return this.monthLocks.delete(this.lockKey(companyId, yearMonth));
  }

  recordPunch(input: RawPunchInput & {
    riskFlags?: string[];
    geofenceInside?: boolean;
    distanceMeters?: number | null;
    checkedZoneId?: string | null;
    checkedZoneName?: string | null;
    checkedZoneSnapshot?: CheckedZoneSnapshot | null;
    needsReview?: boolean;
    autoClosed?: boolean;
  }): { event: RawPunchEvent; deduplicated: boolean } {
    const idemKey = `${input.companyId}:${input.employeeId}:${input.idempotencyKey}`;
    const existing = this.byIdempotency.get(idemKey);
    if (existing) {
      return { event: existing, deduplicated: true };
    }
    const event: RawPunchEvent = {
      id: uuidv7(),
      companyId: input.companyId,
      employeeId: input.employeeId,
      workSiteId: input.workSiteId,
      workDateLocal: input.workDateLocal,
      siteTimezone: input.siteTimezone,
      punchType: input.punchType,
      serverTimeUtc: input.serverTimeUtc || new Date().toISOString(),
      deviceTimeUtc: input.deviceTimeUtc || new Date().toISOString(),
      source: input.source,
      latitude: input.latitude,
      longitude: input.longitude,
      accuracyMeters: input.accuracyMeters,
      deviceId: input.deviceId || 'web-browser',
      photoDataUrl: input.photoDataUrl,
      idempotencyKey: input.idempotencyKey,
      remoteNote: input.remoteNote,
      riskFlags: input.riskFlags ?? [],
      geofenceInside: input.geofenceInside,
      distanceMeters: input.distanceMeters,
      checkedZoneId: input.checkedZoneId ?? null,
      checkedZoneName: input.checkedZoneName ?? null,
      checkedZoneSnapshot: input.checkedZoneSnapshot ?? null,
      needsReview: Boolean(input.needsReview),
      autoClosed: Boolean(input.autoClosed),
    };
    this.rawPunches.unshift(event);
    this.byIdempotency.set(idemKey, event);
    return { event, deduplicated: false };
  }

  getLastPunchForEmployee(companyId: string, employeeId: string): RawPunchEvent | null {
    return this.rawPunches.find((p) => p.companyId === companyId && p.employeeId === employeeId) ?? null;
  }

  hasSeenDevice(companyId: string, employeeId: string, deviceId: string): boolean {
    return this.rawPunches.some((p) => p.companyId === companyId && p.employeeId === employeeId && p.deviceId === deviceId);
  }

  listPunches(companyId: string, employeeId?: string, workDateLocal?: string): RawPunchEvent[] {
    return this.rawPunches.filter((p) => {
      if (p.companyId !== companyId) return false;
      if (employeeId && p.employeeId !== employeeId) return false;
      if (workDateLocal && p.workDateLocal !== workDateLocal) return false;
      return true;
    });
  }

  recalculateDaily(params: {
    companyId: string;
    employeeId: string;
    workDateLocal: string;
    schedule: ResolvedEmployeeSchedule;
    reason: string;
  }): { ok: true; summary: DailyAttendanceSummary } | { ok: false; error: string } {
    if (this.isMonthLocked(params.companyId, params.workDateLocal)) {
      return { ok: false, error: `Month ${params.workDateLocal.slice(0, 7)} is locked for payroll` };
    }
    const punches = this.listPunches(params.companyId, params.employeeId, params.workDateLocal);
    const onLeave = this.leaves.some(
      (l) =>
        l.companyId === params.companyId &&
        l.employeeId === params.employeeId &&
        l.startDate <= params.workDateLocal &&
        l.endDate >= params.workDateLocal,
    );
    const evalRes = evaluateDailyAttendance({
      schedule: params.schedule,
      punches,
      onLeave,
    });
    const k = this.summaryKey(params.companyId, params.employeeId, params.workDateLocal);
    const prev = this.summaries.get(k);
    const version = (prev?.version ?? 0) + 1;
    const nowIso = new Date().toISOString();
    const historyEntry: DailyRecalcHistoryEntry = {
      version,
      calculatedAtUtc: nowIso,
      reason: params.reason,
      status: evalRes.status,
      workedMinutes: evalRes.workedMinutes,
      breakMinutes: evalRes.breakMinutes,
      overtimeMinutes: evalRes.overtimeMinutes,
    };
    const summary: DailyAttendanceSummary = {
      id: prev?.id ?? uuidv7(),
      companyId: params.companyId,
      employeeId: params.employeeId,
      workDateLocal: params.workDateLocal,
      ...evalRes,
      version,
      recalculatedAtUtc: nowIso,
      history: [...(prev?.history ?? []), historyEntry],
    };
    this.summaries.set(k, summary);
    return { ok: true, summary };
  }

  listSummaries(companyId: string, employeeId?: string, yearMonth?: string): DailyAttendanceSummary[] {
    return Array.from(this.summaries.values())
      .filter((s) => {
        if (s.companyId !== companyId) return false;
        if (employeeId && s.employeeId !== employeeId) return false;
        if (yearMonth && !s.workDateLocal.startsWith(yearMonth)) return false;
        return true;
      })
      .sort((a, b) => b.workDateLocal.localeCompare(a.workDateLocal));
  }

  findOpenMissedCheckouts(companyId: string, maxOpenHours = 12, nowMs = Date.now()): RawPunchEvent[] {
    const byEmpDate = new Map<string, RawPunchEvent[]>();
    for (const p of this.rawPunches) {
      if (p.companyId !== companyId) continue;
      const k = `${p.employeeId}:${p.workDateLocal}`;
      const list = byEmpDate.get(k) ?? [];
      list.push(p);
      byEmpDate.set(k, list);
    }
    const openCheckIns: RawPunchEvent[] = [];
    for (const list of byEmpDate.values()) {
      const hasIn = list.find((p) => p.punchType === 'check_in');
      const hasOut = list.find((p) => p.punchType === 'check_out');
      if (hasIn && !hasOut && nowMs - Date.parse(hasIn.serverTimeUtc) >= maxOpenHours * 3600_000) {
        openCheckIns.push(hasIn);
      }
    }
    return openCheckIns;
  }
}
