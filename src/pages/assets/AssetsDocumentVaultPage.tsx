import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../../api/client';
import { resolveServerUrl } from '../../config/runtime';
import { assetBadgeStyle, formatDateShort } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { SelectField, TextField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { Table, type Column } from '../../components/ui/Table';
import type { Lang } from '../../i18n/translations';
import type { AssetDocumentDTO, Company, Principal, WorkSite } from '../../types/api';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
  onNavigate: (path: string) => void;
}

export function AssetsDocumentVaultPage({ lang, user, company, workSites, onNavigate }: Props) {
  const isAr = lang === 'ar';
  const [items, setItems] = useState<AssetDocumentDTO[]>([]);
  const [docType, setDocType] = useState('');
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AssetDocumentDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canWrite = user.permissions.includes('*') || user.permissions.includes('assets:write');

  const loadDocs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listAssetDocuments({
        docType: docType || undefined,
        projectId: projectId || undefined,
        q: q || undefined,
      });
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load asset documents');
    } finally {
      setLoading(false);
    }
  }, [docType, projectId, q]);

  useEffect(() => {
    void loadDocs();
  }, [loadDocs, company?.id]);

  async function confirmDeleteDoc() {
    if (!deleteTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteAssetDocument(deleteTarget.id);
      setDeleteTarget(null);
      await loadDocs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<AssetDocumentDTO>[] = [
    {
      key: 'assetTag',
      header: isAr ? 'الأصل' : 'Asset',
      filterType: 'text',
      sortValue: (d) => `${d.assetTag} ${d.assetDescription || ''}`,
      render: (d) => (
        <div>
          <button type="button" className={styles.linkBtn} onClick={() => onNavigate(`/assets/detail/${d.assetId}`)}>
            {d.assetTag}
          </button>
          {d.assetDescription && <div className={styles.mutedText}>{d.assetDescription}</div>}
        </div>
      ),
    },
    {
      key: 'docType',
      header: isAr ? 'النوع' : 'Type',
      filterType: 'select',
      filterValue: (d) => d.docType,
      sortValue: (d) => d.docType,
      render: (d) => (
        <span className={styles.statusBadge} style={assetBadgeStyle('blue')}>
          {d.docType}
        </span>
      ),
    },
    {
      key: 'title',
      header: isAr ? 'العنوان / الملف' : 'Title / File Name',
      filterType: 'text',
      sortValue: (d) => `${d.title} ${d.originalName}`,
      render: (d) => (
        <div>
          <div style={{ fontWeight: 600 }}>{d.title}</div>
          <div className={styles.mutedText}>{d.originalName} ({Math.round(d.sizeBytes / 1024)} KB)</div>
        </div>
      ),
    },
    {
      key: 'projectName',
      header: isAr ? 'المشروع' : 'Project',
      filterType: 'select',
      filterValue: (d) => d.projectName || '',
      sortValue: (d) => d.projectName || '',
      render: (d) => d.projectName || '—',
    },
    {
      key: 'provider',
      header: isAr ? 'المزود' : 'Vault Provider',
      filterType: 'select',
      filterValue: (d) => d.provider,
      sortValue: (d) => d.provider,
      render: (d) => d.provider,
    },
    {
      key: 'uploadedAtUtc',
      header: isAr ? 'رفع بواسطة / التاريخ' : 'Uploaded By / Date',
      filterType: 'date',
      sortType: 'date',
      sortValue: (d) => d.uploadedAtUtc,
      render: (d) => (
        <div>
          <div>{d.uploadedByName}</div>
          <div className={styles.mutedText}>{formatDateShort(d.uploadedAtUtc)}</div>
        </div>
      ),
    },
    {
      key: 'actions',
      header: isAr ? 'إجراءات' : 'Actions',
      sortable: false,
      filterType: 'none',
      render: (d) => (
        <div className={styles.iconActionGroup}>
          <a
            href={resolveServerUrl(d.downloadUrl || `/api/v1/assets/documents/${encodeURIComponent(d.id)}/download`)}
            download={d.originalName}
            className={styles.iconActionBtn}
            title={isAr ? 'تنزيل الوثيقة' : 'Download Document'}
            aria-label={isAr ? `تنزيل ${d.originalName}` : `Download ${d.originalName}`}
          >
            <Download size={15} aria-hidden="true" />
          </a>
          {canWrite && (
            <button
              type="button"
              className={`${styles.iconActionBtn} ${styles.iconActionBtnDanger}`}
              title={isAr ? 'حذف الوثيقة' : 'Delete Document'}
              aria-label={isAr ? `حذف ${d.originalName}` : `Delete ${d.originalName}`}
              onClick={() => setDeleteTarget(d)}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>{isAr ? 'خزينة وثائق الأصول' : 'Asset Document Vault'}</div>
          <div className={styles.pageSubtitle}>
            {isAr
              ? 'جميع الفواتير وشهادات الضمان ومحاضر التسليم الموقعة وإيصالات الصيانة'
              : 'Invoices, warranty certificates, signed handover copies, repair receipts, and asset photos'}
          </div>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void loadDocs()}>
          <RefreshCw size={14} /> {isAr ? 'تحديث' : 'Refresh'}
        </Button>
      </div>

      <div className={styles.filterBar}>
        <div style={{ flex: '1 1 220px' }}>
          <TextField id="vault-q" label={isAr ? 'بحث' : 'Search'} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Asset tag, title, filename..." />
        </div>
        <SelectField id="vault-type" label={isAr ? 'نوع الوثيقة' : 'Document Type'} value={docType} onChange={(e) => setDocType(e.target.value)}>
          <option value="">{isAr ? 'كل الأنواع' : 'All Types'}</option>
          <option value="invoice">Invoice / Bill</option>
          <option value="warranty">Warranty</option>
          <option value="handover_signed">Signed Handover Copy</option>
          <option value="repair_receipt">Repair Receipt</option>
          <option value="photo">Photo</option>
          <option value="other">Other</option>
        </SelectField>
        <SelectField id="vault-proj" label={isAr ? 'المشروع' : 'Project'} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">{isAr ? 'كل المشاريع' : 'All Projects'}</option>
          {workSites.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.name}
            </option>
          ))}
        </SelectField>
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}

      <Table
        tableId="assets-document-vault"
        userId={user.userId}
        columns={columns}
        rows={items}
        rowKey={(d) => d.id}
        loading={loading}
        loadingText={isAr ? 'جارٍ التحميل...' : 'Loading documents...'}
        emptyText={isAr ? 'لا توجد وثائق مرفوعة.' : 'No asset documents found.'}
        searchPlaceholder={isAr ? 'بحث برمز الأصل أو العنوان أو المشروع...' : 'Search asset tag, title, filename, project...'}
      />

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={isAr ? 'تأكيد حذف الوثيقة' : 'Confirm Delete Document'}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <p style={{ margin: 0, fontSize: 13 }}>
            {deleteTarget
              ? isAr
                ? `هل أنت متأكد من حذف الوثيقة "${deleteTarget.originalName}"؟`
                : `Are you sure you want to delete document "${deleteTarget.originalName}"?`
              : ''}
          </p>
          <div className={styles.formActions}>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void confirmDeleteDoc()}>
              {busy ? (isAr ? 'جارٍ الحذف...' : 'Deleting...') : isAr ? 'حذف' : 'Delete Document'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
