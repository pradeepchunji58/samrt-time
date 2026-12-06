import { uuidv7 } from '../crypto.ts';
import type { AppContext } from '../app-context.ts';
import type { AttendanceRecord, Company, EmployeeRecord, WorkSite } from '../store.ts';
import type {
  BulkAttendanceDayRecord,
  BulkAttendanceItemOutcome,
  BulkAttendanceSaveBatchResult,
  BulkDayStatus,
  DailyAttendanceSummary,
  RawPunchEvent,
} from './attendance_engine.ts';
import { parseTimeToMinutes, resolveEmployeeSchedule, weekdayCodeFromDate } from './scheduling.ts';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidIsoDate(s: string): boolean {
  if (!ISO_DATE_RE.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function isValidHHMM(s: string): boolean {
  return HHMM_RE.test((s || '').trim());
}

export function addDaysIso(dateStr: string, delta: number): string {
  const ms = Date.parse(`${dateStr}T12:00:00Z`) + delta * 86400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

export function localDateInTimezone(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Asia/Riyadh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }
}

/**
 * Converts a local date ("YYYY-MM-DD") and local time ("HH:MM") in an IANA timezone to a UTC ISO string.
 * Uses iterative Intl offset refinement so DST boundaries remain accurate without external packages.
 */
export function zonedLocalDateTimeToUtcIso(dateStr: string, hhmm: string, timeZone: string): string {
  const [yr, mo, dy] = dateStr.split('-').map(Number);
  const [hr, mn] = hhmm.split(':').map(Number);
  const targetUtcAsNaiveMs = Date.UTC(yr, mo - 1, dy, hr, mn, 0, 0);
  const tz = timeZone || 'Asia/Riyadh';

  let candidateMs = targetUtcAsNaiveMs;
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(new Date(candidateMs));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
    let pHour = get('hour');
    if (pHour === 24) pHour = 0;
    const localInTzAsUtcMs = Date.UTC(get('year'), get('month') - 1, get('day'), pHour, get('minute'), 0, 0);
    const diffMs = targetUtcAsNaiveMs - localInTzAsUtcMs;
    if (diffMs === 0) break;
    candidateMs += diffMs;
  }
  return new Date(candidateMs).toISOString();
}

export function formatUtcToLocalHHMM(utcIso: string, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone || 'Asia/Riyadh',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(utcIso));
    let hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
    if (hh === '24') hh = '00';
    const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
    return `${hh.padStart(2, '0')}:${mm.padStart(2, '0')}`;
  } catch {
    return utcIso.slice(11, 16);
  }
}

export function formatHHMM24To12Label(hhmm: string): string {
  if (!isValidHHMM(hhmm)) return hhmm;
  const [hStr, mStr] = hhmm.split(':');
  const h24 = Number(hStr);
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${mStr} ${period}`;
}

export interface BulkCalendarDayMeta {
  date: string;
  weekday: string;
  isWeeklyOff: boolean;
  isHoliday: boolean;
  holidayName?: string;
  isFuture: boolean;
  isMonthLocked: boolean;
}

export function getBulkCalendarMeta(params: {
  ctx: AppContext;
  company: Company;
  yearMonth: string;
  workSiteId?: string;
}): { yearMonth: string; todayLocal: string; days: BulkCalendarDayMeta[] } {
  const { ctx, company, yearMonth, workSiteId } = params;
  const [yStr, mStr] = yearMonth.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const tz = company.defaultTimezone || 'Asia/Riyadh';
  const todayLocal = localDateInTimezone(new Date(), tz);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const weekendDays = company.weekendDays?.length ? company.weekendDays : ['FRI', 'SAT'];
  const holidays = ctx.scheduling.listHolidays(company.id);

  const days: BulkCalendarDayMeta[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${yStr}-${mStr}-${String(d).padStart(2, '0')}`;
    const weekday = weekdayCodeFromDate(date);
    const holiday = holidays.find(
      (h) => h.date === date && (h.siteId === 'all' || (workSiteId && h.siteId === workSiteId)),
    );
    days.push({
      date,
      weekday,
      isWeeklyOff: weekendDays.includes(weekday),
      isHoliday: Boolean(holiday),
      ...(holiday ? { holidayName: holiday.name } : {}),
      isFuture: date > todayLocal,
      isMonthLocked: ctx.attendanceEngine.isMonthLocked(company.id, date),
    });
  }
  return { yearMonth, todayLocal, days };
}

export interface BulkAttendanceDayCellDTO {
  workDateLocal: string;
  weekday: string;
  hasRecord: boolean;
  currentStatus: string;
  currentKind: 'present' | 'late' | 'off' | 'absent' | 'leave' | 'holiday' | 'unmarked';
  isWeeklyOff: boolean;
  isHoliday: boolean;
  holidayName?: string;
  isOnLeave: boolean;
  isLocked: boolean;
  isFuture: boolean;
  checkInLocal: string;
  checkOutLocal: string;
  note: string;
  sourceLabel?: string;
  crossesMidnight: boolean;
}

