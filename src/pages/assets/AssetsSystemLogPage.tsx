import { useCallback, useEffect, useState } from 'react';
import { Download, FileText, RefreshCw } from 'lucide-react';
import { api } from '../../api/client';
import { PdfViewerModal } from '../../components/PdfViewerModal';
import { downloadTextFile } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { TextField } from '../../components/ui/Input';
import type { Lang } from '../../i18n/translations';
import type { AssetActivityDTO, Company } from '../../types/api';

interface Props {
  lang: Lang;
  company?: Company;
  onNavigate: (path: string) => void;
}

export function AssetsSystemLogPage({ lang, company, onNavigate }: Props) {
  const isAr = lang === 'ar';
  const [q, setQ] = useState('');
  const [action, setAction] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<AssetActivityDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pdfOpen, setPdfOpen] = useState(false);

  const loadLog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listAssetSystemLog({
        q: q || undefined,
        action: action || undefined,
        page,
        pageSize: 50,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load asset system log');
    } finally {
      setLoading(false);
    }
  }, [q, action, page]);

  useEffect(() => {
    void loadLog();
  }, [loadLog, company?.id]);

  async function handleExport() {
    try {
      const csv = await api.downloadSystemLogCsv();
      downloadTextFile(`asset-system-log-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV export failed');
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / 50));

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>{isAr ? 'سجل نشاط الأصول (للقراءة فقط)' : 'Asset System Log'}</div>
          <div className={styles.pageSubtitle}>{total} {isAr ? 'حدث مسجل' : 'logged event(s)'}</div>
        </div>
        <div className={styles.actionsRow}>
          <Button size="sm" variant="secondary" onClick={() => void loadLog()}>
            <RefreshCw size={14} /> {isAr ? 'تحديث' : 'Refresh'}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setPdfOpen(true)}>
            <FileText size={14} /> {isAr ? 'تصدير PDF' : 'Export PDF'}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void handleExport()}>
            <Download size={14} /> {isAr ? 'تصدير CSV' : 'Export CSV'}
          </Button>
        </div>
      </div>

      <div className={styles.filterBar}>
        <div style={{ flex: '1 1 240px' }}>
          <TextField
            id="syslog-q"
            label={isAr ? 'بحث' : 'Search'}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Tag, summary, actor..."
          />
        </div>
        <div style={{ flex: '1 1 200px' }}>
          <TextField
            id="syslog-act"
            label={isAr ? 'نوع الإجراء' : 'Action Filter'}
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
              setPage(1);
            }}
            placeholder="e.g. deploy, dispose, audit_mark..."
          />
        </div>
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Timestamp (UTC)</th>
              <th>Asset</th>
              <th>Action</th>
              <th>Summary</th>
              <th>Actor</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', padding: 24 }}>Loading...</td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', padding: 24, color: 'var(--color-text-muted)' }}>
                  No log entries found.
                </td>
              </tr>
            ) : (
              items.map((a) => (
                <tr key={a.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{a.createdAtUtc.slice(0, 19).replace('T', ' ')}</td>
                  <td>
                    {a.assetId && a.assetId !== 'bulk' ? (
                      <button type="button" className={styles.linkBtn} onClick={() => onNavigate(`/assets/detail/${a.assetId}`)}>
                        {a.assetTag}
                      </button>
                    ) : (
                      <span>{a.assetTag}</span>
                    )}
                  </td>
                  <td><code>{a.action}</code></td>
                  <td>{a.summary}</td>
                  <td>{a.actorName} ({a.actorRole})</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span className={styles.mutedText}>Page {page} of {totalPages}</span>
        <div className={styles.actionsRow}>
          <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <Button size="sm" variant="secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      </div>

      <PdfViewerModal
        open={pdfOpen}
        onClose={() => setPdfOpen(false)}
        title={isAr ? 'سجل نشاط الأصول (PDF)' : 'Asset System Activity Log'}
        pdfPath={pdfOpen ? api.assetSystemLogPdfPath() : null}
        filename={`asset-system-log-${new Date().toISOString().slice(0, 10)}.pdf`}
      />
    </div>
  );
}
