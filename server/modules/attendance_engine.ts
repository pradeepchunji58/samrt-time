import { uuidv7 } from '../crypto.ts';
import type { CheckedZoneSnapshot } from '../store.ts';
import type { ResolvedEmployeeSchedule } from './scheduling.ts';
import { parseTimeToMinutes } from './scheduling.ts';

export type PunchSourceType = 'web' | 'mobile' | 'manual' | 'biometric' | 'kiosk' | 'qr' | 'Appeal' | 'emulator';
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
  sourceLabel?: string;
  isEmulator?: boolean;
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
  readonly sourceLabel?: string;
  readonly isEmulator?: boolean;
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
  superseded?: boolean;
  supersededAtUtc?: string;
  supersededByBatchId?: string;
}

export type BulkDayStatus = 'Full Day' | 'Off Day' | 'Absent';

export interface BulkAttendanceDayRecord {
  id: string;
  companyId: string;
  employeeId: string;
  workSiteId: string;
  workDateLocal: string;
  status: BulkDayStatus;
  checkInLocal?: string;
  checkOutLocal?: string;
  checkInUtc?: string;
  checkOutUtc?: string;
  source: 'manual';
  sourceLabel: 'Manual (Bulk)';
  bulkNote: string;
  rowNote?: string;
  combinedNote: string;
  batchId: string;
  idempotencyKey: string;
  actorUserId: string;
  actorName: string;
  savedAtUtc: string;
  attendanceRecordId?: string;
  supersededAtUtc?: string;
  supersededByBatchId?: string;
  supersededByUserId?: string;
}

export interface BulkAttendanceItemOutcome {
  employeeId: string;
  employeeName?: string;
  workDateLocal: string;
  action: 'created' | 'replaced' | 'skipped' | 'failed';
  status?: BulkDayStatus;
  calculatedStatus?: DailyAttendanceStatus;
  workedMinutes?: number;
  lateMinutes?: number;
  overtimeMinutes?: number;
  attendanceRecordId?: string;
  reason?: string;
}

export interface BulkAttendanceSaveBatchResult {
  batchId: string;
  idempotencyKey: string;
  deduplicated: boolean;
  created: number;
  replaced: number;
  skipped: number;
  failed: number;
  items: BulkAttendanceItemOutcome[];
  failures: Array<{ employeeId: string; employeeName?: string; workDateLocal: string; reason: string }>;
  savedAtUtc: string;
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

export type DailyApprovalState =
  | 'Pending'
  | 'Approved by Project Admin'
  | 'Approved by Project Manager'
  | 'Rejected'
  | 'Returned';

export type ApprovalExceptionCode =
  | 'outside_zone'
  | 'field_activity'
  | 'missing_punch'
  | 'low_accuracy'
  | 'flagged_risk';

export interface DailyApprovalCorrection {
  id: string;
  correctedBy: string;
  correctedByName: string;
  correctedByRole: string;
  correctedAtUtc: string;
  previousState: DailyApprovalState;
  nextState: DailyApprovalState;
  reason: string;
}

export interface DailyApprovalRecord {
  id: string;
  companyId: string;
  employeeId: string;
  employeeName: string;
  employeeCode?: string;
  workSiteId: string;
  workSiteName: string;
  workDateLocal: string; // YYYY-MM-DD
  attendanceRecordId?: string;
  state: DailyApprovalState;
  stagesRequired: 1 | 2;
  exceptionFlags: ApprovalExceptionCode[];
  hasException: boolean;
  workedMinutes: number;
  source?: PunchSourceType;
  sourceLabel?: string;
  isEmulator?: boolean;
  stage1By?: string;
  stage1ByName?: string;
  stage1AtUtc?: string;
  stage2By?: string;
  stage2ByName?: string;
  stage2AtUtc?: string;
  returnedBy?: string;
  returnedByName?: string;
  returnedComment?: string;
  returnedAtUtc?: string;
  rejectedBy?: string;
  rejectedByName?: string;
  rejectedReason?: string;
  rejectedAtUtc?: string;
  lockedForPayroll: boolean;
  corrections: DailyApprovalCorrection[];
  updatedAtUtc: string;
}

export type FieldActivityCategory = 'Field visit' | 'Government office' | 'Client site' | 'Other';
export const FIELD_ACTIVITY_CATEGORIES: FieldActivityCategory[] = [
  'Field visit',
  'Government office',
  'Client site',
  'Other',
];
export type FieldActivityStatus = 'Pending' | 'Approved' | 'Rejected';

export interface FieldActivityRequest {
  id: string;
  companyId: string;
  employeeId: string;
  employeeName: string;
  employeeCode?: string;
  workSiteId: string;
  workSiteName: string;
  workDateLocal: string;
  punchId?: string;
  attendanceRecordId?: string;
  punchType: PunchType;
  category: FieldActivityCategory;
  comment: string;
  attachmentFileId?: string;
  attachmentName?: string;
  attachmentDataUrl?: string;
  latitude?: number;
  longitude?: number;
  distanceMeters?: number | null;
  status: FieldActivityStatus;
  approverRole: 'ProjectManager' | 'ProjectAdmin' | 'HR';
  reviewedBy?: string;
  reviewedByName?: string;
  reviewComment?: string;
  reviewedAtUtc?: string;
  createdAtUtc: string;
}

export interface WorkflowNotification {
  id: string;
  companyId: string;
  recipientUserId: string;
  title: string;
  message: string;
  category: 'field_activity' | 'approval' | 'photo';
  relatedId?: string;
  createdAtUtc: string;
  readAtUtc?: string;
}

function parseIpv4Int(rawIp: string): number | null {
  let clean = rawIp.trim();
  if (clean.startsWith('::ffff:')) {
    clean = clean.slice(7);
  }
  if (clean === '::1') clean = '127.0.0.1';
  const parts = clean.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const oct = Number(part);
    if (oct < 0 || oct > 255) return null;
    num = (num << 8) | oct;
  }
  return num >>> 0;
}