export interface BulkAttendanceRowDTO {
  employeeId: string;
  employeeRecordId: string;
  employeeCode: string;
  fullName: string;
  fullNameAr?: string;
  department: string;
  workSiteId: string;
  workSiteName: string;
  siteTimezone: string;
  shiftId: string;
  shiftName: string;
  shiftStartLocal: string;
  shiftEndLocal: string;
  shiftStartDisplay: string;
  shiftEndDisplay: string;
  markedCount: number;
  totalSelectedDates: number;
  summaryText: string;
  primaryStatusKind: BulkAttendanceDayCellDTO['currentKind'];
  defaultCheckInLocal: string;
  defaultCheckOutLocal: string;
  defaultNote: string;
  hasLockedDay: boolean;
  hasOnLeaveDay: boolean;
  days: BulkAttendanceDayCellDTO[];
}

export interface BulkAttendanceGridResponse {
  dates: string[];
  todayLocal: string;
  allowFutureBulkAttendance: boolean;
  recordFilter: 'unmarked' | 'marked';
  departments: string[];
  sites: Array<{ id: string; code?: string; name: string; nameAr?: string; timezone: string }>;
  pagination: {
    page: number;
    pageSize: number;
    totalEmployees: number;
    totalPages: number;
  };
  items: BulkAttendanceRowDTO[];
}

function getAttendanceRecordLocalDate(rec: AttendanceRecord, fallbackTz: string): string {
  if (rec.workDateLocal && isValidIsoDate(rec.workDateLocal)) {
    return rec.workDateLocal;
  }
  return localDateInTimezone(new Date(rec.checkInUtc), rec.siteTimezone || fallbackTz);
}

function resolveEmployeeSiteAndShift(params: {
  ctx: AppContext;
  company: Company;
  emp: EmployeeRecord;
  siteMap: Map<string, WorkSite>;
  dateStr: string;
}) {
  const { ctx, company, emp, siteMap, dateStr } = params;
  const site = siteMap.get(emp.workSiteId) ?? null;
  const tz = site?.timezone || company.defaultTimezone || 'Asia/Riyadh';
  const schedule = resolveEmployeeSchedule({
    store: ctx.scheduling,
    companyId: company.id,
    employeeId: emp.userId,
    dateStr,
    siteId: emp.workSiteId,
    companyWeekendDays: company.weekendDays,
  });
  const empShift = emp.shiftId ? ctx.scheduling.shifts.get(emp.shiftId) : undefined;
  const hasExplicitAssignment = ctx.scheduling.assignments.some(
    (a) =>
      a.companyId === company.id &&
      a.employeeId === emp.userId &&
      a.effectiveFrom <= dateStr &&
      (!a.effectiveTo || a.effectiveTo >= dateStr),
  );
  const startLocal = hasExplicitAssignment
    ? schedule.effectiveStartLocal
    : empShift?.startLocal || site?.shiftStartLocal || schedule.effectiveStartLocal || company.defaultShift?.startLocal || '08:30';
  const endLocal = hasExplicitAssignment
    ? schedule.effectiveEndLocal
    : empShift?.endLocal || site?.shiftEndLocal || schedule.effectiveEndLocal || company.defaultShift?.endLocal || '17:00';
  const shiftName =
    hasExplicitAssignment && schedule.shift
      ? schedule.shift.name
      : empShift?.name || (site?.defaultShiftId ? ctx.scheduling.shifts.get(site.defaultShiftId)?.name : undefined) || schedule.shift?.name || 'General Shift';
  const shiftId = (hasExplicitAssignment ? schedule.shift?.id : empShift?.id) || schedule.shift?.id || 'default';

  if (!hasExplicitAssignment) {
    const resolvedShift =
      empShift || (site?.defaultShiftId ? ctx.scheduling.shifts.get(site.defaultShiftId) : undefined);
    schedule.shift = resolvedShift ?? schedule.shift;
    schedule.effectiveStartLocal = startLocal;
    schedule.effectiveEndLocal = endLocal;
    const sMin = parseTimeToMinutes(startLocal);
    const eMin = parseTimeToMinutes(endLocal);
    schedule.isNightCrossMidnight = Boolean(resolvedShift?.crossesMidnight) || eMin < sMin;
    if (resolvedShift) {
      schedule.expectedMinutes = resolvedShift.requiredMinutes;
      schedule.lateGraceMinutes = resolvedShift.lateGraceMinutes;
      schedule.earlyLeaveGraceMinutes = resolvedShift.earlyLeaveGraceMinutes;
      schedule.halfDayThresholdMinutes = resolvedShift.halfDayThresholdMinutes;
    } else {
      const span = eMin < sMin ? eMin + 1440 - sMin : eMin - sMin;
      schedule.expectedMinutes = Math.max(0, span);
      schedule.lateGraceMinutes = company.defaultShift?.graceMinutes ?? schedule.lateGraceMinutes;
    }
  }

  return { site, tz, schedule, startLocal, endLocal, shiftName, shiftId };
}

