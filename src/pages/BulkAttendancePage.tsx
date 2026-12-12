import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { api } from '../api/client';
import { MultiDateCalendarPicker } from '../components/MultiDateCalendarPicker';
import { TimeAmPmInput } from '../components/TimeAmPmInput';
import { Button } from '../components/ui/Button';
import { StatusText } from '../components/ui/StatusText';
import { getStoredPageSize, PAGE_SIZE_OPTIONS, saveStoredPageSize } from '../components/ui/tableUtils';
import { translations, type Lang } from '../i18n/translations';
import type {
  BulkAttendanceDayCellDTO,
  BulkAttendanceGridResponse,
  BulkAttendanceRowDTO,
  BulkAttendanceSaveBatchResult,
  BulkAttendanceSaveEntryInput,
  BulkCalendarDayMetaDTO,
  BulkDayStatus,
  Company,
  WorkSite,
} from '../types/api';
import styles from './BulkAttendancePage.module.css';

interface BulkAttendancePageProps {
  lang: Lang;
  userId?: string;
  company?: Company;
  workSites: WorkSite[];
  onClose: () => void;
  onSaved?: () => void;
}

interface StagedEdit {
  employeeId: string;
  employeeName: string;
  workDateLocal: string;
  status: BulkDayStatus;
  checkInLocal: string;
  checkOutLocal: string;
  note: string;
  willOverwrite: boolean;
}

const COLLAPSED_ROW_HEIGHT = 64;
const SUB_DAY_ROW_HEIGHT = 44;
const SUB_PANEL_PADDING = 22;

