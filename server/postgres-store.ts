import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { Pool, type PoolClient, type PoolConfig } from 'pg';
import { uuidv7 } from './crypto.ts';
import {
  classifyConnectionError,
  withTimeout,
  type ConnectionFailureType,
  type ConnectionTestStep,
} from './modules/cache.ts';
import {
  getSqlDialect,
  inspectRawSqlSchema,
  lockIdToPgKeys,
  type RawSchemaInspection,
} from './modules/db-lifecycle.ts';
import type {
  AssetActivityRecord,
  AssetAuditCycle,
  AssetAuditEntry,
  AssetCategory,
  AssetConfig,
  AssetCustodyRecord,
  AssetDocumentRecord,
  AssetRecord,
  AssetRequestRecord,
  AssetServiceRecord,
  AssetStatusHistoryRecord,
  AttendanceAppealRecord,
  AttendanceAppealStatus,
  AttendanceRecord,
  AuditEntry,
  AuditPage,
  AuditQueryParams,
  Company,
  CompanyPermissionMatrix,
  CompanyRole,
  CompanyShift,
  Contractor,
  DataStore,
  DocumentVaultConfigRecord,
  EmployeeRecord,
  ExportedCollectionMap,
  HelloGreeting,
  LocationPingRecord,
  PersistedSessionRecord,
  ProjectLocation,
  RefreshTokenRecord,
  SchemaMigrationRecord,
  ShiftRosterAssignment,
  StoredDocumentRecord,
  SystemSchemaState,
  SystemUpdateHistoryRecord,
  TableColumnPreference,
  ThemePreference,
  User,
  VaultProvider,
  WorkSite,
  WizardDraftPayload,
} from './store.ts';
import {
  normalizeCompanyCode,
  redactAuditSnapshot,
  sanitizeCompanyForClient,
  withCompanyLogoUrl,
} from './store.ts';
import { createSeedRolesForCompany } from './modules/rbac.ts';

export interface PostgresConnectionConfig {
  uri?: string;
  directUri?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  tls?: boolean;
  allowSelfSigned?: boolean;
  maxConnections?: number;
  poolOverride?: Pool;
  migrationPoolOverride?: Pool;
}

export interface ParsedPostgresOptions {
  host: string;
  port: number;
  database: string;
  user: string;
  password?: string;
  sslMode: string;
  useTls: boolean;
  allowSelfSigned: boolean;
  sslOptions?: tls.ConnectionOptions;
  connectionTimeoutMs: number;
  idleTimeoutMs: number;
  statementTimeoutMs: number;
  maxConnections: number;
}

function loadOptionalPgCaCert(): string | undefined {
  for (const envName of ['POSTGRES_CA_CERT', 'PG_CA_CERT', 'DATABASE_CA_CERT']) {
    const raw = process.env[envName]?.trim();
    if (!raw) continue;
    if (raw.includes('-----BEGIN')) {
      return raw.replace(/\\n/g, '\n');
    }
    try {
      if (fs.existsSync(raw)) {
        return fs.readFileSync(raw, 'utf8');
      }
    } catch {
      // ignore unreadable path
    }
  }
  return undefined;
}

export function parsePostgresConfig(cfg: PostgresConnectionConfig, useDirect = false): ParsedPostgresOptions {
  const connectionTimeoutMs = Number(process.env.PG_TIMEOUT_MS || 5000) || 5000;
  const idleTimeoutMs = Number(process.env.PG_IDLE_TIMEOUT_MS || 15_000) || 15_000;
  const statementTimeoutMs = Number(process.env.PG_STATEMENT_TIMEOUT_MS || 8000) || 8000;
  const maxConnections = Math.min(
    50,
    Math.max(1, Number(cfg.maxConnections || process.env.PG_POOL_MAX || 10) || 10),
  );
  const ca = loadOptionalPgCaCert();
  const rawUri = useDirect ? cfg.directUri?.trim() : cfg.uri?.trim();

  let host = cfg.host?.trim() || '127.0.0.1';
  let port = Number(cfg.port) || 5432;
  let database = cfg.database?.trim() || 'smart_attendance';
  let user = cfg.user?.trim() || 'postgres';
  let password = cfg.password || undefined;
  let sslMode = '';

  if (rawUri) {
    let parsed: URL;
    try {
      parsed = new URL(rawUri);
    } catch {
      throw new Error('Invalid PostgreSQL URL format. Expected postgresql:// or postgres:// URI.');
    }
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      throw new Error(`Unsupported PostgreSQL URL scheme "${parsed.protocol}". Expected postgresql:// or postgres://.`);
    }
    if (parsed.hostname) host = parsed.hostname;
    if (parsed.port) {
      const p = Number(parsed.port);
      if (Number.isInteger(p) && p > 0 && p <= 65535) port = p;
    }
    const dbFromPath = parsed.pathname.replace(/^\/+/, '');
    if (dbFromPath) database = decodeURIComponent(dbFromPath);
    if (parsed.username) user = decodeURIComponent(parsed.username);
    if (parsed.password) password = decodeURIComponent(parsed.password);
    sslMode = (parsed.searchParams.get('sslmode') || '').trim().toLowerCase();
  }

  // Respect explicit sslmode=disable unless cfg.tls forces TLS; support sslmode=require/verify-ca/verify-full
  const tlsFromSslMode =
    sslMode === 'require' ||
    sslMode === 'verify-ca' ||
    sslMode === 'verify-full' ||
    sslMode === 'no-verify' ||
    sslMode === 'prefer' ||
    sslMode === 'allow';
  const useTls = sslMode === 'disable' ? Boolean(cfg.tls) : Boolean(cfg.tls) || tlsFromSslMode;

  // Off by default: rejectUnauthorized is true unless admin explicitly allows self-signed or sslmode=no-verify
  const allowSelfSigned =
    Boolean(cfg.allowSelfSigned) ||
    process.env.POSTGRES_ALLOW_SELF_SIGNED === 'true' ||
    sslMode === 'no-verify';

  const sslOptions: tls.ConnectionOptions | undefined = useTls
    ? {
        ...(net.isIP(host) ? {} : { servername: host }),
        rejectUnauthorized: !allowSelfSigned,
        ...(ca ? { ca } : {}),
      }
    : undefined;

  return {
    host,
    port,
    database,
    user,
    password,
    sslMode: sslMode || (useTls ? 'require' : 'disable'),
    useTls,
    allowSelfSigned,
    sslOptions,
    connectionTimeoutMs,
    idleTimeoutMs,
    statementTimeoutMs,
    maxConnections,
  };
}

