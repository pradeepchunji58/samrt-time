import { Pool, type PoolConfig } from 'pg';
import { uuidv7 } from './crypto.ts';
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
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  tls?: boolean;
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
] as const;

export function buildPoolConfig(cfg: PostgresConnectionConfig): PoolConfig {
  const timeoutMs = Number(process.env.PG_TIMEOUT_MS || 4000) || 4000;
  if (cfg.uri && cfg.uri.trim()) {
    return {
      connectionString: cfg.uri.trim(),
      connectionTimeoutMillis: timeoutMs,
      idleTimeoutMillis: 15_000,
      max: 10,
      ...(cfg.tls ? { ssl: { rejectUnauthorized: false } } : {}),
    };
  }
  return {
    host: cfg.host?.trim() || '127.0.0.1',
    port: cfg.port || 5432,
    database: cfg.database?.trim() || 'smart_attendance',
    user: cfg.user?.trim() || 'postgres',
    password: cfg.password || undefined,
    connectionTimeoutMillis: timeoutMs,
    idleTimeoutMillis: 15_000,
    max: 10,
    ...(cfg.tls ? { ssl: { rejectUnauthorized: false } } : {}),
  };
}

export async function testPostgresConnection(cfg: PostgresConnectionConfig): Promise<{
  ok: boolean;
  latencyMs: number;
  serverVersion?: string;
  error?: string;
}> {
  const start = Date.now();
  const pool = new Pool(buildPoolConfig(cfg));
  try {
    const res = await pool.query<{ ver: string }>('SELECT version() AS ver');
    return {
      ok: true,
      latencyMs: Date.now() - start,
      serverVersion: res.rows[0]?.ver?.split(' ').slice(0, 2).join(' '),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: msg.replace(/\/\/[^@/\s]+@/g, '//****:****@'),
    };
  } finally {
    await pool.end().catch(() => {});
  }
}

export class PostgresStore implements DataStore {
  readonly adapterName = 'postgres' as const;
  readonly databaseName: string;
  private readonly pool: Pool;

  constructor(cfg: PostgresConnectionConfig) {
    this.databaseName = cfg.database?.trim() || 'smart_attendance';
    this.pool = new Pool(buildPoolConfig(cfg));
    this.pool.on('error', () => {
      // Pool background idle client errors are surfaced on next query
    });
  }

  static async connect(cfg: PostgresConnectionConfig): Promise<PostgresStore> {
    const store = new PostgresStore(cfg);
    await store.init();
    return store;
  }

  async init(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query(`CREATE TABLE IF NOT EXISTS _pg_schema_migrations (
        version VARCHAR(64) PRIMARY KEY,
        description TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
      const applied = await client.query<{ version: string }>('SELECT version FROM _pg_schema_migrations');
      const appliedSet = new Set(applied.rows.map((r) => r.version));
      for (const mig of PG_SCHEMA_MIGRATIONS) {
        if (appliedSet.has(mig.version)) continue;
        await client.query('BEGIN');
        try {
          for (const stmt of mig.statements) {
            await client.query(stmt);
          }
          await client.query(
            'INSERT INTO _pg_schema_migrations (version, description) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING',
            [mig.version, mig.description],
          );
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    } finally {
      client.release();
    }
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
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
    const expiresAt = new Date(Date.now() + Math.max(1000, ttlMs)).toISOString();
    const res = await this.pool.query(
      `INSERT INTO migration_locks (lock_id, owner_id, acquired_at_utc, expires_at_utc)
       VALUES ($1, $2, NOW(), $3)
       ON CONFLICT (lock_id) DO UPDATE SET
         owner_id = EXCLUDED.owner_id,
         acquired_at_utc = NOW(),
         expires_at_utc = EXCLUDED.expires_at_utc
       WHERE migration_locks.owner_id = $2 OR migration_locks.expires_at_utc < NOW()`,
      [lockId, ownerId, expiresAt],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async releaseMigrationLock(lockId: string, ownerId: string): Promise<void> {
    await this.pool.query('DELETE FROM migration_locks WHERE lock_id = $1 AND owner_id = $2', [lockId, ownerId]);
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

    const schemaState = await this.getSystemSchemaState();
    out.schema_state = !companyIdFilter && schemaState ? [{ ...schemaState }] : [];

    const kvCollections = ALL_EXPORTABLE_COLLECTIONS.filter(
      (c) => !['companies', 'users', 'worksites', 'employees', 'attendance', 'audit_logs', 'schema_state'].includes(c),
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
        'TRUNCATE TABLE audit_logs, attendance, employees, worksites, refresh_tokens, users, companies, kv_collections, system_schema_state',
      );
      return;
    }
    for (const table of ['audit_logs', 'attendance', 'employees', 'worksites', 'refresh_tokens', 'users']) {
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
      if (['companies', 'users', 'worksites', 'employees', 'attendance', 'audit_logs'].includes(collectionName)) {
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
    hasPassword: Boolean(cfg.password),
    hasUri: Boolean(cfg.uri),
  };
}

export function safeSanitizeCompanyList(companies: Company[]): Company[] {
  return companies.map(sanitizeCompanyForClient);
}
