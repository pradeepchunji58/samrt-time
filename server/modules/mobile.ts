import { uuidv7 } from '../crypto.ts';
import type { Company, EmployeeRecord, OnboardingConfig, WorkSite, AttendanceRecord } from '../store.ts';
import { defaultOnboardingConfig } from '../store.ts';
import type { DailyAttendanceSummary, RawPunchEvent } from './attendance_engine.ts';
import { getLocalMinutesOfDay } from './attendance_engine.ts';
import type { SchedulingStore } from './scheduling.ts';
import { parseTimeToMinutes, resolveEmployeeSchedule } from './scheduling.ts';

export type MobileHomeStatus =
  | 'On time'
  | 'Late'
  | 'Early'
  | 'Absent'
  | 'Leave'
  | 'Holiday'
  | 'Weekly off';

export interface MobileNotification {
  id: string;
  companyId: string;
  userId: string;
  title: string;
  titleAr: string;
  body: string;
  bodyAr: string;
  category: 'punch' | 'schedule' | 'profile' | 'security' | 'general';
  read: boolean;
  readAtUtc?: string;
  createdAtUtc: string;
}

export interface MobilePushRegistration {
  companyId: string;
  userId: string;
  deviceId: string;
  sessionId: string;
  platform: string;
  pushToken: string;
  updatedAtUtc: string;
}

export interface MobileProfileDocument {
  id: string;
  kind: 'photo' | 'id_document' | string;
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  uploadedAtUtc: string;
}

export interface MobileProfileHRComment {
  id: string;
  authorUserId: string;
  authorName: string;
  decision: 'Submitted' | 'Approved' | 'ChangesRequested' | 'Rejected' | 'Comment';
  comment: string;
  createdAtUtc: string;
}

export type ProfileSubmissionStatus = 'Draft' | 'Submitted' | 'ChangesRequested' | 'Approved' | 'Rejected';

export interface MobileProfileRecord {
  companyId: string;
  userId: string;
  employeeId: string;
  fullNameEn: string;
  fullNameAr: string;
  designation: string;
  department: string;
  dateOfBirth: string;
  nationality: string;
  gender: string;
  address: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  emergencyContactRelation: string;
  customFields: Record<string, string>;
  photoFileId?: string;
  idDocumentFileId?: string;
  documents: MobileProfileDocument[];
  submissionStatus: ProfileSubmissionStatus;
  hrComments: MobileProfileHRComment[];
  latestHrComment?: string;
  submittedAtUtc?: string;
  reviewedBy?: string;
  reviewedAtUtc?: string;
  updatedAtUtc: string;
}

export interface ProfileRequiredFieldSpec {
  key: string;
  label: string;
  labelAr: string;
  required: boolean;
  type: 'text' | 'date' | 'phone' | 'select';
}

export interface ProfileRequiredDocumentSpec {
  kind: 'photo' | 'id_document' | string;
  label: string;
  labelAr: string;
  required: boolean;
  maxSizeBytes: number;
  allowedMimeTypes: string[];
}

