import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Eye, RotateCcw, X } from 'lucide-react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { StatusText } from '../../components/ui/StatusText';
import { Table, type Column } from '../../components/ui/Table';
import type { Lang } from '../../i18n/translations';
import type { AttendanceAppealDTO, Principal, WorkSite } from '../../types/api';
import pagesStyles from '../Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  workSites: WorkSite[];
  onRefresh: () => void;
}

function statusTone(status: AttendanceAppealDTO['status']): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'approved') return 'success';
  if (status === 'rejected') return 'danger';
  if (status === 'pending' || status === 'pending_stage2' || status === 'returned') return 'warning';
  return 'neutral';
}

function statusTextLabel(status: AttendanceAppealDTO['status'], lang: Lang): string {
  if (lang === 'ar') {
    if (status === 'pending') return 'قيد المرحلة 1';
    if (status === 'pending_stage2') return 'قيد المرحلة 2';
    if (status === 'approved') return 'معتمد';
    if (status === 'rejected') return 'مرفوض';
    return 'مُعاد';
  }
  if (status === 'pending') return 'Pending Stage 1';
  if (status === 'pending_stage2') return 'Pending Stage 2';
  if (status === 'approved') return 'Approved';
  if (status === 'rejected') return 'Rejected';
  return 'Returned';
}

