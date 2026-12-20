import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import {
  ArrowUpRight,
  Building2,
  Calendar,
  ChevronDown,
  Plus,
  Users,
} from 'lucide-react';
import { api, type ApiError } from '../api/client';
import { apiUrl } from '../config/runtime';
import { EmployeeAvatar } from '../components/EmployeeAvatar';
import { MapView } from '../components/MapView';
import {
  AvatarStack,
  Button,
  Card,
  CountUpMetric,
  EmptyState,
  Skeleton,
  StaggerItem,
  StatusChip,
  StatusText,
} from '../components/ui';
import { SelectField, TextAreaField } from '../components/ui/Input';
import { translations, type Lang } from '../i18n/translations';
import type {
  AttendanceOverviewDTO,
  AttendanceRecord,
  EmployeeDTO,
  FieldActivityCategory,
  MapProviderConfig,
  OnboardingDashboardDTO,
  Principal,
  ResolvedDayScheduleDTO,
  ShiftDefinitionDTO,
  WorkSite,
} from '../types/api';
import { formatUtcInTimezone } from '../utils/format';
import styles from './DashboardPage.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  workSites: WorkSite[];
  employees: EmployeeDTO[];
  attendance: AttendanceRecord[];
  loading: boolean;
  view?: 'dashboard' | 'my';
  onRefresh: () => void;
  onNavigate?: (path: string) => void;
}

type TrendSeries = 'attendance' | 'late' | 'absent';

interface TrendPoint {
  yearMonth: string;
  label: string;
  presentDays: number;
  lateDays: number;
  absentDays: number;
  scheduledDays: number;
  attendancePct: number | null;
  hasData: boolean;
}

interface RosterEntry {
  employeeId: string;
  fullName: string;
  department: string;
  workSiteId: string;
  days: ResolvedDayScheduleDTO[];
}

interface ScheduleGroup {
  key: string;
  shiftName: string;
  startLocal: string;
  endLocal: string;
  isNight: boolean;
  people: Array<{ id: string; name: string; photoUrl?: string | null }>;
}

const FIELD_CATEGORIES: FieldActivityCategory[] = [
  'Field visit',
  'Government office',
  'Client site',
  'Other',
];