export function buildMobileProfileRequirements(company: Company): {
  requiredFields: ProfileRequiredFieldSpec[];
  requiredDocuments: ProfileRequiredDocumentSpec[];
} {
  const cfg: OnboardingConfig = company.onboardingConfig ?? defaultOnboardingConfig();
  const s = cfg.sections;
  const requiredFields: ProfileRequiredFieldSpec[] = [
    {
      key: 'fullNameEn',
      label: 'Full name (English)',
      labelAr: 'الاسم الكامل (بالإنجليزية)',
      required: true,
      type: 'text',
    },
    {
      key: 'fullNameAr',
      label: 'Full name (Arabic)',
      labelAr: 'الاسم الكامل (بالعربية)',
      required: Boolean(s.namesEnAr),
      type: 'text',
    },
    {
      key: 'designation',
      label: 'Designation / Job title',
      labelAr: 'المسمى الوظيفي',
      required: Boolean(s.jobDetails),
      type: 'text',
    },
    {
      key: 'dateOfBirth',
      label: 'Date of birth',
      labelAr: 'تاريخ الميلاد',
      required: Boolean(s.personalDetails),
      type: 'date',
    },
    {
      key: 'nationality',
      label: 'Nationality',
      labelAr: 'الجنسية',
      required: Boolean(s.personalDetails),
      type: 'text',
    },
    {
      key: 'address',
      label: 'Residential address',
      labelAr: 'عنوان السكن',
      required: Boolean(s.personalDetails),
      type: 'text',
    },
    {
      key: 'emergencyContactName',
      label: 'Emergency contact name',
      labelAr: 'اسم جهة الاتصال للطوارئ',
      required: Boolean(s.emergencyContact),
      type: 'text',
    },
    {
      key: 'emergencyContactPhone',
      label: 'Emergency contact phone',
      labelAr: 'رقم هاتف الطوارئ',
      required: Boolean(s.emergencyContact),
      type: 'phone',
    },
    {
      key: 'emergencyContactRelation',
      label: 'Emergency contact relationship',
      labelAr: 'صلة القرابة',
      required: false,
      type: 'text',
    },
  ];

  if (s.customFields && Array.isArray(cfg.customFieldDefinitions)) {
    for (const def of cfg.customFieldDefinitions) {
      requiredFields.push({
        key: `customFields.${def.key}`,
        label: def.label,
        labelAr: def.label,
        required: Boolean(def.required),
        type: 'text',
      });
    }
  }

  const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
  const requiredDocuments: ProfileRequiredDocumentSpec[] = [
    {
      kind: 'photo',
      label: 'Profile Photo',
      labelAr: 'الصورة الشخصية',
      required: Boolean(s.photo),
      maxSizeBytes: 5 * 1024 * 1024,
      allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    },
    {
      kind: 'id_document',
      label: 'National ID / Iqama / Passport Copy',
      labelAr: 'صورة الهوية الوطنية / الإقامة / الجواز',
      required: Boolean(s.idDocument),
      maxSizeBytes: 5 * 1024 * 1024,
      allowedMimeTypes,
    },
  ];

  return { requiredFields, requiredDocuments };
}

export class MobileStore {
  private readonly notifications: MobileNotification[] = [];
  private readonly pushRegistrations = new Map<string, MobilePushRegistration>();
  private readonly profiles = new Map<string, MobileProfileRecord>();
  private readonly knownDevices = new Map<string, Set<string>>();

  private profileKey(companyId: string, userId: string): string {
    return `${companyId}:${userId}`;
  }

  private pushKey(companyId: string, userId: string, deviceId: string): string {
    return `${companyId}:${userId}:${deviceId}`;
  }

  recordKnownDevice(companyId: string, userId: string, deviceId: string): boolean {
    const clean = deviceId.trim();
    if (!clean) return false;
    const key = this.profileKey(companyId, userId);
    const set = this.knownDevices.get(key) ?? new Set<string>();
    const existed = set.has(clean);
    const hadAny = set.size > 0;
    set.add(clean);
    this.knownDevices.set(key, set);
    return hadAny && !existed;
  }

  hasAnyKnownDevice(companyId: string, userId: string): boolean {
    return (this.knownDevices.get(this.profileKey(companyId, userId))?.size ?? 0) > 0;
  }

  hasKnownDevice(companyId: string, userId: string, deviceId: string): boolean {
    return Boolean(this.knownDevices.get(this.profileKey(companyId, userId))?.has(deviceId.trim()));
  }

  addNotification(input: Omit<MobileNotification, 'id' | 'read' | 'createdAtUtc'> & { createdAtUtc?: string }): MobileNotification {
    const item: MobileNotification = {
      id: uuidv7(),
      ...input,
      read: false,
      createdAtUtc: input.createdAtUtc || new Date().toISOString(),
    };
    this.notifications.unshift(item);
    return item;
  }

