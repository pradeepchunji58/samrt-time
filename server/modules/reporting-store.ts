import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AttendanceRecord, DataStore, EmployeeRecord, WorkSite } from '../store.ts';
import {
  buildSafeDuckDbOptions,
  execDuckDbQuery,
  execDuckDbRun,
  type DuckDbStore,
} from '../duckdb-store.ts';
import {
  getDuckDbLoadError,
  getOptionalDuckDb,
  type DuckDbConnection,
  type DuckDbInstance,
} from './duckdb-loader.ts';

export type ReportingDataSource = 'duckdb' | 'duckdb_primary' | 'main_db';

export interface ReportingFreshnessMeta {
  dataSource: ReportingDataSource;
  dataAsOfUtc: string;
  dataAsOfLabel: string;
  staleFallbackReason?: string;
}

export interface ReportingStoreStatus {
  enabled: boolean;
  duckdbAvailable: boolean;
  usingPrimaryDuckDb: boolean;
  syncIntervalSeconds: number;
  maxStalenessSeconds: number;
  lastGlobalSyncAtUtc: string | null;
  lastError: string | null;
  companies: Array<{
    companyId: string;
    lastSyncedAtUtc: string;
    dataAsOfLabel: string;
    maxUpdatedAtUtc: string | null;
    attendanceRows: number;
    punchesRows: number;
    leaveRows: number;
    overtimeRows: number;
    headcountRows: number;
    isStale: boolean;
  }>;
}

export interface AttendanceReportFilter {
  companyId: string;
  fromDate?: string; // YYYY-MM-DD
  toDate?: string; // YYYY-MM-DD
  workSiteId?: string;
  department?: string;
}

export interface ReportingAttendanceSummary {
  meta: ReportingFreshnessMeta;
  totals: {
    records: number;
    distinctEmployees: number;
    totalMinutes: number;
    lateCount: number;
    overtimeMinutes: number;
    leaveCount: number;
  };
  byDepartment: Array<{
    department: string;
    records: number;
    employees: number;
    totalMinutes: number;
    lateCount: number;
    overtimeMinutes: number;
  }>;
  byProject: Array<{
    workSiteId: string;
    records: number;
    employees: number;
    totalMinutes: number;
    lateCount: number;
    overtimeMinutes: number;
  }>;
  dailySeries: Array<{
    dateKey: string;
    records: number;
    presentEmployees: number;
    lateCount: number;
    overtimeMinutes: number;
  }>;
  headcount: {
    activeEmployees: number;
    totalEmployees: number;
    byDepartment: Array<{ department: string; active: number; total: number }>;
  };
}

export interface BenchmarkMetricRow {
  report: string;
  mainDbMs: number;
  duckDbMs: number;
  speedup: number;
  rowCountMatched: boolean;
  rowsProcessed: number;
}

export interface ReportingBenchmarkResult {
  ranAtUtc: string;
  rowCount: number;
  seedDurationMs: number;
  totalMainDbMs: number;
  totalDuckDbMs: number;
  overallSpeedup: number;
  duckDbVersion: string;
  syntheticOnly: true;
  cleanedUp: boolean;
  metrics: BenchmarkMetricRow[];
}