export async function buildBulkAttendanceGrid(params: {
  ctx: AppContext;
  company: Company;
  allowedProjects: Set<string> | null;
  visibleSet: Set<string> | null;
  dates: string[];
  department?: string;
  workSiteId?: string;
  q?: string;
  recordFilter: 'unmarked' | 'marked';
  page: number;
  pageSize: number;
}): Promise<BulkAttendanceGridResponse> {
  const { ctx, company, allowedProjects, visibleSet, dates, department, workSiteId, q, recordFilter, page, pageSize } = params;
  const store = ctx.getStore();
  const [allEmployees, allSites, allAttendance] = await Promise.all([
    store.listEmployees(company.id, '', ''),
    store.listWorkSites(company.id),
    store.listAttendance(company.id),
  ]);

  const accessibleSites = allowedProjects ? allSites.filter((s) => allowedProjects.has(s.id)) : allSites;
  const siteMap = new Map(allSites.map((s) => [s.id, s]));

  // Active non-superseded attendance records grouped by employeeId + workDateLocal
  const attByEmpDate = new Map<string, AttendanceRecord[]>();
  for (const att of allAttendance) {
    if (att.supersededAtUtc) continue;
    const dStr = getAttendanceRecordLocalDate(att, company.defaultTimezone || 'Asia/Riyadh');
    const key = `${att.employeeId}:${dStr}`;
    const list = attByEmpDate.get(key) ?? [];
    list.push(att);
    attByEmpDate.set(key, list);
  }

  const normalizedQ = (q || '').trim().toLowerCase();
  const normalizedDept = (department || '').trim();
  const normalizedSite = (workSiteId || '').trim();

  // Filter employees strictly by project/visibility scope, department, site, search query
  const scopedEmployees = allEmployees.filter((e) => {
    if (!e.active) return false;
    if (visibleSet && !visibleSet.has(e.userId)) return false;
    if (allowedProjects) {
      const hasProject =
        allowedProjects.has(e.workSiteId) ||
        (Array.isArray(e.assignedProjectIds) && e.assignedProjectIds.some((pid) => allowedProjects.has(pid)));
      if (!hasProject) return false;
    }
    return true;
  });

  const deptSet = new Set<string>(company.departments ?? []);
  for (const emp of scopedEmployees) {
    if (emp.department) deptSet.add(emp.department);
  }

  const matchedEmployees = scopedEmployees
    .filter((e) => {
      if (normalizedDept && e.department !== normalizedDept) return false;
      if (normalizedSite) {
        const matchesSite =
          e.workSiteId === normalizedSite ||
          (Array.isArray(e.assignedProjectIds) && e.assignedProjectIds.includes(normalizedSite));
        if (!matchesSite) return false;
      }
      if (normalizedQ) {
        const hay = `${e.fullName} ${e.fullNameAr ?? ''} ${e.employeeCode ?? ''} ${e.email}`.toLowerCase();
        if (!hay.includes(normalizedQ)) return false;
      }
      return true;
    })
    .sort((a, b) => (a.employeeCode || a.fullName).localeCompare(b.employeeCode || b.fullName));

  const todayCompanyLocal = localDateInTimezone(new Date(), company.defaultTimezone || 'Asia/Riyadh');

  const evaluatedRows: BulkAttendanceRowDTO[] = [];
  for (const emp of matchedEmployees) {
    const firstDate = dates[0] || todayCompanyLocal;
    const meta0 = resolveEmployeeSiteAndShift({
      ctx,
      company,
      emp,
      siteMap,
      dateStr: firstDate,
    });
    const todayInSiteTz = localDateInTimezone(new Date(), meta0.tz);

    const dayCells: BulkAttendanceDayCellDTO[] = [];
    let markedCount = 0;
    let hasLockedDay = false;
    let hasOnLeaveDay = false;

    for (const dStr of dates) {
      const dayMeta = resolveEmployeeSiteAndShift({ ctx, company, emp, siteMap, dateStr: dStr });
      const { schedule } = dayMeta;
      const bulkRec = ctx.attendanceEngine.bulkDays.get(
        ctx.attendanceEngine.summaryKey(company.id, emp.userId, dStr),
      );
      const dayAtts = attByEmpDate.get(`${emp.userId}:${dStr}`) ?? [];
      const dayPunches = ctx.attendanceEngine.listPunches(company.id, emp.userId, dStr, false);
      const daySummary = ctx.attendanceEngine.getSummary(company.id, emp.userId, dStr);
      const isOnLeave = ctx.attendanceEngine.leaves.some(
        (l) => l.companyId === company.id && l.employeeId === emp.userId && l.startDate <= dStr && l.endDate >= dStr,
      );
      const approval = ctx.attendanceEngine.dailyApprovals.get(
        ctx.attendanceEngine.summaryKey(company.id, emp.userId, dStr),
      );
      const isLocked =
        ctx.attendanceEngine.isMonthLocked(company.id, dStr) ||
        Boolean(approval?.lockedForPayroll || approval?.state === 'Approved by Project Manager');

      if (isLocked) hasLockedDay = true;
      if (isOnLeave) hasOnLeaveDay = true;

      const isWeeklyOff = schedule.status === 'WeeklyOff' || schedule.status === 'RemoteOff';
      const isHoliday = schedule.status === 'Holiday';
      const isFuture = dStr > todayInSiteTz;

      const hasRecord = Boolean(bulkRec || dayAtts.length > 0 || dayPunches.length > 0 || isOnLeave);
      if (hasRecord) markedCount++;

      let currentStatus = 'No record yet';
      let currentKind: BulkAttendanceDayCellDTO['currentKind'] = 'unmarked';
      let checkInLocal = '';
      let checkOutLocal = '';
      let note = '';
      let sourceLabel: string | undefined;

      if (bulkRec) {
        sourceLabel = bulkRec.sourceLabel;
        note = bulkRec.combinedNote;
        if (bulkRec.status === 'Off Day') {
          currentStatus = 'Off Day';
          currentKind = 'off';
        } else if (bulkRec.status === 'Absent') {
          currentStatus = 'Absent';
          currentKind = 'absent';
        } else {
          checkInLocal = bulkRec.checkInLocal || '';
          checkOutLocal = bulkRec.checkOutLocal || '';
          if (daySummary?.status === 'Late') {
            currentStatus = 'Late';
            currentKind = 'late';
          } else if (daySummary?.status === 'HalfDay') {
            currentStatus = 'Half Day';
            currentKind = 'late';
          } else if (daySummary?.status === 'EarlyLeave') {
            currentStatus = 'Early Leave';
            currentKind = 'late';
          } else {
            currentStatus = 'Full Day';
            currentKind = 'present';
          }
        }
      } else if (isOnLeave) {
        currentStatus = 'On Leave';
        currentKind = 'leave';
      } else if (dayPunches.length > 0 || dayAtts.length > 0) {
        const sortedPunches = [...dayPunches].sort((a, b) => a.serverTimeUtc.localeCompare(b.serverTimeUtc));
        const inPunch = sortedPunches.find((p) => p.punchType === 'check_in');
        const outPunch = [...sortedPunches].reverse().find((p) => p.punchType === 'check_out');
        const primaryAtt = dayAtts[0];

        if (inPunch) checkInLocal = formatUtcToLocalHHMM(inPunch.serverTimeUtc, dayMeta.tz);
        else if (primaryAtt?.checkInUtc) checkInLocal = formatUtcToLocalHHMM(primaryAtt.checkInUtc, dayMeta.tz);

        if (outPunch) checkOutLocal = formatUtcToLocalHHMM(outPunch.serverTimeUtc, dayMeta.tz);
        else if (primaryAtt?.checkOutUtc) checkOutLocal = formatUtcToLocalHHMM(primaryAtt.checkOutUtc, dayMeta.tz);

        note = primaryAtt?.remoteNote || inPunch?.remoteNote || '';
        sourceLabel = primaryAtt?.sourceLabel || primaryAtt?.source || inPunch?.sourceLabel || inPunch?.source;

        if (daySummary) {
          if (daySummary.status === 'Late') {
            currentStatus = 'Late';
            currentKind = 'late';
          } else if (daySummary.status === 'EarlyLeave') {
            currentStatus = 'Early Leave';
            currentKind = 'late';
          } else if (daySummary.status === 'HalfDay') {
            currentStatus = 'Half Day';
            currentKind = 'late';
          } else if (daySummary.status === 'MissingPunch') {
            currentStatus = 'Missing Punch';
            currentKind = 'late';
          } else {
            currentStatus = 'Present';
            currentKind = 'present';
          }
        } else if (primaryAtt) {
          currentStatus = primaryAtt.status === 'late' ? 'Late' : 'Present';
          currentKind = primaryAtt.status === 'late' ? 'late' : 'present';
        }
      } else if (isHoliday) {
        currentStatus = 'Holiday';
        currentKind = 'holiday';
      } else if (isWeeklyOff) {
        currentStatus = 'Weekly Off';
        currentKind = 'off';
      }

      const effIn = checkInLocal || dayMeta.startLocal;
      const effOut = checkOutLocal || dayMeta.endLocal;
      const crossesMidnight =
        isValidHHMM(effIn) && isValidHHMM(effOut) && parseTimeToMinutes(effOut) < parseTimeToMinutes(effIn);

      dayCells.push({
        workDateLocal: dStr,
        weekday: schedule.weekday,
        hasRecord,
        currentStatus,
        currentKind,
        isWeeklyOff,
        isHoliday,
        ...(schedule.holidayName ? { holidayName: schedule.holidayName } : {}),
        isOnLeave,
        isLocked,
        isFuture,
        checkInLocal,
        checkOutLocal,
        note,
        sourceLabel,
        crossesMidnight,
      });
    }

    const totalSelectedDates = dayCells.length;
    const includeRow =
      recordFilter === 'marked'
        ? markedCount > 0
        : markedCount < totalSelectedDates;
    if (!includeRow) continue;

    const firstCell = dayCells[0];
    const summaryText =
      totalSelectedDates === 1
        ? firstCell.currentStatus
        : `${markedCount} of ${totalSelectedDates} days marked`;

    const primaryStatusKind: BulkAttendanceDayCellDTO['currentKind'] =
      totalSelectedDates === 1
        ? firstCell.currentKind
        : markedCount === totalSelectedDates
          ? 'present'
          : markedCount > 0
            ? 'late'
            : firstCell.isHoliday
              ? 'holiday'
              : firstCell.isWeeklyOff
                ? 'off'
                : 'unmarked';

    evaluatedRows.push({
      employeeId: emp.userId,
      employeeRecordId: emp.id,
      employeeCode: emp.employeeCode || emp.userId,
      fullName: emp.fullName,
      fullNameAr: emp.fullNameAr,
      department: emp.department,
      workSiteId: emp.workSiteId,
      workSiteName: meta0.site?.name || 'Primary Site',
      siteTimezone: meta0.tz,
      shiftId: meta0.shiftId,
      shiftName: meta0.shiftName,
      shiftStartLocal: meta0.startLocal,
      shiftEndLocal: meta0.endLocal,
      shiftStartDisplay: formatHHMM24To12Label(meta0.startLocal),
      shiftEndDisplay: formatHHMM24To12Label(meta0.endLocal),
      markedCount,
      totalSelectedDates,
      summaryText,
      primaryStatusKind,
      defaultCheckInLocal: firstCell?.checkInLocal || meta0.startLocal,
      defaultCheckOutLocal: firstCell?.checkOutLocal || meta0.endLocal,
      defaultNote: firstCell?.note || '',
      hasLockedDay,
      hasOnLeaveDay,
      days: dayCells,
    });
  }

  const totalEmployees = evaluatedRows.length;
  const totalPages = Math.max(1, Math.ceil(totalEmployees / pageSize));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const startIdx = (safePage - 1) * pageSize;
  const items = evaluatedRows.slice(startIdx, startIdx + pageSize);

  return {
    dates,
    todayLocal: todayCompanyLocal,
    allowFutureBulkAttendance: Boolean(company.allowFutureBulkAttendance),
    recordFilter,
    departments: Array.from(deptSet).sort((a, b) => a.localeCompare(b)),
    sites: accessibleSites.map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      nameAr: s.nameAr,
      timezone: s.timezone,
    })),
    pagination: {
      page: safePage,
      pageSize,
      totalEmployees,
      totalPages,
    },
    items,
  };
}