const PG_SCHEMA_MIGRATIONS: Array<{ version: string; description: string; statements: string[] }> = [
  {
    version: '0001_initial_tenant_schema',
    description: 'Create core multi-tenant tables, company_id indexes, and JSONB payload columns',
    statements: [
      `CREATE TABLE IF NOT EXISTS _pg_schema_migrations (
        version VARCHAR(64) PRIMARY KEY,
        description TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS companies (
        id VARCHAR(64) PRIMARY KEY,
        slug VARCHAR(120) NOT NULL UNIQUE,
        code VARCHAR(32) UNIQUE,
        name VARCHAR(255) NOT NULL,
        is_demo BOOLEAN NOT NULL DEFAULT FALSE,
        payload_json JSONB NOT NULL,
        created_at_utc TIMESTAMPTZ NOT NULL,
        updated_at_utc TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(64) PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        email VARCHAR(255) NOT NULL UNIQUE,
        employee_code VARCHAR(64),
        full_name VARCHAR(255) NOT NULL,
        role VARCHAR(64) NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        payload_json JSONB NOT NULL,
        created_at_utc TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_users_company_id ON users (company_id)`,
      `CREATE INDEX IF NOT EXISTS idx_users_company_code ON users (company_id, employee_code)`,
      `CREATE TABLE IF NOT EXISTS refresh_tokens (
        id VARCHAR(64) PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        family_id VARCHAR(64) NOT NULL,
        user_id VARCHAR(64) NOT NULL,
        token_hash VARCHAR(128) NOT NULL UNIQUE,
        expires_at_ms BIGINT NOT NULL,
        revoked_at_utc TIMESTAMPTZ NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_rt_family ON refresh_tokens (family_id)`,
      `CREATE TABLE IF NOT EXISTS worksites (
        id VARCHAR(64) PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        code VARCHAR(64),
        name VARCHAR(255) NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        payload_json JSONB NOT NULL,
        created_at_utc TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_worksites_company_id ON worksites (company_id)`,
      `CREATE TABLE IF NOT EXISTS employees (
        id VARCHAR(64) PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        user_id VARCHAR(64) NOT NULL UNIQUE,
        employee_code VARCHAR(64),
        email VARCHAR(255) NOT NULL,
        full_name VARCHAR(255) NOT NULL,
        work_site_id VARCHAR(64) NOT NULL,
        national_id_hash VARCHAR(128) NOT NULL,
        mobile_hash VARCHAR(128) NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        payload_json JSONB NOT NULL,
        created_at_utc TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_employees_company_id ON employees (company_id)`,
      `CREATE INDEX IF NOT EXISTS idx_employees_company_nid ON employees (company_id, national_id_hash)`,
      `CREATE TABLE IF NOT EXISTS attendance (
        id VARCHAR(64) PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        employee_id VARCHAR(64) NOT NULL,
        work_site_id VARCHAR(64) NOT NULL,
        check_in_utc TIMESTAMPTZ NOT NULL,
        check_out_utc TIMESTAMPTZ NULL,
        payload_json JSONB NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_attendance_company_check_in ON attendance (company_id, check_in_utc DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_attendance_open ON attendance (company_id, employee_id, check_out_utc)`,
      `CREATE TABLE IF NOT EXISTS audit_logs (
        id VARCHAR(64) PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        action VARCHAR(128) NOT NULL,
        occurred_at_utc TIMESTAMPTZ NOT NULL,
        payload_json JSONB NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_audit_company_id ON audit_logs (company_id, id DESC)`,
      `CREATE TABLE IF NOT EXISTS kv_collections (
        collection_name VARCHAR(64) NOT NULL,
        company_id VARCHAR(64) NOT NULL,
        doc_id VARCHAR(160) NOT NULL,
        payload_json JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (collection_name, company_id, doc_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_kv_collection_company ON kv_collections (collection_name, company_id)`,
      `CREATE TABLE IF NOT EXISTS migration_locks (
        lock_id VARCHAR(128) PRIMARY KEY,
        owner_id VARCHAR(128) NOT NULL,
        acquired_at_utc TIMESTAMPTZ NOT NULL,
        expires_at_utc TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS wizard_drafts (
        draft_key VARCHAR(128) PRIMARY KEY,
        payload_json JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS system_schema_state (
        id VARCHAR(64) PRIMARY KEY,
        payload_json JSONB NOT NULL
      )`,
    ],
  },
  {
    version: '0002_location_pings',
    description: 'Dedicated table for mobile shift location pings with 30-day retention index',
    statements: [
      `CREATE TABLE IF NOT EXISTS location_pings (
        id VARCHAR(64) PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        employee_id VARCHAR(64) NOT NULL,
        user_id VARCHAR(64) NOT NULL,
        work_site_id VARCHAR(64) NOT NULL,
        latitude DOUBLE PRECISION NOT NULL,
        longitude DOUBLE PRECISION NOT NULL,
        accuracy_meters DOUBLE PRECISION NULL,
        inside_zone BOOLEAN NULL,
        captured_at_utc TIMESTAMPTZ NOT NULL,
        received_at_utc TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_location_pings_company_emp_time ON location_pings (company_id, employee_id, captured_at_utc DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_location_pings_retention ON location_pings (company_id, captured_at_utc)`,
    ],
  },
];

export const ALL_EXPORTABLE_COLLECTIONS = [
  'companies',
  'users',
  'worksites',
  'employees',
  'attendance',
  'audit_logs',
  'hello_greetings',
  'schema_migrations',
  'schema_state',
  'update_history',
  'company_roles',
  'company_permission_matrices',
  'company_shifts',
  'shift_roster',
  'document_vault_configs',
  'stored_documents',
  'asset_configs',
  'asset_categories',
  'project_locations',
  'contractors',
  'assets',
  'asset_custodies',
  'asset_status_history',
  'asset_services',
  'asset_documents',
  'asset_audit_cycles',
  'asset_audit_entries',
  'asset_activities',
  'asset_requests',
  'table_column_preferences',
  'attendance_appeals',
  'location_pings',
] as const;

export function buildPoolConfig(cfg: PostgresConnectionConfig, useDirect = false): PoolConfig {
  const parsed = parsePostgresConfig(cfg, useDirect);
  return {
    host: parsed.host,
    port: parsed.port,
    database: parsed.database,
    user: parsed.user,
    password: parsed.password,
    max: parsed.maxConnections,
    idleTimeoutMillis: parsed.idleTimeoutMs,
    connectionTimeoutMillis: parsed.connectionTimeoutMs,
    statement_timeout: parsed.statementTimeoutMs,
    query_timeout: parsed.statementTimeoutMs,
    ...(parsed.sslOptions ? { ssl: parsed.sslOptions } : {}),
  };
}

export function createPgPool(cfg: PostgresConnectionConfig, useDirect = false): Pool {
  const pool = new Pool(buildPoolConfig(cfg, useDirect));
  pool.on('error', () => {
    // Pool idle client errors are surfaced cleanly on active operations
  });
  return pool;
}

function testPgTcpConnect(host: string, port: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };
    socket.setTimeout(timeoutMs, () => {
      finish(
        Object.assign(new Error(`TCP connection to ${host}:${port} timed out after ${timeoutMs}ms`), {
          code: 'ETIMEDOUT',
        }),
      );
    });
    socket.once('connect', () => finish());
    socket.once('error', (err) => finish(err));
  });
}

function testPgSslRequestAndHandshake(
  host: string,
  port: number,
  sslOptions: tls.ConnectionOptions,
  timeoutMs: number,
): Promise<{ supported: boolean }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let tlsSocket: tls.TLSSocket | null = null;
    let done = false;
    const cleanup = () => {
      if (tlsSocket && !tlsSocket.destroyed) tlsSocket.destroy();
      if (!socket.destroyed) socket.destroy();
    };
    const finish = (err?: Error, res?: { supported: boolean }) => {
      if (done) return;
      done = true;
      cleanup();
      if (err) reject(err);
      else resolve(res ?? { supported: true });
    };
    socket.setTimeout(timeoutMs, () => {
      finish(
        Object.assign(new Error(`PostgreSQL TLS handshake timed out after ${timeoutMs}ms`), {
          code: 'ETIMEDOUT',
        }),
      );
    });
    socket.once('error', (err) => finish(err));
    socket.once('connect', () => {
      // Standard PostgreSQL SSLRequest startup packet: length=8, code=80877103
      const sslReq = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);
      socket.write(sslReq);
    });
    socket.once('data', (chunk) => {
      const reply = chunk.toString('ascii', 0, 1);
      if (reply === 'N') {
        finish(
          Object.assign(new Error('PostgreSQL server/pooler does not support SSL/TLS (replied N)'), {
            code: 'ERR_TLS_NOT_SUPPORTED',
          }),
        );
        return;
      }
      if (reply !== 'S') {
        finish(new Error(`Unexpected SSL negotiation byte from PostgreSQL server: ${JSON.stringify(reply)}`));
        return;
      }
      socket.setTimeout(0);
      tlsSocket = tls.connect({
        socket,
        ...sslOptions,
      });
      tlsSocket.setTimeout(timeoutMs, () => {
        finish(
          Object.assign(new Error(`PostgreSQL TLS handshake timed out after ${timeoutMs}ms`), {
            code: 'ETIMEDOUT',
          }),
        );
      });
      tlsSocket.once('secureConnect', () => finish(undefined, { supported: true }));
      tlsSocket.once('error', (err) => finish(err));
    });
  });
}

