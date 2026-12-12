import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { EmployeeAvatar } from '../components/EmployeeAvatar';
import { ReportHeader } from '../components/ReportHeader';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type {
  AttendanceRecord,
  Company,
  DailyApprovalRecordDTO,
  DailyApprovalState,
  DailySummaryDTO,
  FieldActivityRequestDTO,
  Principal,
  WorkSite,
} from '../types/api';
import { formatUtcInTimezone } from '../utils/format';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites?: WorkSite[];
  records: AttendanceRecord[];
  loading: boolean;
  initialViewMode?: 'approvals' | 'field' | 'raw' | 'timeline';
  onRefresh: () => void;
}

const APPROVAL_STATES: DailyApprovalState[] = [
  'Pending',
  'Approved by Project Admin',
  'Approved by Project Manager',
  'Rejected',
  'Returned',
];

export function AttendancePage({ lang, user, company, workSites = [], records, loading, initialViewMode, onRefresh }: Props) {
  const t = translations[lang];
  const [viewMode, setViewMode] = useState<'approvals' | 'field' | 'raw' | 'timeline'>(initialViewMode || 'approvals');
  const [filter, setFilter] = useState<'all' | 'pending' | 'remote'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  // R7 Daily Approvals & Field Activity state
  const [approvalProjectId, setApprovalProjectId] = useState<string>('');
  const [approvalPeriod, setApprovalPeriod] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [approvalStateFilter, setApprovalStateFilter] = useState<DailyApprovalState | ''>('');
  const [dailyApprovals, setDailyApprovals] = useState<DailyApprovalRecordDTO[]>([]);
  const [stagesRequired, setStagesRequired] = useState<1 | 2>(company?.attendanceWorkflow?.approvalStages ?? 2);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [approvalsLoading, setApprovalsLoading] = useState(false);

  const [fieldActivities, setFieldActivities] = useState<FieldActivityRequestDTO[]>([]);
  const [fieldFilter, setFieldFilter] = useState<'all' | 'Pending' | 'Approved' | 'Rejected'>('all');
  const [fieldLoading, setFieldLoading] = useState(false);

  // Action modal for Return / Reject / Reasoned Correction / Field Review
  const [actionModal, setActionModal] = useState<{
    mode: 'return' | 'reject' | 'correct' | 'field_reject' | 'field_approve';
    recordId: string;
    label: string;
    nextState?: DailyApprovalState;
  } | null>(null);
  const [actionText, setActionText] = useState('');
  const [correctionState, setCorrectionState] = useState<DailyApprovalState>('Approved by Project Manager');

  // Rules Timeline state
  const [yearMonth, setYearMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [summaries, setSummaries] = useState<DailySummaryDTO[]>([]);
  const [monthLocked, setMonthLocked] = useState(false);
  const [reminders, setReminders] = useState<Array<{ punchId: string; employeeName: string; workDateLocal: string; message: string }>>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canReview = user.permissions.includes('*') || user.permissions.includes('attendance:review');
  const canStage1 =
    user.permissions.includes('*') ||
    user.permissions.includes('attendance:approve_stage1') ||
    user.permissions.includes('attendance:review');
  const canStage2 =
    user.permissions.includes('*') ||
    user.permissions.includes('attendance:approve_stage2') ||
    ['SuperAdmin', 'CompanyAdmin', 'HR'].includes(user.role);

  const loadApprovals = useCallback(async () => {
    setApprovalsLoading(true);
    setError(null);
    try {
      const res = await api.dailyApprovals({
        workSiteId: approvalProjectId || undefined,
        period: approvalPeriod,
        state: approvalStateFilter,
      });
      setDailyApprovals(res.items);
      setStagesRequired(res.stagesRequired);
      setSelectedIds([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load daily approvals');
    } finally {
      setApprovalsLoading(false);
    }
  }, [approvalProjectId, approvalPeriod, approvalStateFilter]);

  const loadFieldActivities = useCallback(async () => {
    setFieldLoading(true);
    setError(null);
    try {
      const res = await api.fieldActivities(fieldFilter === 'all' ? undefined : fieldFilter);
      setFieldActivities(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load field activity requests');
    } finally {
      setFieldLoading(false);
    }
  }, [fieldFilter]);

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
    if (initialViewMode) setViewMode(initialViewMode);
  }, [initialViewMode]);

  useEffect(() => {
    if (viewMode === 'approvals') void loadApprovals();
    else if (viewMode === 'field') void loadFieldActivities();
    else if (viewMode === 'timeline') void loadTimeline();
  }, [viewMode, loadApprovals, loadFieldActivities, loadTimeline]);

  const filtered = records.filter((r) => {
    if (filter === 'pending') return r.approvalStatus === 'pending_review';
    if (filter === 'remote') return r.mode === 'remote_no_biometric';
    return true;
  });

  function toggleSelect(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function handleStage1Approve(ids: string[]) {
    setError(null);
    setNotice(null);
    try {
      const res = await api.approveStage1(ids);
      setNotice(`Stage 1 approved ${res.updatedCount} record(s).`);
      await loadApprovals();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stage 1 approval failed');
    }
  }

  async function handleBulkApproveClean() {
    setError(null);
    setNotice(null);
    try {
      const res = await api.bulkApproveDaily({
        approveClean: true,
        workSiteId: approvalProjectId || undefined,
      });
      setNotice(`Bulk approved ${res.approvedCount} clean record(s).`);
      await loadApprovals();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk approve failed');
    }
  }

  async function handleBulkApproveSelected() {
    if (selectedIds.length === 0) return;
    setError(null);
    setNotice(null);
    try {
      const res = await api.bulkApproveDaily({ ids: selectedIds });
      setNotice(`Bulk approved ${res.approvedCount} selected record(s).`);
      await loadApprovals();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk approve failed');
    }
  }

  async function handleStage2Approve(ids?: string[]) {
    setError(null);
    setNotice(null);
    try {
      const res = await api.approveStage2(
        ids && ids.length > 0 ? { ids } : { workSiteId: approvalProjectId || undefined },
      );
      setNotice(`Stage 2 finalized & locked ${res.updatedCount} record(s) for payroll.`);
      await loadApprovals();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stage 2 final approval failed');
    }
  }

  async function handleExportApprovalsCsv() {
    setError(null);
    try {
      const csv = await api.exportDailyApprovalsCsv({
        workSiteId: approvalProjectId || undefined,
        period: approvalPeriod,
        state: approvalStateFilter,
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `daily-approvals-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approvals CSV export failed');
    }
  }

  async function handleModalSubmit() {
    if (!actionModal) return;
    setError(null);
    setNotice(null);
    try {
      if (actionModal.mode === 'return') {
        await api.returnDaily(actionModal.recordId, actionText);
        setNotice('Returned record to Project Admin with comment.');
        await loadApprovals();
      } else if (actionModal.mode === 'reject') {
        await api.rejectDaily(actionModal.recordId, actionText);
        setNotice('Daily attendance rejected.');
        await loadApprovals();
      } else if (actionModal.mode === 'correct') {
        await api.correctDaily(actionModal.recordId, correctionState, actionText);
        setNotice('Locked day corrected and logged in audit trail.');
        await loadApprovals();
      } else if (actionModal.mode === 'field_approve' || actionModal.mode === 'field_reject') {
        const decision = actionModal.mode === 'field_approve' ? 'Approved' : 'Rejected';
        await api.reviewFieldActivity(actionModal.recordId, decision, actionText.trim() || undefined);
        setNotice(`Field activity ${decision.toLowerCase()} — employee notified.`);
        await loadFieldActivities();
        onRefresh();
      }
      setActionModal(null);
      setActionText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    }
  }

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
    const header = ['Employee', 'WorkSite', 'CheckedZone', 'Timezone', 'Mode', 'Source', 'CheckInUTC', 'CheckOutUTC', 'Status', 'Approval', 'RemoteNote'];
    const rows = filtered.map((r) => [
      r.employeeName,
      r.workSiteName,
      r.checkedZoneName || '',
      r.siteTimezone,
      r.mode,
      r.source || 'web',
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

  const approvalCols: Column<DailyApprovalRecordDTO>[] = [
    {
      key: 'sel',
      header: 'Sel',
      sortable: false,
      filterType: 'none',
      render: (r) => (
        <input
          type="checkbox"
          aria-label={`Select ${r.employeeName} ${r.workDateLocal}`}
          checked={selectedIds.includes(r.id)}
          disabled={r.lockedForPayroll}
          onChange={() => toggleSelect(r.id)}
        />
      ),
    },
    {
      key: 'emp',
      header: t.employee,
      sortValue: (r) => r.employeeName,
      filterType: 'text',
      filterValue: (r) => `${r.employeeName} ${r.employeeCode || r.employeeId} ${r.workSiteName}`,
      searchValue: (r) => `${r.employeeName} ${r.employeeCode || r.employeeId} ${r.workSiteName}`,
      render: (r) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <EmployeeAvatar name={r.employeeName} photoUrl={r.processedPhotoUrl} photoStatus={r.photoStatus} size="sm" />
          <div>
            <div>{r.employeeName}</div>
            <div className={styles.moduleMeta}>
              {r.employeeCode || r.employeeId.slice(0, 8)} · {r.workSiteName}
            </div>
          </div>
        </div>
      ),
    },
    {
      key: 'date',
      header: 'Date / Mins',
      sortType: 'date',
      sortValue: (r) => r.workDateLocal,
      filterType: 'date',
      filterValue: (r) => r.workDateLocal,
      searchValue: (r) => `${r.workDateLocal} ${r.workedMinutes}m ${(r as { sourceLabel?: string }).sourceLabel || r.source || 'web'}`,
      render: (r) => (
        <div>
          <div className={styles.monoCell}>{r.workDateLocal}</div>
          <div className={styles.moduleMeta}>{r.workedMinutes}m · {(r as { sourceLabel?: string }).sourceLabel || r.source || 'web'}</div>
        </div>
      ),
    },
    {
      key: 'exceptions',
      header: 'Exceptions',
      sortValue: (r) => (r.exceptionFlags.length > 0 ? r.exceptionFlags.join(' ') : 'Clean'),
      filterType: 'select',
      filterValue: (r) => (r.exceptionFlags.length > 0 ? r.exceptionFlags.map((f) => f.replace('_', ' ')) : 'Clean'),
      render: (r) =>
        r.exceptionFlags.length > 0 ? (
          <StatusText tone="warning" label={r.exceptionFlags.map((f) => f.replace('_', ' ')).join(' · ')} />
        ) : (
          <StatusText tone="success" label="Clean" />
        ),
    },
    {
      key: 'state',
      header: 'Approval State',
      sortValue: (r) => r.state,
      filterType: 'select',
      filterValue: (r) => r.state,
      searchValue: (r) => `${r.state} ${r.returnedComment || ''} ${r.rejectedReason || ''}`,
      render: (r) => (
        <div>
          <StatusText
            tone={
              r.state === 'Approved by Project Manager' || (stagesRequired === 1 && r.state === 'Approved by Project Admin')
                ? 'success'
                : r.state === 'Rejected'
                  ? 'danger'
                  : 'warning'
            }
            label={`${r.state}${r.lockedForPayroll ? ' (Locked)' : ''}`}
          />
          {r.returnedComment && <div className={styles.moduleMeta}>Returned: {r.returnedComment}</div>}
          {r.rejectedReason && <div className={styles.moduleMeta}>Rejected: {r.rejectedReason}</div>}
        </div>
      ),
    },
    {
      key: 'actions',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (r) => (
        <div className={styles.actionRow}>
          {canStage1 && !r.lockedForPayroll && (r.state === 'Pending' || r.state === 'Returned') && (
            <Button size="sm" onClick={() => void handleStage1Approve([r.id])}>
              {stagesRequired === 1 ? 'Approve (Final)' : 'Stage 1 Approve'}
            </Button>
          )}
          {canStage2 && !r.lockedForPayroll && r.state === 'Approved by Project Admin' && (
            <>
              <Button size="sm" onClick={() => void handleStage2Approve([r.id])}>
                Stage 2 Finalize
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setActionText('');
                  setActionModal({
                    mode: 'return',
                    recordId: r.id,
                    label: `${r.employeeName} (${r.workDateLocal})`,
                  });
                }}
              >
                Return
              </Button>
            </>
          )}
          {(canStage1 || canStage2) && !r.lockedForPayroll && r.state !== 'Rejected' && (
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                setActionText('');
                setActionModal({
                  mode: 'reject',
                  recordId: r.id,
                  label: `${r.employeeName} (${r.workDateLocal})`,
                });
              }}
            >
              {t.reject}
            </Button>
          )}
          {canStage2 && r.lockedForPayroll && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setActionText('');
                setCorrectionState('Pending');
                setActionModal({
                  mode: 'correct',
                  recordId: r.id,
                  label: `${r.employeeName} (${r.workDateLocal})`,
                });
              }}
            >
              Reasoned Correction
            </Button>
          )}
        </div>
      ),
    },
  ];

  const fieldCols: Column<FieldActivityRequestDTO>[] = [
    {
      key: 'emp',
      header: t.employee,
      sortValue: (fa) => fa.employeeName,
      filterType: 'text',
      filterValue: (fa) => `${fa.employeeName} ${fa.workSiteName} ${fa.workDateLocal}`,
      searchValue: (fa) => `${fa.employeeName} ${fa.workSiteName} ${fa.workDateLocal}`,
      render: (fa) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <EmployeeAvatar name={fa.employeeName} photoUrl={fa.processedPhotoUrl} photoStatus={fa.photoStatus} size="sm" />
          <div>
            <div>{fa.employeeName}</div>
            <div className={styles.moduleMeta}>{fa.workSiteName} · {fa.workDateLocal}</div>
          </div>
        </div>
      ),
    },
    {
      key: 'cat',
      header: 'Category & Reason',
      sortValue: (fa) => fa.category,
      filterType: 'select',
      filterValue: (fa) => fa.category,
      searchValue: (fa) => `${fa.category} ${fa.comment} ${fa.attachmentName || ''}`,
      render: (fa) => (
        <div>
          <div style={{ fontWeight: 600 }}>{fa.category}</div>
          <div className={styles.moduleMeta}>{fa.comment}</div>
          {fa.attachmentUrl && (
            <a href={fa.attachmentUrl} target="_blank" rel="noreferrer" className={styles.monoCell}>
              {fa.attachmentName || 'View Attachment'}
            </a>
          )}
        </div>
      ),
    },
    {
      key: 'status',
      header: t.status,
      sortValue: (fa) => fa.status,
      filterType: 'select',
      filterValue: (fa) => fa.status,
      searchValue: (fa) => `${fa.status} ${fa.reviewComment || ''}`,
      render: (fa) => (
        <div>
          <StatusText
            tone={fa.status === 'Approved' ? 'success' : fa.status === 'Rejected' ? 'danger' : 'warning'}
            label={fa.status === 'Approved' ? 'Approved (On Duty)' : fa.status}
          />
          {fa.reviewComment && <div className={styles.moduleMeta}>{fa.reviewComment}</div>}
        </div>
      ),
    },
    {
      key: 'actions',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (fa) =>
        fa.status === 'Pending' && (canStage2 || canStage1 || canReview) ? (
          <div className={styles.actionRow}>
            <Button
              size="sm"
              onClick={() => {
                setActionText('');
                setActionModal({
                  mode: 'field_approve',
                  recordId: fa.id,
                  label: `${fa.employeeName} — ${fa.category}`,
                });
              }}
            >
              Approve On Duty
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                setActionText('');
                setActionModal({
                  mode: 'field_reject',
                  recordId: fa.id,
                  label: `${fa.employeeName} — ${fa.category}`,
                });
              }}
            >
              {t.reject}
            </Button>
          </div>
        ) : (
          '—'
        ),
    },
  ];

  const columns: Column<AttendanceRecord>[] = [
    {
      key: 'emp',
      header: t.employee,
      sortValue: (r) => r.employeeName,
      filterType: 'text',
      filterValue: (r) => r.employeeName,
      render: (r) => r.employeeName,
    },
    {
      key: 'site',
      header: t.site,
      sortValue: (r) => r.workSiteName,
      filterType: 'select',
      filterValue: (r) => r.workSiteName,
      searchValue: (r) => `${r.workSiteName} ${r.siteTimezone} ${r.checkedZoneName || ''}`,
      render: (r) => (
        <div>
          <div>{r.workSiteName} · {r.siteTimezone}</div>
          {r.checkedZoneName && (
            <div className={styles.moduleMeta}>
              Zone: {r.checkedZoneName}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'mode',
      header: t.mode,
      sortValue: (r) => `${r.sourceLabel || r.source || ''} ${r.mode}`,
      filterType: 'select',
      filterValue: (r) => (r.mode === 'remote_no_biometric' ? t.remoteNoBiometric : t.officeGeofence),
      searchValue: (r) => `${r.sourceLabel || r.source || ''} ${r.mode} ${r.remoteNote || ''}`,
      render: (r) => (
        <div>
          <div>{r.sourceLabel || r.source || (r.mode === 'remote_no_biometric' ? 'mobile' : 'web')} · {r.mode === 'remote_no_biometric' ? t.remoteNoBiometric : t.officeGeofence}</div>
          {r.remoteNote && <div className={styles.moduleMeta}>{r.remoteNote}</div>}
          {r.supersededAtUtc && (
            <div className={styles.moduleMeta}>[Replaced]</div>
          )}
        </div>
      ),
    },
    {
      key: 'in',
      header: t.checkInTime,
      numeric: true,
      sortType: 'date',
      sortValue: (r) => r.checkInUtc,
      filterType: 'date',
      filterValue: (r) => r.checkInUtc,
      searchValue: (r) => formatUtcInTimezone(r.checkInUtc, r.siteTimezone, lang),
      render: (r) => formatUtcInTimezone(r.checkInUtc, r.siteTimezone, lang),
    },
    {
      key: 'out',
      header: t.checkOutTime,
      numeric: true,
      sortType: 'date',
      sortValue: (r) => r.checkOutUtc || '',
      filterType: 'date',
      filterValue: (r) => r.checkOutUtc || '',
      searchValue: (r) => formatUtcInTimezone(r.checkOutUtc, r.siteTimezone, lang),
      render: (r) => formatUtcInTimezone(r.checkOutUtc, r.siteTimezone, lang),
    },
    {
      key: 'approval',
      header: t.approval,
      sortValue: (r) => (r.supersededAtUtc ? 'replaced' : r.approvalStatus.replace('_', ' ')),
      filterType: 'select',
      filterValue: (r) => (r.supersededAtUtc ? 'replaced' : r.approvalStatus.replace('_', ' ')),
      render: (r) => (
        <StatusText
          tone={
            r.supersededAtUtc
              ? 'neutral'
              : r.approvalStatus === 'approved' || r.approvalStatus === 'auto_verified'
                ? 'success'
                : r.approvalStatus === 'rejected'
                  ? 'danger'
                  : 'warning'
          }
          label={r.supersededAtUtc ? 'replaced' : r.approvalStatus.replace('_', ' ')}
        />
      ),
    },
  ];

  if (canReview) {
    columns.push({
      key: 'actions',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (r) =>
        r.approvalStatus === 'pending_review' ? (
          <div className={styles.actionRow}>
            <Button size="sm" onClick={() => void handleReview(r.id, true)} disabled={busyId === r.id}>
              {t.approve}
            </Button>
            <Button size="sm" variant="danger" onClick={() => void handleReview(r.id, false)} disabled={busyId === r.id}>
              {t.reject}
            </Button>
          </div>
        ) : (
          '—'
        ),
    });
  }

  const timelineCols: Column<DailySummaryDTO>[] = [
    {
      key: 'date',
      header: 'Date',
      sortType: 'date',
      sortValue: (s) => s.workDateLocal,
      filterType: 'date',
      filterValue: (s) => s.workDateLocal,
      render: (s) => <span className={styles.monoCell}>{s.workDateLocal}</span>,
    },
    {
      key: 'emp',
      header: 'Employee ID',
      sortValue: (s) => s.employeeId,
      filterType: 'text',
      filterValue: (s) => s.employeeId,
      render: (s) => <span className={styles.monoCell}>{s.employeeId.slice(0, 8)}</span>,
    },
    {
      key: 'status',
      header: t.status,
      sortValue: (s) => s.status,
      filterType: 'select',
      filterValue: (s) => s.status,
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
      sortType: 'number',
      sortValue: (s) => s.workedMinutes,
      filterType: 'text',
      filterValue: (s) => `${s.workedMinutes}m ${s.breakMinutes}m +${s.overtimeMinutes}m`,
      render: (s) => <span className={styles.monoCell}>{s.workedMinutes}m · {s.breakMinutes}m · +{s.overtimeMinutes}m</span>,
    },
    {
      key: 'ver',
      header: 'History',
      sortType: 'number',
      sortValue: (s) => s.version,
      filterType: 'text',
      filterValue: (s) => `v${s.version} ${s.history[s.history.length - 1]?.reason || 'punch'}`,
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
      sortable: false,
      filterType: 'none',
      render: (s) => (
        <Button size="sm" variant="secondary" disabled={busyId === s.id || monthLocked} onClick={() => void handleRecalculate(s)}>
          Recalculate
        </Button>
      ),
    });
  }

  return (
    <>
      <Card
        title={t.attendanceLog}
        action={
          <Tabs
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: 'approvals', label: `${t.dailyApprovalsTab} (${stagesRequired}-Stage)` },
              { value: 'field', label: t.fieldActivityTab },
              { value: 'raw', label: 'Raw Punches' },
              { value: 'timeline', label: 'Rules Timeline' },
            ]}
          />
        }
      >
        {error && <div className={styles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={styles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

        <ReportHeader
          company={company}
          lang={lang}
          reportTitle={viewMode === 'approvals' ? t.dailyApprovalsTab : viewMode === 'field' ? t.fieldActivityTab : t.attendanceLog}
          subtitle={viewMode === 'timeline' ? yearMonth : `${dailyApprovals.length} approval record(s)`}
        />

        {viewMode === 'approvals' && (
          <>
            <div className={styles.toolbar}>
              <div className={styles.toolbarGroup}>
                <SelectField
                  id="app-proj"
                  label="Project"
                  value={approvalProjectId}
                  onChange={(e) => setApprovalProjectId(e.target.value)}
                >
                  <option value="">All Scoped Projects</option>
                  {workSites.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))}
                </SelectField>
                <SelectField
                  id="app-period"
                  label="Period"
                  value={approvalPeriod}
                  onChange={(e) => setApprovalPeriod(e.target.value as 'daily' | 'weekly' | 'monthly')}
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </SelectField>
                <SelectField
                  id="app-state"
                  label="State"
                  value={approvalStateFilter}
                  onChange={(e) => setApprovalStateFilter(e.target.value as DailyApprovalState | '')}
                >
                  <option value="">All States</option>
                  {APPROVAL_STATES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div className={styles.actionRow}>
                {canStage1 && (
                  <>
                    <Button size="sm" variant="secondary" onClick={() => void handleBulkApproveClean()}>
                      Approve Clean Records
                    </Button>
                    <Button size="sm" disabled={selectedIds.length === 0} onClick={() => void handleBulkApproveSelected()}>
                      Bulk Approve Selected ({selectedIds.length})
                    </Button>
                  </>
                )}
                {canStage2 && stagesRequired === 2 && (
                  <Button size="sm" onClick={() => void handleStage2Approve()}>
                    Stage 2 Finalize Period
                  </Button>
                )}
                <Button size="sm" variant="secondary" onClick={() => void handleExportApprovalsCsv()}>
                  {t.exportCsv}
                </Button>
              </div>
            </div>

            <Table
              tableId="attendance-approvals"
              userId={user.userId}
              columns={approvalCols}
              rows={dailyApprovals}
              rowKey={(r) => r.id}
              emptyText="No daily approval records in selected period."
              loading={approvalsLoading}
              loadingText={t.loading}
            />
          </>
        )}

        {viewMode === 'field' && (
          <>
            <div className={styles.toolbar}>
              <Tabs
                value={fieldFilter}
                onChange={setFieldFilter}
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'Pending', label: 'Pending' },
                  { value: 'Approved', label: 'Approved (On Duty)' },
                  { value: 'Rejected', label: 'Rejected' },
                ]}
              />
            </div>
            <Table
              tableId="attendance-field"
              userId={user.userId}
              columns={fieldCols}
              rows={fieldActivities}
              rowKey={(f) => f.id}
              emptyText="No outside-zone field activity requests."
              loading={fieldLoading}
              loadingText={t.loading}
            />
          </>
        )}

        {viewMode === 'raw' && (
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
              tableId="attendance-raw"
              userId={user.userId}
              columns={columns}
              rows={filtered}
              rowKey={(r) => r.id}
              emptyText={t.emptyState}
              loading={loading}
              loadingText={t.loading}
            />
          </>
        )}

        {viewMode === 'timeline' && (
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
              tableId="attendance-timeline"
              userId={user.userId}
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

      <Modal
        open={Boolean(actionModal)}
        title={actionModal ? `${actionModal.mode.replace('_', ' ').toUpperCase()} · ${actionModal.label}` : ''}
        onClose={() => setActionModal(null)}
      >
        {actionModal && (
          <div className={styles.modalForm}>
            {actionModal.mode === 'correct' && (
              <SelectField
                id="corr-state"
                label="Corrected State"
                value={correctionState}
                onChange={(e) => setCorrectionState(e.target.value as DailyApprovalState)}
              >
                {APPROVAL_STATES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </SelectField>
            )}
            <label htmlFor="att-action-text" className={styles.sectionHeading}>
              {actionModal.mode === 'return'
                ? 'Return Comment to Project Admin'
                : actionModal.mode === 'correct'
                  ? 'Payroll Lock Correction Reason (Required)'
                  : actionModal.mode === 'field_approve'
                    ? 'Approval Comment (Optional)'
                    : 'Rejection Reason'}
            </label>
            <textarea
              id="att-action-text"
              className={styles.reviewTextarea}
              value={actionText}
              onChange={(e) => setActionText(e.target.value)}
              placeholder="Enter reason or comment (minimum 3 characters for return/reject/correction)"
            />
            <div className={styles.actionRow}>
              <Button onClick={() => void handleModalSubmit()}>Confirm</Button>
              <Button variant="secondary" onClick={() => setActionModal(null)}>
                {t.cancel}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
