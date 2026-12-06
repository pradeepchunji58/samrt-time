import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { BulkCalendarDayMetaDTO } from '../types/api';
import type { Lang } from '../i18n/translations';
import { Button } from './ui/Button';
import styles from './MultiDateCalendarPicker.module.css';

interface MultiDateCalendarPickerProps {
  lang: Lang;
  selectedDates: string[];
  onChangeDates: (dates: string[]) => void;
  viewedMonth: string; // "YYYY-MM"
  onChangeMonth: (yearMonth: string) => void;
  calendarMeta: BulkCalendarDayMetaDTO[];
  todayLocal: string;
  labels: {
    datesLabel: string;
    selectWeek: string;
    selectFullMonth: string;
    datesSelectedCount: string;
    weeklyOffTag: string;
    holidayTag: string;
    done: string;
  };
}

function enumerateDateRange(a: string, b: string): string[] {
  const start = a <= b ? a : b;
  const end = a <= b ? b : a;
  const result: string[] = [];
  let cursor = Date.parse(`${start}T12:00:00Z`);
  const endMs = Date.parse(`${end}T12:00:00Z`);
  let guard = 0;
  while (cursor <= endMs && guard < 62) {
    result.push(new Date(cursor).toISOString().slice(0, 10));
    cursor += 86400_000;
    guard++;
  }
  return result;
}

function shiftYearMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function MultiDateCalendarPicker({
  lang,
  selectedDates,
  onChangeDates,
  viewedMonth,
  onChangeMonth,
  calendarMeta,
  todayLocal,
  labels,
}: MultiDateCalendarPickerProps) {
  const [open, setOpen] = useState(false);
  const [anchorDate, setAnchorDate] = useState<string>(selectedDates[0] || todayLocal);
  const [dragAnchor, setDragAnchor] = useState<string | null>(null);
  const [dragBaseSelection, setDragBaseSelection] = useState<string[]>([]);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pointerDownDateRef = useRef<string | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (open && rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  useEffect(() => {
    if (!dragAnchor) return;
    const onMouseUp = () => {
      setDragAnchor(null);
    };
    window.addEventListener('mouseup', onMouseUp);
    return () => window.removeEventListener('mouseup', onMouseUp);
  }, [dragAnchor]);

  const metaByDate = useMemo(() => {
    return new Map(calendarMeta.map((d) => [d.date, d]));
  }, [calendarMeta]);

  const selectedSet = useMemo(() => new Set(selectedDates), [selectedDates]);

  const [year, month] = viewedMonth.split('-').map(Number);
  const firstDayDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=SUN..6=SAT
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const monthTitle = useMemo(() => {
    try {
      return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-SA' : 'en-US', {
        year: 'numeric',
        month: 'long',
        timeZone: 'UTC',
      }).format(new Date(Date.UTC(year, month - 1, 15)));
    } catch {
      return viewedMonth;
    }
  }, [lang, viewedMonth, year, month]);

  const weekdayHeaders = lang === 'ar'
    ? ['أح', 'إث', 'ثل', 'أر', 'خم', 'جم', 'سب']
    : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function commitDates(nextList: string[]) {
    const unique = Array.from(new Set(nextList)).sort();
    onChangeDates(unique.length > 0 ? unique : [todayLocal]);
  }

  function handleDayMouseDown(dateStr: string, shiftKey: boolean) {
    pointerDownDateRef.current = dateStr;
    if (shiftKey && anchorDate) {
      const range = enumerateDateRange(anchorDate, dateStr);
      commitDates([...selectedDates, ...range]);
      return;
    }
    setDragAnchor(dateStr);
    setAnchorDate(dateStr);
    setDragBaseSelection(selectedDates);

    if (selectedSet.has(dateStr)) {
      if (selectedDates.length > 1) {
        commitDates(selectedDates.filter((d) => d !== dateStr));
      }
    } else {
      commitDates([...selectedDates, dateStr]);
    }
  }

  function handleDayKeyClick(dateStr: string, shiftKey: boolean) {
    if (pointerDownDateRef.current === dateStr) {
      pointerDownDateRef.current = null;
      return;
    }
    handleDayMouseDown(dateStr, shiftKey);
    setDragAnchor(null);
  }

  function handleDayMouseEnter(dateStr: string) {
    if (!dragAnchor || dateStr === dragAnchor) return;
    const range = enumerateDateRange(dragAnchor, dateStr);
    commitDates([...dragBaseSelection, ...range]);
  }

  function handleSelectWeek() {
    const refDate = anchorDate && anchorDate.startsWith(viewedMonth) ? anchorDate : `${viewedMonth}-01`;
    const dt = new Date(`${refDate}T12:00:00Z`);
    const dow = dt.getUTCDay();
    const sunMs = dt.getTime() - dow * 86400_000;
    const weekDates: string[] = [];
    for (let i = 0; i < 7; i++) {
      weekDates.push(new Date(sunMs + i * 86400_000).toISOString().slice(0, 10));
    }
    commitDates(weekDates);
  }

  function handleSelectFullMonth() {
    const monthDates: string[] = [];
    for (let d = 1; d <= daysInMonth; d++) {
      monthDates.push(`${viewedMonth}-${String(d).padStart(2, '0')}`);
    }
    commitDates(monthDates);
  }

  function handleRemoveChip(dateStr: string) {
    if (selectedDates.length <= 1) return;
    commitDates(selectedDates.filter((d) => d !== dateStr));
  }

  return (
    <div className={styles.root} ref={rootRef}>
      <div className={styles.triggerRow}>
        <button
          type="button"
          className={styles.triggerBtn}
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          data-testid="bulk-date-picker-trigger"
        >
          <CalendarDays size={15} aria-hidden="true" />
          <span>{labels.datesLabel}:</span>
          <span className={styles.countBadge}>
            {selectedDates.length} {labels.datesSelectedCount}
          </span>
        </button>
      </div>

      <div className={styles.chipsRow} aria-label={labels.datesLabel}>
        {selectedDates.map((d) => {
          const meta = metaByDate.get(d);
          const tag = meta?.isHoliday
            ? ` (${labels.holidayTag})`
            : meta?.isWeeklyOff
              ? ` (${labels.weeklyOffTag})`
              : '';
          return (
            <span key={d} className={styles.chip}>
              <span>
                {d}
                {tag}
              </span>
              {selectedDates.length > 1 && (
                <button
                  type="button"
                  className={styles.chipRemove}
                  aria-label={`Remove ${d}`}
                  onClick={() => handleRemoveChip(d)}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              )}
            </span>
          );
        })}
      </div>

      {open && (
        <div className={styles.popover} role="dialog" aria-label={labels.datesLabel}>
          <div className={styles.header}>
            <button
              type="button"
              className={styles.navBtn}
              aria-label="Previous month"
              onClick={() => onChangeMonth(shiftYearMonth(viewedMonth, -1))}
            >
              {lang === 'ar' ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
            </button>
            <span className={styles.monthTitle}>{monthTitle}</span>
            <button
              type="button"
              className={styles.navBtn}
              aria-label="Next month"
              onClick={() => onChangeMonth(shiftYearMonth(viewedMonth, 1))}
            >
              {lang === 'ar' ? <ChevronLeft size={15} /> : <ChevronRight size={15} />}
            </button>
          </div>

          <div className={styles.shortcuts}>
            <button type="button" className={styles.shortcutBtn} onClick={handleSelectWeek}>
              {labels.selectWeek}
            </button>
            <button type="button" className={styles.shortcutBtn} onClick={handleSelectFullMonth}>
              {labels.selectFullMonth}
            </button>
          </div>

          <div className={styles.weekdays}>
            {weekdayHeaders.map((w) => (
              <div key={w} className={styles.weekdayCell}>
                {w}
              </div>
            ))}
          </div>

          <div className={styles.grid}>
            {Array.from({ length: firstDayDow }).map((_, idx) => (
              <div key={`pad-${idx}`} />
            ))}
            {Array.from({ length: daysInMonth }).map((_, idx) => {
              const dayNum = idx + 1;
              const dateStr = `${viewedMonth}-${String(dayNum).padStart(2, '0')}`;
              const meta = metaByDate.get(dateStr);
              const isSelected = selectedSet.has(dateStr);
              const isToday = dateStr === todayLocal;
              const isOff = Boolean(meta?.isWeeklyOff);
              const isHoliday = Boolean(meta?.isHoliday);
              const cls = [
                styles.dayCell,
                isOff ? styles.dayWeeklyOff : '',
                isHoliday ? styles.dayHoliday : '',
                isSelected ? styles.daySelected : '',
                isToday ? styles.dayToday : '',
              ]
                .filter(Boolean)
                .join(' ');
              const title = meta?.isHoliday
                ? `${dateStr} — ${meta.holidayName || labels.holidayTag}`
                : meta?.isWeeklyOff
                  ? `${dateStr} — ${labels.weeklyOffTag}`
                  : dateStr;

              return (
                <button
                  key={dateStr}
                  type="button"
                  title={title}
                  className={cls}
                  onMouseDown={(e) => handleDayMouseDown(dateStr, e.shiftKey)}
                  onClick={(e) => handleDayKeyClick(dateStr, e.shiftKey)}
                  onMouseEnter={() => handleDayMouseEnter(dateStr)}
                >
                  <span>{dayNum}</span>
                  {(isHoliday || isOff) && (
                    <span className={styles.dayTag}>
                      {isHoliday ? labels.holidayTag : labels.weeklyOffTag}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className={styles.legend}>
            <div className={styles.legendItems}>
              <span className={styles.legendSwatch}>
                <span className={`${styles.swatchBox} ${styles.swatchOff}`} />
                {labels.weeklyOffTag}
              </span>
              <span className={styles.legendSwatch}>
                <span className={`${styles.swatchBox} ${styles.swatchHoliday}`} />
                {labels.holidayTag}
              </span>
            </div>
            <Button size="sm" variant="secondary" onClick={() => setOpen(false)}>
              {labels.done}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