export async function testPostgresConnection(cfg: PostgresConnectionConfig): Promise<{
  ok: boolean;
  latencyMs: number;
  serverVersion?: string;
  error?: string;
  errorType?: ConnectionFailureType;
  advice?: string;
  steps: ConnectionTestStep[];
}> {
  const totalStart = Date.now();
  const steps: ConnectionTestStep[] = [];
  let parsed: ParsedPostgresOptions;
  try {
    parsed = parsePostgresConfig(cfg, false);
  } catch (err) {
    const classified = classifyConnectionError(err, 'postgres');
    return {
      ok: false,
      latencyMs: Date.now() - totalStart,
      error: classified.message,
      errorType: classified.errorType,
      advice: classified.advice,
      steps: [
        {
          step: 'parse',
          label: 'URL / option parse',
          ok: false,
          durationMs: Date.now() - totalStart,
          detail: classified.message,
          errorType: classified.errorType,
        },
      ],
    };
  }

  // Step 1: DNS lookup
  let resolvedHost = parsed.host;
  const dnsStart = Date.now();
  try {
    if (net.isIP(parsed.host)) {
      steps.push({
        step: 'dns',
        label: 'DNS lookup',
        ok: true,
        durationMs: Date.now() - dnsStart,
        detail: `IP literal (${parsed.host})`,
      });
    } else {
      const lookup = await withTimeout(dns.lookup(parsed.host), 2500, 'PostgreSQL DNS lookup');
      resolvedHost = lookup.address;
      steps.push({
        step: 'dns',
        label: 'DNS lookup',
        ok: true,
        durationMs: Date.now() - dnsStart,
        detail: `${parsed.host} -> ${lookup.address}`,
      });
    }
  } catch (err) {
    const classified = classifyConnectionError(err, 'postgres');
    steps.push({
      step: 'dns',
      label: 'DNS lookup',
      ok: false,
      durationMs: Date.now() - dnsStart,
      detail: classified.message,
      errorType: classified.errorType,
    });
    return {
      ok: false,
      latencyMs: Date.now() - totalStart,
      error: classified.message,
      errorType: classified.errorType,
      advice: classified.advice,
      steps,
    };
  }

  // Step 2: TCP connect
  const tcpStart = Date.now();
  try {
    await testPgTcpConnect(resolvedHost, parsed.port, parsed.connectionTimeoutMs);
    steps.push({
      step: 'tcp',
      label: 'TCP connect',
      ok: true,
      durationMs: Date.now() - tcpStart,
      detail: `${resolvedHost}:${parsed.port}`,
    });
  } catch (err) {
    const classified = classifyConnectionError(err, 'postgres');
    steps.push({
      step: 'tcp',
      label: 'TCP connect',
      ok: false,
      durationMs: Date.now() - tcpStart,
      detail: classified.message,
      errorType: classified.errorType,
    });
    return {
      ok: false,
      latencyMs: Date.now() - totalStart,
      error: classified.message,
      errorType: classified.errorType,
      advice: classified.advice,
      steps,
    };
  }

  // Step 3: TLS handshake (SSLRequest + TLS negotiation)
  if (parsed.useTls && parsed.sslOptions) {
    const tlsStart = Date.now();
    try {
      await testPgSslRequestAndHandshake(resolvedHost, parsed.port, parsed.sslOptions, parsed.connectionTimeoutMs);
      steps.push({
        step: 'tls',
        label: 'TLS handshake',
        ok: true,
        durationMs: Date.now() - tlsStart,
        detail: `sslmode=${parsed.sslMode}, verify=${parsed.allowSelfSigned ? 'allow-self-signed' : 'strict'}`,
      });
    } catch (err) {
      const classified = classifyConnectionError(err, 'postgres');
      steps.push({
        step: 'tls',
        label: 'TLS handshake',
        ok: false,
        durationMs: Date.now() - tlsStart,
        detail: classified.message,
        errorType: classified.errorType,
      });
      return {
        ok: false,
        latencyMs: Date.now() - totalStart,
        error: classified.message,
        errorType: classified.errorType,
        advice: classified.advice,
        steps,
      };
    }
  } else {
    steps.push({
      step: 'tls',
      label: 'TLS handshake',
      ok: true,
      durationMs: 0,
      detail: 'Skipped (TLS disabled)',
    });
  }

  // Step 4-6: Runtime pg Pool factory -> Authentication, SELECT 1, Transaction write+rollback
  const pool = createPgPool(cfg, false);
  let client: PoolClient | null = null;
  try {
    const authStart = Date.now();
    try {
      client = await withTimeout(
        pool.connect() as Promise<PoolClient>,
        parsed.connectionTimeoutMs + 500,
        'PostgreSQL connect/auth',
      );
      steps.push({
        step: 'auth',
        label: 'Authentication',
        ok: true,
        durationMs: Date.now() - authStart,
        detail: `Authenticated as ${parsed.user} on ${parsed.database}`,
      });
    } catch (err) {
      const classified = classifyConnectionError(err, 'postgres');
      steps.push({
        step: 'auth',
        label: 'Authentication',
        ok: false,
        durationMs: Date.now() - authStart,
        detail: classified.message,
        errorType: classified.errorType,
      });
      return {
        ok: false,
        latencyMs: Date.now() - totalStart,
        error: classified.message,
        errorType: classified.errorType,
        advice: classified.advice,
        steps,
      };
    }

    const selectStart = Date.now();
    let serverVersion: string | undefined;
    try {
      const res = await withTimeout(
        client.query<{ ok: number; ver: string }>('SELECT $1::int AS ok, version() AS ver', [1]),
        parsed.statementTimeoutMs,
        'PostgreSQL SELECT 1',
      );
      serverVersion = res.rows[0]?.ver?.split(' ').slice(0, 2).join(' ');
      steps.push({
        step: 'select_1',
        label: 'SELECT 1 & parameterized query',
        ok: true,
        durationMs: Date.now() - selectStart,
        detail: serverVersion || 'SELECT 1 OK',
      });
    } catch (err) {
      const classified = classifyConnectionError(err, 'postgres');
      steps.push({
        step: 'select_1',
        label: 'SELECT 1 & parameterized query',
        ok: false,
        durationMs: Date.now() - selectStart,
        detail: classified.message,
        errorType: classified.errorType,
      });
      return {
        ok: false,
        latencyMs: Date.now() - totalStart,
        error: classified.message,
        errorType: classified.errorType,
        advice: classified.advice,
        steps,
      };
    }

    const txStart = Date.now();
    try {
      await withTimeout(
        (async () => {
          await client!.query('BEGIN');
          await client!.query('CREATE TEMP TABLE _sa_tx_probe (k TEXT) ON COMMIT DROP');
          await client!.query('INSERT INTO _sa_tx_probe (k) VALUES ($1)', [`probe:${crypto.randomUUID()}`]);
          await client!.query('ROLLBACK');
        })(),
        parsed.statementTimeoutMs,
        'PostgreSQL transaction write/rollback',
      );
      steps.push({
        step: 'tx_write_rollback',
        label: 'Transaction write + ROLLBACK',
        ok: true,
        durationMs: Date.now() - txStart,
        detail: 'Write probe committed to temp table and cleanly rolled back',
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      const classified = classifyConnectionError(err, 'postgres');
      steps.push({
        step: 'tx_write_rollback',
        label: 'Transaction write + ROLLBACK',
        ok: false,
        durationMs: Date.now() - txStart,
        detail: classified.message,
        errorType: classified.errorType,
      });
      return {
        ok: false,
        latencyMs: Date.now() - totalStart,
        error: classified.message,
        errorType: classified.errorType,
        advice: classified.advice,
        steps,
      };
    }

    return {
      ok: true,
      latencyMs: Date.now() - totalStart,
      serverVersion,
      steps,
    };
  } finally {
    if (client) client.release();
    await pool.end().catch(() => {});
  }
}

export class PostgresStore implements DataStore {
  readonly adapterName = 'postgres' as const;
  readonly databaseName: string;
  schemaName = 'public';
  serverVersion?: string;
  private readonly basePool: Pool;
  private readonly migrationPool: Pool;
  private readonly hasSeparateDirectPool: boolean;
  private readonly txClientStorage = new AsyncLocalStorage<PoolClient>();
  private readonly advisoryLockClients = new Map<string, PoolClient>();

  private get pool(): Pool {
    return (this.txClientStorage.getStore() as unknown as Pool) ?? this.basePool;
  }

  constructor(cfg: PostgresConnectionConfig) {
    const parsed = parsePostgresConfig(cfg, false);
    this.databaseName = parsed.database;
    this.basePool = cfg.poolOverride ?? createPgPool(cfg, false);
    if (cfg.migrationPoolOverride) {
      this.migrationPool = cfg.migrationPoolOverride;
      this.hasSeparateDirectPool = cfg.migrationPoolOverride !== this.basePool;
    } else if (cfg.directUri && cfg.directUri.trim()) {
      this.migrationPool = createPgPool(cfg, true);
      this.hasSeparateDirectPool = true;
    } else {
      this.migrationPool = this.basePool;
      this.hasSeparateDirectPool = false;
    }
  }

  static async connect(
    cfg: PostgresConnectionConfig,
    options?: { skipAutoSchema?: boolean },
  ): Promise<PostgresStore> {
    const store = new PostgresStore(cfg);
    try {
      if (options?.skipAutoSchema) {
        await store.verifyConnectivity();
      } else {
        await store.init();
      }
      return store;
    } catch (err) {
      await store.close().catch(() => {});
      throw err;
    }
  }

  async verifyConnectivity(): Promise<void> {
    const client = await this.basePool.connect();
    try {
      const meta = await client.query<{ ver?: string; sch?: string }>('SELECT version() AS ver, current_schema() AS sch');
      if (meta.rows[0]?.ver) {
        this.serverVersion = String(meta.rows[0].ver).split(' ').slice(0, 2).join(' ');
      }
      if (meta.rows[0]?.sch) {
        this.schemaName = String(meta.rows[0].sch);
      }
    } finally {
      client.release();
    }
  }

  async ensureSchema(): Promise<void> {
    await this.init();
  }

  async inspectRawSchema(): Promise<RawSchemaInspection> {
    const activeTx = this.txClientStorage.getStore();
    if (activeTx) {
      return inspectRawSqlSchema({
        engine: 'postgres',
        query: async <T extends Record<string, unknown>>(sql: string, values?: unknown[]) => {
          const res = await activeTx.query<T>(sql, values);
          return res.rows;
        },
      });
    }
    const client = await this.migrationPool.connect();
    try {
      return await inspectRawSqlSchema({
        engine: 'postgres',
        query: async <T extends Record<string, unknown>>(sql: string, values?: unknown[]) => {
          const res = await client.query<T>(sql, values);
          return res.rows;
        },
      });
    } finally {
      client.release();
    }
  }

  async withTransaction<T>(fn: () => Promise<T>): Promise<T> {
    const existing = this.txClientStorage.getStore();
    if (existing) {
      return fn();
    }
    const client = await this.basePool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.txClientStorage.run(client, fn);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async init(): Promise<void> {
    const activeTx = this.txClientStorage.getStore();
    const client = activeTx ?? (await this.migrationPool.connect());
    const manageTx = !activeTx;
    try {
      const meta = await client.query<{ ver: string; sch: string }>('SELECT version() AS ver, current_schema() AS sch');
      if (meta.rows[0]?.ver) {
        this.serverVersion = String(meta.rows[0].ver).split(' ').slice(0, 2).join(' ');
      }
      if (meta.rows[0]?.sch) {
        this.schemaName = String(meta.rows[0].sch);
      }
      await client.query(`CREATE TABLE IF NOT EXISTS _pg_schema_migrations (
        version VARCHAR(64) PRIMARY KEY,
        description TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
      const applied = await client.query<{ version: string }>('SELECT version FROM _pg_schema_migrations');
      const appliedSet = new Set(applied.rows.map((r) => r.version));
      for (const mig of PG_SCHEMA_MIGRATIONS) {
        if (appliedSet.has(mig.version)) continue;
        if (manageTx) await client.query('BEGIN');
        try {
          for (const stmt of mig.statements) {
            await client.query(stmt);
          }
          await client.query(
            'INSERT INTO _pg_schema_migrations (version, description) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING',
            [mig.version, mig.description],
          );
          if (manageTx) await client.query('COMMIT');
        } catch (err) {
          if (manageTx) await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        }
      }
    } finally {
      if (!activeTx) {
        client.release();
      }
    }
  }

  async ping(): Promise<boolean> {
    try {
      if (!this.serverVersion) {
        const res = await this.basePool.query<{ ver: string; sch: string }>('SELECT version() AS ver, current_schema() AS sch');
        if (res.rows[0]?.ver) {
          this.serverVersion = String(res.rows[0].ver).split(' ').slice(0, 2).join(' ');
        }
        if (res.rows[0]?.sch) {
          this.schemaName = String(res.rows[0].sch);
        }
      } else {
        await this.basePool.query('SELECT 1');
      }
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    for (const [key, client] of this.advisoryLockClients.entries()) {
      const lockId = key.split(':')[0] || 'schema_migrations_lock';
      const [k1, k2] = lockIdToPgKeys(lockId);
      const dialect = getSqlDialect('postgres');
      await client.query(dialect.advisoryUnlockSql, [k1, k2]).catch(() => undefined);
      client.release();
      this.advisoryLockClients.delete(key);
    }
    await this.basePool.end();
    if (this.hasSeparateDirectPool) {
      await this.migrationPool.end().catch(() => {});
    }
  }

  private async kvList<T>(collectionName: string, companyId?: string): Promise<T[]> {
    const res = companyId
      ? await this.pool.query<{ payload_json: T }>(
          'SELECT payload_json FROM kv_collections WHERE collection_name = $1 AND company_id = $2 ORDER BY updated_at DESC, doc_id ASC',
          [collectionName, companyId],
        )
      : await this.pool.query<{ payload_json: T }>(
          'SELECT payload_json FROM kv_collections WHERE collection_name = $1 ORDER BY updated_at DESC, doc_id ASC',
          [collectionName],
        );
    return res.rows.map((r) => r.payload_json);
  }

  private async kvGet<T>(collectionName: string, companyId: string, docId: string): Promise<T | null> {
    const res = await this.pool.query<{ payload_json: T }>(
      'SELECT payload_json FROM kv_collections WHERE collection_name = $1 AND company_id = $2 AND doc_id = $3',
      [collectionName, companyId, docId],
    );
    return res.rows[0]?.payload_json ?? null;
  }

  private async kvUpsert<T>(collectionName: string, companyId: string, docId: string, payload: T): Promise<void> {
    await this.pool.query(
      `INSERT INTO kv_collections (collection_name, company_id, doc_id, payload_json, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, NOW())
       ON CONFLICT (collection_name, company_id, doc_id)
       DO UPDATE SET payload_json = EXCLUDED.payload_json, updated_at = NOW()`,
      [collectionName, companyId, docId, JSON.stringify(payload)],
    );
  }

  private async kvDelete(collectionName: string, companyId: string, docId: string): Promise<boolean> {
    const res = await this.pool.query(
      'DELETE FROM kv_collections WHERE collection_name = $1 AND company_id = $2 AND doc_id = $3',
      [collectionName, companyId, docId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async countUsers(): Promise<number> {
    const res = await this.pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM users');
    return Number(res.rows[0]?.cnt || 0);
  }

  async getUserById(userId: string): Promise<User | null> {
    const res = await this.pool.query<{ payload_json: User }>('SELECT payload_json FROM users WHERE id = $1', [userId]);
    return res.rows[0]?.payload_json ?? null;
  }

  async findUserByEmail(email: string): Promise<User | null> {
    const res = await this.pool.query<{ payload_json: User }>(
      'SELECT payload_json FROM users WHERE LOWER(email) = $1 LIMIT 1',
      [email.trim().toLowerCase()],
    );
    return res.rows[0]?.payload_json ?? null;
  }

  async findUserByEmployeeCode(employeeCode: string): Promise<User | null> {
    const res = await this.pool.query<{ payload_json: User }>(
      'SELECT payload_json FROM users WHERE UPPER(employee_code) = $1 LIMIT 1',
      [employeeCode.trim().toUpperCase()],
    );
    return res.rows[0]?.payload_json ?? null;
  }

  async findUserByCompanyIdentifier(companyId: string, identifier: string): Promise<User | null> {
    const clean = identifier.trim();
    const res = await this.pool.query<{ payload_json: User }>(
      `SELECT payload_json FROM users
       WHERE company_id = $1 AND (LOWER(email) = $2 OR UPPER(employee_code) = $3)
       LIMIT 1`,
      [companyId, clean.toLowerCase(), clean.toUpperCase()],
    );
    return res.rows[0]?.payload_json ?? null;
  }

  async createUser(user: User): Promise<void> {
    await this.pool.query(
      `INSERT INTO users (id, company_id, email, employee_code, full_name, role, active, payload_json, created_at_utc)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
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
        user.active,
        JSON.stringify(user),
        user.createdAtUtc,
      ],
    );
  }

  async updateUserPassword(userId: string, passwordHash: string, mustChangePassword: boolean): Promise<void> {
    const user = await this.getUserById(userId);
    if (!user) return;
    user.passwordHash = passwordHash;
    user.mustChangePassword = mustChangePassword;
    await this.pool.query('UPDATE users SET payload_json = $2::jsonb WHERE id = $1', [userId, JSON.stringify(user)]);
  }

  async updateUserThemePreference(userId: string, theme: ThemePreference): Promise<void> {
    const user = await this.getUserById(userId);
    if (!user) return;
    user.themePreference = theme;
    await this.pool.query('UPDATE users SET payload_json = $2::jsonb WHERE id = $1', [userId, JSON.stringify(user)]);
  }

  async updateUserLanguagePreference(userId: string, lang: 'en' | 'ar'): Promise<void> {
    const user = await this.getUserById(userId);
    if (!user) return;
    user.languagePreference = lang;
    await this.pool.query('UPDATE users SET payload_json = $2::jsonb WHERE id = $1', [userId, JSON.stringify(user)]);
  }

  async saveRefreshToken(token: RefreshTokenRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO refresh_tokens (id, company_id, family_id, user_id, token_hash, expires_at_ms, revoked_at_utc)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET revoked_at_utc = EXCLUDED.revoked_at_utc`,
      [token.id, token.companyId, token.familyId, token.userId, token.tokenHash, token.expiresAtMs, token.revokedAtUtc],
    );
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const res = await this.pool.query<{
      id: string;
      company_id: string;
      family_id: string;
      user_id: string;
      token_hash: string;
      expires_at_ms: string;
      revoked_at_utc: Date | null;
    }>('SELECT * FROM refresh_tokens WHERE token_hash = $1 LIMIT 1', [tokenHash]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: r.id,
      companyId: r.company_id,
      familyId: r.family_id,
      userId: r.user_id,
      tokenHash: r.token_hash,
      expiresAtMs: Number(r.expires_at_ms),
      revokedAtUtc: r.revoked_at_utc ? r.revoked_at_utc.toISOString() : null,
    };
  }

  async revokeRefreshTokenById(id: string): Promise<void> {
    await this.pool.query('UPDATE refresh_tokens SET revoked_at_utc = NOW() WHERE id = $1', [id]);
  }

  async revokeRefreshFamily(familyId: string): Promise<void> {
    await this.pool.query('UPDATE refresh_tokens SET revoked_at_utc = NOW() WHERE family_id = $1 AND revoked_at_utc IS NULL', [
      familyId,
    ]);
  }

  async listCompanies(): Promise<Company[]> {
    const res = await this.pool.query<{ payload_json: Company }>('SELECT payload_json FROM companies ORDER BY created_at_utc ASC');
    return res.rows.map((r) => withCompanyLogoUrl(r.payload_json));
  }

  async getCompanyById(companyId: string): Promise<Company | null> {
    const res = await this.pool.query<{ payload_json: Company }>('SELECT payload_json FROM companies WHERE id = $1', [companyId]);
    return res.rows[0] ? withCompanyLogoUrl(res.rows[0].payload_json) : null;
  }

  async findCompanyBySlug(slug: string): Promise<Company | null> {
    const res = await this.pool.query<{ payload_json: Company }>(
      'SELECT payload_json FROM companies WHERE LOWER(slug) = $1 LIMIT 1',
      [slug.trim().toLowerCase()],
    );
    return res.rows[0] ? withCompanyLogoUrl(res.rows[0].payload_json) : null;
  }

  async findCompanyByCode(code: string): Promise<Company | null> {
    const norm = normalizeCompanyCode(code);
    if (!norm) return null;
    const res = await this.pool.query<{ payload_json: Company }>(
      'SELECT payload_json FROM companies WHERE UPPER(code) = $1 LIMIT 1',
      [norm],
    );
    return res.rows[0] ? withCompanyLogoUrl(res.rows[0].payload_json) : null;
  }

  async createCompany(company: Company): Promise<void> {
    const stored = withCompanyLogoUrl({ ...company });
    await this.pool.query(
      `INSERT INTO companies (id, slug, code, name, is_demo, payload_json, created_at_utc, updated_at_utc)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
       ON CONFLICT (id) DO UPDATE SET
         slug = EXCLUDED.slug,
         code = EXCLUDED.code,
         name = EXCLUDED.name,
         is_demo = EXCLUDED.is_demo,
         payload_json = EXCLUDED.payload_json,
         updated_at_utc = EXCLUDED.updated_at_utc`,
      [
        stored.id,
        stored.slug,
        stored.code ? normalizeCompanyCode(stored.code) : null,
        stored.name,
        Boolean(stored.isDemo),
        JSON.stringify(stored),
        stored.createdAtUtc,
        stored.updatedAtUtc,
      ],
    );
  }

  async updateCompany(company: Company): Promise<void> {
    await this.createCompany(company);
  }

  async listWorkSites(companyId: string): Promise<WorkSite[]> {
    const res = await this.pool.query<{ payload_json: WorkSite }>(
      'SELECT payload_json FROM worksites WHERE company_id = $1 ORDER BY created_at_utc ASC',
      [companyId],
    );
    return res.rows.map((r) => r.payload_json);
  }

  async getWorkSiteById(companyId: string, workSiteId: string): Promise<WorkSite | null> {
    const res = await this.pool.query<{ payload_json: WorkSite }>(
      'SELECT payload_json FROM worksites WHERE company_id = $1 AND id = $2',
      [companyId, workSiteId],
    );
    return res.rows[0]?.payload_json ?? null;
  }

  async createWorkSite(site: WorkSite): Promise<void> {
    await this.pool.query(
      `INSERT INTO worksites (id, company_id, code, name, active, payload_json, created_at_utc)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       ON CONFLICT (id) DO UPDATE SET
         code = EXCLUDED.code,
         name = EXCLUDED.name,
         active = EXCLUDED.active,
         payload_json = EXCLUDED.payload_json`,
      [site.id, site.companyId, site.code || null, site.name, site.active, JSON.stringify(site), site.createdAtUtc],
    );
  }

  async updateWorkSite(site: WorkSite): Promise<void> {
    await this.createWorkSite(site);
  }

  async deleteWorkSite(companyId: string, workSiteId: string): Promise<boolean> {
    const res = await this.pool.query('DELETE FROM worksites WHERE company_id = $1 AND id = $2', [companyId, workSiteId]);
    return (res.rowCount ?? 0) > 0;
  }

  async listEmployees(companyId: string, query: string, searchHash: string): Promise<EmployeeRecord[]> {
    const res = await this.pool.query<{ payload_json: EmployeeRecord }>(
      'SELECT payload_json FROM employees WHERE company_id = $1 ORDER BY created_at_utc DESC',
      [companyId],
    );
    const items = res.rows.map((r) => r.payload_json);
    const q = query.trim().toLowerCase();
    if (!q && !searchHash) return items;
    return items.filter((e) => {
      if (searchHash && (e.nationalIdHash === searchHash || e.mobileHash === searchHash)) return true;
      if (!q) return false;
      return (
        e.fullName.toLowerCase().includes(q) ||
        (e.fullNameAr ?? '').toLowerCase().includes(q) ||
        e.email.toLowerCase().includes(q) ||
        (e.employeeCode ?? '').toLowerCase().includes(q) ||
        e.department.toLowerCase().includes(q)
      );
    });
  }

  async findEmployeeByUserId(companyId: string, userId: string): Promise<EmployeeRecord | null> {
    const res = await this.pool.query<{ payload_json: EmployeeRecord }>(
      'SELECT payload_json FROM employees WHERE company_id = $1 AND user_id = $2 LIMIT 1',
      [companyId, userId],
    );
    return res.rows[0]?.payload_json ?? null;
  }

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

  async hasDuplicateEmployee(companyId: string, nationalIdHash: string, email: string): Promise<boolean> {
    const res = await this.pool.query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM employees WHERE company_id = $1 AND (national_id_hash = $2 OR LOWER(email) = $3)',
      [companyId, nationalIdHash, email.trim().toLowerCase()],
    );
    return Number(res.rows[0]?.cnt || 0) > 0;
  }

  async createEmployee(emp: EmployeeRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO employees (id, company_id, user_id, employee_code, email, full_name, work_site_id, national_id_hash, mobile_hash, active, payload_json, created_at_utc)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)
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
        emp.active,
        JSON.stringify(emp),
        emp.createdAtUtc,
      ],
    );
  }

  async updateEmployeeProfile(
    companyId: string,
    employeeId: string,
    patch: Parameters<DataStore['updateEmployeeProfile']>[2],
  ): Promise<EmployeeRecord | null> {
    const res = await this.pool.query<{ payload_json: EmployeeRecord }>(
      'SELECT payload_json FROM employees WHERE company_id = $1 AND id = $2',
      [companyId, employeeId],
    );
    const existing = res.rows[0]?.payload_json;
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

  async listAttendance(companyId: string, employeeIdFilter?: string): Promise<AttendanceRecord[]> {
    const res = employeeIdFilter
      ? await this.pool.query<{ payload_json: AttendanceRecord }>(
          'SELECT payload_json FROM attendance WHERE company_id = $1 AND employee_id = $2 ORDER BY check_in_utc DESC',
          [companyId, employeeIdFilter],
        )
      : await this.pool.query<{ payload_json: AttendanceRecord }>(
          'SELECT payload_json FROM attendance WHERE company_id = $1 ORDER BY check_in_utc DESC',
          [companyId],
        );
    return res.rows.map((r) => r.payload_json);
  }

  async findOpenAttendance(companyId: string, employeeId: string): Promise<AttendanceRecord | null> {
    const res = await this.pool.query<{ payload_json: AttendanceRecord }>(
      'SELECT payload_json FROM attendance WHERE company_id = $1 AND employee_id = $2 AND check_out_utc IS NULL ORDER BY check_in_utc DESC LIMIT 1',
      [companyId, employeeId],
    );
    return res.rows[0]?.payload_json ?? null;
  }

  async getAttendanceById(companyId: string, recordId: string): Promise<AttendanceRecord | null> {
    const res = await this.pool.query<{ payload_json: AttendanceRecord }>(
      'SELECT payload_json FROM attendance WHERE company_id = $1 AND id = $2',
      [companyId, recordId],
    );
    return res.rows[0]?.payload_json ?? null;
  }

  async createAttendance(rec: AttendanceRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO attendance (id, company_id, employee_id, work_site_id, check_in_utc, check_out_utc, payload_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         check_in_utc = EXCLUDED.check_in_utc,
         check_out_utc = EXCLUDED.check_out_utc,
         payload_json = EXCLUDED.payload_json`,
      [rec.id, rec.companyId, rec.employeeId, rec.workSiteId, rec.checkInUtc, rec.checkOutUtc || null, JSON.stringify(rec)],
    );
  }

  async updateAttendance(rec: AttendanceRecord): Promise<void> {
    await this.createAttendance(rec);
  }

  async appendAudit(entry: Omit<AuditEntry, 'id' | 'occurredAtUtc'>): Promise<void> {
    const rec: AuditEntry = {
      id: uuidv7(),
      ...entry,
      before: redactAuditSnapshot(entry.before),
      after: redactAuditSnapshot(entry.after),
      occurredAtUtc: new Date().toISOString(),
    };
    await this.pool.query(
      `INSERT INTO audit_logs (id, company_id, action, occurred_at_utc, payload_json)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [rec.id, rec.companyId, rec.action, rec.occurredAtUtc, JSON.stringify(rec)],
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
    const res = await this.pool.query<{ payload_json: AuditEntry }>(sql, args);
    const hasMore = res.rows.length > params.limit;
    const items = (hasMore ? res.rows.slice(0, params.limit) : res.rows).map((r) => r.payload_json);
    const nextCursor =
      hasMore && items.length > 0 ? Buffer.from(items[items.length - 1].id, 'utf8').toString('base64url') : undefined;
    return { items, nextCursor, hasMore };
  }

  async listHello(companyId: string): Promise<HelloGreeting[]> {
    return this.kvList<HelloGreeting>('hello_greetings', companyId);
  }

  async createHello(greeting: HelloGreeting): Promise<void> {
    await this.kvUpsert('hello_greetings', greeting.companyId, greeting.id, greeting);
  }

  async getWizardDraft(key: string): Promise<WizardDraftPayload | null> {
    const res = await this.pool.query<{ payload_json: WizardDraftPayload }>(
      'SELECT payload_json FROM wizard_drafts WHERE draft_key = $1',
      [key],
    );
    return res.rows[0]?.payload_json ?? null;
  }

  async saveWizardDraft(key: string, payload: WizardDraftPayload): Promise<void> {
    await this.pool.query(
      `INSERT INTO wizard_drafts (draft_key, payload_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (draft_key) DO UPDATE SET payload_json = EXCLUDED.payload_json, updated_at = NOW()`,
      [key, JSON.stringify(payload)],
    );
  }

  async listSchemaMigrations(): Promise<SchemaMigrationRecord[]> {
    const list = await this.kvList<SchemaMigrationRecord>('schema_migrations');
    return list.sort((a, b) => a.id.localeCompare(b.id));
  }

  async upsertSchemaMigration(rec: SchemaMigrationRecord): Promise<void> {
    await this.kvUpsert('schema_migrations', '_system_', rec.id, rec);
  }

  async acquireMigrationLock(lockId: string, ownerId: string, ttlMs: number): Promise<boolean> {
    const key = `${lockId}:${ownerId}`;
    if (this.advisoryLockClients.has(key)) {
      return true;
    }
    const client = await this.migrationPool.connect();
    try {
      const dialect = getSqlDialect('postgres');
      const [k1, k2] = lockIdToPgKeys(lockId);
      const lockRes = await client.query<{ locked?: boolean }>(dialect.advisoryLockSql, [k1, k2]);
      const acquired = Boolean(lockRes.rows[0]?.locked);
      if (!acquired) {
        client.release();
        return false;
      }
      const expiresAt = new Date(Date.now() + Math.max(1000, ttlMs)).toISOString();
      await client
        .query(
          `INSERT INTO migration_locks (lock_id, owner_id, acquired_at_utc, expires_at_utc)
           VALUES ($1, $2, NOW(), $3)
           ON CONFLICT (lock_id) DO UPDATE SET
             owner_id = EXCLUDED.owner_id,
             acquired_at_utc = NOW(),
             expires_at_utc = EXCLUDED.expires_at_utc`,
          [lockId, ownerId, expiresAt],
        )
        .catch(() => undefined);
      this.advisoryLockClients.set(key, client);
      return true;
    } catch (err) {
      client.release();
      throw err;
    }
  }

  async releaseMigrationLock(lockId: string, ownerId: string): Promise<void> {
    const key = `${lockId}:${ownerId}`;
    const client = this.advisoryLockClients.get(key);
    const dialect = getSqlDialect('postgres');
    const [k1, k2] = lockIdToPgKeys(lockId);
    if (client) {
      try {
        await client.query('DELETE FROM migration_locks WHERE lock_id = $1 AND owner_id = $2', [lockId, ownerId]).catch(() => undefined);
        await client.query(dialect.advisoryUnlockSql, [k1, k2]).catch(() => undefined);
      } finally {
        this.advisoryLockClients.delete(key);
        client.release();
      }
      return;
    }
    await this.migrationPool.query('DELETE FROM migration_locks WHERE lock_id = $1 AND owner_id = $2', [lockId, ownerId]).catch(() => undefined);
  }

  async getSystemSchemaState(): Promise<SystemSchemaState | null> {
    const res = await this.pool.query<{ payload_json: SystemSchemaState }>(
      'SELECT payload_json FROM system_schema_state WHERE id = $1',
      ['current'],
    );
    return res.rows[0]?.payload_json ?? null;
  }

  async saveSystemSchemaState(state: SystemSchemaState): Promise<void> {
    await this.pool.query(
      `INSERT INTO system_schema_state (id, payload_json)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (id) DO UPDATE SET payload_json = EXCLUDED.payload_json`,
      ['current', JSON.stringify(state)],
    );
  }

  async listSystemUpdateHistory(): Promise<SystemUpdateHistoryRecord[]> {
    const list = await this.kvList<SystemUpdateHistoryRecord>('update_history');
    return list.sort((a, b) => b.startedAtUtc.localeCompare(a.startedAtUtc));
  }

  async appendSystemUpdateHistory(rec: SystemUpdateHistoryRecord): Promise<void> {
    await this.kvUpsert('update_history', '_system_', rec.id, rec);
  }

  async listCompanyRoles(companyId: string): Promise<CompanyRole[]> {
    const list = await this.kvList<CompanyRole>('company_roles', companyId);
    if (list.length === 0) {
      const seed = createSeedRolesForCompany(companyId);
      for (const r of seed) {
        await this.kvUpsert('company_roles', companyId, r.id, r);
      }
      return seed;
    }
    return list;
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
    const items = await this.kvList<ShiftRosterAssignment>('shift_roster', companyId);
    if (!monthStr) return items;
    return items.filter((a) => a.workDateLocal.startsWith(monthStr));
  }

  async upsertShiftRoster(assignment: ShiftRosterAssignment): Promise<void> {
    await this.kvUpsert(
      'shift_roster',
      assignment.companyId,
      `${assignment.employeeId}:${assignment.workDateLocal}`,
      assignment,
    );
  }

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

  async listStoredDocuments(companyId: string, filter?: { employeeId?: string; docType?: string }): Promise<StoredDocumentRecord[]> {
    const list = await this.kvList<StoredDocumentRecord>('stored_documents', companyId);
    return list.filter((d) => {
      if (filter?.employeeId && d.employeeId !== filter.employeeId) return false;
      if (filter?.docType && d.docType !== filter.docType) return false;
      return true;
    });
  }

  async getStoredDocumentById(companyId: string, docId: string): Promise<StoredDocumentRecord | null> {
    return this.kvGet<StoredDocumentRecord>('stored_documents', companyId, docId);
  }

  async getStoredDocumentByLegacyFileId(companyId: string, legacyFileId: string): Promise<StoredDocumentRecord | null> {
    const list = await this.listStoredDocuments(companyId);
    return list.find((d) => d.legacyFileId === legacyFileId || d.id === legacyFileId) ?? null;
  }

  async createStoredDocument(doc: StoredDocumentRecord): Promise<void> {
    await this.kvUpsert('stored_documents', doc.companyId, doc.id, doc);
  }

  async updateStoredDocument(doc: StoredDocumentRecord): Promise<void> {
    await this.kvUpsert('stored_documents', doc.companyId, doc.id, doc);
  }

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
    const list = await this.kvList<ProjectLocation>('project_locations', companyId);
    return projectId ? list.filter((l) => l.projectId === projectId) : list;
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
    const res = await this.pool.query<{ payload_json: AssetRecord }>(
      "SELECT payload_json FROM kv_collections WHERE collection_name = 'assets' AND payload_json->>'qrToken' = $1 LIMIT 1",
      [qrToken],
    );
    return res.rows[0]?.payload_json ?? null;
  }

  async upsertAsset(asset: AssetRecord): Promise<void> {
    await this.kvUpsert('assets', asset.companyId, asset.id, asset);
  }

  async deleteAsset(companyId: string, assetId: string): Promise<boolean> {
    return this.kvDelete('assets', companyId, assetId);
  }

  async listAssetCustodies(companyId: string, assetId?: string): Promise<AssetCustodyRecord[]> {
    const list = await this.kvList<AssetCustodyRecord>('asset_custodies', companyId);
    return assetId ? list.filter((c) => c.assetId === assetId) : list;
  }

  async upsertAssetCustody(custody: AssetCustodyRecord): Promise<void> {
    await this.kvUpsert('asset_custodies', custody.companyId, custody.id, custody);
  }

  async listAssetStatusHistory(companyId: string, assetId?: string): Promise<AssetStatusHistoryRecord[]> {
    const list = await this.kvList<AssetStatusHistoryRecord>('asset_status_history', companyId);
    return assetId ? list.filter((s) => s.assetId === assetId) : list;
  }

  async appendAssetStatusHistory(rec: AssetStatusHistoryRecord): Promise<void> {
    await this.kvUpsert('asset_status_history', rec.companyId, rec.id, rec);
  }

  async listAssetServices(companyId: string, assetId?: string): Promise<AssetServiceRecord[]> {
    const list = await this.kvList<AssetServiceRecord>('asset_services', companyId);
    return assetId ? list.filter((s) => s.assetId === assetId) : list;
  }

  async upsertAssetService(svc: AssetServiceRecord): Promise<void> {
    await this.kvUpsert('asset_services', svc.companyId, svc.id, svc);
  }

  async deleteAssetService(companyId: string, serviceId: string): Promise<boolean> {
    return this.kvDelete('asset_services', companyId, serviceId);
  }

  async listAssetDocuments(companyId: string, assetId?: string): Promise<AssetDocumentRecord[]> {
    const list = await this.kvList<AssetDocumentRecord>('asset_documents', companyId);
    return assetId ? list.filter((d) => d.assetId === assetId) : list;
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
    const list = await this.kvList<AssetAuditEntry>('asset_audit_entries', companyId);
    return cycleId ? list.filter((e) => e.cycleId === cycleId) : list;
  }

  async upsertAssetAuditEntry(entry: AssetAuditEntry): Promise<void> {
    await this.kvUpsert('asset_audit_entries', entry.companyId, entry.id, entry);
  }

  async listAssetActivities(companyId: string, assetId?: string): Promise<AssetActivityRecord[]> {
    const list = await this.kvList<AssetActivityRecord>('asset_activities', companyId);
    return assetId ? list.filter((a) => a.assetId === assetId) : list;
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

  async getTableColumnPreference(companyId: string, userId: string, tableKey: string): Promise<TableColumnPreference | null> {
    return this.kvGet<TableColumnPreference>('table_column_preferences', companyId, `${userId}:${tableKey}`);
  }

  async saveTableColumnPreference(pref: TableColumnPreference): Promise<void> {
    await this.kvUpsert('table_column_preferences', pref.companyId, `${pref.userId}:${pref.tableKey}`, pref);
  }

  async deleteTableColumnPreference(companyId: string, userId: string, tableKey: string): Promise<boolean> {
    return this.kvDelete('table_column_preferences', companyId, `${userId}:${tableKey}`);
  }

  async listAttendanceAppeals(
    companyId: string,
    filter?: { employeeId?: string; status?: AttendanceAppealStatus },
  ): Promise<AttendanceAppealRecord[]> {
    const list = await this.kvList<AttendanceAppealRecord>('attendance_appeals', companyId);
    return list.filter((a) => {
      if (filter?.employeeId && a.employeeUserId !== filter.employeeId && a.employeeId !== filter.employeeId) return false;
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

  async saveLocationPing(ping: LocationPingRecord): Promise<void> {
    await this.pool.query(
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
    const limitClause = opts?.limit && opts.limit > 0 ? ` LIMIT ${Math.min(5000, Math.floor(opts.limit))}` : '';
    const res = await this.pool.query<{
      id: string;
      company_id: string;
      employee_id: string;
      user_id: string;
      work_site_id: string;
      latitude: number;
      longitude: number;
      accuracy_meters: number | null;
      inside_zone: boolean | null;
      captured_at_utc: Date | string;
      received_at_utc: Date | string;
    }>(
      `SELECT id, company_id, employee_id, user_id, work_site_id, latitude, longitude, accuracy_meters, inside_zone, captured_at_utc, received_at_utc
       FROM location_pings
       WHERE ${conds.join(' AND ')}
       ORDER BY captured_at_utc DESC${limitClause}`,
      args,
    );
    return res.rows.map((r) => ({
      id: r.id,
      companyId: r.company_id,
      employeeId: r.employee_id,
      userId: r.user_id,
      workSiteId: r.work_site_id,
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      ...(r.accuracy_meters !== null && r.accuracy_meters !== undefined ? { accuracyMeters: Number(r.accuracy_meters) } : {}),
      ...(r.inside_zone !== null && r.inside_zone !== undefined ? { insideZone: Boolean(r.inside_zone) } : {}),
      capturedAtUtc: r.captured_at_utc instanceof Date ? r.captured_at_utc.toISOString() : String(r.captured_at_utc),
      receivedAtUtc: r.received_at_utc instanceof Date ? r.received_at_utc.toISOString() : String(r.received_at_utc),
    }));
  }

  async purgeLocationPingsBefore(companyId: string, cutoffUtc: string): Promise<number> {
    const res = await this.pool.query(
      'DELETE FROM location_pings WHERE company_id = $1 AND captured_at_utc < $2',
      [companyId, cutoffUtc],
    );
    return res.rowCount ?? 0;
  }

  async countCollections(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    const directTables = [
      ['companies', 'companies'],
      ['users', 'users'],
      ['refresh_tokens', 'refresh_tokens'],
      ['worksites', 'worksites'],
      ['employees', 'employees'],
      ['attendance', 'attendance'],
      ['audit_logs', 'audit_logs'],
      ['location_pings', 'location_pings'],
    ] as const;
    for (const [key, table] of directTables) {
      const r = await this.pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM ${table}`);
      counts[key] = Number(r.rows[0]?.cnt || 0);
    }
    const kvCounts = await this.pool.query<{ collection_name: string; cnt: string }>(
      'SELECT collection_name, COUNT(*)::text AS cnt FROM kv_collections GROUP BY collection_name',
    );
    for (const row of kvCounts.rows) {
      counts[row.collection_name] = Number(row.cnt || 0);
    }
    return counts;
  }

  async exportAllCollections(companyIdFilter?: string): Promise<ExportedCollectionMap> {
    const out: ExportedCollectionMap = {};
    const queryDirect = async (table: string, col = 'company_id'): Promise<Record<string, unknown>[]> => {
      const res = companyIdFilter
        ? await this.pool.query<{ payload_json: Record<string, unknown> }>(
            `SELECT payload_json FROM ${table} WHERE ${col} = $1`,
            [companyIdFilter],
          )
        : await this.pool.query<{ payload_json: Record<string, unknown> }>(`SELECT payload_json FROM ${table}`);
      return res.rows.map((r) => r.payload_json);
    };
    out.companies = await queryDirect('companies', 'id');
    out.users = await queryDirect('users');
    out.worksites = await queryDirect('worksites');
    out.employees = await queryDirect('employees');
    out.attendance = await queryDirect('attendance');
    out.audit_logs = await queryDirect('audit_logs');
    const pingRes = companyIdFilter
      ? await this.listLocationPings(companyIdFilter)
      : (
          await this.pool.query<{
            id: string;
            company_id: string;
            employee_id: string;
            user_id: string;
            work_site_id: string;
            latitude: number;
            longitude: number;
            accuracy_meters: number | null;
            inside_zone: boolean | null;
            captured_at_utc: Date | string;
            received_at_utc: Date | string;
          }>('SELECT id, company_id, employee_id, user_id, work_site_id, latitude, longitude, accuracy_meters, inside_zone, captured_at_utc, received_at_utc FROM location_pings')
        ).rows.map((r) => ({
          id: r.id,
          companyId: r.company_id,
          employeeId: r.employee_id,
          userId: r.user_id,
          workSiteId: r.work_site_id,
          latitude: Number(r.latitude),
          longitude: Number(r.longitude),
          ...(r.accuracy_meters !== null && r.accuracy_meters !== undefined ? { accuracyMeters: Number(r.accuracy_meters) } : {}),
          ...(r.inside_zone !== null && r.inside_zone !== undefined ? { insideZone: Boolean(r.inside_zone) } : {}),
          capturedAtUtc: r.captured_at_utc instanceof Date ? r.captured_at_utc.toISOString() : String(r.captured_at_utc),
          receivedAtUtc: r.received_at_utc instanceof Date ? r.received_at_utc.toISOString() : String(r.received_at_utc),
        }));
    out.location_pings = pingRes as unknown as Record<string, unknown>[];

    const schemaState = await this.getSystemSchemaState();
    out.schema_state = !companyIdFilter && schemaState ? [{ ...schemaState }] : [];

    const kvCollections = ALL_EXPORTABLE_COLLECTIONS.filter(
      (c) => !['companies', 'users', 'worksites', 'employees', 'attendance', 'audit_logs', 'location_pings', 'schema_state'].includes(c),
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
    if (!cid) {
      await this.pool.query(
        'TRUNCATE TABLE location_pings, audit_logs, attendance, employees, worksites, refresh_tokens, users, companies, kv_collections, system_schema_state',
      );
      return;
    }
    for (const table of ['location_pings', 'audit_logs', 'attendance', 'employees', 'worksites', 'refresh_tokens', 'users']) {
      await this.pool.query(`DELETE FROM ${table} WHERE company_id = $1`, [cid]);
    }
    await this.pool.query('DELETE FROM companies WHERE id = $1', [cid]);
    await this.pool.query('DELETE FROM kv_collections WHERE company_id = $1', [cid]);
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
      if (['companies', 'users', 'worksites', 'employees', 'attendance', 'audit_logs', 'location_pings'].includes(collectionName)) {
        if (cid) {
          const col = collectionName === 'companies' ? 'id' : 'company_id';
          await this.pool.query(`DELETE FROM ${collectionName} WHERE ${col} = $1`, [cid]);
        } else {
          await this.pool.query(`DELETE FROM ${collectionName}`);
        }
      } else if (collectionName === 'schema_state') {
        if (!cid) await this.pool.query('DELETE FROM system_schema_state');
      } else {
        if (cid) {
          await this.pool.query('DELETE FROM kv_collections WHERE collection_name = $1 AND company_id = $2', [
            collectionName,
            cid,
          ]);
        } else {
          await this.pool.query('DELETE FROM kv_collections WHERE collection_name = $1', [collectionName]);
        }
      }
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
          await this.pool.query(
            `INSERT INTO audit_logs (id, company_id, action, occurred_at_utc, payload_json)
             VALUES ($1, $2, $3, $4, $5::jsonb)
             ON CONFLICT (id) DO UPDATE SET payload_json = EXCLUDED.payload_json`,
            [a.id, a.companyId, a.action, a.occurredAtUtc, JSON.stringify(a)],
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
        const st = row as unknown as SystemSchemaState;
        await this.saveSystemSchemaState(st);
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

export function sanitizePgConfigPreview(cfg: PostgresConnectionConfig): Record<string, unknown> {
  return {
    host: cfg.host || '',
    port: cfg.port || 5432,
    database: cfg.database || '',
    user: cfg.user || '',
    tls: Boolean(cfg.tls),
    allowSelfSigned: Boolean(cfg.allowSelfSigned),
    hasPassword: Boolean(cfg.password),
    hasUri: Boolean(cfg.uri),
    hasDirectUri: Boolean(cfg.directUri),
  };
}

export function safeSanitizeCompanyList(companies: Company[]): Company[] {
  return companies.map(sanitizeCompanyForClient);
}
