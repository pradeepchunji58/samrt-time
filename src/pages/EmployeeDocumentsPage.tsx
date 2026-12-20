import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Eye, FileSearch, FolderSync } from 'lucide-react';
import { api } from '../api/client';
import {
  DocumentSplitPreviewPane,
  type PreviewableDocumentItem,
} from '../components/DocumentSplitPreviewPane';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { PageHeader, StatusChip } from '../components/ui';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type {
  EmployeeDTO,
  EmployeeDocumentOverviewItemDTO,
  Principal,
  UnassignedDriveFileRecord,
  UnassignedDriveSyncStateDTO,
  WorkSite,
} from '../types/api';
import { getInMemoryGoogleToken } from '../utils/googleDriveAuth';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  workSites: WorkSite[];
  onNavigate?: (path: string) => void;
  onOpenEmployeeInfo?: (employee: EmployeeDTO) => void;
}

const DOC_TYPE_OPTIONS = [
  'iqama',
  'passport',
  'national_id',
  'contract',
  'certificate',
  'medical',
  'driving_license',
  'other',
];

function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${Math.max(1, bytes || 0)} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function EmployeeDocumentsPage({ lang, user, workSites, onNavigate, onOpenEmployeeInfo }: Props) {
  const t = translations[lang];
  const [sectionTab, setSectionTab] = useState<'assigned' | 'unassigned'>('assigned');

  // Assigned documents state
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

  // Unassigned Google Drive files state (Task E6b)
  const [unassignedItems, setUnassignedItems] = useState<UnassignedDriveFileRecord[]>([]);
  const [syncState, setSyncState] = useState<UnassignedDriveSyncStateDTO | null>(null);
  const [unassignedLoading, setUnassignedLoading] = useState(false);
  const [syncingDrive, setSyncingDrive] = useState(false);
  const [employees, setEmployees] = useState<EmployeeDTO[]>([]);
  const [selectedUnassignedId, setSelectedUnassignedId] = useState<string | null>(null);
  const [assignEmployeeId, setAssignEmployeeId] = useState('');
  const [assignDocType, setAssignDocType] = useState('iqama');
  const [assignRenameInDrive, setAssignRenameInDrive] = useState(false);
  const [assigning, setAssigning] = useState(false);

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

  const loadUnassigned = useCallback(async () => {
    setUnassignedLoading(true);
    try {
      const [unRes, empRes] = await Promise.all([
        api.unassignedDriveDocuments(),
        api.employees().catch(() => ({ items: [] as EmployeeDTO[] })),
      ]);
      setUnassignedItems(unRes.items || []);
      setSyncState(unRes.syncState || null);
      setEmployees(empRes.items || []);
      setSelectedUnassignedId((prev) => {
        if (prev && (unRes.items || []).some((u) => u.driveFileId === prev || u.id === prev)) return prev;
        return unRes.items?.[0]?.driveFileId ?? null;
      });
      setAssignEmployeeId((prev) => {
        if (prev && (empRes.items || []).some((e) => e.id === prev || e.userId === prev)) return prev;
        return empRes.items?.[0]?.id ?? '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load unassigned Drive files');
    } finally {
      setUnassignedLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  useEffect(() => {
    void loadUnassigned();
  }, [loadUnassigned]);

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

  const selectedUnassigned = useMemo(
    () =>
      unassignedItems.find(
        (u) => u.driveFileId === selectedUnassignedId || u.id === selectedUnassignedId,
      ) ?? null,
    [unassignedItems, selectedUnassignedId],
  );

  const selectedAssignEmployee = useMemo(
    () => employees.find((e) => e.id === assignEmployeeId || e.userId === assignEmployeeId) ?? null,
    [employees, assignEmployeeId],
  );

  const autoRenamePreview = useMemo(() => {
    if (!selectedUnassigned || !selectedAssignEmployee) return '';
    const empSeg = (selectedAssignEmployee.employeeCode || selectedAssignEmployee.id).replace(/[^a-zA-Z0-9_-]/g, '_');
    const docSeg = (assignDocType || 'document').replace(/[^a-zA-Z0-9_-]/g, '_');
    const extMatch = /\.([a-zA-Z0-9]{1,10})$/.exec(selectedUnassigned.name);
    const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '';
    return `${empSeg}_${docSeg}${ext}`;
  }, [selectedUnassigned, selectedAssignEmployee, assignDocType]);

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

  async function handleSyncUnassignedNow() {
    setSyncingDrive(true);
    setError(null);
    setNotice(null);
    try {
      const memToken = getInMemoryGoogleToken()?.accessToken;
      const res = await api.syncUnassignedDriveDocuments(memToken);
      setUnassignedItems(res.items || []);
      setSyncState(res.syncState || null);
      setSelectedUnassignedId((prev) => {
        if (prev && (res.items || []).some((u) => u.driveFileId === prev || u.id === prev)) return prev;
        return res.items?.[0]?.driveFileId ?? null;
      });
      setNotice(
        `Sync complete: scanned ${res.scannedCount} file(s) inside the Google Drive folder; ${res.unassignedCount} unassigned file(s).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive folder sync failed');
    } finally {
      setSyncingDrive(false);
    }
  }

  async function handleAssignUnassigned(e: FormEvent) {
    e.preventDefault();
    if (!selectedUnassigned || !assignEmployeeId || !assignDocType.trim()) return;
    setAssigning(true);
    setError(null);
    setNotice(null);
    try {
      const memToken = getInMemoryGoogleToken()?.accessToken;
      const res = await api.assignUnassignedDriveDocument(
        selectedUnassigned.driveFileId,
        {
          employeeId: assignEmployeeId,
          docType: assignDocType.trim(),
          renameInDrive: assignRenameInDrive,
        },
        memToken,
      );
      setAssignRenameInDrive(false);
      setNotice(
        `Assigned "${selectedUnassigned.name}" to ${selectedAssignEmployee?.fullName || assignEmployeeId} (${assignDocType})${
          res.renamedInDrive ? ` and renamed in Google Drive to "${res.document.originalName}"` : ''
        }.`,
      );
      await Promise.all([loadUnassigned(), loadDocuments()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to assign Drive file');
    } finally {
      setAssigning(false);
    }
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
      sortValue: (r) => r.employeeName,
      filterType: 'text',
      filterValue: (r) => `${r.employeeName} ${r.employeeCode || r.employeeId} ${r.workSiteName}`,
      searchValue: (r) => `${r.employeeName} ${r.employeeCode || r.employeeId} ${r.workSiteName}`,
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
      sortValue: (r) => r.originalName,
      filterType: 'text',
      filterValue: (r) => `${r.originalName} ${r.docType}`,
      searchValue: (r) => `${r.originalName} ${r.docType}`,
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
      sortType: 'date',
      sortValue: (r) => r.uploadedAtUtc,
      filterType: 'date',
      filterValue: (r) => r.uploadedAtUtc,
      render: (r) => <span className={styles.monoCell}>{r.uploadedAtUtc.slice(0, 10)}</span>,
    },
    {
      key: 'status',
      header: t.status,
      sortValue: (r) => r.reviewStatus,
      filterType: 'select',
      filterValue: (r) => r.reviewStatus,
      render: (r) => (
        <StatusChip
          tone={
            r.reviewStatus === 'approved'
              ? 'green'
              : r.reviewStatus === 'rejected'
                ? 'red'
                : 'peach'
          }
          label={r.reviewStatus}
        />
      ),
    },
    {
      key: 'act',
      header: t.actions,
      sortable: false,
      filterType: 'none',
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

  const unassignedColumns: Column<UnassignedDriveFileRecord>[] = [
    {
      key: 'name',
      header: 'Drive File',
      sortValue: (r) => r.name,
      filterType: 'text',
      filterValue: (r) => `${r.name} ${r.folderPath || ''}`,
      searchValue: (r) => `${r.name} ${r.folderPath || ''}`,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.name}</div>
          <div className={styles.moduleMeta}>
            {r.folderPath ? `Folder: ${r.folderPath} · ` : ''}
            {formatFileSize(r.sizeBytes)}
          </div>
        </div>
      ),
    },
    {
      key: 'modified',
      header: 'Modified / Discovered',
      sortType: 'date',
      sortValue: (r) => r.modifiedAtUtc || r.discoveredAtUtc || '',
      filterType: 'date',
      filterValue: (r) => r.modifiedAtUtc || r.discoveredAtUtc || '',
      render: (r) => (
        <span className={styles.monoCell}>
          {(r.modifiedAtUtc || r.discoveredAtUtc || '').slice(0, 16).replace('T', ' ')}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (r) => (
        <div className={styles.actionRow}>
          <Button
            type="button"
            size="sm"
            variant={selectedUnassignedId === r.driveFileId ? 'primary' : 'secondary'}
            onClick={() => {
              setSelectedUnassignedId(r.driveFileId);
              setAssignRenameInDrive(false);
            }}
          >
            {selectedUnassignedId === r.driveFileId ? 'Selected' : 'Select'}
          </Button>
          {r.webViewLink && (
            <a
              href={r.webViewLink}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.vaultScopeTag}
              style={{ textDecoration: 'none' }}
            >
              Drive ↗
            </a>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className={styles.pageStack}>
      <PageHeader
        title={t.uploadedDocumentsLabel || (lang === 'ar' ? 'مستندات الموظفين' : 'Employee Documents')}
        subtitle={
          lang === 'ar'
            ? `${items.length} مستند مرتبط · ${unassignedItems.length} غير مرتبط`
            : `${items.length} assigned · ${unassignedItems.length} unassigned Drive files`
        }
      />

      <Card
        title={sectionTab === 'assigned' ? (lang === 'ar' ? 'المستندات المرتبطة' : 'Assigned Documents') : (lang === 'ar' ? 'ملفات Drive غير المرتبطة' : 'Unassigned Drive Files')}
        action={
          <div className={`${styles.actionRow} ${styles.noPrint}`}>
            <Tabs
              value={sectionTab}
              onChange={(val) => {
                setSectionTab(val);
                setError(null);
              }}
              options={[
                { value: 'assigned', label: lang === 'ar' ? 'مرتبطة' : 'Assigned', count: items.length },
                { value: 'unassigned', label: lang === 'ar' ? 'غير مرتبطة' : 'Unassigned', count: unassignedItems.length },
              ]}
            />
            {sectionTab === 'assigned' && (
              <Tabs
                value={viewMode}
                onChange={setViewMode}
                options={[
                  { value: 'table', label: 'Table' },
                  { value: 'tiles', label: 'Tiles' },
                  { value: 'labels', label: 'Labels (4×10)' },
                ]}
              />
            )}
          </div>
        }
      >
        {error && <div className={`${styles.errorBox} ${styles.spacedNotice}`}>{error}</div>}
        {notice && <div className={`${styles.successBox} ${styles.spacedNotice}`}>{notice}</div>}

      {sectionTab === 'unassigned' ? (
        <div className={styles.vaultStack}>
          <div className={styles.vaultCompanyBanner}>
            <div>
              <div style={{ fontWeight: 600, fontSize: 13 }}>
                Personal Google Drive Folder Sync{' '}
                {syncState?.accessMode === 'full_folder_access'
                  ? '(Full access to chosen folder)'
                  : syncState?.configured
                    ? '(App files only)'
                    : ''}
              </div>
              <div className={styles.moduleMeta}>
                {syncState?.configured ? (
                  <>
                    Folder: <strong>{syncState.rootFolderName || syncState.rootFolderId}</strong>
                    {syncState.connectedEmail ? ` · Account: ${syncState.connectedEmail}` : ''}
                    {syncState.lastSyncedAtUtc
                      ? ` · Last synced: ${new Date(syncState.lastSyncedAtUtc).toLocaleString()}`
                      : ' · Not synced yet'}
                    {` · Scheduled every ${syncState.syncIntervalMinutes} min`}
                  </>
                ) : (
                  'Configure Personal Google Drive (OAuth) in Settings > Document Vault to scan files added directly in Drive.'
                )}
              </div>
            </div>

            <div className={styles.actionRow}>
              {syncState?.folderUrl && (
                <a
                  href={syncState.folderUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={styles.vaultScopeTag}
                  style={{ textDecoration: 'none', height: 34 }}
                >
                  Open folder in Drive ↗
                </a>
              )}
              {canWrite && (
                <Button
                  type="button"
                  size="sm"
                  disabled={syncingDrive || !syncState?.configured || Boolean(syncState?.requiresReconnect)}
                  onClick={() => void handleSyncUnassignedNow()}
                >
                  <FolderSync size={15} aria-hidden="true" style={{ marginInlineEnd: 6 }} />
                  {syncingDrive ? 'Syncing...' : 'Sync now'}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={unassignedLoading}
                onClick={() => void loadUnassigned()}
              >
                Refresh
              </Button>
            </div>
          </div>

          {syncState?.requiresReconnect && (
            <div className={styles.vaultSwitchNotice}>
              Google Drive authorization requires reconnecting before syncing. Open{' '}
              <strong>Settings &gt; Document Vault</strong> and click <strong>Reconnect with Google</strong>.
            </div>
          )}

          <div className={styles.splitPreviewLayout}>
            <div>
              <Table
                tableId="unassigned-drive-files"
                userId={user.userId}
                columns={unassignedColumns}
                rows={unassignedItems}
                rowKey={(r) => r.driveFileId}
                loading={unassignedLoading}
                loadingText={t.loading}
                emptyText="No unassigned Google Drive files found inside the chosen root folder."
              />
            </div>

            <div className={styles.unassignedAssignPanel}>
              <div className={styles.sectionHeading}>Assign to Employee</div>
              {selectedUnassigned ? (
                <form className={styles.modalForm} onSubmit={(e) => void handleAssignUnassigned(e)}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{selectedUnassigned.name}</div>
                    <div className={styles.moduleMeta}>
                      {selectedUnassigned.folderPath ? `${selectedUnassigned.folderPath} · ` : ''}
                      {formatFileSize(selectedUnassigned.sizeBytes)} · Drive ID:{' '}
                      <span className={styles.monoCell}>{selectedUnassigned.driveFileId}</span>
                    </div>
                  </div>

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                    <span>Employee</span>
                    <select
                      className={styles.selectInput}
                      value={assignEmployeeId}
                      onChange={(e) => setAssignEmployeeId(e.target.value)}
                      required
                    >
                      <option value="">Select employee...</option>
                      {employees.map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {emp.fullName} ({emp.employeeCode || emp.id})
                        </option>
                      ))}
                    </select>
                  </label>

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                    <span>Document Type</span>
                    <select
                      className={styles.selectInput}
                      value={assignDocType}
                      onChange={(e) => setAssignDocType(e.target.value)}
                      required
                    >
                      {DOC_TYPE_OPTIONS.map((dt) => (
                        <option key={dt} value={dt}>
                          {dt}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className={styles.checkboxRow}>
                    <input
                      type="checkbox"
                      checked={assignRenameInDrive}
                      onChange={(e) => setAssignRenameInDrive(e.target.checked)}
                    />
                    <span>
                      Also rename file in Google Drive after assignment to{' '}
                      <span className={styles.monoCell}>{autoRenamePreview || 'employeeCode_docType'}</span>
                    </span>
                  </label>

                  {assignRenameInDrive && (
                    <div className={styles.vaultSwitchNotice}>
                      This will rename the file inside your Google Drive folder immediately after assignment.
                    </div>
                  )}

                  <div className={styles.actionRow}>
                    <Button type="submit" disabled={assigning || !canWrite || !assignEmployeeId}>
                      {assigning ? 'Assigning...' : 'Assign Document'}
                    </Button>
                  </div>
                </form>
              ) : (
                <div className={styles.moduleMeta}>
                  Select a file discovered in the synced Google Drive folder to assign it to an employee and document type.
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className={`${styles.toolbar} ${styles.noPrint}`}>
            <div className={styles.toolbarGroup}>
              {viewMode !== 'table' && (
                <input
                  type="search"
                  className={styles.searchInput}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search employee, document name, type..."
                />
              )}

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
                    tableId="employee-documents"
                    userId={user.userId}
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
        </>
      )}
      </Card>
    </div>
  );
}
