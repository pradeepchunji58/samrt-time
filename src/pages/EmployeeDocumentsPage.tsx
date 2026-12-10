import { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, FileSearch } from 'lucide-react';
import { api } from '../api/client';
import {
  DocumentSplitPreviewPane,
  type PreviewableDocumentItem,
} from '../components/DocumentSplitPreviewPane';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type {
  EmployeeDTO,
  EmployeeDocumentOverviewItemDTO,
  Principal,
  WorkSite,
} from '../types/api';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  workSites: WorkSite[];
  onNavigate?: (path: string) => void;
  onOpenEmployeeInfo?: (employee: EmployeeDTO) => void;
}

export function EmployeeDocumentsPage({ lang, user, workSites, onNavigate, onOpenEmployeeInfo }: Props) {
  const t = translations[lang];
  const [items, setItems] = useState<EmployeeDocumentOverviewItemDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<'table' | 'tiles' | 'labels'>('table');
  const [search, setSearch] = useState('');
  const [selectedSiteIds, setSelectedSiteIds] = useState<string[]>([]);
  const [docTypeFilter, setDocTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [siteMenuOpen, setSiteMenuOpen] = useState(false);

  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);

  const canWrite = user.permissions.includes('*') || user.permissions.includes('employees:write');

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.employeeDocumentsOverview({
        workSiteIds: selectedSiteIds.length > 0 ? selectedSiteIds : undefined,
        docType: docTypeFilter || undefined,
        reviewStatus: statusFilter || undefined,
        q: search.trim() || undefined,
      });
      setItems(res.items || []);
      setSelectedDocId((prev) => {
        if (prev && res.items.some((x) => x.id === prev)) return prev;
        return res.items[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load employee documents');
    } finally {
      setLoading(false);
    }
  }, [selectedSiteIds, docTypeFilter, statusFilter, search]);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  const distinctDocTypes = useMemo(() => {
    const s = new Set<string>();
    for (const item of items) {
      if (item.docType) s.add(item.docType);
    }
    return Array.from(s).sort();
  }, [items]);

  const selectedItem = useMemo(
    () => items.find((i) => i.id === selectedDocId) ?? null,
    [items, selectedDocId],
  );

  const previewDoc: PreviewableDocumentItem | null = selectedItem
    ? {
        id: selectedItem.id,
        employeeId: selectedItem.employeeId,
        title: selectedItem.originalName,
        subtitle: `${selectedItem.employeeName} (${selectedItem.employeeCode || selectedItem.employeeId}) · ${selectedItem.workSiteName}`,
        docType: selectedItem.docType,
        mimeType: selectedItem.mimeType,
        sizeBytes: selectedItem.sizeBytes,
        uploadedAtUtc: selectedItem.uploadedAtUtc,
        reviewStatus: selectedItem.reviewStatus,
        reviewComment: selectedItem.reviewComment,
        url: selectedItem.url,
      }
    : null;

  async function handleReviewDecision(
    doc: PreviewableDocumentItem,
    decision: 'approve' | 'reject',
    comment?: string,
  ) {
    if (!doc.employeeId) return;
    setNotice(null);
    await api.reviewEmployeeDocument(doc.employeeId, doc.id, decision, comment);
    setNotice(
      decision === 'approve'
        ? `Document "${doc.title}" approved.`
        : `Document "${doc.title}" rejected.`,
    );
    await loadDocuments();
  }

  const labelPages = useMemo(() => {
    const pages: EmployeeDocumentOverviewItemDTO[][] = [];
    const pageSize = 40; // 4 x 10 grid
    for (let i = 0; i < items.length; i += pageSize) {
      pages.push(items.slice(i, i + pageSize));
    }
    return pages.length > 0 ? pages : [[]];
  }, [items]);

  const columns: Column<EmployeeDocumentOverviewItemDTO>[] = [
    {
      key: 'emp',
      header: t.employee,
      render: (r) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className={styles.iconActionBtn}
            title={lang === 'ar' ? 'عرض ملف الموظف' : 'View employee profile'}
            aria-label={lang === 'ar' ? 'عرض ملف الموظف' : 'View employee profile'}
            onClick={() => {
              if (onNavigate) {
                onNavigate(`/teams/employees/${encodeURIComponent(r.employeeId)}`);
              } else if (onOpenEmployeeInfo) {
                onOpenEmployeeInfo({
                  id: r.employeeId,
                  fullName: r.employeeName,
                  employeeCode: r.employeeCode,
                } as EmployeeDTO);
              }
            }}
          >
            <Eye size={15} aria-hidden="true" />
          </button>
          <div>
            <div style={{ fontWeight: 600 }}>{r.employeeName}</div>
            <div className={styles.moduleMeta}>
              {r.employeeCode || r.employeeId} · {r.workSiteName}
            </div>
          </div>
        </div>
      ),
    },
    {
      key: 'doc',
      header: 'Document',
      render: (r) => (
        <div>
          <div>{r.originalName}</div>
          <div className={styles.moduleMeta}>
            {r.docType} · {Math.max(1, Math.round(r.sizeBytes / 1024))} KB
          </div>
        </div>
      ),
    },
    {
      key: 'uploaded',
      header: 'Uploaded',
      render: (r) => <span className={styles.monoCell}>{r.uploadedAtUtc.slice(0, 10)}</span>,
    },
    {
      key: 'status',
      header: t.status,
      render: (r) => (
        <StatusText
          tone={
            r.reviewStatus === 'approved'
              ? 'success'
              : r.reviewStatus === 'rejected'
                ? 'danger'
                : 'warning'
          }
          label={r.reviewStatus}
        />
      ),
    },
    {
      key: 'act',
      header: t.actions,
      render: (r) => (
        <button
          type="button"
          className={`${styles.iconActionBtn} ${selectedDocId === r.id ? styles.iconActionBtnActive : ''}`}
          title={selectedDocId === r.id ? (lang === 'ar' ? 'محدد للمعاينة' : 'Selected for preview') : lang === 'ar' ? 'معاينة المستند' : 'Preview document'}
          aria-label={lang === 'ar' ? 'معاينة المستند' : 'Preview document'}
          onClick={() => setSelectedDocId(r.id)}
        >
          <FileSearch size={15} aria-hidden="true" />
        </button>
      ),
    },
  ];

  return (
    <Card
      title={t.uploadedDocumentsLabel || 'Employee Documents'}
      action={
        <div className={`${styles.actionRow} ${styles.noPrint}`}>
          <Tabs
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: 'table', label: 'Table' },
              { value: 'tiles', label: 'Tiles' },
              { value: 'labels', label: 'Labels (4×10)' },
            ]}
          />
        </div>
      }
    >
      {error && <div className={styles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
      {notice && <div className={styles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

      <div className={`${styles.toolbar} ${styles.noPrint}`}>
        <div className={styles.toolbarGroup}>
          <input
            type="search"
            className={styles.searchInput}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search employee, document name, type..."
          />

          <div className={styles.popoverAnchor}>
            <Button size="sm" variant="secondary" onClick={() => setSiteMenuOpen((v) => !v)}>
              {selectedSiteIds.length > 0 ? `Projects (${selectedSiteIds.length})` : 'Projects: All'}
            </Button>
            {siteMenuOpen && (
              <div className={styles.popoverPanel}>
                <div className={styles.popoverHeaderRow}>
                  <span>Filter by Project</span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setSelectedSiteIds([]);
                      setSiteMenuOpen(false);
                    }}
                  >
                    Clear
                  </Button>
                </div>
                {workSites.map((ws) => (
                  <label key={ws.id} className={styles.checkboxRow}>
                    <input
                      type="checkbox"
                      checked={selectedSiteIds.includes(ws.id)}
                      onChange={(e) =>
                        setSelectedSiteIds((prev) =>
                          e.target.checked ? [...prev, ws.id] : prev.filter((id) => id !== ws.id),
                        )
                      }
                    />
                    <span>{ws.name}</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <select
            className={styles.selectInput}
            aria-label="Filter by document type"
            value={docTypeFilter}
            onChange={(e) => setDocTypeFilter(e.target.value)}
          >
            <option value="">All Types</option>
            {distinctDocTypes.map((dt) => (
              <option key={dt} value={dt}>
                {dt}
              </option>
            ))}
          </select>

          <select
            className={styles.selectInput}
            aria-label="Filter by review status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">All Statuses</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </select>
        </div>

        <div className={styles.actionRow}>
          {viewMode === 'labels' && (
            <Button size="sm" onClick={() => window.print()}>
              Print 4×10 Labels
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => void loadDocuments()}>
            Refresh
          </Button>
        </div>
      </div>

      {viewMode === 'labels' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {labelPages.map((page, pageIdx) => (
            <div key={pageIdx} className={styles.labelsSheet}>
              {page.length === 0 ? (
                <div style={{ gridColumn: '1 / -1', padding: 16, textAlign: 'center' }}>
                  No employee-uploaded documents match the selected filters.
                </div>
              ) : (
                page.map((doc) => (
                  <div key={doc.id} className={styles.labelSticker}>
                    <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {doc.employeeCode || doc.employeeId} · {doc.employeeName}
                    </div>
                    <div style={{ fontSize: 10 }}>
                      {doc.docType} · {doc.workSiteName}
                    </div>
                    <div style={{ fontSize: 9, fontFamily: 'var(--font-mono)' }}>
                      {doc.originalName} ({doc.reviewStatus.toUpperCase()})
                    </div>
                  </div>
                ))
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className={styles.splitPreviewLayout}>
          <div>
            {viewMode === 'table' ? (
              <Table
                columns={columns}
                rows={items}
                rowKey={(r) => r.id}
                loading={loading}
                loadingText={t.loading}
                emptyText="No employee-uploaded documents found."
              />
            ) : (
              <div className={styles.tileGrid}>
                {items.length === 0 ? (
                  <div className={styles.moduleMeta}>No employee-uploaded documents found.</div>
                ) : (
                  items.map((doc) => (
                    <div
                      key={doc.id}
                      className={`${styles.tileCard} ${selectedDocId === doc.id ? styles.tileCardSelected : ''}`}
                      onClick={() => setSelectedDocId(doc.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') setSelectedDocId(doc.id);
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ fontWeight: 700, fontSize: 13 }}>{doc.originalName}</div>
                        <StatusText
                          tone={
                            doc.reviewStatus === 'approved'
                              ? 'success'
                              : doc.reviewStatus === 'rejected'
                                ? 'danger'
                                : 'warning'
                          }
                          label={doc.reviewStatus}
                        />
                      </div>
                      <div className={styles.moduleMeta}>
                        {doc.employeeName} ({doc.employeeCode || doc.employeeId})
                      </div>
                      <div className={styles.moduleMeta}>
                        {doc.workSiteName} · {doc.docType} · {Math.max(1, Math.round(doc.sizeBytes / 1024))} KB
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <DocumentSplitPreviewPane
            document={previewDoc}
            canReview={canWrite}
            onReviewDecision={handleReviewDecision}
          />
        </div>
      )}
    </Card>
  );
}