function getBrowserDeviceId(): string {
  try {
    const key = 'sa_device_id';
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const generated = `web-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(key, generated);
    return generated;
  } catch {
    return 'web-browser-01';
  }
}

function getLastNYearMonths(count: number): string[] {
  const result: string[] = [];
  const now = new Date();
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    result.push(`${y}-${m}`);
  }
  return result;
}

function formatMonthShort(yearMonth: string, lang: Lang): string {
  const [y, m] = yearMonth.split('-').map(Number);
  if (!y || !m) return yearMonth;
  const d = new Date(Date.UTC(y, m - 1, 15));
  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar' : 'en', {
      month: 'short',
      timeZone: 'UTC',
    }).format(d);
  } catch {
    return yearMonth.slice(5);
  }
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDayTabLabel(isoDate: string, index: number, lang: Lang): { day: string; num: string } {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2025, (m || 1) - 1, d || 1, 12));
  const num = String(d || '').padStart(2, '0');
  if (index === 0) {
    return { day: lang === 'ar' ? 'اليوم' : 'Today', num };
  }
  try {
    const day = new Intl.DateTimeFormat(lang === 'ar' ? 'ar' : 'en', {
      weekday: 'short',
      timeZone: 'UTC',
    }).format(dt);
    return { day, num };
  } catch {
    return { day: isoDate.slice(5), num };
  }
}

function parseMinutes(hhmm: string): number {
  const [h, m] = (hhmm || '').split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return -1;
  return h * 60 + m;
}

export function DashboardPage({
  lang,
  user,
  workSites,
  employees,
  attendance,
  loading,
  view = 'dashboard',
  onRefresh,
  onNavigate,
}: Props) {
  const t = translations[lang];
  const isAr = lang === 'ar';

  const [selectedSiteId, setSelectedSiteId] = useState<string>(workSites[0]?.id || '');
  const [overview, setOverview] = useState<AttendanceOverviewDTO | null>(null);
  const [mapProvider, setMapProvider] = useState<MapProviderConfig | null>(null);
  const [onBreak, setOnBreak] = useState(false);
  const [myRecentPunches, setMyRecentPunches] = useState<
    Array<{ id: string; workDateLocal: string; punchType: string; serverTimeUtc: string; source: string; geofenceInside?: boolean }>
  >([]);

  // Bento real secondary datasets (gracefully null if RBAC forbids)
  const [onboardingStats, setOnboardingStats] = useState<OnboardingDashboardDTO | null>(null);
  const [pendingAppealsCount, setPendingAppealsCount] = useState<number | null>(null);
  const [rosterDates, setRosterDates] = useState<string[]>([]);
  const [rosterItems, setRosterItems] = useState<RosterEntry[]>([]);
  const [rosterShifts, setRosterShifts] = useState<ShiftDefinitionDTO[]>([]);
  const [selectedScheduleIdx, setSelectedScheduleIdx] = useState(0);

  const [trendSeries, setTrendSeries] = useState<TrendSeries>('attendance');
  const [trendData, setTrendData] = useState<TrendPoint[]>([]);
  const [trendLoading, setTrendLoading] = useState(false);
  const [hoveredMonthIdx, setHoveredMonthIdx] = useState<number | null>(null);

  // Web punch state (100% preserved)
  const [remoteNote, setRemoteNote] = useState('');
  const [fieldActivityRequired, setFieldActivityRequired] = useState(false);
  const [fieldCategory, setFieldCategory] = useState<FieldActivityCategory>('Field visit');
  const [fieldAttachmentName, setFieldAttachmentName] = useState('');
  const [fieldAttachmentDataUrl, setFieldAttachmentDataUrl] = useState<string | undefined>(undefined);
  const [blockedInfo, setBlockedInfo] = useState<{ message: string; appLink: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mapFitTrigger, setMapFitTrigger] = useState(0);

  const go = useCallback(
    (path: string) => {
      if (onNavigate) {
        onNavigate(path);
      } else {
        window.history.pushState({}, '', path);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    },
    [onNavigate],
  );

  const loadOverview = useCallback(
    async (siteIdOverride?: string) => {
      try {
        const targetId = siteIdOverride ?? (selectedSiteId || undefined);
        const res = await api.attendanceOverview(targetId);
        setOverview(res);
        if (!selectedSiteId && res.selectedProjectId) {
          setSelectedSiteId(res.selectedProjectId);
        }
        if (!res.webPunchAllowed) {
          setBlockedInfo({
            message: res.webPunchBlockedMessage || t.openWorkspaceAppMsg,
            appLink: res.webPunchAppLink || '/mobile',
          });
        } else {
          setBlockedInfo(null);
        }
        const zSiteId = res.selectedProjectId || targetId;
        if (zSiteId) {
          api
            .geofenceZones(zSiteId)
            .then((z) => setMapProvider(z.mapProvider))
            .catch(() => undefined);
        }
      } catch {
        // Fallback smoothly if attendance module or network is reloading
      }
    },
    [selectedSiteId, t.openWorkspaceAppMsg],
  );

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, attendance.length, workSites.length]);

  // Live activity card updates via monitoring SSE stream + light periodic sync
  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadOverview();
    }, 15000);
    let es: EventSource | null = null;
    try {
      if (typeof EventSource !== 'undefined') {
        es = new EventSource(apiUrl('/monitoring/stream'), { withCredentials: true });
        es.onmessage = () => {
          void loadOverview();
        };
      }
    } catch {
      es = null;
    }
    return () => {
      window.clearInterval(timer);
      es?.close();
    };
  }, [loadOverview]);

  // Self-service timeline (preserved)
  useEffect(() => {
    const ym = new Date().toISOString().slice(0, 7);
    api
      .attendanceTimeline({ yearMonth: ym, employeeId: user.userId })
      .then((res) => {
        const lastPunch = res.punches[res.punches.length - 1];
        setOnBreak(lastPunch?.punchType === 'break_start');
        setMyRecentPunches(res.punches.slice(-10).reverse());
      })
      .catch(() => undefined);
  }, [user.userId, attendance.length]);

  // Secondary Bento fetches (Dashboard view only)
  useEffect(() => {
    if (view !== 'dashboard') return;
    let active = true;
    const siteFilter = selectedSiteId || undefined;

    api
      .onboardingDashboard(siteFilter)
      .then((res) => {
        if (active) setOnboardingStats(res);
      })
      .catch(() => {
        if (active) setOnboardingStats(null);
      });

    api
      .listAttendanceAppeals({ workSiteId: siteFilter })
      .then((res) => {
        if (!active) return;
        const pending = (res.items || []).filter(
          (a) => a.status === 'pending' || a.status === 'pending_stage2',
        ).length;
        setPendingAppealsCount(pending);
      })
      .catch(() => {
        if (active) setPendingAppealsCount(null);
      });

    const todayIso = toIsoDate(new Date());
    api
      .roster(todayIso, 3)
      .then((res) => {
        if (!active) return;
        setRosterDates(res.dates || []);
        setRosterItems((res.roster || []) as RosterEntry[]);
        setRosterShifts(res.shifts || []);
      })
      .catch(() => {
        if (active) {
          setRosterDates([]);
          setRosterItems([]);
          setRosterShifts([]);
        }
      });

    return () => {
      active = false;
    };
  }, [view, selectedSiteId, attendance.length]);

  // 7-month Attendance Trend using real attendanceReport endpoint
  useEffect(() => {
    if (view !== 'dashboard') return;
    let active = true;
    const months = getLastNYearMonths(7);
    const workSiteIds = selectedSiteId ? [selectedSiteId] : undefined;

    setTrendLoading(true);
    Promise.allSettled(
      months.map((yearMonth) =>
        api.attendanceReport({
          mode: 'project',
          yearMonth,
          workSiteIds,
          reportType: 'attendance',
        }),
      ),
    ).then((results) => {
      if (!active) return;
      const points: TrendPoint[] = results.map((r, idx) => {
        const yearMonth = months[idx];
        const label = formatMonthShort(yearMonth, lang);
        if (r.status !== 'fulfilled' || !r.value || !Array.isArray(r.value.rows)) {
          return {
            yearMonth,
            label,
            presentDays: 0,
            lateDays: 0,
            absentDays: 0,
            scheduledDays: 0,
            attendancePct: null,
            hasData: false,
          };
        }
        let presentDays = 0;
        let lateDays = 0;
        let absentDays = 0;
        for (const row of r.value.rows) {
          presentDays += row.totals?.presentDays || 0;
          lateDays += row.totals?.lateDays || 0;
          absentDays += row.totals?.absentDays || 0;
        }
        const scheduledDays = presentDays + absentDays;
        const hasData = scheduledDays > 0 || lateDays > 0;
        const attendancePct =
          scheduledDays > 0 ? Math.round((presentDays / scheduledDays) * 1000) / 10 : null;
        return {
          yearMonth,
          label,
          presentDays,
          lateDays,
          absentDays,
          scheduledDays,
          attendancePct,
          hasData,
        };
      });
      setTrendData(points);
      setTrendLoading(false);
    });

    return () => {
      active = false;
    };
  }, [view, selectedSiteId, lang]);

  const selectableProjects = useMemo(() => {
    if (overview?.projects && overview.projects.length > 0) return overview.projects;
    return workSites.map((w) => ({
      id: w.id,
      code: w.code,
      name: w.name,
      nameAr: w.nameAr,
      siteType: w.siteType,
      timezone: w.timezone,
      latitude: w.latitude,
      longitude: w.longitude,
      radiusMeters: w.radiusMeters,
      active: w.active,
      webPunchPolicy: w.webPunchPolicy ?? 'allow',
      allowedNetworkCidrs: w.allowedNetworkCidrs ?? [],
    }));
  }, [overview?.projects, workSites]);

  const activeProject =
    selectableProjects.find((p) => p.id === (overview?.selectedProjectId || selectedSiteId)) ||
    selectableProjects[0] ||
    null;

  const openSession =
    overview?.openAttendance ??
    attendance.find((a) => a.employeeId === user.userId && a.checkOutUtc === null) ??
    null;

  function handleProjectChange(projectId: string) {
    setSelectedSiteId(projectId);
    setBlockedInfo(null);
    setFieldActivityRequired(false);
    setMapFitTrigger((n) => n + 1);
    void loadOverview(projectId);
  }

  function handleAttachmentChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      setFieldAttachmentName('');
      setFieldAttachmentDataUrl(undefined);
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Attachment size must not exceed 2 MB.');
      return;
    }
    setFieldAttachmentName(file.name);
    const reader = new FileReader();
    reader.onload = () => setFieldAttachmentDataUrl(String(reader.result || ''));
    reader.readAsDataURL(file);
  }

  async function handlePunch(punchType: 'check_in' | 'check_out' | 'break_start' | 'break_end') {
    if (!activeProject) return;
    if (fieldActivityRequired && !remoteNote.trim()) {
      setError('Please describe the field activity reason before submitting.');
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const idempotencyKey = `web-${user.userId}-${punchType}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await api.punch({
        workSiteId: activeProject.id,
        punchType,
        deviceId: getBrowserDeviceId(),
        deviceTimeUtc: new Date().toISOString(),
        idempotencyKey,
        remoteNote: remoteNote.trim() || undefined,
        ...(fieldActivityRequired
          ? {
              fieldActivityCategory: fieldCategory,
              fieldActivityAttachmentUrl: fieldAttachmentDataUrl,
            }
          : {}),
      });
      setOnBreak(punchType === 'break_start');
      setFieldActivityRequired(false);
      setFieldAttachmentName('');
      setFieldAttachmentDataUrl(undefined);
      if (punchType === 'check_in' || punchType === 'check_out') {
        setRemoteNote('');
      }
      setNotice(`${punchType.replace('_', ' ')} recorded for ${activeProject.name} (Source: Web).`);
      await loadOverview(activeProject.id);
      onRefresh();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.code === 'WEB_PUNCH_BLOCKED' || apiErr.code === 'WEB_NETWORK_BLOCKED') {
        setBlockedInfo({
          message: apiErr.message || t.openWorkspaceAppMsg,
          appLink: apiErr.appLink || '/mobile',
        });
      } else if (apiErr.code === 'REASON_REQUIRED' || apiErr.code === 'FIELD_ACTIVITY_REQUIRED') {
        setFieldActivityRequired(true);
        setError(apiErr.message || 'Outside geofence: please provide a Field Activity category and comment.');
      } else {
        setError(apiErr.message || 'Punch failed');
      }
    } finally {
      setBusy(false);
    }
  }

  // Real computed metrics
  const tiles = overview?.tiles ?? {
    todayCheckedIn: attendance.filter((a) => !a.checkOutUtc).length,
    todayCheckedOut: attendance.filter((a) => Boolean(a.checkOutUtc)).length,
    todayTotal: attendance.length,
    pendingRemoteReviews: attendance.filter((a) => a.approvalStatus === 'pending_review').length,
    activeEmployees: employees.filter((e) => e.active).length,
    configuredSites: workSites.length,
  };

  const employeeById = useMemo(() => {
    const map = new Map<string, EmployeeDTO>();
    for (const e of employees) map.set(e.id, e);
    return map;
  }, [employees]);

  const scopedEmployees = useMemo(() => {
    if (!activeProject) return employees;
    const filtered = employees.filter(
      (e) =>
        e.workSiteId === activeProject.id ||
        Boolean(e.assignedProjectIds?.includes(activeProject.id)),
    );
    return filtered.length > 0 ? filtered : employees;
  }, [employees, activeProject]);

  const totalEmployeesCount = scopedEmployees.length || tiles.activeEmployees;
  const activeEmployeesCount =
    scopedEmployees.length > 0
      ? scopedEmployees.filter((e) => e.active).length
      : tiles.activeEmployees;
  const activeRatio =
    totalEmployeesCount > 0 ? Math.min(1, activeEmployeesCount / totalEmployeesCount) : 0;

  // Today's local attendance scoped to project when selected
  const todayIso = toIsoDate(new Date());
  const todayRecords = useMemo(() => {
    const sameDay = attendance.filter((r) => r.workDateLocal === todayIso);
    const pool = sameDay.length > 0 ? sameDay : attendance;
    if (!activeProject) return pool;
    const bySite = pool.filter((r) => r.workSiteId === activeProject.id);
    return bySite;
  }, [attendance, todayIso, activeProject]);

  const onShiftEmployeePeople = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ id: string; name: string; photoUrl?: string | null }> = [];
    for (const rec of todayRecords) {
      if (rec.checkOutUtc !== null) continue;
      if (seen.has(rec.employeeId)) continue;
      seen.add(rec.employeeId);
      const emp = employeeById.get(rec.employeeId);
      list.push({
        id: rec.employeeId,
        name: rec.employeeName || emp?.fullName || rec.employeeId,
        photoUrl: emp?.processedPhotoUrl || null,
      });
    }
    return list;
  }, [todayRecords, employeeById]);

  const onShiftCount =
    activeProject && todayRecords.length > 0 ? onShiftEmployeePeople.length : tiles.todayCheckedIn;

  const lateTodayCount = todayRecords.filter((r) => r.status === 'late').length;
  const offSiteTodayCount = todayRecords.filter(
    (r) => r.mode === 'remote_no_biometric' || r.approvalStatus === 'pending_review',
  ).length;
  const presentTodayCount = Math.max(
    tiles.todayCheckedIn + tiles.todayCheckedOut,
    todayRecords.length,
  );
  const expectedBase = Math.max(activeEmployeesCount, presentTodayCount);
  const absentTodayCount = Math.max(0, expectedBase - presentTodayCount);
  const attendanceTodayPct =
    expectedBase > 0 ? Math.min(100, Math.round((presentTodayCount / expectedBase) * 100)) : null;

  // Onboarding counts
  const onboardingInProgress = onboardingStats?.kpis?.inProgress ?? 0;
  const onboardingReadyReview = onboardingStats?.kpis?.readyForReview ?? 0;
  const onboardingStageValues = onboardingStats
    ? [
        onboardingStats.kpis.invited || 0,
        onboardingStats.kpis.inProgress || 0,
        onboardingStats.kpis.readyForReview || 0,
        onboardingStats.kpis.approved || 0,
      ]
    : [];

  // Schedule date tabs (3 days: today + next 2 days)
  const fallbackThreeDates = useMemo(() => {
    const out: string[] = [];
    const base = new Date();
    for (let i = 0; i < 3; i++) {
      const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
      out.push(toIsoDate(d));
    }
    return out;
  }, []);

  const displayScheduleDates = rosterDates.length >= 3 ? rosterDates.slice(0, 3) : fallbackThreeDates;
  const activeScheduleDate = displayScheduleDates[selectedScheduleIdx] || displayScheduleDates[0];

  const scheduleGroups = useMemo<ScheduleGroup[]>(() => {
    const byKey = new Map<string, ScheduleGroup>();
    const filteredRoster = activeProject
      ? rosterItems.filter((item) => !item.workSiteId || item.workSiteId === activeProject.id)
      : rosterItems;

    for (const item of filteredRoster) {
      const day = item.days?.find((d) => d.date === activeScheduleDate);
      if (!day || day.status !== 'Working') continue;
      const shiftName =
        day.shift?.name || (isAr ? 'وردية مجدولة' : 'Scheduled shift');
      const startLocal = day.effectiveStartLocal || day.shift?.startLocal || '00:00';
      const endLocal = day.effectiveEndLocal || day.shift?.endLocal || '00:00';
      const key = `${day.shift?.id || shiftName}-${startLocal}-${endLocal}`;
      const emp = employeeById.get(item.employeeId);
      const existing = byKey.get(key);
      if (existing) {
        existing.people.push({
          id: item.employeeId,
          name: item.fullName,
          photoUrl: emp?.processedPhotoUrl || null,
        });
      } else {
        byKey.set(key, {
          key,
          shiftName,
          startLocal,
          endLocal,
          isNight: Boolean(day.isNightCrossMidnight || day.shift?.crossesMidnight),
          people: [
            {
              id: item.employeeId,
              name: item.fullName,
              photoUrl: emp?.processedPhotoUrl || null,
            },
          ],
        });
      }
    }
    return Array.from(byKey.values()).sort(
      (a, b) => parseMinutes(a.startLocal) - parseMinutes(b.startLocal),
    );
  }, [rosterItems, activeScheduleDate, activeProject, employeeById, isAr]);

  // Next shift change time derived from real shifts
  const nextShiftChangeLabel = useMemo(() => {
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const times: number[] = [];
    for (const sh of rosterShifts) {
      if (!sh.active) continue;
      const s = parseMinutes(sh.startLocal);
      const e = parseMinutes(sh.endLocal);
      if (s >= 0) times.push(s);
      if (e >= 0) times.push(e);
    }
    for (const grp of scheduleGroups) {
      const s = parseMinutes(grp.startLocal);
      const e = parseMinutes(grp.endLocal);
      if (s >= 0) times.push(s);
      if (e >= 0) times.push(e);
    }
    if (times.length === 0) return null;
    const unique = Array.from(new Set(times)).sort((a, b) => a - b);
    const upcoming = unique.find((m) => m > nowMin) ?? unique[0];
    const hh = String(Math.floor(upcoming / 60)).padStart(2, '0');
    const mm = String(upcoming % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }, [rosterShifts, scheduleGroups]);

  // Trend chart computations
  const trendHasAnyData = trendData.some((p) => p.hasData);
  const trendMaxValue = useMemo(() => {
    if (trendSeries === 'attendance') return 100;
    const max = Math.max(
      1,
      ...trendData.map((p) => (trendSeries === 'late' ? p.lateDays : p.absentDays)),
    );
    return Math.ceil(max * 1.15);
  }, [trendData, trendSeries]);

  const activeHoveredPoint =
    hoveredMonthIdx !== null ? trendData[hoveredMonthIdx] || null : null;

  const zones = overview?.zones ?? [];
  const siteMarkers = activeProject
    ? [
        {
          id: activeProject.id,
          label: activeProject.name,
          lat: activeProject.latitude,
          lng: activeProject.longitude,
          tone: 'primary' as const,
        },
      ]
    : [];

  const recentCards = overview?.recentPunches ?? [];
  const canPunchWeb = overview
    ? overview.webPunchAllowed
    : activeProject?.webPunchPolicy !== 'require_mobile_app';

  // Gauge arc geometry (half-circle)
  const gaugeRadius = 42;
  const gaugeCircumference = Math.PI * gaugeRadius;
  const gaugeOffset = gaugeCircumference * (1 - activeRatio);

  // Mini bar chart for Present Today
  const miniBarMax = Math.max(1, tiles.todayCheckedIn, tiles.todayCheckedOut, lateTodayCount, offSiteTodayCount);
  const miniBars = [
    { key: 'in', label: isAr ? 'حضور' : 'IN', val: tiles.todayCheckedIn, color: 'var(--chart-1)' },
    { key: 'out', label: isAr ? 'خروج' : 'OUT', val: tiles.todayCheckedOut, color: 'var(--chart-4)' },
    { key: 'late', label: isAr ? 'تأخر' : 'LT', val: lateTodayCount, color: 'var(--chart-2)' },
    { key: 'off', label: isAr ? 'ميدان' : 'OFF', val: offSiteTodayCount, color: 'var(--chart-3)' },
  ];

  // Mini area chart geometry for Onboarding
  const miniAreaPath = useMemo(() => {
    const vals = onboardingStageValues.length > 0 ? onboardingStageValues : [0, 0, 0, 0];
    const max = Math.max(1, ...vals);
    const w = 122;
    const h = 48;
    const pts = vals.map((v, i) => ({
      x: (i / Math.max(1, vals.length - 1)) * w,
      y: h - 4 - (v / max) * (h - 10),
    }));
    const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const area = `${line} L ${w} ${h} L 0 ${h} Z`;
    return { line, area, pts };
  }, [onboardingStageValues]);

  // Trend SVG line/area coordinates
  const trendChartW = 420;
  const trendChartH = 165;
  const trendPadX = 24;
  const trendPadY = 16;
  const trendStepX =
    trendData.length > 1 ? (trendChartW - trendPadX * 2) / (trendData.length - 1) : 0;

  const getSeriesVal = (p: TrendPoint): number | null => {
    if (!p.hasData) return null;
    if (trendSeries === 'attendance') return p.attendancePct;
    if (trendSeries === 'late') return p.lateDays;
    return p.absentDays;
  };

  const trendColor =
    trendSeries === 'attendance'
      ? 'var(--chart-1)'
      : trendSeries === 'late'
        ? 'var(--chart-2)'
        : 'var(--red-ink)';

  const trendCoords = trendData.map((p, i) => {
    const val = getSeriesVal(p);
    const x = trendPadX + i * trendStepX;
    const y =
      val === null
        ? null
        : trendPadY + (1 - val / Math.max(1, trendMaxValue)) * (trendChartH - trendPadY * 2);
    return { x, y, val, p };
  });

  const trendLineSegments = useMemo(() => {
    const segs: string[] = [];
    let current = '';
    for (const c of trendCoords) {
      if (c.y === null) {
        if (current) {
          segs.push(current);
          current = '';
        }
      } else {
        current = current
          ? `${current} L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`
          : `M ${c.x.toFixed(1)} ${c.y.toFixed(1)}`;
      }
    }
    if (current) segs.push(current);
    return segs;
  }, [trendCoords]);

  return (
    <div className={styles.dashboardRoot}>
      {view === 'dashboard' ? (
        <>
          {/* Overview Header */}
          <header className={styles.overviewHeader}>
            <div className={styles.overviewHeaderStart}>
              <h1 className={styles.overviewTitle}>{isAr ? 'نظرة عامة' : 'Overview'}</h1>
              <p className={styles.overviewSummary}>
                <button
                  type="button"
                  className={styles.summaryLink}
                  onClick={() => go('/attendance/requests')}
                >
                  {tiles.pendingRemoteReviews}{' '}
                  {isAr ? 'موافقات معلقة' : 'pending approvals'}
                </button>
                <span className={styles.summaryDot} aria-hidden="true">·</span>
                <button
                  type="button"
                  className={styles.summaryLink}
                  onClick={() => go('/attendance/appeals')}
                >
                  {pendingAppealsCount !== null ? pendingAppealsCount : '—'}{' '}
                  {isAr ? 'استئنافات' : 'appeals'}
                </button>
                <span className={styles.summaryDot} aria-hidden="true">·</span>
                <button
                  type="button"
                  className={styles.summaryLink}
                  onClick={() => go('/onboarding/candidates')}
                >
                  {onboardingStats !== null ? onboardingReadyReview : '—'}{' '}
                  {isAr ? 'مراجعات انضمام' : 'onboarding reviews'}
                </button>
              </p>
            </div>

            <div className={styles.overviewHeaderEnd}>
              <div className={styles.projectSelectWrap}>
                <span className={styles.projectSelectIcon} aria-hidden="true">
                  <Building2 size={15} />
                </span>
                <select
                  aria-label={isAr ? 'اختر المشروع' : 'Select project'}
                  className={styles.projectSelect}
                  value={activeProject?.id || ''}
                  onChange={(e) => handleProjectChange(e.target.value)}
                  disabled={selectableProjects.length === 0}
                >
                  {selectableProjects.length === 0 ? (
                    <option value="">{isAr ? 'لا توجد مشاريع بعد' : 'No projects yet'}</option>
                  ) : (
                    selectableProjects.map((ws) => (
                      <option key={ws.id} value={ws.id}>
                        {isAr && ws.nameAr ? ws.nameAr : ws.name}
                      </option>
                    ))
                  )}
                </select>
                <ChevronDown size={14} className={styles.projectSelectChevron} aria-hidden="true" />
              </div>
            </div>
          </header>

          {/* Three-Column Bento Grid */}
          <div className={styles.bentoGrid}>
            {/* START COLUMN: 3 MetricCards */}
            <div className={styles.bentoCol}>
              {/* 1. Total employees with half-circle gauge */}
              <StaggerItem index={0}>
                <button
                  type="button"
                  className={`${styles.bentoCard} ${styles.bentoCardInteractive}`}
                  onClick={() => go('/teams/employees')}
                >
                  <div className={styles.cardHead}>
                    <div className={styles.cardTitleGroup}>
                      <span className={styles.cardTitle}>
                        {isAr ? 'إجمالي الموظفين' : 'Total employees'}
                      </span>
                      <span className={styles.cardSubtitle}>
                        {isAr ? 'نشط مقابل الإجمالي' : 'Active vs total roster'}
                      </span>
                    </div>
                    <span className={styles.cardArrowBtn} aria-hidden="true">
                      <ArrowUpRight size={15} />
                    </span>
                  </div>
                  <div className={styles.metricRow}>
                    <div className={styles.metricNumberGroup}>
                      <div className={styles.metricBig}>
                        <CountUpMetric value={totalEmployeesCount} />
                      </div>
                      <span className={styles.metricMeta}>
                        {activeEmployeesCount} {isAr ? 'نشط' : 'active'}
                      </span>
                    </div>
                    <div className={styles.gaugeWrap} aria-hidden="true">
                      <svg viewBox="0 0 112 62" width="112" height="62">
                        <path
                          d="M 14 54 A 42 42 0 0 1 98 54"
                          fill="none"
                          stroke="var(--surface-2)"
                          strokeWidth="10"
                          strokeLinecap="round"
                        />
                        <path
                          d="M 14 54 A 42 42 0 0 1 98 54"
                          fill="none"
                          stroke="var(--chart-1)"
                          strokeWidth="10"
                          strokeLinecap="round"
                          strokeDasharray={gaugeCircumference}
                          strokeDashoffset={gaugeOffset}
                        />
                      </svg>
                      <span className={styles.gaugeCenterText}>
                        {Math.round(activeRatio * 100)}%
                      </span>
                    </div>
                  </div>
                </button>
              </StaggerItem>

              {/* 2. Present today with small bar chart */}
              <StaggerItem index={1}>
                <button
                  type="button"
                  className={`${styles.bentoCard} ${styles.bentoCardInteractive}`}
                  onClick={() => go('/attendance/records')}
                >
                  <div className={styles.cardHead}>
                    <div className={styles.cardTitleGroup}>
                      <span className={styles.cardTitle}>
                        {isAr ? 'الحاضرون اليوم' : 'Present today'}
                      </span>
                      <span className={styles.cardSubtitle}>
                        {isAr ? 'على رأس العمل الآن' : 'On shift now'}
                      </span>
                    </div>
                    <span className={styles.cardArrowBtn} aria-hidden="true">
                      <ArrowUpRight size={15} />
                    </span>
                  </div>
                  <div className={styles.metricRow}>
                    <div className={styles.metricNumberGroup}>
                      <div className={styles.metricBig}>
                        <CountUpMetric value={tiles.todayCheckedIn} />
                      </div>
                      <span className={styles.metricMeta}>
                        {tiles.todayCheckedOut} {isAr ? 'سجل خروج' : 'checked out'}
                      </span>
                    </div>
                    <div className={styles.miniBarChart} aria-hidden="true">
                      {miniBars.map((b) => {
                        const pct = Math.max(b.val > 0 ? 18 : 0, Math.round((b.val / miniBarMax) * 100));
                        return (
                          <div key={b.key} className={styles.miniBarCol}>
                            <div className={styles.miniBarTrack}>
                              <div
                                className={styles.miniBarFill}
                                style={{ height: `${pct}%`, backgroundColor: b.color }}
                              />
                            </div>
                            <span className={styles.miniBarLabel}>{b.label}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </button>
              </StaggerItem>

              {/* 3. Onboarding in progress with small area chart */}
              <StaggerItem index={2}>
                <button
                  type="button"
                  className={`${styles.bentoCard} ${styles.bentoCardInteractive}`}
                  onClick={() => go('/onboarding/dashboard')}
                >
                  <div className={styles.cardHead}>
                    <div className={styles.cardTitleGroup}>
                      <span className={styles.cardTitle}>
                        {isAr ? 'الانضمام قيد التنفيذ' : 'Onboarding in progress'}
                      </span>
                      <span className={styles.cardSubtitle}>
                        {onboardingStats
                          ? `${onboardingStats.kpis.total} ${isAr ? 'إجمالي المرشحين' : 'total candidates'}`
                          : isAr
                            ? 'حالة المرشحين الجدد'
                            : 'Candidate pipeline'}
                      </span>
                    </div>
                    <span className={styles.cardArrowBtn} aria-hidden="true">
                      <ArrowUpRight size={15} />
                    </span>
                  </div>
                  <div className={styles.metricRow}>
                    <div className={styles.metricNumberGroup}>
                      <div className={styles.metricBig}>
                        {onboardingStats ? <CountUpMetric value={onboardingInProgress} /> : '—'}
                      </div>
                      <span className={styles.metricMeta}>
                        {onboardingStats
                          ? `${onboardingReadyReview} ${isAr ? 'جاهز للمراجعة' : 'ready for review'}`
                          : isAr
                            ? 'لا توجد صلاحية عرض'
                            : 'Restricted view'}
                      </span>
                    </div>
                    <div className={styles.miniAreaWrap} aria-hidden="true">
                      <svg viewBox="0 0 122 48" width="122" height="48">
                        <path
                          d={miniAreaPath.area}
                          fill="var(--chart-1)"
                          fillOpacity={0.22}
                        />
                        <path
                          d={miniAreaPath.line}
                          fill="none"
                          stroke="var(--chart-3)"
                          strokeWidth="2"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                        {miniAreaPath.pts.map((pt, i) => (
                          <circle
                            key={i}
                            cx={pt.x}
                            cy={pt.y}
                            r="2.5"
                            fill="var(--surface)"
                            stroke="var(--chart-3)"
                            strokeWidth="1.5"
                          />
                        ))}
                      </svg>
                    </div>
                  </div>
                </button>
              </StaggerItem>
            </div>

            {/* CENTRE COLUMN: Live Site Map + 7-Month Attendance Trend */}
            <div className={styles.bentoCol}>
              {/* Live Site Card */}
              <StaggerItem index={1}>
                <section className={styles.bentoCard}>
                  <div className={styles.cardHead}>
                    <div className={styles.cardTitleGroup}>
                      <h2 className={styles.cardTitle}>
                        {activeProject
                          ? isAr && activeProject.nameAr
                            ? activeProject.nameAr
                            : activeProject.name
                          : isAr
                            ? 'الموقع المباشر'
                            : 'Live site'}
                      </h2>
                      <p className={styles.cardSubtitle}>
                        {activeProject
                          ? `${activeProject.radiusMeters}m · ${activeProject.timezone}`
                          : isAr
                            ? 'اختر مشروعاً لعرض النطاق الجغرافي'
                            : 'Select a project to view geofence'}
                      </p>
                    </div>
                    <button
                      type="button"
                      className={styles.cardArrowBtn}
                      aria-label={isAr ? 'فتح لوحة المشاريع' : 'Open projects dashboard'}
                      onClick={() => go('/projects/dashboard')}
                    >
                      <ArrowUpRight size={15} />
                    </button>
                  </div>

                  <div className={styles.liveMapFrame}>
                    {activeProject ? (
                      <>
                        <div className={styles.floatingShiftChip}>
                          <span className={styles.floatingChipDot} aria-hidden="true" />
                          <span className={styles.floatingChipText}>
                            {onShiftCount} {isAr ? 'على الوردية' : 'on shift'}
                            {nextShiftChangeLabel && (
                              <>
                                {' · '}
                                <span className={styles.floatingChipMuted}>
                                  {isAr
                                    ? `تغيير الوردية القادمة ${nextShiftChangeLabel}`
                                    : `next shift change ${nextShiftChangeLabel}`}
                                </span>
                              </>
                            )}
                          </span>
                        </div>
                        <MapView
                          fallbackCenter={{ lat: activeProject.latitude, lng: activeProject.longitude }}
                          defaultZoom={15}
                          zones={zones}
                          markers={siteMarkers}
                          attribution={mapProvider?.attribution}
                          tileUrlTemplate={mapProvider?.tileUrlTemplate}
                          maxZoom={mapProvider?.maxZoom}
                          fitTrigger={mapFitTrigger}
                          height={248}
                          editable={false}
                          disableGeolocation={true}
                        />
                      </>
                    ) : (
                      <div className={styles.emptyMapBox}>
                        {isAr
                          ? 'لا توجد مشاريع بعد. أضف مشروعك الأول من الإعدادات > مواقع العمل لعرض النطاقات الجغرافية.'
                          : 'No projects yet. Add your first project in Settings > Work sites & geofences to view site zones.'}
                      </div>
                    )}
                  </div>

                  <div className={styles.liveSiteFooter}>
                    <div className={styles.liveSitePeople}>
                      {onShiftEmployeePeople.length > 0 ? (
                        <AvatarStack people={onShiftEmployeePeople} max={5} size={30} />
                      ) : (
                        <Users size={16} color="var(--ink-muted)" aria-hidden="true" />
                      )}
                      <div className={styles.liveSiteMeta}>
                        <span className={styles.liveSiteMetaTitle}>
                          {onShiftEmployeePeople.length > 0
                            ? `${onShiftEmployeePeople.length} ${isAr ? 'موظف داخل الوردية حالياً' : 'checked in on site'}`
                            : isAr
                              ? 'لا يوجد حضور نشط حالياً'
                              : 'No active check-ins right now'}
                        </span>
                        <span className={styles.liveSiteMetaSub}>
                          {activeProject
                            ? `${zones.length} ${isAr ? 'نطاقات جغرافية' : 'geofence zones'}`
                            : isAr
                              ? 'لا يوجد مشروع محدد'
                              : 'No project selected'}
                        </span>
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => go('/settings/work-sites-geofences')}
                    >
                      {isAr ? 'النطاقات' : 'Geofences'}
                    </Button>
                  </div>
                </section>
              </StaggerItem>

              {/* 7-Month Attendance Trend Card */}
              <StaggerItem index={2} className={styles.bentoCardGrow}>
                <section className={`${styles.bentoCard} ${styles.bentoCardGrow}`}>
                  <div className={styles.cardHead}>
                    <div className={styles.cardTitleGroup}>
                      <h2 className={styles.cardTitle}>
                        {isAr ? 'اتجاه الحضور' : 'Attendance trend'}
                      </h2>
                      <p className={styles.cardSubtitle}>
                        {isAr ? 'آخر 7 أشهر من السجلات الفعلية' : 'Last 7 months from recorded logs'}
                      </p>
                    </div>
                    <button
                      type="button"
                      className={styles.cardArrowBtn}
                      aria-label={isAr ? 'فتح تقرير الحضور' : 'Open attendance report'}
                      onClick={() => go('/attendance/report')}
                    >
                      <ArrowUpRight size={15} />
                    </button>
                  </div>

                  <div className={styles.trendHeaderControls}>
                    <div className={styles.seriesPills} role="tablist" aria-label={isAr ? 'سلسلة البيانات' : 'Trend series'}>
                      {(
                        [
                          { id: 'attendance', label: isAr ? 'الحضور %' : 'Attendance %', color: 'var(--chart-1)' },
                          { id: 'late', label: isAr ? 'تأخر' : 'Late', color: 'var(--chart-2)' },
                          { id: 'absent', label: isAr ? 'غياب' : 'Absent', color: 'var(--red-ink)' },
                        ] as Array<{ id: TrendSeries; label: string; color: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          role="tab"
                          aria-selected={trendSeries === opt.id}
                          className={`${styles.seriesPill} ${trendSeries === opt.id ? styles.seriesPillActive : ''}`}
                          onClick={() => setTrendSeries(opt.id)}
                        >
                          <span className={styles.seriesSwatch} style={{ backgroundColor: opt.color }} />
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>

                    <div className={styles.trendReadout}>
                      {activeHoveredPoint ? (
                        activeHoveredPoint.hasData ? (
                          <>
                            <span className={styles.trendReadoutStrong}>{activeHoveredPoint.label}</span>
                            <span>
                              {trendSeries === 'attendance'
                                ? `${activeHoveredPoint.attendancePct ?? 0}%`
                                : trendSeries === 'late'
                                  ? `${activeHoveredPoint.lateDays} ${isAr ? 'يوم تأخر' : 'late days'}`
                                  : `${activeHoveredPoint.absentDays} ${isAr ? 'يوم غياب' : 'absent days'}`}
                            </span>
                          </>
                        ) : (
                          <span>
                            {activeHoveredPoint.label}: {isAr ? 'لا توجد سجلات' : 'No records'}
                          </span>
                        )
                      ) : trendHasAnyData ? (
                        <span>{isAr ? 'مرّر فوق أي شهر للتفاصيل' : 'Hover a month for details'}</span>
                      ) : null}
                    </div>
                  </div>

                  {trendLoading ? (
                    <Skeleton height={180} />
                  ) : !trendHasAnyData ? (
                    <EmptyState
                      title={isAr ? 'لا توجد بيانات تاريخية بعد' : 'No monthly attendance history yet'}
                      summary={
                        isAr
                          ? 'ستظهر منحنيات آخر 7 أشهر تلقائياً فور تسجيل حضور فعلي.'
                          : 'Your 7-month trend will populate automatically as real attendance logs are recorded.'
                      }
                    />
                  ) : (
                    <>
                      <div
                        className={styles.trendChartBox}
                        onMouseLeave={() => setHoveredMonthIdx(null)}
                      >
                        <svg
                          viewBox={`0 0 ${trendChartW} ${trendChartH + 26}`}
                          className={styles.trendSvg}
                          role="img"
                          aria-label={isAr ? 'رسم بياني لاتجاه الحضور' : 'Attendance trend chart'}
                        >
                          {/* Subtle horizontal gridlines */}
                          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                            const gy = trendPadY + frac * (trendChartH - trendPadY * 2);
                            const labelVal = Math.round(trendMaxValue * (1 - frac));
                            return (
                              <g key={frac}>
                                <line
                                  x1={trendPadX}
                                  y1={gy}
                                  x2={trendChartW - trendPadX}
                                  y2={gy}
                                  stroke="var(--border-subtle)"
                                  strokeWidth="1"
                                  strokeDasharray={frac === 1 ? undefined : '4 4'}
                                />
                                <text
                                  x={trendPadX - 6}
                                  y={gy + 3}
                                  textAnchor="end"
                                  fontSize="10"
                                  fill="var(--ink-muted)"
                                  fontFamily="var(--font-mono)"
                                >
                                  {trendSeries === 'attendance' ? `${labelVal}%` : labelVal}
                                </text>
                              </g>
                            );
                          })}

                          {/* Hovered vertical marker */}
                          {hoveredMonthIdx !== null && trendCoords[hoveredMonthIdx] && (
                            <line
                              x1={trendCoords[hoveredMonthIdx].x}
                              y1={trendPadY - 6}
                              x2={trendCoords[hoveredMonthIdx].x}
                              y2={trendChartH - trendPadY + 4}
                              stroke="var(--olive)"
                              strokeWidth="1.5"
                              strokeDasharray="3 3"
                            />
                          )}

                          {/* Data segments */}
                          {trendLineSegments.map((d, idx) => (
                            <path
                              key={idx}
                              d={d}
                              fill="none"
                              stroke={trendColor}
                              strokeWidth="2.75"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          ))}

                          {/* Dots & interactive hover hit bands */}
                          {trendCoords.map((c, idx) => {
                            const isHovered = hoveredMonthIdx === idx;
                            return (
                              <g key={c.p.yearMonth}>
                                {c.y !== null ? (
                                  <circle
                                    cx={c.x}
                                    cy={c.y}
                                    r={isHovered ? 6 : 4}
                                    fill={isHovered ? 'var(--accent)' : 'var(--surface)'}
                                    stroke={trendColor}
                                    strokeWidth="2.5"
                                  />
                                ) : (
                                  <circle
                                    cx={c.x}
                                    cy={trendChartH - trendPadY}
                                    r={isHovered ? 4 : 2.5}
                                    fill="var(--surface-2)"
                                    stroke="var(--border-strong)"
                                    strokeWidth="1.5"
                                  />
                                )}
                                <text
                                  x={c.x}
                                  y={trendChartH + 16}
                                  textAnchor="middle"
                                  fontSize="11"
                                  fontWeight={isHovered ? '700' : '500'}
                                  fill={isHovered ? 'var(--ink)' : 'var(--ink-muted)'}
                                >
                                  {c.p.label}
                                </text>
                                <rect
                                  x={c.x - Math.max(18, trendStepX / 2)}
                                  y={0}
                                  width={Math.max(36, trendStepX)}
                                  height={trendChartH + 22}
                                  fill="transparent"
                                  style={{ cursor: 'pointer' }}
                                  onMouseEnter={() => setHoveredMonthIdx(idx)}
                                  onFocus={() => setHoveredMonthIdx(idx)}
                                />
                              </g>
                            );
                          })}
                        </svg>
                      </div>
                      <p className={styles.trendHint}>
                        {isAr
                          ? 'الأشهر التي لا تحتوي على سجلات تظهر بنقاط رمادية فارغة.'
                          : 'Months without recorded logs appear as hollow baseline markers.'}
                      </p>
                    </>
                  )}
                </section>
              </StaggerItem>
            </div>

            {/* END COLUMN: Attendance Today + Schedule */}
            <div className={`${styles.bentoCol} ${styles.bentoColEnd}`}>
              {/* Attendance Today Card */}
              <StaggerItem index={2}>
                <section className={styles.bentoCard}>
                  <div className={styles.cardHead}>
                    <div className={styles.cardTitleGroup}>
                      <h2 className={styles.cardTitle}>
                        {isAr ? 'حضور اليوم' : 'Attendance today'}
                      </h2>
                      <p className={styles.cardSubtitle}>
                        {activeProject
                          ? isAr && activeProject.nameAr
                            ? activeProject.nameAr
                            : activeProject.name
                          : isAr
                            ? 'جميع المشاريع'
                            : 'All projects'}
                      </p>
                    </div>
                    <button
                      type="button"
                      className={styles.cardArrowBtn}
                      aria-label={isAr ? 'فتح سجلات الحضور' : 'Open attendance records'}
                      onClick={() => go('/attendance/records')}
                    >
                      <ArrowUpRight size={15} />
                    </button>
                  </div>

                  <div className={styles.todayHeadlineRow}>
                    <div className={styles.todayPercentWrap}>
                      <span className={styles.todayPercent}>
                        {attendanceTodayPct !== null ? (
                          <CountUpMetric value={attendanceTodayPct} suffix="%" />
                        ) : (
                          '—'
                        )}
                      </span>
                    </div>
                    {attendanceTodayPct === null ? (
                      <StatusChip tone="neutral" label={isAr ? 'لا توجد بيانات' : 'No roster'} />
                    ) : attendanceTodayPct >= 85 ? (
                      <StatusChip tone="green" label={isAr ? 'على المسار الصحيح' : 'On track'} />
                    ) : (
                      <StatusChip tone="peach" label={isAr ? 'يتطلب متابعة' : 'Watch closely'} />
                    )}
                  </div>

                  <div className={styles.todayProgressTrack} aria-hidden="true">
                    <div
                      className={styles.todayProgressFill}
                      style={{
                        width: `${attendanceTodayPct ?? 0}%`,
                        backgroundColor:
                          attendanceTodayPct !== null && attendanceTodayPct < 85
                            ? 'var(--chart-2)'
                            : 'var(--chart-1)',
                      }}
                    />
                  </div>

                  <div className={styles.todayBreakdownGrid}>
                    <div className={styles.todayStatBlock}>
                      <span className={styles.todayStatDotRow}>
                        <span className={styles.dotGreen} aria-hidden="true" />
                        <span className={styles.todayStatLabel}>{isAr ? 'حاضر' : 'Present'}</span>
                      </span>
                      <span className={styles.todayStatValue}>{presentTodayCount}</span>
                    </div>
                    <div className={styles.todayStatBlock}>
                      <span className={styles.todayStatDotRow}>
                        <span className={styles.dotRed} aria-hidden="true" />
                        <span className={styles.todayStatLabel}>{isAr ? 'غائب' : 'Absent'}</span>
                      </span>
                      <span className={styles.todayStatValue}>{absentTodayCount}</span>
                    </div>
                    <div className={styles.todayStatBlock}>
                      <span className={styles.todayStatDotRow}>
                        <span className={styles.dotPeach} aria-hidden="true" />
                        <span className={styles.todayStatLabel}>{isAr ? 'خارج الموقع' : 'Off-site'}</span>
                      </span>
                      <span className={styles.todayStatValue}>{offSiteTodayCount}</span>
                    </div>
                  </div>
                </section>
              </StaggerItem>

              {/* Schedule Card (3-day tabs + timeline) */}
              <StaggerItem index={3} className={styles.bentoCardGrow}>
                <section className={`${styles.bentoCard} ${styles.bentoCardGrow}`}>
                  <div className={styles.cardHead}>
                    <div className={styles.cardTitleGroup}>
                      <h2 className={styles.cardTitle}>
                        {isAr ? 'جدول الورديات' : 'Schedule'}
                      </h2>
                      <p className={styles.cardSubtitle}>
                        {activeScheduleDate}
                      </p>
                    </div>
                    <span className={styles.cardArrowBtn} aria-hidden="true">
                      <Calendar size={15} />
                    </span>
                  </div>

                  <div className={styles.scheduleDateTabs} role="tablist" aria-label={isAr ? 'أيام الجدول' : 'Schedule dates'}>
                    {displayScheduleDates.map((iso, idx) => {
                      const info = formatDayTabLabel(iso, idx, lang);
                      const isActive = idx === selectedScheduleIdx;
                      return (
                        <button
                          key={iso}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          className={`${styles.scheduleDateTab} ${isActive ? styles.scheduleDateTabActive : ''}`}
                          onClick={() => setSelectedScheduleIdx(idx)}
                        >
                          <span className={styles.scheduleDateDay}>{info.day}</span>
                          <span className={styles.scheduleDateNum}>{info.num}</span>
                        </button>
                      );
                    })}
                  </div>

                  {scheduleGroups.length === 0 ? (
                    <EmptyState
                      title={isAr ? 'لا توجد ورديات مجدولة' : 'No shifts scheduled'}
                      summary={
                        isAr
                          ? 'لم يتم تعيين ورديات عمل لهذا اليوم.'
                          : 'No working shifts are assigned for this day yet.'
                      }
                    />
                  ) : (
                    <div className={styles.scheduleTimeline}>
                      {scheduleGroups.map((grp) => (
                        <div key={grp.key} className={styles.scheduleItem}>
                          <div className={styles.scheduleTimeCol}>
                            <span>{grp.startLocal}</span>
                            <span className={styles.scheduleTimeEnd}>{grp.endLocal}</span>
                          </div>
                          <div className={styles.scheduleShiftCard}>
                            <div className={styles.scheduleShiftCardTop}>
                              <span className={styles.scheduleShiftName}>
                                {grp.shiftName}
                                {grp.isNight ? (isAr ? ' · ليلية' : ' · Night') : ''}
                              </span>
                              <span className={styles.scheduleShiftCount}>
                                {grp.people.length}
                              </span>
                            </div>
                            <AvatarStack people={grp.people} max={4} size={24} />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className={styles.scheduleFooterActions}>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => go('/attendance/shift-roster')}
                    >
                      <Calendar size={14} />
                      <span>{isAr ? 'التقويم' : 'Calendar'}</span>
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => go('/attendance/shifts')}
                    >
                      <Plus size={14} />
                      <span>{isAr ? 'إضافة' : 'Add'}</span>
                    </Button>
                  </div>
                </section>
              </StaggerItem>
            </div>
          </div>
        </>
      ) : (
        <header className={styles.myHeader}>
          <h1 className={styles.overviewTitle}>
            {isAr ? 'حضوري الشخصي' : 'My Attendance'}
          </h1>
          <p className={styles.mySummary}>
            {isAr
              ? 'سجّل حضورك وانصرافك واستعرض سجل بصماتك الأخيرة.'
              : 'Record check-in, breaks, and check-out and review your recent punches.'}
          </p>
        </header>
      )}

      {/* Existing Web Punch Panel + Geofence Map (100% preserved, restyled on new tokens) */}
      <div className={styles.overviewSplit}>
        <Card
          title={t.timeAndAttendancePanel}
          action={
            <StatusText
              tone={onBreak ? 'warning' : openSession ? 'success' : 'neutral'}
              label={onBreak ? 'On Break' : openSession ? t.activeSession : t.noActiveSession}
            />
          }
        >
          <div className={styles.punchFormStack}>
            <SelectField
              id="overview-project"
              label={t.selectWorkSite}
              value={activeProject?.id || ''}
              onChange={(e) => handleProjectChange(e.target.value)}
              disabled={Boolean(openSession) || selectableProjects.length === 0}
            >
              {selectableProjects.length === 0 ? (
                <option value="">{isAr ? 'لا توجد مشاريع بعد' : 'No projects yet'}</option>
              ) : (
                selectableProjects.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name} ({ws.siteType === 'remote_area' ? t.remoteNoBiometric : t.officeGeofence})
                  </option>
                ))
              )}
            </SelectField>

            <div className={styles.sourceReadonlyRow}>
              <span>{t.punchSourceLabel}</span>
              <span className={styles.sourceBadge}>{t.punchSourceWebAuto}</span>
            </div>

            {fieldActivityRequired && (
              <div className={styles.fieldActivityBox}>
                <strong>Field Activity Details Required</strong>
                <SelectField
                  id="overview-fa-cat"
                  label="Reason Category"
                  value={fieldCategory}
                  onChange={(e) => setFieldCategory(e.target.value as FieldActivityCategory)}
                >
                  {FIELD_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </SelectField>
                <TextAreaField
                  id="overview-fa-comment"
                  label="Comment"
                  value={remoteNote}
                  onChange={(e) => setRemoteNote(e.target.value)}
                  placeholder="Explain outside-zone activity"
                />
                <label className={styles.attachmentLabel}>
                  <span>
                    Optional attachment {fieldAttachmentName ? `(${fieldAttachmentName})` : ''}:
                  </span>
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    onChange={handleAttachmentChange}
                    className={styles.attachmentInput}
                  />
                </label>
              </div>
            )}

            {!fieldActivityRequired && (
              <TextAreaField
                id="overview-note"
                label={t.remoteNote}
                value={remoteNote}
                onChange={(e) => setRemoteNote(e.target.value)}
                placeholder={t.remoteNotePlaceholder}
              />
            )}

            {!canPunchWeb || blockedInfo ? (
              <div className={styles.policyBlockedBox}>
                <span>{blockedInfo?.message || t.openWorkspaceAppMsg}</span>
                <a className={styles.appLinkBtn} href={blockedInfo?.appLink || '/mobile'}>
                  Workspace App
                </a>
              </div>
            ) : (
              <div className={styles.punchActions}>
                {!openSession ? (
                  <Button
                    onClick={() => void handlePunch('check_in')}
                    disabled={busy || !activeProject || !activeProject.active}
                  >
                    {t.checkIn}
                  </Button>
                ) : (
                  <>
                    {!onBreak ? (
                      <Button variant="secondary" onClick={() => void handlePunch('break_start')} disabled={busy}>
                        {t.breakStart}
                      </Button>
                    ) : (
                      <Button variant="secondary" onClick={() => void handlePunch('break_end')} disabled={busy}>
                        {t.breakEnd}
                      </Button>
                    )}
                    <Button variant="danger" onClick={() => void handlePunch('check_out')} disabled={busy}>
                      {t.checkOut}
                    </Button>
                  </>
                )}
              </div>
            )}

            {error && <p className={styles.errorText}>{error}</p>}
            {notice && <p className={styles.noticeText}>{notice}</p>}
          </div>
        </Card>

        <Card title={activeProject ? `${activeProject.name} · Geofence Zones` : t.workSites}>
          {activeProject ? (
            <MapView
              fallbackCenter={{ lat: activeProject.latitude, lng: activeProject.longitude }}
              defaultZoom={15}
              zones={zones}
              markers={siteMarkers}
              attribution={mapProvider?.attribution}
              tileUrlTemplate={mapProvider?.tileUrlTemplate}
              maxZoom={mapProvider?.maxZoom}
              fitTrigger={mapFitTrigger}
              height={310}
              editable={false}
              disableGeolocation={true}
            />
          ) : (
            <div className={styles.emptyMapBox}>
              {isAr
                ? 'لا توجد مشاريع بعد. أضف مشروعك الأول من الإعدادات > مواقع العمل لعرض النطاقات الجغرافية.'
                : 'No projects yet. Add your first project in Settings > Work sites & geofences to view site zones.'}
            </div>
          )}
        </Card>
      </div>

      {/* My Attendance History (Employee self-service view) */}
      {view === 'my' && (
        <Card title={t.myAttendanceHistoryTitle}>
          {myRecentPunches.length === 0 ? (
            <EmptyState title={t.emptyState} />
          ) : (
            <div className={styles.recentCardsGrid}>
              {myRecentPunches.map((p) => (
                <div key={p.id} className={styles.punchCard}>
                  <div className={styles.punchCardBody}>
                    <div className={styles.punchCardHeader}>
                      <span className={styles.punchCardName}>{p.workDateLocal}</span>
                      <span className={styles.directionTag}>{p.punchType.replace('_', ' ').toUpperCase()}</span>
                    </div>
                    <div className={styles.punchCardMeta}>
                      <span>{p.source}</span>
                      <span>·</span>
                      <span>{p.geofenceInside === false ? 'Outside zone' : 'In zone'}</span>
                    </div>
                    <div className={styles.punchCardFooter}>
                      <span>{formatUtcInTimezone(p.serverTimeUtc, activeProject?.timezone || 'UTC', lang)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Recent Attendance Cards (Admin/Manager Dashboard view) */}
      {view === 'dashboard' && (
        <Card title={t.recentAttendanceCardsTitle}>
          {loading && recentCards.length === 0 ? (
            <Skeleton height={88} />
          ) : recentCards.length === 0 ? (
            <EmptyState title={t.emptyState} />
          ) : (
            <div className={styles.recentCardsGrid}>
              {recentCards.map((card) => (
                <div key={card.id} className={styles.punchCard}>
                  <EmployeeAvatar
                    name={card.employeeName}
                    photoUrl={card.employeePhotoUrl}
                    photoStatus={card.photoStatus}
                    size="md"
                  />
                  <div className={styles.punchCardBody}>
                    <div className={styles.punchCardHeader}>
                      <span className={styles.punchCardName}>{card.employeeName}</span>
                      <span className={styles.directionTag}>
                        {card.direction === 'out' ? 'OUT' : 'IN'}
                      </span>
                    </div>
                    <div className={styles.punchCardMeta}>
                      <span>{card.workSiteName}</span>
                      <span>·</span>
                      <span>{card.source === 'mobile' ? 'Mobile app' : card.source}</span>
                    </div>
                    <div className={styles.punchCardFooter}>
                      <span>{formatUtcInTimezone(card.occurredAtUtc, activeProject?.timezone || 'UTC', lang)}</span>
                      <StatusText
                        tone={card.insideZone && card.status === 'verified' ? 'success' : 'warning'}
                        label={card.status.replace('_', ' ')}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
