import express from 'express';
import ExcelJS from 'exceljs';
import type { AppContext } from '../app-context.ts';
import { getAllowedProjectIds, getVisibleTeamUserIds } from '../modules/identity.ts';
import { renderGenericTableReportPdf } from '../modules/pdf-engine.ts';
import { resolveEmployeeSchedule } from '../modules/scheduling.ts';
import { localDateInTimezone } from '../modules/bulk_attendance.ts';
import type { RequestPrincipal, RouterDeps } from './modules-router.ts';

function getMonthDates(yearMonth: string): string[] {
  const [yStr, mStr] = yearMonth.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const totalDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out: string[] = [];
  for (let d = 1; d <= totalDays; d++) {
    out.push(`${yStr}-${mStr}-${String(d).padStart(2, '0')}`);
  }
  return out;
}

function colIndexToExcelLetter(colOneBased: number): string {
  let n = colOneBased;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function fmtMinutesHHMM(mins: number): string {
  const m = Math.max(0, Math.round(mins));
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `${h}:${String(r).padStart(2, '0')}`;
}

export function createAttendanceReportRouter(params: {
  ctx: AppContext;
  authMiddleware: RouterDeps['authMiddleware'];
  requireModule: RouterDeps['requireModule'];
  requirePermission: RouterDeps['requirePermission'];
  asyncHandler: RouterDeps['asyncHandler'];
}): express.Router {
  const { ctx, authMiddleware, requireModule, requirePermission, asyncHandler } = params;
  const router = express.Router();

  const AVAILABLE_COLUMNS = [
    { key: 'employeeCode', label: 'Emp ID' },
    { key: 'fullName', label: 'Employee Name' },
    { key: 'department', label: 'Department' },
    { key: 'workSiteName', label: 'Project / Site' },
    { key: 'presentDays', label: 'P' },
    { key: 'lateDays', label: 'L' },
    { key: 'absentDays', label: 'A' },
    { key: 'leaveDays', label: 'V' },
    { key: 'holidayDays', label: 'H' },
    { key: 'offDays', label: 'O' },
    { key: 'workedHours', label: 'Worked Hrs' },
    { key: 'overtimeHours', label: 'OT Hrs' },
    { key: 'lateMinutes', label: 'Late Min' },
  ];

  async function buildAttendanceReportData(p: RequestPrincipal, query: Record<string, unknown>) {
    const cid = p.activeCompanyId;
    const store = ctx.getStore();
    const [company, employees, sites, allAttendance, savedPref] = await Promise.all([
      store.getCompanyById(cid),
      store.listEmployees(cid, '', ''),
      store.listWorkSites(cid),
      store.listAttendance(cid),
      store.getTableColumnPreference(cid, p.userId, 'attendance_report'),
    ]);

    const tz = company?.defaultTimezone || 'Asia/Riyadh';
    const todayLocal = localDateInTimezone(new Date(), tz);
    const mode: 'project' | 'department' = query.mode === 'department' ? 'department' : 'project';
    const yearMonth =
      typeof query.yearMonth === 'string' && /^\d{4}-\d{2}$/.test(query.yearMonth.trim())
        ? query.yearMonth.trim()
        : todayLocal.slice(0, 7);
    const reportType: 'attendance' | 'hourly' = query.reportType === 'hourly' ? 'hourly' : 'attendance';
    const hourFormat: 'decimal' | 'hhmm' | 'overtime' =
      query.hourFormat === 'hhmm' || query.hourFormat === 'overtime' ? query.hourFormat : 'decimal';

    const filterSites =
      typeof query.workSiteIds === 'string' && query.workSiteIds.trim()
        ? new Set(query.workSiteIds.split(',').map((s) => s.trim()).filter(Boolean))
        : null;
    const filterDepts =
      typeof query.departments === 'string' && query.departments.trim()
        ? new Set(query.departments.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
        : null;
    const searchQ = typeof query.q === 'string' ? query.q.trim().toLowerCase() : '';

    const requestedCols =
      typeof query.columns === 'string' && query.columns.trim()
        ? query.columns.split(',').map((c) => c.trim()).filter(Boolean)
        : null;

    const validColKeys = new Set(AVAILABLE_COLUMNS.map((c) => c.key));
    const visibleColumns = (
      requestedCols && requestedCols.length > 0
        ? requestedCols
        : savedPref?.visibleColumns && savedPref.visibleColumns.length > 0
          ? savedPref.visibleColumns
          : ['employeeCode', 'fullName', mode === 'department' ? 'department' : 'workSiteName', 'presentDays', 'lateDays', 'absentDays', 'workedHours', 'overtimeHours']
    ).filter((k) => validColKeys.has(k));

    if (requestedCols && requestedCols.length > 0) {
      await store.saveTableColumnPreference({
        id: `${cid}:${p.userId}:attendance_report`,
        companyId: cid,
        userId: p.userId,
        tableKey: 'attendance_report',
        visibleColumns,
        columnOrder: visibleColumns,
        updatedAtUtc: new Date().toISOString(),
      });
    }

    const allowedProjects = getAllowedProjectIds(p, employees);
    const visibleUsers = getVisibleTeamUserIds(p, employees);
    const siteMap = new Map(sites.map((s) => [s.id, s]));

    const filteredEmployees = employees
      .filter((emp) => {
        if (!emp.active) return false;
        if (visibleUsers && !visibleUsers.has(emp.userId)) return false;
        if (allowedProjects) {
          const inAllowed =
            allowedProjects.has(emp.workSiteId) ||
            (Array.isArray(emp.assignedProjectIds) && emp.assignedProjectIds.some((pid) => allowedProjects.has(pid)));
          if (!inAllowed) return false;
        }
        if (filterSites) {
          const inSite =
            filterSites.has(emp.workSiteId) ||
            (Array.isArray(emp.assignedProjectIds) && emp.assignedProjectIds.some((pid) => filterSites.has(pid)));
          if (!inSite) return false;
        }
        if (filterDepts && !filterDepts.has((emp.department || '').toLowerCase())) return false;
        if (searchQ) {
          const hay = `${emp.fullName} ${emp.employeeCode || ''} ${emp.department || ''} ${siteMap.get(emp.workSiteId)?.name || ''}`.toLowerCase();
          if (!hay.includes(searchQ)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const grpA = mode === 'department' ? (a.department || '') : (siteMap.get(a.workSiteId)?.name || '');
        const grpB = mode === 'department' ? (b.department || '') : (siteMap.get(b.workSiteId)?.name || '');
        if (grpA !== grpB) return grpA.localeCompare(grpB);
        return a.fullName.localeCompare(b.fullName);
      });

    const includeEmulator = Boolean(company?.allowEmulatorPunches);
    const isEmulatorAtt = (rec: { isEmulator?: boolean; source?: string; sourceLabel?: string }) =>
      Boolean(rec.isEmulator || rec.source === 'emulator' || rec.sourceLabel === 'Emulator (test)');

    const daysInMonth = getMonthDates(yearMonth);
    const activeAttendance = allAttendance.filter(
      (rec) => !rec.supersededAtUtc && (includeEmulator || !isEmulatorAtt(rec)),
    );
    const attIndex = new Map<string, (typeof activeAttendance)[number]>();
    for (const rec of activeAttendance) {
      const rTz = rec.siteTimezone || tz;
      const dStr = rec.workDateLocal || (rec.checkInUtc ? localDateInTimezone(new Date(rec.checkInUtc), rTz) : '');
      if (dStr.startsWith(yearMonth)) {
        const k = `${rec.employeeId}::${dStr}`;
        if (!attIndex.has(k) || !isEmulatorAtt(rec)) {
          attIndex.set(k, rec);
        }
      }
    }

    const nonEmulatorRawPunches = includeEmulator
      ? ctx.attendanceEngine.listPunches(cid)
      : ctx.attendanceEngine.listPunches(cid).filter((p) => !isEmulatorAtt(p));
    const hasRealPunchByDay = new Set(nonEmulatorRawPunches.map((p) => `${p.employeeId}::${p.workDateLocal}`));
    const allSummaries = ctx.attendanceEngine.listSummaries(cid, undefined, yearMonth);
    const summaryIndex = new Map(
      allSummaries
        .filter((s) => includeEmulator || hasRealPunchByDay.has(`${s.employeeId}::${s.workDateLocal}`))
        .map((s) => [`${s.employeeId}::${s.workDateLocal}`, s]),
    );
    const allLeaves = ctx.attendanceEngine.leaves.filter((l) => l.companyId === cid);

    const rows = filteredEmployees.map((emp) => {
      const site = siteMap.get(emp.workSiteId);
      const empLeaves = allLeaves.filter((l) => l.employeeId === emp.userId);
      const days: Record<
        string,
        { code: string; workedMinutes: number; overtimeMinutes: number; lateMinutes: number; source?: string }
      > = {};
      const totals = {
        presentDays: 0,
        absentDays: 0,
        lateDays: 0,
        leaveDays: 0,
        holidayDays: 0,
        offDays: 0,
        workedMinutes: 0,
        overtimeMinutes: 0,
        lateMinutes: 0,
      };

      for (const dStr of daysInMonth) {
        const rec = attIndex.get(`${emp.userId}::${dStr}`);
        const sum = summaryIndex.get(`${emp.userId}::${dStr}`);
        const onLeave = empLeaves.some((l) => dStr >= l.startDate && dStr <= l.endDate);
        const sched = resolveEmployeeSchedule({
          store: ctx.scheduling,
          companyId: cid,
          employeeId: emp.userId,
          dateStr: dStr,
          siteId: emp.workSiteId,
          companyWeekendDays: company?.weekendDays,
        });
        const expectedMin = Math.max(0, sched.expectedMinutes || 480);
        const isFuture = dStr > todayLocal;

        let code = isFuture ? '—' : 'A';
        let workedMinutes = 0;
        let lateMinutes = 0;
        let overtimeMinutes = 0;
        const source = rec?.sourceLabel || rec?.source;

        if (rec) {
          if (rec.bulkStatus === 'Off Day') {
            code = 'O';
          } else if (rec.bulkStatus === 'Absent') {
            code = 'A';
          } else {
            workedMinutes = rec.workedMinutes || sum?.workedMinutes || 0;
            lateMinutes = sum?.lateMinutes || 0;
            overtimeMinutes = Math.max(0, workedMinutes - expectedMin);
            if (rec.status === 'late' || (lateMinutes > 0 && !rec.bulkStatus && !rec.appealId)) {
              code = 'L';
            } else {
              code = 'P';
            }
          }
        } else if (onLeave || sum?.status === 'OnLeave') {
          code = 'V';
        } else if (sched.status === 'Holiday') {
          code = 'H';
        } else if (sched.status === 'WeeklyOff' || sched.status === 'RemoteOff') {
          code = 'O';
        } else if (sum) {
          workedMinutes = sum.workedMinutes;
          lateMinutes = sum.lateMinutes;
          overtimeMinutes = Math.max(0, workedMinutes - expectedMin);
          if (sum.status === 'Present') code = 'P';
          else if (sum.status === 'Late' || sum.status === 'EarlyLeave' || sum.status === 'HalfDay') code = 'L';
          else if (sum.status === 'Holiday') code = 'H';
          else if (sum.status === 'WeeklyOff') code = 'O';
          else if (!isFuture) code = 'A';
        }

        if (code === 'P') totals.presentDays += 1;
        else if (code === 'L') totals.lateDays += 1;
        else if (code === 'A' && !isFuture) totals.absentDays += 1;
        else if (code === 'V') totals.leaveDays += 1;
        else if (code === 'H') totals.holidayDays += 1;
        else if (code === 'O') totals.offDays += 1;

        totals.workedMinutes += workedMinutes;
        totals.overtimeMinutes += overtimeMinutes;
        totals.lateMinutes += lateMinutes;

        days[dStr] = { code, workedMinutes, overtimeMinutes, lateMinutes, source };
      }

      return {
        employeeId: emp.id,
        employeeCode: emp.employeeCode || emp.id,
        fullName: emp.fullName,
        department: emp.department || 'General',
        workSiteId: emp.workSiteId,
        workSiteName: site?.name || (emp.workSiteId ? emp.workSiteId : 'No project'),
        days,
        totals,
      };
    });

    return {
      company,
      mode,
      yearMonth,
      reportType,
      hourFormat,
      daysInMonth,
      availableColumns: AVAILABLE_COLUMNS,
      visibleColumns,
      rows,
    };
  }

  router.get(
    '/attendance/report',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:report_read'),
    asyncHandler(async (req, res) => {
      const data = await buildAttendanceReportData(req.principal!, req.query as Record<string, unknown>);
      const freshness = await ctx.reportingStore
        .resolveFreshnessForCompany(req.principal!.activeCompanyId)
        .catch(() => null);
      res.json({
        mode: data.mode,
        yearMonth: data.yearMonth,
        reportType: data.reportType,
        hourFormat: data.hourFormat,
        daysInMonth: data.daysInMonth,
        availableColumns: data.availableColumns,
        visibleColumns: data.visibleColumns,
        rows: data.rows,
        ...(freshness
          ? {
              dataSource: freshness.dataSource,
              dataAsOfUtc: freshness.dataAsOfUtc,
              dataAsOfLabel: freshness.dataAsOfLabel,
              ...(freshness.staleFallbackReason ? { staleFallbackReason: freshness.staleFallbackReason } : {}),
            }
          : {}),
      });
    }),
  );

  router.get(
    '/attendance/report/pdf',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:report_read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const data = await buildAttendanceReportData(p, req.query as Record<string, unknown>);
      const company = data.company;
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }

      const dayColumns = data.daysInMonth.map((dStr) => ({
        key: `d_${dStr}`,
        header: dStr.slice(8, 10),
        widthWeight: 0.45,
        align: 'center' as const,
      }));

      const metaColMap = new Map(AVAILABLE_COLUMNS.map((c) => [c.key, c]));
      const leftCols = data.visibleColumns
        .filter((k) => ['employeeCode', 'fullName', 'department', 'workSiteName'].includes(k))
        .map((k) => ({
          key: k,
          header: metaColMap.get(k)?.label || k,
          widthWeight: k === 'fullName' ? 2.2 : k === 'workSiteName' ? 1.5 : 1.0,
          align: 'left' as const,
        }));
      const rightCols = data.visibleColumns
        .filter((k) => !['employeeCode', 'fullName', 'department', 'workSiteName'].includes(k))
        .map((k) => ({
          key: k,
          header: metaColMap.get(k)?.label || k,
          widthWeight: 0.7,
          align: 'right' as const,
        }));

      const pdfColumns = [...leftCols, ...dayColumns, ...rightCols];
      const formatDayCell = (cell: { code: string; workedMinutes: number; overtimeMinutes: number }) => {
        if (data.reportType === 'attendance') return cell.code;
        const mins = data.hourFormat === 'overtime' ? cell.overtimeMinutes : cell.workedMinutes;
        if (mins <= 0) return '—';
        if (data.hourFormat === 'hhmm') return fmtMinutesHHMM(mins);
        return (mins / 60).toFixed(1);
      };

      const pdfRows = data.rows.map((r) => {
        const out: Record<string, string | number> = {
          employeeCode: r.employeeCode,
          fullName: r.fullName,
          department: r.department,
          workSiteName: r.workSiteName,
          presentDays: r.totals.presentDays,
          lateDays: r.totals.lateDays,
          absentDays: r.totals.absentDays,
          leaveDays: r.totals.leaveDays,
          holidayDays: r.totals.holidayDays,
          offDays: r.totals.offDays,
          workedHours: (r.totals.workedMinutes / 60).toFixed(1),
          overtimeHours: (r.totals.overtimeMinutes / 60).toFixed(1),
          lateMinutes: r.totals.lateMinutes,
        };
        for (const dStr of data.daysInMonth) {
          out[`d_${dStr}`] = formatDayCell(r.days[dStr]);
        }
        return out;
      });

      const grandTotals: Record<string, string | number> = {
        employeeCode: 'TOTAL',
        fullName: `${data.rows.length} employees`,
        department: '',
        workSiteName: '',
        presentDays: data.rows.reduce((s, r) => s + r.totals.presentDays, 0),
        lateDays: data.rows.reduce((s, r) => s + r.totals.lateDays, 0),
        absentDays: data.rows.reduce((s, r) => s + r.totals.absentDays, 0),
        leaveDays: data.rows.reduce((s, r) => s + r.totals.leaveDays, 0),
        holidayDays: data.rows.reduce((s, r) => s + r.totals.holidayDays, 0),
        offDays: data.rows.reduce((s, r) => s + r.totals.offDays, 0),
        workedHours: (data.rows.reduce((s, r) => s + r.totals.workedMinutes, 0) / 60).toFixed(1),
        overtimeHours: (data.rows.reduce((s, r) => s + r.totals.overtimeMinutes, 0) / 60).toFixed(1),
        lateMinutes: data.rows.reduce((s, r) => s + r.totals.lateMinutes, 0),
      };

      const pdfBuffer = await renderGenericTableReportPdf({
        company: {
          id: company.id,
          name: company.name,
          nameAr: company.nameAr,
          logoFileId: company.logoFileId,
          logoDataUrl: company.logoDataUrl,
        },
        fileStorage: ctx.fileStorage,
        title: `Monthly Attendance Report (${data.mode === 'department' ? 'Department Wise' : 'Project Wise'}) — ${data.yearMonth}`,
        subtitle: `Format: ${data.reportType === 'hourly' ? `Hourly (${data.hourFormat})` : 'Daily Status Codes (P=Present, L=Late, A=Absent, V=Leave, H=Holiday, O=Off)'}`,
        filtersSummary: `Month: ${data.yearMonth} · Rows: ${data.rows.length}`,
        preparedBy: p.fullName,
        paperSize: 'A3',
        orientation: 'landscape',
        columns: pdfColumns,
        rows: pdfRows,
        totalsRow: grandTotals,
        footerNote: 'Strict Black & White A3 Landscape Attendance Register',
      });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', `inline; filename="attendance-report-${data.mode}-${data.yearMonth}.pdf"`);
      res.send(pdfBuffer);
    }),
  );

  router.get(
    '/attendance/report/excel',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:report_read'),
    asyncHandler(async (req, res) => {
      const data = await buildAttendanceReportData(req.principal!, req.query as Record<string, unknown>);
      const companyName = data.company?.name || 'Company';

      const wb = new ExcelJS.Workbook();
      wb.creator = req.principal!.fullName;
      wb.created = new Date();
      const ws = wb.addWorksheet(`Attendance ${data.yearMonth}`, {
        views: [{ state: 'frozen', xSplit: 4, ySplit: 4 }],
        pageSetup: { paperSize: 8 as ExcelJS.PaperSize, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
      });

      ws.getCell('A1').value = `${companyName} — Attendance Report (${data.mode === 'department' ? 'Department Wise' : 'Project Wise'})`;
      ws.getCell('A1').font = { bold: true, size: 14 };
      ws.getCell('A2').value = `Month: ${data.yearMonth} | Report Type: ${data.reportType} (${data.hourFormat}) | Generated: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
      ws.getCell('A2').font = { size: 10 };

      const baseHeaders = ['Emp ID', 'Employee Name', 'Department', 'Project / Site'];
      const dayHeaders = data.daysInMonth.map((d) => d.slice(8, 10));
      const summaryHeaders = ['P', 'L', 'A', 'V', 'H', 'O', 'Total Hrs', 'OT Hrs'];
      const headerLabels = [...baseHeaders, ...dayHeaders, ...summaryHeaders];

      const headerRow = ws.getRow(4);
      headerRow.values = headerLabels;
      headerRow.font = { bold: true, size: 10 };
      headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
      headerRow.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FF000000' } },
          bottom: { style: 'thin', color: { argb: 'FF000000' } },
          left: { style: 'thin', color: { argb: 'FFCCCCCC' } },
          right: { style: 'thin', color: { argb: 'FFCCCCCC' } },
        };
      });

      const dayStartColIdx = 5;
      const dayEndColIdx = 4 + data.daysInMonth.length;
      const dayStartCol = colIndexToExcelLetter(dayStartColIdx);
      const dayEndCol = colIndexToExcelLetter(dayEndColIdx);

      data.rows.forEach((r, idx) => {
        const excelRowNum = 5 + idx;
        const rowVals: Array<string | number | { formula: string; result?: number }> = [
          r.employeeCode,
          r.fullName,
          r.department,
          r.workSiteName,
        ];
        for (const dStr of data.daysInMonth) {
          const cell = r.days[dStr];
          if (data.reportType === 'attendance') {
            rowVals.push(cell.code);
          } else if (data.hourFormat === 'overtime') {
            rowVals.push(Number((cell.overtimeMinutes / 60).toFixed(2)));
          } else {
            rowVals.push(Number((cell.workedMinutes / 60).toFixed(2)));
          }
        }

        const rangeRef = `${dayStartCol}${excelRowNum}:${dayEndCol}${excelRowNum}`;
        if (data.reportType === 'attendance') {
          rowVals.push(
            { formula: `COUNTIF(${rangeRef},"P")`, result: r.totals.presentDays },
            { formula: `COUNTIF(${rangeRef},"L")`, result: r.totals.lateDays },
            { formula: `COUNTIF(${rangeRef},"A")`, result: r.totals.absentDays },
            { formula: `COUNTIF(${rangeRef},"V")`, result: r.totals.leaveDays },
            { formula: `COUNTIF(${rangeRef},"H")`, result: r.totals.holidayDays },
            { formula: `COUNTIF(${rangeRef},"O")`, result: r.totals.offDays },
            Number((r.totals.workedMinutes / 60).toFixed(2)),
            Number((r.totals.overtimeMinutes / 60).toFixed(2)),
          );
        } else {
          rowVals.push(
            r.totals.presentDays,
            r.totals.lateDays,
            r.totals.absentDays,
            r.totals.leaveDays,
            r.totals.holidayDays,
            r.totals.offDays,
            { formula: `SUM(${rangeRef})`, result: Number((r.totals.workedMinutes / 60).toFixed(2)) },
            Number((r.totals.overtimeMinutes / 60).toFixed(2)),
          );
        }

        const rowObj = ws.getRow(excelRowNum);
        rowObj.values = rowVals;
        rowObj.font = { size: 10 };
      });

      const lastDataRow = 4 + data.rows.length;
      const totalRowNum = lastDataRow + 1;
      const totalRow = ws.getRow(totalRowNum);
      totalRow.getCell(1).value = 'TOTAL';
      totalRow.getCell(2).value = `${data.rows.length} employees`;
      for (let sIdx = 0; sIdx < summaryHeaders.length; sIdx++) {
        const colIdx = dayEndColIdx + 1 + sIdx;
        const colLet = colIndexToExcelLetter(colIdx);
        if (data.rows.length > 0) {
          totalRow.getCell(colIdx).value = {
            formula: `SUM(${colLet}5:${colLet}${lastDataRow})`,
          };
        } else {
          totalRow.getCell(colIdx).value = 0;
        }
      }
      totalRow.font = { bold: true, size: 10 };
      totalRow.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE5E7EB' } };
        cell.border = { top: { style: 'medium', color: { argb: 'FF000000' } } };
      });

      ws.getColumn(1).width = 14;
      ws.getColumn(2).width = 24;
      ws.getColumn(3).width = 16;
      ws.getColumn(4).width = 20;
      for (let c = dayStartColIdx; c <= dayEndColIdx; c++) ws.getColumn(c).width = 5.2;
      for (let c = dayEndColIdx + 1; c <= dayEndColIdx + summaryHeaders.length; c++) ws.getColumn(c).width = 9.5;

      const buffer = await wb.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', `attachment; filename="attendance-report-${data.mode}-${data.yearMonth}.xlsx"`);
      res.send(Buffer.from(buffer));
    }),
  );

  return router;
}
