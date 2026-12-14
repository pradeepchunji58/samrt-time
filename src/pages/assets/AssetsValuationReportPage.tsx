import { useCallback, useEffect, useState } from 'react';
import { Download, FileText, Printer, RefreshCw } from 'lucide-react';
import { api } from '../../api/client';
import { PdfViewerModal } from '../../components/PdfViewerModal';
import { ReportPrintModal } from '../../components/assets/ReportPrintModal';
import { assetBadgeStyle, downloadTextFile, formatDateShort, formatMoney, warrantyLabel } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { SelectField } from '../../components/ui/Input';
import { Table, type Column } from '../../components/ui/Table';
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
          <>
            {tab === 'project_values' && (
              <Table
                tableId="assets-val-project-values"
                userId={user.userId}
                columns={[
                  {
                    key: 'projectName',
                    header: 'Project',
                    filterType: 'select',
                    filterValue: (r) => r.projectName,
                    sortValue: (r) => r.projectName,
                    render: (r) => <strong>{r.projectName}</strong>,
                  },
                  {
                    key: 'assetCount',
                    header: 'Total Assets',
                    numeric: true,
                    sortType: 'number',
                    sortValue: (r) => r.assetCount,
                    render: (r) => r.assetCount,
                  },
                  {
                    key: 'movableCount',
                    header: 'Movable',
                    numeric: true,
                    sortType: 'number',
                    sortValue: (r) => r.movableCount,
                    render: (r) => `${r.movableCount} ${report.canViewValue ? `(${formatMoney(r.movableValue)})` : ''}`,
                  },
                  {
                    key: 'fixedCount',
                    header: 'Fixed',
                    numeric: true,
                    sortType: 'number',
                    sortValue: (r) => r.fixedCount,
                    render: (r) => `${r.fixedCount} ${report.canViewValue ? `(${formatMoney(r.fixedValue)})` : ''}`,
                  },
                  {
                    key: 'nonMovableCount',
                    header: 'Non-movable',
                    numeric: true,
                    sortType: 'number',
                    sortValue: (r) => r.nonMovableCount,
                    render: (r) => `${r.nonMovableCount} ${report.canViewValue ? `(${formatMoney(r.nonMovableValue)})` : ''}`,
                  },
                  ...(report.canViewValue
                    ? [
                        {
                          key: 'combinedTotalValue',
                          header: 'Combined Value',
                          numeric: true,
                          sortType: 'number' as const,
                          sortValue: (r: (typeof report.projectValues)[number]) => r.combinedTotalValue,
                          render: (r: (typeof report.projectValues)[number]) => <strong>{formatMoney(r.combinedTotalValue)}</strong>,
                        },
                        {
                          key: 'bookValue',
                          header: 'Book Value',
                          numeric: true,
                          sortType: 'number' as const,
                          sortValue: (r: (typeof report.projectValues)[number]) => r.bookValue,
                          render: (r: (typeof report.projectValues)[number]) => formatMoney(r.bookValue),
                        },
                      ]
                    : []),
                ]}
                rows={report.projectValues}
                rowKey={(r) => r.projectId}
                emptyText={isAr ? 'لا توجد بيانات مشاريع.' : 'No project valuation data.'}
              />
            )}

            {tab === 'employee_custody' && (
              <Table
                tableId="assets-val-employee-custody"
                userId={user.userId}
                columns={[
                  {
                    key: 'employeeName',
                    header: 'TDC Employee',
                    filterType: 'text',
                    sortValue: (r) => r.employeeName,
                    render: (r) => <strong>{r.employeeName}</strong>,
                  },
                  {
                    key: 'department',
                    header: 'Code & Department',
                    filterType: 'select',
                    filterValue: (r) => r.department,
                    sortValue: (r) => `${r.employeeCode || ''} ${r.department}`,
                    render: (r) => `${r.employeeCode || '—'} · ${r.department}`,
                  },
                  {
                    key: 'projectName',
                    header: 'Project',
                    filterType: 'select',
                    filterValue: (r) => r.projectName,
                    sortValue: (r) => r.projectName,
                    render: (r) => r.projectName,
                  },
                  {
                    key: 'assetCount',
                    header: 'Active Assets',
                    numeric: true,
                    sortType: 'number',
                    sortValue: (r) => r.assetCount,
                    render: (r) => r.assetCount,
                  },
                  {
                    key: 'tags',
                    header: 'Asset Tags',
                    filterType: 'text',
                    sortValue: (r) => r.tags.join(', '),
                    render: (r) => r.tags.join(', '),
                  },
                  ...(report.canViewValue
                    ? [
                        {
                          key: 'totalValue',
                          header: 'Total Value',
                          numeric: true,
                          sortType: 'number' as const,
                          sortValue: (r: (typeof report.employeeCustody)[number]) => r.totalValue,
                          render: (r: (typeof report.employeeCustody)[number]) => formatMoney(r.totalValue),
                        },
                        {
                          key: 'bookValue',
                          header: 'Book Value',
                          numeric: true,
                          sortType: 'number' as const,
                          sortValue: (r: (typeof report.employeeCustody)[number]) => r.bookValue,
                          render: (r: (typeof report.employeeCustody)[number]) => formatMoney(r.bookValue),
                        },
                      ]
                    : []),
                ]}
                rows={report.employeeCustody}
                rowKey={(r) => r.employeeId}
                emptyText={isAr ? 'لا توجد عهد لموظفين.' : 'No employee custody holdings found.'}
              />
            )}

            {tab === 'contractor_assets' && (
              <Table
                tableId="assets-val-contractor-assets"
                userId={user.userId}
                columns={[
                  {
                    key: 'contractorName',
                    header: 'Contractor Company',
                    filterType: 'text',
                    sortValue: (r) => r.contractorName,
                    render: (r) => <strong>{r.contractorName}</strong>,
                  },
                  {
                    key: 'liveHardwareCount',
                    header: 'Live Hardware Count',
                    numeric: true,
                    sortType: 'number',
                    sortValue: (r) => r.liveHardwareCount,
                    render: (r) => r.liveHardwareCount,
                  },
                  {
                    key: 'holderCount',
                    header: 'Holder Count',
                    numeric: true,
                    sortType: 'number',
                    sortValue: (r) => r.holderCount,
                    render: (r) => r.holderCount,
                  },
                  {
                    key: 'holders',
                    header: 'Assigned Personnel',
                    filterType: 'text',
                    sortValue: (r) => r.holders.join(', '),
                    render: (r) => r.holders.join(', '),
                  },
                  {
                    key: 'tags',
                    header: 'Asset Tags',
                    filterType: 'text',
                    sortValue: (r) => r.tags.join(', '),
                    render: (r) => r.tags.join(', '),
                  },
                  ...(report.canViewValue
                    ? [
                        {
                          key: 'totalValue',
                          header: 'Total Value',
                          numeric: true,
                          sortType: 'number' as const,
                          sortValue: (r: (typeof report.contractorAssets)[number]) => r.totalValue,
                          render: (r: (typeof report.contractorAssets)[number]) => formatMoney(r.totalValue),
                        },
                        {
                          key: 'bookValue',
                          header: 'Book Value',
                          numeric: true,
                          sortType: 'number' as const,
                          sortValue: (r: (typeof report.contractorAssets)[number]) => r.bookValue,
                          render: (r: (typeof report.contractorAssets)[number]) => formatMoney(r.bookValue),
                        },
                      ]
                    : []),
                ]}
                rows={report.contractorAssets}
                rowKey={(r) => r.contractorId}
                emptyText={isAr ? 'لا توجد أصول لدى مقاولين.' : 'No live assets held by contractor personnel.'}
              />
            )}

            {tab === 'warranty' && (
              <Table
                tableId="assets-val-warranty"
                userId={user.userId}
                columns={[
                  {
                    key: 'tag',
                    header: 'Tag',
                    filterType: 'text',
                    sortValue: (r) => r.tag,
                    render: (r) => (
                      <button type="button" className={styles.linkBtn} onClick={() => onNavigate(`/assets/detail/${r.assetId}`)}>
                        {r.tag}
                      </button>
                    ),
                  },
                  {
                    key: 'description',
                    header: 'Description',
                    filterType: 'text',
                    sortValue: (r) => r.description,
                    render: (r) => r.description,
                  },
                  {
                    key: 'categoryName',
                    header: 'Category',
                    filterType: 'select',
                    filterValue: (r) => r.categoryName,
                    sortValue: (r) => r.categoryName,
                    render: (r) => r.categoryName,
                  },
                  {
                    key: 'projectName',
                    header: 'Project',
                    filterType: 'select',
                    filterValue: (r) => r.projectName,
                    sortValue: (r) => r.projectName,
                    render: (r) => r.projectName,
                  },
                  {
                    key: 'vendor',
                    header: 'Vendor',
                    filterType: 'text',
                    sortValue: (r) => r.vendor || '',
                    render: (r) => r.vendor || '—',
                  },
                  {
                    key: 'warrantyExpiry',
                    header: 'Expiry',
                    filterType: 'date',
                    sortType: 'date',
                    sortValue: (r) => r.warrantyExpiry,
                    render: (r) => formatDateShort(r.warrantyExpiry),
                  },
                  {
                    key: 'warrantyStatus',
                    header: 'Status',
                    filterType: 'select',
                    filterValue: (r) => r.warrantyStatus,
                    sortValue: (r) => r.daysRemaining,
                    sortType: 'number',
                    render: (r) => (
                      <span className={styles.statusBadge} style={assetBadgeStyle(r.warrantyColorToken)}>
                        {warrantyLabel(r.warrantyStatus, r.daysRemaining, lang)}
                      </span>
                    ),
                  },
                ]}
                rows={report.warrantyExpiry}
                rowKey={(r) => r.assetId}
                emptyText={isAr ? 'لا توجد بيانات ضمان.' : 'No warranty entries found.'}
              />
            )}

            {tab === 'missing_docs' && (
              <Table
                tableId="assets-val-missing-docs"
                userId={user.userId}
                columns={[
                  {
                    key: 'tag',
                    header: 'Tag',
                    filterType: 'text',
                    sortValue: (r) => r.tag,
                    render: (r) => (
                      <button type="button" className={styles.linkBtn} onClick={() => onNavigate(`/assets/detail/${r.assetId}`)}>
                        {r.tag}
                      </button>
                    ),
                  },
                  {
                    key: 'description',
                    header: 'Description',
                    filterType: 'text',
                    sortValue: (r) => r.description,
                    render: (r) => r.description,
                  },
                  {
                    key: 'projectName',
                    header: 'Project / Location',
                    filterType: 'select',
                    filterValue: (r) => r.projectName,
                    sortValue: (r) => `${r.projectName} ${r.locationName || ''}`,
                    render: (r) => `${r.projectName} ${r.locationName ? `· ${r.locationName}` : ''}`,
                  },
                  {
                    key: 'invoiceNumber',
                    header: 'Invoice #',
                    filterType: 'text',
                    sortValue: (r) => r.invoiceNumber || '',
                    render: (r) => r.invoiceNumber || '—',
                  },
                  {
                    key: 'oracleRef',
                    header: 'Oracle Ref #',
                    filterType: 'text',
                    sortValue: (r) => r.oracleRef || '',
                    render: (r) => r.oracleRef || '—',
                  },
                  {
                    key: 'missingFlags',
                    header: 'Missing Flags',
                    filterType: 'select',
                    filterValue: (r) => [
                      ...(r.missingBill ? ['Missing Bill'] : []),
                      ...(r.missingOracle ? ['Missing Oracle'] : []),
                    ],
                    sortType: 'number',
                    sortValue: (r) => (r.missingBill ? 1 : 0) + (r.missingOracle ? 1 : 0),
                    render: (r) => (
                      <div className={styles.actionsRow}>
                        {r.missingBill && <span className={styles.statusBadge} style={assetBadgeStyle('red')}>Missing Bill</span>}
                        {r.missingOracle && <span className={styles.statusBadge} style={assetBadgeStyle('amber')}>Missing Oracle</span>}
                      </div>
                    ),
                  },
                  ...(report.canViewValue
                    ? [
                        {
                          key: 'totalValue',
                          header: 'Value',
                          numeric: true,
                          sortType: 'number' as const,
                          sortValue: (r: (typeof report.missingDocs)[number]) => r.totalValue,
                          render: (r: (typeof report.missingDocs)[number]) => formatMoney(r.totalValue),
                        },
                      ]
                    : ([] as Column<(typeof report.missingDocs)[number]>[])),
                ]}
                rows={report.missingDocs}
                rowKey={(r) => r.assetId}
                emptyText={isAr ? 'لا توجد وثائق مفقودة.' : 'No missing invoice/Oracle records found.'}
              />
            )}
          </>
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
