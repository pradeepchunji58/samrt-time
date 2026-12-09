import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../../api/client';
import { assetBadgeStyle, formatDateShort } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { SelectField, TextField } from '../../components/ui/Input';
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

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Asset</th>
              <th>Type</th>
              <th>Title / File Name</th>
              <th>Project</th>
              <th>Vault Provider</th>
              <th>Uploaded By / Date</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: 24 }}>Loading...</td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: 24, color: 'var(--color-text-muted)' }}>
                  No asset documents found.
                </td>
              </tr>
            ) : (
              items.map((d) => (
                <tr key={d.id}>
                  <td>
                    <button type="button" className={styles.linkBtn} onClick={() => onNavigate(`/assets/detail/${d.assetId}`)}>
                      {d.assetTag}
                    </button>
                    {d.assetDescription && <div className={styles.mutedText}>{d.assetDescription}</div>}
                  </td>
                  <td>
                    <span className={styles.statusBadge} style={assetBadgeStyle('blue')}>
                      {d.docType}
                    </span>
                  </td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{d.title}</div>
                    <div className={styles.mutedText}>{d.originalName} ({Math.round(d.sizeBytes / 1024)} KB)</div>
                  </td>
                  <td>{d.projectName || '—'}</td>
                  <td>{d.provider}</td>
                  <td>
                    <div>{d.uploadedByName}</div>
                    <div className={styles.mutedText}>{formatDateShort(d.uploadedAtUtc)}</div>
                  </td>
                  <td>
                    <div className={styles.actionsRow}>
                      <a
                        href={d.downloadUrl || `/api/v1/assets/documents/${encodeURIComponent(d.id)}/download`}
                        download={d.originalName}
                        className={styles.linkBtn}
                      >
                        <Download size={14} /> Download
                      </a>
                      {canWrite && (
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => void api.deleteAssetDocument(d.id).then(loadDocs)}
                        >
                          <Trash2 size={13} />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