export function AttendanceAppealsPage({ lang, user, workSites, onRefresh }: Props) {
  const [items, setItems] = useState<AttendanceAppealDTO[]>([]);
  const [twoStage, setTwoStage] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<string>('');
  const [siteFilter, setSiteFilter] = useState<string>('');
  const [monthFilter, setMonthFilter] = useState<string>(() => new Date().toISOString().slice(0, 7));

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const [decisionModal, setDecisionModal] = useState<{
    ids: string[];
    decision: 'approve' | 'reject' | 'return';
    title: string;
  } | null>(null);
  const [decisionComment, setDecisionComment] = useState('');

  const [proofPreview, setProofPreview] = useState<{
    title: string;
    mimeType: string;
    blobUrl: string;
  } | null>(null);

  const canDecide =
    user.permissions.includes('*') ||
    user.permissions.includes('attendance:appeals_approve') ||
    user.permissions.includes('attendance.appeals') ||
    user.permissions.includes('attendance:approve') ||
    user.permissions.includes('attendance:write');

  const loadAppeals = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listAttendanceAppeals({
        scope: 'team',
        status: statusFilter || undefined,
        workSiteId: siteFilter || undefined,
        yearMonth: monthFilter || undefined,
      });
      setItems(res.items || []);
      setTwoStage(res.twoStageApproval);
      setSelectedIds([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load attendance appeals');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, siteFilter, monthFilter]);

  useEffect(() => {
    void loadAppeals();
  }, [loadAppeals]);

  useEffect(() => {
    return () => {
      if (proofPreview?.blobUrl) URL.revokeObjectURL(proofPreview.blobUrl);
    };
  }, [proofPreview]);

  const actionableItems = useMemo(
    () => items.filter((a) => a.status === 'pending' || a.status === 'pending_stage2'),
    [items],
  );

  async function handleQuickApprove(appeal: AttendanceAppealDTO) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.decideAttendanceAppeal(appeal.id, { decision: 'approve' });
      setNotice(`Approved appeal for ${appeal.employeeName} (${appeal.workDateLocal}).`);
      await loadAppeals();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmDecision() {
    if (!decisionModal) return;
    if ((decisionModal.decision === 'reject' || decisionModal.decision === 'return') && !decisionComment.trim()) {
      setError('A review comment is required when rejecting or returning an appeal.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (decisionModal.ids.length === 1) {
        await api.decideAttendanceAppeal(decisionModal.ids[0], {
          decision: decisionModal.decision,
          comment: decisionComment.trim() || undefined,
        });
      } else {
        await api.batchDecideAttendanceAppeals({
          ids: decisionModal.ids,
          decision: decisionModal.decision,
          comment: decisionComment.trim() || undefined,
        });
      }
      setNotice(`Updated ${decisionModal.ids.length} appeal(s).`);
      setDecisionModal(null);
      setDecisionComment('');
      await loadAppeals();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    } finally {
      setBusy(false);
    }
  }

  async function openProofPreview(appeal: AttendanceAppealDTO) {
    if (!appeal.proofDocumentUrl) return;
    setError(null);
    try {
      const blob = await api.fetchProtectedBlob(appeal.proofDocumentUrl);
      const blobUrl = URL.createObjectURL(blob);
      setProofPreview({
        title: appeal.proofFileName || `Proof — ${appeal.employeeName}`,
        mimeType: blob.type || 'application/octet-stream',
        blobUrl,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load proof attachment');
    }
  }

  const columns: Column<AttendanceAppealDTO>[] = [
    {
      key: 'select',
      header: '',
      sortable: false,
      filterType: 'none',
      render: (a) => {
        const disabled = a.status !== 'pending' && a.status !== 'pending_stage2';
        return (
          <input
            type="checkbox"
            disabled={disabled}
            checked={selectedIds.includes(a.id)}
            onChange={(e) =>
              setSelectedIds((prev) =>
                e.target.checked ? [...prev, a.id] : prev.filter((id) => id !== a.id),
              )
            }
          />
        );
      },
    },
    {
      key: 'employee',
      header: lang === 'ar' ? 'الموظف' : 'Employee',
      sortValue: (a) => a.employeeName,
      filterType: 'text',
      filterValue: (a) => `${a.employeeName} ${a.employeeCode || ''} ${a.workSiteName}`,
      searchValue: (a) => `${a.employeeName} ${a.employeeCode || ''} ${a.workSiteName}`,
      render: (a) => (
        <div>
          <div style={{ fontWeight: 600 }}>{a.employeeName}</div>
          <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
            {a.employeeCode || '—'} · {a.workSiteName}
          </div>
        </div>
      ),
    },
    {
      key: 'date',
      header: lang === 'ar' ? 'التاريخ' : 'Work Date',
      sortType: 'date',
      sortValue: (a) => a.workDateLocal,
      filterType: 'date',
      filterValue: (a) => a.workDateLocal,
      render: (a) => <span className={pagesStyles.monoCell}>{a.workDateLocal}</span>,
    },
    {
      key: 'window',
      header: lang === 'ar' ? 'الأوقات المطلوبة' : 'Requested Window',
      sortValue: (a) => `${a.requestedCheckInLocal} – ${a.requestedCheckOutLocal}`,
      filterType: 'text',
      filterValue: (a) => `${a.requestedCheckIn12h || a.requestedCheckInLocal} – ${a.requestedCheckOut12h || a.requestedCheckOutLocal}`,
      render: (a) => (
        <span className={pagesStyles.monoCell}>
          {a.requestedCheckIn12h || a.requestedCheckInLocal} – {a.requestedCheckOut12h || a.requestedCheckOutLocal}
        </span>
      ),
    },
    {
      key: 'reason',
      header: lang === 'ar' ? 'السبب' : 'Reason',
      sortValue: (a) => a.reasonCategory,
      filterType: 'select',
      filterValue: (a) => a.reasonCategory,
      searchValue: (a) => `${a.reasonCategory} ${a.reasonNote || ''}`,
      render: (a) => (
        <div>
          <div>{a.reasonCategory}</div>
          {a.reasonNote && <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{a.reasonNote}</div>}
        </div>
      ),
    },
    {
      key: 'proof',
      header: lang === 'ar' ? 'المرفق' : 'Proof',
      sortable: false,
      filterType: 'none',
      render: (a) =>
        a.proofDocumentUrl ? (
          <Button size="sm" variant="secondary" onClick={() => void openProofPreview(a)}>
            <Eye size={13} /> View
          </Button>
        ) : (
          '—'
        ),
    },
    {
      key: 'status',
      header: lang === 'ar' ? 'الحالة' : 'Status',
      sortValue: (a) => statusTextLabel(a.status, lang),
      filterType: 'select',
      filterValue: (a) => statusTextLabel(a.status, lang),
      searchValue: (a) => `${statusTextLabel(a.status, lang)} ${a.decisionComment || ''}`,
      render: (a) => (
        <div>
          <StatusText tone={statusTone(a.status)} label={statusTextLabel(a.status, lang)} />
          {a.decisionComment && (
            <div style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 2 }}>{a.decisionComment}</div>
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: lang === 'ar' ? 'الإجراءات' : 'Actions',
      sortable: false,
      filterType: 'none',
      render: (a) => {
        if (!canDecide || (a.status !== 'pending' && a.status !== 'pending_stage2')) {
          return '—';
        }
        return (
          <div className={pagesStyles.actionRow}>
            <Button size="sm" disabled={busy} onClick={() => void handleQuickApprove(a)}>
              <Check size={13} />
              <span>
                {a.status === 'pending_stage2'
                  ? 'Approve Final'
                  : twoStage
                    ? 'Approve Stage 1'
                    : 'Approve'}
              </span>
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setDecisionComment('');
                setDecisionModal({ ids: [a.id], decision: 'return', title: `Return Appeal — ${a.employeeName}` });
              }}
            >
              <RotateCcw size={13} /> Return
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => {
                setDecisionComment('');
                setDecisionModal({ ids: [a.id], decision: 'reject', title: `Reject Appeal — ${a.employeeName}` });
              }}
            >
              <X size={13} /> Reject
            </Button>
          </div>
        );
      },
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, width: '100%' }}>
      <Card
        title={lang === 'ar' ? 'مراجعة استئنافات الحضور' : 'Attendance Appeals Queue'}
        action={
          canDecide && selectedIds.length > 0 ? (
            <div className={pagesStyles.actionRow}>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => {
                  setDecisionComment('');
                  setDecisionModal({
                    ids: selectedIds,
                    decision: 'approve',
                    title: `Batch Approve (${selectedIds.length} appeals)`,
                  });
                }}
              >
                Batch Approve ({selectedIds.length})
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={() => {
                  setDecisionComment('');
                  setDecisionModal({
                    ids: selectedIds,
                    decision: 'reject',
                    title: `Batch Reject (${selectedIds.length} appeals)`,
                  });
                }}
              >
                Batch Reject
              </Button>
            </div>
          ) : undefined
        }
      >
        {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={pagesStyles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 12,
            marginBottom: 14,
          }}
        >
          <TextField
            id="appeals-month"
            type="month"
            label={lang === 'ar' ? 'الشهر' : 'Month'}
            value={monthFilter}
            onChange={(e) => setMonthFilter(e.target.value)}
          />
          <SelectField
            id="appeals-project"
            label={lang === 'ar' ? 'المشروع / الموقع' : 'Project / Work Site'}
            value={siteFilter}
            onChange={(e) => setSiteFilter(e.target.value)}
          >
            <option value="">All Projects</option>
            {workSites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            id="appeals-status"
            label={lang === 'ar' ? 'الحالة' : 'Status'}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">All Statuses</option>
            <option value="pending">Pending Stage 1</option>
            <option value="pending_stage2">Pending Stage 2</option>
            <option value="approved">Approved</option>
            <option value="returned">Returned</option>
            <option value="rejected">Rejected</option>
          </SelectField>
        </div>

        {canDecide && actionableItems.length > 0 && (
          <div style={{ marginBottom: 10, fontSize: 12, color: 'var(--color-text-secondary)' }}>
            <label style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={
                  actionableItems.length > 0 &&
                  actionableItems.every((a) => selectedIds.includes(a.id))
                }
                onChange={(e) =>
                  setSelectedIds(e.target.checked ? actionableItems.map((a) => a.id) : [])
                }
              />
              <span>Select all actionable appeals ({actionableItems.length})</span>
            </label>
          </div>
        )}

        <Table
          tableId="attendance-appeals"
          userId={user.userId}
          columns={columns}
          rows={items}
          rowKey={(a) => a.id}
          loading={loading}
          emptyText={lang === 'ar' ? 'لا توجد استئنافات مطابقة.' : 'No attendance appeals matching your filters.'}
        />
      </Card>

      <Modal
        open={Boolean(decisionModal)}
        onClose={() => setDecisionModal(null)}
        title={decisionModal?.title || 'Appeal Decision'}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <TextAreaField
            id="appeal-decision-comment"
            label={
              decisionModal?.decision === 'approve'
                ? 'Approval Note (optional)'
                : 'Reason / Review Comment (required)'
            }
            value={decisionComment}
            onChange={(e) => setDecisionComment(e.target.value)}
            placeholder="Enter decision note for the employee audit log"
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button variant="secondary" disabled={busy} onClick={() => setDecisionModal(null)}>
              Cancel
            </Button>
            <Button
              variant={decisionModal?.decision === 'reject' ? 'danger' : 'primary'}
              disabled={busy}
              onClick={() => void handleConfirmDecision()}
            >
              {busy ? 'Saving...' : 'Confirm'}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(proofPreview)}
        onClose={() => {
          if (proofPreview?.blobUrl) URL.revokeObjectURL(proofPreview.blobUrl);
          setProofPreview(null);
        }}
        size="lg"
        title={proofPreview?.title || 'Proof Document'}
      >
        {proofPreview &&
          (proofPreview.mimeType.startsWith('image/') ? (
            <img
              src={proofPreview.blobUrl}
              alt={proofPreview.title}
              style={{ maxWidth: '100%', maxHeight: '70vh', display: 'block', margin: '0 auto' }}
            />
          ) : (
            <iframe
              src={proofPreview.blobUrl}
              title={proofPreview.title}
              style={{ width: '100%', height: '65vh', border: '1px solid var(--color-border)' }}
            />
          ))}
      </Modal>
    </div>
  );
}
