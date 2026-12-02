import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { ReportHeader } from '../components/ReportHeader';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { TextField } from '../components/ui/Input';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type { AttendanceRecord, Company, DailySummaryDTO, Principal } from '../types/api';
import { formatUtcInTimezone } from '../utils/format';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  records: AttendanceRecord[];
  loading: boolean;
  onRefresh: () => void;
}

export function AttendancePage({ lang, user, company, records, loading, onRefresh }: Props) {
  const t = translations[lang];
  const [viewMode, setViewMode] = useState<'raw' | 'timeline'>('raw');
  const [filter, setFilter] = useState<'all' | 'pending' | 'remote'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const [yearMonth, setYearMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [summaries, setSummaries] = useState<DailySummaryDTO[]>([]);
  const [monthLocked, setMonthLocked] = useState(false);
  const [reminders, setReminders] = useState<Array<{ punchId: string; employeeName: string; workDateLocal: string; message: string }>>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canReview = user.permissions.includes('*') || user.permissions.includes('attendance:review');

  const loadTimeline = useCallback(async () => {
    setTimelineLoading(true);
    setError(null);
    try {
      const [tlRes, remRes] = await Promise.all([
        api.attendanceTimeline({ yearMonth }),
        api.missedPunchReminders(12).catch(() => ({ items: [] })),
      ]);
      setSummaries(tlRes.summaries);
      setMonthLocked(tlRes.monthLocks.some((l) => l.yearMonth === yearMonth));
      setReminders(remRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load timeline');
    } finally {
      setTimelineLoading(false);
    }
  }, [yearMonth]);

  useEffect(() => {
    if (viewMode === 'timeline') {
      void loadTimeline();
    }
  }, [viewMode, loadTimeline]);

  const filtered = records.filter((r) => {
    if (filter === 'pending') return r.approvalStatus === 'pending_review';
    if (filter === 'remote') return r.mode === 'remote_no_biometric';
    return true;
  });

  async function handleReview(recordId: string, approve: boolean) {
    setBusyId(recordId);
    try {
      await api.reviewAttendance(recordId, approve);
      onRefresh();
    } finally {
      setBusyId(null);
    }
  }

  async function handleRecalculate(row: DailySummaryDTO) {
    setBusyId(row.id);
    setError(null);
    try {
      await api.recalculateDaily(row.employeeId, row.workDateLocal, 'Manual review recalculation');
      setNotice(`Recalculated ${row.workDateLocal}`);
      await loadTimeline();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Recalculation failed');
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleMonthLock() {
    setError(null);
    try {
      const res = await api.toggleMonthLock(yearMonth, !monthLocked);
      setMonthLocked(res.locked);
      setNotice(`${yearMonth} ${res.locked ? 'locked for payroll' : 'unlocked'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Month lock change failed');
    }
  }

  async function handleAutoClose() {
    setError(null);
    try {
      const res = await api.autoCloseMissedPunches(12);
      setNotice(`Auto-closed ${res.closedCount} missed open punch(es) flagged for review.`);
      await loadTimeline();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Auto-close failed');
    }
  }

  function exportCsv() {
    const companyMetaLines = company
      ? [
          `# Company: ${company.name}${company.nameAr ? ` (${company.nameAr})` : ''}`,
          ...(company.registrationNumber ? [`# Registration No: ${company.registrationNumber}`] : []),
          ...(company.address ? [`# Address: ${company.address}`] : []),
          ...(company.contactEmail || company.contactPhone
            ? [`# Contact: ${[company.contactEmail, company.contactPhone].filter(Boolean).join(' / ')}`]
            : []),
        ]
      : [];
    const header = ['Employee', 'WorkSite', 'CheckedZone', 'Timezone', 'Mode', 'CheckInUTC', 'CheckOutUTC', 'Status', 'Approval', 'RemoteNote'];
    const rows = filtered.map((r) => [
      r.employeeName,
      r.workSiteName,
      r.checkedZoneName || '',
      r.siteTimezone,
      r.mode,
      r.checkInUtc,
      r.checkOutUtc || '',
      r.status,
      r.approvalStatus,
      `"${(r.remoteNote || '').replace(/"/g, '""')}"`,
    ]);
    const csv = [...companyMetaLines, header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'attendance-log.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const columns: Column<AttendanceRecord>[] = [
    { key: 'emp', header: t.employee, render: (r) => r.employeeName },
    {
      key: 'site',
      header: t.site,
      render: (r) => (
        <div>
          <div>{r.workSiteName} · {r.siteTimezone}</div>
          {r.checkedZoneName && (
            <div className={styles.moduleMeta}>
              Zone: {r.checkedZoneName}
              {r.checkedZoneSnapshot
                ? r.checkedZoneSnapshot.shape === 'polygon'
                  ? ` (Polygon ${r.checkedZoneSnapshot.verticesCount} pts)`
                  : ` (${r.checkedZoneSnapshot.radiusMeters} m)`
                : ''}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'mode',
      header: t.mode,
      render: (r) => (
        <div>
          <div>{r.mode === 'remote_no_biometric' ? t.remoteNoBiometric : t.officeGeofence}</div>
          {r.remoteNote && <div className={styles.moduleMeta}>{r.remoteNote}</div>}
        </div>
      ),
    },
    {
      key: 'in',
      header: t.checkInTime,
      numeric: true,
      render: (r) => formatUtcInTimezone(r.checkInUtc, r.siteTimezone, lang),
    },
    {
      key: 'out',
      header: t.checkOutTime,
      numeric: true,
      render: (r) => formatUtcInTimezone(r.checkOutUtc, r.siteTimezone, lang),
    },
    {
      key: 'status',
      header: t.status,
      render: (r) => (
        <StatusText
          tone={r.status === 'late' || r.status === 'weekend_work' ? 'warning' : 'neutral'}
          label={r.status.replace('_', ' ')}
        />
      ),
    },
    {
      key: 'approval',
      header: t.approval,
      render: (r) => (
        <StatusText
          tone={
            r.approvalStatus === 'approved' || r.approvalStatus === 'auto_verified'
              ? 'success'
              : r.approvalStatus === 'rejected'
                ? 'danger'
                : 'warning'
          }
          label={r.approvalStatus.replace('_', ' ')}
        />
      ),
    },
  ];

  if (canReview) {
    columns.push({
      key: 'actions',
      header: t.actions,
      render: (r) =>
        r.approvalStatus === 'pending_review' ? (
          <div className={styles.actionRow}>
            <Button size="sm" onClick={() => handleReview(r.id, true)} disabled={busyId === r.id}>
              {t.approve}
            </Button>
            <Button size="sm" variant="danger" onClick={() => handleReview(r.id, false)} disabled={busyId === r.id}>
              {t.reject}
            </Button>
          </div>
        ) : (
          '—'
        ),
    });
  }

  const timelineCols: Column<DailySummaryDTO>[] = [
    { key: 'date', header: 'Date', render: (s) => <span className={styles.monoCell}>{s.workDateLocal}</span> },
    { key: 'emp', header: 'Employee ID', render: (s) => <span className={styles.monoCell}>{s.employeeId.slice(0, 8)}</span> },
    {
      key: 'status',
      header: t.status,
      render: (s) => (
        <StatusText
          tone={
            s.status === 'Present' || s.status === 'Holiday' || s.status === 'WeeklyOff'
              ? 'success'
              : s.status === 'Absent' || s.status === 'MissingPunch'
                ? 'danger'
                : 'warning'
          }
          label={`${s.status}${s.needsReview ? ' (review)' : ''}`}
        />
      ),
    },
    {
      key: 'mins',
      header: 'Worked / Break / OT',
      numeric: true,
      render: (s) => <span className={styles.monoCell}>{s.workedMinutes}m · {s.breakMinutes}m · +{s.overtimeMinutes}m</span>,
    },
    {
      key: 'late',
      header: 'Late / Early',
      numeric: true,
      render: (s) => <span className={styles.monoCell}>{s.lateMinutes}m / {s.earlyLeaveMinutes}m</span>,
    },
    {
      key: 'ver',
      header: 'History',
      render: (s) => (
        <span className={styles.moduleMeta}>
          v{s.version} · {s.history[s.history.length - 1]?.reason || 'punch'}
        </span>
      ),
    },
  ];

  if (canReview) {
    timelineCols.push({
      key: 'recalc',
      header: t.actions,
      render: (s) => (
        <Button size="sm" variant="secondary" disabled={busyId === s.id || monthLocked} onClick={() => void handleRecalculate(s)}>
          Recalculate
        </Button>
      ),
    });
  }

  return (
    <Card
      title={t.attendanceLog}
      action={
        <Tabs
          value={viewMode}
          onChange={setViewMode}
          options={[
            { value: 'raw', label: 'Raw Punches & Reviews' },
            { value: 'timeline', label: 'Rules Timeline & Payroll Lock' },
          ]}
        />
      }
    >
      {error && <div className={styles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
      {notice && <div className={styles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

      <ReportHeader
        company={company}
        lang={lang}
        reportTitle={viewMode === 'raw' ? t.attendanceLog : 'Rules Timeline & Payroll Report'}
        subtitle={viewMode === 'timeline' ? yearMonth : `${filtered.length} records`}
      />

      {viewMode === 'raw' ? (
        <>
          <div className={styles.toolbar}>
            <Tabs
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: t.filterAll },
                { value: 'pending', label: t.filterPending },
                { value: 'remote', label: t.filterRemote },
              ]}
            />
            <Button variant="secondary" size="sm" onClick={exportCsv}>
              {t.exportCsv}
            </Button>
          </div>

          <Table
            columns={columns}
            rows={filtered}
            rowKey={(r) => r.id}
            emptyText={t.emptyState}
            loading={loading}
            loadingText={t.loading}
          />
        </>
      ) : (
        <>
          <div className={styles.toolbar}>
            <div className={styles.toolbarGroup}>
              <TextField
                id="timeline-ym"
                type="month"
                label="Payroll Month"
                value={yearMonth}
                onChange={(e) => setYearMonth(e.target.value)}
              />
              <StatusText
                tone={monthLocked ? 'danger' : 'success'}
                label={monthLocked ? `Month Locked (${yearMonth})` : `Month Open (${yearMonth})`}
              />
            </div>
            {canReview && (
              <div className={styles.actionRow}>
                <Button size="sm" variant="secondary" onClick={() => void handleAutoClose()}>
                  Auto-Close Missed Check-Ins
                </Button>
                <Button size="sm" variant={monthLocked ? 'secondary' : 'danger'} onClick={() => void handleToggleMonthLock()}>
                  {monthLocked ? 'Unlock Month' : 'Lock Month for Payroll'}
                </Button>
              </div>
            )}
          </div>

          {reminders.length > 0 && (
            <div style={{ marginBottom: 12, padding: '8px 12px', border: '1px solid var(--color-warning)', borderRadius: 6, fontSize: 12 }}>
              Missed-punch reminders ({reminders.length}): {reminders.map((r) => `${r.employeeName} (${r.workDateLocal})`).join(' · ')}
            </div>
          )}

          <Table
            columns={timelineCols}
            rows={summaries}
            rowKey={(s) => s.id}
            emptyText="No daily summaries for selected month."
            loading={timelineLoading}
            loadingText={t.loading}
          />
        </>
      )}
    </Card>
  );
}
