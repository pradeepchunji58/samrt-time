import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Camera, CheckCircle2, Download, FileText, Printer, RefreshCw, RotateCcw, XCircle } from 'lucide-react';
import { api } from '../../api/client';
import { PdfViewerModal } from '../../components/PdfViewerModal';
import { CameraQrScannerModal } from '../../components/assets/CameraQrScannerModal';
import { ReportPrintModal } from '../../components/assets/ReportPrintModal';
import { assetBadgeStyle, downloadTextFile, formatDateShort } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { Table, type Column } from '../../components/ui/Table';
import { Tabs } from '../../components/ui/Tabs';
import type { Lang } from '../../i18n/translations';
import type {
  AssetAuditCycleDTO,
  AssetAuditEntryDTO,
  AssetDTO,
  Company,
  Principal,
  ProjectLocationDTO,
  WorkSite,
} from '../../types/api';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
}

export function AssetsAuditPage({ lang, user, company, workSites }: Props) {
  const isAr = lang === 'ar';
  const [tab, setTab] = useState<'full' | 'physical' | 'pending' | 'missing_bills'>('full');
  const [cycleId, setCycleId] = useState('');
  const [cycle, setCycle] = useState<AssetAuditCycleDTO | null>(null);
  const [cycles, setCycles] = useState<AssetAuditCycleDTO[]>([]);
  const [stats, setStats] = useState({ total: 0, verified: 0, notFound: 0, pending: 0, missingBills: 0, progressPct: 0 });
  const [items, setItems] = useState<AssetAuditEntryDTO[]>([]);
  const [locations, setLocations] = useState<ProjectLocationDTO[]>([]);

  const [projectFilter, setProjectFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [q, setQ] = useState('');

  // Scanners
  const [usbScanInput, setUsbScanInput] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [scannedAsset, setScannedAsset] = useState<Partial<AssetDTO> & { id: string; tag: string } | null>(null);
  const [scannedMethod, setScannedMethod] = useState<'usb_scanner' | 'camera_qr' | 'manual'>('usb_scanner');
  const [verifyTarget, setVerifyTarget] = useState<{ assetId: string; tag: string; condition: string } | null>(null);
  const [verifyCondition, setVerifyCondition] = useState('Good');
  const [verifyNote, setVerifyNote] = useState('');

  // Cycle Reset Modal
  const [resetOpen, setResetOpen] = useState(false);
  const [resetName, setResetName] = useState('');
  const [resetCadence, setResetCadence] = useState<'1_month' | '3_months' | 'custom'>('1_month');
  const [resetStart, setResetStart] = useState(new Date().toISOString().slice(0, 10));
  const [resetEnd, setResetEnd] = useState('');

  const [printOpen, setPrintOpen] = useState(false);
  const [pdfOpen, setPdfOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canAudit = user.permissions.includes('*') || user.permissions.includes('assets:audit');

  useEffect(() => {
    api
      .listProjectLocations()
      .then((res) => setLocations(res.items))
      .catch(() => undefined);
  }, [company?.id]);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listAuditEntries({
        cycleId: cycleId || undefined,
        tab,
        projectId: projectFilter || undefined,
        locationId: locationFilter || undefined,
        q: q || undefined,
      });
      setCycle(res.cycle);
      setCycles(res.cycles);
      setStats(res.stats);
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load physical audit');
    } finally {
      setLoading(false);
    }
  }, [cycleId, tab, projectFilter, locationFilter, q]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit, company?.id]);

  async function handleLookupCode(code: string, method: 'usb_scanner' | 'camera_qr') {
    const clean = code.trim();
    if (!clean) return;
    setError(null);
    try {
      const res = await api.scanAuditCode(clean);
      setScannedAsset(res.asset);
      setScannedMethod(method);
      setVerifyCondition(res.asset.condition || 'Good');
      setVerifyNote('');
      setUsbScanInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Asset code not found');
    }
  }

  async function handleMark(assetId: string, status: 'verified' | 'not_found', method: 'usb_scanner' | 'camera_qr' | 'manual', condition?: string, note?: string) {
    setBusy(true);
    setError(null);
    try {
      await api.markAuditEntry(assetId, {
        status,
        scanMethod: method,
        verifiedCondition: condition,
        note,
      });
      setScannedAsset(null);
      setVerifyTarget(null);
      setVerifyNote('');
      setNotice(status === 'verified' ? (isAr ? 'تم تأكيد الجرد بنجاح.' : 'Asset marked verified.') : 'Asset marked Not Found.');
      await loadAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audit update failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleResetCycle(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.resetAuditCycle({
        name: resetName.trim() || undefined,
        cadence: resetCadence,
        startDate: resetStart || undefined,
        endDate: resetCadence === 'custom' && resetEnd ? resetEnd : undefined,
      });
      setResetOpen(false);
      setCycleId(res.activeCycle.id);
      setNotice(
        isAr
          ? `تمت أرشفة الدورة السابقة وبدء دورة جرد جديدة: ${res.activeCycle.name}`
          : `Archived previous cycle and started "${res.activeCycle.name}".`,
      );
      await loadAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset audit cycle');
    } finally {
      setBusy(false);
    }
  }

  async function handleExportCsv() {
    try {
      const csv = await api.downloadAuditCsv(cycle?.id);
      downloadTextFile(`physical-audit-${cycle?.startDate || 'cycle'}.csv`, csv);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV export failed');
    }
  }

  const filterLocs = locations.filter((l) => !projectFilter || l.projectId === projectFilter);
  const isArchivedView = cycle?.status === 'archived';

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>{isAr ? 'الجرد الفعلي للأصول' : 'Physical Audit'}</div>
          <div className={styles.pageSubtitle}>
            {cycle
              ? `${cycle.name} (${formatDateShort(cycle.startDate)} → ${formatDateShort(cycle.endDate)}) · ${cycle.status.toUpperCase()}`
              : ''}
          </div>
        </div>
        <div className={styles.actionsRow}>
          <Button size="sm" variant="secondary" onClick={() => void loadAudit()}>
            <RefreshCw size={14} /> {isAr ? 'تحديث' : 'Refresh'}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void handleExportCsv()}>
            <Download size={14} /> CSV
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setPdfOpen(true)}>
            <FileText size={14} /> PDF
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setPrintOpen(true)}>
            <Printer size={14} /> {isAr ? 'طباعة A4' : 'Print A4'}
          </Button>
          {canAudit && (
            <Button size="sm" onClick={() => setResetOpen(true)}>
              <RotateCcw size={14} /> {isAr ? 'بدء دورة جرد جديدة' : 'Reset Audit Cycle'}
            </Button>
          )}
        </div>
      </div>

      {/* Progress & Stats */}
      <Card title={isAr ? 'تقدم دورة الجرد' : 'Verification Progress'}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
            <strong>
              {stats.progressPct}% {isAr ? 'مكتمل' : 'Completed'} ({stats.verified} / {stats.total})
            </strong>
            <div className={styles.actionsRow}>
              <span className={styles.statusBadge} style={assetBadgeStyle('emerald')}>Verified: {stats.verified}</span>
              <span className={styles.statusBadge} style={assetBadgeStyle('red')}>Not Found: {stats.notFound}</span>
              <span className={styles.statusBadge} style={assetBadgeStyle('amber')}>Pending: {stats.pending}</span>
              <span className={styles.statusBadge} style={assetBadgeStyle('orange')}>Missing Bills: {stats.missingBills}</span>
            </div>
          </div>
          <div className={styles.progressTrack}>
            <div className={styles.progressFill} style={{ width: `${stats.progressPct}%` }} />
          </div>
        </div>
      </Card>

      {/* USB + Camera Scanner Bar */}
      {canAudit && !isArchivedView && (
        <div className={styles.filterBar}>
          <form
            style={{ display: 'flex', gap: 'var(--space-2)', flex: '1 1 320px', alignItems: 'flex-end' }}
            onSubmit={(e) => {
              e.preventDefault();
              void handleLookupCode(usbScanInput, 'usb_scanner');
            }}
          >
            <div style={{ flex: 1 }}>
              <TextField
                id="audit-usb-scan"
                label={isAr ? 'مسح USB / باركود / رمز QR (اضغط Enter)' : 'USB Barcode / QR Scanner Input (press Enter)'}
                value={usbScanInput}
                onChange={(e) => setUsbScanInput(e.target.value)}
                placeholder="AST-..., serial #, or QR token URL..."
              />
            </div>
            <Button type="submit">{isAr ? 'بحث' : 'Lookup'}</Button>
          </form>
          <Button variant="secondary" onClick={() => setCameraOpen(true)}>
            <Camera size={15} /> {isAr ? 'مسح بكاميرا الهاتف' : 'Camera QR Scan'}
          </Button>
        </div>
      )}

      {/* Scanned Asset Instant Verification Card */}
      {scannedAsset && (
        <Card
          title={`${isAr ? 'تم التعرف على الأصل:' : 'Scanned Asset:'} ${scannedAsset.tag}`}
          action={
            <Button size="sm" variant="secondary" onClick={() => setScannedAsset(null)}>
              Close
            </Button>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            <div>
              <strong>{scannedAsset.description}</strong> · {scannedAsset.serialNumber || 'No Serial'} ·{' '}
              {scannedAsset.projectName || ''}
            </div>
            <div className={styles.grid2}>
              <SelectField id="scan-cond" label="Verified Condition" value={verifyCondition} onChange={(e) => setVerifyCondition(e.target.value)}>
                <option value="Good">Good</option>
                <option value="Fair">Fair</option>
                <option value="Poor">Poor</option>
              </SelectField>
              <TextField id="scan-note" label="Audit Note" value={verifyNote} onChange={(e) => setVerifyNote(e.target.value)} />
            </div>
            <div className={styles.actionsRow}>
              <Button
                disabled={busy}
                onClick={() => void handleMark(scannedAsset.id, 'verified', scannedMethod, verifyCondition, verifyNote)}
              >
                {isAr ? 'تأكيد الجرد (Verified)' : 'Mark Verified'}
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => void handleMark(scannedAsset.id, 'not_found', scannedMethod, verifyCondition, verifyNote)}
              >
                {isAr ? 'غير موجود (Not Found)' : 'Mark Not Found'}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Filters & Cycle Switcher */}
      <div className={styles.filterBar}>
        <SelectField id="audit-cycle" label={isAr ? 'دورة الجرد' : 'Audit Cycle'} value={cycle?.id || cycleId} onChange={(e) => setCycleId(e.target.value)}>
          {cycles.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.status})
            </option>
          ))}
        </SelectField>
        <SelectField
          id="audit-proj"
          label={isAr ? 'المشروع' : 'Project'}
          value={projectFilter}
          onChange={(e) => {
            setProjectFilter(e.target.value);
            setLocationFilter('');
          }}
        >
          <option value="">{isAr ? 'كل المشاريع' : 'All Projects'}</option>
          {workSites.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.name}
            </option>
          ))}
        </SelectField>
        <SelectField id="audit-loc" label={isAr ? 'الموقع' : 'Location'} value={locationFilter} onChange={(e) => setLocationFilter(e.target.value)}>
          <option value="">{isAr ? 'كل المواقع' : 'All Locations'}</option>
          {filterLocs.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectField>
        <div style={{ flex: '1 1 200px' }}>
          <TextField id="audit-q" label={isAr ? 'بحث' : 'Search'} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tag, description, serial..." />
        </div>
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}
      {notice && <div className={styles.successBox}>{notice}</div>}

      <Tabs
        value={tab}
        onChange={(v) => setTab(v as typeof tab)}
        options={[
          { value: 'full', label: `${isAr ? 'الأسطول الكامل' : 'Full Fleet'} (${stats.total})` },
          { value: 'physical', label: `${isAr ? 'تم جردها / مفقودة' : 'Physical Verification'} (${stats.verified + stats.notFound})` },
          { value: 'pending', label: `${isAr ? 'قيد الانتظار' : 'Pending Verification'} (${stats.pending})` },
          { value: 'missing_bills', label: `${isAr ? 'فواتير مفقودة' : 'Missing Bills'} (${stats.missingBills})` },
        ]}
      />

      <Table
        tableId="assets-audit-entries"
        userId={user.userId}
        columns={(() => {
          const cols: Column<AssetAuditEntryDTO>[] = [
            {
              key: 'assetTag',
              header: 'Tag',
              filterType: 'text',
              sortValue: (item) => item.assetTag,
              render: (item) => <strong>{item.assetTag}</strong>,
            },
            {
              key: 'description',
              header: 'Description & Serial',
              filterType: 'text',
              sortValue: (item) => `${item.description || ''} ${item.serialNumber || ''}`,
              render: (item) => (
                <div>
                  <div>{item.description}</div>
                  <div className={styles.mutedText}>{item.serialNumber || '—'}</div>
                </div>
              ),
            },
            {
              key: 'projectName',
              header: 'Project / Location',
              filterType: 'select',
              filterValue: (item) => item.projectName || '',
              sortValue: (item) => `${item.projectName || ''} ${item.locationName || ''}`,
              render: (item) => (
                <span>
                  {item.projectName || '—'}
                  {item.locationName ? ` · ${item.locationName}` : ''}
                </span>
              ),
            },
            {
              key: 'custodianName',
              header: 'Custodian',
              filterType: 'text',
              sortValue: (item) => item.custodianName || '',
              render: (item) => item.custodianName || '—',
            },
            {
              key: 'status',
              header: 'Verification Status',
              filterType: 'select',
              filterValue: (item) => item.status,
              sortValue: (item) => item.status,
              render: (item) => (
                <div>
                  <span
                    className={styles.statusBadge}
                    style={assetBadgeStyle(item.status === 'verified' ? 'emerald' : item.status === 'not_found' ? 'red' : 'amber')}
                  >
                    {item.status}
                  </span>
                  {item.verifiedCondition && <div className={styles.mutedText}>Cond: {item.verifiedCondition}</div>}
                </div>
              ),
            },
            {
              key: 'checkedAtUtc',
              header: 'Method / Checked By',
              filterType: 'date',
              sortType: 'date',
              sortValue: (item) => item.checkedAtUtc || '',
              render: (item) => (
                <div>
                  <div>{item.checkedByName || '—'}</div>
                  {item.checkedAtUtc && (
                    <div className={styles.mutedText}>
                      {item.scanMethod} · {formatDateShort(item.checkedAtUtc)}
                    </div>
                  )}
                </div>
              ),
            },
          ];
          if (canAudit && !isArchivedView) {
            cols.push({
              key: 'actions',
              header: 'Actions',
              sortable: false,
              filterType: 'none',
              render: (item) => (
                <div className={styles.iconActionGroup}>
                  <button
                    type="button"
                    className={`${styles.iconActionBtn} ${styles.iconActionBtnSuccess}`}
                    title={isAr ? 'تحقق من الأصل' : 'Verify Asset'}
                    aria-label={isAr ? `تحقق من ${item.assetTag}` : `Verify ${item.assetTag}`}
                    onClick={() => {
                      setVerifyTarget({ assetId: item.assetId, tag: item.assetTag, condition: item.condition || 'Good' });
                      setVerifyCondition(item.condition || 'Good');
                      setVerifyNote(item.note || '');
                    }}
                  >
                    <CheckCircle2 size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={`${styles.iconActionBtn} ${styles.iconActionBtnDanger}`}
                    disabled={busy}
                    title={isAr ? 'غير موجود' : 'Mark Not Found'}
                    aria-label={isAr ? `تعيين ${item.assetTag} غير موجود` : `Mark ${item.assetTag} Not Found`}
                    onClick={() => void handleMark(item.assetId, 'not_found', 'manual', item.condition)}
                  >
                    <XCircle size={15} aria-hidden="true" />
                  </button>
                </div>
              ),
            });
          }
          return cols;
        })()}
        rows={items}
        rowKey={(item) => item.id}
        loading={loading}
        loadingText={isAr ? 'جارٍ التحميل...' : 'Loading audit entries...'}
        emptyText={isAr ? 'لا توجد عناصر.' : 'No entries in this view.'}
        searchPlaceholder="Search tag, description, serial, custodian..."
      />

      {/* Manual Verify Modal */}
      <Modal
        open={Boolean(verifyTarget)}
        onClose={() => setVerifyTarget(null)}
        title={verifyTarget ? `Verify Asset · ${verifyTarget.tag}` : ''}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <SelectField id="mv-cond" label="Observed Condition" value={verifyCondition} onChange={(e) => setVerifyCondition(e.target.value)}>
            <option value="Good">Good</option>
            <option value="Fair">Fair</option>
            <option value="Poor">Poor</option>
          </SelectField>
          <TextAreaField id="mv-note" label="Note" value={verifyNote} onChange={(e) => setVerifyNote(e.target.value)} />
          <div className={styles.formActions}>
            <Button variant="secondary" onClick={() => setVerifyTarget(null)}>Cancel</Button>
            <Button
              disabled={busy || !verifyTarget}
              onClick={() => verifyTarget && void handleMark(verifyTarget.assetId, 'verified', 'manual', verifyCondition, verifyNote)}
            >
              Mark Verified
            </Button>
          </div>
        </div>
      </Modal>

      {/* Reset Audit Cycle Modal */}
      <Modal open={resetOpen} onClose={() => setResetOpen(false)} title={isAr ? 'بدء دورة جرد جديدة' : 'Reset Audit Cycle'}>
        <form onSubmit={handleResetCycle} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <p className={styles.mutedText} style={{ margin: 0 }}>
            {isAr
              ? 'سيتم أرشفة الدورة الحالية مع كامل نتائجها وتصفير جميع الأصول إلى قيد الانتظار للدورة الجديدة.'
              : 'Archives the current cycle snapshot and starts a fresh Pending checklist across all active assets.'}
          </p>
          <TextField id="rc-name" label="New Cycle Name (optional)" value={resetName} onChange={(e) => setResetName(e.target.value)} placeholder="Audit Cycle Q1" />
          <SelectField id="rc-cadence" label="Cadence" value={resetCadence} onChange={(e) => setResetCadence(e.target.value as '1_month' | '3_months' | 'custom')}>
            <option value="1_month">1 Month</option>
            <option value="3_months">3 Months (Quarterly)</option>
            <option value="custom">Custom End Date</option>
          </SelectField>
          <TextField id="rc-start" type="date" label="Start Date" value={resetStart} onChange={(e) => setResetStart(e.target.value)} />
          {resetCadence === 'custom' && (
            <TextField id="rc-end" type="date" label="End Date" value={resetEnd} onChange={(e) => setResetEnd(e.target.value)} required />
          )}
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setResetOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>Archive Current & Start New Cycle</Button>
          </div>
        </form>
      </Modal>

      <CameraQrScannerModal
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onDetected={(code) => void handleLookupCode(code, 'camera_qr')}
        lang={lang}
      />

      <ReportPrintModal
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title={isAr ? `تقرير الجرد الفعلي — ${cycle?.name || ''}` : `Physical Audit Report — ${cycle?.name || ''}`}
        filterSummary={`Verified: ${stats.verified}/${stats.total} (${stats.progressPct}%) · Pending: ${stats.pending} · Not Found: ${stats.notFound}`}
        companyName={company?.name || 'Workspace'}
        companyLogoUrl={company?.logoUrl || undefined}
        printedBy={user.fullName}
        lang={lang}
      >
        <table className={styles.printDocTable}>
          <thead>
            <tr>
              <th>Tag</th>
              <th>Description</th>
              <th>Serial</th>
              <th>Project</th>
              <th>Custodian</th>
              <th>Audit Status</th>
              <th>Checked By</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>{item.assetTag}</td>
                <td>{item.description}</td>
                <td>{item.serialNumber || '—'}</td>
                <td>{item.projectName || '—'}</td>
                <td>{item.custodianName || '—'}</td>
                <td>{item.status}</td>
                <td>{item.checkedByName || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ReportPrintModal>

      <PdfViewerModal
        open={pdfOpen}
        onClose={() => setPdfOpen(false)}
        title={isAr ? 'تقرير الجرد الفعلي (PDF)' : `Physical Audit Report — ${cycle?.name || ''}`}
        pdfPath={pdfOpen ? api.auditReportPdfPath({ cycleId: cycle?.id, orientation: 'landscape' }) : null}
        filename={`physical-audit-${cycle?.startDate || 'report'}.pdf`}
      />
    </div>
  );
}
