import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ClipboardCheck, RefreshCw } from 'lucide-react';
import { api } from '../../api/client';
import { assetBadgeStyle, formatDateShort } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { Table, type Column } from '../../components/ui/Table';
import type { Lang } from '../../i18n/translations';
import type { AssetCategoryDTO, AssetRequestDTO, Company, Principal, WorkSite } from '../../types/api';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
}

export function AssetsRequestsPage({ lang, user, company, workSites }: Props) {
  const isAr = lang === 'ar';
  const [items, setItems] = useState<AssetRequestDTO[]>([]);
  const [categories, setCategories] = useState<AssetCategoryDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create Request Modal
  const [reqOpen, setReqOpen] = useState(false);
  const [rCategoryKey, setRCategoryKey] = useState('laptop');
  const [rProjectId, setRProjectId] = useState(workSites[0]?.id || '');
  const [rDesc, setRDesc] = useState('');
  const [rJust, setRJust] = useState('');

  // Review Request Modal
  const [revTarget, setRevTarget] = useState<AssetRequestDTO | null>(null);
  const [revStatus, setRevStatus] = useState<AssetRequestDTO['status']>('approved');
  const [revNote, setRevNote] = useState('');
  const [revTag, setRevTag] = useState('');

  const canManageRequests = user.permissions.includes('*') || user.permissions.includes('assets:write') || user.permissions.includes('assets:transfer');

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [reqRes, catRes] = await Promise.all([
        api.listAssetRequests(),
        api.listAssetCategories().catch(() => ({ items: [] })),
      ]);
      setItems(reqRes.items);
      setCategories(catRes.items);
      if (catRes.items.length > 0 && !rCategoryKey) {
        setRCategoryKey(catRes.items[0].key);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load asset requests');
    } finally {
      setLoading(false);
    }
  }, [rCategoryKey]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests, company?.id]);

  async function handleCreateRequest(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.createAssetRequest({
        categoryKey: rCategoryKey,
        projectId: rProjectId || undefined,
        description: rDesc.trim(),
        justification: rJust.trim() || undefined,
      });
      setReqOpen(false);
      setRDesc('');
      setRJust('');
      setNotice(isAr ? 'تم إرسال طلب الأصل بنجاح.' : 'Asset request submitted.');
      await loadRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit asset request');
    } finally {
      setBusy(false);
    }
  }

  async function handleReviewSubmit(e: FormEvent) {
    e.preventDefault();
    if (!revTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api.reviewAssetRequest(revTarget.id, {
        status: revStatus,
        reviewNote: revNote.trim() || undefined,
        assignedAssetTag: revTag.trim() || undefined,
      });
      setRevTarget(null);
      setNotice(isAr ? 'تم تحديث حالة الطلب.' : 'Request updated.');
      await loadRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Review failed');
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<AssetRequestDTO>[] = [
    {
      key: 'requesterName',
      header: isAr ? 'مقدم الطلب' : 'Requester',
      filterType: 'text',
      sortValue: (r) => r.requesterName,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.requesterName}</div>
          {r.requesterCode && <div className={styles.mutedText}>{r.requesterCode}</div>}
        </div>
      ),
    },
    {
      key: 'categoryKey',
      header: isAr ? 'الفئة' : 'Category',
      filterType: 'select',
      filterValue: (r) => r.categoryKey,
      sortValue: (r) => r.categoryKey,
      render: (r) => r.categoryKey,
    },
    {
      key: 'description',
      header: isAr ? 'الوصف والمبرر' : 'Description & Justification',
      filterType: 'text',
      sortValue: (r) => `${r.description} ${r.justification || ''}`,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.description}</div>
          {r.justification && <div className={styles.mutedText}>{r.justification}</div>}
        </div>
      ),
    },
    {
      key: 'status',
      header: isAr ? 'الحالة' : 'Status',
      filterType: 'select',
      filterValue: (r) => r.status,
      sortValue: (r) => r.status,
      render: (r) => (
        <span
          className={styles.statusBadge}
          style={assetBadgeStyle(
            r.status === 'fulfilled' ? 'emerald' : r.status === 'approved' ? 'blue' : r.status === 'rejected' ? 'red' : 'amber',
          )}
        >
          {r.status}
        </span>
      ),
    },
    {
      key: 'reviewNote',
      header: isAr ? 'ملاحظة المراجعة / الرمز المخصص' : 'Review Note / Assigned Tag',
      filterType: 'text',
      sortValue: (r) => `${r.assignedAssetTag || ''} ${r.reviewNote || ''}`,
      render: (r) => (
        <div>
          <div>{r.assignedAssetTag || '—'}</div>
          {r.reviewNote && <div className={styles.mutedText}>{r.reviewNote}</div>}
        </div>
      ),
    },
    {
      key: 'createdAtUtc',
      header: isAr ? 'تاريخ التقديم' : 'Submitted',
      filterType: 'date',
      sortType: 'date',
      sortValue: (r) => r.createdAtUtc,
      render: (r) => formatDateShort(r.createdAtUtc),
    },
    ...(canManageRequests
      ? [
          {
            key: 'actions',
            header: isAr ? 'إجراءات' : 'Actions',
            sortable: false,
            filterType: 'none' as const,
            render: (r: AssetRequestDTO) => (
              <div className={styles.iconActionGroup}>
                <button
                  type="button"
                  className={styles.iconActionBtn}
                  title={isAr ? 'مراجعة الطلب' : 'Review Request'}
                  aria-label={isAr ? `مراجعة طلب ${r.requesterName}` : `Review request from ${r.requesterName}`}
                  onClick={() => {
                    setRevTarget(r);
                    setRevStatus('approved');
                    setRevNote(r.reviewNote || '');
                    setRevTag(r.assignedAssetTag || '');
                  }}
                >
                  <ClipboardCheck size={15} aria-hidden="true" />
                </button>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>{isAr ? 'طلبات الأصول' : 'Asset Requests'}</div>
          <div className={styles.pageSubtitle}>
            {isAr ? 'تقديم طلبات الأجهزة والمعدات ومتابعة اعتمادها' : 'Request IT hardware/equipment and review pending requisitions'}
          </div>
        </div>
        <div className={styles.actionsRow}>
          <Button size="sm" variant="secondary" onClick={() => void loadRequests()}>
            <RefreshCw size={14} /> {isAr ? 'تحديث' : 'Refresh'}
          </Button>
          <Button size="sm" onClick={() => setReqOpen(true)}>
            + {isAr ? 'طلب أصل جديد' : 'Request Asset'}
          </Button>
        </div>
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}
      {notice && <div className={styles.successBox}>{notice}</div>}

      <Table
        tableId="assets-requests"
        userId={user.userId}
        columns={columns}
        rows={items}
        rowKey={(r) => r.id}
        loading={loading}
        loadingText={isAr ? 'جارٍ التحميل...' : 'Loading asset requests...'}
        emptyText={isAr ? 'لا توجد طلبات أصول.' : 'No asset requests submitted yet.'}
        searchPlaceholder={isAr ? 'بحث بمقدم الطلب أو الوصف أو الحالة...' : 'Search requester, category, description...'}
      />

      {/* Create Request Modal */}
      <Modal open={reqOpen} onClose={() => setReqOpen(false)} title={isAr ? 'تقديم طلب أصل' : 'New Asset Request'}>
        <form onSubmit={handleCreateRequest} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <SelectField id="req-cat" label="Category" value={rCategoryKey} onChange={(e) => setRCategoryKey(e.target.value)}>
            {categories.map((c) => (
              <option key={c.id} value={c.key}>
                {c.nameEn}
              </option>
            ))}
          </SelectField>
          <SelectField id="req-proj" label="Project" value={rProjectId} onChange={(e) => setRProjectId(e.target.value)}>
            {workSites.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
          </SelectField>
          <TextField id="req-desc" label="Requested Item / Specs" value={rDesc} onChange={(e) => setRDesc(e.target.value)} required />
          <TextAreaField id="req-just" label="Business Justification" value={rJust} onChange={(e) => setRJust(e.target.value)} />
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setReqOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>Submit Request</Button>
          </div>
        </form>
      </Modal>

      {/* Review Request Modal */}
      <Modal open={Boolean(revTarget)} onClose={() => setRevTarget(null)} title={revTarget ? `Review Request · ${revTarget.requesterName}` : ''}>
        <form onSubmit={handleReviewSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <SelectField id="rev-st" label="Decision / Status" value={revStatus} onChange={(e) => setRevStatus(e.target.value as AssetRequestDTO['status'])}>
            <option value="approved">Approved</option>
            <option value="fulfilled">Fulfilled</option>
            <option value="rejected">Rejected</option>
            <option value="pending">Pending</option>
          </SelectField>
          <TextField id="rev-tag" label="Assigned Asset Tag (optional)" value={revTag} onChange={(e) => setRevTag(e.target.value)} placeholder="AST-LT-0001" />
          <TextAreaField id="rev-note" label="Review Note" value={revNote} onChange={(e) => setRevNote(e.target.value)} />
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setRevTarget(null)}>Cancel</Button>
            <Button type="submit" disabled={busy}>Save Decision</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