export function isValidCidrOrIp(cidr: string): boolean {
  const clean = cidr.trim();
  if (!clean) return false;
  const [ipPart, prefixPart] = clean.split('/');
  if (parseIpv4Int(ipPart) === null) return false;
  if (prefixPart === undefined) return true;
  if (!/^\d{1,2}$/.test(prefixPart)) return false;
  const prefix = Number(prefixPart);
  return prefix >= 0 && prefix <= 32;
}

export function isIpInCidr(ip: string, cidr: string): boolean {
  const ipNum = parseIpv4Int(ip);
  if (ipNum === null) return false;
  const [netPart, prefixPart] = cidr.trim().split('/');
  const netNum = parseIpv4Int(netPart);
  if (netNum === null) return false;
  const prefix = prefixPart === undefined ? 32 : Number(prefixPart);
  if (!Number.isFinite(prefix) || prefix < 0 || prefix > 32) return false;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

export function isIpAllowedInCidrs(clientIp: string, cidrs?: string[]): boolean {
  if (!cidrs || cidrs.length === 0) return false;
  return cidrs.some((cidr) => isIpInCidr(clientIp, cidr));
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
  fieldActivities?: FieldActivityRequest[];
  bulkOverride?: BulkAttendanceDayRecord | null;
  overrideLeave?: boolean;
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
  const { schedule, punches, onLeave, fieldActivities, bulkOverride, overrideLeave } = params;
  const sorted = [...punches].filter((p) => !p.superseded).sort((a, b) => a.serverTimeUtc.localeCompare(b.serverTimeUtc));

  if (bulkOverride?.status === 'Off Day') {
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

  if (bulkOverride?.status === 'Absent') {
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

  const isBulkFullDay = bulkOverride?.status === 'Full Day';

  if (onLeave && !overrideLeave && !isBulkFullDay) {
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

  if (schedule.status === 'Holiday' && !isBulkFullDay) {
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

  if ((schedule.status === 'WeeklyOff' || schedule.status === 'RemoteOff') && !isBulkFullDay) {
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

  const hasApprovedFieldActivity = Boolean(
    fieldActivities?.some((fa) => fa.status === 'Approved'),
  );
  const hasRejectedFieldActivity = Boolean(
    fieldActivities?.some((fa) => fa.status === 'Rejected'),
  );
  const hasUnresolvedRisk = sorted.some((p) => {
    if (p.autoClosed) return true;
    if (p.riskFlags.length === 0 && !p.needsReview) return false;
    const onlyZoneFlags = p.riskFlags.every(
      (f) => f === 'outside_zone' || f === 'outside_geofence' || f === 'remote_no_biometric' || f === 'field_activity',
    );
    if (onlyZoneFlags && hasApprovedFieldActivity && !hasRejectedFieldActivity) {
      return false;
    }
    return true;
  });
  const needsReview = hasRejectedFieldActivity || hasUnresolvedRisk;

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

  const expectedMinutes =
    bulkOverride?.status === 'Full Day'
      ? schedule.expectedMinutes || (schedule.shift?.requiredMinutes ?? 480)
      : schedule.status === 'WeeklyOff' || schedule.status === 'RemoteOff'
        ? 0
        : schedule.expectedMinutes;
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
  readonly summaries = new Map<string, DailyAttendanceSummary>();
  readonly leaves: LeaveRecord[] = [];
  readonly monthLocks = new Map<string, MonthLock>();
  readonly dailyApprovals = new Map<string, DailyApprovalRecord>();
  readonly fieldActivities = new Map<string, FieldActivityRequest>();
  readonly notifications: WorkflowNotification[] = [];
  readonly bulkDays = new Map<string, BulkAttendanceDayRecord>();
  readonly bulkHistory: BulkAttendanceDayRecord[] = [];
  readonly bulkBatches = new Map<string, BulkAttendanceSaveBatchResult>();

  summaryKey(companyId: string, employeeId: string, workDateLocal: string): string {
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
    sourceLabel?: string;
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
    const isEmu = Boolean(input.isEmulator || input.source === 'emulator');
    const resolvedLabel = input.sourceLabel || (isEmu ? 'Emulator (test)' : undefined);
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
      ...(resolvedLabel ? { sourceLabel: resolvedLabel } : {}),
      ...(isEmu ? { isEmulator: true } : {}),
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
    return this.rawPunches.find((p) => p.companyId === companyId && p.employeeId === employeeId && !p.superseded) ?? null;
  }

  hasSeenDevice(companyId: string, employeeId: string, deviceId: string): boolean {
    return this.rawPunches.some((p) => p.companyId === companyId && p.employeeId === employeeId && p.deviceId === deviceId);
  }

  listPunches(companyId: string, employeeId?: string, workDateLocal?: string, includeSuperseded = false): RawPunchEvent[] {
    return this.rawPunches.filter((p) => {
      if (p.companyId !== companyId) return false;
      if (!includeSuperseded && p.superseded) return false;
      if (employeeId && p.employeeId !== employeeId) return false;
      if (workDateLocal && p.workDateLocal !== workDateLocal) return false;
      return true;
    });
  }

  getSummary(companyId: string, employeeId: string, workDateLocal: string): DailyAttendanceSummary | null {
    return this.summaries.get(this.summaryKey(companyId, employeeId, workDateLocal)) ?? null;
  }

  recalculateDaily(params: {
    companyId: string;
    employeeId: string;
    workDateLocal: string;
    schedule: ResolvedEmployeeSchedule;
    reason: string;
    overrideLeave?: boolean;
  }): { ok: true; summary: DailyAttendanceSummary } | { ok: false; error: string } {
    if (this.isMonthLocked(params.companyId, params.workDateLocal)) {
      return { ok: false, error: `Month ${params.workDateLocal.slice(0, 7)} is locked for payroll` };
    }
    const punches = this.listPunches(params.companyId, params.employeeId, params.workDateLocal, false);
    const onLeave = this.leaves.some(
      (l) =>
        l.companyId === params.companyId &&
        l.employeeId === params.employeeId &&
        l.startDate <= params.workDateLocal &&
        l.endDate >= params.workDateLocal,
    );
    const fieldActs = Array.from(this.fieldActivities.values()).filter(
      (fa) =>
        fa.companyId === params.companyId &&
        fa.employeeId === params.employeeId &&
        fa.workDateLocal === params.workDateLocal,
    );
    const k = this.summaryKey(params.companyId, params.employeeId, params.workDateLocal);
    const bulkOverride = this.bulkDays.get(k) ?? null;
    const evalRes = evaluateDailyAttendance({
      schedule: params.schedule,
      punches,
      onLeave,
      fieldActivities: fieldActs,
      bulkOverride,
      overrideLeave: params.overrideLeave ?? Boolean(bulkOverride),
    });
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
      if (p.companyId !== companyId || p.superseded) continue;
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

  upsertDailyApproval(input: {
    companyId: string;
    employeeId: string;
    employeeName: string;
    employeeCode?: string;
    workSiteId: string;
    workSiteName: string;
    workDateLocal: string;
    attendanceRecordId?: string;
    stagesRequired: 1 | 2;
    exceptionFlags?: ApprovalExceptionCode[];
    workedMinutes?: number;
    source?: PunchSourceType;
    sourceLabel?: string;
    isEmulator?: boolean;
  }): DailyApprovalRecord {
    const key = this.summaryKey(input.companyId, input.employeeId, input.workDateLocal);
    const prev = this.dailyApprovals.get(key);
    const mergedFlags = Array.from(new Set([...(prev?.exceptionFlags ?? []), ...(input.exceptionFlags ?? [])]));
    const nowIso = new Date().toISOString();
    const resolvedSource = input.source ?? prev?.source;
    const isEmu = Boolean(input.isEmulator ?? prev?.isEmulator ?? resolvedSource === 'emulator');
    const resolvedLabel = input.sourceLabel || prev?.sourceLabel || (isEmu ? 'Emulator (test)' : undefined);
    const record: DailyApprovalRecord = {
      id: prev?.id ?? uuidv7(),
      companyId: input.companyId,
      employeeId: input.employeeId,
      employeeName: input.employeeName,
      employeeCode: input.employeeCode ?? prev?.employeeCode,
      workSiteId: input.workSiteId,
      workSiteName: input.workSiteName,
      workDateLocal: input.workDateLocal,
      attendanceRecordId: input.attendanceRecordId ?? prev?.attendanceRecordId,
      state: prev?.state ?? 'Pending',
      stagesRequired: input.stagesRequired,
      exceptionFlags: mergedFlags,
      hasException: mergedFlags.length > 0,
      workedMinutes: input.workedMinutes ?? prev?.workedMinutes ?? 0,
      source: resolvedSource,
      ...(resolvedLabel ? { sourceLabel: resolvedLabel } : {}),
      ...(isEmu ? { isEmulator: true } : {}),
      stage1By: prev?.stage1By,
      stage1ByName: prev?.stage1ByName,
      stage1AtUtc: prev?.stage1AtUtc,
      stage2By: prev?.stage2By,
      stage2ByName: prev?.stage2ByName,
      stage2AtUtc: prev?.stage2AtUtc,
      returnedBy: prev?.returnedBy,
      returnedByName: prev?.returnedByName,
      returnedComment: prev?.returnedComment,
      returnedAtUtc: prev?.returnedAtUtc,
      rejectedBy: prev?.rejectedBy,
      rejectedByName: prev?.rejectedByName,
      rejectedReason: prev?.rejectedReason,
      rejectedAtUtc: prev?.rejectedAtUtc,
      lockedForPayroll: prev?.lockedForPayroll ?? false,
      corrections: prev?.corrections ?? [],
      updatedAtUtc: nowIso,
    };
    this.dailyApprovals.set(key, record);
    return record;
  }

  listDailyApprovals(params: {
    companyId: string;
    allowedProjectIds?: Set<string> | null;
    workSiteId?: string;
    dateFrom?: string;
    dateTo?: string;
    state?: DailyApprovalState;
  }): DailyApprovalRecord[] {
    return Array.from(this.dailyApprovals.values())
      .filter((item) => {
        if (item.companyId !== params.companyId) return false;
        if (params.allowedProjectIds && !params.allowedProjectIds.has(item.workSiteId)) return false;
        if (params.workSiteId && item.workSiteId !== params.workSiteId) return false;
        if (params.dateFrom && item.workDateLocal < params.dateFrom) return false;
        if (params.dateTo && item.workDateLocal > params.dateTo) return false;
        if (params.state && item.state !== params.state) return false;
        return true;
      })
      .sort((a, b) => {
        // Exceptions appear FIRST in Stage 1 review queue
        if (a.hasException !== b.hasException) return a.hasException ? -1 : 1;
        if (a.workDateLocal !== b.workDateLocal) return b.workDateLocal.localeCompare(a.workDateLocal);
        return a.employeeName.localeCompare(b.employeeName);
      });
  }

  approveStage1(params: {
    companyId: string;
    id: string;
    actorUserId: string;
    actorName: string;
    stagesRequired: 1 | 2;
  }): { ok: true; record: DailyApprovalRecord } | { ok: false; code: string; error: string } {
    const rec = Array.from(this.dailyApprovals.values()).find(
      (r) => r.companyId === params.companyId && r.id === params.id,
    );
    if (!rec) return { ok: false, code: 'NOT_FOUND', error: 'Daily approval record not found' };
    if (rec.lockedForPayroll) {
      return { ok: false, code: 'LOCKED_FOR_PAYROLL', error: 'Day is locked for payroll; use reasoned correction' };
    }
    const nowIso = new Date().toISOString();
    rec.stage1By = params.actorUserId;
    rec.stage1ByName = params.actorName;
    rec.stage1AtUtc = nowIso;
    rec.returnedBy = undefined;
    rec.returnedByName = undefined;
    rec.returnedComment = undefined;
    rec.returnedAtUtc = undefined;
    if (params.stagesRequired === 1) {
      rec.state = 'Approved by Project Manager';
      rec.stage2By = params.actorUserId;
      rec.stage2ByName = params.actorName;
      rec.stage2AtUtc = nowIso;
      rec.lockedForPayroll = true;
    } else {
      rec.state = 'Approved by Project Admin';
    }
    rec.updatedAtUtc = nowIso;
    return { ok: true, record: rec };
  }

  approveStage2(params: {
    companyId: string;
    ids: string[];
    actorUserId: string;
    actorName: string;
  }): { updated: DailyApprovalRecord[]; skipped: Array<{ id: string; reason: string }> } {
    const updated: DailyApprovalRecord[] = [];
    const skipped: Array<{ id: string; reason: string }> = [];
    const nowIso = new Date().toISOString();
    for (const id of params.ids) {
      const rec = Array.from(this.dailyApprovals.values()).find(
        (r) => r.companyId === params.companyId && r.id === id,
      );
      if (!rec) {
        skipped.push({ id, reason: 'Not found' });
        continue;
      }
      if (rec.lockedForPayroll) {
        skipped.push({ id, reason: 'Already locked for payroll' });
        continue;
      }
      if (rec.stagesRequired === 2 && rec.state !== 'Approved by Project Admin') {
        skipped.push({ id, reason: `Stage 1 Project Admin approval required first (current state: ${rec.state})` });
        continue;
      }
      rec.state = 'Approved by Project Manager';
      rec.stage2By = params.actorUserId;
      rec.stage2ByName = params.actorName;
      rec.stage2AtUtc = nowIso;
      rec.lockedForPayroll = true;
      rec.updatedAtUtc = nowIso;
      updated.push(rec);
    }
    return { updated, skipped };
  }

  returnToProjectAdmin(params: {
    companyId: string;
    id: string;
    actorUserId: string;
    actorName: string;
    comment: string;
  }): { ok: true; record: DailyApprovalRecord } | { ok: false; code: string; error: string } {
    const rec = Array.from(this.dailyApprovals.values()).find(
      (r) => r.companyId === params.companyId && r.id === params.id,
    );
    if (!rec) return { ok: false, code: 'NOT_FOUND', error: 'Daily approval record not found' };
    if (rec.lockedForPayroll) {
      return { ok: false, code: 'LOCKED_FOR_PAYROLL', error: 'Day is locked for payroll; use reasoned correction' };
    }
    const nowIso = new Date().toISOString();
    rec.state = 'Returned';
    rec.returnedBy = params.actorUserId;
    rec.returnedByName = params.actorName;
    rec.returnedComment = params.comment.trim();
    rec.returnedAtUtc = nowIso;
    rec.updatedAtUtc = nowIso;
    return { ok: true, record: rec };
  }

  rejectDailyApproval(params: {
    companyId: string;
    id: string;
    actorUserId: string;
    actorName: string;
    reason: string;
  }): { ok: true; record: DailyApprovalRecord } | { ok: false; code: string; error: string } {
    const rec = Array.from(this.dailyApprovals.values()).find(
      (r) => r.companyId === params.companyId && r.id === params.id,
    );
    if (!rec) return { ok: false, code: 'NOT_FOUND', error: 'Daily approval record not found' };
    if (rec.lockedForPayroll) {
      return { ok: false, code: 'LOCKED_FOR_PAYROLL', error: 'Day is locked for payroll; use reasoned correction' };
    }
    const nowIso = new Date().toISOString();
    rec.state = 'Rejected';
    rec.rejectedBy = params.actorUserId;
    rec.rejectedByName = params.actorName;
    rec.rejectedReason = params.reason.trim();
    rec.rejectedAtUtc = nowIso;
    rec.updatedAtUtc = nowIso;
    return { ok: true, record: rec };
  }

  correctLockedApproval(params: {
    companyId: string;
    id: string;
    actorUserId: string;
    actorName: string;
    actorRole: string;
    nextState: DailyApprovalState;
    reason: string;
  }): { ok: true; record: DailyApprovalRecord } | { ok: false; code: string; error: string } {
    const rec = Array.from(this.dailyApprovals.values()).find(
      (r) => r.companyId === params.companyId && r.id === params.id,
    );
    if (!rec) return { ok: false, code: 'NOT_FOUND', error: 'Daily approval record not found' };
    const cleanReason = params.reason.trim();
    if (cleanReason.length < 5) {
      return { ok: false, code: 'REASON_REQUIRED', error: 'A detailed correction reason (at least 5 characters) is required' };
    }
    const nowIso = new Date().toISOString();
    const prev = rec.state;
    rec.corrections.push({
      id: uuidv7(),
      correctedBy: params.actorUserId,
      correctedByName: params.actorName,
      correctedByRole: params.actorRole,
      correctedAtUtc: nowIso,
      previousState: prev,
      nextState: params.nextState,
      reason: cleanReason,
    });
    rec.state = params.nextState;
    rec.lockedForPayroll = params.nextState === 'Approved by Project Manager';
    rec.updatedAtUtc = nowIso;
    return { ok: true, record: rec };
  }

  createFieldActivity(input: Omit<FieldActivityRequest, 'id' | 'status' | 'createdAtUtc'>): FieldActivityRequest {
    const rec: FieldActivityRequest = {
      ...input,
      id: uuidv7(),
      status: 'Pending',
      createdAtUtc: new Date().toISOString(),
    };
    this.fieldActivities.set(rec.id, rec);
    return rec;
  }

  listFieldActivities(params: {
    companyId: string;
    allowedProjectIds?: Set<string> | null;
    employeeId?: string;
    status?: FieldActivityStatus;
  }): FieldActivityRequest[] {
    return Array.from(this.fieldActivities.values())
      .filter((fa) => {
        if (fa.companyId !== params.companyId) return false;
        if (params.allowedProjectIds && !params.allowedProjectIds.has(fa.workSiteId)) return false;
        if (params.employeeId && fa.employeeId !== params.employeeId) return false;
        if (params.status && fa.status !== params.status) return false;
        return true;
      })
      .sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
  }

  reviewFieldActivity(params: {
    companyId: string;
    id: string;
    decision: 'Approved' | 'Rejected';
    actorUserId: string;
    actorName: string;
    comment?: string;
  }): { ok: true; record: FieldActivityRequest } | { ok: false; code: string; error: string } {
    const rec = this.fieldActivities.get(params.id);
    if (!rec || rec.companyId !== params.companyId) {
      return { ok: false, code: 'NOT_FOUND', error: 'Field activity request not found' };
    }
    rec.status = params.decision;
    rec.reviewedBy = params.actorUserId;
    rec.reviewedByName = params.actorName;
    rec.reviewComment = params.comment?.trim() || undefined;
    rec.reviewedAtUtc = new Date().toISOString();
    return { ok: true, record: rec };
  }

  pushNotification(n: Omit<WorkflowNotification, 'id' | 'createdAtUtc'>): WorkflowNotification {
    const entry: WorkflowNotification = {
      ...n,
      id: uuidv7(),
      createdAtUtc: new Date().toISOString(),
    };
    this.notifications.unshift(entry);
    return entry;
  }

  listNotifications(companyId: string, userId: string): WorkflowNotification[] {
    return this.notifications.filter((n) => n.companyId === companyId && n.recipientUserId === userId);
  }
}
