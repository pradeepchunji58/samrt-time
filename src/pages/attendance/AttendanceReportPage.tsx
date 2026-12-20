import { useCallback, useEffect, useMemo, useState } from 'react';
import { Columns, FileDown, FileSpreadsheet, Printer } from 'lucide-react';
import { api } from '../../api/client';
import { PdfViewerModal } from '../../components/PdfViewerModal';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField, TextField } from '../../components/ui/Input';
import { MultiSelectFilterDropdown } from '../../components/ui/MultiSelectFilterDropdown';
import type { Lang } from '../../i18n/translations';
import type { AttendanceReportResponseDTO, EmployeeDTO, WorkSite } from '../../types/api';
import styles from '../Pages.module.css';

interface Props {
  lang: Lang;
  workSites: WorkSite[];
  employees?: EmployeeDTO[];
}

function fmtMinutesHHMM(mins: number): string {
  const m = Math.max(0, Math.round(mins));
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `${h}:${String(r).padStart(2, '0')}`;
}

export function AttendanceReportPage({ lang, workSites, employees }: Props) {
  const [mode, setMode] = useState<'project' | 'department'>('project');
  const [yearMonth, setYearMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [selectedSiteIds, setSelectedSiteIds] = useState<string[]>([]);
  const [selectedDepts, setSelectedDepts] = useState<string[]>([]);
  const [knownDepts, setKnownDepts] = useState<string[]>([]);
  const [searchQ, setSearchQ] = useState('');
  const [reportType, setReportType] = useState<'attendance' | 'hourly'>('attendance');
  const [hourFormat, setHourFormat] = useState<'decimal' | 'hhmm' | 'overtime'>('decimal');
  const [selectedColumns, setSelectedColumns] = useState<string[] | undefined>(undefined);
  const [showColumnPicker, setShowColumnPicker] = useState(false);

  const [report, setReport] = useState<AttendanceReportResponseDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pdfOpen, setPdfOpen] = useState(false);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.attendanceReport({
        mode,
        yearMonth,
        workSiteIds: selectedSiteIds.length > 0 ? selectedSiteIds : undefined,
        departments: selectedDepts.length > 0 ? selectedDepts : undefined,
        q: searchQ.trim() || undefined,
        reportType,
        hourFormat,
        columns: selectedColumns,
      });
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load attendance report');
    } finally {
      setLoading(false);
    }
  }, [mode, yearMonth, selectedSiteIds, selectedDepts, searchQ, reportType, hourFormat, selectedColumns]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  useEffect(() => {
    const incoming = new Set<string>();
    for (const emp of employees || []) {
      if (emp.department) incoming.add(emp.department);
    }
    for (const r of report?.rows || []) {
      if (r.department) incoming.add(r.department);
    }
    for (const d of selectedDepts) {
      if (d) incoming.add(d);
    }
    if (incoming.size === 0) return;
    setKnownDepts((prev) => {
      const merged = new Set(prev);
      let changed = false;
      for (const d of incoming) {
        if (!merged.has(d)) {
          merged.add(d);
          changed = true;
        }
      }
      return changed ? Array.from(merged).sort() : prev;
    });
  }, [employees, report?.rows, selectedDepts]);

  const projectOptions = useMemo(
    () => workSites.map((s) => ({ value: s.id, label: s.name })),
    [workSites],
  );

  const departmentOptions = useMemo(
    () => knownDepts.map((d) => ({ value: d, label: d })),
    [knownDepts],
  );

  function toggleColumn(colKey: string) {
    const current = selectedColumns ?? report?.visibleColumns ?? [];
    const next = current.includes(colKey)
      ? current.filter((c) => c !== colKey)
      : [...current, colKey];
    if (next.length > 0) setSelectedColumns(next);
  }

  async function handleExportExcel() {
    setExportingExcel(true);
    setError(null);
    try {
      const blob = await api.downloadAttendanceReportExcel({
        mode,
        yearMonth,
        workSiteIds: selectedSiteIds.length > 0 ? selectedSiteIds : undefined,
        departments: selectedDepts.length > 0 ? selectedDepts : undefined,
        q: searchQ.trim() || undefined,
        reportType,
        hourFormat,
        columns: selectedColumns,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `attendance-report-${mode}-${yearMonth}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export Excel workbook');
    } finally {
      setExportingExcel(false);
    }
  }

  const visibleCols = report?.visibleColumns || [];
  const showCol = (k: string) => visibleCols.includes(k);

  const pdfPath = api.attendanceReportPdfPath({
    mode,
    yearMonth,
    workSiteIds: selectedSiteIds.length > 0 ? selectedSiteIds : undefined,
    departments: selectedDepts.length > 0 ? selectedDepts : undefined,
    q: searchQ.trim() || undefined,
    reportType,
    hourFormat,
    columns: selectedColumns,
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      {error && <div className={styles.errorBox}>{error}</div>}

      <Card
        title={lang === 'ar' ? 'تقرير الحضور الشهري (A3 و Excel)' : 'Attendance Report (Project & Department Matrix)'}
        action={
          <div className={styles.actionRow}>
            {report?.dataAsOfLabel && (
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--bg-subtle, var(--surface-alt, var(--bg)))',
                  color: 'var(--text-muted)',
                  border: '1px solid var(--border)',
                }}
                title={
                  report.dataSource === 'duckdb'
                    ? 'Accelerated by DuckDB reporting store'
                    : report.dataSource === 'duckdb_primary'
                      ? 'Read directly from primary DuckDB'
                      : `Read from main database${report.staleFallbackReason ? ` (${report.staleFallbackReason})` : ''}`
                }
              >
                {lang === 'ar'
                  ? `البيانات حتى ${report.dataAsOfLabel}`
                  : `Data as of ${report.dataAsOfLabel}`}
              </span>
            )}
            <Button type="button" size="sm" variant="secondary" onClick={() => setShowColumnPicker((v) => !v)}>
              <Columns size={14} />
              <span>{lang === 'ar' ? 'الأعمدة' : 'Columns'}</span>
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={exportingExcel} onClick={() => void handleExportExcel()}>
              <FileSpreadsheet size={14} />
              <span>{exportingExcel ? 'Exporting...' : lang === 'ar' ? 'تصدير Excel' : 'Export Excel (.xlsx)'}</span>
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => setPdfOpen(true)}>
              <FileDown size={14} />
              <span>{lang === 'ar' ? 'PDF A3 أفقي' : 'A3 Landscape PDF'}</span>
            </Button>
            <Button type="button" size="sm" onClick={() => setPdfOpen(true)}>
              <Printer size={14} />
              <span>{lang === 'ar' ? 'طباعة' : 'Print'}</span>
            </Button>
          </div>
        }
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 'var(--space-3)',
            marginBottom: 'var(--space-3)',
          }}
        >
          <SelectField
            id="rep-mode"
            label={lang === 'ar' ? 'التجميع حسب' : 'Report Mode'}
            value={mode}
            onChange={(e) => setMode(e.target.value === 'department' ? 'department' : 'project')}
          >
            <option value="project">{lang === 'ar' ? 'حسب المشروع / الموقع' : 'Project Wise'}</option>
            <option value="department">{lang === 'ar' ? 'حسب القسم' : 'Department Wise'}</option>
          </SelectField>
          <TextField
            id="rep-month"
            type="month"
            label={lang === 'ar' ? 'الشهر' : 'Month'}
            value={yearMonth}
            onChange={(e) => setYearMonth(e.target.value)}
          />
          <SelectField
            id="rep-type"
            label={lang === 'ar' ? 'نوع العرض' : 'Cell Display'}
            value={reportType}
            onChange={(e) => setReportType(e.target.value === 'hourly' ? 'hourly' : 'attendance')}
          >
            <option value="attendance">{lang === 'ar' ? 'رموز الحضور (P/A/L/V/H/O)' : 'Attendance Codes (P/A/L/V/H/O)'}</option>
            <option value="hourly">{lang === 'ar' ? 'ساعات العمل' : 'Hourly Breakdown'}</option>
          </SelectField>
          {reportType === 'hourly' && (
            <SelectField
              id="rep-hour-fmt"
              label={lang === 'ar' ? 'تنسيق الساعات' : 'Hour Format'}
              value={hourFormat}
              onChange={(e) => setHourFormat(e.target.value as 'decimal' | 'hhmm' | 'overtime')}
            >
              <option value="decimal">Decimal Hours (e.g. 8.5)</option>
              <option value="hhmm">HH:MM (e.g. 8:30)</option>
              <option value="overtime">Overtime Hours Only</option>
            </SelectField>
          )}
          <MultiSelectFilterDropdown
            id="rep-project-filter"
            label={lang === 'ar' ? 'المشروع' : 'Project'}
            options={projectOptions}
            selected={selectedSiteIds}
            onApply={setSelectedSiteIds}
            allSummaryText={lang === 'ar' ? 'الكل' : 'All projects'}
            selectedWord={lang === 'ar' ? 'محدد' : 'selected'}
            searchPlaceholder={lang === 'ar' ? 'ابحث عن مشروع...' : 'Search projects...'}
            selectAllLabel={lang === 'ar' ? 'تحديد الكل' : 'Select All'}
            clearLabel={lang === 'ar' ? 'مسح' : 'Clear'}
            doneLabel={lang === 'ar' ? 'تم' : 'Done'}
            emptyText={lang === 'ar' ? 'لا توجد مشاريع' : 'No projects found'}
          />
          <MultiSelectFilterDropdown
            id="rep-department-filter"
            label={lang === 'ar' ? 'القسم' : 'Department'}
            options={departmentOptions}
            selected={selectedDepts}
            onApply={setSelectedDepts}
            allSummaryText={lang === 'ar' ? 'الكل' : 'All departments'}
            selectedWord={lang === 'ar' ? 'محدد' : 'selected'}
            searchPlaceholder={lang === 'ar' ? 'ابحث عن قسم...' : 'Search departments...'}
            selectAllLabel={lang === 'ar' ? 'تحديد الكل' : 'Select All'}
            clearLabel={lang === 'ar' ? 'مسح' : 'Clear'}
            doneLabel={lang === 'ar' ? 'تم' : 'Done'}
            emptyText={lang === 'ar' ? 'لا توجد أقسام' : 'No departments found'}
          />
          <TextField
            id="rep-search"
            label={lang === 'ar' ? 'بحث' : 'Search Employee / ID'}
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder="Name, ID, site..."
          />
        </div>

        {showColumnPicker && report && (
          <div
            style={{
              padding: 'var(--space-3)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              backgroundColor: 'var(--color-surface-subtle)',
              marginBottom: 'var(--space-3)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 'var(--space-2)',
            }}
          >
            {report.availableColumns.map((col) => (
              <label key={col.key} className={styles.dayChip}>
                <input
                  type="checkbox"
                  checked={showCol(col.key)}
                  onChange={() => toggleColumn(col.key)}
                />
                <span>{col.label}</span>
              </label>
            ))}
          </div>
        )}

        {loading && !report ? (
          <div style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>Building monthly attendance matrix...</div>
        ) : (
          <div style={{ overflowX: 'auto', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ backgroundColor: 'var(--color-surface-subtle)', borderBottom: '1px solid var(--color-border)' }}>
                  {showCol('employeeCode') && <th style={{ padding: '8px 10px', textAlign: 'left', whiteSpace: 'nowrap' }}>Emp ID</th>}
                  {showCol('fullName') && <th style={{ padding: '8px 10px', textAlign: 'left', whiteSpace: 'nowrap' }}>Name</th>}
                  {showCol('department') && <th style={{ padding: '8px 10px', textAlign: 'left', whiteSpace: 'nowrap' }}>Dept</th>}
                  {showCol('workSiteName') && <th style={{ padding: '8px 10px', textAlign: 'left', whiteSpace: 'nowrap' }}>Project</th>}
                  {(report?.daysInMonth || []).map((d) => (
                    <th key={d} style={{ padding: '6px 4px', textAlign: 'center', minWidth: 28 }}>
                      {d.slice(8, 10)}
                    </th>
                  ))}
                  {showCol('presentDays') && <th style={{ padding: '6px 8px', textAlign: 'right' }}>P</th>}
                  {showCol('lateDays') && <th style={{ padding: '6px 8px', textAlign: 'right' }}>L</th>}
                  {showCol('absentDays') && <th style={{ padding: '6px 8px', textAlign: 'right' }}>A</th>}
                  {showCol('leaveDays') && <th style={{ padding: '6px 8px', textAlign: 'right' }}>V</th>}
                  {showCol('holidayDays') && <th style={{ padding: '6px 8px', textAlign: 'right' }}>H</th>}
                  {showCol('offDays') && <th style={{ padding: '6px 8px', textAlign: 'right' }}>O</th>}
                  {showCol('workedHours') && <th style={{ padding: '6px 8px', textAlign: 'right' }}>Hrs</th>}
                  {showCol('overtimeHours') && <th style={{ padding: '6px 8px', textAlign: 'right' }}>OT</th>}
                  {showCol('lateMinutes') && <th style={{ padding: '6px 8px', textAlign: 'right' }}>Late(m)</th>}
                </tr>
              </thead>
              <tbody>
                {(report?.rows || []).map((r) => (
                  <tr key={r.employeeId} style={{ borderBottom: '1px solid var(--color-border)' }}>
                    {showCol('employeeCode') && <td style={{ padding: '6px 10px', fontFamily: 'var(--font-mono)' }}>{r.employeeCode}</td>}
                    {showCol('fullName') && <td style={{ padding: '6px 10px', whiteSpace: 'nowrap', fontWeight: 600 }}>{r.fullName}</td>}
                    {showCol('department') && <td style={{ padding: '6px 10px', whiteSpace: 'nowrap' }}>{r.department}</td>}
                    {showCol('workSiteName') && <td style={{ padding: '6px 10px', whiteSpace: 'nowrap' }}>{r.workSiteName}</td>}
                    {(report?.daysInMonth || []).map((d) => {
                      const c = r.days[d];
                      let text = c?.code || '—';
                      if (reportType === 'hourly') {
                        const mins = hourFormat === 'overtime' ? (c?.overtimeMinutes || 0) : (c?.workedMinutes || 0);
                        text = mins <= 0 ? '—' : hourFormat === 'hhmm' ? fmtMinutesHHMM(mins) : (mins / 60).toFixed(1);
                      }
                      return (
                        <td key={d} style={{ padding: '5px 3px', textAlign: 'center', fontFamily: 'var(--font-mono)' }}>
                          {text}
                        </td>
                      );
                    })}
                    {showCol('presentDays') && <td style={{ padding: '6px 8px', textAlign: 'right' }}>{r.totals.presentDays}</td>}
                    {showCol('lateDays') && <td style={{ padding: '6px 8px', textAlign: 'right' }}>{r.totals.lateDays}</td>}
                    {showCol('absentDays') && <td style={{ padding: '6px 8px', textAlign: 'right' }}>{r.totals.absentDays}</td>}
                    {showCol('leaveDays') && <td style={{ padding: '6px 8px', textAlign: 'right' }}>{r.totals.leaveDays}</td>}
                    {showCol('holidayDays') && <td style={{ padding: '6px 8px', textAlign: 'right' }}>{r.totals.holidayDays}</td>}
                    {showCol('offDays') && <td style={{ padding: '6px 8px', textAlign: 'right' }}>{r.totals.offDays}</td>}
                    {showCol('workedHours') && <td style={{ padding: '6px 8px', textAlign: 'right' }}>{(r.totals.workedMinutes / 60).toFixed(1)}</td>}
                    {showCol('overtimeHours') && <td style={{ padding: '6px 8px', textAlign: 'right' }}>{(r.totals.overtimeMinutes / 60).toFixed(1)}</td>}
                    {showCol('lateMinutes') && <td style={{ padding: '6px 8px', textAlign: 'right' }}>{r.totals.lateMinutes}</td>}
                  </tr>
                ))}
                {report && report.rows.length === 0 && (
                  <tr>
                    <td colSpan={36} style={{ padding: 'var(--space-4)', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                      No employees match the selected filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <PdfViewerModal
        open={pdfOpen}
        onClose={() => setPdfOpen(false)}
        title={lang === 'ar' ? 'تقرير الحضور (A3 أفقي أبيض وأسود)' : 'Attendance Report — A3 Landscape B&W PDF'}
        pdfPath={pdfPath}
        filename={`attendance-report-${mode}-${yearMonth}.pdf`}
        subtitle={`${mode === 'department' ? 'Department Wise' : 'Project Wise'} · ${yearMonth}`}
      />
    </div>
  );
}