  listNotifications(companyId: string, userId: string, limit = 50): MobileNotification[] {
    const out = this.notifications.filter((n) => n.companyId === companyId && n.userId === userId);
    if (out.length === 0) {
      // Seed an initial welcome notification per employee on first access
      const welcome = this.addNotification({
        companyId,
        userId,
        title: 'Mobile attendance enabled',
        titleAr: 'تم تفعيل تطبيق الحضور الذكي',
        body: 'You can check in within your assigned work site geofence and track your monthly calendar here.',
        bodyAr: 'يمكنك تسجيل الحضور والانصراف ضمن النطاق الجغرافي المعتمد ومتابعة تقويمك الشهري.',
        category: 'general',
      });
      return [welcome];
    }
    return out.slice(0, limit);
  }

  markNotificationsRead(companyId: string, userId: string, ids?: string[], all = false): number {
    const idSet = ids && ids.length > 0 ? new Set(ids) : null;
    const nowIso = new Date().toISOString();
    let count = 0;
    for (const n of this.notifications) {
      if (n.companyId !== companyId || n.userId !== userId) continue;
      if (all || (idSet && idSet.has(n.id))) {
        if (!n.read) {
          n.read = true;
          n.readAtUtc = nowIso;
          count += 1;
        }
      }
    }
    return count;
  }

  registerPushToken(reg: Omit<MobilePushRegistration, 'updatedAtUtc'>): MobilePushRegistration {
    const record: MobilePushRegistration = {
      ...reg,
      updatedAtUtc: new Date().toISOString(),
    };
    this.pushRegistrations.set(this.pushKey(reg.companyId, reg.userId, reg.deviceId), record);
    return record;
  }

  getPushRegistrationsForUser(companyId: string, userId: string): MobilePushRegistration[] {
    return Array.from(this.pushRegistrations.values()).filter(
      (r) => r.companyId === companyId && r.userId === userId,
    );
  }

  getOrCreateProfile(companyId: string, emp: EmployeeRecord): MobileProfileRecord {
    const k = this.profileKey(companyId, emp.userId);
    const existing = this.profiles.get(k);
    if (existing) return existing;
    const nowIso = new Date().toISOString();
    const rec: MobileProfileRecord = {
      companyId,
      userId: emp.userId,
      employeeId: emp.id,
      fullNameEn: emp.fullName,
      fullNameAr: emp.fullNameAr || '',
      designation: emp.jobTitle || emp.role,
      department: emp.department,
      dateOfBirth: '',
      nationality: '',
      gender: '',
      address: '',
      emergencyContactName: '',
      emergencyContactPhone: '',
      emergencyContactRelation: '',
      customFields: {},
      photoFileId: emp.photoFileId,
      documents: [],
      submissionStatus: 'Approved',
      hrComments: [],
      updatedAtUtc: nowIso,
    };
    this.profiles.set(k, rec);
    return rec;
  }

  listProfilesForReview(companyId: string): MobileProfileRecord[] {
    return Array.from(this.profiles.values())
      .filter((p) => p.companyId === companyId)
      .sort((a, b) => b.updatedAtUtc.localeCompare(a.updatedAtUtc));
  }

  updateProfile(companyId: string, userId: string, rec: MobileProfileRecord): MobileProfileRecord {
    this.profiles.set(this.profileKey(companyId, userId), rec);
    return rec;
  }
}

export function formatLocalTimeHHMM(utcIso: string, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(utcIso));
    const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
    const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
    return `${hh}:${mm}`;
  } catch {
    return utcIso.slice(11, 16);
  }
}