export interface BulkAttendanceSaveEntryInput {
  employeeId: string;
  workDateLocal: string;
  status: BulkDayStatus;
  checkInLocal?: string;
  checkOutLocal?: string;
  note?: string;
}

export async function saveBulkAttendanceBatch(params: {
  ctx: AppContext;
  company: Company;
  actorUserId: string;
  actorName: string;
  actorRole: string;
  allowedProjects: Set<string> | null;
  visibleSet: Set<string> | null;
  idempotencyKey?: string;
  bulkNote: string;
  overwrite: boolean;
  entries: BulkAttendanceSaveEntryInput[];
}): Promise<
  | { ok: true; statusCode: number; result: BulkAttendanceSaveBatchResult }
  | { ok: false; statusCode: number; code: string; error: string }
> {
  const {
    ctx,
    company,
    actorUserId,
    actorName,
    actorRole,
    allowedProjects,
    visibleSet,
    bulkNote,
    overwrite,
    entries,
  } = params;

  const cleanBulkNote = (bulkNote || '').trim();
  if (!cleanBulkNote) {
    return {
      ok: false,
      statusCode: 400,
      code: 'BULK_NOTE_REQUIRED',
      error: 'A reason note is required for bulk attendance',
    };
  }

  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'EMPTY_ENTRIES',
      error: 'At least one employee-day entry is required',
    };
  }

  const idemKey = (params.idempotencyKey || '').trim() || `bulk:${uuidv7()}`;
  const cacheKey = `${company.id}:${idemKey}`;
  const cached = ctx.attendanceEngine.bulkBatches.get(cacheKey);
  if (cached) {
    return {
      ok: true,
      statusCode: 200,
      result: { ...cached, deduplicated: true },
    };
  }

  const store = ctx.getStore();
  const [employees, sites, allAttendance] = await Promise.all([
    store.listEmployees(company.id, '', ''),
    store.listWorkSites(company.id),
    store.listAttendance(company.id),
  ]);

  const empMap = new Map(employees.map((e) => [e.userId, e]));
  const siteMap = new Map(sites.map((s) => [s.id, s]));

  // Pre-flight authorization check across all referenced employees BEFORE mutating any record
  for (const entry of entries) {
    const emp = empMap.get(entry.employeeId);
    if (!emp) continue;
    if (visibleSet && !visibleSet.has(emp.userId)) {
      return {
        ok: false,
        statusCode: 403,
        code: 'PROJECT_FORBIDDEN',
        error: `Cannot mark attendance for employee outside your project scope (${emp.fullName})`,
      };
    }
    if (allowedProjects) {
      const hasProject =
        allowedProjects.has(emp.workSiteId) ||
        (Array.isArray(emp.assignedProjectIds) && emp.assignedProjectIds.some((pid) => allowedProjects.has(pid)));
      if (!hasProject) {
        return {
          ok: false,
          statusCode: 403,
          code: 'PROJECT_FORBIDDEN',
          error: `Cannot mark attendance outside your assigned project(s) (${emp.fullName})`,
        };
      }
    }
  }

  const batchId = uuidv7();
  const nowIso = new Date().toISOString();
  const outcomes: BulkAttendanceItemOutcome[] = [];
  const failures: Array<{ employeeId: string; employeeName?: string; workDateLocal: string; reason: string }> = [];
  let created = 0;
  let replaced = 0;
  let skipped = 0;
  let failed = 0;

  // Track attendance records mutated in-batch so subsequent entries in same batch see latest active records
  const activeAttByEmpDate = new Map<string, AttendanceRecord[]>();
  for (const att of allAttendance) {
    if (att.supersededAtUtc) continue;
    const dStr = getAttendanceRecordLocalDate(att, company.defaultTimezone || 'Asia/Riyadh');
    const key = `${att.employeeId}:${dStr}`;
    const list = activeAttByEmpDate.get(key) ?? [];
    list.push(att);
    activeAttByEmpDate.set(key, list);
  }

  for (const entry of entries) {
    const emp = empMap.get(entry.employeeId);
    const workDateLocal = (entry.workDateLocal || '').trim();
    if (!emp) {
      const reason = 'Employee not found in company';
      failed++;
      failures.push({ employeeId: entry.employeeId, workDateLocal, reason });
      outcomes.push({ employeeId: entry.employeeId, workDateLocal, action: 'failed', reason });
      continue;
    }

    if (!isValidIsoDate(workDateLocal)) {
      const reason = `Invalid date "${workDateLocal}"`;
      failed++;
      failures.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, reason });
      outcomes.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, action: 'failed', reason });
      continue;
    }

    if (!['Full Day', 'Off Day', 'Absent'].includes(entry.status)) {
      const reason = `Invalid status "${String(entry.status)}"`;
      failed++;
      failures.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, reason });
      outcomes.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, action: 'failed', reason });
      continue;
    }

    const { site, tz, schedule, startLocal, endLocal } = resolveEmployeeSiteAndShift({
      ctx,
      company,
      emp,
      siteMap,
      dateStr: workDateLocal,
    });
    const todayInTz = localDateInTimezone(new Date(), tz);

    if (workDateLocal > todayInTz && !company.allowFutureBulkAttendance) {
      const reason = `Future date ${workDateLocal} is blocked by company settings`;
      failed++;
      failures.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, reason });
      outcomes.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, action: 'failed', reason });
      continue;
    }

    const sumKey = ctx.attendanceEngine.summaryKey(company.id, emp.userId, workDateLocal);
    const existingApproval = ctx.attendanceEngine.dailyApprovals.get(sumKey);
    if (
      ctx.attendanceEngine.isMonthLocked(company.id, workDateLocal) ||
      existingApproval?.lockedForPayroll ||
      existingApproval?.state === 'Approved by Project Manager'
    ) {
      const reason = `Day ${workDateLocal} is locked by final approval or payroll lock`;
      failed++;
      failures.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, reason });
      outcomes.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, action: 'failed', reason });
      continue;
    }

    let checkInLocal = (entry.checkInLocal || '').trim();
    let checkOutLocal = (entry.checkOutLocal || '').trim();
    if (entry.status === 'Full Day') {
      if (!checkInLocal) checkInLocal = startLocal;
      if (!checkOutLocal) checkOutLocal = endLocal;
      if (!isValidHHMM(checkInLocal) || !isValidHHMM(checkOutLocal)) {
        const reason = `Invalid check-in or check-out time on ${workDateLocal}`;
        failed++;
        failures.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, reason });
        outcomes.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, action: 'failed', reason });
        continue;
      }
      if (checkInLocal === checkOutLocal) {
        const reason = `Check-in and check-out time cannot be the same (${checkInLocal})`;
        failed++;
        failures.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, reason });
        outcomes.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, action: 'failed', reason });
        continue;
      }
    }

    const empDateKey = `${emp.userId}:${workDateLocal}`;
    const existingBulk = ctx.attendanceEngine.bulkDays.get(sumKey);
    const existingAtts = activeAttByEmpDate.get(empDateKey) ?? [];
    const existingPunches = ctx.attendanceEngine.listPunches(company.id, emp.userId, workDateLocal, false);
    const isOnLeave = ctx.attendanceEngine.leaves.some(
      (l) => l.companyId === company.id && l.employeeId === emp.userId && l.startDate <= workDateLocal && l.endDate >= workDateLocal,
    );
    const hasExisting = Boolean(existingBulk || existingAtts.length > 0 || existingPunches.length > 0 || isOnLeave);

    if (hasExisting && !overwrite) {
      skipped++;
      outcomes.push({
        employeeId: emp.userId,
        employeeName: emp.fullName,
        workDateLocal,
        action: 'skipped',
        status: entry.status,
        reason: isOnLeave ? 'Employee is on approved leave' : 'Existing record preserved (Overwrite is off)',
      });
      continue;
    }

    // Prepare transactional rollback snapshots for this employee-day
    const prevBulkSnapshot = existingBulk ? { ...existingBulk } : undefined;
    const prevSummarySnapshot: DailyAttendanceSummary | undefined = ctx.attendanceEngine.summaries.get(sumKey)
      ? {
          ...ctx.attendanceEngine.summaries.get(sumKey)!,
          history: [...ctx.attendanceEngine.summaries.get(sumKey)!.history],
        }
      : undefined;
    const prevApprovalSnapshot = existingApproval
      ? { ...existingApproval, exceptionFlags: [...existingApproval.exceptionFlags], corrections: [...existingApproval.corrections] }
      : undefined;
    const prevPunchFlags = existingPunches.map((p) => ({
      punch: p,
      superseded: p.superseded,
      supersededAtUtc: p.supersededAtUtc,
      supersededByBatchId: p.supersededByBatchId,
    }));
    const addedPunchIds: string[] = [];
    const bulkHistoryLenBefore = ctx.attendanceEngine.bulkHistory.length;
    const mutatedAttBackups: AttendanceRecord[] = existingAtts.map((a) => ({ ...a }));
    const monitoringLenBefore = ctx.monitoring.events.length;

    try {
      const rowNote = (entry.note || '').trim();
      const combinedNote = rowNote ? `${cleanBulkNote} — ${rowNote}` : cleanBulkNote;
      const newAttId = uuidv7();

      // 1. Mark superseded history without deleting old records
      for (const att of existingAtts) {
        att.supersededAtUtc = nowIso;
        att.supersededById = newAttId;
        att.supersededByUserId = actorUserId;
        await store.updateAttendance(att);
      }
      for (const p of existingPunches) {
        p.superseded = true;
        p.supersededAtUtc = nowIso;
        p.supersededByBatchId = batchId;
      }
      if (existingBulk) {
        ctx.attendanceEngine.bulkHistory.push({
          ...existingBulk,
          supersededAtUtc: nowIso,
          supersededByBatchId: batchId,
          supersededByUserId: actorUserId,
        });
      }

      let checkInUtc: string | undefined;
      let checkOutUtc: string | undefined;

      if (entry.status === 'Full Day') {
        const startMin = parseTimeToMinutes(checkInLocal);
        const endMin = parseTimeToMinutes(checkOutLocal);
        const checkOutDate = endMin < startMin ? addDaysIso(workDateLocal, 1) : workDateLocal;
        checkInUtc = zonedLocalDateTimeToUtcIso(workDateLocal, checkInLocal, tz);
        checkOutUtc = zonedLocalDateTimeToUtcIso(checkOutDate, checkOutLocal, tz);

        const inRec = ctx.attendanceEngine.recordPunch({
          companyId: company.id,
          employeeId: emp.userId,
          workSiteId: emp.workSiteId,
          workDateLocal,
          siteTimezone: tz,
          punchType: 'check_in',
          deviceTimeUtc: checkInUtc,
          serverTimeUtc: checkInUtc,
          source: 'manual',
          sourceLabel: 'Manual (Bulk)',
          deviceId: 'bulk-attendance',
          idempotencyKey: `${idemKey}:${emp.userId}:${workDateLocal}:in`,
          remoteNote: combinedNote,
          geofenceInside: true,
          needsReview: false,
        });
        if (!inRec.deduplicated) addedPunchIds.push(inRec.event.id);

        const outRec = ctx.attendanceEngine.recordPunch({
          companyId: company.id,
          employeeId: emp.userId,
          workSiteId: emp.workSiteId,
          workDateLocal,
          siteTimezone: tz,
          punchType: 'check_out',
          deviceTimeUtc: checkOutUtc,
          serverTimeUtc: checkOutUtc,
          source: 'manual',
          sourceLabel: 'Manual (Bulk)',
          deviceId: 'bulk-attendance',
          idempotencyKey: `${idemKey}:${emp.userId}:${workDateLocal}:out`,
          remoteNote: combinedNote,
          geofenceInside: true,
          needsReview: false,
        });
        if (!outRec.deduplicated) addedPunchIds.push(outRec.event.id);
      }

      const bulkRecord: BulkAttendanceDayRecord = {
        id: uuidv7(),
        companyId: company.id,
        employeeId: emp.userId,
        workSiteId: emp.workSiteId,
        workDateLocal,
        status: entry.status,
        ...(entry.status === 'Full Day' ? { checkInLocal, checkOutLocal, checkInUtc, checkOutUtc } : {}),
        source: 'manual',
        sourceLabel: 'Manual (Bulk)',
        bulkNote: cleanBulkNote,
        ...(rowNote ? { rowNote } : {}),
        combinedNote,
        batchId,
        idempotencyKey: idemKey,
        actorUserId,
        actorName,
        savedAtUtc: nowIso,
        attendanceRecordId: newAttId,
      };
      ctx.attendanceEngine.bulkDays.set(sumKey, bulkRecord);

      // 2. Recalculate via attendance rules engine (server computes status, late, worked, overtime)
      const recalc = ctx.attendanceEngine.recalculateDaily({
        companyId: company.id,
        employeeId: emp.userId,
        workDateLocal,
        schedule,
        reason: hasExisting ? `Manual (Bulk overwrite): ${combinedNote}` : `Manual (Bulk): ${combinedNote}`,
        overrideLeave: true,
      });
      if (!recalc.ok) {
        throw new Error(recalc.error);
      }

      const summary = recalc.summary;
      const siteName = site?.name || 'Primary Site';
      const fallbackMidnightUtc = zonedLocalDateTimeToUtcIso(workDateLocal, '00:00', tz);
      const recordStatus: AttendanceRecord['status'] =
        entry.status === 'Full Day'
          ? summary.status === 'Late'
            ? 'late'
            : 'checked_out'
          : entry.status === 'Off Day'
            ? 'weekend_work'
            : 'on_time';

      const newAttendanceRecord: AttendanceRecord = {
        id: newAttId,
        companyId: company.id,
        employeeId: emp.userId,
        employeeName: emp.fullName,
        workSiteId: emp.workSiteId,
        workSiteName: siteName,
        siteTimezone: tz,
        checkInUtc: checkInUtc ?? fallbackMidnightUtc,
        checkOutUtc: checkOutUtc ?? null,
        mode: site?.siteType === 'remote_area' ? 'remote_no_biometric' : 'office_geofence',
        status: recordStatus,
        approvalStatus: 'approved',
        distanceMeters: null,
        checkedZoneId: null,
        checkedZoneName: siteName,
        checkedZoneSnapshot: null,
        remoteNote:
          entry.status === 'Full Day'
            ? `[Manual (Bulk)] ${combinedNote}`
            : `[Manual (Bulk) - ${entry.status}] ${combinedNote}`,
        workedMinutes: entry.status === 'Full Day' ? summary.workedMinutes : 0,
        source: 'manual',
        sourceLabel: 'Manual (Bulk)',
        workDateLocal,
        bulkStatus: entry.status,
        bulkBatchId: batchId,
        bulkActorUserId: actorUserId,
        bulkActorName: actorName,
        bulkSavedAtUtc: nowIso,
        idempotencyKey: idemKey,
        reviewedBy: actorUserId,
        reviewedAtUtc: nowIso,
      };
      await store.createAttendance(newAttendanceRecord);

      activeAttByEmpDate.set(empDateKey, [newAttendanceRecord]);

      const stagesRequired = company.attendanceWorkflow?.approvalStages ?? 2;
      ctx.attendanceEngine.upsertDailyApproval({
        companyId: company.id,
        employeeId: emp.userId,
        employeeName: emp.fullName,
        employeeCode: emp.employeeCode,
        workSiteId: emp.workSiteId,
        workSiteName: siteName,
        workDateLocal,
        attendanceRecordId: newAttId,
        stagesRequired,
        exceptionFlags: [],
        workedMinutes: summary.workedMinutes,
        source: 'manual',
      });

      if (entry.status === 'Full Day' && checkInUtc) {
        ctx.monitoring.appendEvent(
          {
            companyId: company.id,
            employeeId: emp.userId,
            employeeName: emp.fullName,
            department: emp.department || 'Operations',
            workSiteId: emp.workSiteId,
            workSiteName: siteName,
            shiftId: emp.shiftId,
            type: 'check_in',
            occurredAtUtc: checkInUtc,
            insideZone: true,
            riskFlags: [],
          },
          'punch',
        );
        if (checkOutUtc) {
          ctx.monitoring.appendEvent(
            {
              companyId: company.id,
              employeeId: emp.userId,
              employeeName: emp.fullName,
              department: emp.department || 'Operations',
              workSiteId: emp.workSiteId,
              workSiteName: siteName,
              shiftId: emp.shiftId,
              type: 'check_out',
              occurredAtUtc: checkOutUtc,
              insideZone: true,
              riskFlags: [],
            },
            'punch',
          );
        }
      }

      if (hasExisting) replaced++;
      else created++;

      outcomes.push({
        employeeId: emp.userId,
        employeeName: emp.fullName,
        workDateLocal,
        action: hasExisting ? 'replaced' : 'created',
        status: entry.status,
        calculatedStatus: summary.status,
        workedMinutes: summary.workedMinutes,
        lateMinutes: summary.lateMinutes,
        overtimeMinutes: summary.overtimeMinutes,
        attendanceRecordId: newAttId,
      });
    } catch (err) {
      // Roll back partial changes for this employee-day
      if (prevBulkSnapshot) ctx.attendanceEngine.bulkDays.set(sumKey, prevBulkSnapshot);
      else ctx.attendanceEngine.bulkDays.delete(sumKey);

      if (prevSummarySnapshot) ctx.attendanceEngine.summaries.set(sumKey, prevSummarySnapshot);
      else ctx.attendanceEngine.summaries.delete(sumKey);

      if (prevApprovalSnapshot) ctx.attendanceEngine.dailyApprovals.set(sumKey, prevApprovalSnapshot);
      else ctx.attendanceEngine.dailyApprovals.delete(sumKey);

      for (const snap of prevPunchFlags) {
        snap.punch.superseded = snap.superseded;
        snap.punch.supersededAtUtc = snap.supersededAtUtc;
        snap.punch.supersededByBatchId = snap.supersededByBatchId;
      }
      if (addedPunchIds.length > 0) {
        for (let idx = ctx.attendanceEngine.rawPunches.length - 1; idx >= 0; idx--) {
          if (addedPunchIds.includes((ctx.attendanceEngine.rawPunches[idx] as RawPunchEvent).id)) {
            ctx.attendanceEngine.rawPunches.splice(idx, 1);
          }
        }
      }
      ctx.attendanceEngine.bulkHistory.length = bulkHistoryLenBefore;
      ctx.monitoring.events.length = monitoringLenBefore;
      for (const prevAtt of mutatedAttBackups) {
        await store.updateAttendance(prevAtt).catch(() => undefined);
      }

      const reason = err instanceof Error ? err.message : 'Failed to save bulk attendance row';
      failed++;
      failures.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, reason });
      outcomes.push({ employeeId: emp.userId, employeeName: emp.fullName, workDateLocal, action: 'failed', reason });
    }
  }

  await store.appendAudit({
    companyId: company.id,
    actorUserId,
    actorRole,
    action: 'attendance.bulk_saved',
    targetType: 'bulk_attendance_batch',
    targetId: batchId,
    summary: `Bulk attendance saved (${created} created, ${replaced} replaced, ${skipped} skipped, ${failed} failed)`,
    reason: cleanBulkNote,
    after: {
      batchId,
      idempotencyKey: idemKey,
      actorName,
      source: 'Manual (Bulk)',
      overwrite,
      created,
      replaced,
      skipped,
      failed,
    },
  });

  const result: BulkAttendanceSaveBatchResult = {
    batchId,
    idempotencyKey: idemKey,
    deduplicated: false,
    created,
    replaced,
    skipped,
    failed,
    items: outcomes,
    failures,
    savedAtUtc: nowIso,
  };

  ctx.attendanceEngine.bulkBatches.set(cacheKey, result);
  return { ok: true, statusCode: 200, result };
}
