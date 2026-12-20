import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { uuidv7 } from './crypto.ts';
import {
  getDuckDbLoadError,
  getOptionalDuckDb,
  type DuckDbConnection,
  type DuckDbInstance,
  type DuckDbModule,
  type DuckDbPreparedStatement,
} from './modules/duckdb-loader.ts';
import {
  inspectRawSqlSchema,
  type RawSchemaInspection,
} from './modules/db-lifecycle.ts';
import { createSeedRolesForCompany } from './modules/rbac.ts';
import {
  ALL_EXPORTABLE_COLLECTIONS,
} from './postgres-store.ts';
import {
  MemoryStore,
  normalizeCompanyCode,
  redactAuditSnapshot,
  withCompanyLogoUrl,
  type AssetActivityRecord,
  type AssetAuditCycle,
  type AssetAuditEntry,
  type AssetCategory,
  type AssetConfig,
  type AssetCustodyRecord,
  type AssetDocumentRecord,
  type AssetRecord,
  type AssetRequestRecord,
  type AssetServiceRecord,
  type AssetStatusHistoryRecord,
  type AttendanceAppealRecord,
  type AttendanceAppealStatus,
  type AttendanceRecord,
  type AuditEntry,
  type AuditPage,
  type AuditQueryParams,
  type Company,
  type CompanyPermissionMatrix,
  type CompanyRole,
  type CompanyShift,
  type Contractor,
  type DataStore,
  type DocumentVaultConfigRecord,
  type EmployeeRecord,
  type ExportedCollectionMap,
  type HelloGreeting,
  type LocationPingRecord,
  type PersistedSessionRecord,
  type ProjectLocation,
  type RefreshTokenRecord,
  type SchemaMigrationRecord,
  type ShiftRosterAssignment,
  type StoredDocumentRecord,
  type SystemSchemaState,
  type SystemUpdateHistoryRecord,
  type TableColumnPreference,
  type ThemePreference,
  type User,
  type VaultProvider,
  type WorkSite,
  type WizardDraftPayload,
} from './store.ts';

export type DuckDbMode = 'memory' | 'file';

export interface DuckDbConfig {
  mode?: DuckDbMode;
  filePath?: string;
  memoryLimit?: string;
  threads?: number;
  tempDir?: string;
  checkpointEveryWrites?: number;
  databaseName?: string;
}

export interface DuckDbSecurityConfig {
  allowUnsignedExtensions: boolean;
  autoinstallKnownExtensions: boolean;
  autoloadKnownExtensions: boolean;
  enableExternalAccess: boolean;
  memoryLimit: string;
  threads: number;
  tempDirectory: string;
}

export interface DuckDbBackupEnvelope {
  engine: 'duckdb';
  version: '1.0';
  exportedAtUtc: string;
  databaseName: string;
  rowCounts: Record<string, number>;
  tables: Record<string, Record<string, unknown>[]>;
}

export interface DuckDbDiagnostics {
  available: boolean;
  mode: DuckDbMode;
  databaseName: string;
  filePath: string | null;
  fileSizeBytes: number;
  serverVersion: string;
  security: DuckDbSecurityConfig;
  rowCounts: Record<string, number>;
  totalRows: number;
  writeQueueDepth: number;
  pendingWritesSinceCheckpoint: number;
  loadError: string | null;
  persistenceWarning: string;
}

export function sanitizeMemoryLimit(raw?: string): string {
  const clean = (raw || '').trim().toUpperCase();
  if (/^\d+(KB|MB|GB)$/.test(clean)) return clean;
  return '256MB';
}

export function sanitizeThreads(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 2;
  return Math.max(1, Math.min(16, Math.floor(raw)));
}

export function resolveSafeDuckDbFilePath(rawPath?: string): string {
  const clean = (rawPath || 'data/workspace.duckdb').trim();
  if (!clean || clean.includes('\0')) {
    throw new Error('Invalid DuckDB file path');
  }
  const resolved = path.isAbsolute(clean) ? path.resolve(clean) : path.resolve(process.cwd(), clean);
  if (!resolved.endsWith('.duckdb') && !resolved.endsWith('.db')) {
    throw new Error('DuckDB file path must end with .duckdb or .db');
  }
  return resolved;
}

export function resolveSafeTempDir(rawDir?: string): string {
  const clean = (rawDir || 'data/duckdb-tmp').trim();
  if (!clean || clean.includes('\0')) {
    return path.join(os.tmpdir(), 'workspace-duckdb-tmp');
  }
  const resolved = path.isAbsolute(clean) ? path.resolve(clean) : path.resolve(process.cwd(), clean);
  try {
    fs.mkdirSync(resolved, { recursive: true });
    fs.accessSync(resolved, fs.constants.W_OK);
    return resolved;
  } catch {
    const fallback = path.join(os.tmpdir(), 'workspace-duckdb-tmp');
    try {
      fs.mkdirSync(fallback, { recursive: true });
    } catch {
      // ignore if tmp unavailable
    }
    return fallback;
  }
}

/**
 * Builds the locked-down DuckDB configuration dictionary verified on v1.4.5.
 * External file/network access and unsigned/auto extensions are always disabled.
 */
export function buildSafeDuckDbOptions(opts: {
  memoryLimit?: string;
  threads?: number;
  tempDir?: string;
}): { options: Record<string, string>; summary: DuckDbSecurityConfig } {
  const memoryLimit = sanitizeMemoryLimit(opts.memoryLimit || process.env.DUCKDB_MEMORY_LIMIT);
  const threads = sanitizeThreads(
    opts.threads ?? (process.env.DUCKDB_THREADS ? Number(process.env.DUCKDB_THREADS) : 2),
  );
  const tempDirectory = resolveSafeTempDir(opts.tempDir || process.env.DUCKDB_TEMP_DIR);
  const options: Record<string, string> = {
    memory_limit: memoryLimit,
    threads: String(threads),
    temp_directory: tempDirectory,
    allow_unsigned_extensions: 'false',
    autoinstall_known_extensions: 'false',
    autoload_known_extensions: 'false',
    enable_external_access: 'false',
  };
  return {
    options,
    summary: {
      allowUnsignedExtensions: false,
      autoinstallKnownExtensions: false,
      autoloadKnownExtensions: false,
      enableExternalAccess: false,
      memoryLimit,
      threads,
      tempDirectory,
    },
  };
}

export async function bindDuckDbParams(stmt: DuckDbPreparedStatement, params: unknown[]): Promise<void> {
  for (let i = 0; i < params.length; i++) {
    const idx = i + 1;
    const val = params[i];
    if (val === null || val === undefined) {
      stmt.bindNull(idx);
    } else if (typeof val === 'string') {
      stmt.bindVarchar(idx, val);
    } else if (typeof val === 'boolean') {
      stmt.bindBoolean(idx, val);
    } else if (typeof val === 'bigint') {
      stmt.bindBigInt(idx, val);
    } else if (typeof val === 'number') {
      if (Number.isInteger(val) && Number.isSafeInteger(val)) {
        stmt.bindBigInt(idx, BigInt(val));
      } else {
        stmt.bindDouble(idx, val);
      }
    } else if (val instanceof Date) {
      stmt.bindVarchar(idx, val.toISOString());
    } else {
      stmt.bindVarchar(idx, JSON.stringify(val));
    }
  }
}

export async function execDuckDbRun(conn: DuckDbConnection, sql: string, params: unknown[] = []): Promise<void> {
  if (params.length === 0) {
    await conn.run(sql);
    return;
  }
  const stmt = await conn.prepare(sql);
  try {
    await bindDuckDbParams(stmt, params);
    await stmt.run();
  } finally {
    stmt.destroySync?.();
  }
}

export async function execDuckDbQuery<T extends Record<string, unknown> = Record<string, unknown>>(
  conn: DuckDbConnection,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  if (params.length === 0) {
    const res = await conn.runAndReadAll(sql);
    return normalizeRows(res.getRowObjects() as Record<string, unknown>[]) as T[];
  }
  const stmt = await conn.prepare(sql);
  try {
    await bindDuckDbParams(stmt, params);
    const res = await stmt.runAndReadAll();
    return normalizeRows(res.getRowObjects() as Record<string, unknown>[]) as T[];
  } finally {
    stmt.destroySync?.();
  }
}

function normalizeRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (typeof v === 'bigint') {
        const asNum = Number(v);
        out[k] = Number.isSafeInteger(asNum) ? asNum : v.toString();
      } else {
        out[k] = v;
      }
    }
    return out;
  });
}

function parseJsonPayload<T>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object') {
    return raw as T;
  }
  return null;
}