export function localDateInTz(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function mapAttendanceStatusToMobile(params: {
  summary?: DailyAttendanceSummary;
  legacyRecord?: AttendanceRecord;
  scheduleStatus: 'Working' | 'Holiday' | 'WeeklyOff' | 'RemoteOff';
  onLeave: boolean;
  startLocal: string;
  lateGraceMinutes: number;
  timeZone: string;
  rawPunchesToday?: RawPunchEvent[];
}): MobileHomeStatus {
  const { summary, legacyRecord, scheduleStatus, onLeave, startLocal, lateGraceMinutes, timeZone, rawPunchesToday } =
    params;

  if (onLeave) return 'Leave';
  if (summary) {
    switch (summary.status) {
      case 'Present':
        return 'On time';
      case 'Late':
        return 'Late';
      case 'EarlyLeave':
      case 'HalfDay':
        return 'Early';
      case 'OnLeave':
        return 'Leave';
      case 'Holiday':
        return 'Holiday';
      case 'WeeklyOff':
        return 'Weekly off';
      case 'MissingPunch': {
        // Employee checked in and has not yet checked out today -> check arrival lateness
        if (summary.firstCheckInUtc) {
          const inLocal = getLocalMinutesOfDay(summary.firstCheckInUtc, timeZone);
          const schedStartMin = parseTimeToMinutes(startLocal);
          if (inLocal.minutes > schedStartMin + lateGraceMinutes) {
            return 'Late';
          }
          return 'On time';
        }
        return 'On time';
      }
      case 'Absent':
        if (scheduleStatus === 'Holiday') return 'Holiday';
        if (scheduleStatus === 'WeeklyOff' || scheduleStatus === 'RemoteOff') return 'Weekly off';
        return 'Absent';
    }
  }

  if (rawPunchesToday && rawPunchesToday.length > 0) {
    const firstIn = [...rawPunchesToday]
      .sort((a, b) => a.serverTimeUtc.localeCompare(b.serverTimeUtc))
      .find((p) => p.punchType === 'check_in');
    if (firstIn) {
      const inLocal = getLocalMinutesOfDay(firstIn.serverTimeUtc, timeZone);
      const schedStartMin = parseTimeToMinutes(startLocal);
      if (inLocal.minutes > schedStartMin + lateGraceMinutes) {
        return 'Late';
      }
      return 'On time';
    }
  }

  if (legacyRecord) {
    if (legacyRecord.status === 'late') return 'Late';
    return 'On time';
  }

  if (scheduleStatus === 'Holiday') return 'Holiday';
  if (scheduleStatus === 'WeeklyOff' || scheduleStatus === 'RemoteOff') return 'Weekly off';
  return 'Absent';
}

export function buildMobileCalendar(params: {
  company: Company;
  employee: EmployeeRecord;
  site?: WorkSite | null;
  month: string; // YYYY-MM
  scheduling: SchedulingStore;
  summaries: DailyAttendanceSummary[];
  leaves: Array<{ startDate: string; endDate: string }>;
  legacyAttendance: AttendanceRecord[];
  rawPunches: RawPunchEvent[];
  nowDate?: Date;
}): {
  month: string;
  timezone: string;
  days: Array<{
    date: string;
    status: MobileHomeStatus;
    firstIn: string | null;
    lastOut: string | null;
    firstInUtc: string | null;
    lastOutUtc: string | null;
    workedMinutes: number;
    overtimeMinutes: number;
    lateMinutes: number;
    earlyLeaveMinutes: number;
    isFuture: boolean;
  }>;
  totals: {
    present: number;
    absent: number;
    late: number;
    leave: number;
    holiday: number;
  };
} {
  const tz = params.site?.timezone || params.company.defaultTimezone || 'Asia/Riyadh';
  const [yearStr, monthStr] = params.month.split('-');
  const year = Number(yearStr);
  const monthNum = Number(monthStr);
  const daysInMonth = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
  const todayLocal = localDateInTz(params.nowDate ?? new Date(), tz);

  const summaryByDate = new Map(params.summaries.map((s) => [s.workDateLocal, s]));
  const rawByDate = new Map<string, RawPunchEvent[]>();
  for (const p of params.rawPunches) {
    if (!p.workDateLocal.startsWith(params.month)) continue;
    const list = rawByDate.get(p.workDateLocal) ?? [];
    list.push(p);
    rawByDate.set(p.workDateLocal, list);
  }
  const legacyByDate = new Map<string, AttendanceRecord>();
  for (const r of params.legacyAttendance) {
    const ld = localDateInTz(new Date(r.checkInUtc), tz);
    if (ld.startsWith(params.month) && !legacyByDate.has(ld)) {
      legacyByDate.set(ld, r);
    }
  }

  const days: Array<{
    date: string;
    status: MobileHomeStatus;
    firstIn: string | null;
    lastOut: string | null;
    firstInUtc: string | null;
    lastOutUtc: string | null;
    workedMinutes: number;
    overtimeMinutes: number;
    lateMinutes: number;
    earlyLeaveMinutes: number;
    isFuture: boolean;
  }> = [];

  const totals = {
    present: 0,
    absent: 0,
    late: 0,
    leave: 0,
    holiday: 0,
  };

  for (let d = 1; d <= daysInMonth; d++) {
    const dd = String(d).padStart(2, '0');
    const dateStr = `${params.month}-${dd}`;
    const isFuture = dateStr > todayLocal;
    const onLeave = params.leaves.some((l) => l.startDate <= dateStr && l.endDate >= dateStr);
    const sched = resolveEmployeeSchedule({
      store: params.scheduling,
      companyId: params.company.id,
      employeeId: params.employee.userId,
      dateStr,
      siteId: params.site?.id,
      companyWeekendDays: params.company.weekendDays,
    });
    const sum = summaryByDate.get(dateStr);
    const rawList = rawByDate.get(dateStr) ?? [];
    const legacy = legacyByDate.get(dateStr);

    const status = mapAttendanceStatusToMobile({
      summary: sum,
      legacyRecord: legacy,
      scheduleStatus: sched.status,
      onLeave,
      startLocal: sched.effectiveStartLocal,
      lateGraceMinutes: sched.lateGraceMinutes,
      timeZone: tz,
      rawPunchesToday: rawList,
    });

    const firstInUtc = sum?.firstCheckInUtc ?? (legacy ? legacy.checkInUtc : null);
    const lastOutUtc = sum?.lastCheckOutUtc ?? (legacy ? legacy.checkOutUtc : null);
    let workedMinutes = sum?.workedMinutes ?? 0;
    if (!sum && legacy) {
      if (legacy.workedMinutes > 0) {
        workedMinutes = legacy.workedMinutes;
      } else if (legacy.checkOutUtc) {
        workedMinutes = Math.max(
          0,
          Math.round((Date.parse(legacy.checkOutUtc) - Date.parse(legacy.checkInUtc)) / 60000),
        );
      }
    }

    days.push({
      date: dateStr,
      status,
      firstIn: firstInUtc ? formatLocalTimeHHMM(firstInUtc, tz) : null,
      lastOut: lastOutUtc ? formatLocalTimeHHMM(lastOutUtc, tz) : null,
      firstInUtc,
      lastOutUtc,
      workedMinutes,
      overtimeMinutes: sum?.overtimeMinutes ?? 0,
      lateMinutes: sum?.lateMinutes ?? 0,
      earlyLeaveMinutes: sum?.earlyLeaveMinutes ?? 0,
      isFuture,
    });

    if (status === 'Holiday') {
      totals.holiday += 1;
    } else if (status === 'Leave') {
      totals.leave += 1;
    } else if (!isFuture) {
      if (status === 'On time' || status === 'Early') {
        totals.present += 1;
      } else if (status === 'Late') {
        totals.present += 1;
        totals.late += 1;
      } else if (status === 'Absent') {
        totals.absent += 1;
      }
    }
  }

  return {
    month: params.month,
    timezone: tz,
    days,
    totals,
  };
}