function getTodayIsoInTz(tz?: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'Asia/Riyadh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function makeClientKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `bulk-${crypto.randomUUID()}`;
  }
  return `bulk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function editKey(employeeId: string, dateStr: string): string {
  return `${employeeId}:${dateStr}`;
}

function toMinutes(hhmm: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec((hhmm || '').trim());
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function BulkAttendancePage({ lang, userId, company, workSites, onClose, onSaved }: BulkAttendancePageProps) {
  const t = translations[lang];
  const initialToday = useMemo(() => getTodayIsoInTz(company?.defaultTimezone), [company?.defaultTimezone]);

  // Filters
  const [selectedDates, setSelectedDates] = useState<string[]>([initialToday]);
  const [viewedMonth, setViewedMonth] = useState<string>(() => initialToday.slice(0, 7));
  const [calendarMeta, setCalendarMeta] = useState<BulkCalendarDayMetaDTO[]>([]);
  const [todayLocal, setTodayLocal] = useState<string>(initialToday);
  const [department, setDepartment] = useState<string>('');
  const [workSiteId, setWorkSiteId] = useState<string>('');
  const [searchInput, setSearchInput] = useState<string>('');
  const [searchDebounced, setSearchDebounced] = useState<string>('');
  const [recordFilter, setRecordFilter] = useState<'unmarked' | 'marked'>('unmarked');
  const [overwrite, setOverwrite] = useState<boolean>(false);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(() => getStoredPageSize('bulk-attendance', userId));

  // Quick Fill Bar
  const [quickStatus, setQuickStatus] = useState<BulkDayStatus>('Full Day');
  const [quickStart, setQuickStart] = useState<string>('');
  const [quickEnd, setQuickEnd] = useState<string>('');
  const [bulkNote, setBulkNote] = useState<string>('');
  const [noteErrorHighlight, setNoteErrorHighlight] = useState<boolean>(false);
  const noteInputRef = useRef<HTMLInputElement | null>(null);

  // Grid Data & Cross-page Selections / Edits
  const [grid, setGrid] = useState<BulkAttendanceGridResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saveResult, setSaveResult] = useState<BulkAttendanceSaveBatchResult | null>(null);

  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<Set<string>>(() => new Set());
  const [explicitDayTicks, setExplicitDayTicks] = useState<Set<string>>(() => new Set());
  const [expandedEmployeeIds, setExpandedEmployeeIds] = useState<Set<string>>(() => new Set());
  const [stagedEdits, setStagedEdits] = useState<Map<string, StagedEdit>>(() => new Map());
  const rowCacheRef = useRef<Map<string, BulkAttendanceRowDTO>>(new Map());

  // Modals & Idempotency
  const [confirmOverwriteOpen, setConfirmOverwriteOpen] = useState<boolean>(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState<boolean>(false);
  const pendingIdemKeyRef = useRef<string>(makeClientKey());

  // Virtual Scrolling
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState<number>(0);
  const [viewportHeight, setViewportHeight] = useState<number>(520);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchDebounced(searchInput);
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let cancelled = false;
    api
      .bulkAttendanceCalendarMeta(viewedMonth, workSiteId || undefined)
      .then((res) => {
        if (cancelled) return;
        setCalendarMeta(res.days);
        setTodayLocal(res.todayLocal);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [viewedMonth, workSiteId]);

  const loadGrid = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.bulkAttendanceGrid({
        dates: selectedDates,
        department: department || undefined,
        workSiteId: workSiteId || undefined,
        q: searchDebounced || undefined,
        recordFilter,
        page,
        pageSize,
      });
      setGrid(res);
      setTodayLocal(res.todayLocal);
      for (const r of res.items) {
        rowCacheRef.current.set(r.employeeId, r);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load bulk attendance grid');
    } finally {
      setLoading(false);
    }
  }, [selectedDates, department, workSiteId, searchDebounced, recordFilter, page, pageSize]);

  useEffect(() => {
    void loadGrid();
  }, [loadGrid]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const measure = () => setViewportHeight(el.clientHeight || 520);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  const rows = grid?.items ?? [];

  // Rotate idempotency key whenever staged edits / bulk note / overwrite change
  const bumpIdempotencyKey = useCallback(() => {
    pendingIdemKeyRef.current = makeClientKey();
  }, []);

  function getEmployeeTargetDates(row: BulkAttendanceRowDTO): BulkAttendanceDayCellDTO[] {
    const explicitForEmp = row.days.filter((d) => explicitDayTicks.has(editKey(row.employeeId, d.workDateLocal)));
    if (explicitForEmp.length > 0) {
      return explicitForEmp;
    }
    // Multi-day quick fill skips weekly offs & public holidays unless explicitly ticked
    if (row.days.length > 1) {
      return row.days.filter((d) => !d.isWeeklyOff && !d.isHoliday);
    }
    return row.days;
  }

  const visibleRowIds = useMemo(() => rows.map((r) => r.employeeId), [rows]);
  const allVisibleSelected =
    visibleRowIds.length > 0 && visibleRowIds.every((id) => selectedEmployeeIds.has(id));

  function toggleSelectAllVisible(checked: boolean) {
    setSelectedEmployeeIds((prev) => {
      const next = new Set(prev);
      for (const id of visibleRowIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function toggleRowSelection(employeeId: string) {
    setSelectedEmployeeIds((prev) => {
      const next = new Set(prev);
      if (next.has(employeeId)) next.delete(employeeId);
      else next.add(employeeId);
      return next;
    });
  }

  function toggleExpandRow(employeeId: string) {
    setExpandedEmployeeIds((prev) => {
      const next = new Set(prev);
      if (next.has(employeeId)) next.delete(employeeId);
      else next.add(employeeId);
      return next;
    });
  }

  function toggleExplicitDayTick(employeeId: string, dateStr: string) {
    const k = editKey(employeeId, dateStr);
    setExplicitDayTicks((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  function resolveTargetRows(): BulkAttendanceRowDTO[] {
    if (selectedEmployeeIds.size > 0) {
      const targets: BulkAttendanceRowDTO[] = [];
      for (const empId of selectedEmployeeIds) {
        const row = rows.find((r) => r.employeeId === empId) || rowCacheRef.current.get(empId);
        if (row) targets.push(row);
      }
      return targets;
    }
    return rows;
  }

  function handleApplyQuickFill() {
    setErrorMsg(null);
    setSaveResult(null);
    if (!bulkNote.trim()) {
      setNoteErrorHighlight(true);
      setErrorMsg(t.bulkNoteRequiredError);
      noteInputRef.current?.focus();
      return;
    }
    setNoteErrorHighlight(false);

    if (quickStatus === 'Full Day' && quickStart && quickEnd && quickStart === quickEnd) {
      setErrorMsg(t.bulkEqualTimesError);
      return;
    }

    const targets = resolveTargetRows();
    if (targets.length === 0) return;

    setStagedEdits((prev) => {
      const next = new Map(prev);
      for (const row of targets) {
        const targetDays = getEmployeeTargetDates(row);
        for (const day of targetDays) {
          if (day.isLocked) continue;
          if (day.hasRecord && !overwrite) continue;
          const k = editKey(row.employeeId, day.workDateLocal);
          const existingEdit = next.get(k);
          next.set(k, {
            employeeId: row.employeeId,
            employeeName: row.fullName,
            workDateLocal: day.workDateLocal,
            status: quickStatus,
            checkInLocal:
              quickStatus === 'Full Day'
                ? quickStart || row.shiftStartLocal
                : '',
            checkOutLocal:
              quickStatus === 'Full Day'
                ? quickEnd || row.shiftEndLocal
                : '',
            note: existingEdit?.note ?? day.note ?? '',
            willOverwrite: day.hasRecord,
          });
        }
      }
      return next;
    });
    bumpIdempotencyKey();
  }

  function handleClear() {
    setErrorMsg(null);
    setQuickStart('');
    setQuickEnd('');
    const targets = resolveTargetRows();
    const targetIds = new Set(targets.map((r) => r.employeeId));
    setStagedEdits((prev) => {
      const next = new Map(prev);
      for (const [k, edit] of next.entries()) {
        if (targetIds.has(edit.employeeId)) {
          next.delete(k);
        }
      }
      return next;
    });
    bumpIdempotencyKey();
  }

  function updateRowInline(
    row: BulkAttendanceRowDTO,
    patch: Partial<Pick<StagedEdit, 'status' | 'checkInLocal' | 'checkOutLocal' | 'note'>>,
    specificDate?: string,
  ) {
    setSaveResult(null);
    const targetDays = specificDate
      ? row.days.filter((d) => d.workDateLocal === specificDate)
      : getEmployeeTargetDates(row);

    setStagedEdits((prev) => {
      const next = new Map(prev);
      for (const day of targetDays) {
        if (day.isLocked) continue;
        if (day.hasRecord && !overwrite) continue;
        const k = editKey(row.employeeId, day.workDateLocal);
        const current = next.get(k);
        const nextStatus = patch.status ?? current?.status ?? 'Full Day';
        const nextIn =
          patch.checkInLocal !== undefined
            ? patch.checkInLocal
            : current?.checkInLocal ?? (day.checkInLocal || row.shiftStartLocal);
        const nextOut =
          patch.checkOutLocal !== undefined
            ? patch.checkOutLocal
            : current?.checkOutLocal ?? (day.checkOutLocal || row.shiftEndLocal);
        const nextNote =
          patch.note !== undefined ? patch.note : current?.note ?? day.note ?? '';
        next.set(k, {
          employeeId: row.employeeId,
          employeeName: row.fullName,
          workDateLocal: day.workDateLocal,
          status: nextStatus,
          checkInLocal: nextStatus === 'Full Day' ? nextIn : '',
          checkOutLocal: nextStatus === 'Full Day' ? nextOut : '',
          note: nextNote,
          willOverwrite: day.hasRecord,
        });
      }
      return next;
    });
    bumpIdempotencyKey();
  }

  function getRowPreview(row: BulkAttendanceRowDTO): {
    stagedList: StagedEdit[];
    status?: BulkDayStatus;
    checkInLocal: string;
    checkOutLocal: string;
    note: string;
    crossesMidnight: boolean;
  } {
    const stagedList = row.days
      .map((d) => stagedEdits.get(editKey(row.employeeId, d.workDateLocal)))
      .filter((x): x is StagedEdit => Boolean(x));
    const firstStaged = stagedList[0];
    const checkInLocal = firstStaged
      ? firstStaged.checkInLocal
      : row.days[0]?.checkInLocal || row.defaultCheckInLocal;
    const checkOutLocal = firstStaged
      ? firstStaged.checkOutLocal
      : row.days[0]?.checkOutLocal || row.defaultCheckOutLocal;
    const note = firstStaged ? firstStaged.note : row.defaultNote;
    const mIn = toMinutes(checkInLocal);
    const mOut = toMinutes(checkOutLocal);
    const crossesMidnight = mIn >= 0 && mOut >= 0 && mOut < mIn;
    return {
      stagedList,
      status: firstStaged?.status,
      checkInLocal,
      checkOutLocal,
      note,
      crossesMidnight,
    };
  }

  const actionableStagedEntries = useMemo(() => {
    const list: StagedEdit[] = [];
    for (const edit of stagedEdits.values()) {
      if (edit.willOverwrite && !overwrite) continue;
      list.push(edit);
    }
    return list;
  }, [stagedEdits, overwrite]);

  const footerCounts = useMemo(() => {
    if (actionableStagedEntries.length > 0) {
      let overwriteCount = 0;
      let newCount = 0;
      for (const e of actionableStagedEntries) {
        if (e.willOverwrite) overwriteCount++;
        else newCount++;
      }
      return {
        selectedCount: selectedEmployeeIds.size > 0 ? selectedEmployeeIds.size : actionableStagedEntries.length,
        totalEntries: actionableStagedEntries.length,
        newCount,
        overwriteCount,
      };
    }

    let newCount = 0;
    let overwriteCount = 0;
    for (const empId of selectedEmployeeIds) {
      const row = rows.find((r) => r.employeeId === empId) || rowCacheRef.current.get(empId);
      if (!row) continue;
      for (const d of getEmployeeTargetDates(row)) {
        if (d.isLocked) continue;
        if (d.hasRecord) {
          if (overwrite) overwriteCount++;
        } else {
          newCount++;
        }
      }
    }
    return {
      selectedCount: selectedEmployeeIds.size,
      totalEntries: newCount + overwriteCount,
      newCount,
      overwriteCount,
    };
  }, [actionableStagedEntries, selectedEmployeeIds, rows, overwrite, explicitDayTicks]);

  async function executeSave(entriesToSave: BulkAttendanceSaveEntryInput[]) {
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await api.bulkAttendanceSave({
        idempotencyKey: pendingIdemKeyRef.current,
        bulkNote: bulkNote.trim(),
        overwrite,
        entries: entriesToSave,
      });
      setSaveResult(res);
      if (!res.deduplicated) {
        bumpIdempotencyKey();
      }
      const savedKeys = new Set(
        res.items
          .filter((i) => i.action === 'created' || i.action === 'replaced')
          .map((i) => editKey(i.employeeId, i.workDateLocal)),
      );
      setStagedEdits((prev) => {
        const next = new Map(prev);
        for (const k of savedKeys) next.delete(k);
        return next;
      });
      await loadGrid();
      onSaved?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save bulk attendance');
    } finally {
      setSaving(false);
    }
  }

  function buildPayloadEntries(): BulkAttendanceSaveEntryInput[] {
    if (actionableStagedEntries.length > 0) {
      return actionableStagedEntries.map((e) => ({
        employeeId: e.employeeId,
        workDateLocal: e.workDateLocal,
        status: e.status,
        ...(e.status === 'Full Day'
          ? { checkInLocal: e.checkInLocal, checkOutLocal: e.checkOutLocal }
          : {}),
        ...(e.note.trim() ? { note: e.note.trim() } : {}),
      }));
    }
    return [];
  }

  function handleSaveClick() {
    setErrorMsg(null);
    setSaveResult(null);
    if (!bulkNote.trim()) {
      setNoteErrorHighlight(true);
      setErrorMsg(t.bulkNoteRequiredError);
      noteInputRef.current?.focus();
      return;
    }
    setNoteErrorHighlight(false);

    const payloadEntries = buildPayloadEntries();
    if (payloadEntries.length === 0) {
      setErrorMsg(t.bulkNothingToSaveError);
      return;
    }

    for (const item of payloadEntries) {
      if (item.status === 'Full Day' && item.checkInLocal && item.checkOutLocal && item.checkInLocal === item.checkOutLocal) {
        setErrorMsg(`${t.bulkEqualTimesError} (${item.workDateLocal})`);
        return;
      }
    }

    if (overwrite && footerCounts.overwriteCount > 0) {
      setConfirmOverwriteOpen(true);
      return;
    }
    void executeSave(payloadEntries);
  }

  function handleRequestClose() {
    if (stagedEdits.size > 0) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  }

  // Variable-height virtual windowing
  const virtualMetrics = useMemo(() => {
    const heights: number[] = [];
    const offsets: number[] = [];
    let acc = 0;
    for (const row of rows) {
      const expanded = expandedEmployeeIds.has(row.employeeId);
      const h =
        COLLAPSED_ROW_HEIGHT +
        (expanded ? row.days.length * SUB_DAY_ROW_HEIGHT + SUB_PANEL_PADDING : 0);
      offsets.push(acc);
      heights.push(h);
      acc += h;
    }
    const overscan = 4;
    let startIdx = 0;
    while (startIdx < rows.length && offsets[startIdx] + heights[startIdx] < scrollTop) {
      startIdx++;
    }
    startIdx = Math.max(0, startIdx - overscan);

    let endIdx = startIdx;
    while (endIdx < rows.length && offsets[endIdx] < scrollTop + viewportHeight) {
      endIdx++;
    }
    endIdx = Math.min(rows.length, endIdx + overscan);

    const topSpacer = startIdx > 0 ? offsets[startIdx] : 0;
    const bottomSpacer =
      endIdx < rows.length
        ? Math.max(0, acc - (offsets[endIdx - 1] + heights[endIdx - 1]))
        : 0;

    return {
      visibleRows: rows.slice(startIdx, endIdx),
      startIdx,
      topSpacer,
      bottomSpacer,
    };
  }, [rows, expandedEmployeeIds, scrollTop, viewportHeight]);

  // Keyboard navigation vertically across rows in same column
  function handleGridKeyNav(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return;
    const target = e.currentTarget;
    const rowKey = target.getAttribute('data-row-key');
    const colKey = target.getAttribute('data-col-key');
    if (!rowKey || !colKey) return;

    const currentIdx = rows.findIndex((r) => r.employeeId === rowKey);
    if (currentIdx === -1) return;

    const delta = e.key === 'ArrowUp' ? -1 : 1;
    const nextIdx = currentIdx + delta;
    if (nextIdx < 0 || nextIdx >= rows.length) return;

    e.preventDefault();
    const nextEmpId = rows[nextIdx].employeeId;
    const selector = `[data-row-key="${nextEmpId}"][data-col-key="${colKey}"]`;
    const nextEl = scrollContainerRef.current?.querySelector<HTMLElement>(selector);
    nextEl?.focus();
  }

  const departmentOptions = useMemo(() => {
    const set = new Set<string>(company?.departments ?? []);
    for (const d of grid?.departments ?? []) set.add(d);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [company?.departments, grid?.departments]);

  const siteOptions = useMemo(() => {
    if (grid?.sites && grid.sites.length > 0) return grid.sites;
    return workSites.map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      nameAr: s.nameAr,
      timezone: s.timezone,
    }));
  }, [grid?.sites, workSites]);

  const summaryString =
    lang === 'ar'
      ? `${footerCounts.selectedCount} محدد (${footerCounts.totalEntries} سجل): ${footerCounts.newCount} جديد، ${footerCounts.overwriteCount} استبدال`
      : `${footerCounts.selectedCount} selected: ${footerCounts.newCount} new, ${footerCounts.overwriteCount} overwrite`;

  return (
    <div className={styles.page}>
      {/* 1. Title bar */}
      <div className={styles.titleBar}>
        <div className={styles.titleLeft}>
          <h2 className={styles.title}>{t.bulkTitle}</h2>
          <span className={styles.todayDate}>{todayLocal}</span>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={handleRequestClose}
          aria-label={t.bulkClose}
          data-testid="bulk-close-top"
        >
          <X size={15} aria-hidden="true" />
        </Button>
      </div>

      {/* 2. Filter row */}
      <div className={styles.filterCard}>
        <div className={styles.filterControl} style={{ minWidth: 260, flex: '1 1 280px' }}>
          <MultiDateCalendarPicker
            lang={lang}
            selectedDates={selectedDates}
            onChangeDates={(nextDates) => {
              setSelectedDates(nextDates);
              setPage(1);
            }}
            viewedMonth={viewedMonth}
            onChangeMonth={setViewedMonth}
            calendarMeta={calendarMeta}
            todayLocal={todayLocal}
            labels={{
              datesLabel: t.bulkDatesLabel,
              selectWeek: t.bulkSelectWeek,
              selectFullMonth: t.bulkSelectFullMonth,
              datesSelectedCount: t.bulkDatesSelectedCount,
              weeklyOffTag: t.bulkWeeklyOffTag,
              holidayTag: t.bulkHolidayTag,
              done: t.bulkClose,
            }}
          />
        </div>

        <div className={styles.filterControl}>
          <label htmlFor="bulk-dept-filter" className={styles.filterLabel}>
            {t.department}
          </label>
          <select
            id="bulk-dept-filter"
            className={styles.selectInput}
            value={department}
            onChange={(e) => {
              setDepartment(e.target.value);
              setPage(1);
            }}
          >
            <option value="">{t.bulkAllDepartments}</option>
            {departmentOptions.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>

        <div className={styles.filterControl}>
          <label htmlFor="bulk-site-filter" className={styles.filterLabel}>
            {t.site}
          </label>
          <select
            id="bulk-site-filter"
            className={styles.selectInput}
            value={workSiteId}
            onChange={(e) => {
              setWorkSiteId(e.target.value);
              setPage(1);
            }}
          >
            <option value="">{t.bulkAllSites}</option>
            {siteOptions.map((s) => (
              <option key={s.id} value={s.id}>
                {lang === 'ar' && s.nameAr ? s.nameAr : s.name}
              </option>
            ))}
          </select>
        </div>

        <div className={`${styles.filterControl} ${styles.filterSearch}`}>
          <label htmlFor="bulk-search-input" className={styles.filterLabel}>
            {t.employee}
          </label>
          <input
            id="bulk-search-input"
            type="search"
            className={styles.textInput}
            placeholder={t.bulkSearchPlaceholder}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>

        <div className={styles.filterControl}>
          <span className={styles.filterLabel}>{t.filterAll}</span>
          <div className={styles.toggleGroup} role="group" aria-label="Record filter">
            <button
              type="button"
              className={`${styles.toggleBtn} ${recordFilter === 'unmarked' ? styles.toggleBtnActive : ''}`}
              onClick={() => {
                setRecordFilter('unmarked');
                setPage(1);
              }}
            >
              {t.bulkUnmarkedOnly}
            </button>
            <button
              type="button"
              className={`${styles.toggleBtn} ${recordFilter === 'marked' ? styles.toggleBtnActive : ''}`}
              onClick={() => {
                setRecordFilter('marked');
                setPage(1);
              }}
            >
              {t.bulkMarkedOnly}
            </button>
          </div>
        </div>

        <label className={styles.overwriteLabel}>
          <input
            id="bulk-overwrite-toggle"
            type="checkbox"
            checked={overwrite}
            onChange={(e) => setOverwrite(e.target.checked)}
          />
          <span>{t.bulkOverwriteRecorded}</span>
        </label>
      </div>

      {/* 3. Quick fill bar + 4. One-line help text */}
      <div className={styles.quickFillCard}>
        <div className={styles.quickFillRow}>
          <div className={styles.statusButtons} role="group" aria-label="Attendance preset">
            <button
              type="button"
              className={`${styles.statusBtn} ${styles.btnFullDay} ${quickStatus === 'Full Day' ? styles.statusBtnSelected : ''}`}
              aria-pressed={quickStatus === 'Full Day'}
              onClick={() => setQuickStatus('Full Day')}
            >
              {t.bulkFullDay}
            </button>
            <button
              type="button"
              className={`${styles.statusBtn} ${styles.btnOffDay} ${quickStatus === 'Off Day' ? styles.statusBtnSelected : ''}`}
              aria-pressed={quickStatus === 'Off Day'}
              onClick={() => setQuickStatus('Off Day')}
            >
              {t.bulkOffDay}
            </button>
            <button
              type="button"
              className={`${styles.statusBtn} ${styles.btnAbsent} ${quickStatus === 'Absent' ? styles.statusBtnSelected : ''}`}
              aria-pressed={quickStatus === 'Absent'}
              onClick={() => setQuickStatus('Absent')}
            >
              {t.bulkAbsent}
            </button>
          </div>

          <div className={styles.timeField}>
            <span className={styles.filterLabel}>{t.bulkStartTime}</span>
            <TimeAmPmInput
              id="bulk-quick-start"
              value={quickStart}
              onChange={setQuickStart}
              disabled={quickStatus !== 'Full Day'}
              amLabel={t.bulkAm}
              pmLabel={t.bulkPm}
              ariaLabelPrefix={t.bulkStartTime}
            />
          </div>

          <div className={styles.timeField}>
            <span className={styles.filterLabel}>{t.bulkEndTime}</span>
            <TimeAmPmInput
              id="bulk-quick-end"
              value={quickEnd}
              onChange={setQuickEnd}
              disabled={quickStatus !== 'Full Day'}
              amLabel={t.bulkAm}
              pmLabel={t.bulkPm}
              nextDayLabel={
                quickStatus === 'Full Day' &&
                quickStart &&
                quickEnd &&
                toMinutes(quickEnd) < toMinutes(quickStart)
                  ? t.bulkNextDayBadge
                  : undefined
              }
              ariaLabelPrefix={t.bulkEndTime}
            />
          </div>

          <div className={`${styles.noteFrame} ${noteErrorHighlight ? styles.noteFrameError : ''}`}>
            <label htmlFor="bulk-required-note" className={styles.noteFrameLabel}>
              {t.bulkNoteLabel} *
            </label>
            <input
              ref={noteInputRef}
              id="bulk-required-note"
              type="text"
              className={styles.noteFrameInput}
              placeholder={t.bulkNotePlaceholder}
              value={bulkNote}
              onChange={(e) => {
                setBulkNote(e.target.value);
                if (e.target.value.trim()) setNoteErrorHighlight(false);
                bumpIdempotencyKey();
              }}
              required
            />
          </div>

          <div className={styles.quickActions}>
            <Button size="md" onClick={handleApplyQuickFill}>
              {t.bulkApply}
            </Button>
            <Button size="md" variant="secondary" onClick={handleClear}>
              {t.bulkClear}
            </Button>
          </div>
        </div>
        <p className={styles.helpLine}>{t.bulkQuickFillHelp}</p>
      </div>

      {errorMsg && (
        <div className={styles.bannerError} role="alert">
          {errorMsg}
        </div>
      )}

      {saveResult && (
        <div className={saveResult.failed > 0 ? styles.bannerError : styles.bannerSuccess} role="status">
          <div>
            Created: {saveResult.created} · Replaced: {saveResult.replaced} · Skipped: {saveResult.skipped} · Failed:{' '}
            {saveResult.failed}
            {saveResult.deduplicated ? ' (deduplicated)' : ''}
          </div>
          {saveResult.failures.length > 0 && (
            <ul className={styles.failureList}>
              {saveResult.failures.map((f, idx) => (
                <li key={`${f.employeeId}-${f.workDateLocal}-${idx}`}>
                  {f.employeeName || f.employeeId} ({f.workDateLocal}): {f.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* 5. Virtualized + Server-Paged Grid */}
      <div className={styles.gridCard}>
        <div
          ref={scrollContainerRef}
          className={styles.gridScroll}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          <div className={styles.gridHeader}>
            <div>
              <input
                type="checkbox"
                aria-label="Select all visible employees"
                checked={allVisibleSelected}
                onChange={(e) => toggleSelectAllVisible(e.target.checked)}
              />
            </div>
            <div>{t.bulkColNo}</div>
            <div>{t.bulkColEmployee}</div>
            <div>{t.bulkColShift}</div>
            <div>{t.bulkColCurrent}</div>
            <div>{t.bulkColCheckIn}</div>
            <div>{t.bulkColCheckOut}</div>
            <div>{t.bulkColNotes}</div>
          </div>

          {loading && rows.length === 0 ? (
            <div className={styles.emptyGrid}>{t.loading}</div>
          ) : rows.length === 0 ? (
            <div className={styles.emptyGrid}>{t.emptyState}</div>
          ) : (
            <div>
              {virtualMetrics.topSpacer > 0 && (
                <div style={{ height: virtualMetrics.topSpacer }} aria-hidden="true" />
              )}

              {virtualMetrics.visibleRows.map((row, sliceIdx) => {
                const indexInPage = virtualMetrics.startIdx + sliceIdx;
                const rowNo = (page - 1) * pageSize + indexInPage + 1;
                const isSelected = selectedEmployeeIds.has(row.employeeId);
                const isExpanded = expandedEmployeeIds.has(row.employeeId);
                const preview = getRowPreview(row);
                const singleDay = row.days.length === 1 ? row.days[0] : undefined;
                const isRowLocked = Boolean(singleDay?.isLocked);
                const timeDisabled =
                  isRowLocked ||
                  (preview.status !== undefined && preview.status !== 'Full Day') ||
                  Boolean(singleDay && singleDay.hasRecord && !overwrite);

                const statusTone =
                  row.primaryStatusKind === 'present'
                    ? 'success'
                    : row.primaryStatusKind === 'late' || row.primaryStatusKind === 'holiday' || row.primaryStatusKind === 'leave'
                      ? 'warning'
                      : row.primaryStatusKind === 'absent'
                        ? 'danger'
                        : 'neutral';

                return (
                  <div key={row.employeeId}>
                    <div className={`${styles.gridRow} ${isSelected ? styles.gridRowSelected : ''}`}>
                      <div>
                        <input
                          type="checkbox"
                          aria-label={`Select ${row.fullName}`}
                          checked={isSelected}
                          onChange={() => toggleRowSelection(row.employeeId)}
                        />
                      </div>

                      <div className={styles.monoNum}>{rowNo}</div>

                      <div className={styles.empCell}>
                        <span className={styles.empName}>
                          {lang === 'ar' && row.fullNameAr ? row.fullNameAr : row.fullName}
                        </span>
                        <span className={styles.empMeta}>
                          {row.employeeCode} · {row.department}
                        </span>
                      </div>

                      <div className={styles.shiftCell}>
                        <span className={styles.shiftName}>{row.shiftName}</span>
                        <span className={styles.shiftTimes}>
                          {row.shiftStartDisplay} – {row.shiftEndDisplay}
                        </span>
                      </div>

                      <div className={styles.currentCell}>
                        <StatusText
                          tone={statusTone}
                          label={
                            row.totalSelectedDates === 1 && row.days[0]?.currentStatus === 'No record yet'
                              ? t.bulkNoRecordYet
                              : row.summaryText
                          }
                        />
                        {preview.status && (
                          <span
                            className={`${styles.stagedTag} ${
                              preview.status === 'Full Day'
                                ? styles.stagedFullDay
                                : preview.status === 'Absent'
                                  ? styles.stagedAbsent
                                  : styles.stagedOffDay
                            }`}
                          >
                            {preview.status}
                          </span>
                        )}
                        {row.days.length > 1 && (
                          <button
                            type="button"
                            className={styles.expandBtn}
                            onClick={() => toggleExpandRow(row.employeeId)}
                          >
                            {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}{' '}
                            {isExpanded ? t.bulkCollapseDays : t.bulkExpandDays}
                          </button>
                        )}
                      </div>

                      <div>
                        <TimeAmPmInput
                          compact
                          value={preview.checkInLocal}
                          disabled={timeDisabled}
                          amLabel={t.bulkAm}
                          pmLabel={t.bulkPm}
                          ariaLabelPrefix={`${row.fullName} ${t.bulkColCheckIn}`}
                          dataRowKey={row.employeeId}
                          dataColKey="in"
                          onKeyNav={handleGridKeyNav}
                          onChange={(val) => updateRowInline(row, { checkInLocal: val })}
                        />
                      </div>

                      <div>
                        <TimeAmPmInput
                          compact
                          value={preview.checkOutLocal}
                          disabled={timeDisabled}
                          amLabel={t.bulkAm}
                          pmLabel={t.bulkPm}
                          nextDayLabel={preview.crossesMidnight ? t.bulkNextDayBadge : undefined}
                          ariaLabelPrefix={`${row.fullName} ${t.bulkColCheckOut}`}
                          dataRowKey={row.employeeId}
                          dataColKey="out"
                          onKeyNav={handleGridKeyNav}
                          onChange={(val) => updateRowInline(row, { checkOutLocal: val })}
                        />
                      </div>

                      <div>
                        <input
                          type="text"
                          className={styles.rowNoteInput}
                          placeholder={t.bulkRowNotePlaceholder}
                          value={preview.note}
                          disabled={isRowLocked || Boolean(singleDay && singleDay.hasRecord && !overwrite)}
                          aria-label={`${row.fullName} ${t.bulkColNotes}`}
                          data-row-key={row.employeeId}
                          data-col-key="note"
                          onKeyDown={handleGridKeyNav}
                          onChange={(e) => updateRowInline(row, { note: e.target.value })}
                        />
                      </div>
                    </div>

                    {isExpanded && (
                      <div className={styles.subDaysPanel}>
                        {row.days.map((day) => {
                          const dKey = editKey(row.employeeId, day.workDateLocal);
                          const staged = stagedEdits.get(dKey);
                          const isDayTicked = explicitDayTicks.has(dKey);
                          const dayLocked = day.isLocked || (day.hasRecord && !overwrite);
                          const dayIn = staged ? staged.checkInLocal : day.checkInLocal || row.shiftStartLocal;
                          const dayOut = staged ? staged.checkOutLocal : day.checkOutLocal || row.shiftEndLocal;
                          const mIn = toMinutes(dayIn);
                          const mOut = toMinutes(dayOut);
                          const dayCrosses = mIn >= 0 && mOut >= 0 && mOut < mIn;

                          return (
                            <div key={day.workDateLocal} className={styles.subDayRow}>
                              <input
                                type="checkbox"
                                checked={isDayTicked}
                                aria-label={`Tick ${row.fullName} ${day.workDateLocal}`}
                                onChange={() => toggleExplicitDayTick(row.employeeId, day.workDateLocal)}
                              />
                              <div>
                                <div className={styles.subDayDate}>
                                  {day.workDateLocal} ({day.weekday})
                                </div>
                                {(day.isHoliday || day.isWeeklyOff || day.isLocked) && (
                                  <div className={styles.subDayTag}>
                                    {day.isLocked
                                      ? t.bulkLockedLabel
                                      : day.isHoliday
                                        ? day.holidayName || t.bulkHolidayTag
                                        : t.bulkWeeklyOffTag}
                                  </div>
                                )}
                              </div>

                              <div>{day.currentStatus === 'No record yet' ? t.bulkNoRecordYet : day.currentStatus}</div>

                              <select
                                className={styles.statusSelect}
                                disabled={dayLocked}
                                value={staged?.status || ''}
                                onChange={(e) => {
                                  const val = e.target.value as BulkDayStatus | '';
                                  if (!val) {
                                    setStagedEdits((prev) => {
                                      const next = new Map(prev);
                                      next.delete(dKey);
                                      return next;
                                    });
                                    bumpIdempotencyKey();
                                    return;
                                  }
                                  updateRowInline(row, { status: val }, day.workDateLocal);
                                }}
                              >
                                <option value="">—</option>
                                <option value="Full Day">{t.bulkFullDay}</option>
                                <option value="Off Day">{t.bulkOffDay}</option>
                                <option value="Absent">{t.bulkAbsent}</option>
                              </select>

                              <TimeAmPmInput
                                compact
                                value={staged?.status && staged.status !== 'Full Day' ? '' : dayIn}
                                disabled={dayLocked || Boolean(staged?.status && staged.status !== 'Full Day')}
                                amLabel={t.bulkAm}
                                pmLabel={t.bulkPm}
                                onChange={(val) => updateRowInline(row, { checkInLocal: val }, day.workDateLocal)}
                              />

                              <TimeAmPmInput
                                compact
                                value={staged?.status && staged.status !== 'Full Day' ? '' : dayOut}
                                disabled={dayLocked || Boolean(staged?.status && staged.status !== 'Full Day')}
                                amLabel={t.bulkAm}
                                pmLabel={t.bulkPm}
                                nextDayLabel={dayCrosses ? t.bulkNextDayBadge : undefined}
                                onChange={(val) => updateRowInline(row, { checkOutLocal: val }, day.workDateLocal)}
                              />

                              <input
                                type="text"
                                className={styles.rowNoteInput}
                                placeholder={t.bulkRowNotePlaceholder}
                                disabled={dayLocked}
                                value={staged ? staged.note : day.note}
                                onChange={(e) => updateRowInline(row, { note: e.target.value }, day.workDateLocal)}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

              {virtualMetrics.bottomSpacer > 0 && (
                <div style={{ height: virtualMetrics.bottomSpacer }} aria-hidden="true" />
              )}
            </div>
          )}
        </div>

        {/* Server-side Pagination Bar */}
        {grid && (
          <div className={styles.paginationRow}>
            <div className={styles.monoNum}>
              {t.bulkShowingPage} {grid.pagination.page} {t.bulkOfLabel} {grid.pagination.totalPages} ·{' '}
              {grid.pagination.totalEmployees} {t.bulkTotalEmployees}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <select
                aria-label="Records per page"
                className={styles.selectInput}
                style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
                value={String(pageSize)}
                onChange={(e) => {
                  const saved = saveStoredPageSize('bulk-attendance', Number(e.target.value), userId);
                  setPageSize(saved);
                  setPage(1);
                }}
              >
                {PAGE_SIZE_OPTIONS.map((sz) => (
                  <option key={sz} value={String(sz)}>
                    {sz} / page
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="secondary"
                disabled={grid.pagination.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                {t.bulkPrevPage}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={grid.pagination.page >= grid.pagination.totalPages}
                onClick={() => setPage((p) => Math.min(grid.pagination.totalPages, p + 1))}
              >
                {t.bulkNextPage}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* 6. Footer */}
      <div className={styles.footerBar}>
        <div className={styles.summaryText}>{summaryString}</div>
        <div className={styles.quickActions}>
          <Button variant="secondary" size="md" onClick={handleRequestClose}>
            {t.bulkClose}
          </Button>
          <Button size="md" disabled={saving} onClick={handleSaveClick}>
            {saving ? t.loading : t.bulkSaveAttendance}
          </Button>
        </div>
      </div>

      {/* Overwrite Confirmation Dialog */}
      {confirmOverwriteOpen && (
        <div className={styles.modalBackdrop} role="dialog" aria-modal="true" aria-labelledby="bulk-overwrite-title">
          <div className={styles.modalBox}>
            <h3 id="bulk-overwrite-title" className={styles.modalTitle}>
              {t.bulkOverwriteConfirmTitle}
            </h3>
            <p className={styles.modalBody}>
              {lang === 'ar'
                ? `سيتم استبدال ${footerCounts.overwriteCount} سجل حضور مسجل مسبقاً، مع الاحتفاظ بالسجلات السابقة في سجل التاريخ والتدقيق. هل تريد المتابعة؟`
                : `This save will replace ${footerCounts.overwriteCount} existing recorded attendance entry/entries and create ${footerCounts.newCount} new entry/entries. Previous records are preserved in history. Continue?`}
            </p>
            <div className={styles.modalActions}>
              <Button variant="secondary" size="sm" onClick={() => setConfirmOverwriteOpen(false)}>
                {t.cancel}
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  setConfirmOverwriteOpen(false);
                  void executeSave(buildPayloadEntries());
                }}
              >
                {t.bulkOverwriteConfirmBtn}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Unsaved Changes Confirmation Dialog */}
      {confirmDiscardOpen && (
        <div className={styles.modalBackdrop} role="dialog" aria-modal="true" aria-labelledby="bulk-discard-title">
          <div className={styles.modalBox}>
            <h3 id="bulk-discard-title" className={styles.modalTitle}>
              {t.bulkUnsavedConfirmTitle}
            </h3>
            <p className={styles.modalBody}>{t.bulkUnsavedConfirmBody}</p>
            <div className={styles.modalActions}>
              <Button variant="secondary" size="sm" onClick={() => setConfirmDiscardOpen(false)}>
                {t.bulkKeepEditing}
              </Button>
              <Button variant="danger" size="sm" onClick={onClose}>
                {t.bulkDiscardAndClose}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