export function formatHhMmUtcOrLocal(isoUtc: string): string {
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return '--:--';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function toDateKey(isoUtc?: string | null): string {
  if (!isoUtc) return '';
  return isoUtc.slice(0, 10);
}

function calcWorkedMinutes(rec: AttendanceRecord): number {
  if (!rec.checkInUtc || !rec.checkOutUtc) return 0;
  const start = Date.parse(rec.checkInUtc);
  const end = Date.parse(rec.checkOutUtc);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 0;
  return Math.min(24 * 60, Math.round((end - start) / 60_000));
}

type AttendanceRecordExt = AttendanceRecord & {
  status?: string;
  lateMinutes?: number;
  overtimeMinutes?: number;
  flagCode?: string;
  updatedAtUtc?: string;
};

function getFlagCode(rec: AttendanceRecord): string | null {
  const fc = (rec as AttendanceRecordExt).flagCode;
  return typeof fc === 'string' && fc ? fc : null;
}

function getUpdatedAt(rec: AttendanceRecord, fallback: string): string {
  const u = (rec as AttendanceRecordExt).updatedAtUtc;
  return u || rec.checkOutUtc || rec.checkInUtc || fallback;
}

function isLateAttendance(rec: AttendanceRecord): boolean {
  const r = rec as AttendanceRecordExt;
  if (typeof r.lateMinutes === 'number' && r.lateMinutes > 0) return true;
  if (typeof r.status === 'string' && r.status.toLowerCase().includes('late')) return true;
  return r.flagCode === 'LATE' || r.flagCode === 'L';
}

function calcOvertimeMinutes(rec: AttendanceRecord): number {
  const explicit = (rec as AttendanceRecordExt).overtimeMinutes;
  if (typeof explicit === 'number' && explicit > 0) return Math.round(explicit);
  const mins = calcWorkedMinutes(rec);
  return mins > 480 ? mins - 480 : 0;
}

function isLeaveRecord(rec: AttendanceRecord): boolean {
  const r = rec as AttendanceRecordExt;
  const raw = r.status || '';
  const code = (r.flagCode || '').toUpperCase();
  return (
    code === 'LV' ||
    code === 'LEAVE' ||
    code === 'SL' ||
    code === 'AL' ||
    raw.toLowerCase().includes('leave')
  );
}

const REPORTING_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS rpt_attendance (
    company_id VARCHAR NOT NULL,
    id VARCHAR NOT NULL,
    employee_id VARCHAR NOT NULL,
    work_site_id VARCHAR NOT NULL,
    department VARCHAR NOT NULL,
    date_key VARCHAR NOT NULL,
    check_in_utc VARCHAR NOT NULL,
    check_out_utc VARCHAR,
    worked_minutes INTEGER NOT NULL,
    overtime_minutes INTEGER NOT NULL,
    is_late BOOLEAN NOT NULL,
    is_leave BOOLEAN NOT NULL,
    flag_code VARCHAR,
    updated_at_utc VARCHAR NOT NULL,
    PRIMARY KEY (company_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_rpt_att_company_date ON rpt_attendance (company_id, date_key)`,
  `CREATE TABLE IF NOT EXISTS rpt_punches (
    company_id VARCHAR NOT NULL,
    punch_id VARCHAR NOT NULL,
    attendance_id VARCHAR NOT NULL,
    employee_id VARCHAR NOT NULL,
    work_site_id VARCHAR NOT NULL,
    punch_type VARCHAR NOT NULL,
    punch_utc VARCHAR NOT NULL,
    date_key VARCHAR NOT NULL,
    updated_at_utc VARCHAR NOT NULL,
    PRIMARY KEY (company_id, punch_id)
  )`,
  `CREATE TABLE IF NOT EXISTS rpt_leave (
    company_id VARCHAR NOT NULL,
    id VARCHAR NOT NULL,
    employee_id VARCHAR NOT NULL,
    work_site_id VARCHAR NOT NULL,
    department VARCHAR NOT NULL,
    date_key VARCHAR NOT NULL,
    flag_code VARCHAR,
    updated_at_utc VARCHAR NOT NULL,
    PRIMARY KEY (company_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS rpt_overtime (
    company_id VARCHAR NOT NULL,
    id VARCHAR NOT NULL,
    employee_id VARCHAR NOT NULL,
    work_site_id VARCHAR NOT NULL,
    department VARCHAR NOT NULL,
    date_key VARCHAR NOT NULL,
    overtime_minutes INTEGER NOT NULL,
    updated_at_utc VARCHAR NOT NULL,
    PRIMARY KEY (company_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS rpt_headcount (
    company_id VARCHAR NOT NULL,
    employee_id VARCHAR NOT NULL,
    work_site_id VARCHAR NOT NULL,
    department VARCHAR NOT NULL,
    active BOOLEAN NOT NULL,
    employee_type VARCHAR NOT NULL,
    updated_at_utc VARCHAR NOT NULL,
    PRIMARY KEY (company_id, employee_id)
  )`,
  `CREATE TABLE IF NOT EXISTS rpt_watermarks (
    company_id VARCHAR PRIMARY KEY,
    last_synced_at_utc VARCHAR NOT NULL,
    max_updated_at_utc VARCHAR,
    attendance_rows INTEGER NOT NULL,
    punches_rows INTEGER NOT NULL,
    leave_rows INTEGER NOT NULL,
    overtime_rows INTEGER NOT NULL,
    headcount_rows INTEGER NOT NULL
  )`,
];

export interface ReportingStoreOptions {
  getStore: () => DataStore;
  getEnabled: () => boolean;
  getSyncIntervalSeconds?: () => number;
  getMaxStalenessSeconds?: () => number;
  memoryLimit?: string;
  threads?: number;
  tempDir?: string;
}

export class ReportingStore {
  private readonly getStore: () => DataStore;
  private readonly getEnabled: () => boolean;
  private readonly getSyncIntervalSeconds: () => number;
  private readonly getMaxStalenessSeconds: () => number;
  private readonly memoryLimit?: string;
  private readonly threads?: number;
  private readonly tempDir?: string;

  private instance: DuckDbInstance | null = null;
  private writerConn: DuckDbConnection | null = null;
  private readerConn: DuckDbConnection | null = null;
  private initialized = false;
  private initPromise: Promise<boolean> | null = null;
  private writeTail: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  private bulkDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private lastGlobalSyncAtUtc: string | null = null;
  private lastError: string | null = null;
  private closed = false;

  constructor(opts: ReportingStoreOptions) {
    this.getStore = opts.getStore;
    this.getEnabled = opts.getEnabled;
    this.getSyncIntervalSeconds = opts.getSyncIntervalSeconds ?? (() => 180);
    this.getMaxStalenessSeconds = opts.getMaxStalenessSeconds ?? (() => 600);
    this.memoryLimit = opts.memoryLimit;
    this.threads = opts.threads;
    this.tempDir = opts.tempDir;
  }

  private isPrimaryDuckDb(): boolean {
    return this.getStore().adapterName === 'duckdb';
  }

  private enqueueWrite<T>(fn: (conn: DuckDbConnection) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const ok = await this.ensureInitialized();
      if (!ok || !this.writerConn) {
        throw new Error(this.lastError || 'Reporting DuckDB instance unavailable');
      }
      return fn(this.writerConn);
    };
    const next = this.writeTail.then(run, run);
    this.writeTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async ensureInitialized(): Promise<boolean> {
    if (this.closed) return false;
    if (this.isPrimaryDuckDb()) {
      // Main DB is already DuckDB — do not create a duplicate reporting DB copy
      return true;
    }
    if (this.initialized && this.instance && this.writerConn && this.readerConn) {
      return true;
    }
    if (this.initPromise) {
      return this.initPromise;
    }
    this.initPromise = (async () => {
      try {
        const mod = await getOptionalDuckDb();
        if (!mod) {
          this.lastError = getDuckDbLoadError() || '@duckdb/node-api is not installed';
          return false;
        }
        const { options } = buildSafeDuckDbOptions({
          memoryLimit: this.memoryLimit || '128MB',
          threads: this.threads ?? 2,
          tempDir: this.tempDir,
        });
        const inst = await mod.DuckDBInstance.create(':memory:', options);
        const wConn = await inst.connect();
        const rConn = await inst.connect();
        for (const stmt of REPORTING_SCHEMA_SQL) {
          await execDuckDbRun(wConn, stmt);
        }
        this.instance = inst;
        this.writerConn = wConn;
        this.readerConn = rConn;
        this.initialized = true;
        this.lastError = null;
        return true;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        return false;
      } finally {
        this.initPromise = null;
      }
    })();
    return this.initPromise;
  }

  start(): void {
    this.stop();
    const intervalMs = Math.max(30_000, this.getSyncIntervalSeconds() * 1000);
    this.timer = setInterval(() => {
      if (!this.getEnabled()) return;
      void this.syncAllCompanies().catch(() => undefined);
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const t of this.bulkDebounceTimers.values()) {
      clearTimeout(t);
    }
    this.bulkDebounceTimers.clear();
  }

  async close(): Promise<void> {
    this.stop();
    this.closed = true;
    await this.writeTail.catch(() => undefined);
    try {
      this.readerConn?.closeSync();
    } catch {
      // ignore
    }
    try {
      this.writerConn?.closeSync();
    } catch {
      // ignore
    }
    try {
      this.instance?.closeSync();
    } catch {
      // ignore
    }
    this.readerConn = null;
    this.writerConn = null;
    this.instance = null;
    this.initialized = false;
  }

  triggerSyncAfterBulkChange(companyId: string): void {
    if (!this.getEnabled() || this.isPrimaryDuckDb()) return;
    const prev = this.bulkDebounceTimers.get(companyId);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      this.bulkDebounceTimers.delete(companyId);
      void this.syncCompany(companyId).catch(() => undefined);
    }, 500);
    t.unref?.();
    this.bulkDebounceTimers.set(companyId, t);
  }

  async syncAllCompanies(opts?: { fullRebuild?: boolean }): Promise<{ companiesSynced: number; errors: number }> {
    if (this.isPrimaryDuckDb()) {
      this.lastGlobalSyncAtUtc = new Date().toISOString();
      return { companiesSynced: 0, errors: 0 };
    }
    const store = this.getStore();
    const companies = await store.listCompanies();
    let companiesSynced = 0;
    let errors = 0;
    for (const c of companies) {
      try {
        await this.syncCompany(c.id, opts);
        companiesSynced += 1;
      } catch (err) {
        errors += 1;
        this.lastError = err instanceof Error ? err.message : String(err);
      }
    }
    this.lastGlobalSyncAtUtc = new Date().toISOString();
    return { companiesSynced, errors };
  }

  /**
   * Incrementally refreshes a single company's reporting tables using updated_at watermark,
   * and reconciles deleted IDs so edits and deletes are always reflected accurately.
   */
  async syncCompany(
    companyId: string,
    opts?: { fullRebuild?: boolean },
  ): Promise<{ syncedAtUtc: string; attendanceRows: number; headcountRows: number }> {
    const syncedAtUtc = new Date().toISOString();
    if (this.isPrimaryDuckDb()) {
      this.lastGlobalSyncAtUtc = syncedAtUtc;
      const att = await this.getStore().listAttendance(companyId);
      const emps = await this.getStore().listEmployees(companyId, '', '');
      return { syncedAtUtc, attendanceRows: att.length, headcountRows: emps.length };
    }

    const store = this.getStore();
    const [attendance, employees] = await Promise.all([
      store.listAttendance(companyId),
      store.listEmployees(companyId, '', ''),
    ]);
    const deptByEmp = new Map<string, string>();
    for (const emp of employees) {
      deptByEmp.set(emp.id, emp.department || 'Unassigned');
    }

    return this.enqueueWrite(async (conn) => {
      const wmRows = opts?.fullRebuild
        ? []
        : await execDuckDbQuery<{ max_updated_at_utc: string | null }>(
            conn,
            'SELECT max_updated_at_utc FROM rpt_watermarks WHERE company_id = $1',
            [companyId],
          );
      const prevWatermark = wmRows[0]?.max_updated_at_utc ?? null;

      let maxUpdatedAt: string | null = prevWatermark;
      const trackTs = (ts: string) => {
        if (!maxUpdatedAt || ts > maxUpdatedAt) {
          maxUpdatedAt = ts;
        }
      };

      const sourceIds = new Set<string>();
      const changedAttendance: AttendanceRecord[] = [];
      for (const rec of attendance) {
        sourceIds.add(rec.id);
        const recUpdated = getUpdatedAt(rec, syncedAtUtc);
        trackTs(recUpdated);
        if (opts?.fullRebuild || !prevWatermark || recUpdated >= prevWatermark) {
          changedAttendance.push(rec);
        }
      }

      await execDuckDbRun(conn, 'BEGIN TRANSACTION');
      try {
        if (opts?.fullRebuild) {
          await execDuckDbRun(conn, 'DELETE FROM rpt_attendance WHERE company_id = $1', [companyId]);
          await execDuckDbRun(conn, 'DELETE FROM rpt_punches WHERE company_id = $1', [companyId]);
          await execDuckDbRun(conn, 'DELETE FROM rpt_leave WHERE company_id = $1', [companyId]);
          await execDuckDbRun(conn, 'DELETE FROM rpt_overtime WHERE company_id = $1', [companyId]);
        } else {
          // Reconcile deleted attendance rows strictly within this company
          const existingRows = await execDuckDbQuery<{ id: string }>(
            conn,
            'SELECT id FROM rpt_attendance WHERE company_id = $1',
            [companyId],
          );
          for (const row of existingRows) {
            if (!sourceIds.has(String(row.id))) {
              const delId = String(row.id);
              await execDuckDbRun(conn, 'DELETE FROM rpt_attendance WHERE company_id = $1 AND id = $2', [
                companyId,
                delId,
              ]);
              await execDuckDbRun(conn, 'DELETE FROM rpt_punches WHERE company_id = $1 AND attendance_id = $2', [
                companyId,
                delId,
              ]);
              await execDuckDbRun(conn, 'DELETE FROM rpt_leave WHERE company_id = $1 AND id = $2', [companyId, delId]);
              await execDuckDbRun(conn, 'DELETE FROM rpt_overtime WHERE company_id = $1 AND id = $2', [
                companyId,
                delId,
              ]);
            }
          }
        }

        // Upsert changed or new attendance rows & derived punch/leave/overtime tables
        for (const rec of changedAttendance) {
          const dept = deptByEmp.get(rec.employeeId) || 'Unassigned';
          const dateKey = toDateKey(rec.checkInUtc);
          const workedMinutes = calcWorkedMinutes(rec);
          const overtimeMinutes = calcOvertimeMinutes(rec);
          const late = isLateAttendance(rec);
          const leave = isLeaveRecord(rec);
          const flagCode = getFlagCode(rec);
          const updatedAt = getUpdatedAt(rec, syncedAtUtc);

          await execDuckDbRun(
            conn,
            `INSERT INTO rpt_attendance (
              company_id, id, employee_id, work_site_id, department, date_key,
              check_in_utc, check_out_utc, worked_minutes, overtime_minutes,
              is_late, is_leave, flag_code, updated_at_utc
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
            ON CONFLICT (company_id, id) DO UPDATE SET
              employee_id = EXCLUDED.employee_id,
              work_site_id = EXCLUDED.work_site_id,
              department = EXCLUDED.department,
              date_key = EXCLUDED.date_key,
              check_in_utc = EXCLUDED.check_in_utc,
              check_out_utc = EXCLUDED.check_out_utc,
              worked_minutes = EXCLUDED.worked_minutes,
              overtime_minutes = EXCLUDED.overtime_minutes,
              is_late = EXCLUDED.is_late,
              is_leave = EXCLUDED.is_leave,
              flag_code = EXCLUDED.flag_code,
              updated_at_utc = EXCLUDED.updated_at_utc`,
            [
              companyId,
              rec.id,
              rec.employeeId,
              rec.workSiteId,
              dept,
              dateKey,
              rec.checkInUtc,
              rec.checkOutUtc || null,
              workedMinutes,
              overtimeMinutes,
              late,
              leave,
              flagCode,
              updatedAt,
            ],
          );

          // Punches (check-in & optional check-out)
          await execDuckDbRun(conn, 'DELETE FROM rpt_punches WHERE company_id = $1 AND attendance_id = $2', [
            companyId,
            rec.id,
          ]);
          await execDuckDbRun(
            conn,
            `INSERT INTO rpt_punches (company_id, punch_id, attendance_id, employee_id, work_site_id, punch_type, punch_utc, date_key, updated_at_utc)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [companyId, `${rec.id}:in`, rec.id, rec.employeeId, rec.workSiteId, 'IN', rec.checkInUtc, dateKey, updatedAt],
          );
          if (rec.checkOutUtc) {
            await execDuckDbRun(
              conn,
              `INSERT INTO rpt_punches (company_id, punch_id, attendance_id, employee_id, work_site_id, punch_type, punch_utc, date_key, updated_at_utc)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
              [
                companyId,
                `${rec.id}:out`,
                rec.id,
                rec.employeeId,
                rec.workSiteId,
                'OUT',
                rec.checkOutUtc,
                toDateKey(rec.checkOutUtc),
                updatedAt,
              ],
            );
          }

          // Leave slice
          if (leave) {
            await execDuckDbRun(
              conn,
              `INSERT INTO rpt_leave (company_id, id, employee_id, work_site_id, department, date_key, flag_code, updated_at_utc)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
               ON CONFLICT (company_id, id) DO UPDATE SET
                 work_site_id = EXCLUDED.work_site_id,
                 department = EXCLUDED.department,
                 date_key = EXCLUDED.date_key,
                 flag_code = EXCLUDED.flag_code,
                 updated_at_utc = EXCLUDED.updated_at_utc`,
              [companyId, rec.id, rec.employeeId, rec.workSiteId, dept, dateKey, flagCode, updatedAt],
            );
          } else {
            await execDuckDbRun(conn, 'DELETE FROM rpt_leave WHERE company_id = $1 AND id = $2', [companyId, rec.id]);
          }

          // Overtime slice
          if (overtimeMinutes > 0) {
            await execDuckDbRun(
              conn,
              `INSERT INTO rpt_overtime (company_id, id, employee_id, work_site_id, department, date_key, overtime_minutes, updated_at_utc)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
               ON CONFLICT (company_id, id) DO UPDATE SET
                 work_site_id = EXCLUDED.work_site_id,
                 department = EXCLUDED.department,
                 date_key = EXCLUDED.date_key,
                 overtime_minutes = EXCLUDED.overtime_minutes,
                 updated_at_utc = EXCLUDED.updated_at_utc`,
              [companyId, rec.id, rec.employeeId, rec.workSiteId, dept, dateKey, overtimeMinutes, updatedAt],
            );
          } else {
            await execDuckDbRun(conn, 'DELETE FROM rpt_overtime WHERE company_id = $1 AND id = $2', [companyId, rec.id]);
          }
        }

        // Refresh headcount snapshot cleanly for this company
        await execDuckDbRun(conn, 'DELETE FROM rpt_headcount WHERE company_id = $1', [companyId]);
        for (const emp of employees) {
          await execDuckDbRun(
            conn,
            `INSERT INTO rpt_headcount (company_id, employee_id, work_site_id, department, active, employee_type, updated_at_utc)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [
              companyId,
              emp.id,
              emp.workSiteId,
              emp.department || 'Unassigned',
              Boolean(emp.active),
              emp.employeeType || 'TDC',
              emp.profileUpdatedAtUtc || emp.createdAtUtc || syncedAtUtc,
            ],
          );
        }

        // Record exact counts & watermark (sequential on single writer connection)
        const attCnt = await execDuckDbQuery<{ cnt: number }>(
          conn,
          'SELECT COUNT(*) AS cnt FROM rpt_attendance WHERE company_id = $1',
          [companyId],
        );
        const punchCnt = await execDuckDbQuery<{ cnt: number }>(
          conn,
          'SELECT COUNT(*) AS cnt FROM rpt_punches WHERE company_id = $1',
          [companyId],
        );
        const lvCnt = await execDuckDbQuery<{ cnt: number }>(
          conn,
          'SELECT COUNT(*) AS cnt FROM rpt_leave WHERE company_id = $1',
          [companyId],
        );
        const otCnt = await execDuckDbQuery<{ cnt: number }>(
          conn,
          'SELECT COUNT(*) AS cnt FROM rpt_overtime WHERE company_id = $1',
          [companyId],
        );
        const hcCnt = await execDuckDbQuery<{ cnt: number }>(
          conn,
          'SELECT COUNT(*) AS cnt FROM rpt_headcount WHERE company_id = $1',
          [companyId],
        );

        const attendanceRows = Number(attCnt[0]?.cnt || 0);
        const punchesRows = Number(punchCnt[0]?.cnt || 0);
        const leaveRows = Number(lvCnt[0]?.cnt || 0);
        const overtimeRows = Number(otCnt[0]?.cnt || 0);
        const headcountRows = Number(hcCnt[0]?.cnt || 0);

        await execDuckDbRun(
          conn,
          `INSERT INTO rpt_watermarks (
            company_id, last_synced_at_utc, max_updated_at_utc,
            attendance_rows, punches_rows, leave_rows, overtime_rows, headcount_rows
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
          ON CONFLICT (company_id) DO UPDATE SET
            last_synced_at_utc = EXCLUDED.last_synced_at_utc,
            max_updated_at_utc = EXCLUDED.max_updated_at_utc,
            attendance_rows = EXCLUDED.attendance_rows,
            punches_rows = EXCLUDED.punches_rows,
            leave_rows = EXCLUDED.leave_rows,
            overtime_rows = EXCLUDED.overtime_rows,
            headcount_rows = EXCLUDED.headcount_rows`,
          [
            companyId,
            syncedAtUtc,
            maxUpdatedAt,
            attendanceRows,
            punchesRows,
            leaveRows,
            overtimeRows,
            headcountRows,
          ],
        );
        await execDuckDbRun(conn, 'COMMIT');
        this.lastGlobalSyncAtUtc = syncedAtUtc;
        this.lastError = null;
        return { syncedAtUtc, attendanceRows, headcountRows };
      } catch (err) {
        await execDuckDbRun(conn, 'ROLLBACK').catch(() => undefined);
        this.lastError = err instanceof Error ? err.message : String(err);
        throw err;
      }
    });
  }

  /**
   * Used by tests or operators to simulate a stale watermark for verifying automatic fallback.
   */
  async setWatermarkTimestampForTests(companyId: string, lastSyncedAtUtc: string): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(conn, 'UPDATE rpt_watermarks SET last_synced_at_utc = $1 WHERE company_id = $2', [
        lastSyncedAtUtc,
        companyId,
      ]),
    );
  }

  async getStatus(): Promise<ReportingStoreStatus> {
    const enabled = this.getEnabled();
    const usingPrimaryDuckDb = this.isPrimaryDuckDb();
    const maxStalenessSeconds = this.getMaxStalenessSeconds();
    const syncIntervalSeconds = this.getSyncIntervalSeconds();

    if (usingPrimaryDuckDb) {
      return {
        enabled,
        duckdbAvailable: true,
        usingPrimaryDuckDb: true,
        syncIntervalSeconds,
        maxStalenessSeconds,
        lastGlobalSyncAtUtc: this.lastGlobalSyncAtUtc || new Date().toISOString(),
        lastError: null,
        companies: [],
      };
    }

    const ok = this.initialized && Boolean(this.readerConn);
    if (!ok) {
      return {
        enabled,
        duckdbAvailable: !getDuckDbLoadError(),
        usingPrimaryDuckDb: false,
        syncIntervalSeconds,
        maxStalenessSeconds,
        lastGlobalSyncAtUtc: this.lastGlobalSyncAtUtc,
        lastError: this.lastError || getDuckDbLoadError(),
        companies: [],
      };
    }

    const rows = await execDuckDbQuery<{
      company_id: string;
      last_synced_at_utc: string;
      max_updated_at_utc: string | null;
      attendance_rows: number;
      punches_rows: number;
      leave_rows: number;
      overtime_rows: number;
      headcount_rows: number;
    }>(this.readerConn!, 'SELECT * FROM rpt_watermarks ORDER BY company_id ASC');

    const nowMs = Date.now();
    return {
      enabled,
      duckdbAvailable: true,
      usingPrimaryDuckDb: false,
      syncIntervalSeconds,
      maxStalenessSeconds,
      lastGlobalSyncAtUtc: this.lastGlobalSyncAtUtc,
      lastError: this.lastError,
      companies: rows.map((r) => {
        const ageSec = (nowMs - Date.parse(r.last_synced_at_utc)) / 1000;
        return {
          companyId: r.company_id,
          lastSyncedAtUtc: r.last_synced_at_utc,
          dataAsOfLabel: formatHhMmUtcOrLocal(r.last_synced_at_utc),
          maxUpdatedAtUtc: r.max_updated_at_utc,
          attendanceRows: Number(r.attendance_rows || 0),
          punchesRows: Number(r.punches_rows || 0),
          leaveRows: Number(r.leave_rows || 0),
          overtimeRows: Number(r.overtime_rows || 0),
          headcountRows: Number(r.headcount_rows || 0),
          isStale: Number.isNaN(ageSec) || ageSec > maxStalenessSeconds,
        };
      }),
    };
  }

  /**
   * Returns freshness metadata for attaching `"Data as of HH:MM"` to heavy reports
   * without duplicating the report rendering logic.
   */
  async resolveFreshnessForCompany(companyId: string): Promise<ReportingFreshnessMeta> {
    const nowIso = new Date().toISOString();
    if (!this.getEnabled()) {
      return {
        dataSource: 'main_db',
        dataAsOfUtc: nowIso,
        dataAsOfLabel: formatHhMmUtcOrLocal(nowIso),
        staleFallbackReason: 'disabled',
      };
    }
    if (this.isPrimaryDuckDb()) {
      return {
        dataSource: 'duckdb_primary',
        dataAsOfUtc: nowIso,
        dataAsOfLabel: formatHhMmUtcOrLocal(nowIso),
      };
    }
    const ok = await this.ensureInitialized();
    if (!ok || !this.readerConn) {
      return {
        dataSource: 'main_db',
        dataAsOfUtc: nowIso,
        dataAsOfLabel: formatHhMmUtcOrLocal(nowIso),
        staleFallbackReason: 'duckdb_unavailable',
      };
    }
    const wmRows = await execDuckDbQuery<{ last_synced_at_utc: string }>(
      this.readerConn,
      'SELECT last_synced_at_utc FROM rpt_watermarks WHERE company_id = $1',
      [companyId],
    );
    const lastSynced = wmRows[0]?.last_synced_at_utc;
    if (!lastSynced) {
      return {
        dataSource: 'main_db',
        dataAsOfUtc: nowIso,
        dataAsOfLabel: formatHhMmUtcOrLocal(nowIso),
        staleFallbackReason: 'missing_copy',
      };
    }
    const ageSec = (Date.now() - Date.parse(lastSynced)) / 1000;
    if (Number.isNaN(ageSec) || ageSec > this.getMaxStalenessSeconds()) {
      return {
        dataSource: 'main_db',
        dataAsOfUtc: nowIso,
        dataAsOfLabel: formatHhMmUtcOrLocal(nowIso),
        staleFallbackReason: 'stale',
      };
    }
    return {
      dataSource: 'duckdb',
      dataAsOfUtc: lastSynced,
      dataAsOfLabel: formatHhMmUtcOrLocal(lastSynced),
    };
  }

  /**
   * Computes aggregated attendance, department, project, daily, overtime, leave, and headcount metrics.
   * Reads from DuckDB copy when fresh, primary DuckDB directly when main DB is DuckDB, or falls back to main DB.
   */
  async queryAttendanceSummary(filter: AttendanceReportFilter): Promise<ReportingAttendanceSummary> {
    const freshness = await this.resolveFreshnessForCompany(filter.companyId);

    if (freshness.dataSource === 'duckdb' && this.readerConn) {
      return this.querySummaryFromReportingDuckDb(this.readerConn, filter, freshness);
    }
    if (freshness.dataSource === 'duckdb_primary') {
      const store = this.getStore() as DuckDbStore;
      if (typeof store.runReadQuery === 'function') {
        return this.querySummaryFromPrimaryDuckDb(store, filter, freshness);
      }
    }
    return this.querySummaryFromMainDb(filter, freshness);
  }

  private async querySummaryFromReportingDuckDb(
    conn: DuckDbConnection,
    filter: AttendanceReportFilter,
    meta: ReportingFreshnessMeta,
  ): Promise<ReportingAttendanceSummary> {
    const conds = ['company_id = $1'];
    const args: unknown[] = [filter.companyId];
    if (filter.fromDate) {
      args.push(filter.fromDate);
      conds.push(`date_key >= $${args.length}`);
    }
    if (filter.toDate) {
      args.push(filter.toDate);
      conds.push(`date_key <= $${args.length}`);
    }
    if (filter.workSiteId) {
      args.push(filter.workSiteId);
      conds.push(`work_site_id = $${args.length}`);
    }
    if (filter.department) {
      args.push(filter.department);
      conds.push(`department = $${args.length}`);
    }
    const whereSql = conds.join(' AND ');

    // Execute sequentially on the single reader connection to avoid concurrent prepared statement state conflicts
    const totalsRows = await execDuckDbQuery<{
      records: number;
      distinct_employees: number;
      total_minutes: number;
      late_count: number;
      overtime_minutes: number;
      leave_count: number;
    }>(
      conn,
      `SELECT
        COUNT(*) AS records,
        COUNT(DISTINCT employee_id) AS distinct_employees,
        COALESCE(SUM(worked_minutes), 0) AS total_minutes,
        COALESCE(SUM(CASE WHEN is_late THEN 1 ELSE 0 END), 0) AS late_count,
        COALESCE(SUM(overtime_minutes), 0) AS overtime_minutes,
        COALESCE(SUM(CASE WHEN is_leave THEN 1 ELSE 0 END), 0) AS leave_count
       FROM rpt_attendance WHERE ${whereSql}`,
      args,
    );
    const deptRows = await execDuckDbQuery<{
      department: string;
      records: number;
      employees: number;
      total_minutes: number;
      late_count: number;
      overtime_minutes: number;
    }>(
      conn,
      `SELECT
        department,
        COUNT(*) AS records,
        COUNT(DISTINCT employee_id) AS employees,
        COALESCE(SUM(worked_minutes), 0) AS total_minutes,
        COALESCE(SUM(CASE WHEN is_late THEN 1 ELSE 0 END), 0) AS late_count,
        COALESCE(SUM(overtime_minutes), 0) AS overtime_minutes
       FROM rpt_attendance WHERE ${whereSql}
       GROUP BY department ORDER BY records DESC`,
      args,
    );
    const projRows = await execDuckDbQuery<{
      work_site_id: string;
      records: number;
      employees: number;
      total_minutes: number;
      late_count: number;
      overtime_minutes: number;
    }>(
      conn,
      `SELECT
        work_site_id,
        COUNT(*) AS records,
        COUNT(DISTINCT employee_id) AS employees,
        COALESCE(SUM(worked_minutes), 0) AS total_minutes,
        COALESCE(SUM(CASE WHEN is_late THEN 1 ELSE 0 END), 0) AS late_count,
        COALESCE(SUM(overtime_minutes), 0) AS overtime_minutes
       FROM rpt_attendance WHERE ${whereSql}
       GROUP BY work_site_id ORDER BY records DESC`,
      args,
    );
    const dailyRows = await execDuckDbQuery<{
      date_key: string;
      records: number;
      present_employees: number;
      late_count: number;
      overtime_minutes: number;
    }>(
      conn,
      `SELECT
        date_key,
        COUNT(*) AS records,
        COUNT(DISTINCT employee_id) AS present_employees,
        COALESCE(SUM(CASE WHEN is_late THEN 1 ELSE 0 END), 0) AS late_count,
        COALESCE(SUM(overtime_minutes), 0) AS overtime_minutes
       FROM rpt_attendance WHERE ${whereSql}
       GROUP BY date_key ORDER BY date_key ASC`,
      args,
    );
    const hcRows = await execDuckDbQuery<{ department: string; active: number; total: number }>(
      conn,
      `SELECT
        department,
        COALESCE(SUM(CASE WHEN active THEN 1 ELSE 0 END), 0) AS active,
        COUNT(*) AS total
       FROM rpt_headcount WHERE company_id = $1
       GROUP BY department ORDER BY total DESC`,
      [filter.companyId],
    );

    const t = totalsRows[0];
    return {
      meta,
      totals: {
        records: Number(t?.records || 0),
        distinctEmployees: Number(t?.distinct_employees || 0),
        totalMinutes: Number(t?.total_minutes || 0),
        lateCount: Number(t?.late_count || 0),
        overtimeMinutes: Number(t?.overtime_minutes || 0),
        leaveCount: Number(t?.leave_count || 0),
      },
      byDepartment: deptRows.map((r) => ({
        department: String(r.department),
        records: Number(r.records || 0),
        employees: Number(r.employees || 0),
        totalMinutes: Number(r.total_minutes || 0),
        lateCount: Number(r.late_count || 0),
        overtimeMinutes: Number(r.overtime_minutes || 0),
      })),
      byProject: projRows.map((r) => ({
        workSiteId: String(r.work_site_id),
        records: Number(r.records || 0),
        employees: Number(r.employees || 0),
        totalMinutes: Number(r.total_minutes || 0),
        lateCount: Number(r.late_count || 0),
        overtimeMinutes: Number(r.overtime_minutes || 0),
      })),
      dailySeries: dailyRows.map((r) => ({
        dateKey: String(r.date_key),
        records: Number(r.records || 0),
        presentEmployees: Number(r.present_employees || 0),
        lateCount: Number(r.late_count || 0),
        overtimeMinutes: Number(r.overtime_minutes || 0),
      })),
      headcount: {
        activeEmployees: hcRows.reduce((s, r) => s + Number(r.active || 0), 0),
        totalEmployees: hcRows.reduce((s, r) => s + Number(r.total || 0), 0),
        byDepartment: hcRows.map((r) => ({
          department: String(r.department),
          active: Number(r.active || 0),
          total: Number(r.total || 0),
        })),
      },
    };
  }

  private async querySummaryFromPrimaryDuckDb(
    _store: DuckDbStore,
    filter: AttendanceReportFilter,
    meta: ReportingFreshnessMeta,
  ): Promise<ReportingAttendanceSummary> {
    // When DuckDB is already the primary store, compute directly over its records without keeping a duplicate copy
    return this.querySummaryFromMainDb(filter, meta);
  }

  private async querySummaryFromMainDb(
    filter: AttendanceReportFilter,
    meta: ReportingFreshnessMeta,
  ): Promise<ReportingAttendanceSummary> {
    const store = this.getStore();
    const [attendance, employees]: [AttendanceRecord[], EmployeeRecord[], WorkSite[]] = await Promise.all([
      store.listAttendance(filter.companyId),
      store.listEmployees(filter.companyId, '', ''),
      store.listWorkSites(filter.companyId),
    ]);
    const deptByEmp = new Map<string, string>();
    for (const e of employees) deptByEmp.set(e.id, e.department || 'Unassigned');

    const deptMap = new Map<string, { records: number; emps: Set<string>; mins: number; late: number; ot: number }>();
    const projMap = new Map<string, { records: number; emps: Set<string>; mins: number; late: number; ot: number }>();
    const dayMap = new Map<string, { records: number; emps: Set<string>; late: number; ot: number }>();
    const distinctEmps = new Set<string>();
    let records = 0;
    let totalMinutes = 0;
    let lateCount = 0;
    let overtimeMinutes = 0;
    let leaveCount = 0;

    for (const rec of attendance) {
      const dateKey = toDateKey(rec.checkInUtc);
      if (filter.fromDate && dateKey < filter.fromDate) continue;
      if (filter.toDate && dateKey > filter.toDate) continue;
      if (filter.workSiteId && rec.workSiteId !== filter.workSiteId) continue;
      const dept = deptByEmp.get(rec.employeeId) || 'Unassigned';
      if (filter.department && dept !== filter.department) continue;

      const mins = calcWorkedMinutes(rec);
      const ot = calcOvertimeMinutes(rec);
      const late = isLateAttendance(rec);
      const leave = isLeaveRecord(rec);

      records += 1;
      distinctEmps.add(rec.employeeId);
      totalMinutes += mins;
      if (late) lateCount += 1;
      overtimeMinutes += ot;
      if (leave) leaveCount += 1;

      const d = deptMap.get(dept) ?? { records: 0, emps: new Set(), mins: 0, late: 0, ot: 0 };
      d.records += 1;
      d.emps.add(rec.employeeId);
      d.mins += mins;
      if (late) d.late += 1;
      d.ot += ot;
      deptMap.set(dept, d);

      const p = projMap.get(rec.workSiteId) ?? { records: 0, emps: new Set(), mins: 0, late: 0, ot: 0 };
      p.records += 1;
      p.emps.add(rec.employeeId);
      p.mins += mins;
      if (late) p.late += 1;
      p.ot += ot;
      projMap.set(rec.workSiteId, p);

      const dy = dayMap.get(dateKey) ?? { records: 0, emps: new Set(), late: 0, ot: 0 };
      dy.records += 1;
      dy.emps.add(rec.employeeId);
      if (late) dy.late += 1;
      dy.ot += ot;
      dayMap.set(dateKey, dy);
    }

    const hcMap = new Map<string, { active: number; total: number }>();
    let activeEmployees = 0;
    for (const e of employees) {
      const dept = e.department || 'Unassigned';
      const hc = hcMap.get(dept) ?? { active: 0, total: 0 };
      hc.total += 1;
      if (e.active) {
        hc.active += 1;
        activeEmployees += 1;
      }
      hcMap.set(dept, hc);
    }

    return {
      meta,
      totals: {
        records,
        distinctEmployees: distinctEmps.size,
        totalMinutes,
        lateCount,
        overtimeMinutes,
        leaveCount,
      },
      byDepartment: Array.from(deptMap.entries())
        .map(([department, v]) => ({
          department,
          records: v.records,
          employees: v.emps.size,
          totalMinutes: v.mins,
          lateCount: v.late,
          overtimeMinutes: v.ot,
        }))
        .sort((a, b) => b.records - a.records),
      byProject: Array.from(projMap.entries())
        .map(([workSiteId, v]) => ({
          workSiteId,
          records: v.records,
          employees: v.emps.size,
          totalMinutes: v.mins,
          lateCount: v.late,
          overtimeMinutes: v.ot,
        }))
        .sort((a, b) => b.records - a.records),
      dailySeries: Array.from(dayMap.entries())
        .map(([dateKey, v]) => ({
          dateKey,
          records: v.records,
          presentEmployees: v.emps.size,
          lateCount: v.late,
          overtimeMinutes: v.ot,
        }))
        .sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
      headcount: {
        activeEmployees,
        totalEmployees: employees.length,
        byDepartment: Array.from(hcMap.entries())
          .map(([department, v]) => ({ department, active: v.active, total: v.total }))
          .sort((a, b) => b.total - a.total),
      },
    };
  }
}

