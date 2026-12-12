import { useCallback, useEffect, useState } from 'react';
import { Download, FileText, RefreshCw } from 'lucide-react';
import { api } from '../../api/client';
import { PdfViewerModal } from '../../components/PdfViewerModal';
import { downloadTextFile } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { getStoredPageSize, Table, type Column, type ColumnFilterValue, type SortDirection } from '../../components/ui/Table';
import type { Lang } from '../../i18n/translations';
import type { AssetActivityDTO, Company } from '../../types/api';

interface Props {
  lang: Lang;
  userId?: string;
  company?: Company;
  onNavigate: (path: string) => void;
}

export function AssetsSystemLogPage({ lang, userId, company, onNavigate }: Props) {
  const isAr = lang === 'ar';
  const [search, setSearch] = useState('');
  const [columnFilters, setColumnFilters] = useState<Record<string, ColumnFilterValue>>({});
  const [sortBy, setSortBy] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<SortDirection | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(() => getStoredPageSize('assets-system-log', userId));
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<AssetActivityDTO[]>([]);
  const [distinctActions, setDistinctActions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pdfOpen, setPdfOpen] = useState(false);

  const loadLog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const tagFilter = columnFilters.assetTag?.kind === 'text' ? columnFilters.assetTag.value : undefined;
      const actionFilter = columnFilters.action?.kind === 'select' ? columnFilters.action.value : undefined;
      const summaryFilter = columnFilters.summary?.kind === 'text' ? columnFilters.summary.value : undefined;
      const actorFilter = columnFilters.actorName?.kind === 'text' ? columnFilters.actorName.value : undefined;
      const dateFrom = columnFilters.createdAtUtc?.kind === 'date' ? columnFilters.createdAtUtc.from : undefined;
      const dateTo = columnFilters.createdAtUtc?.kind === 'date' ? columnFilters.createdAtUtc.to : undefined;

      const res = await api.listAssetSystemLog({
        q: search || undefined,
        action: actionFilter || undefined,
        assetTag: tagFilter || undefined,
        summary: summaryFilter || undefined,
        actorName: actorFilter || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        sortBy: sortBy || 'none',
        sortDir: sortDir || 'none',
        page,
        pageSize,
      });
      setItems(res.items);
      setTotal(res.total);
      if (Array.isArray(res.actions)) {
        setDistinctActions(res.actions);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load asset system log');
    } finally {
      setLoading(false);
    }
  }, [search, columnFilters, sortBy, sortDir, page, pageSize]);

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

  const columns: Column<AssetActivityDTO>[] = [
    {
      key: 'createdAtUtc',
      header: isAr ? 'التاريخ والوقت (UTC)' : 'Timestamp (UTC)',
      filterType: 'date',
      sortType: 'date',
      sortValue: (a) => a.createdAtUtc,
      render: (a) => <span style={{ whiteSpace: 'nowrap' }}>{a.createdAtUtc.slice(0, 19).replace('T', ' ')}</span>,
    },
    {
      key: 'assetTag',
      header: isAr ? 'الأصل' : 'Asset',
      filterType: 'text',
      sortValue: (a) => a.assetTag,
      render: (a) =>
        a.assetId && a.assetId !== 'bulk' ? (
          <button type="button" className={styles.linkBtn} onClick={() => onNavigate(`/assets/detail/${a.assetId}`)}>
            {a.assetTag}
          </button>
        ) : (
          <span>{a.assetTag}</span>
        ),
    },
    {
      key: 'action',
      header: isAr ? 'الإجراء' : 'Action',
      filterType: 'select',
      filterValue: (a) => a.action,
      sortValue: (a) => a.action,
      render: (a) => <code>{a.action}</code>,
    },
    {
      key: 'summary',
      header: isAr ? 'الملخص' : 'Summary',
      filterType: 'text',
      sortValue: (a) => a.summary,
      render: (a) => a.summary,
    },
    {
      key: 'actorName',
      header: isAr ? 'بواسطة' : 'Actor',
      filterType: 'text',
      sortValue: (a) => `${a.actorName} (${a.actorRole})`,
      render: (a) => `${a.actorName} (${a.actorRole})`,
    },
  ];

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

      {error && <div className={styles.errorBox}>{error}</div>}

      <Table
        tableId="assets-system-log"
        userId={userId}
        columns={columns}
        rows={items}
        rowKey={(a) => a.id}
        loading={loading}
        loadingText={isAr ? 'جارٍ التحميل...' : 'Loading log entries...'}
        emptyText={isAr ? 'لا توجد سجلات مطابقة.' : 'No log entries found.'}
        searchPlaceholder={isAr ? 'بحث بالرمز أو الإجراء أو الملخص أو المنفذ...' : 'Search tag, action, summary, actor...'}
        serverMode={{
          total,
          page,
          pageSize,
          sortBy,
          sortDir,
          search,
          columnFilters,
          selectOptionsByCol: { action: distinctActions },
          onStateChange: (next) => {
            setPage(next.page);
            setPageSize(next.pageSize);
            setSortBy(next.sortBy);
            setSortDir(next.sortDir);
            setSearch(next.search);
            setColumnFilters(next.columnFilters);
          },
        }}
      />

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
