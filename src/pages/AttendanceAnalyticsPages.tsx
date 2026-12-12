import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { ReportHeader } from '../components/ReportHeader';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type { Company, DailySummaryDTO, EmployeeDTO, Principal, WorkSite } from '../types/api';
import pagesStyles from './Pages.module.css';

interface AnalyticsProps {
  lang: Lang;
  user: Principal;
  company?: Company;
  employees: EmployeeDTO[];
  workSites: WorkSite[];
}

function downloadCsvFile(filename: string, header: string[], rows: Array<Array<string | number>>) {
  const escape = (v: string | number) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [header.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface DailyMetricRow {
  summary: DailySummaryDTO;
  employeeName: string;
  employeeCode: string;
  department: string;
  workSiteId: string;
  workSiteName: string;
}

function useDailySummaryMetrics(user: Principal, employees: EmployeeDTO[], workSites: WorkSite[], selfOnly = false) {
  const [yearMonth, setYearMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [siteFilter, setSiteFilter] = useState('');
  const [summaries, setSummaries] = useState<DailySummaryDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.attendanceTimeline({
        yearMonth,
        ...(selfOnly || user.role === 'Employee' ? { employeeId: user.userId } : {}),
      });
      setSummaries(res.summaries);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load daily attendance metrics');
    } finally {
      setLoading(false);
    }
  }, [yearMonth, selfOnly, user.role, user.userId]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo<DailyMetricRow[]>(() => {
    const empByUserId = new Map(employees.map((e) => [e.userId, e]));
    const siteById = new Map(workSites.map((w) => [w.id, w]));

    return summaries
      .map((summary) => {
        const emp = empByUserId.get(summary.employeeId);
        const siteId = emp?.workSiteId || '';
        const siteName = siteById.get(siteId)?.name || '—';
        const employeeName = emp?.fullName || (summary.employeeId === user.userId ? user.fullName : summary.employeeId);
        return {
          summary,
          employeeName,
          employeeCode: emp?.employeeCode || '',
          department: emp?.department || '—',
          workSiteId: siteId,
          workSiteName: siteName,
        };
      })
      .filter((r) => !siteFilter || r.workSiteId === siteFilter);
  }, [summaries, employees, workSites, siteFilter, user.userId, user.fullName]);

  return { yearMonth, setYearMonth, siteFilter, setSiteFilter, rows, loading, error, reload: load };
}

export function LateArrivalsPage({ lang, user, company, employees, workSites }: AnalyticsProps) {
  const t = translations[lang];
  const { yearMonth, setYearMonth, siteFilter, setSiteFilter, rows, loading, error } =
    useDailySummaryMetrics(user, employees, workSites);

  const lateRows = useMemo(
    () =>
      rows
        .filter((r) => r.summary.lateMinutes > 0 || r.summary.status === 'Late')
        .sort((a, b) => b.summary.workDateLocal.localeCompare(a.summary.workDateLocal)),
    [rows],
  );

  const columns: Column<DailyMetricRow>[] = [
    {
      key: 'date',
      header: 'Date',
      sortType: 'date',
      sortValue: (r) => r.summary.workDateLocal,
      filterType: 'date',
      filterValue: (r) => r.summary.workDateLocal,
      render: (r) => <span className={pagesStyles.monoCell}>{r.summary.workDateLocal}</span>,
    },
    {
      key: 'emp',
      header: t.employee,
      sortValue: (r) => r.employeeName,
      filterType: 'text',
      filterValue: (r) => `${r.employeeName} ${r.employeeCode} ${r.department}`,
      searchValue: (r) => `${r.employeeName} ${r.employeeCode} ${r.department}`,
      render: (r) => (
        <div>
          <div>{r.employeeName}</div>
          <div className={pagesStyles.moduleMeta}>{r.employeeCode || r.department}</div>
        </div>
      ),
    },
    { key: 'site', header: t.site, filterType: 'select', render: (r) => r.workSiteName },
    {
      key: 'late',
      header: 'Late (min)',
      numeric: true,
      sortType: 'number',
      sortValue: (r) => r.summary.lateMinutes,
      filterType: 'text',
      filterValue: (r) => `${r.summary.lateMinutes}m`,
      render: (r) => <span className={pagesStyles.monoCell}>{r.summary.lateMinutes}m</span>,
    },
    {
      key: 'worked',
      header: 'Worked (min)',
      numeric: true,
      sortType: 'number',
      sortValue: (r) => r.summary.workedMinutes,
      filterType: 'text',
      filterValue: (r) => `${r.summary.workedMinutes}m`,
      render: (r) => <span className={pagesStyles.monoCell}>{r.summary.workedMinutes}m</span>,
    },
    {
      key: 'status',
      header: t.status,
      filterType: 'select',
      filterValue: (r) => r.summary.status,
      render: (r) => <StatusText tone="warning" label={r.summary.status} />,
    },
  ];

  return (
    <Card
      title={t.lateArrivalsTitle}
      action={
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            downloadCsvFile(
              `late-arrivals-${yearMonth}.csv`,
              ['Date', 'Employee', 'EmployeeCode', 'Department', 'WorkSite', 'LateMinutes', 'WorkedMinutes', 'Status'],
              lateRows.map((r) => [
                r.summary.workDateLocal,
                r.employeeName,
                r.employeeCode,
                r.department,
                r.workSiteName,
                r.summary.lateMinutes,
                r.summary.workedMinutes,
                r.summary.status,
              ]),
            )
          }
        >
          {t.exportCsv}
        </Button>
      }
    >
      {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
      <ReportHeader company={company} lang={lang} reportTitle={t.lateArrivalsTitle} subtitle={`${yearMonth} · ${lateRows.length} record(s)`} />
      <div className={pagesStyles.toolbar}>
        <div className={pagesStyles.toolbarGroup}>
          <TextField id="late-ym" type="month" label="Month" value={yearMonth} onChange={(e) => setYearMonth(e.target.value)} />
          <SelectField id="late-site" label={t.site} value={siteFilter} onChange={(e) => setSiteFilter(e.target.value)}>
            <option value="">{t.filterAll}</option>
            {workSites.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </SelectField>
        </div>
      </div>
      <Table
        tableId="analytics-late"
        userId={user.userId}
        columns={columns}
        rows={lateRows}
        rowKey={(r) => r.summary.id}
        loading={loading}
        loadingText={t.loading}
        emptyText={t.emptyState}
      />
    </Card>
  );
}

export function EarlyDeparturesPage({ lang, user, company, employees, workSites }: AnalyticsProps) {
  const t = translations[lang];
  const { yearMonth, setYearMonth, siteFilter, setSiteFilter, rows, loading, error } =
    useDailySummaryMetrics(user, employees, workSites);

  const earlyRows = useMemo(
    () =>
      rows
        .filter((r) => r.summary.earlyLeaveMinutes > 0 || r.summary.status === 'EarlyLeave')
        .sort((a, b) => b.summary.workDateLocal.localeCompare(a.summary.workDateLocal)),
    [rows],
  );

  const columns: Column<DailyMetricRow>[] = [
    {
      key: 'date',
      header: 'Date',
      sortType: 'date',
      sortValue: (r) => r.summary.workDateLocal,
      filterType: 'date',
      filterValue: (r) => r.summary.workDateLocal,
      render: (r) => <span className={pagesStyles.monoCell}>{r.summary.workDateLocal}</span>,
    },
    {
      key: 'emp',
      header: t.employee,
      sortValue: (r) => r.employeeName,
      filterType: 'text',
      filterValue: (r) => `${r.employeeName} ${r.employeeCode} ${r.department}`,
      searchValue: (r) => `${r.employeeName} ${r.employeeCode} ${r.department}`,
      render: (r) => (
        <div>
          <div>{r.employeeName}</div>
          <div className={pagesStyles.moduleMeta}>{r.employeeCode || r.department}</div>
        </div>
      ),
    },
    { key: 'site', header: t.site, filterType: 'select', render: (r) => r.workSiteName },
    {
      key: 'early',
      header: 'Early Leave (min)',
      numeric: true,
      sortType: 'number',
      sortValue: (r) => r.summary.earlyLeaveMinutes,
      filterType: 'text',
      filterValue: (r) => `${r.summary.earlyLeaveMinutes}m`,
      render: (r) => <span className={pagesStyles.monoCell}>{r.summary.earlyLeaveMinutes}m</span>,
    },
    {
      key: 'worked',
      header: 'Worked (min)',
      numeric: true,
      sortType: 'number',
      sortValue: (r) => r.summary.workedMinutes,
      filterType: 'text',
      filterValue: (r) => `${r.summary.workedMinutes}m`,
      render: (r) => <span className={pagesStyles.monoCell}>{r.summary.workedMinutes}m</span>,
    },
    {
      key: 'status',
      header: t.status,
      filterType: 'select',
      filterValue: (r) => r.summary.status,
      render: (r) => <StatusText tone="warning" label={r.summary.status} />,
    },
  ];

  return (
    <Card
      title={t.earlyDeparturesTitle}
      action={
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            downloadCsvFile(
              `early-departures-${yearMonth}.csv`,
              ['Date', 'Employee', 'EmployeeCode', 'Department', 'WorkSite', 'EarlyLeaveMinutes', 'WorkedMinutes', 'Status'],
              earlyRows.map((r) => [
                r.summary.workDateLocal,
                r.employeeName,
                r.employeeCode,
                r.department,
                r.workSiteName,
                r.summary.earlyLeaveMinutes,
                r.summary.workedMinutes,
                r.summary.status,
              ]),
            )
          }
        >
          {t.exportCsv}
        </Button>
      }
    >
      {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
      <ReportHeader company={company} lang={lang} reportTitle={t.earlyDeparturesTitle} subtitle={`${yearMonth} · ${earlyRows.length} record(s)`} />
      <div className={pagesStyles.toolbar}>
        <div className={pagesStyles.toolbarGroup}>
          <TextField id="early-ym" type="month" label="Month" value={yearMonth} onChange={(e) => setYearMonth(e.target.value)} />
          <SelectField id="early-site" label={t.site} value={siteFilter} onChange={(e) => setSiteFilter(e.target.value)}>
            <option value="">{t.filterAll}</option>
            {workSites.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </SelectField>
        </div>
      </div>
      <Table
        tableId="analytics-early"
        userId={user.userId}
        columns={columns}
        rows={earlyRows}
        rowKey={(r) => r.summary.id}
        loading={loading}
        loadingText={t.loading}
        emptyText={t.emptyState}
      />
    </Card>
  );
}

interface MonthlyAggregateRow {
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  department: string;
  workSiteName: string;
  daysRecorded: number;
  presentDays: number;
  lateDays: number;
  earlyDays: number;
  workedMinutes: number;
  overtimeMinutes: number;
}

export function MonthlySummaryPage({ lang, user, company, employees, workSites }: AnalyticsProps) {
  const t = translations[lang];
  const { yearMonth, setYearMonth, siteFilter, setSiteFilter, rows, loading, error } =
    useDailySummaryMetrics(user, employees, workSites);

  const aggregated = useMemo<MonthlyAggregateRow[]>(() => {
    const map = new Map<string, MonthlyAggregateRow>();
    for (const r of rows) {
      const existing = map.get(r.summary.employeeId) || {
        employeeId: r.summary.employeeId,
        employeeName: r.employeeName,
        employeeCode: r.employeeCode,
        department: r.department,
        workSiteName: r.workSiteName,
        daysRecorded: 0,
        presentDays: 0,
        lateDays: 0,
        earlyDays: 0,
        workedMinutes: 0,
        overtimeMinutes: 0,
      };
      existing.daysRecorded += 1;
      if (['Present', 'Late', 'EarlyLeave', 'HalfDay'].includes(r.summary.status)) existing.presentDays += 1;
      if (r.summary.lateMinutes > 0 || r.summary.status === 'Late') existing.lateDays += 1;
      if (r.summary.earlyLeaveMinutes > 0 || r.summary.status === 'EarlyLeave') existing.earlyDays += 1;
      existing.workedMinutes += r.summary.workedMinutes || 0;
      existing.overtimeMinutes += r.summary.overtimeMinutes || 0;
      map.set(r.summary.employeeId, existing);
    }
    return Array.from(map.values()).sort((a, b) => a.employeeName.localeCompare(b.employeeName));
  }, [rows]);

  const columns: Column<MonthlyAggregateRow>[] = [
    {
      key: 'emp',
      header: t.employee,
      sortValue: (r) => r.employeeName,
      filterType: 'text',
      filterValue: (r) => `${r.employeeName} ${r.employeeCode} ${r.department}`,
      searchValue: (r) => `${r.employeeName} ${r.employeeCode} ${r.department}`,
      render: (r) => (
        <div>
          <div>{r.employeeName}</div>
          <div className={pagesStyles.moduleMeta}>{r.employeeCode || r.department}</div>
        </div>
      ),
    },
    { key: 'site', header: t.site, filterType: 'select', render: (r) => r.workSiteName },
    { key: 'days', header: 'Days', numeric: true, sortType: 'number', sortValue: (r) => r.daysRecorded, render: (r) => <span className={pagesStyles.monoCell}>{r.daysRecorded}</span> },
    { key: 'present', header: 'Present', numeric: true, sortType: 'number', sortValue: (r) => r.presentDays, render: (r) => <span className={pagesStyles.monoCell}>{r.presentDays}</span> },
    { key: 'late', header: 'Late', numeric: true, sortType: 'number', sortValue: (r) => r.lateDays, render: (r) => <span className={pagesStyles.monoCell}>{r.lateDays}</span> },
    { key: 'early', header: 'Early', numeric: true, sortType: 'number', sortValue: (r) => r.earlyDays, render: (r) => <span className={pagesStyles.monoCell}>{r.earlyDays}</span> },
    {
      key: 'hours',
      header: 'Worked Hrs',
      numeric: true,
      sortType: 'number',
      sortValue: (r) => r.workedMinutes,
      render: (r) => <span className={pagesStyles.monoCell}>{(r.workedMinutes / 60).toFixed(1)}h</span>,
    },
    {
      key: 'ot',
      header: 'Overtime Hrs',
      numeric: true,
      sortType: 'number',
      sortValue: (r) => r.overtimeMinutes,
      render: (r) => <span className={pagesStyles.monoCell}>{(r.overtimeMinutes / 60).toFixed(1)}h</span>,
    },
  ];

  return (
    <Card
      title={t.monthlySummaryTitle}
      action={
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            downloadCsvFile(
              `monthly-summary-${yearMonth}.csv`,
              ['Employee', 'EmployeeCode', 'Department', 'WorkSite', 'Days', 'PresentDays', 'LateDays', 'EarlyLeaveDays', 'WorkedHours', 'OvertimeHours'],
              aggregated.map((r) => [
                r.employeeName,
                r.employeeCode,
                r.department,
                r.workSiteName,
                r.daysRecorded,
                r.presentDays,
                r.lateDays,
                r.earlyDays,
                (r.workedMinutes / 60).toFixed(2),
                (r.overtimeMinutes / 60).toFixed(2),
              ]),
            )
          }
        >
          {t.exportCsv}
        </Button>
      }
    >
      {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
      <ReportHeader company={company} lang={lang} reportTitle={t.monthlySummaryTitle} subtitle={`${yearMonth} · ${aggregated.length} employee(s)`} />
      <div className={pagesStyles.toolbar}>
        <div className={pagesStyles.toolbarGroup}>
          <TextField id="ms-ym" type="month" label="Month" value={yearMonth} onChange={(e) => setYearMonth(e.target.value)} />
          <SelectField id="ms-site" label={t.site} value={siteFilter} onChange={(e) => setSiteFilter(e.target.value)}>
            <option value="">{t.filterAll}</option>
            {workSites.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </SelectField>
        </div>
      </div>
      <Table
        tableId="analytics-monthly"
        userId={user.userId}
        columns={columns}
        rows={aggregated}
        rowKey={(r) => r.employeeId}
        loading={loading}
        loadingText={t.loading}
        emptyText={t.emptyState}
      />
    </Card>
  );
}

export function TimesheetsPage({ lang, user, company, employees, workSites }: AnalyticsProps) {
  const t = translations[lang];
  const { yearMonth, setYearMonth, siteFilter, setSiteFilter, rows, loading, error } =
    useDailySummaryMetrics(user, employees, workSites, user.role === 'Employee');

  const sorted = useMemo(
    () => [...rows].sort((a, b) => b.summary.workDateLocal.localeCompare(a.summary.workDateLocal)),
    [rows],
  );

  const columns: Column<DailyMetricRow>[] = [
    {
      key: 'date',
      header: 'Date',
      sortType: 'date',
      sortValue: (r) => r.summary.workDateLocal,
      filterType: 'date',
      filterValue: (r) => r.summary.workDateLocal,
      render: (r) => <span className={pagesStyles.monoCell}>{r.summary.workDateLocal}</span>,
    },
    { key: 'emp', header: t.employee, render: (r) => r.employeeName },
    { key: 'site', header: t.site, filterType: 'select', render: (r) => r.workSiteName },
    {
      key: 'hrs',
      header: 'Regular (h)',
      numeric: true,
      sortType: 'number',
      sortValue: (r) => r.summary.workedMinutes,
      render: (r) => <span className={pagesStyles.monoCell}>{(r.summary.workedMinutes / 60).toFixed(2)}h</span>,
    },
    {
      key: 'ot',
      header: 'OT (h)',
      numeric: true,
      sortType: 'number',
      sortValue: (r) => r.summary.overtimeMinutes,
      render: (r) => <span className={pagesStyles.monoCell}>{(r.summary.overtimeMinutes / 60).toFixed(2)}h</span>,
    },
    {
      key: 'st',
      header: t.status,
      filterType: 'select',
      filterValue: (r) => r.summary.status,
      render: (r) => (
        <StatusText
          tone={r.summary.status === 'Present' ? 'success' : r.summary.status === 'MissingPunch' ? 'danger' : 'warning'}
          label={r.summary.status}
        />
      ),
    },
  ];

  return (
    <Card
      title={t.timesheetsTitle}
      action={
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            downloadCsvFile(
              `timesheets-${yearMonth}.csv`,
              ['Date', 'Employee', 'WorkSite', 'RegularHours', 'OvertimeHours', 'Status'],
              sorted.map((r) => [
                r.summary.workDateLocal,
                r.employeeName,
                r.workSiteName,
                (r.summary.workedMinutes / 60).toFixed(2),
                (r.summary.overtimeMinutes / 60).toFixed(2),
                r.summary.status,
              ]),
            )
          }
        >
          {t.exportCsv}
        </Button>
      }
    >
      {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
      <ReportHeader company={company} lang={lang} reportTitle={t.timesheetsTitle} subtitle={`${yearMonth} · ${sorted.length} timesheet row(s)`} />
      <div className={pagesStyles.toolbar}>
        <div className={pagesStyles.toolbarGroup}>
          <TextField id="ts-ym" type="month" label="Month" value={yearMonth} onChange={(e) => setYearMonth(e.target.value)} />
          {user.role !== 'Employee' && (
            <SelectField id="ts-site" label={t.site} value={siteFilter} onChange={(e) => setSiteFilter(e.target.value)}>
              <option value="">{t.filterAll}</option>
              {workSites.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </SelectField>
          )}
        </div>
      </div>
      <Table
        tableId="analytics-timesheets"
        userId={user.userId}
        columns={columns}
        rows={sorted}
        rowKey={(r) => r.summary.id}
        loading={loading}
        loadingText={t.loading}
        emptyText={t.emptyState}
      />
    </Card>
  );
}