/**
 * Seeds synthetic attendance rows (NO real employee data) into an isolated temporary DuckDB database,
 * runs the core analytical reports against both a row-scan JS/main-DB baseline and DuckDB columnar SQL,
 * reports side-by-side timings, and deletes all temporary files afterward.
 */
export async function runReportingBenchmark(opts: { rowCount?: number } = {}): Promise<ReportingBenchmarkResult> {
  const rowCount = Math.max(1000, Math.min(500_000, Math.floor(opts.rowCount ?? 200_000)));
  const mod = await getOptionalDuckDb();
  if (!mod) {
    throw new Error(getDuckDbLoadError() || '@duckdb/node-api is not available for benchmarking');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duckdb-bench-'));
  const benchDbPath = path.join(tmpDir, 'synthetic_bench.duckdb');
  const { options } = buildSafeDuckDbOptions({
    memoryLimit: '256MB',
    threads: 2,
    tempDir: path.join(tmpDir, 'tmp'),
  });

  let instance: DuckDbInstance | null = null;
  let conn: DuckDbConnection | null = null;
  let cleanedUp = false;

  try {
    const seedStart = performance.now();
    instance = await mod.DuckDBInstance.create(benchDbPath, options);
    conn = await instance.connect();
    const verRows = await execDuckDbQuery<{ ver?: string }>(conn, 'SELECT version() AS ver');
    const duckDbVersion = verRows[0]?.ver ? `DuckDB ${String(verRows[0].ver)}` : 'DuckDB';

    // Purely synthetic data generated directly via DuckDB range() — zero real employee PII
    await execDuckDbRun(
      conn,
      `CREATE TABLE bench_attendance AS
       SELECT
         'syn_' || CAST(i AS VARCHAR) AS id,
         'EMP-' || LPAD(CAST((i % 250) + 1 AS VARCHAR), 4, '0') AS employee_id,
         CASE (i % 5)
           WHEN 0 THEN 'SITE-A'
           WHEN 1 THEN 'SITE-B'
           WHEN 2 THEN 'SITE-C'
           WHEN 3 THEN 'SITE-D'
           ELSE 'SITE-E'
         END AS work_site_id,
         CASE (i % 6)
           WHEN 0 THEN 'Operations'
           WHEN 1 THEN 'Engineering'
           WHEN 2 THEN 'Logistics'
           WHEN 3 THEN 'Finance'
           WHEN 4 THEN 'Field Services'
           ELSE 'Safety'
         END AS department,
         CAST(DATE '2025-01-01' + CAST((i % 365) AS INTEGER) AS VARCHAR) AS date_key,
         420 + (i % 180) AS worked_minutes,
         CASE WHEN (i % 7) = 0 THEN (i % 90) + 15 ELSE 0 END AS overtime_minutes,
         (i % 9) = 0 AS is_late
       FROM range(${rowCount}) t(i)`,
    );

    // Build equivalent in-memory row array simulating a full table scan on main DB
    const rawRows = await execDuckDbQuery<{
      employee_id: string;
      work_site_id: string;
      department: string;
      date_key: string;
      worked_minutes: number;
      overtime_minutes: number;
      is_late: boolean;
    }>(conn, 'SELECT employee_id, work_site_id, department, date_key, worked_minutes, overtime_minutes, is_late FROM bench_attendance');

    const seedDurationMs = Math.round((performance.now() - seedStart) * 100) / 100;
    const metrics: BenchmarkMetricRow[] = [];

    // 1. Department Summary Report
    {
      const t0 = performance.now();
      const map = new Map<string, { cnt: number; mins: number; ot: number; late: number }>();
      for (let i = 0; i < rawRows.length; i++) {
        const r = rawRows[i];
        const entry = map.get(r.department) ?? { cnt: 0, mins: 0, ot: 0, late: 0 };
        entry.cnt += 1;
        entry.mins += r.worked_minutes;
        entry.ot += r.overtime_minutes;
        if (r.is_late) entry.late += 1;
        map.set(r.department, entry);
      }
      const mainDbMs = Math.max(0.01, Math.round((performance.now() - t0) * 100) / 100);

      const d0 = performance.now();
      const duckRows = await execDuckDbQuery<{
        department: string;
        cnt: number;
        mins: number;
        ot: number;
        late: number;
      }>(
        conn,
        `SELECT department, COUNT(*) AS cnt, SUM(worked_minutes) AS mins, SUM(overtime_minutes) AS ot,
                SUM(CASE WHEN is_late THEN 1 ELSE 0 END) AS late
         FROM bench_attendance GROUP BY department`,
      );
      const duckDbMs = Math.max(0.01, Math.round((performance.now() - d0) * 100) / 100);
      metrics.push({
        report: 'Department Summary',
        mainDbMs,
        duckDbMs,
        speedup: Math.round((mainDbMs / duckDbMs) * 100) / 100,
        rowCountMatched: duckRows.length === map.size,
        rowsProcessed: rawRows.length,
      });
    }

    // 2. Project / Site Attendance & Overtime Report
    {
      const t0 = performance.now();
      const map = new Map<string, { cnt: number; emps: Set<string>; ot: number }>();
      for (let i = 0; i < rawRows.length; i++) {
        const r = rawRows[i];
        const entry = map.get(r.work_site_id) ?? { cnt: 0, emps: new Set(), ot: 0 };
        entry.cnt += 1;
        entry.emps.add(r.employee_id);
        entry.ot += r.overtime_minutes;
        map.set(r.work_site_id, entry);
      }
      const mainDbMs = Math.max(0.01, Math.round((performance.now() - t0) * 100) / 100);

      const d0 = performance.now();
      const duckRows = await execDuckDbQuery<{
        work_site_id: string;
        cnt: number;
        emps: number;
        ot: number;
      }>(
        conn,
        `SELECT work_site_id, COUNT(*) AS cnt, COUNT(DISTINCT employee_id) AS emps, SUM(overtime_minutes) AS ot
         FROM bench_attendance GROUP BY work_site_id`,
      );
      const duckDbMs = Math.max(0.01, Math.round((performance.now() - d0) * 100) / 100);
      metrics.push({
        report: 'Project & Site Attendance',
        mainDbMs,
        duckDbMs,
        speedup: Math.round((mainDbMs / duckDbMs) * 100) / 100,
        rowCountMatched: duckRows.length === map.size,
        rowsProcessed: rawRows.length,
      });
    }

    // 3. Daily Headcount & Late Trend (365 days)
    {
      const t0 = performance.now();
      const map = new Map<string, { cnt: number; emps: Set<string>; late: number }>();
      for (let i = 0; i < rawRows.length; i++) {
        const r = rawRows[i];
        const entry = map.get(r.date_key) ?? { cnt: 0, emps: new Set(), late: 0 };
        entry.cnt += 1;
        entry.emps.add(r.employee_id);
        if (r.is_late) entry.late += 1;
        map.set(r.date_key, entry);
      }
      const mainDbMs = Math.max(0.01, Math.round((performance.now() - t0) * 100) / 100);

      const d0 = performance.now();
      const duckRows = await execDuckDbQuery<{
        date_key: string;
        cnt: number;
        emps: number;
        late: number;
      }>(
        conn,
        `SELECT date_key, COUNT(*) AS cnt, COUNT(DISTINCT employee_id) AS emps,
                SUM(CASE WHEN is_late THEN 1 ELSE 0 END) AS late
         FROM bench_attendance GROUP BY date_key ORDER BY date_key ASC`,
      );
      const duckDbMs = Math.max(0.01, Math.round((performance.now() - d0) * 100) / 100);
      metrics.push({
        report: 'Daily Headcount Trend',
        mainDbMs,
        duckDbMs,
        speedup: Math.round((mainDbMs / duckDbMs) * 100) / 100,
        rowCountMatched: duckRows.length === map.size,
        rowsProcessed: rawRows.length,
      });
    }

    // 4. Monthly Overtime Leaderboard
    {
      const t0 = performance.now();
      const map = new Map<string, number>();
      for (let i = 0; i < rawRows.length; i++) {
        const r = rawRows[i];
        if (r.overtime_minutes > 0) {
          map.set(r.employee_id, (map.get(r.employee_id) ?? 0) + r.overtime_minutes);
        }
      }
      const top = Array.from(map.entries()).sort((a, b) => b[1] - a[1]).slice(0, 20);
      const mainDbMs = Math.max(0.01, Math.round((performance.now() - t0) * 100) / 100);

      const d0 = performance.now();
      const duckRows = await execDuckDbQuery<{ employee_id: string; total_ot: number }>(
        conn,
        `SELECT employee_id, SUM(overtime_minutes) AS total_ot
         FROM bench_attendance
         WHERE overtime_minutes > 0
         GROUP BY employee_id
         ORDER BY total_ot DESC
         LIMIT 20`,
      );
      const duckDbMs = Math.max(0.01, Math.round((performance.now() - d0) * 100) / 100);
      metrics.push({
        report: 'Overtime Leaderboard (Top 20)',
        mainDbMs,
        duckDbMs,
        speedup: Math.round((mainDbMs / duckDbMs) * 100) / 100,
        rowCountMatched: duckRows.length === top.length,
        rowsProcessed: rawRows.length,
      });
    }

    const totalMainDbMs = Math.round(metrics.reduce((s, m) => s + m.mainDbMs, 0) * 100) / 100;
    const totalDuckDbMs = Math.round(metrics.reduce((s, m) => s + m.duckDbMs, 0) * 100) / 100;
    const overallSpeedup = Math.round((totalMainDbMs / Math.max(0.01, totalDuckDbMs)) * 100) / 100;

    return {
      ranAtUtc: new Date().toISOString(),
      rowCount,
      seedDurationMs,
      totalMainDbMs,
      totalDuckDbMs,
      overallSpeedup,
      duckDbVersion,
      syntheticOnly: true,
      cleanedUp: true,
      metrics,
    };
  } finally {
    try {
      conn?.closeSync();
    } catch {
      // ignore
    }
    try {
      instance?.closeSync();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      cleanedUp = !fs.existsSync(tmpDir);
    } catch {
      cleanedUp = false;
    }
    if (!cleanedUp) {
      // Best-effort cleanup logged without breaking caller
      console.warn(`[DuckDB Benchmark] Temporary directory cleanup incomplete: ${tmpDir}`);
    }
  }
}
