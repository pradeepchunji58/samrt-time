import { useCallback, useEffect, useState } from 'react';
import { Download, FileText, Printer, RefreshCw } from 'lucide-react';
import { api } from '../../api/client';
import { PdfViewerModal } from '../../components/PdfViewerModal';
import { ReportPrintModal } from '../../components/assets/ReportPrintModal';
import { assetBadgeStyle, downloadTextFile, formatDateShort, formatMoney, warrantyLabel } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { SelectField } from '../../components/ui/Input';
import { Tabs } from '../../components/ui/Tabs';
import type { Lang } from '../../i18n/translations';
import type { AssetValuationReportDTO, Company, Principal, ProjectLocationDTO, WorkSite } from '../../types/api';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
  onNavigate: (path: string) => void;
}

export function AssetsValuationReportPage({ lang, user, company, workSites, onNavigate }: Props) {
  const isAr = lang === 'ar';
  const [tab, setTab] = useState<'project_values' | 'employee_custody' | 'contractor_assets' | 'warranty' | 'missing_docs'>('project_values');
  const [projectId, setProjectId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [warrantyDays, setWarrantyDays] = useState<number>(30);
  const [locations, setLocations] = useState<ProjectLocationDTO[]>([]);
  const [report, setReport] = useState<AssetValuationReportDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [pdfOpen, setPdfOpen] = useState(false);

  useEffect(() => {
    api.listProjectLocations().then((res) => setLocations(res.items)).catch(() => undefined);
  }, [company?.id]);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getValuationReport({
        projectId: projectId || undefined,
        locationId: locationId || undefined,
        warrantyDays,
      });
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load valuation report');
    } finally {
      setLoading(false);
    }
  }, [projectId, locationId, warrantyDays]);

  useEffect(() => {
    void loadReport();
  }, [loadReport, company?.id]);

  async function handleExportCsv() {
    try {
      const csv = await api.downloadValuationCsv({
        tab,
        projectId: projectId || undefined,
        locationId: locationId || undefined,
        warrantyDays,
      });
      downloadTextFile(`asset-valuation-${tab}-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV export failed');
    }
  }

  const filterLocs = locations.filter((l) => !projectId || l.projectId === projectId);

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>{isAr ? 'تقرير التقييم وتحليل الأنظمة الفرعية' : 'Valuation Report'}</div>
          <div className={styles.pageSubtitle}>
            {isAr ? 'تقييم الأصول وتحليل الأنظمة الفرعية والضمان والمقاولين' : 'Asset valuation and sub-system analysis'}
          </div>
        </div>
        <div className={styles.actionsRow}>
          <Button size="sm" variant="secondary" onClick={() => void loadReport()}>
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
        </div>
      </div>

      <div className={styles.filterBar}>
        <SelectField
          id="val-proj"
          label={isAr ? 'المشروع' : 'Project'}
          value={projectId}
          onChange={(e) => {
            setProjectId(e.target.value);
            setLocationId('');
          }}
        >
          <option value="">{isAr ? 'كل المشاريع' : 'All Projects'}</option>
          {workSites.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.name}
            </option>
          ))}
        </SelectField>
        <SelectField id="val-loc" label={isAr ? 'الموقع' : 'Location'} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
          <option value="">{isAr ? 'كل المواقع' : 'All Locations'}</option>
          {filterLocs.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="val-w-days"
          label={isAr ? 'نافذة انتهاء الضمان' : 'Warranty Window'}
          value={String(warrantyDays)}
          onChange={(e) => setWarrantyDays(Number(e.target.value))}
        >
          <option value="30">Within 30 Days (incl. expired)</option>
          <option value="60">Within 60 Days (incl. expired)</option>
          <option value="90">Within 90 Days (incl. expired)</option>
        </SelectField>
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}

      <Tabs
        value={tab}
        onChange={(v) => setTab(v as typeof tab)}
        options={[
          { value: 'project_values', label: isAr ? 'قيم المشاريع' : 'Project Values' },
          { value: 'employee_custody', label: isAr ? 'عهدة الموظفين' : 'Employee Custody' },
          { value: 'contractor_assets', label: isAr ? 'أصول المقاولين' : 'Contractor Assets' },
          { value: 'warranty', label: isAr ? 'انتهاء الضمان' : 'Warranty Expiry' },
          { value: 'missing_docs', label: isAr ? 'الفواتير ومراجع أوراكل المفقودة' : 'Missing Bill & Oracle' },
        ]}
      />

      {loading && !report ? (
        <div className={styles.mutedText}>Loading report...</div>
      ) : (
        report && (
          <div className={styles.tableWrap}>
            {tab === 'project_values' && (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Project</th>
                    <th>Total Assets</th>
                    <th>Movable</th>
                    <th>Fixed</th>
                    <th>Non-movable</th>
                    {report.canViewValue && <th>Combined Value</th>}
                    {report.canViewValue && <th>Book Value</th>}
                  </tr>
                </thead>
                <tbody>
                  {report.projectValues.map((row) => (
                    <tr key={row.projectId}>
                      <td><strong>{row.projectName}</strong></td>
                      <td>{row.assetCount}</td>
                      <td>{row.movableCount} {report.canViewValue ? `(${formatMoney(row.movableValue)})` : ''}</td>
                      <td>{row.fixedCount} {report.canViewValue ? `(${formatMoney(row.fixedValue)})` : ''}</td>
                      <td>{row.nonMovableCount} {report.canViewValue ? `(${formatMoney(row.nonMovableValue)})` : ''}</td>
                      {report.canViewValue && <td><strong>{formatMoney(row.combinedTotalValue)}</strong></td>}
                      {report.canViewValue && <td>{formatMoney(row.bookValue)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {tab === 'employee_custody' && (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>TDC Employee</th>
                    <th>Code & Department</th>
                    <th>Project</th>
                    <th>Active Assets</th>
                    <th>Asset Tags</th>
                    {report.canViewValue && <th>Total Value</th>}
                    {report.canViewValue && <th>Book Value</th>}
                  </tr>
                </thead>
                <tbody>
                  {report.employeeCustody.map((row) => (
                    <tr key={row.employeeId}>
                      <td><strong>{row.employeeName}</strong></td>
                      <td>{row.employeeCode || '—'} · {row.department}</td>
                      <td>{row.projectName}</td>
                      <td>{row.assetCount}</td>
                      <td>{row.tags.join(', ')}</td>
                      {report.canViewValue && <td>{formatMoney(row.totalValue)}</td>}
                      {report.canViewValue && <td>{formatMoney(row.bookValue)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {tab === 'contractor_assets' && (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Contractor Company</th>
                    <th>Live Hardware Count</th>
                    <th>Holder Count</th>
                    <th>Assigned Personnel</th>
                    <th>Asset Tags</th>
                    {report.canViewValue && <th>Total Value</th>}
                    {report.canViewValue && <th>Book Value</th>}
                  </tr>
                </thead>
                <tbody>
                  {report.contractorAssets.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', color: 'var(--color-text-muted)' }}>
                        {isAr ? 'لا توجد أصول لدى مقاولين.' : 'No live assets held by contractor personnel.'}
                      </td>
                    </tr>
                  ) : (
                    report.contractorAssets.map((row) => (
                      <tr key={row.contractorId}>
                        <td><strong>{row.contractorName}</strong></td>
                        <td>{row.liveHardwareCount}</td>
                        <td>{row.holderCount}</td>
                        <td>{row.holders.join(', ')}</td>
                        <td>{row.tags.join(', ')}</td>
                        {report.canViewValue && <td>{formatMoney(row.totalValue)}</td>}
                        {report.canViewValue && <td>{formatMoney(row.bookValue)}</td>}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {tab === 'warranty' && (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Tag</th>
                    <th>Description</th>
                    <th>Category</th>
                    <th>Project</th>
                    <th>Vendor</th>
                    <th>Expiry</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {report.warrantyExpiry.map((row) => (
                    <tr key={row.assetId}>
                      <td>
                        <button type="button" className={styles.linkBtn} onClick={() => onNavigate(`/assets/detail/${row.assetId}`)}>
                          {row.tag}
                        </button>
                      </td>
                      <td>{row.description}</td>
                      <td>{row.categoryName}</td>
                      <td>{row.projectName}</td>
                      <td>{row.vendor || '—'}</td>
                      <td>{formatDateShort(row.warrantyExpiry)}</td>
                      <td>
                        <span className={styles.statusBadge} style={assetBadgeStyle(row.warrantyColorToken)}>
                          {warrantyLabel(row.warrantyStatus, row.daysRemaining, lang)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {tab === 'missing_docs' && (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Tag</th>
                    <th>Description</th>
                    <th>Project / Location</th>
                    <th>Invoice #</th>
                    <th>Oracle Ref #</th>
                    <th>Missing Flags</th>
                    {report.canViewValue && <th>Value</th>}
                  </tr>
                </thead>
                <tbody>
                  {report.missingDocs.map((row) => (
                    <tr key={row.assetId}>
                      <td>
                        <button type="button" className={styles.linkBtn} onClick={() => onNavigate(`/assets/detail/${row.assetId}`)}>
                          {row.tag}
                        </button>
                      </td>
                      <td>{row.description}</td>
                      <td>{row.projectName} {row.locationName ? `· ${row.locationName}` : ''}</td>
                      <td>{row.invoiceNumber || '—'}</td>
                      <td>{row.oracleRef || '—'}</td>
                      <td>
                        <div className={styles.actionsRow}>
                          {row.missingBill && <span className={styles.statusBadge} style={assetBadgeStyle('red')}>Missing Bill</span>}
                          {row.missingOracle && <span className={styles.statusBadge} style={assetBadgeStyle('amber')}>Missing Oracle</span>}
                        </div>
                      </td>
                      {report.canViewValue && <td>{formatMoney(row.totalValue)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )
      )}

      {report && (
        <ReportPrintModal
          open={printOpen}
          onClose={() => setPrintOpen(false)}
          title={isAr ? 'تقرير تقييم الأصول' : `Asset Valuation & Sub-System Analysis (${tab})`}
          companyName={company?.name || 'Workspace'}
          companyLogoUrl={company?.logoUrl || undefined}
          printedBy={user.fullName}
          lang={lang}
        >
          <table className={styles.printDocTable}>
            <thead>
              <tr>
                <th>Project</th>
                <th>Total Assets</th>
                <th>Movable / Fixed / Non-movable</th>
                {report.canViewValue && <th>Combined Value</th>}
                {report.canViewValue && <th>Book Value</th>}
              </tr>
            </thead>
            <tbody>
              {report.projectValues.map((pv) => (
                <tr key={pv.projectId}>
                  <td>{pv.projectName}</td>
                  <td>{pv.assetCount}</td>
                  <td>{pv.movableCount} / {pv.fixedCount} / {pv.nonMovableCount}</td>
                  {report.canViewValue && <td>{formatMoney(pv.combinedTotalValue)}</td>}
                  {report.canViewValue && <td>{formatMoney(pv.bookValue)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </ReportPrintModal>
      )}

      <PdfViewerModal
        open={pdfOpen}
        onClose={() => setPdfOpen(false)}
        title={isAr ? 'تقرير تقييم الأصول (PDF)' : `Asset Valuation Report (${tab})`}
        pdfPath={
          pdfOpen
            ? api.valuationReportPdfPath({
                tab: tab === 'warranty' ? 'warranty_expiry' : tab,
                projectId: projectId || undefined,
                locationId: locationId || undefined,
                warrantyDays,
                orientation: 'landscape',
              })
            : null
        }
        filename={`asset-valuation-${tab}.pdf`}
      />
    </div>
  );
}