const DUCKDB_SCHEMA_MIGRATIONS: Array<{ version: string; description: string; statements: string[] }> = [
  {
    version: '0001_initial_tenant_schema',
    description: 'Create core multi-tenant tables, company_id indexes, and JSON VARCHAR payload columns',
    statements: [
      `CREATE TABLE IF NOT EXISTS _duckdb_schema_migrations (
        version VARCHAR PRIMARY KEY,
        description VARCHAR NOT NULL,
        applied_at VARCHAR NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS companies (
        id VARCHAR PRIMARY KEY,
        slug VARCHAR NOT NULL UNIQUE,
        code VARCHAR,
        name VARCHAR NOT NULL,
        is_demo BOOLEAN NOT NULL DEFAULT FALSE,
        payload_json VARCHAR NOT NULL,
        created_at_utc VARCHAR NOT NULL,
        updated_at_utc VARCHAR NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS users (
        id VARCHAR PRIMARY KEY,
        company_id VARCHAR NOT NULL,
        email VARCHAR NOT NULL UNIQUE,
        employee_code VARCHAR,
        full_name VARCHAR NOT NULL,
        role VARCHAR NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        payload_json VARCHAR NOT NULL,
        created_at_utc VARCHAR NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_users_company_id ON users (company_id)`,
      `CREATE INDEX IF NOT EXISTS idx_users_company_code ON users (company_id, employee_code)`,
      `CREATE TABLE IF NOT EXISTS refresh_tokens (
        id VARCHAR PRIMARY KEY,
        company_id VARCHAR NOT NULL,
        family_id VARCHAR NOT NULL,
        user_id VARCHAR NOT NULL,
        token_hash VARCHAR NOT NULL UNIQUE,
        expires_at_ms BIGINT NOT NULL,
        revoked_at_utc VARCHAR
      )`,
      `CREATE INDEX IF NOT EXISTS idx_rt_family ON refresh_tokens (family_id)`,
      `CREATE TABLE IF NOT EXISTS worksites (
        id VARCHAR PRIMARY KEY,
        company_id VARCHAR NOT NULL,
        code VARCHAR,
        name VARCHAR NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        payload_json VARCHAR NOT NULL,
        created_at_utc VARCHAR NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_worksites_company_id ON worksites (company_id)`,
      `CREATE TABLE IF NOT EXISTS employees (
        id VARCHAR PRIMARY KEY,
        company_id VARCHAR NOT NULL,
        user_id VARCHAR NOT NULL UNIQUE,
        employee_code VARCHAR,
        email VARCHAR NOT NULL,
        full_name VARCHAR NOT NULL,
        work_site_id VARCHAR NOT NULL,
        national_id_hash VARCHAR NOT NULL,
        mobile_hash VARCHAR NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        payload_json VARCHAR NOT NULL,
        created_at_utc VARCHAR NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_employees_company_id ON employees (company_id)`,
      `CREATE INDEX IF NOT EXISTS idx_employees_company_nid ON employees (company_id, national_id_hash)`,
      `CREATE TABLE IF NOT EXISTS attendance (
        id VARCHAR PRIMARY KEY,
        company_id VARCHAR NOT NULL,
        employee_id VARCHAR NOT NULL,
        work_site_id VARCHAR NOT NULL,
        check_in_utc VARCHAR NOT NULL,
        check_out_utc VARCHAR,
        updated_at_utc VARCHAR NOT NULL,
        payload_json VARCHAR NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_attendance_company_check_in ON attendance (company_id, check_in_utc)`,
      `CREATE INDEX IF NOT EXISTS idx_attendance_open ON attendance (company_id, employee_id, check_out_utc)`,
      `CREATE TABLE IF NOT EXISTS audit_logs (
        id VARCHAR PRIMARY KEY,
        company_id VARCHAR NOT NULL,
        action VARCHAR NOT NULL,
        occurred_at_utc VARCHAR NOT NULL,
        payload_json VARCHAR NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_audit_company_id ON audit_logs (company_id, id)`,
      `CREATE TABLE IF NOT EXISTS kv_collections (
        collection_name VARCHAR NOT NULL,
        company_id VARCHAR NOT NULL,
        doc_id VARCHAR NOT NULL,
        payload_json VARCHAR NOT NULL,
        updated_at VARCHAR NOT NULL,
        PRIMARY KEY (collection_name, company_id, doc_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_kv_collection_company ON kv_collections (collection_name, company_id)`,
      `CREATE TABLE IF NOT EXISTS migration_locks (
        lock_id VARCHAR PRIMARY KEY,
        owner_id VARCHAR NOT NULL,
        acquired_at_utc VARCHAR NOT NULL,
        expires_at_utc VARCHAR NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS wizard_drafts (
        draft_key VARCHAR PRIMARY KEY,
        payload_json VARCHAR NOT NULL,
        updated_at VARCHAR NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS system_schema_state (
        id VARCHAR PRIMARY KEY,
        payload_json VARCHAR NOT NULL
      )`,
    ],
  },
  {
    version: '0002_location_pings',
    description: 'Dedicated table for mobile shift location pings with retention index',
    statements: [
      `CREATE TABLE IF NOT EXISTS location_pings (
        id VARCHAR PRIMARY KEY,
        company_id VARCHAR NOT NULL,
        employee_id VARCHAR NOT NULL,
        user_id VARCHAR NOT NULL,
        work_site_id VARCHAR NOT NULL,
        latitude DOUBLE NOT NULL,
        longitude DOUBLE NOT NULL,
        accuracy_meters DOUBLE,
        inside_zone BOOLEAN,
        captured_at_utc VARCHAR NOT NULL,
        received_at_utc VARCHAR NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_location_pings_company_emp_time ON location_pings (company_id, employee_id, captured_at_utc)`,
      `CREATE INDEX IF NOT EXISTS idx_location_pings_retention ON location_pings (company_id, captured_at_utc)`,
    ],
  },
];

const DIRECT_BACKUP_TABLES = [
  'companies',
  'users',
  'refresh_tokens',
  'worksites',
  'employees',
  'attendance',
  'audit_logs',
  'kv_collections',
  'wizard_drafts',
  'system_schema_state',
  'location_pings',
] as const;

export class DuckDbStore implements DataStore {
  readonly adapterName = 'duckdb' as const;
  readonly mode: DuckDbMode;
  readonly databaseName: string;
  readonly filePath: string | null;
  readonly security: DuckDbSecurityConfig;
  schemaName = 'main';
  serverVersion = 'DuckDB';

  private readonly instance: DuckDbInstance;
  private readonly writerConn: DuckDbConnection;
  private readonly readerPoolSize: number;
  private readonly readerConns: DuckDbConnection[] = [];
  private readerCursor = 0;

  private readonly txStorage = new AsyncLocalStorage<DuckDbConnection>();
  private writeTail: Promise<void> = Promise.resolve();
  private writeQueueDepth = 0;
  private pendingWritesSinceCheckpoint = 0;
  private readonly checkpointEveryWrites: number;
  private closed = false;

  private constructor(opts: {
    instance: DuckDbInstance;
    writerConn: DuckDbConnection;
    readerConns: DuckDbConnection[];
    mode: DuckDbMode;
    filePath: string | null;
    databaseName: string;
    security: DuckDbSecurityConfig;
    checkpointEveryWrites: number;
  }) {
    this.instance = opts.instance;
    this.writerConn = opts.writerConn;
    this.readerConns = opts.readerConns;
    this.readerPoolSize = opts.readerConns.length;
    this.mode = opts.mode;
    this.filePath = opts.filePath;
    this.databaseName = opts.databaseName;
    this.security = opts.security;
    this.checkpointEveryWrites = Math.max(1, opts.checkpointEveryWrites);
  }

  static async create(cfg: DuckDbConfig = {}): Promise<DuckDbStore> {
    const mod = await getOptionalDuckDb();
    if (!mod) {
      throw new Error(getDuckDbLoadError() || '@duckdb/node-api optional dependency is not available');
    }
    return DuckDbStore.createWithModule(mod, cfg);
  }

  static async createWithModule(mod: DuckDbModule, cfg: DuckDbConfig = {}): Promise<DuckDbStore> {
    const mode: DuckDbMode = cfg.mode === 'file' ? 'file' : 'memory';
    const filePath = mode === 'file' ? resolveSafeDuckDbFilePath(cfg.filePath) : null;
    if (filePath) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }
    const { options, summary } = buildSafeDuckDbOptions({
      memoryLimit: cfg.memoryLimit,
      threads: cfg.threads,
      tempDir: cfg.tempDir,
    });
    const dbTarget = filePath ?? ':memory:';
    const databaseName = cfg.databaseName || (filePath ? path.basename(filePath) : ':memory:');

    const instance = await mod.DuckDBInstance.create(dbTarget, options);
    const writerConn = await instance.connect();
    const readerConns: DuckDbConnection[] = [];
    const readerCount = mode === 'memory' ? 2 : 3;
    for (let i = 0; i < readerCount; i++) {
      readerConns.push(await instance.connect());
    }

    const store = new DuckDbStore({
      instance,
      writerConn,
      readerConns,
      mode,
      filePath,
      databaseName,
      security: summary,
      checkpointEveryWrites: cfg.checkpointEveryWrites ?? 25,
    });

    try {
      await store.init();
      return store;
    } catch (err) {
      await store.close().catch(() => undefined);
      throw err;
    }
  }

  private nextReaderConn(): DuckDbConnection {
    if (this.readerPoolSize === 0) return this.writerConn;
    const conn = this.readerConns[this.readerCursor % this.readerPoolSize];
    this.readerCursor = (this.readerCursor + 1) % this.readerPoolSize;
    return conn;
  }

  /**
   * Serializes all mutations through one FIFO write queue because DuckDB allows one writer process.
   * Inside an active transaction (`withTransaction`), nested operations re-use the writer connection re-entrantly.
   */
  private enqueueWrite<T>(fn: (conn: DuckDbConnection) => Promise<T>, countAsWrite = true): Promise<T> {
    const activeTx = this.txStorage.getStore();
    if (activeTx) {
      return fn(activeTx);
    }
    this.writeQueueDepth += 1;
    const run = async (): Promise<T> => {
      try {
        if (this.closed) {
          throw new Error('DuckDB store is closed');
        }
        const res = await fn(this.writerConn);
        if (countAsWrite && this.mode === 'file') {
          this.pendingWritesSinceCheckpoint += 1;
          if (this.pendingWritesSinceCheckpoint >= this.checkpointEveryWrites) {
            await this.checkpointUnsafe();
          }
        }
        return res;
      } finally {
        this.writeQueueDepth = Math.max(0, this.writeQueueDepth - 1);
      }
    };
    const nextPromise = this.writeTail.then(run, run);
    this.writeTail = nextPromise.then(
      () => undefined,
      () => undefined,
    );
    return nextPromise;
  }

  /**
   * Runs reads in parallel across reader connections, unless currently inside a transaction
   * (where reading on the writer connection guarantees read-your-writes consistency).
   */
  private async runRead<T>(fn: (conn: DuckDbConnection) => Promise<T>): Promise<T> {
    const activeTx = this.txStorage.getStore();
    if (activeTx) {
      return fn(activeTx);
    }
    if (this.closed) {
      throw new Error('DuckDB store is closed');
    }
    return fn(this.nextReaderConn());
  }

  async withTransaction<T>(fn: () => Promise<T>): Promise<T> {
    const existing = this.txStorage.getStore();
    if (existing) {
      return fn();
    }
    return this.enqueueWrite(async (conn) => {
      await execDuckDbRun(conn, 'BEGIN TRANSACTION');
      try {
        const result = await this.txStorage.run(conn, fn);
        await execDuckDbRun(conn, 'COMMIT');
        return result;
      } catch (err) {
        await execDuckDbRun(conn, 'ROLLBACK').catch(() => undefined);
        throw err;
      }
    });
  }

  private async checkpointUnsafe(): Promise<void> {
    if (this.mode !== 'file' || this.closed) return;
    try {
      await execDuckDbRun(this.writerConn, 'CHECKPOINT');
      this.pendingWritesSinceCheckpoint = 0;
    } catch {
      // Non-fatal; retried on next batch or shutdown
    }
  }

  async checkpoint(): Promise<void> {
    if (this.mode !== 'file') return;
    await this.enqueueWrite(async (conn) => {
      await execDuckDbRun(conn, 'CHECKPOINT');
      this.pendingWritesSinceCheckpoint = 0;
    }, false);
  }

  async init(): Promise<void> {
    await this.enqueueWrite(async (conn) => {
      const verRows = await execDuckDbQuery<{ ver?: string }>(conn, 'SELECT version() AS ver');
      if (verRows[0]?.ver) {
        this.serverVersion = `DuckDB ${String(verRows[0].ver)}`;
      }
      await execDuckDbRun(
        conn,
        `CREATE TABLE IF NOT EXISTS _duckdb_schema_migrations (
          version VARCHAR PRIMARY KEY,
          description VARCHAR NOT NULL,
          applied_at VARCHAR NOT NULL
        )`,
      );
      const applied = await execDuckDbQuery<{ version: string }>(
        conn,
        'SELECT version FROM _duckdb_schema_migrations',
      );
      const appliedSet = new Set(applied.map((r) => String(r.version)));
      for (const mig of DUCKDB_SCHEMA_MIGRATIONS) {
        if (appliedSet.has(mig.version)) continue;
        await execDuckDbRun(conn, 'BEGIN TRANSACTION');
        try {
          for (const stmt of mig.statements) {
            await execDuckDbRun(conn, stmt);
          }
          await execDuckDbRun(
            conn,
            `INSERT INTO _duckdb_schema_migrations (version, description, applied_at)
             VALUES ($1, $2, $3)
             ON CONFLICT (version) DO NOTHING`,
            [mig.version, mig.description, new Date().toISOString()],
          );
          await execDuckDbRun(conn, 'COMMIT');
        } catch (err) {
          await execDuckDbRun(conn, 'ROLLBACK').catch(() => undefined);
          throw err;
        }
      }
      if (this.mode === 'file') {
        await execDuckDbRun(conn, 'CHECKPOINT').catch(() => undefined);
        this.pendingWritesSinceCheckpoint = 0;
      }
    }, false);
  }

  async ensureSchema(): Promise<void> {
    await this.init();
  }

  async inspectRawSchema(): Promise<RawSchemaInspection> {
    return this.runRead(async (conn) =>
      inspectRawSqlSchema({
        engine: 'duckdb',
        query: async <T extends Record<string, unknown>>(sql: string, values?: unknown[]) => {
          return execDuckDbQuery<T>(conn, sql, values ?? []);
        },
      }),
    );
  }

  async runReadQuery<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    return this.runRead((conn) => execDuckDbQuery<T>(conn, sql, params));
  }

  async ping(): Promise<boolean> {
    try {
      const rows = await this.runRead((conn) => execDuckDbQuery<{ ok: number }>(conn, 'SELECT 1 AS ok'));
      return Number(rows[0]?.ok) === 1;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    // Wait for queued writes to finish and checkpoint before closing
    try {
      await this.writeTail;
      if (this.mode === 'file') {
        await execDuckDbRun(this.writerConn, 'CHECKPOINT').catch(() => undefined);
      }
    } finally {
      this.closed = true;
      for (const r of this.readerConns) {
        try {
          r.closeSync();
        } catch {
          // ignore
        }
      }
      try {
        this.writerConn.closeSync();
      } catch {
        // ignore
      }
      try {
        this.instance.closeSync();
      } catch {
        // ignore
      }
    }
  }

  getFileSizeBytes(): number {
    if (!this.filePath) return 0;
    try {
      const stat = fs.statSync(this.filePath);
      return stat.size;
    } catch {
      return 0;
    }
  }

  async getDiagnostics(): Promise<DuckDbDiagnostics> {
    const rowCounts = await this.countCollections().catch(() => ({}));
    const totalRows = Object.values(rowCounts).reduce((sum, n) => sum + Number(n || 0), 0);
    return {
      available: true,
      mode: this.mode,
      databaseName: this.databaseName,
      filePath: this.filePath,
      fileSizeBytes: this.getFileSizeBytes(),
      serverVersion: this.serverVersion,
      security: this.security,
      rowCounts,
      totalRows,
      writeQueueDepth: this.writeQueueDepth,
      pendingWritesSinceCheckpoint: this.pendingWritesSinceCheckpoint,
      loadError: getDuckDbLoadError(),
      persistenceWarning:
        this.mode === 'memory'
          ? 'Memory mode: data is stored in RAM and will be lost when the server restarts.'
          : 'File mode: the database file lives on this server\'s local disk and may be lost on redeploy unless a persistent volume is mounted.',
    };
  }

  /**
   * Exports all tables via parameterized SELECT queries and gzips the envelope in Node.
   * This preserves `enable_external_access: 'false'` while producing portable compressed backups.
   */
  async exportCompressedBackup(): Promise<{ buffer: Buffer; envelope: DuckDbBackupEnvelope }> {
    const tables: Record<string, Record<string, unknown>[]> = {};
    const rowCounts: Record<string, number> = {};
    await this.runRead(async (conn) => {
      for (const tbl of DIRECT_BACKUP_TABLES) {
        const rows = await execDuckDbQuery<Record<string, unknown>>(conn, `SELECT * FROM ${tbl}`);
        tables[tbl] = rows;
        rowCounts[tbl] = rows.length;
      }
    });
    const envelope: DuckDbBackupEnvelope = {
      engine: 'duckdb',
      version: '1.0',
      exportedAtUtc: new Date().toISOString(),
      databaseName: this.databaseName,
      rowCounts,
      tables,
    };
    const buffer = zlib.gzipSync(Buffer.from(JSON.stringify(envelope), 'utf8'));
    return { buffer, envelope };
  }

  /**
   * Restores a gzipped backup envelope inside a single atomic write transaction + CHECKPOINT.
   */
  async restoreFromCompressedBackup(buffer: Buffer): Promise<{
    restoredTables: number;
    restoredRows: number;
    exportedAtUtc: string;
  }> {
    const raw = zlib.gunzipSync(buffer).toString('utf8');
    const parsed = JSON.parse(raw) as Partial<DuckDbBackupEnvelope>;
    if (!parsed || parsed.engine !== 'duckdb' || !parsed.tables || typeof parsed.tables !== 'object') {
      throw new Error('Invalid DuckDB backup archive format');
    }
    let restoredRows = 0;
    let restoredTables = 0;

    await this.withTransaction(async () => {
      const conn = this.txStorage.getStore() ?? this.writerConn;
      for (const tbl of DIRECT_BACKUP_TABLES) {
        const rows = Array.isArray(parsed.tables?.[tbl]) ? parsed.tables![tbl] : null;
        if (!rows) continue;
        await execDuckDbRun(conn, `DELETE FROM ${tbl}`);
        restoredTables += 1;
        for (const row of rows) {
          await this.insertRawBackupRow(conn, tbl, row);
          restoredRows += 1;
        }
      }
    });
    await this.checkpoint();
    return {
      restoredTables,
      restoredRows,
      exportedAtUtc: typeof parsed.exportedAtUtc === 'string' ? parsed.exportedAtUtc : new Date().toISOString(),
    };
  }

  private async insertRawBackupRow(
    conn: DuckDbConnection,
    table: (typeof DIRECT_BACKUP_TABLES)[number],
    row: Record<string, unknown>,
  ): Promise<void> {
    switch (table) {
      case 'companies':
        await execDuckDbRun(
          conn,
          `INSERT INTO companies (id, slug, code, name, is_demo, payload_json, created_at_utc, updated_at_utc)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            String(row.id),
            String(row.slug),
            row.code ? String(row.code) : null,
            String(row.name),
            Boolean(row.is_demo),
            String(row.payload_json),
            String(row.created_at_utc),
            String(row.updated_at_utc),
          ],
        );
        break;
      case 'users':
        await execDuckDbRun(
          conn,
          `INSERT INTO users (id, company_id, email, employee_code, full_name, role, active, payload_json, created_at_utc)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            String(row.id),
            String(row.company_id),
            String(row.email),
            row.employee_code ? String(row.employee_code) : null,
            String(row.full_name),
            String(row.role),
            Boolean(row.active),
            String(row.payload_json),
            String(row.created_at_utc),
          ],
        );
        break;
      case 'refresh_tokens':
        await execDuckDbRun(
          conn,
          `INSERT INTO refresh_tokens (id, company_id, family_id, user_id, token_hash, expires_at_ms, revoked_at_utc)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            String(row.id),
            String(row.company_id),
            String(row.family_id),
            String(row.user_id),
            String(row.token_hash),
            Number(row.expires_at_ms),
            row.revoked_at_utc ? String(row.revoked_at_utc) : null,
          ],
        );
        break;
      case 'worksites':
        await execDuckDbRun(
          conn,
          `INSERT INTO worksites (id, company_id, code, name, active, payload_json, created_at_utc)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            String(row.id),
            String(row.company_id),
            row.code ? String(row.code) : null,
            String(row.name),
            Boolean(row.active),
            String(row.payload_json),
            String(row.created_at_utc),
          ],
        );
        break;
      case 'employees':
        await execDuckDbRun(
          conn,
          `INSERT INTO employees (id, company_id, user_id, employee_code, email, full_name, work_site_id, national_id_hash, mobile_hash, active, payload_json, created_at_utc)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            String(row.id),
            String(row.company_id),
            String(row.user_id),
            row.employee_code ? String(row.employee_code) : null,
            String(row.email),
            String(row.full_name),
            String(row.work_site_id),
            String(row.national_id_hash),
            String(row.mobile_hash),
            Boolean(row.active),
            String(row.payload_json),
            String(row.created_at_utc),
          ],
        );
        break;
      case 'attendance':
        await execDuckDbRun(
          conn,
          `INSERT INTO attendance (id, company_id, employee_id, work_site_id, check_in_utc, check_out_utc, updated_at_utc, payload_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            String(row.id),
            String(row.company_id),
            String(row.employee_id),
            String(row.work_site_id),
            String(row.check_in_utc),
            row.check_out_utc ? String(row.check_out_utc) : null,
            String(row.updated_at_utc || row.check_out_utc || row.check_in_utc),
            String(row.payload_json),
          ],
        );
        break;
      case 'audit_logs':
        await execDuckDbRun(
          conn,
          `INSERT INTO audit_logs (id, company_id, action, occurred_at_utc, payload_json)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            String(row.id),
            String(row.company_id),
            String(row.action),
            String(row.occurred_at_utc),
            String(row.payload_json),
          ],
        );
        break;
      case 'kv_collections':
        await execDuckDbRun(
          conn,
          `INSERT INTO kv_collections (collection_name, company_id, doc_id, payload_json, updated_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            String(row.collection_name),
            String(row.company_id),
            String(row.doc_id),
            String(row.payload_json),
            String(row.updated_at || new Date().toISOString()),
          ],
        );
        break;
      case 'wizard_drafts':
        await execDuckDbRun(
          conn,
          `INSERT INTO wizard_drafts (draft_key, payload_json, updated_at)
           VALUES ($1, $2, $3)`,
          [String(row.draft_key), String(row.payload_json), String(row.updated_at || new Date().toISOString())],
        );
        break;
      case 'system_schema_state':
        await execDuckDbRun(
          conn,
          `INSERT INTO system_schema_state (id, payload_json) VALUES ($1, $2)`,
          [String(row.id), String(row.payload_json)],
        );
        break;
      case 'location_pings':
        await execDuckDbRun(
          conn,
          `INSERT INTO location_pings (id, company_id, employee_id, user_id, work_site_id, latitude, longitude, accuracy_meters, inside_zone, captured_at_utc, received_at_utc)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            String(row.id),
            String(row.company_id),
            String(row.employee_id),
            String(row.user_id),
            String(row.work_site_id),
            Number(row.latitude),
            Number(row.longitude),
            row.accuracy_meters !== null && row.accuracy_meters !== undefined ? Number(row.accuracy_meters) : null,
            row.inside_zone !== null && row.inside_zone !== undefined ? Boolean(row.inside_zone) : null,
            String(row.captured_at_utc),
            String(row.received_at_utc),
          ],
        );
        break;
    }
  }

  // ---- Generic KV helpers ----
  private async kvList<T>(collectionName: string, companyId?: string): Promise<T[]> {
    const rows = await this.runRead((conn) =>
      companyId
        ? execDuckDbQuery<{ payload_json: string }>(
            conn,
            'SELECT payload_json FROM kv_collections WHERE collection_name = $1 AND company_id = $2 ORDER BY updated_at DESC, doc_id ASC',
            [collectionName, companyId],
          )
        : execDuckDbQuery<{ payload_json: string }>(
            conn,
            'SELECT payload_json FROM kv_collections WHERE collection_name = $1 ORDER BY updated_at DESC, doc_id ASC',
            [collectionName],
          ),
    );
    return rows.map((r) => parseJsonPayload<T>(r.payload_json)).filter((x): x is T => x !== null);
  }

  private async kvGet<T>(collectionName: string, companyId: string, docId: string): Promise<T | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM kv_collections WHERE collection_name = $1 AND company_id = $2 AND doc_id = $3',
        [collectionName, companyId, docId],
      ),
    );
    return parseJsonPayload<T>(rows[0]?.payload_json);
  }

  private async kvUpsert<T>(collectionName: string, companyId: string, docId: string, payload: T): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        `INSERT INTO kv_collections (collection_name, company_id, doc_id, payload_json, updated_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (collection_name, company_id, doc_id)
         DO UPDATE SET payload_json = EXCLUDED.payload_json, updated_at = EXCLUDED.updated_at`,
        [collectionName, companyId, docId, JSON.stringify(payload), new Date().toISOString()],
      ),
    );
  }

  private async kvDelete(collectionName: string, companyId: string, docId: string): Promise<boolean> {
    return this.enqueueWrite(async (conn) => {
      const existing = await execDuckDbQuery<{ cnt: number }>(
        conn,
        'SELECT COUNT(*) AS cnt FROM kv_collections WHERE collection_name = $1 AND company_id = $2 AND doc_id = $3',
        [collectionName, companyId, docId],
      );
      if (Number(existing[0]?.cnt || 0) === 0) return false;
      await execDuckDbRun(
        conn,
        'DELETE FROM kv_collections WHERE collection_name = $1 AND company_id = $2 AND doc_id = $3',
        [collectionName, companyId, docId],
      );
      return true;
    });
  }

  // ---- Users ----
  async countUsers(): Promise<number> {
    const rows = await this.runRead((conn) => execDuckDbQuery<{ cnt: number }>(conn, 'SELECT COUNT(*) AS cnt FROM users'));
    return Number(rows[0]?.cnt || 0);
  }

  async getUserById(userId: string): Promise<User | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(conn, 'SELECT payload_json FROM users WHERE id = $1', [userId]),
    );
    return parseJsonPayload<User>(rows[0]?.payload_json);
  }

  async findUserByEmail(email: string): Promise<User | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM users WHERE LOWER(email) = $1 LIMIT 1',
        [email.trim().toLowerCase()],
      ),
    );
    return parseJsonPayload<User>(rows[0]?.payload_json);
  }

  async findUserByEmployeeCode(employeeCode: string): Promise<User | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM users WHERE UPPER(employee_code) = $1 LIMIT 1',
        [employeeCode.trim().toUpperCase()],
      ),
    );
    return parseJsonPayload<User>(rows[0]?.payload_json);
  }

  async findUserByCompanyIdentifier(companyId: string, identifier: string): Promise<User | null> {
    const clean = identifier.trim();
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        `SELECT payload_json FROM users
         WHERE company_id = $1 AND (LOWER(email) = $2 OR UPPER(employee_code) = $3)
         LIMIT 1`,
        [companyId, clean.toLowerCase(), clean.toUpperCase()],
      ),
    );
    return parseJsonPayload<User>(rows[0]?.payload_json);
  }

  async createUser(user: User): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        `INSERT INTO users (id, company_id, email, employee_code, full_name, role, active, payload_json, created_at_utc)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO UPDATE SET
           company_id = EXCLUDED.company_id,
           email = EXCLUDED.email,
           employee_code = EXCLUDED.employee_code,
           full_name = EXCLUDED.full_name,
           role = EXCLUDED.role,
           active = EXCLUDED.active,
           payload_json = EXCLUDED.payload_json`,
        [
          user.id,
          user.companyId,
          user.email.trim().toLowerCase(),
          user.employeeCode || null,
          user.fullName,
          user.role,
          Boolean(user.active),
          JSON.stringify(user),
          user.createdAtUtc,
        ],
      ),
    );
  }

  async updateUserPassword(userId: string, passwordHash: string, mustChangePassword: boolean): Promise<void> {
    const user = await this.getUserById(userId);
    if (!user) return;
    user.passwordHash = passwordHash;
    user.mustChangePassword = mustChangePassword;
    await this.createUser(user);
  }

  async updateUserThemePreference(userId: string, theme: ThemePreference): Promise<void> {
    const user = await this.getUserById(userId);
    if (!user) return;
    user.themePreference = theme;
    await this.createUser(user);
  }

  async updateUserLanguagePreference(userId: string, lang: 'en' | 'ar'): Promise<void> {
    const user = await this.getUserById(userId);
    if (!user) return;
    user.languagePreference = lang;
    await this.createUser(user);
  }

  // ---- Refresh Tokens ----
  async saveRefreshToken(token: RefreshTokenRecord): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        `INSERT INTO refresh_tokens (id, company_id, family_id, user_id, token_hash, expires_at_ms, revoked_at_utc)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE SET revoked_at_utc = EXCLUDED.revoked_at_utc`,
        [
          token.id,
          token.companyId,
          token.familyId,
          token.userId,
          token.tokenHash,
          token.expiresAtMs,
          token.revokedAtUtc || null,
        ],
      ),
    );
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{
        id: string;
        company_id: string;
        family_id: string;
        user_id: string;
        token_hash: string;
        expires_at_ms: number;
        revoked_at_utc: string | null;
      }>(
        conn,
        'SELECT id, company_id, family_id, user_id, token_hash, expires_at_ms, revoked_at_utc FROM refresh_tokens WHERE token_hash = $1 LIMIT 1',
        [tokenHash],
      ),
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      companyId: r.company_id,
      familyId: r.family_id,
      userId: r.user_id,
      tokenHash: r.token_hash,
      expiresAtMs: Number(r.expires_at_ms),
      revokedAtUtc: r.revoked_at_utc ?? null,
    };
  }

  async revokeRefreshTokenById(id: string): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(conn, 'UPDATE refresh_tokens SET revoked_at_utc = $1 WHERE id = $2', [
        new Date().toISOString(),
        id,
      ]),
    );
  }

  async revokeRefreshFamily(familyId: string): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        'UPDATE refresh_tokens SET revoked_at_utc = $1 WHERE family_id = $2 AND revoked_at_utc IS NULL',
        [new Date().toISOString(), familyId],
      ),
    );
  }

  // ---- Companies ----
  async listCompanies(): Promise<Company[]> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(conn, 'SELECT payload_json FROM companies ORDER BY created_at_utc ASC'),
    );
    return rows
      .map((r) => parseJsonPayload<Company>(r.payload_json))
      .filter((c): c is Company => c !== null)
      .map((c) => withCompanyLogoUrl(c));
  }

  async getCompanyById(companyId: string): Promise<Company | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(conn, 'SELECT payload_json FROM companies WHERE id = $1', [companyId]),
    );
    const c = parseJsonPayload<Company>(rows[0]?.payload_json);
    return c ? withCompanyLogoUrl(c) : null;
  }

  async findCompanyBySlug(slug: string): Promise<Company | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM companies WHERE LOWER(slug) = $1 LIMIT 1',
        [slug.trim().toLowerCase()],
      ),
    );
    const c = parseJsonPayload<Company>(rows[0]?.payload_json);
    return c ? withCompanyLogoUrl(c) : null;
  }

  async findCompanyByCode(code: string): Promise<Company | null> {
    const normalized = normalizeCompanyCode(code);
    if (!normalized) return null;
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM companies WHERE UPPER(code) = $1 LIMIT 1',
        [normalized],
      ),
    );
    const c = parseJsonPayload<Company>(rows[0]?.payload_json);
    return c ? withCompanyLogoUrl(c) : null;
  }

  async createCompany(company: Company): Promise<void> {
    const withUrl = withCompanyLogoUrl(company);
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        `INSERT INTO companies (id, slug, code, name, is_demo, payload_json, created_at_utc, updated_at_utc)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET
           slug = EXCLUDED.slug,
           code = EXCLUDED.code,
           name = EXCLUDED.name,
           is_demo = EXCLUDED.is_demo,
           payload_json = EXCLUDED.payload_json,
           updated_at_utc = EXCLUDED.updated_at_utc`,
        [
          withUrl.id,
          withUrl.slug.trim().toLowerCase(),
          withUrl.code ? normalizeCompanyCode(withUrl.code) : null,
          withUrl.name,
          Boolean(withUrl.isDemo),
          JSON.stringify(withUrl),
          withUrl.createdAtUtc,
          withUrl.updatedAtUtc || withUrl.createdAtUtc,
        ],
      ),
    );
  }

  async updateCompany(company: Company): Promise<void> {
    await this.createCompany(company);
  }

  // ---- WorkSites ----
  async listWorkSites(companyId: string): Promise<WorkSite[]> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM worksites WHERE company_id = $1 ORDER BY created_at_utc ASC',
        [companyId],
      ),
    );
    return rows.map((r) => parseJsonPayload<WorkSite>(r.payload_json)).filter((w): w is WorkSite => w !== null);
  }

  async getWorkSiteById(companyId: string, workSiteId: string): Promise<WorkSite | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM worksites WHERE company_id = $1 AND id = $2',
        [companyId, workSiteId],
      ),
    );
    return parseJsonPayload<WorkSite>(rows[0]?.payload_json);
  }

  async createWorkSite(site: WorkSite): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        `INSERT INTO worksites (id, company_id, code, name, active, payload_json, created_at_utc)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE SET
           code = EXCLUDED.code,
           name = EXCLUDED.name,
           active = EXCLUDED.active,
           payload_json = EXCLUDED.payload_json`,
        [
          site.id,
          site.companyId,
          site.code || null,
          site.name,
          Boolean(site.active),
          JSON.stringify(site),
          site.createdAtUtc,
        ],
      ),
    );
  }

  async updateWorkSite(site: WorkSite): Promise<void> {
    await this.createWorkSite(site);
  }

  async deleteWorkSite(companyId: string, workSiteId: string): Promise<boolean> {
    return this.enqueueWrite(async (conn) => {
      const existing = await execDuckDbQuery<{ cnt: number }>(
        conn,
        'SELECT COUNT(*) AS cnt FROM worksites WHERE company_id = $1 AND id = $2',
        [companyId, workSiteId],
      );
      if (Number(existing[0]?.cnt || 0) === 0) return false;
      await execDuckDbRun(conn, 'DELETE FROM worksites WHERE company_id = $1 AND id = $2', [companyId, workSiteId]);
      return true;
    });
  }

  // ---- Employees ----
  async listEmployees(companyId: string, query: string, searchHash: string): Promise<EmployeeRecord[]> {
    const clean = (query || '').trim().toLowerCase();
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM employees WHERE company_id = $1 ORDER BY created_at_utc DESC',
        [companyId],
      ),
    );
    const list = rows
      .map((r) => parseJsonPayload<EmployeeRecord>(r.payload_json))
      .filter((e): e is EmployeeRecord => e !== null);
    if (!clean) return list;
    return list.filter(
      (e) =>
        e.fullName.toLowerCase().includes(clean) ||
        (e.fullNameAr && e.fullNameAr.toLowerCase().includes(clean)) ||
        e.email.toLowerCase().includes(clean) ||
        (e.employeeCode && e.employeeCode.toLowerCase().includes(clean)) ||
        (searchHash && (e.nationalIdHash === searchHash || e.mobileHash === searchHash)),
    );
  }

  async findEmployeeByUserId(companyId: string, userId: string): Promise<EmployeeRecord | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM employees WHERE company_id = $1 AND user_id = $2 LIMIT 1',
        [companyId, userId],
      ),
    );
    return parseJsonPayload<EmployeeRecord>(rows[0]?.payload_json);
  }

  async hasDuplicateEmployee(companyId: string, nationalIdHash: string, email: string): Promise<boolean> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ cnt: number }>(
        conn,
        'SELECT COUNT(*) AS cnt FROM employees WHERE company_id = $1 AND (national_id_hash = $2 OR LOWER(email) = $3)',
        [companyId, nationalIdHash, email.trim().toLowerCase()],
      ),
    );
    return Number(rows[0]?.cnt || 0) > 0;
  }

  async createEmployee(emp: EmployeeRecord): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        `INSERT INTO employees (id, company_id, user_id, employee_code, email, full_name, work_site_id, national_id_hash, mobile_hash, active, payload_json, created_at_utc)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (id) DO UPDATE SET
           employee_code = EXCLUDED.employee_code,
           email = EXCLUDED.email,
           full_name = EXCLUDED.full_name,
           work_site_id = EXCLUDED.work_site_id,
           active = EXCLUDED.active,
           payload_json = EXCLUDED.payload_json`,
        [
          emp.id,
          emp.companyId,
          emp.userId,
          emp.employeeCode || null,
          emp.email.trim().toLowerCase(),
          emp.fullName,
          emp.workSiteId,
          emp.nationalIdHash,
          emp.mobileHash,
          Boolean(emp.active),
          JSON.stringify(emp),
          emp.createdAtUtc,
        ],
      ),
    );
  }

  async updateEmployeeProfile(
    companyId: string,
    employeeId: string,
    patch: Parameters<DataStore['updateEmployeeProfile']>[2],
  ): Promise<EmployeeRecord | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM employees WHERE company_id = $1 AND id = $2',
        [companyId, employeeId],
      ),
    );
    const existing = parseJsonPayload<EmployeeRecord>(rows[0]?.payload_json);
    if (!existing) return null;
    const updated: EmployeeRecord = {
      ...existing,
      ...(patch.fullName !== undefined ? { fullName: patch.fullName } : {}),
      ...(patch.fullNameAr !== undefined ? { fullNameAr: patch.fullNameAr } : {}),
      ...(patch.jobTitle !== undefined ? { jobTitle: patch.jobTitle } : {}),
      ...(patch.designation !== undefined ? { designation: patch.designation } : {}),
      ...(patch.dob !== undefined ? { dob: patch.dob } : {}),
      ...(patch.nationality !== undefined ? { nationality: patch.nationality } : {}),
      ...(patch.gender !== undefined ? { gender: patch.gender } : {}),
      ...(patch.address !== undefined ? { address: patch.address } : {}),
      ...(patch.secondaryPhone !== undefined ? { secondaryPhone: patch.secondaryPhone } : {}),
      ...(patch.emergencyContactName !== undefined ? { emergencyContactName: patch.emergencyContactName } : {}),
      ...(patch.emergencyContactPhone !== undefined ? { emergencyContactPhone: patch.emergencyContactPhone } : {}),
      ...(patch.emergencyContactRelation !== undefined
        ? { emergencyContactRelation: patch.emergencyContactRelation }
        : {}),
      ...(patch.profileSubmissionStatus !== undefined
        ? { profileSubmissionStatus: patch.profileSubmissionStatus }
        : {}),
      ...(patch.profileReviewComment !== undefined ? { profileReviewComment: patch.profileReviewComment } : {}),
      ...(patch.profileUpdatedAtUtc !== undefined ? { profileUpdatedAtUtc: patch.profileUpdatedAtUtc } : {}),
      ...(patch.employeeCode !== undefined ? { employeeCode: patch.employeeCode } : {}),
      ...(patch.active !== undefined ? { active: patch.active } : {}),
      ...(patch.photoFileId !== undefined ? { photoFileId: patch.photoFileId } : {}),
      ...(patch.originalPhotoFileId !== undefined ? { originalPhotoFileId: patch.originalPhotoFileId } : {}),
      ...(patch.processedPhotoFileId !== undefined ? { processedPhotoFileId: patch.processedPhotoFileId } : {}),
      ...(patch.pendingPhotoFileId !== undefined ? { pendingPhotoFileId: patch.pendingPhotoFileId } : {}),
      ...(patch.photoStatus !== undefined ? { photoStatus: patch.photoStatus } : {}),
      ...(patch.photoReviewComment !== undefined ? { photoReviewComment: patch.photoReviewComment } : {}),
      ...(patch.photoConsentAcceptedAtUtc !== undefined
        ? { photoConsentAcceptedAtUtc: patch.photoConsentAcceptedAtUtc }
        : {}),
      ...(patch.photoUpdatedAtUtc !== undefined ? { photoUpdatedAtUtc: patch.photoUpdatedAtUtc } : {}),
      ...(patch.photoChinCropRatio !== undefined ? { photoChinCropRatio: patch.photoChinCropRatio } : {}),
      ...(patch.photoProcessorName !== undefined ? { photoProcessorName: patch.photoProcessorName } : {}),
      ...(patch.department !== undefined ? { department: patch.department } : {}),
      ...(patch.workSiteId !== undefined ? { workSiteId: patch.workSiteId } : {}),
      ...(patch.employeeType !== undefined ? { employeeType: patch.employeeType } : {}),
      ...(patch.contractorId !== undefined ? { contractorId: patch.contractorId || undefined } : {}),
      ...(patch.role !== undefined ? { role: patch.role } : {}),
      ...(patch.assignedProjectIds !== undefined ? { assignedProjectIds: [...patch.assignedProjectIds] } : {}),
    };
    await this.createEmployee(updated);
    const user = await this.getUserById(existing.userId);
    if (user) {
      if (patch.fullName) user.fullName = patch.fullName;
      if (patch.role) user.role = patch.role;
      if (patch.assignedProjectIds !== undefined) user.assignedProjectIds = [...patch.assignedProjectIds];
      await this.createUser(user);
    }
    return updated;
  }

  // ---- Attendance ----
  async listAttendance(companyId: string, employeeIdFilter?: string): Promise<AttendanceRecord[]> {
    const rows = await this.runRead((conn) =>
      employeeIdFilter
        ? execDuckDbQuery<{ payload_json: string }>(
            conn,
            'SELECT payload_json FROM attendance WHERE company_id = $1 AND employee_id = $2 ORDER BY check_in_utc DESC',
            [companyId, employeeIdFilter],
          )
        : execDuckDbQuery<{ payload_json: string }>(
            conn,
            'SELECT payload_json FROM attendance WHERE company_id = $1 ORDER BY check_in_utc DESC',
            [companyId],
          ),
    );
    return rows
      .map((r) => parseJsonPayload<AttendanceRecord>(r.payload_json))
      .filter((a): a is AttendanceRecord => a !== null);
  }

  async findOpenAttendance(companyId: string, employeeId: string): Promise<AttendanceRecord | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM attendance WHERE company_id = $1 AND employee_id = $2 AND check_out_utc IS NULL ORDER BY check_in_utc DESC LIMIT 1',
        [companyId, employeeId],
      ),
    );
    return parseJsonPayload<AttendanceRecord>(rows[0]?.payload_json);
  }

  async getAttendanceById(companyId: string, recordId: string): Promise<AttendanceRecord | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(
        conn,
        'SELECT payload_json FROM attendance WHERE company_id = $1 AND id = $2',
        [companyId, recordId],
      ),
    );
    return parseJsonPayload<AttendanceRecord>(rows[0]?.payload_json);
  }

  async createAttendance(rec: AttendanceRecord): Promise<void> {
    const updatedAt =
      (rec as unknown as { updatedAtUtc?: string }).updatedAtUtc ||
      rec.checkOutUtc ||
      rec.checkInUtc ||
      new Date().toISOString();
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        `INSERT INTO attendance (id, company_id, employee_id, work_site_id, check_in_utc, check_out_utc, updated_at_utc, payload_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET
           work_site_id = EXCLUDED.work_site_id,
           check_in_utc = EXCLUDED.check_in_utc,
           check_out_utc = EXCLUDED.check_out_utc,
           updated_at_utc = EXCLUDED.updated_at_utc,
           payload_json = EXCLUDED.payload_json`,
        [
          rec.id,
          rec.companyId,
          rec.employeeId,
          rec.workSiteId,
          rec.checkInUtc,
          rec.checkOutUtc || null,
          updatedAt,
          JSON.stringify(rec),
        ],
      ),
    );
  }

  async updateAttendance(rec: AttendanceRecord): Promise<void> {
    await this.createAttendance(rec);
  }

  // ---- Audit ----
  async appendAudit(entry: Omit<AuditEntry, 'id' | 'occurredAtUtc'>): Promise<void> {
    const rec: AuditEntry = {
      id: uuidv7(),
      ...entry,
      before: redactAuditSnapshot(entry.before),
      after: redactAuditSnapshot(entry.after),
      occurredAtUtc: new Date().toISOString(),
    };
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        'INSERT INTO audit_logs (id, company_id, action, occurred_at_utc, payload_json) VALUES ($1, $2, $3, $4, $5)',
        [rec.id, rec.companyId, rec.action, rec.occurredAtUtc, JSON.stringify(rec)],
      ),
    );
  }

  async queryAudit(params: AuditQueryParams): Promise<AuditPage> {
    const args: unknown[] = [params.companyId];
    let sql = 'SELECT payload_json FROM audit_logs WHERE company_id = $1';
    if (params.action) {
      args.push(params.action);
      sql += ` AND action = $${args.length}`;
    }
    if (params.cursor) {
      try {
        const decodedId = Buffer.from(params.cursor, 'base64url').toString('utf8');
        args.push(decodedId);
        sql += ` AND id < $${args.length}`;
      } catch {
        // ignore invalid cursor
      }
    }
    args.push(params.limit + 1);
    sql += ` ORDER BY id DESC LIMIT $${args.length}`;
    const rows = await this.runRead((conn) => execDuckDbQuery<{ payload_json: string }>(conn, sql, args));
    const hasMore = rows.length > params.limit;
    const items = (hasMore ? rows.slice(0, params.limit) : rows)
      .map((r) => parseJsonPayload<AuditEntry>(r.payload_json))
      .filter((x): x is AuditEntry => x !== null);
    const nextCursor =
      hasMore && items.length > 0 ? Buffer.from(items[items.length - 1].id, 'utf8').toString('base64url') : undefined;
    return { items, nextCursor, hasMore };
  }

  // ---- Hello ----
  async listHello(companyId: string): Promise<HelloGreeting[]> {
    return this.kvList<HelloGreeting>('hello_greetings', companyId);
  }

  async createHello(greeting: HelloGreeting): Promise<void> {
    await this.kvUpsert('hello_greetings', greeting.companyId, greeting.id, greeting);
  }

  // ---- Wizard Drafts ----
  async getWizardDraft(key: string): Promise<WizardDraftPayload | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(conn, 'SELECT payload_json FROM wizard_drafts WHERE draft_key = $1', [key]),
    );
    return parseJsonPayload<WizardDraftPayload>(rows[0]?.payload_json);
  }

  async saveWizardDraft(key: string, payload: WizardDraftPayload): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        `INSERT INTO wizard_drafts (draft_key, payload_json, updated_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (draft_key) DO UPDATE SET payload_json = EXCLUDED.payload_json, updated_at = EXCLUDED.updated_at`,
        [key, JSON.stringify(payload), new Date().toISOString()],
      ),
    );
  }

  // ---- Schema Migrations & Locks ----
  async listSchemaMigrations(): Promise<SchemaMigrationRecord[]> {
    const list = await this.kvList<SchemaMigrationRecord>('schema_migrations');
    return list.sort((a, b) => a.id.localeCompare(b.id));
  }

  async upsertSchemaMigration(rec: SchemaMigrationRecord): Promise<void> {
    await this.kvUpsert('schema_migrations', '_system_', rec.id, rec);
  }

  async acquireMigrationLock(lockId: string, ownerId: string, ttlMs: number): Promise<boolean> {
    return this.enqueueWrite(async (conn) => {
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + Math.max(1000, ttlMs)).toISOString();
      const existing = await execDuckDbQuery<{ owner_id: string; expires_at_utc: string }>(
        conn,
        'SELECT owner_id, expires_at_utc FROM migration_locks WHERE lock_id = $1',
        [lockId],
      );
      const row = existing[0];
      if (!row || row.owner_id === ownerId || String(row.expires_at_utc) <= nowIso) {
        await execDuckDbRun(
          conn,
          `INSERT INTO migration_locks (lock_id, owner_id, acquired_at_utc, expires_at_utc)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (lock_id) DO UPDATE SET
             owner_id = EXCLUDED.owner_id,
             acquired_at_utc = EXCLUDED.acquired_at_utc,
             expires_at_utc = EXCLUDED.expires_at_utc`,
          [lockId, ownerId, nowIso, expiresAt],
        );
        return true;
      }
      return false;
    });
  }

  async releaseMigrationLock(lockId: string, ownerId: string): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(conn, 'DELETE FROM migration_locks WHERE lock_id = $1 AND owner_id = $2', [lockId, ownerId]),
    );
  }

  async getSystemSchemaState(): Promise<SystemSchemaState | null> {
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{ payload_json: string }>(conn, 'SELECT payload_json FROM system_schema_state WHERE id = $1', [
        'global',
      ]),
    );
    return parseJsonPayload<SystemSchemaState>(rows[0]?.payload_json);
  }

  async saveSystemSchemaState(state: SystemSchemaState): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        `INSERT INTO system_schema_state (id, payload_json)
         VALUES ($1, $2)
         ON CONFLICT (id) DO UPDATE SET payload_json = EXCLUDED.payload_json`,
        ['global', JSON.stringify(state)],
      ),
    );
  }

  async listSystemUpdateHistory(): Promise<SystemUpdateHistoryRecord[]> {
    const list = await this.kvList<SystemUpdateHistoryRecord>('update_history');
    return list.sort((a, b) => (b.startedAtUtc || '').localeCompare(a.startedAtUtc || ''));
  }

  async appendSystemUpdateHistory(rec: SystemUpdateHistoryRecord): Promise<void> {
    await this.kvUpsert('update_history', '_system_', rec.id, rec);
  }

  // ---- Sessions ----
  async saveSessionRecord(rec: PersistedSessionRecord): Promise<void> {
    await this.kvUpsert('server_sessions', '_sessions_', rec.tokenHash, rec);
  }

  async getSessionRecordByTokenHash(tokenHash: string): Promise<PersistedSessionRecord | null> {
    return this.kvGet<PersistedSessionRecord>('server_sessions', '_sessions_', tokenHash);
  }

  async revokeSessionRecordByTokenHash(tokenHash: string): Promise<void> {
    const existing = await this.getSessionRecordByTokenHash(tokenHash);
    if (existing && !existing.revokedAtUtc) {
      existing.revokedAtUtc = new Date().toISOString();
      await this.saveSessionRecord(existing);
    }
  }

  // ---- RBAC ----
  async listCompanyRoles(companyId: string): Promise<CompanyRole[]> {
    const existing = await this.kvList<CompanyRole>('company_roles', companyId);
    if (existing.length > 0) return existing;
    const seeded = createSeedRolesForCompany(companyId);
    for (const r of seeded) {
      await this.kvUpsert('company_roles', companyId, r.id, r);
    }
    return seeded;
  }

  async getCompanyRoleById(companyId: string, roleId: string): Promise<CompanyRole | null> {
    return this.kvGet<CompanyRole>('company_roles', companyId, roleId);
  }

  async createCompanyRole(role: CompanyRole): Promise<void> {
    await this.kvUpsert('company_roles', role.companyId, role.id, role);
  }

  async updateCompanyRole(role: CompanyRole): Promise<void> {
    await this.kvUpsert('company_roles', role.companyId, role.id, role);
  }

  async deleteCompanyRole(companyId: string, roleId: string): Promise<boolean> {
    return this.kvDelete('company_roles', companyId, roleId);
  }

  async getCompanyPermissionMatrix(companyId: string): Promise<CompanyPermissionMatrix | null> {
    return this.kvGet<CompanyPermissionMatrix>('company_permission_matrices', companyId, companyId);
  }

  async saveCompanyPermissionMatrix(matrix: CompanyPermissionMatrix): Promise<void> {
    await this.kvUpsert('company_permission_matrices', matrix.companyId, matrix.companyId, matrix);
  }

  // ---- Shifts & Roster ----
  async listCompanyShifts(companyId: string): Promise<CompanyShift[]> {
    return this.kvList<CompanyShift>('company_shifts', companyId);
  }

  async getCompanyShiftById(companyId: string, shiftId: string): Promise<CompanyShift | null> {
    return this.kvGet<CompanyShift>('company_shifts', companyId, shiftId);
  }

  async createCompanyShift(shift: CompanyShift): Promise<void> {
    await this.kvUpsert('company_shifts', shift.companyId, shift.id, shift);
  }

  async updateCompanyShift(shift: CompanyShift): Promise<void> {
    await this.kvUpsert('company_shifts', shift.companyId, shift.id, shift);
  }

  async deleteCompanyShift(companyId: string, shiftId: string): Promise<boolean> {
    return this.kvDelete('company_shifts', companyId, shiftId);
  }

  async listShiftRoster(companyId: string, monthStr?: string): Promise<ShiftRosterAssignment[]> {
    const all = await this.kvList<ShiftRosterAssignment>('shift_roster', companyId);
    if (!monthStr) return all;
    return all.filter((r) => r.workDateLocal.startsWith(monthStr));
  }

  async upsertShiftRoster(assignment: ShiftRosterAssignment): Promise<void> {
    await this.kvUpsert('shift_roster', assignment.companyId, assignment.id, assignment);
  }

  // ---- Document Vault ----
  async listDocumentVaultConfigs(companyId: string): Promise<DocumentVaultConfigRecord[]> {
    return this.kvList<DocumentVaultConfigRecord>('document_vault_configs', companyId);
  }

  async getDocumentVaultConfig(companyId: string, provider: VaultProvider): Promise<DocumentVaultConfigRecord | null> {
    return this.kvGet<DocumentVaultConfigRecord>('document_vault_configs', companyId, provider);
  }

  async upsertDocumentVaultConfig(record: DocumentVaultConfigRecord): Promise<void> {
    await this.kvUpsert('document_vault_configs', record.companyId, record.provider, record);
  }

  async deleteDocumentVaultConfig(companyId: string, provider: VaultProvider): Promise<boolean> {
    return this.kvDelete('document_vault_configs', companyId, provider);
  }

  async listStoredDocuments(
    companyId: string,
    filter?: { employeeId?: string; docType?: string },
  ): Promise<StoredDocumentRecord[]> {
    const all = await this.kvList<StoredDocumentRecord>('stored_documents', companyId);
    return all.filter((d) => {
      if (filter?.employeeId && d.employeeId !== filter.employeeId) return false;
      if (filter?.docType && d.docType !== filter.docType) return false;
      return true;
    });
  }

  async getStoredDocumentById(companyId: string, docId: string): Promise<StoredDocumentRecord | null> {
    return this.kvGet<StoredDocumentRecord>('stored_documents', companyId, docId);
  }

  async getStoredDocumentByLegacyFileId(companyId: string, legacyFileId: string): Promise<StoredDocumentRecord | null> {
    const all = await this.kvList<StoredDocumentRecord>('stored_documents', companyId);
    return all.find((d) => d.legacyFileId === legacyFileId) ?? null;
  }

  async createStoredDocument(doc: StoredDocumentRecord): Promise<void> {
    await this.kvUpsert('stored_documents', doc.companyId, doc.id, doc);
  }

  async updateStoredDocument(doc: StoredDocumentRecord): Promise<void> {
    await this.kvUpsert('stored_documents', doc.companyId, doc.id, doc);
  }

  // ---- Assets ----
  async getAssetConfig(companyId: string): Promise<AssetConfig | null> {
    return this.kvGet<AssetConfig>('asset_configs', companyId, companyId);
  }

  async saveAssetConfig(config: AssetConfig): Promise<void> {
    await this.kvUpsert('asset_configs', config.companyId, config.companyId, config);
  }

  async listAssetCategories(companyId: string): Promise<AssetCategory[]> {
    return this.kvList<AssetCategory>('asset_categories', companyId);
  }

  async upsertAssetCategory(cat: AssetCategory): Promise<void> {
    await this.kvUpsert('asset_categories', cat.companyId, cat.id, cat);
  }

  async deleteAssetCategory(companyId: string, categoryId: string): Promise<boolean> {
    return this.kvDelete('asset_categories', companyId, categoryId);
  }

  async listProjectLocations(companyId: string, projectId?: string): Promise<ProjectLocation[]> {
    const all = await this.kvList<ProjectLocation>('project_locations', companyId);
    return projectId ? all.filter((l) => l.projectId === projectId) : all;
  }

  async upsertProjectLocation(loc: ProjectLocation): Promise<void> {
    await this.kvUpsert('project_locations', loc.companyId, loc.id, loc);
  }

  async deleteProjectLocation(companyId: string, locationId: string): Promise<boolean> {
    return this.kvDelete('project_locations', companyId, locationId);
  }

  async listContractors(companyId: string): Promise<Contractor[]> {
    return this.kvList<Contractor>('contractors', companyId);
  }

  async upsertContractor(contractor: Contractor): Promise<void> {
    await this.kvUpsert('contractors', contractor.companyId, contractor.id, contractor);
  }

  async deleteContractor(companyId: string, contractorId: string): Promise<boolean> {
    return this.kvDelete('contractors', companyId, contractorId);
  }

  async listAssets(companyId: string): Promise<AssetRecord[]> {
    return this.kvList<AssetRecord>('assets', companyId);
  }

  async getAssetById(companyId: string, assetId: string): Promise<AssetRecord | null> {
    return this.kvGet<AssetRecord>('assets', companyId, assetId);
  }

  async findAssetByQrToken(qrToken: string): Promise<AssetRecord | null> {
    const all = await this.kvList<AssetRecord>('assets');
    return all.find((a) => a.qrToken === qrToken) ?? null;
  }

  async upsertAsset(asset: AssetRecord): Promise<void> {
    await this.kvUpsert('assets', asset.companyId, asset.id, asset);
  }

  async deleteAsset(companyId: string, assetId: string): Promise<boolean> {
    return this.kvDelete('assets', companyId, assetId);
  }

  async listAssetCustodies(companyId: string, assetId?: string): Promise<AssetCustodyRecord[]> {
    const all = await this.kvList<AssetCustodyRecord>('asset_custodies', companyId);
    return assetId ? all.filter((c) => c.assetId === assetId) : all;
  }

  async upsertAssetCustody(custody: AssetCustodyRecord): Promise<void> {
    await this.kvUpsert('asset_custodies', custody.companyId, custody.id, custody);
  }

  async listAssetStatusHistory(companyId: string, assetId?: string): Promise<AssetStatusHistoryRecord[]> {
    const all = await this.kvList<AssetStatusHistoryRecord>('asset_status_history', companyId);
    return assetId ? all.filter((h) => h.assetId === assetId) : all;
  }

  async appendAssetStatusHistory(rec: AssetStatusHistoryRecord): Promise<void> {
    await this.kvUpsert('asset_status_history', rec.companyId, rec.id, rec);
  }

  async listAssetServices(companyId: string, assetId?: string): Promise<AssetServiceRecord[]> {
    const all = await this.kvList<AssetServiceRecord>('asset_services', companyId);
    return assetId ? all.filter((s) => s.assetId === assetId) : all;
  }

  async upsertAssetService(svc: AssetServiceRecord): Promise<void> {
    await this.kvUpsert('asset_services', svc.companyId, svc.id, svc);
  }

  async deleteAssetService(companyId: string, serviceId: string): Promise<boolean> {
    return this.kvDelete('asset_services', companyId, serviceId);
  }

  async listAssetDocuments(companyId: string, assetId?: string): Promise<AssetDocumentRecord[]> {
    const all = await this.kvList<AssetDocumentRecord>('asset_documents', companyId);
    return assetId ? all.filter((d) => d.assetId === assetId) : all;
  }

  async upsertAssetDocument(doc: AssetDocumentRecord): Promise<void> {
    await this.kvUpsert('asset_documents', doc.companyId, doc.id, doc);
  }

  async deleteAssetDocument(companyId: string, docId: string): Promise<boolean> {
    return this.kvDelete('asset_documents', companyId, docId);
  }

  async listAssetAuditCycles(companyId: string): Promise<AssetAuditCycle[]> {
    return this.kvList<AssetAuditCycle>('asset_audit_cycles', companyId);
  }

  async upsertAssetAuditCycle(cycle: AssetAuditCycle): Promise<void> {
    await this.kvUpsert('asset_audit_cycles', cycle.companyId, cycle.id, cycle);
  }

  async listAssetAuditEntries(companyId: string, cycleId?: string): Promise<AssetAuditEntry[]> {
    const all = await this.kvList<AssetAuditEntry>('asset_audit_entries', companyId);
    return cycleId ? all.filter((e) => e.cycleId === cycleId) : all;
  }

  async upsertAssetAuditEntry(entry: AssetAuditEntry): Promise<void> {
    await this.kvUpsert('asset_audit_entries', entry.companyId, entry.id, entry);
  }

  async listAssetActivities(companyId: string, assetId?: string): Promise<AssetActivityRecord[]> {
    const all = await this.kvList<AssetActivityRecord>('asset_activities', companyId);
    return assetId ? all.filter((a) => a.assetId === assetId) : all;
  }

  async appendAssetActivity(act: AssetActivityRecord): Promise<void> {
    await this.kvUpsert('asset_activities', act.companyId, act.id, act);
  }

  async listAssetRequests(companyId: string): Promise<AssetRequestRecord[]> {
    return this.kvList<AssetRequestRecord>('asset_requests', companyId);
  }

  async upsertAssetRequest(req: AssetRequestRecord): Promise<void> {
    await this.kvUpsert('asset_requests', req.companyId, req.id, req);
  }

  // ---- Table Column Preferences ----
  async getTableColumnPreference(
    companyId: string,
    userId: string,
    tableKey: string,
  ): Promise<TableColumnPreference | null> {
    return this.kvGet<TableColumnPreference>('table_column_preferences', companyId, `${userId}:${tableKey}`);
  }

  async saveTableColumnPreference(pref: TableColumnPreference): Promise<void> {
    await this.kvUpsert('table_column_preferences', pref.companyId, `${pref.userId}:${pref.tableKey}`, pref);
  }

  async deleteTableColumnPreference(companyId: string, userId: string, tableKey: string): Promise<boolean> {
    return this.kvDelete('table_column_preferences', companyId, `${userId}:${tableKey}`);
  }

  // ---- Attendance Appeals ----
  async listAttendanceAppeals(
    companyId: string,
    filter?: { employeeId?: string; status?: AttendanceAppealStatus },
  ): Promise<AttendanceAppealRecord[]> {
    const all = await this.kvList<AttendanceAppealRecord>('attendance_appeals', companyId);
    return all.filter((a) => {
      if (filter?.employeeId && a.employeeId !== filter.employeeId) return false;
      if (filter?.status && a.status !== filter.status) return false;
      return true;
    });
  }

  async getAttendanceAppealById(companyId: string, appealId: string): Promise<AttendanceAppealRecord | null> {
    return this.kvGet<AttendanceAppealRecord>('attendance_appeals', companyId, appealId);
  }

  async upsertAttendanceAppeal(appeal: AttendanceAppealRecord): Promise<void> {
    await this.kvUpsert('attendance_appeals', appeal.companyId, appeal.id, appeal);
  }

  // ---- Location Pings ----
  async saveLocationPing(ping: LocationPingRecord): Promise<void> {
    await this.enqueueWrite((conn) =>
      execDuckDbRun(
        conn,
        `INSERT INTO location_pings (
          id, company_id, employee_id, user_id, work_site_id, latitude, longitude,
          accuracy_meters, inside_zone, captured_at_utc, received_at_utc
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT (id) DO NOTHING`,
        [
          ping.id,
          ping.companyId,
          ping.employeeId,
          ping.userId,
          ping.workSiteId,
          ping.latitude,
          ping.longitude,
          ping.accuracyMeters ?? null,
          ping.insideZone ?? null,
          ping.capturedAtUtc,
          ping.receivedAtUtc,
        ],
      ),
    );
  }

  async listLocationPings(
    companyId: string,
    opts?: { employeeId?: string; sinceUtc?: string; limit?: number },
  ): Promise<LocationPingRecord[]> {
    const conds = ['company_id = $1'];
    const args: unknown[] = [companyId];
    if (opts?.employeeId) {
      args.push(opts.employeeId);
      conds.push(`(employee_id = $${args.length} OR user_id = $${args.length})`);
    }
    if (opts?.sinceUtc) {
      args.push(opts.sinceUtc);
      conds.push(`captured_at_utc >= $${args.length}`);
    }
    const limitClause =
      opts?.limit && opts.limit > 0 ? ` LIMIT ${Math.min(5000, Math.floor(opts.limit))}` : '';
    const rows = await this.runRead((conn) =>
      execDuckDbQuery<{
        id: string;
        company_id: string;
        employee_id: string;
        user_id: string;
        work_site_id: string;
        latitude: number;
        longitude: number;
        accuracy_meters: number | null;
        inside_zone: boolean | null;
        captured_at_utc: string;
        received_at_utc: string;
      }>(
        conn,
        `SELECT id, company_id, employee_id, user_id, work_site_id, latitude, longitude, accuracy_meters, inside_zone, captured_at_utc, received_at_utc
         FROM location_pings
         WHERE ${conds.join(' AND ')}
         ORDER BY captured_at_utc DESC${limitClause}`,
        args,
      ),
    );
    return rows.map((r) => ({
      id: r.id,
      companyId: r.company_id,
      employeeId: r.employee_id,
      userId: r.user_id,
      workSiteId: r.work_site_id,
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      ...(r.accuracy_meters !== null && r.accuracy_meters !== undefined
        ? { accuracyMeters: Number(r.accuracy_meters) }
        : {}),
      ...(r.inside_zone !== null && r.inside_zone !== undefined ? { insideZone: Boolean(r.inside_zone) } : {}),
      capturedAtUtc: String(r.captured_at_utc),
      receivedAtUtc: String(r.received_at_utc),
    }));
  }

  async purgeLocationPingsBefore(companyId: string, cutoffUtc: string): Promise<number> {
    return this.enqueueWrite(async (conn) => {
      const cntRows = await execDuckDbQuery<{ cnt: number }>(
        conn,
        'SELECT COUNT(*) AS cnt FROM location_pings WHERE company_id = $1 AND captured_at_utc < $2',
        [companyId, cutoffUtc],
      );
      const count = Number(cntRows[0]?.cnt || 0);
      if (count > 0) {
        await execDuckDbRun(
          conn,
          'DELETE FROM location_pings WHERE company_id = $1 AND captured_at_utc < $2',
          [companyId, cutoffUtc],
        );
      }
      return count;
    });
  }

  // ---- Collection Inspection / Export / Import / Clear ----
  async countCollections(): Promise<Record<string, number>> {
    return this.runRead(async (conn) => {
      const counts: Record<string, number> = {};
      const directTables = [
        'companies',
        'users',
        'refresh_tokens',
        'worksites',
        'employees',
        'attendance',
        'audit_logs',
        'location_pings',
      ] as const;
      for (const table of directTables) {
        const rows = await execDuckDbQuery<{ cnt: number }>(conn, `SELECT COUNT(*) AS cnt FROM ${table}`);
        counts[table] = Number(rows[0]?.cnt || 0);
      }
      const kvRows = await execDuckDbQuery<{ collection_name: string; cnt: number }>(
        conn,
        'SELECT collection_name, COUNT(*) AS cnt FROM kv_collections GROUP BY collection_name',
      );
      for (const row of kvRows) {
        counts[String(row.collection_name)] = Number(row.cnt || 0);
      }
      return counts;
    });
  }

  async exportAllCollections(companyIdFilter?: string): Promise<ExportedCollectionMap> {
    const out: ExportedCollectionMap = {};
    const queryDirect = async (table: string, col = 'company_id'): Promise<Record<string, unknown>[]> => {
      const rows = await this.runRead((conn) =>
        companyIdFilter
          ? execDuckDbQuery<{ payload_json: string }>(conn, `SELECT payload_json FROM ${table} WHERE ${col} = $1`, [
              companyIdFilter,
            ])
          : execDuckDbQuery<{ payload_json: string }>(conn, `SELECT payload_json FROM ${table}`),
      );
      return rows
        .map((r) => parseJsonPayload<Record<string, unknown>>(r.payload_json))
        .filter((x): x is Record<string, unknown> => x !== null);
    };

    out.companies = await queryDirect('companies', 'id');
    out.users = await queryDirect('users');
    out.worksites = await queryDirect('worksites');
    out.employees = await queryDirect('employees');
    out.attendance = await queryDirect('attendance');
    out.audit_logs = await queryDirect('audit_logs');

    const pings = companyIdFilter
      ? await this.listLocationPings(companyIdFilter)
      : await this.runRead(async (conn) => {
          const rows = await execDuckDbQuery<{
            id: string;
            company_id: string;
            employee_id: string;
            user_id: string;
            work_site_id: string;
            latitude: number;
            longitude: number;
            accuracy_meters: number | null;
            inside_zone: boolean | null;
            captured_at_utc: string;
            received_at_utc: string;
          }>(
            conn,
            'SELECT id, company_id, employee_id, user_id, work_site_id, latitude, longitude, accuracy_meters, inside_zone, captured_at_utc, received_at_utc FROM location_pings',
          );
          return rows.map((r) => ({
            id: r.id,
            companyId: r.company_id,
            employeeId: r.employee_id,
            userId: r.user_id,
            workSiteId: r.work_site_id,
            latitude: Number(r.latitude),
            longitude: Number(r.longitude),
            ...(r.accuracy_meters !== null && r.accuracy_meters !== undefined
              ? { accuracyMeters: Number(r.accuracy_meters) }
              : {}),
            ...(r.inside_zone !== null && r.inside_zone !== undefined ? { insideZone: Boolean(r.inside_zone) } : {}),
            capturedAtUtc: String(r.captured_at_utc),
            receivedAtUtc: String(r.received_at_utc),
          }));
        });
    out.location_pings = pings as unknown as Record<string, unknown>[];

    const schemaState = await this.getSystemSchemaState();
    out.schema_state = !companyIdFilter && schemaState ? [{ ...schemaState }] : [];

    const kvCollections = ALL_EXPORTABLE_COLLECTIONS.filter(
      (c) =>
        !['companies', 'users', 'worksites', 'employees', 'attendance', 'audit_logs', 'location_pings', 'schema_state'].includes(
          c,
        ),
    );
    for (const name of kvCollections) {
      if (companyIdFilter && (name === 'schema_migrations' || name === 'update_history')) {
        out[name] = [];
      } else {
        out[name] = await this.kvList<Record<string, unknown>>(name, companyIdFilter);
      }
    }
    return out;
  }

  async clearCollections(opts?: { companyIdFilter?: string }): Promise<void> {
    const cid = opts?.companyIdFilter;
    await this.enqueueWrite(async (conn) => {
      if (!cid) {
        for (const table of [
          'location_pings',
          'audit_logs',
          'attendance',
          'employees',
          'worksites',
          'refresh_tokens',
          'users',
          'companies',
          'kv_collections',
          'system_schema_state',
        ]) {
          await execDuckDbRun(conn, `DELETE FROM ${table}`);
        }
        return;
      }
      for (const table of ['location_pings', 'audit_logs', 'attendance', 'employees', 'worksites', 'refresh_tokens', 'users']) {
        await execDuckDbRun(conn, `DELETE FROM ${table} WHERE company_id = $1`, [cid]);
      }
      await execDuckDbRun(conn, 'DELETE FROM companies WHERE id = $1', [cid]);
      await execDuckDbRun(conn, 'DELETE FROM kv_collections WHERE company_id = $1', [cid]);
    });
  }

  async importCollectionRecords(
    collectionName: string,
    records: Record<string, unknown>[],
    opts?: { mode?: 'replace' | 'merge'; companyIdFilter?: string },
  ): Promise<number> {
    const cid = opts?.companyIdFilter;
    const filtered = cid
      ? records.filter((r) => (collectionName === 'companies' ? r.id === cid : r.companyId === cid))
      : records;
    let imported = 0;

    if (opts?.mode === 'replace') {
      await this.enqueueWrite(async (conn) => {
        if (
          ['companies', 'users', 'worksites', 'employees', 'attendance', 'audit_logs', 'location_pings'].includes(
            collectionName,
          )
        ) {
          if (cid) {
            const col = collectionName === 'companies' ? 'id' : 'company_id';
            await execDuckDbRun(conn, `DELETE FROM ${collectionName} WHERE ${col} = $1`, [cid]);
          } else {
            await execDuckDbRun(conn, `DELETE FROM ${collectionName}`);
          }
        } else if (collectionName === 'schema_state') {
          if (!cid) await execDuckDbRun(conn, 'DELETE FROM system_schema_state');
        } else {
          if (cid) {
            await execDuckDbRun(
              conn,
              'DELETE FROM kv_collections WHERE collection_name = $1 AND company_id = $2',
              [collectionName, cid],
            );
          } else {
            await execDuckDbRun(conn, 'DELETE FROM kv_collections WHERE collection_name = $1', [collectionName]);
          }
        }
      });
    }

    for (const row of filtered) {
      if (collectionName === 'companies') {
        const comp = withCompanyLogoUrl(row as unknown as Company);
        if (comp.id) {
          await this.createCompany(comp);
          imported++;
        }
      } else if (collectionName === 'users') {
        const u = row as unknown as User;
        if (u.id) {
          await this.createUser(u);
          imported++;
        }
      } else if (collectionName === 'worksites') {
        const w = row as unknown as WorkSite;
        if (w.id) {
          await this.createWorkSite(w);
          imported++;
        }
      } else if (collectionName === 'employees') {
        const e = row as unknown as EmployeeRecord;
        if (e.id) {
          await this.createEmployee(e);
          imported++;
        }
      } else if (collectionName === 'attendance') {
        const a = row as unknown as AttendanceRecord;
        if (a.id) {
          await this.createAttendance(a);
          imported++;
        }
      } else if (collectionName === 'audit_logs') {
        const a = row as unknown as AuditEntry;
        if (a.id) {
          await this.enqueueWrite((conn) =>
            execDuckDbRun(
              conn,
              `INSERT INTO audit_logs (id, company_id, action, occurred_at_utc, payload_json)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (id) DO UPDATE SET payload_json = EXCLUDED.payload_json`,
              [a.id, a.companyId, a.action, a.occurredAtUtc, JSON.stringify(a)],
            ),
          );
          imported++;
        }
      } else if (collectionName === 'location_pings') {
        const p = row as unknown as LocationPingRecord;
        if (p.id && p.companyId) {
          await this.saveLocationPing(p);
          imported++;
        }
      } else if (collectionName === 'schema_state') {
        await this.saveSystemSchemaState(row as unknown as SystemSchemaState);
        imported++;
      } else {
        const rowCid = typeof row.companyId === 'string' && row.companyId ? row.companyId : '_system_';
        const docId =
          typeof row.id === 'string' && row.id
            ? row.id
            : typeof row.provider === 'string'
              ? row.provider
              : typeof row.userId === 'string' && typeof row.tableKey === 'string'
                ? `${row.userId}:${row.tableKey}`
                : typeof row.companyId === 'string'
                  ? row.companyId
                  : uuidv7();
        await this.kvUpsert(collectionName, rowCid, docId, row);
        imported++;
      }
    }

    return imported;
  }
}

export interface LocalStoreCreationResult {
  store: DataStore;
  usedFallback: boolean;
  warning?: string;
}

/**
 * Default local store factory: uses DuckDB embedded adapter when @duckdb/node-api loads,
 * and gracefully falls back to MemoryStore with a warning if the native module cannot load.
 */
export async function createDefaultLocalStore(cfg: DuckDbConfig = {}): Promise<LocalStoreCreationResult> {
  try {
    const store = await DuckDbStore.create(cfg);
    return { store, usedFallback: false };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const warning = `DuckDB optional module unavailable (${reason}). Falling back to in-memory adapter.`;
    console.warn(`[DuckDB] ${warning}`);
    return {
      store: new MemoryStore(),
      usedFallback: true,
      warning,
    };
  }
}
