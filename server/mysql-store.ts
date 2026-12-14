import { AsyncLocalStorage } from 'node:async_hooks';
import mysql, { type Pool, type PoolConnection, type RowDataPacket } from 'mysql2/promise';
import { uuidv7 } from './crypto.ts';
import { BASELINE_SCHEMA_VERSION, defaultFeatureFlagsMap } from './version.ts';
import {
  getSqlDialect,
  inspectRawSqlSchema,
  type RawSchemaInspection,
} from './modules/db-lifecycle.ts';
import {
  decodeAuditCursor,
  DEFAULT_APP_NAME,
  DEFAULT_WORK_SITE_LABEL,
  defaultCompanyPolicies,
  encodeAuditCursor,
  normalizeCompanyCode,
  redactAuditSnapshot,
  type AttendanceAppealRecord,
  type AttendanceAppealStatus,
  type AttendanceRecord,
  type AuditEntry,
  type AuditPage,
  type AuditQueryParams,
  type CheckedZoneSnapshot,
  type Company,
  type CompanyPermissionMatrix,
  type CompanyRole,
  type CompanyShift,
  type DataStore,
  type DocumentVaultConfigRecord,
  type EmailSettings,
  type EmployeeRecord,
  type ExportedCollectionMap,
  type HelloGreeting,
  type LocationPingRecord,
  type PunchChannel,
  type RefreshTokenRecord,
  type Role,
  type SchemaMigrationRecord,
  type ShiftConfig,
  type ShiftRosterAssignment,
  type SignInPolicy,
  type StoredDocumentRecord,
  type SystemSchemaState,
  type SystemUpdateHistoryRecord,
  type TableColumnPreference,
  type ThemePreference,
  type User,
  type VaultProvider,
  type WizardDraftPayload,
  type WorkSite,
} from './store.ts';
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
  Contractor,
  ProjectLocation,
} from './modules/assets.ts';
import { createSeedRolesForCompany } from './modules/rbac.ts';

export interface MysqlConnectionParams {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  tls?: boolean;
  poolOverride?: Pool;
}

function assertCompanyId(companyId: string): string {
  if (typeof companyId !== 'string' || !companyId.trim()) {
    throw new Error('companyId scope is required');
  }
  return companyId.trim();
}

function assertString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid ${field}`);
  }
  return value.trim();
}

function toMysqlUtc(val: string | number | Date): string {
  const d = val instanceof Date ? val : new Date(val);
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString().slice(0, 23).replace('T', ' ');
  }
  return d.toISOString().slice(0, 23).replace('T', ' ');
}

function toIsoUtc(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string' && val.trim()) {
    const trimmed = val.trim();
    if (trimmed.includes('T') && (trimmed.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(trimmed))) {
      return new Date(trimmed).toISOString();
    }
    return new Date(trimmed.replace(' ', 'T') + 'Z').toISOString();
  }
  return new Date().toISOString();
}

function toOptionalIsoUtc(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  return toIsoUtc(val);
}

function parseJsonField<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  if (typeof val === 'object') {
    return val as T;
  }
  return fallback;
}

export class MysqlStore implements DataStore {
  readonly adapterName = 'mysql';
  readonly databaseName: string;
  private basePool: Pool;
  private readonly txConnStorage = new AsyncLocalStorage<PoolConnection>();
  private readonly advisoryLockConnections = new Map<string, PoolConnection>();
  private companyRoles = new Map<string, CompanyRole[]>();
  private companyPermissionMatrices = new Map<string, CompanyPermissionMatrix>();
  private companyShifts = new Map<string, CompanyShift[]>();
  private shiftRoster = new Map<string, ShiftRosterAssignment[]>();

  private get pool(): Pool {
    return (this.txConnStorage.getStore() as unknown as Pool) ?? this.basePool;
  }

  private constructor(pool: Pool, databaseName: string) {
    this.basePool = pool;
    this.databaseName = databaseName;
  }

  static async connect(
    params: MysqlConnectionParams,
    options?: { skipAutoSchema?: boolean },
  ): Promise<MysqlStore> {
    const host = params.host.trim();
    const port = Number(params.port) || 3306;
    const database = params.database.trim() || 'time_db';
    const user = params.user.trim();
    const password = params.password ?? '';

    if (!params.poolOverride && (!host || !user)) {
      throw new Error('MySQL host and user are required');
    }

    const pool =
      params.poolOverride ??
      mysql.createPool({
        host,
        port,
        database,
        user,
        password,
        ...(params.tls ? { ssl: { rejectUnauthorized: false } } : {}),
        waitForConnections: true,
        connectionLimit: 10,
        connectTimeout: 8000,
        timezone: 'Z',
        charset: 'utf8mb4',
      });

    try {
      await pool.query('SELECT 1');
      const store = new MysqlStore(pool, database);
      if (!options?.skipAutoSchema) {
        await store.ensureSchema();
      }
      return store;
    } catch (err) {
      await pool.end().catch(() => undefined);
      throw err;
    }
  }

  async inspectRawSchema(): Promise<RawSchemaInspection> {
    const activeConn = this.txConnStorage.getStore();
    if (activeConn) {
      return inspectRawSqlSchema({
        engine: 'mysql',
        query: async <T extends Record<string, unknown>>(sql: string, values?: unknown[]) => {
          const [rows] = await activeConn.query<RowDataPacket[]>(sql, values);
          return rows as unknown as T[];
        },
      });
    }
    return inspectRawSqlSchema({
      engine: 'mysql',
      query: async <T extends Record<string, unknown>>(sql: string, values?: unknown[]) => {
        const [rows] = await this.basePool.query<RowDataPacket[]>(sql, values);
        return rows as unknown as T[];
      },
    });
  }

  async withTransaction<T>(fn: () => Promise<T>): Promise<T> {
    const existing = this.txConnStorage.getStore();
    if (existing) {
      return fn();
    }
    const conn = await this.basePool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await this.txConnStorage.run(conn, fn);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback().catch(() => undefined);
      throw err;
    } finally {
      conn.release();
    }
  }

  async ensureSchema(): Promise<void> {
    const statements: string[] = [
      `CREATE TABLE IF NOT EXISTS companies (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        slug VARCHAR(191) NOT NULL,
        code VARCHAR(16) NULL,
        logo_data_url MEDIUMTEXT NULL,
        profile_json JSON NULL,
        default_timezone VARCHAR(128) NOT NULL,
        default_language VARCHAR(8) NOT NULL,
        weekend_days_json JSON NOT NULL,
        retention_days INT NOT NULL,
        enabled_modules_json JSON NOT NULL,
        departments_json JSON NOT NULL,
        default_shift_json JSON NOT NULL,
        sign_in_policy_json JSON NOT NULL,
        email_settings_json JSON NOT NULL,
        created_at_utc DATETIME(3) NOT NULL,
        updated_at_utc DATETIME(3) NOT NULL,
        UNIQUE KEY uniq_companies_slug (slug),
        UNIQUE KEY uniq_companies_code (code)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        email VARCHAR(191) NOT NULL,
        employee_code VARCHAR(64) NULL,
        full_name VARCHAR(255) NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        role VARCHAR(32) NOT NULL,
        active TINYINT(1) NOT NULL DEFAULT 1,
        theme_preference VARCHAR(16) NOT NULL DEFAULT 'system',
        created_at_utc DATETIME(3) NOT NULL,
        UNIQUE KEY uniq_users_email (email),
        KEY idx_users_company (company_id),
        KEY idx_users_emp_code (employee_code)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS refresh_tokens (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        family_id VARCHAR(64) NOT NULL,
        user_id VARCHAR(64) NOT NULL,
        company_id VARCHAR(64) NOT NULL,
        token_hash VARCHAR(128) NOT NULL,
        expires_at_ms BIGINT NOT NULL,
        revoked_at_utc DATETIME(3) NULL,
        created_at_utc DATETIME(3) NOT NULL,
        UNIQUE KEY uniq_rt_hash (token_hash),
        KEY idx_rt_family (family_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS worksites (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        code VARCHAR(64) NULL,
        name VARCHAR(191) NOT NULL,
        name_ar VARCHAR(191) NULL,
        address VARCHAR(512) NULL,
        department VARCHAR(128) NULL,
        site_type VARCHAR(32) NOT NULL,
        timezone VARCHAR(128) NOT NULL,
        latitude DOUBLE NOT NULL,
        longitude DOUBLE NOT NULL,
        radius_meters INT NOT NULL,
        verification_mode VARCHAR(32) NOT NULL,
        default_shift_id VARCHAR(64) NULL,
        shift_start_local VARCHAR(16) NOT NULL,
        shift_end_local VARCHAR(16) NOT NULL,
        weekend_days_override_json JSON NULL,
        manager_id VARCHAR(64) NULL,
        manager_name VARCHAR(191) NULL,
        contact_phone VARCHAR(64) NULL,
        notes TEXT NULL,
        active TINYINT(1) NOT NULL DEFAULT 1,
        created_at_utc DATETIME(3) NOT NULL,
        updated_at_utc DATETIME(3) NULL,
        KEY idx_ws_company_name (company_id, name),
        KEY idx_ws_company_code (company_id, code)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS employees (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        user_id VARCHAR(64) NOT NULL,
        employee_code VARCHAR(64) NULL,
        full_name VARCHAR(255) NOT NULL,
        email VARCHAR(191) NOT NULL,
        role VARCHAR(32) NOT NULL,
        department VARCHAR(128) NOT NULL,
        work_site_id VARCHAR(64) NOT NULL,
        national_id_encrypted TEXT NOT NULL,
        national_id_hash VARCHAR(128) NOT NULL,
        national_id_masked VARCHAR(64) NOT NULL,
        mobile_encrypted TEXT NOT NULL,
        mobile_hash VARCHAR(128) NOT NULL,
        mobile_masked VARCHAR(64) NOT NULL,
        consent_recorded_at_utc DATETIME(3) NOT NULL,
        consent_version VARCHAR(32) NOT NULL,
        retention_until_utc DATETIME(3) NOT NULL,
        active TINYINT(1) NOT NULL DEFAULT 1,
        created_at_utc DATETIME(3) NOT NULL,
        UNIQUE KEY uniq_emp_nid (company_id, national_id_hash),
        KEY idx_emp_mobile (company_id, mobile_hash),
        KEY idx_emp_user (company_id, user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS attendance_records (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        employee_id VARCHAR(64) NOT NULL,
        employee_name VARCHAR(255) NOT NULL,
        work_site_id VARCHAR(64) NOT NULL,
        work_site_name VARCHAR(255) NOT NULL,
        site_timezone VARCHAR(128) NOT NULL,
        check_in_utc DATETIME(3) NOT NULL,
        check_out_utc DATETIME(3) NULL,
        mode VARCHAR(32) NOT NULL,
        status VARCHAR(32) NOT NULL,
        approval_status VARCHAR(32) NOT NULL,
        distance_meters DOUBLE NULL,
        checked_zone_id VARCHAR(64) NULL,
        checked_zone_name VARCHAR(191) NULL,
        checked_zone_snapshot_json JSON NULL,
        remote_note TEXT NOT NULL,
        worked_minutes INT NOT NULL DEFAULT 0,
        reviewed_by VARCHAR(64) NULL,
        reviewed_at_utc DATETIME(3) NULL,
        KEY idx_att_company_in (company_id, check_in_utc),
        KEY idx_att_open (company_id, employee_id, check_out_utc)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS audit_logs (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        actor_user_id VARCHAR(64) NOT NULL,
        actor_role VARCHAR(32) NOT NULL,
        action VARCHAR(128) NOT NULL,
        target_type VARCHAR(64) NOT NULL,
        target_id VARCHAR(64) NOT NULL,
        summary TEXT NOT NULL,
        before_json JSON NULL,
        after_json JSON NULL,
        reason TEXT NULL,
        occurred_at_utc DATETIME(3) NOT NULL,
        KEY idx_audit_company_time (company_id, occurred_at_utc, id),
        KEY idx_audit_action (company_id, action)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS hello_greetings (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        message TEXT NOT NULL,
        created_by VARCHAR(255) NOT NULL,
        created_at_utc DATETIME(3) NOT NULL,
        KEY idx_hello_company (company_id, created_at_utc)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS wizard_drafts (
        draft_key VARCHAR(128) NOT NULL PRIMARY KEY,
        payload_json JSON NOT NULL,
        updated_at_utc DATETIME(3) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS schema_migrations (
        id VARCHAR(128) NOT NULL PRIMARY KEY,
        version VARCHAR(32) NOT NULL,
        name VARCHAR(255) NOT NULL,
        checksum VARCHAR(128) NOT NULL,
        status VARCHAR(32) NOT NULL,
        started_at_utc DATETIME(3) NOT NULL,
        finished_at_utc DATETIME(3) NULL,
        duration_ms INT NULL,
        executed_by VARCHAR(191) NOT NULL,
        log_json JSON NOT NULL,
        cursor_state VARCHAR(255) NULL,
        processed_count INT NULL,
        total_count INT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS schema_locks (
        lock_id VARCHAR(128) NOT NULL PRIMARY KEY,
        owner_id VARCHAR(191) NOT NULL,
        acquired_at_utc DATETIME(3) NOT NULL,
        expires_at_utc DATETIME(3) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS schema_state (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        schema_version VARCHAR(32) NOT NULL,
        code_version_at_update VARCHAR(32) NOT NULL,
        last_update_at_utc DATETIME(3) NOT NULL,
        maintenance_mode TINYINT(1) NOT NULL DEFAULT 0,
        maintenance_reason VARCHAR(512) NULL,
        active_release_id VARCHAR(128) NULL,
        baseline_version VARCHAR(32) NULL,
        baseline_checksum VARCHAR(128) NULL,
        baseline_recorded_at_utc DATETIME(3) NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS update_history (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        type VARCHAR(32) NOT NULL,
        from_version VARCHAR(32) NOT NULL,
        to_version VARCHAR(32) NOT NULL,
        status VARCHAR(32) NOT NULL,
        executed_by VARCHAR(191) NOT NULL,
        started_at_utc DATETIME(3) NOT NULL,
        finished_at_utc DATETIME(3) NULL,
        duration_ms INT NULL,
        pre_update_backup_id VARCHAR(128) NULL,
        dry_run_affected_count INT NULL,
        logs_json JSON NOT NULL,
        notes TEXT NULL,
        KEY idx_uh_started (started_at_utc)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS document_vault_configs (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        provider VARCHAR(32) NOT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 0,
        payload_json JSON NOT NULL,
        updated_at_utc DATETIME(3) NOT NULL,
        UNIQUE KEY uniq_vault_comp_prov (company_id, provider)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS stored_documents (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        employee_id VARCHAR(64) NOT NULL,
        legacy_file_id VARCHAR(128) NULL,
        doc_type VARCHAR(64) NOT NULL,
        provider VARCHAR(32) NOT NULL,
        payload_json JSON NOT NULL,
        uploaded_at_utc DATETIME(3) NOT NULL,
        KEY idx_sdoc_comp_emp (company_id, employee_id),
        KEY idx_sdoc_legacy (company_id, legacy_file_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS asset_configs (
        company_id VARCHAR(64) NOT NULL PRIMARY KEY,
        payload_json JSON NOT NULL,
        updated_at_utc DATETIME(3) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS asset_categories (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        code VARCHAR(32) NOT NULL,
        payload_json JSON NOT NULL,
        KEY idx_acat_comp (company_id, code)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS project_locations (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        project_id VARCHAR(64) NOT NULL,
        payload_json JSON NOT NULL,
        KEY idx_ploc_comp_proj (company_id, project_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS contractors (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        payload_json JSON NOT NULL,
        KEY idx_contr_comp (company_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS assets (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        tag VARCHAR(128) NOT NULL,
        qr_token VARCHAR(128) NULL,
        project_id VARCHAR(64) NULL,
        status VARCHAR(32) NOT NULL,
        payload_json JSON NOT NULL,
        UNIQUE KEY uniq_asset_comp_tag (company_id, tag),
        UNIQUE KEY uniq_asset_qr (qr_token),
        KEY idx_asset_proj_status (company_id, project_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS asset_custodies (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        asset_id VARCHAR(64) NOT NULL,
        active TINYINT(1) NOT NULL DEFAULT 1,
        payload_json JSON NOT NULL,
        KEY idx_acust_comp_asset (company_id, asset_id, active)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS asset_status_history (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        asset_id VARCHAR(64) NOT NULL,
        changed_at_utc DATETIME(3) NOT NULL,
        payload_json JSON NOT NULL,
        KEY idx_ash_comp_asset (company_id, asset_id, changed_at_utc)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS asset_services (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        asset_id VARCHAR(64) NOT NULL,
        service_date VARCHAR(32) NOT NULL,
        payload_json JSON NOT NULL,
        KEY idx_asvc_comp_asset (company_id, asset_id, service_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS asset_documents (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        asset_id VARCHAR(64) NOT NULL,
        uploaded_at_utc DATETIME(3) NOT NULL,
        payload_json JSON NOT NULL,
        KEY idx_adoc_comp_asset (company_id, asset_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS asset_audit_cycles (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        status VARCHAR(32) NOT NULL,
        created_at_utc DATETIME(3) NOT NULL,
        payload_json JSON NOT NULL,
        KEY idx_aaudc_comp (company_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS asset_audit_entries (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        cycle_id VARCHAR(64) NOT NULL,
        asset_id VARCHAR(64) NOT NULL,
        payload_json JSON NOT NULL,
        KEY idx_aaude_comp_cycle (company_id, cycle_id, asset_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS asset_activities (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        asset_id VARCHAR(64) NULL,
        created_at_utc DATETIME(3) NOT NULL,
        payload_json JSON NOT NULL,
        KEY idx_aact_comp_asset (company_id, asset_id, created_at_utc)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS asset_requests (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        requester_employee_id VARCHAR(64) NOT NULL,
        created_at_utc DATETIME(3) NOT NULL,
        payload_json JSON NOT NULL,
        KEY idx_areq_comp_emp (company_id, requester_employee_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS table_column_preferences (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        user_id VARCHAR(64) NOT NULL,
        table_key VARCHAR(128) NOT NULL,
        visible_columns_json JSON NOT NULL,
        column_order_json JSON NOT NULL,
        updated_at_utc DATETIME(3) NOT NULL,
        UNIQUE KEY uniq_tcp_comp_usr_tbl (company_id, user_id, table_key)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS attendance_appeals (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        employee_id VARCHAR(64) NOT NULL,
        work_date_local VARCHAR(16) NOT NULL,
        status VARCHAR(32) NOT NULL,
        payload_json JSON NOT NULL,
        created_at_utc DATETIME(3) NOT NULL,
        updated_at_utc DATETIME(3) NOT NULL,
        KEY idx_aapp_comp_emp_date (company_id, employee_id, work_date_local),
        KEY idx_aapp_comp_status (company_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

      `CREATE TABLE IF NOT EXISTS location_pings (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        company_id VARCHAR(64) NOT NULL,
        employee_id VARCHAR(64) NOT NULL,
        user_id VARCHAR(64) NOT NULL,
        work_site_id VARCHAR(64) NOT NULL,
        latitude DOUBLE NOT NULL,
        longitude DOUBLE NOT NULL,
        accuracy_meters DOUBLE NULL,
        inside_zone TINYINT(1) NULL,
        captured_at_utc DATETIME(3) NOT NULL,
        received_at_utc DATETIME(3) NOT NULL,
        KEY idx_lp_comp_emp_time (company_id, employee_id, captured_at_utc),
        KEY idx_lp_retention (company_id, captured_at_utc)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ];

    for (const sql of statements) {
      await this.pool.query(sql);
    }
    const alterStatements = [
      'ALTER TABLE companies ADD COLUMN code VARCHAR(16) NULL',
      'ALTER TABLE companies ADD UNIQUE KEY uniq_companies_code (code)',
      "ALTER TABLE users ADD COLUMN theme_preference VARCHAR(16) NOT NULL DEFAULT 'system'",
      'ALTER TABLE users ADD COLUMN language_preference VARCHAR(8) NULL',
      'ALTER TABLE employees ADD COLUMN full_name_ar VARCHAR(255) NULL',
      'ALTER TABLE employees ADD COLUMN job_title VARCHAR(191) NULL',
      'ALTER TABLE employees ADD COLUMN photo_file_id VARCHAR(64) NULL',
      'ALTER TABLE employees ADD COLUMN employee_type VARCHAR(24) NULL',
      'ALTER TABLE employees ADD COLUMN contractor_id VARCHAR(64) NULL',
      'ALTER TABLE employees ADD COLUMN assigned_project_ids_json JSON NULL',
      'ALTER TABLE employees ADD COLUMN profile_json JSON NULL',
      'ALTER TABLE worksites ADD COLUMN code VARCHAR(64) NULL',
      'ALTER TABLE worksites ADD COLUMN name_ar VARCHAR(191) NULL',
      'ALTER TABLE worksites ADD COLUMN address VARCHAR(512) NULL',
      'ALTER TABLE worksites ADD COLUMN department VARCHAR(128) NULL',
      'ALTER TABLE worksites ADD COLUMN default_shift_id VARCHAR(64) NULL',
      'ALTER TABLE worksites ADD COLUMN weekend_days_override_json JSON NULL',
      'ALTER TABLE worksites ADD COLUMN web_punch_policy VARCHAR(32) NULL',
      'ALTER TABLE worksites ADD COLUMN allowed_network_cidrs_json JSON NULL',
      'ALTER TABLE worksites ADD COLUMN allowed_punch_sources_json JSON NULL',
      'ALTER TABLE worksites ADD COLUMN qr_secret VARCHAR(128) NULL',
      'ALTER TABLE worksites ADD COLUMN qr_updated_at_utc DATETIME(3) NULL',
      'ALTER TABLE worksites ADD COLUMN manager_id VARCHAR(64) NULL',
      'ALTER TABLE worksites ADD COLUMN manager_name VARCHAR(191) NULL',
      'ALTER TABLE worksites ADD COLUMN contact_phone VARCHAR(64) NULL',
      'ALTER TABLE worksites ADD COLUMN notes TEXT NULL',
      'ALTER TABLE worksites ADD COLUMN updated_at_utc DATETIME(3) NULL',
      'ALTER TABLE attendance_records ADD COLUMN checked_zone_id VARCHAR(64) NULL',
      'ALTER TABLE attendance_records ADD COLUMN checked_zone_name VARCHAR(191) NULL',
      'ALTER TABLE attendance_records ADD COLUMN checked_zone_snapshot_json JSON NULL',
      'ALTER TABLE attendance_records ADD COLUMN meta_json JSON NULL',
      'ALTER TABLE schema_state ADD COLUMN baseline_version VARCHAR(32) NULL',
      'ALTER TABLE schema_state ADD COLUMN baseline_checksum VARCHAR(128) NULL',
      'ALTER TABLE schema_state ADD COLUMN baseline_recorded_at_utc DATETIME(3) NULL',
    ];
    for (const alter of alterStatements) {
      await this.pool.query(alter).catch(() => undefined);
    }
  }

  async ping(): Promise<boolean> {
    try {
      await this.basePool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    for (const [key, conn] of this.advisoryLockConnections.entries()) {
      const lockId = key.split(':')[0] || 'schema_migrations_lock';
      const dialect = getSqlDialect('mysql');
      await conn.query(dialect.advisoryUnlockSql, [`smart_time:${lockId}`]).catch(() => undefined);
      conn.release();
      this.advisoryLockConnections.delete(key);
    }
    await this.basePool.end();
  }

  async countUsers(): Promise<number> {
    const [rows] = await this.pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM users');
    return Number(rows[0]?.cnt || 0);
  }

  async getUserById(userId: string): Promise<User | null> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM users WHERE id = ? LIMIT 1',
      [assertString(userId, 'userId')],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findUserByEmail(email: string): Promise<User | null> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM users WHERE email = ? LIMIT 1',
      [assertString(email, 'email').toLowerCase()],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findUserByEmployeeCode(employeeCode: string): Promise<User | null> {
    const clean = employeeCode.trim().toUpperCase();
    if (!clean) return null;
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM users WHERE employee_code = ? LIMIT 1',
      [clean],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findUserByCompanyIdentifier(companyId: string, identifier: string): Promise<User | null> {
    const cid = assertCompanyId(companyId);
    const cleanLower = identifier.trim().toLowerCase();
    const cleanUpper = identifier.trim().toUpperCase();
    if (!cleanLower) return null;
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM users WHERE company_id = ? AND (email = ? OR employee_code = ?) LIMIT 1',
      [cid, cleanLower, cleanUpper],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async createUser(user: User): Promise<void> {
    await this.pool.query(
      `INSERT INTO users (id, company_id, email, employee_code, full_name, password_hash, role, active, theme_preference, created_at_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        user.id,
        assertCompanyId(user.companyId),
        user.email.trim().toLowerCase(),
        user.employeeCode ? user.employeeCode.trim().toUpperCase() : null,
        user.fullName,
        user.passwordHash,
        user.role,
        user.active ? 1 : 0,
        user.themePreference ?? 'system',
        toMysqlUtc(user.createdAtUtc),
      ],
    );
  }

  async updateUserPassword(userId: string, passwordHash: string, _mustChangePassword: boolean): Promise<void> {
    await this.pool.query(
      'UPDATE users SET password_hash = ? WHERE id = ?',
      [passwordHash, assertString(userId, 'userId')],
    );
  }

  async updateUserThemePreference(userId: string, theme: ThemePreference): Promise<void> {
    await this.pool.query(
      'UPDATE users SET theme_preference = ? WHERE id = ?',
      [theme, assertString(userId, 'userId')],
    );
  }

  async updateUserLanguagePreference(userId: string, lang: 'en' | 'ar'): Promise<void> {
    await this.pool.query(
      'UPDATE users SET language_preference = ? WHERE id = ?',
      [lang, assertString(userId, 'userId')],
    );
  }

  async saveRefreshToken(token: RefreshTokenRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO refresh_tokens (id, family_id, user_id, company_id, token_hash, expires_at_ms, revoked_at_utc, created_at_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        token.id,
        token.familyId,
        token.userId,
        assertCompanyId(token.companyId),
        token.tokenHash,
        token.expiresAtMs,
        token.revokedAtUtc ? toMysqlUtc(token.revokedAtUtc) : null,
        toMysqlUtc(new Date()),
      ],
    );
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM refresh_tokens WHERE token_hash = ? LIMIT 1',
      [assertString(tokenHash, 'tokenHash')],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      familyId: String(r.family_id),
      userId: String(r.user_id),
      companyId: String(r.company_id),
      tokenHash: String(r.token_hash),
      expiresAtMs: Number(r.expires_at_ms),
      revokedAtUtc: toOptionalIsoUtc(r.revoked_at_utc),
    };
  }

  async revokeRefreshTokenById(id: string): Promise<void> {
    await this.pool.query(
      'UPDATE refresh_tokens SET revoked_at_utc = ? WHERE id = ? AND revoked_at_utc IS NULL',
      [toMysqlUtc(new Date()), assertString(id, 'id')],
    );
  }

  async revokeRefreshFamily(familyId: string): Promise<void> {
    await this.pool.query(
      'UPDATE refresh_tokens SET revoked_at_utc = ? WHERE family_id = ? AND revoked_at_utc IS NULL',
      [toMysqlUtc(new Date()), assertString(familyId, 'familyId')],
    );
  }

  async listCompanies(): Promise<Company[]> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM companies ORDER BY created_at_utc ASC',
    );
    return rows.map(toCompany);
  }

  async getCompanyById(companyId: string): Promise<Company | null> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM companies WHERE id = ? LIMIT 1',
      [assertCompanyId(companyId)],
    );
    return rows[0] ? toCompany(rows[0]) : null;
  }

  async findCompanyBySlug(slug: string): Promise<Company | null> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM companies WHERE slug = ? LIMIT 1',
      [assertString(slug, 'slug').toLowerCase()],
    );
    return rows[0] ? toCompany(rows[0]) : null;
  }

  async findCompanyByCode(code: string): Promise<Company | null> {
    const clean = normalizeCompanyCode(code);
    if (!clean) return null;
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM companies WHERE code = ? LIMIT 1',
      [clean],
    );
    return rows[0] ? toCompany(rows[0]) : null;
  }

  async createCompany(company: Company): Promise<void> {
    const normCode = company.code ? normalizeCompanyCode(company.code) : null;
    const profileMeta = {
      nameAr: company.nameAr,
      appName: company.appName || DEFAULT_APP_NAME,
      workSiteLabel: company.workSiteLabel || DEFAULT_WORK_SITE_LABEL,
      isDemo: Boolean(company.isDemo),
      dedicatedDbConfigured: Boolean(company.dedicatedDbConfigured),
      dedicatedDbConfigRef: company.dedicatedDbConfigRef,
      registrationNumber: company.registrationNumber,
      address: company.address,
      contactEmail: company.contactEmail,
      contactPhone: company.contactPhone,
      logoFileId: company.logoFileId,
      logoVersion: company.logoVersion,
      photoSettings: company.photoSettings,
      attendanceWorkflow: company.attendanceWorkflow,
      featureFlags: company.featureFlags,
      hideSoonBadges: Boolean(company.hideSoonBadges),
      allowFutureBulkAttendance: company.allowFutureBulkAttendance,
      allowEmulatorPunches: company.allowEmulatorPunches,
      earlyCheckoutReasonMode: company.earlyCheckoutReasonMode,
      appealMaxDaysBack: company.appealMaxDaysBack,
      appealTwoStageApproval: company.appealTwoStageApproval,
      allowedPunchSources: company.allowedPunchSources,
      locationTrackingEnabled: company.locationTrackingEnabled !== false,
      menuVersion: company.menuVersion,
    };
    await this.pool.query(
      `INSERT INTO companies (
        id, name, slug, code, logo_data_url, profile_json, default_timezone, default_language,
        weekend_days_json, retention_days, enabled_modules_json, departments_json,
        default_shift_json, sign_in_policy_json, email_settings_json, created_at_utc, updated_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        company.id,
        company.name,
        company.slug.trim().toLowerCase(),
        normCode,
        company.logoDataUrl ?? null,
        JSON.stringify(profileMeta),
        company.defaultTimezone,
        company.defaultLanguage,
        JSON.stringify(company.weekendDays),
        company.retentionDays,
        JSON.stringify(company.enabledModules),
        JSON.stringify(company.departments),
        JSON.stringify(company.defaultShift),
        JSON.stringify(company.signInPolicy),
        JSON.stringify(company.emailSettings),
        toMysqlUtc(company.createdAtUtc),
        toMysqlUtc(company.updatedAtUtc),
      ],
    );
  }

  async updateCompany(company: Company): Promise<void> {
    const normCode = company.code ? normalizeCompanyCode(company.code) : null;
    const profileMeta = {
      nameAr: company.nameAr,
      appName: company.appName || DEFAULT_APP_NAME,
      workSiteLabel: company.workSiteLabel || DEFAULT_WORK_SITE_LABEL,
      isDemo: Boolean(company.isDemo),
      dedicatedDbConfigured: Boolean(company.dedicatedDbConfigured),
      dedicatedDbConfigRef: company.dedicatedDbConfigRef,
      registrationNumber: company.registrationNumber,
      address: company.address,
      contactEmail: company.contactEmail,
      contactPhone: company.contactPhone,
      logoFileId: company.logoFileId,
      logoVersion: company.logoVersion,
      photoSettings: company.photoSettings,
      attendanceWorkflow: company.attendanceWorkflow,
      featureFlags: company.featureFlags,
      hideSoonBadges: Boolean(company.hideSoonBadges),
      allowFutureBulkAttendance: company.allowFutureBulkAttendance,
      allowEmulatorPunches: company.allowEmulatorPunches,
      earlyCheckoutReasonMode: company.earlyCheckoutReasonMode,
      appealMaxDaysBack: company.appealMaxDaysBack,
      appealTwoStageApproval: company.appealTwoStageApproval,
      allowedPunchSources: company.allowedPunchSources,
      locationTrackingEnabled: company.locationTrackingEnabled !== false,
      menuVersion: company.menuVersion,
    };
    await this.pool.query(
      `UPDATE companies SET
        name = ?, slug = ?, code = ?, logo_data_url = ?, profile_json = ?, default_timezone = ?, default_language = ?,
        weekend_days_json = ?, retention_days = ?, enabled_modules_json = ?, departments_json = ?,
        default_shift_json = ?, sign_in_policy_json = ?, email_settings_json = ?, updated_at_utc = ?
       WHERE id = ?`,
      [
        company.name,
        company.slug.trim().toLowerCase(),
        normCode,
        company.logoDataUrl ?? null,
        JSON.stringify(profileMeta),
        company.defaultTimezone,
        company.defaultLanguage,
        JSON.stringify(company.weekendDays),
        company.retentionDays,
        JSON.stringify(company.enabledModules),
        JSON.stringify(company.departments),
        JSON.stringify(company.defaultShift),
        JSON.stringify(company.signInPolicy),
        JSON.stringify(company.emailSettings),
        toMysqlUtc(company.updatedAtUtc),
        company.id,
      ],
    );
  }

  async listWorkSites(companyId: string): Promise<WorkSite[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM worksites WHERE company_id = ? ORDER BY created_at_utc ASC',
      [cid],
    );
    return rows.map(toWorkSite);
  }

  async getWorkSiteById(companyId: string, workSiteId: string): Promise<WorkSite | null> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM worksites WHERE id = ? AND company_id = ? LIMIT 1',
      [assertString(workSiteId, 'workSiteId'), cid],
    );
    return rows[0] ? toWorkSite(rows[0]) : null;
  }

  async createWorkSite(site: WorkSite): Promise<void> {
    const cid = assertCompanyId(site.companyId);
    await this.pool.query(
      `INSERT INTO worksites (
        id, company_id, code, name, name_ar, address, department, site_type, timezone, latitude, longitude,
        radius_meters, verification_mode, default_shift_id, shift_start_local, shift_end_local,
        weekend_days_override_json, web_punch_policy, allowed_network_cidrs_json, allowed_punch_sources_json,
        qr_secret, qr_updated_at_utc, manager_id, manager_name, contact_phone, notes, active, created_at_utc, updated_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        site.id,
        cid,
        site.code ?? null,
        site.name,
        site.nameAr ?? null,
        site.address ?? null,
        site.department ?? null,
        site.siteType,
        site.timezone,
        site.latitude,
        site.longitude,
        site.radiusMeters,
        site.verificationMode,
        site.defaultShiftId ?? null,
        site.shiftStartLocal,
        site.shiftEndLocal,
        site.weekendDaysOverride?.length ? JSON.stringify(site.weekendDaysOverride) : null,
        site.webPunchPolicy ?? null,
        site.allowedNetworkCidrs?.length ? JSON.stringify(site.allowedNetworkCidrs) : null,
        site.allowedPunchSources?.length ? JSON.stringify(site.allowedPunchSources) : null,
        site.qrSecret ?? null,
        site.qrUpdatedAtUtc ? toMysqlUtc(site.qrUpdatedAtUtc) : null,
        site.managerId ?? null,
        site.managerName ?? null,
        site.contactPhone ?? null,
        site.notes ?? null,
        site.active ? 1 : 0,
        toMysqlUtc(site.createdAtUtc),
        site.updatedAtUtc ? toMysqlUtc(site.updatedAtUtc) : null,
      ],
    );
  }

  async updateWorkSite(site: WorkSite): Promise<void> {
    const cid = assertCompanyId(site.companyId);
    await this.pool.query(
      `UPDATE worksites SET
        code = ?, name = ?, name_ar = ?, address = ?, department = ?, site_type = ?, timezone = ?,
        latitude = ?, longitude = ?, radius_meters = ?, verification_mode = ?, default_shift_id = ?,
        shift_start_local = ?, shift_end_local = ?, weekend_days_override_json = ?,
        web_punch_policy = ?, allowed_network_cidrs_json = ?, allowed_punch_sources_json = ?,
        qr_secret = ?, qr_updated_at_utc = ?,
        manager_id = ?, manager_name = ?, contact_phone = ?, notes = ?, active = ?, updated_at_utc = ?
       WHERE id = ? AND company_id = ?`,
      [
        site.code ?? null,
        site.name,
        site.nameAr ?? null,
        site.address ?? null,
        site.department ?? null,
        site.siteType,
        site.timezone,
        site.latitude,
        site.longitude,
        site.radiusMeters,
        site.verificationMode,
        site.defaultShiftId ?? null,
        site.shiftStartLocal,
        site.shiftEndLocal,
        site.weekendDaysOverride?.length ? JSON.stringify(site.weekendDaysOverride) : null,
        site.webPunchPolicy ?? null,
        site.allowedNetworkCidrs?.length ? JSON.stringify(site.allowedNetworkCidrs) : null,
        site.allowedPunchSources?.length ? JSON.stringify(site.allowedPunchSources) : null,
        site.qrSecret ?? null,
        site.qrUpdatedAtUtc ? toMysqlUtc(site.qrUpdatedAtUtc) : null,
        site.managerId ?? null,
        site.managerName ?? null,
        site.contactPhone ?? null,
        site.notes ?? null,
        site.active ? 1 : 0,
        site.updatedAtUtc ? toMysqlUtc(site.updatedAtUtc) : toMysqlUtc(new Date().toISOString()),
        site.id,
        cid,
      ],
    );
  }

  async deleteWorkSite(companyId: string, workSiteId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const [res] = await this.pool.query<mysql.ResultSetHeader>(
      'DELETE FROM worksites WHERE id = ? AND company_id = ?',
      [assertString(workSiteId, 'workSiteId'), cid],
    );
    return (res.affectedRows ?? 0) > 0;
  }

  async listEmployees(companyId: string, query: string, searchHash: string): Promise<EmployeeRecord[]> {
    const cid = assertCompanyId(companyId);
    const cleanQ = typeof query === 'string' ? query.trim() : '';
    if (!cleanQ) {
      const [rows] = await this.pool.query<RowDataPacket[]>(
        'SELECT * FROM employees WHERE company_id = ? ORDER BY created_at_utc ASC',
        [cid],
      );
      return rows.map(toEmployee);
    }
    const like = `%${cleanQ.toLowerCase()}%`;
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT * FROM employees
       WHERE company_id = ?
         AND (
           national_id_hash = ?
           OR mobile_hash = ?
           OR LOWER(full_name) LIKE ?
           OR LOWER(department) LIKE ?
           OR LOWER(email) LIKE ?
         )
       ORDER BY created_at_utc ASC`,
      [cid, searchHash, searchHash, like, like, like],
    );
    return rows.map(toEmployee);
  }

  async hasDuplicateEmployee(companyId: string, nationalIdHash: string, email: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT id FROM employees WHERE company_id = ? AND (national_id_hash = ? OR email = ?) LIMIT 1`,
      [cid, nationalIdHash, email.trim().toLowerCase()],
    );
    return rows.length > 0;
  }

  async createEmployee(emp: EmployeeRecord): Promise<void> {
    const cid = assertCompanyId(emp.companyId);
    await this.pool.query(
      `INSERT INTO employees (
        id, company_id, user_id, employee_code, full_name, email, role, department, work_site_id,
        national_id_encrypted, national_id_hash, national_id_masked,
        mobile_encrypted, mobile_hash, mobile_masked,
        consent_recorded_at_utc, consent_version, retention_until_utc, active, created_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        emp.id,
        cid,
        emp.userId,
        emp.employeeCode ? emp.employeeCode.trim().toUpperCase() : null,
        emp.fullName,
        emp.email.trim().toLowerCase(),
        emp.role,
        emp.department,
        emp.workSiteId,
        emp.nationalIdEncrypted,
        emp.nationalIdHash,
        emp.nationalIdMasked,
        emp.mobileEncrypted,
        emp.mobileHash,
        emp.mobileMasked,
        toMysqlUtc(emp.consentRecordedAtUtc),
        emp.consentVersion,
        toMysqlUtc(emp.retentionUntilUtc),
        emp.active ? 1 : 0,
        toMysqlUtc(emp.createdAtUtc),
      ],
    );
    const empProfile = extractEmployeeProfileMeta(emp);
    await this.pool.query(
      'UPDATE employees SET full_name_ar = ?, job_title = ?, photo_file_id = ?, employee_type = ?, contractor_id = ?, assigned_project_ids_json = ?, profile_json = ? WHERE id = ? AND company_id = ?',
      [
        emp.fullNameAr ?? null,
        emp.jobTitle ?? null,
        emp.photoFileId ?? null,
        emp.employeeType ?? null,
        emp.contractorId ?? null,
        emp.assignedProjectIds?.length ? JSON.stringify(emp.assignedProjectIds) : null,
        Object.keys(empProfile).length > 0 ? JSON.stringify(empProfile) : null,
        emp.id,
        cid,
      ],
    );
  }

  async updateEmployeeProfile(
    companyId: string,
    employeeId: string,
    patch: Parameters<DataStore['updateEmployeeProfile']>[2],
  ): Promise<EmployeeRecord | null> {
    const cid = assertCompanyId(companyId);
    const id = assertString(employeeId, 'employeeId');
    const [curRows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM employees WHERE id = ? AND company_id = ? LIMIT 1',
      [id, cid],
    );
    const existingRow = curRows[0];
    if (!existingRow) return null;
    const existingEmp = toEmployee(existingRow);

    const fields: string[] = [];
    const args: unknown[] = [];
    if (patch.fullName !== undefined) {
      fields.push('full_name = ?');
      args.push(patch.fullName);
    }
    if (patch.fullNameAr !== undefined) {
      fields.push('full_name_ar = ?');
      args.push(patch.fullNameAr);
    }
    if (patch.jobTitle !== undefined) {
      fields.push('job_title = ?');
      args.push(patch.jobTitle);
    }
    if (patch.photoFileId !== undefined) {
      fields.push('photo_file_id = ?');
      args.push(patch.photoFileId);
    }
    if (patch.department !== undefined) {
      fields.push('department = ?');
      args.push(patch.department);
    }
    if (patch.workSiteId !== undefined) {
      fields.push('work_site_id = ?');
      args.push(patch.workSiteId);
    }
    if (patch.role !== undefined) {
      fields.push('role = ?');
      args.push(patch.role);
    }
    if (patch.employeeCode !== undefined) {
      fields.push('employee_code = ?');
      args.push(patch.employeeCode ? patch.employeeCode.trim().toUpperCase() : null);
    }
    if (patch.active !== undefined) {
      fields.push('active = ?');
      args.push(patch.active ? 1 : 0);
    }
    if (patch.employeeType !== undefined) {
      fields.push('employee_type = ?');
      args.push(patch.employeeType);
    }
    if (patch.contractorId !== undefined) {
      fields.push('contractor_id = ?');
      args.push(patch.contractorId);
    }
    if (patch.assignedProjectIds !== undefined) {
      fields.push('assigned_project_ids_json = ?');
      args.push(Array.isArray(patch.assignedProjectIds) ? JSON.stringify(patch.assignedProjectIds) : null);
    }
    const mergedContractorId =
      patch.contractorId !== undefined ? (patch.contractorId ?? undefined) : existingEmp.contractorId;
    const mergedProfile = extractEmployeeProfileMeta({
      ...existingEmp,
      ...patch,
      contractorId: mergedContractorId,
    });
    fields.push('profile_json = ?');
    args.push(Object.keys(mergedProfile).length > 0 ? JSON.stringify(mergedProfile) : null);

    if (fields.length > 0) {
      args.push(id, cid);
      await this.pool.query(
        `UPDATE employees SET ${fields.join(', ')} WHERE id = ? AND company_id = ?`,
        args,
      );
    }
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM employees WHERE id = ? AND company_id = ? LIMIT 1',
      [id, cid],
    );
    const row = rows[0];
    if (!row) return null;
    if (row.user_id && (patch.fullName || patch.role || patch.employeeCode !== undefined)) {
      const uFields: string[] = [];
      const uArgs: unknown[] = [];
      if (patch.fullName) {
        uFields.push('full_name = ?');
        uArgs.push(patch.fullName);
      }
      if (patch.role) {
        uFields.push('role = ?');
        uArgs.push(patch.role);
      }
      if (patch.employeeCode !== undefined) {
        uFields.push('employee_code = ?');
        uArgs.push(patch.employeeCode ? patch.employeeCode.trim().toUpperCase() : null);
      }
      if (uFields.length > 0) {
        uArgs.push(String(row.user_id));
        await this.pool.query(`UPDATE users SET ${uFields.join(', ')} WHERE id = ?`, uArgs);
      }
    }
    return toEmployee(row);
  }

  async listAttendance(companyId: string, employeeIdFilter?: string): Promise<AttendanceRecord[]> {
    const cid = assertCompanyId(companyId);
    if (employeeIdFilter) {
      const [rows] = await this.pool.query<RowDataPacket[]>(
        'SELECT * FROM attendance_records WHERE company_id = ? AND employee_id = ? ORDER BY check_in_utc DESC',
        [cid, assertString(employeeIdFilter, 'employeeId')],
      );
      return rows.map(toAttendance);
    }
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM attendance_records WHERE company_id = ? ORDER BY check_in_utc DESC',
      [cid],
    );
    return rows.map(toAttendance);
  }

  async findOpenAttendance(companyId: string, employeeId: string): Promise<AttendanceRecord | null> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM attendance_records WHERE company_id = ? AND employee_id = ? AND check_out_utc IS NULL LIMIT 1',
      [cid, assertString(employeeId, 'employeeId')],
    );
    return rows[0] ? toAttendance(rows[0]) : null;
  }

  async getAttendanceById(companyId: string, recordId: string): Promise<AttendanceRecord | null> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM attendance_records WHERE id = ? AND company_id = ? LIMIT 1',
      [assertString(recordId, 'recordId'), cid],
    );
    return rows[0] ? toAttendance(rows[0]) : null;
  }

  async createAttendance(rec: AttendanceRecord): Promise<void> {
    const cid = assertCompanyId(rec.companyId);
    const meta = extractAttendanceMeta(rec);
    await this.pool.query(
      `INSERT INTO attendance_records (
        id, company_id, employee_id, employee_name, work_site_id, work_site_name, site_timezone,
        check_in_utc, check_out_utc, mode, status, approval_status, distance_meters,
        checked_zone_id, checked_zone_name, checked_zone_snapshot_json,
        remote_note, worked_minutes, reviewed_by, reviewed_at_utc, meta_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        rec.id,
        cid,
        rec.employeeId,
        rec.employeeName,
        rec.workSiteId,
        rec.workSiteName,
        rec.siteTimezone,
        toMysqlUtc(rec.checkInUtc),
        rec.checkOutUtc ? toMysqlUtc(rec.checkOutUtc) : null,
        rec.mode,
        rec.status,
        rec.approvalStatus,
        rec.distanceMeters,
        rec.checkedZoneId ?? null,
        rec.checkedZoneName ?? null,
        rec.checkedZoneSnapshot ? JSON.stringify(rec.checkedZoneSnapshot) : null,
        rec.remoteNote,
        rec.workedMinutes,
        rec.reviewedBy ?? null,
        rec.reviewedAtUtc ? toMysqlUtc(rec.reviewedAtUtc) : null,
        Object.keys(meta).length > 0 ? JSON.stringify(meta) : null,
      ],
    );
  }

  async updateAttendance(rec: AttendanceRecord): Promise<void> {
    const cid = assertCompanyId(rec.companyId);
    const meta = extractAttendanceMeta(rec);
    await this.pool.query(
      `UPDATE attendance_records SET
        check_in_utc = ?, check_out_utc = ?, status = ?, approval_status = ?, distance_meters = ?,
        remote_note = ?, worked_minutes = ?, reviewed_by = ?, reviewed_at_utc = ?, meta_json = ?
       WHERE id = ? AND company_id = ?`,
      [
        toMysqlUtc(rec.checkInUtc),
        rec.checkOutUtc ? toMysqlUtc(rec.checkOutUtc) : null,
        rec.status,
        rec.approvalStatus,
        rec.distanceMeters,
        rec.remoteNote,
        rec.workedMinutes,
        rec.reviewedBy ?? null,
        rec.reviewedAtUtc ? toMysqlUtc(rec.reviewedAtUtc) : null,
        Object.keys(meta).length > 0 ? JSON.stringify(meta) : null,
        rec.id,
        cid,
      ],
    );
  }

  async appendAudit(entry: Omit<AuditEntry, 'id' | 'occurredAtUtc'>): Promise<void> {
    const cid = assertCompanyId(entry.companyId);
    const before = redactAuditSnapshot(entry.before);
    const after = redactAuditSnapshot(entry.after);
    await this.pool.query(
      `INSERT INTO audit_logs (
        id, company_id, actor_user_id, actor_role, action, target_type, target_id,
        summary, before_json, after_json, reason, occurred_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv7(),
        cid,
        entry.actorUserId,
        entry.actorRole,
        entry.action,
        entry.targetType,
        entry.targetId,
        entry.summary,
        before ? JSON.stringify(before) : null,
        after ? JSON.stringify(after) : null,
        entry.reason ?? '',
        toMysqlUtc(new Date()),
      ],
    );
  }

  async queryAudit(params: AuditQueryParams): Promise<AuditPage> {
    const cid = assertCompanyId(params.companyId);
    const clauses: string[] = ['company_id = ?'];
    const args: unknown[] = [cid];

    if (params.action) {
      clauses.push('action = ?');
      args.push(assertString(params.action, 'action'));
    }
    if (params.cursor) {
      const decodedId = decodeAuditCursor(params.cursor);
      if (decodedId) {
        clauses.push('id < ?');
        args.push(decodedId);
      }
    }
    const fetchLimit = Math.max(1, Math.min(5000, params.limit)) + 1;
    args.push(fetchLimit);

    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT * FROM audit_logs WHERE ${clauses.join(' AND ')} ORDER BY occurred_at_utc DESC, id DESC LIMIT ?`,
      args,
    );

    const hasMore = rows.length > params.limit;
    const sliced = hasMore ? rows.slice(0, params.limit) : rows;
    const items = sliced.map(toAuditEntry);
    const nextCursor =
      hasMore && items.length > 0 ? encodeAuditCursor(items[items.length - 1].id) : undefined;
    return { items, nextCursor, hasMore };
  }

  async listHello(companyId: string): Promise<HelloGreeting[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM hello_greetings WHERE company_id = ? ORDER BY created_at_utc DESC',
      [cid],
    );
    return rows.map((r) => ({
      id: String(r.id),
      companyId: String(r.company_id),
      message: String(r.message),
      createdBy: String(r.created_by),
      createdAtUtc: toIsoUtc(r.created_at_utc),
    }));
  }

  async createHello(greeting: HelloGreeting): Promise<void> {
    const cid = assertCompanyId(greeting.companyId);
    await this.pool.query(
      'INSERT INTO hello_greetings (id, company_id, message, created_by, created_at_utc) VALUES (?, ?, ?, ?, ?)',
      [greeting.id, cid, greeting.message, greeting.createdBy, toMysqlUtc(greeting.createdAtUtc)],
    );
  }

  async getWizardDraft(key: string): Promise<WizardDraftPayload | null> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM wizard_drafts WHERE draft_key = ? LIMIT 1',
      [assertString(key, 'draftKey')],
    );
    if (!rows[0]) return null;
    return parseJsonField<WizardDraftPayload | null>(rows[0].payload_json, null);
  }

  async saveWizardDraft(key: string, payload: WizardDraftPayload): Promise<void> {
    await this.pool.query(
      `INSERT INTO wizard_drafts (draft_key, payload_json, updated_at_utc)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json), updated_at_utc = VALUES(updated_at_utc)`,
      [assertString(key, 'draftKey'), JSON.stringify(payload), toMysqlUtc(new Date())],
    );
  }

  async listSchemaMigrations(): Promise<SchemaMigrationRecord[]> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM schema_migrations ORDER BY id ASC',
    );
    return rows.map((r) => ({
      id: String(r.id),
      version: String(r.version),
      name: String(r.name),
      checksum: String(r.checksum),
      status: String(r.status) as SchemaMigrationRecord['status'],
      startedAtUtc: toIsoUtc(r.started_at_utc),
      ...(r.finished_at_utc ? { finishedAtUtc: toIsoUtc(r.finished_at_utc) } : {}),
      ...(typeof r.duration_ms === 'number' ? { durationMs: r.duration_ms } : {}),
      executedBy: String(r.executed_by),
      log: parseJsonField<string[]>(r.log_json, []),
      ...(r.cursor_state ? { cursorState: String(r.cursor_state) } : {}),
      ...(typeof r.processed_count === 'number' ? { processedCount: r.processed_count } : {}),
      ...(typeof r.total_count === 'number' ? { totalCount: r.total_count } : {}),
    }));
  }

  async upsertSchemaMigration(rec: SchemaMigrationRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO schema_migrations (
        id, version, name, checksum, status, started_at_utc, finished_at_utc, duration_ms,
        executed_by, log_json, cursor_state, processed_count, total_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        version = VALUES(version), name = VALUES(name), checksum = VALUES(checksum), status = VALUES(status),
        finished_at_utc = VALUES(finished_at_utc), duration_ms = VALUES(duration_ms), executed_by = VALUES(executed_by),
        log_json = VALUES(log_json), cursor_state = VALUES(cursor_state), processed_count = VALUES(processed_count),
        total_count = VALUES(total_count)`,
      [
        rec.id,
        rec.version,
        rec.name,
        rec.checksum,
        rec.status,
        toMysqlUtc(rec.startedAtUtc),
        rec.finishedAtUtc ? toMysqlUtc(rec.finishedAtUtc) : null,
        rec.durationMs ?? null,
        rec.executedBy,
        JSON.stringify(rec.log),
        rec.cursorState ?? null,
        rec.processedCount ?? null,
        rec.totalCount ?? null,
      ],
    );
  }

  async acquireMigrationLock(lockId: string, ownerId: string, ttlMs: number): Promise<boolean> {
    const key = `${lockId}:${ownerId}`;
    if (this.advisoryLockConnections.has(key)) {
      return true;
    }
    const conn = await this.basePool.getConnection();
    try {
      const dialect = getSqlDialect('mysql');
      const [rows] = await conn.query<RowDataPacket[]>(dialect.advisoryLockSql, [`smart_time:${lockId}`, 0]);
      const rawLocked = rows[0]?.locked ?? rows[0]?.LOCKED;
      const acquired = Number(rawLocked) === 1 || rawLocked === true;
      if (!acquired) {
        conn.release();
        return false;
      }
      const now = Date.now();
      await conn
        .query(
          `INSERT INTO schema_locks (lock_id, owner_id, acquired_at_utc, expires_at_utc)
           VALUES (?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE owner_id = VALUES(owner_id), acquired_at_utc = VALUES(acquired_at_utc), expires_at_utc = VALUES(expires_at_utc)`,
          [lockId, ownerId, toMysqlUtc(now), toMysqlUtc(now + Math.max(1000, ttlMs))],
        )
        .catch(() => undefined);
      this.advisoryLockConnections.set(key, conn);
      return true;
    } catch (err) {
      conn.release();
      throw err;
    }
  }

  async releaseMigrationLock(lockId: string, ownerId: string): Promise<void> {
    const key = `${lockId}:${ownerId}`;
    const conn = this.advisoryLockConnections.get(key);
    const dialect = getSqlDialect('mysql');
    if (conn) {
      try {
        await conn.query('DELETE FROM schema_locks WHERE lock_id = ? AND owner_id = ?', [lockId, ownerId]).catch(() => undefined);
        await conn.query(dialect.advisoryUnlockSql, [`smart_time:${lockId}`]).catch(() => undefined);
      } finally {
        this.advisoryLockConnections.delete(key);
        conn.release();
      }
      return;
    }
    await this.basePool.query('DELETE FROM schema_locks WHERE lock_id = ? AND owner_id = ?', [lockId, ownerId]).catch(() => undefined);
  }

  async getSystemSchemaState(): Promise<SystemSchemaState | null> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM schema_state WHERE id = ? LIMIT 1',
      ['global'],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      schemaVersion: String(r.schema_version),
      codeVersionAtUpdate: String(r.code_version_at_update),
      lastUpdateAtUtc: toIsoUtc(r.last_update_at_utc),
      maintenanceMode: Boolean(r.maintenance_mode),
      ...(r.maintenance_reason ? { maintenanceReason: String(r.maintenance_reason) } : {}),
      ...(r.active_release_id ? { activeReleaseId: String(r.active_release_id) } : {}),
      ...(r.baseline_version ? { baselineVersion: String(r.baseline_version) } : {}),
      ...(r.baseline_checksum ? { baselineChecksum: String(r.baseline_checksum) } : {}),
      ...(r.baseline_recorded_at_utc ? { baselineRecordedAtUtc: toIsoUtc(r.baseline_recorded_at_utc) } : {}),
    };
  }

  async saveSystemSchemaState(state: SystemSchemaState): Promise<void> {
    await this.pool.query(
      `INSERT INTO schema_state (
        id, schema_version, code_version_at_update, last_update_at_utc, maintenance_mode,
        maintenance_reason, active_release_id, baseline_version, baseline_checksum, baseline_recorded_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        schema_version = VALUES(schema_version),
        code_version_at_update = VALUES(code_version_at_update),
        last_update_at_utc = VALUES(last_update_at_utc),
        maintenance_mode = VALUES(maintenance_mode),
        maintenance_reason = VALUES(maintenance_reason),
        active_release_id = VALUES(active_release_id),
        baseline_version = VALUES(baseline_version),
        baseline_checksum = VALUES(baseline_checksum),
        baseline_recorded_at_utc = VALUES(baseline_recorded_at_utc)`,
      [
        state.id || 'global',
        state.schemaVersion || BASELINE_SCHEMA_VERSION,
        state.codeVersionAtUpdate || state.schemaVersion || BASELINE_SCHEMA_VERSION,
        toMysqlUtc(state.lastUpdateAtUtc),
        state.maintenanceMode ? 1 : 0,
        state.maintenanceReason ?? null,
        state.activeReleaseId ?? null,
        state.baselineVersion ?? null,
        state.baselineChecksum ?? null,
        state.baselineRecordedAtUtc ? toMysqlUtc(state.baselineRecordedAtUtc) : null,
      ],
    );
  }

  async listSystemUpdateHistory(): Promise<SystemUpdateHistoryRecord[]> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM update_history ORDER BY started_at_utc DESC',
    );
    return rows.map((r) => ({
      id: String(r.id),
      type: String(r.type) as SystemUpdateHistoryRecord['type'],
      fromVersion: String(r.from_version),
      toVersion: String(r.to_version),
      status: String(r.status) as SystemUpdateHistoryRecord['status'],
      executedBy: String(r.executed_by),
      startedAtUtc: toIsoUtc(r.started_at_utc),
      ...(r.finished_at_utc ? { finishedAtUtc: toIsoUtc(r.finished_at_utc) } : {}),
      ...(typeof r.duration_ms === 'number' ? { durationMs: r.duration_ms } : {}),
      ...(r.pre_update_backup_id ? { preUpdateBackupId: String(r.pre_update_backup_id) } : {}),
      ...(typeof r.dry_run_affected_count === 'number' ? { dryRunAffectedCount: r.dry_run_affected_count } : {}),
      logs: parseJsonField<string[]>(r.logs_json, []),
      ...(r.notes ? { notes: String(r.notes) } : {}),
    }));
  }

  async appendSystemUpdateHistory(rec: SystemUpdateHistoryRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO update_history (
        id, type, from_version, to_version, status, executed_by, started_at_utc, finished_at_utc,
        duration_ms, pre_update_backup_id, dry_run_affected_count, logs_json, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        status = VALUES(status), finished_at_utc = VALUES(finished_at_utc), duration_ms = VALUES(duration_ms),
        logs_json = VALUES(logs_json), notes = VALUES(notes)`,
      [
        rec.id,
        rec.type,
        rec.fromVersion,
        rec.toVersion,
        rec.status,
        rec.executedBy,
        toMysqlUtc(rec.startedAtUtc),
        rec.finishedAtUtc ? toMysqlUtc(rec.finishedAtUtc) : null,
        rec.durationMs ?? null,
        rec.preUpdateBackupId ?? null,
        rec.dryRunAffectedCount ?? null,
        JSON.stringify(rec.logs),
        rec.notes ?? null,
      ],
    );
  }

  async countCollections(): Promise<Record<string, number>> {
    const tables = [
      ['companies', 'companies'],
      ['users', 'users'],
      ['refresh_tokens', 'refresh_tokens'],
      ['worksites', 'worksites'],
      ['employees', 'employees'],
      ['attendance', 'attendance_records'],
      ['audit_logs', 'audit_logs'],
      ['hello_greetings', 'hello_greetings'],
      ['schema_migrations', 'schema_migrations'],
      ['update_history', 'update_history'],
      ['document_vault_configs', 'document_vault_configs'],
      ['stored_documents', 'stored_documents'],
      ['asset_configs', 'asset_configs'],
      ['asset_categories', 'asset_categories'],
      ['project_locations', 'project_locations'],
      ['contractors', 'contractors'],
      ['assets', 'assets'],
      ['asset_custodies', 'asset_custodies'],
      ['asset_status_history', 'asset_status_history'],
      ['asset_services', 'asset_services'],
      ['asset_documents', 'asset_documents'],
      ['asset_audit_cycles', 'asset_audit_cycles'],
      ['asset_audit_entries', 'asset_audit_entries'],
      ['asset_activities', 'asset_activities'],
      ['asset_requests', 'asset_requests'],
      ['table_column_preferences', 'table_column_preferences'],
      ['attendance_appeals', 'attendance_appeals'],
      ['location_pings', 'location_pings'],
    ];
    const out: Record<string, number> = {};
    for (const [key, tbl] of tables) {
      const [rows] = await this.pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS cnt FROM ${tbl}`);
      out[key] = Number(rows[0]?.cnt || 0);
    }
    return out;
  }

  async exportAllCollections(companyIdFilter?: string): Promise<ExportedCollectionMap> {
    const companies = (await this.listCompanies()).filter((c) => !companyIdFilter || c.id === companyIdFilter);
    const [uRows] = await this.pool.query<RowDataPacket[]>(
      companyIdFilter ? 'SELECT * FROM users WHERE company_id = ?' : 'SELECT * FROM users',
      companyIdFilter ? [companyIdFilter] : [],
    );
    const [wsRows] = await this.pool.query<RowDataPacket[]>(
      companyIdFilter ? 'SELECT * FROM worksites WHERE company_id = ?' : 'SELECT * FROM worksites',
      companyIdFilter ? [companyIdFilter] : [],
    );
    const [empRows] = await this.pool.query<RowDataPacket[]>(
      companyIdFilter ? 'SELECT * FROM employees WHERE company_id = ?' : 'SELECT * FROM employees',
      companyIdFilter ? [companyIdFilter] : [],
    );
    const [attRows] = await this.pool.query<RowDataPacket[]>(
      companyIdFilter ? 'SELECT * FROM attendance_records WHERE company_id = ?' : 'SELECT * FROM attendance_records',
      companyIdFilter ? [companyIdFilter] : [],
    );
    const [auditRows] = await this.pool.query<RowDataPacket[]>(
      companyIdFilter ? 'SELECT * FROM audit_logs WHERE company_id = ?' : 'SELECT * FROM audit_logs',
      companyIdFilter ? [companyIdFilter] : [],
    );
    const [helloRows] = await this.pool.query<RowDataPacket[]>(
      companyIdFilter ? 'SELECT * FROM hello_greetings WHERE company_id = ?' : 'SELECT * FROM hello_greetings',
      companyIdFilter ? [companyIdFilter] : [],
    );
    const [vaultRows] = await this.pool.query<RowDataPacket[]>(
      companyIdFilter ? 'SELECT * FROM document_vault_configs WHERE company_id = ?' : 'SELECT * FROM document_vault_configs',
      companyIdFilter ? [companyIdFilter] : [],
    );
    const [sdocRows] = await this.pool.query<RowDataPacket[]>(
      companyIdFilter ? 'SELECT * FROM stored_documents WHERE company_id = ?' : 'SELECT * FROM stored_documents',
      companyIdFilter ? [companyIdFilter] : [],
    );
    const [tcpRows] = await this.pool.query<RowDataPacket[]>(
      companyIdFilter ? 'SELECT * FROM table_column_preferences WHERE company_id = ?' : 'SELECT * FROM table_column_preferences',
      companyIdFilter ? [companyIdFilter] : [],
    );
    const readAssetTbl = async (tbl: string): Promise<Record<string, unknown>[]> => {
      const [rows] = await this.pool.query<RowDataPacket[]>(
        companyIdFilter ? `SELECT payload_json FROM ${tbl} WHERE company_id = ?` : `SELECT payload_json FROM ${tbl}`,
        companyIdFilter ? [companyIdFilter] : [],
      );
      return rows.map((r) => parseJsonField<Record<string, unknown>>(r.payload_json, {}));
    };
    const st = companyIdFilter ? null : await this.getSystemSchemaState();
    return {
      companies: companies.map((c) => ({ ...c })),
      users: uRows.map(toUser).map((u) => ({ ...u })),
      worksites: wsRows.map(toWorkSite).map((w) => ({ ...w })),
      employees: empRows.map(toEmployee).map((e) => ({ ...e })),
      attendance: attRows.map(toAttendance).map((a) => ({ ...a })),
      audit_logs: auditRows.map(toAuditEntry).map((a) => ({ ...a })),
      hello_greetings: helloRows.map((r) => ({
        id: String(r.id),
        companyId: String(r.company_id),
        message: String(r.message),
        createdBy: String(r.created_by),
        createdAtUtc: toIsoUtc(r.created_at_utc),
      })),
      schema_migrations: companyIdFilter ? [] : (await this.listSchemaMigrations()).map((m) => ({ ...m })),
      schema_state: st ? [{ ...st }] : [],
      update_history: companyIdFilter ? [] : (await this.listSystemUpdateHistory()).map((h) => ({ ...h })),
      document_vault_configs: vaultRows.map((r) => parseJsonField<Record<string, unknown>>(r.payload_json, {})),
      stored_documents: sdocRows.map((r) => parseJsonField<Record<string, unknown>>(r.payload_json, {})),
      asset_configs: await readAssetTbl('asset_configs'),
      asset_categories: await readAssetTbl('asset_categories'),
      project_locations: await readAssetTbl('project_locations'),
      contractors: await readAssetTbl('contractors'),
      assets: await readAssetTbl('assets'),
      asset_custodies: await readAssetTbl('asset_custodies'),
      asset_status_history: await readAssetTbl('asset_status_history'),
      asset_services: await readAssetTbl('asset_services'),
      asset_documents: await readAssetTbl('asset_documents'),
      asset_audit_cycles: await readAssetTbl('asset_audit_cycles'),
      asset_audit_entries: await readAssetTbl('asset_audit_entries'),
      asset_activities: await readAssetTbl('asset_activities'),
      asset_requests: await readAssetTbl('asset_requests'),
      table_column_preferences: tcpRows.map((r) => ({
        id: String(r.id),
        companyId: String(r.company_id),
        userId: String(r.user_id),
        tableKey: String(r.table_key),
        visibleColumns: parseJsonField<string[]>(r.visible_columns_json, []),
        columnOrder: parseJsonField<string[]>(r.column_order_json, []),
        updatedAtUtc: toIsoUtc(r.updated_at_utc),
      })),
      attendance_appeals: await readAssetTbl('attendance_appeals'),
      location_pings: (
        await this.pool.query<RowDataPacket[]>(
          companyIdFilter ? 'SELECT * FROM location_pings WHERE company_id = ?' : 'SELECT * FROM location_pings',
          companyIdFilter ? [companyIdFilter] : [],
        )
      )[0].map((r) => ({
        id: String(r.id),
        companyId: String(r.company_id),
        employeeId: String(r.employee_id),
        userId: String(r.user_id),
        workSiteId: String(r.work_site_id),
        latitude: Number(r.latitude),
        longitude: Number(r.longitude),
        ...(r.accuracy_meters !== null && r.accuracy_meters !== undefined ? { accuracyMeters: Number(r.accuracy_meters) } : {}),
        ...(r.inside_zone !== null && r.inside_zone !== undefined ? { insideZone: Boolean(r.inside_zone) } : {}),
        capturedAtUtc: toIsoUtc(r.captured_at_utc),
        receivedAtUtc: toIsoUtc(r.received_at_utc),
      })),
    };
  }

  async clearCollections(opts?: { companyIdFilter?: string }): Promise<void> {
    const cid = opts?.companyIdFilter;
    const pairs: Array<[string, string]> = [
      ['location_pings', 'company_id'],
      ['attendance_appeals', 'company_id'],
      ['table_column_preferences', 'company_id'],
      ['asset_requests', 'company_id'],
      ['asset_activities', 'company_id'],
      ['asset_audit_entries', 'company_id'],
      ['asset_audit_cycles', 'company_id'],
      ['asset_documents', 'company_id'],
      ['asset_services', 'company_id'],
      ['asset_status_history', 'company_id'],
      ['asset_custodies', 'company_id'],
      ['assets', 'company_id'],
      ['contractors', 'company_id'],
      ['project_locations', 'company_id'],
      ['asset_categories', 'company_id'],
      ['asset_configs', 'company_id'],
      ['stored_documents', 'company_id'],
      ['document_vault_configs', 'company_id'],
      ['hello_greetings', 'company_id'],
      ['audit_logs', 'company_id'],
      ['attendance_records', 'company_id'],
      ['employees', 'company_id'],
      ['worksites', 'company_id'],
      ['refresh_tokens', 'company_id'],
      ['users', 'company_id'],
      ['companies', 'id'],
    ];
    for (const [tbl, col] of pairs) {
      if (cid) {
        await this.pool.query(`DELETE FROM ${tbl} WHERE ${col} = ?`, [cid]);
      } else {
        await this.pool.query(`DELETE FROM ${tbl}`);
      }
    }
    if (cid) {
      this.companyRoles.delete(cid);
      this.companyPermissionMatrices.delete(cid);
      this.companyShifts.delete(cid);
      this.shiftRoster.delete(cid);
    } else {
      this.companyRoles.clear();
      this.companyPermissionMatrices.clear();
      this.companyShifts.clear();
      this.shiftRoster.clear();
    }
  }

  async listCompanyRoles(companyId: string): Promise<CompanyRole[]> {
    const cid = assertCompanyId(companyId);
    let list = this.companyRoles.get(cid);
    if (!list) {
      list = createSeedRolesForCompany(cid);
      this.companyRoles.set(cid, list);
    }
    return list;
  }
  async getCompanyRoleById(companyId: string, roleId: string): Promise<CompanyRole | null> {
    const roles = await this.listCompanyRoles(companyId);
    return roles.find((r) => r.id === roleId) || null;
  }
  async createCompanyRole(role: CompanyRole): Promise<void> {
    const roles = await this.listCompanyRoles(role.companyId);
    roles.push(role);
  }
  async updateCompanyRole(role: CompanyRole): Promise<void> {
    const roles = await this.listCompanyRoles(role.companyId);
    const idx = roles.findIndex((r) => r.id === role.id);
    if (idx >= 0) roles[idx] = role;
    else roles.push(role);
  }
  async deleteCompanyRole(companyId: string, roleId: string): Promise<boolean> {
    const roles = await this.listCompanyRoles(companyId);
    const idx = roles.findIndex((r) => r.id === roleId);
    if (idx >= 0) {
      roles.splice(idx, 1);
      return true;
    }
    return false;
  }
  async getCompanyPermissionMatrix(companyId: string): Promise<CompanyPermissionMatrix | null> {
    const cid = assertCompanyId(companyId);
    return this.companyPermissionMatrices.get(cid) || null;
  }
  async saveCompanyPermissionMatrix(matrix: CompanyPermissionMatrix): Promise<void> {
    this.companyPermissionMatrices.set(assertCompanyId(matrix.companyId), matrix);
  }

  async listCompanyShifts(companyId: string): Promise<CompanyShift[]> {
    const cid = assertCompanyId(companyId);
    let list = this.companyShifts.get(cid);
    if (!list) {
      list = [
        {
          id: `shift-${cid}-default`,
          companyId: cid,
          code: 'DAY',
          nameEn: 'General Day Shift',
          nameAr: 'وردية العمل النهارية العامة',
          type: 'day',
          startLocal: '08:30',
          endLocal: '17:00',
          crossMidnight: false,
          graceMinutes: 10,
          overtimeAllowed: true,
          effectiveFrom: '2025-01-01',
          active: true,
          createdAtUtc: new Date().toISOString(),
        },
      ];
      this.companyShifts.set(cid, list);
    }
    return list;
  }
  async getCompanyShiftById(companyId: string, shiftId: string): Promise<CompanyShift | null> {
    const shifts = await this.listCompanyShifts(companyId);
    return shifts.find((s) => s.id === shiftId) || null;
  }
  async createCompanyShift(shift: CompanyShift): Promise<void> {
    const shifts = await this.listCompanyShifts(shift.companyId);
    shifts.push(shift);
  }
  async updateCompanyShift(shift: CompanyShift): Promise<void> {
    const shifts = await this.listCompanyShifts(shift.companyId);
    const idx = shifts.findIndex((s) => s.id === shift.id);
    if (idx >= 0) shifts[idx] = shift;
    else shifts.push(shift);
  }
  async deleteCompanyShift(companyId: string, shiftId: string): Promise<boolean> {
    const shifts = await this.listCompanyShifts(companyId);
    const idx = shifts.findIndex((s) => s.id === shiftId);
    if (idx >= 0) {
      shifts.splice(idx, 1);
      return true;
    }
    return false;
  }

  async listShiftRoster(companyId: string, monthStr?: string): Promise<ShiftRosterAssignment[]> {
    const cid = assertCompanyId(companyId);
    let list = this.shiftRoster.get(cid);
    if (!list) {
      list = [];
      this.shiftRoster.set(cid, list);
    }
    if (monthStr) {
      return list.filter((r) => r.workDateLocal.startsWith(monthStr));
    }
    return list;
  }
  async upsertShiftRoster(assignment: ShiftRosterAssignment): Promise<void> {
    const list = await this.listShiftRoster(assignment.companyId);
    const idx = list.findIndex((r) => r.employeeId === assignment.employeeId && r.workDateLocal === assignment.workDateLocal);
    if (idx >= 0) {
      list[idx] = assignment;
    } else {
      list.push(assignment);
    }
  }

  async listDocumentVaultConfigs(companyId: string): Promise<DocumentVaultConfigRecord[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM document_vault_configs WHERE company_id = ?',
      [cid],
    );
    return rows.map((r) => parseJsonField<DocumentVaultConfigRecord>(r.payload_json, {} as DocumentVaultConfigRecord));
  }

  async getDocumentVaultConfig(companyId: string, provider: VaultProvider): Promise<DocumentVaultConfigRecord | null> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM document_vault_configs WHERE company_id = ? AND provider = ? LIMIT 1',
      [cid, provider],
    );
    return rows[0] ? parseJsonField<DocumentVaultConfigRecord>(rows[0].payload_json, {} as DocumentVaultConfigRecord) : null;
  }

  async upsertDocumentVaultConfig(record: DocumentVaultConfigRecord): Promise<void> {
    const cid = assertCompanyId(record.companyId);
    await this.pool.query(
      `INSERT INTO document_vault_configs (id, company_id, provider, is_active, payload_json, updated_at_utc)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         id = VALUES(id),
         is_active = VALUES(is_active),
         payload_json = VALUES(payload_json),
         updated_at_utc = VALUES(updated_at_utc)`,
      [record.id, cid, record.provider, record.isActive ? 1 : 0, JSON.stringify(record), new Date(record.updatedAtUtc)],
    );
  }

  async deleteDocumentVaultConfig(companyId: string, provider: VaultProvider): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const [res] = await this.pool.query<RowDataPacket[]>(
      'DELETE FROM document_vault_configs WHERE company_id = ? AND provider = ?',
      [cid, provider],
    );
    const result = res as unknown as { affectedRows?: number };
    return Boolean(result?.affectedRows && result.affectedRows > 0);
  }

  async listStoredDocuments(
    companyId: string,
    filter?: { employeeId?: string; docType?: string },
  ): Promise<StoredDocumentRecord[]> {
    const cid = assertCompanyId(companyId);
    const conds = ['company_id = ?'];
    const args: unknown[] = [cid];
    if (filter?.employeeId) {
      conds.push('employee_id = ?');
      args.push(filter.employeeId);
    }
    if (filter?.docType) {
      conds.push('doc_type = ?');
      args.push(filter.docType);
    }
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT payload_json FROM stored_documents WHERE ${conds.join(' AND ')}`,
      args,
    );
    return rows.map((r) => parseJsonField<StoredDocumentRecord>(r.payload_json, {} as StoredDocumentRecord));
  }

  async getStoredDocumentById(companyId: string, docId: string): Promise<StoredDocumentRecord | null> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM stored_documents WHERE company_id = ? AND id = ? LIMIT 1',
      [cid, docId],
    );
    return rows[0] ? parseJsonField<StoredDocumentRecord>(rows[0].payload_json, {} as StoredDocumentRecord) : null;
  }

  async getStoredDocumentByLegacyFileId(companyId: string, legacyFileId: string): Promise<StoredDocumentRecord | null> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM stored_documents WHERE company_id = ? AND (legacy_file_id = ? OR id = ?) LIMIT 1',
      [cid, legacyFileId, legacyFileId],
    );
    return rows[0] ? parseJsonField<StoredDocumentRecord>(rows[0].payload_json, {} as StoredDocumentRecord) : null;
  }

  async createStoredDocument(doc: StoredDocumentRecord): Promise<void> {
    await this.updateStoredDocument(doc);
  }

  async updateStoredDocument(doc: StoredDocumentRecord): Promise<void> {
    const cid = assertCompanyId(doc.companyId);
    await this.pool.query(
      `INSERT INTO stored_documents (id, company_id, employee_id, legacy_file_id, doc_type, provider, payload_json, uploaded_at_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         provider = VALUES(provider),
         payload_json = VALUES(payload_json)`,
      [
        doc.id,
        cid,
        doc.employeeId,
        doc.legacyFileId ?? null,
        doc.docType,
        doc.provider,
        JSON.stringify(doc),
        new Date(doc.uploadedAtUtc),
      ],
    );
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
    let count = 0;
    for (const r of filtered) {
      if (collectionName === 'companies') {
        const comp = r as unknown as Company;
        const existing = await this.getCompanyById(comp.id);
        if (existing) await this.updateCompany(comp);
        else await this.createCompany(comp);
        count++;
      } else if (collectionName === 'users') {
        const u = r as unknown as User;
        const existing = await this.getUserById(u.id);
        if (!existing) await this.createUser(u);
        count++;
      } else if (collectionName === 'worksites') {
        const w = r as unknown as WorkSite;
        const existing = await this.getWorkSiteById(w.companyId, w.id);
        if (existing) await this.updateWorkSite(w);
        else await this.createWorkSite(w);
        count++;
      } else if (collectionName === 'employees') {
        const e = r as unknown as EmployeeRecord;
        const list = await this.listEmployees(e.companyId, '', '');
        if (!list.some((x) => x.id === e.id)) await this.createEmployee(e);
        else await this.updateEmployeeProfile(e.companyId, e.id, e);
        count++;
      } else if (collectionName === 'attendance') {
        const a = r as unknown as AttendanceRecord;
        const existing = await this.getAttendanceById(a.companyId, a.id);
        if (existing) await this.updateAttendance(a);
        else await this.createAttendance(a);
        count++;
      } else if (collectionName === 'schema_migrations') {
        await this.upsertSchemaMigration(r as unknown as SchemaMigrationRecord);
        count++;
      } else if (collectionName === 'schema_state') {
        await this.saveSystemSchemaState(r as unknown as SystemSchemaState);
        count++;
      } else if (collectionName === 'update_history') {
        await this.appendSystemUpdateHistory(r as unknown as SystemUpdateHistoryRecord);
        count++;
      } else if (collectionName === 'document_vault_configs') {
        await this.upsertDocumentVaultConfig(r as unknown as DocumentVaultConfigRecord);
        count++;
      } else if (collectionName === 'stored_documents') {
        await this.updateStoredDocument(r as unknown as StoredDocumentRecord);
        count++;
      } else if (collectionName === 'asset_configs') {
        await this.saveAssetConfig(r as unknown as AssetConfig);
        count++;
      } else if (collectionName === 'asset_categories') {
        await this.upsertAssetCategory(r as unknown as AssetCategory);
        count++;
      } else if (collectionName === 'project_locations') {
        await this.upsertProjectLocation(r as unknown as ProjectLocation);
        count++;
      } else if (collectionName === 'contractors') {
        await this.upsertContractor(r as unknown as Contractor);
        count++;
      } else if (collectionName === 'assets') {
        await this.upsertAsset(r as unknown as AssetRecord);
        count++;
      } else if (collectionName === 'asset_custodies') {
        await this.upsertAssetCustody(r as unknown as AssetCustodyRecord);
        count++;
      } else if (collectionName === 'asset_status_history') {
        await this.appendAssetStatusHistory(r as unknown as AssetStatusHistoryRecord);
        count++;
      } else if (collectionName === 'asset_services') {
        await this.upsertAssetService(r as unknown as AssetServiceRecord);
        count++;
      } else if (collectionName === 'asset_documents') {
        await this.upsertAssetDocument(r as unknown as AssetDocumentRecord);
        count++;
      } else if (collectionName === 'asset_audit_cycles') {
        await this.upsertAssetAuditCycle(r as unknown as AssetAuditCycle);
        count++;
      } else if (collectionName === 'asset_audit_entries') {
        await this.upsertAssetAuditEntry(r as unknown as AssetAuditEntry);
        count++;
      } else if (collectionName === 'asset_activities') {
        await this.appendAssetActivity(r as unknown as AssetActivityRecord);
        count++;
      } else if (collectionName === 'asset_requests') {
        await this.upsertAssetRequest(r as unknown as AssetRequestRecord);
        count++;
      } else if (collectionName === 'table_column_preferences') {
        await this.saveTableColumnPreference(r as unknown as TableColumnPreference);
        count++;
      } else if (collectionName === 'attendance_appeals') {
        await this.upsertAttendanceAppeal(r as unknown as AttendanceAppealRecord);
        count++;
      } else if (collectionName === 'location_pings') {
        await this.saveLocationPing(r as unknown as LocationPingRecord);
        count++;
      }
    }
    return count;
  }

  async getAssetConfig(companyId: string): Promise<AssetConfig | null> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM asset_configs WHERE company_id = ? LIMIT 1',
      [cid],
    );
    return rows[0] ? parseJsonField<AssetConfig>(rows[0].payload_json, {} as AssetConfig) : null;
  }

  async saveAssetConfig(config: AssetConfig): Promise<void> {
    const cid = assertCompanyId(config.companyId);
    await this.pool.query(
      `INSERT INTO asset_configs (company_id, payload_json, updated_at_utc) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json), updated_at_utc = VALUES(updated_at_utc)`,
      [cid, JSON.stringify(config), toMysqlUtc(config.updatedAtUtc || new Date())],
    );
  }

  async listAssetCategories(companyId: string): Promise<AssetCategory[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM asset_categories WHERE company_id = ?',
      [cid],
    );
    return rows.map((r) => parseJsonField<AssetCategory>(r.payload_json, {} as AssetCategory));
  }

  async upsertAssetCategory(cat: AssetCategory): Promise<void> {
    const cid = assertCompanyId(cat.companyId);
    await this.pool.query(
      `INSERT INTO asset_categories (id, company_id, code, payload_json) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE code = VALUES(code), payload_json = VALUES(payload_json)`,
      [cat.id, cid, cat.key, JSON.stringify(cat)],
    );
  }

  async deleteAssetCategory(companyId: string, categoryId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const [res] = await this.pool.query<mysql.ResultSetHeader>(
      'DELETE FROM asset_categories WHERE id = ? AND company_id = ?',
      [categoryId, cid],
    );
    return (res.affectedRows ?? 0) > 0;
  }

  async listProjectLocations(companyId: string, projectId?: string): Promise<ProjectLocation[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      projectId
        ? 'SELECT payload_json FROM project_locations WHERE company_id = ? AND project_id = ?'
        : 'SELECT payload_json FROM project_locations WHERE company_id = ?',
      projectId ? [cid, projectId] : [cid],
    );
    return rows.map((r) => parseJsonField<ProjectLocation>(r.payload_json, {} as ProjectLocation));
  }

  async upsertProjectLocation(loc: ProjectLocation): Promise<void> {
    const cid = assertCompanyId(loc.companyId);
    await this.pool.query(
      `INSERT INTO project_locations (id, company_id, project_id, payload_json) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE project_id = VALUES(project_id), payload_json = VALUES(payload_json)`,
      [loc.id, cid, loc.projectId, JSON.stringify(loc)],
    );
  }

  async deleteProjectLocation(companyId: string, locationId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const [res] = await this.pool.query<mysql.ResultSetHeader>(
      'DELETE FROM project_locations WHERE id = ? AND company_id = ?',
      [locationId, cid],
    );
    return (res.affectedRows ?? 0) > 0;
  }

  async listContractors(companyId: string): Promise<Contractor[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM contractors WHERE company_id = ?',
      [cid],
    );
    return rows.map((r) => parseJsonField<Contractor>(r.payload_json, {} as Contractor));
  }

  async upsertContractor(contractor: Contractor): Promise<void> {
    const cid = assertCompanyId(contractor.companyId);
    await this.pool.query(
      `INSERT INTO contractors (id, company_id, payload_json) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json)`,
      [contractor.id, cid, JSON.stringify(contractor)],
    );
  }

  async deleteContractor(companyId: string, contractorId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const [res] = await this.pool.query<mysql.ResultSetHeader>(
      'DELETE FROM contractors WHERE id = ? AND company_id = ?',
      [contractorId, cid],
    );
    return (res.affectedRows ?? 0) > 0;
  }

  async listAssets(companyId: string): Promise<AssetRecord[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM assets WHERE company_id = ?',
      [cid],
    );
    return rows.map((r) => parseJsonField<AssetRecord>(r.payload_json, {} as AssetRecord));
  }

  async getAssetById(companyId: string, assetId: string): Promise<AssetRecord | null> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM assets WHERE id = ? AND company_id = ? LIMIT 1',
      [assetId, cid],
    );
    return rows[0] ? parseJsonField<AssetRecord>(rows[0].payload_json, {} as AssetRecord) : null;
  }

  async findAssetByQrToken(qrToken: string): Promise<AssetRecord | null> {
    const tok = String(qrToken || '').trim();
    if (!tok) return null;
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM assets WHERE qr_token = ? LIMIT 1',
      [tok],
    );
    return rows[0] ? parseJsonField<AssetRecord>(rows[0].payload_json, {} as AssetRecord) : null;
  }

  async upsertAsset(asset: AssetRecord): Promise<void> {
    const cid = assertCompanyId(asset.companyId);
    await this.pool.query(
      `INSERT INTO assets (id, company_id, tag, qr_token, project_id, status, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE tag = VALUES(tag), qr_token = VALUES(qr_token), project_id = VALUES(project_id), status = VALUES(status), payload_json = VALUES(payload_json)`,
      [asset.id, cid, asset.tag, asset.qrToken ?? null, asset.projectId ?? null, asset.status, JSON.stringify(asset)],
    );
  }

  async deleteAsset(companyId: string, assetId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const [res] = await this.pool.query<mysql.ResultSetHeader>(
      'DELETE FROM assets WHERE id = ? AND company_id = ?',
      [assetId, cid],
    );
    return (res.affectedRows ?? 0) > 0;
  }

  async listAssetCustodies(companyId: string, assetId?: string): Promise<AssetCustodyRecord[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      assetId
        ? 'SELECT payload_json FROM asset_custodies WHERE company_id = ? AND asset_id = ?'
        : 'SELECT payload_json FROM asset_custodies WHERE company_id = ?',
      assetId ? [cid, assetId] : [cid],
    );
    return rows.map((r) => parseJsonField<AssetCustodyRecord>(r.payload_json, {} as AssetCustodyRecord));
  }

  async upsertAssetCustody(custody: AssetCustodyRecord): Promise<void> {
    const cid = assertCompanyId(custody.companyId);
    await this.pool.query(
      `INSERT INTO asset_custodies (id, company_id, asset_id, active, payload_json) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE active = VALUES(active), payload_json = VALUES(payload_json)`,
      [custody.id, cid, custody.assetId, custody.status === 'active' ? 1 : 0, JSON.stringify(custody)],
    );
  }

  async listAssetStatusHistory(companyId: string, assetId?: string): Promise<AssetStatusHistoryRecord[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      assetId
        ? 'SELECT payload_json FROM asset_status_history WHERE company_id = ? AND asset_id = ? ORDER BY changed_at_utc DESC'
        : 'SELECT payload_json FROM asset_status_history WHERE company_id = ? ORDER BY changed_at_utc DESC',
      assetId ? [cid, assetId] : [cid],
    );
    return rows.map((r) => parseJsonField<AssetStatusHistoryRecord>(r.payload_json, {} as AssetStatusHistoryRecord));
  }

  async appendAssetStatusHistory(rec: AssetStatusHistoryRecord): Promise<void> {
    const cid = assertCompanyId(rec.companyId);
    await this.pool.query(
      `INSERT INTO asset_status_history (id, company_id, asset_id, changed_at_utc, payload_json) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json)`,
      [rec.id, cid, rec.assetId, toMysqlUtc(rec.changedAtUtc), JSON.stringify(rec)],
    );
  }

  async listAssetServices(companyId: string, assetId?: string): Promise<AssetServiceRecord[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      assetId
        ? 'SELECT payload_json FROM asset_services WHERE company_id = ? AND asset_id = ? ORDER BY service_date DESC'
        : 'SELECT payload_json FROM asset_services WHERE company_id = ? ORDER BY service_date DESC',
      assetId ? [cid, assetId] : [cid],
    );
    return rows.map((r) => parseJsonField<AssetServiceRecord>(r.payload_json, {} as AssetServiceRecord));
  }

  async upsertAssetService(svc: AssetServiceRecord): Promise<void> {
    const cid = assertCompanyId(svc.companyId);
    await this.pool.query(
      `INSERT INTO asset_services (id, company_id, asset_id, service_date, payload_json) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE service_date = VALUES(service_date), payload_json = VALUES(payload_json)`,
      [svc.id, cid, svc.assetId, svc.serviceDate, JSON.stringify(svc)],
    );
  }

  async deleteAssetService(companyId: string, serviceId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const [res] = await this.pool.query<mysql.ResultSetHeader>(
      'DELETE FROM asset_services WHERE id = ? AND company_id = ?',
      [serviceId, cid],
    );
    return (res.affectedRows ?? 0) > 0;
  }

  async listAssetDocuments(companyId: string, assetId?: string): Promise<AssetDocumentRecord[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      assetId
        ? 'SELECT payload_json FROM asset_documents WHERE company_id = ? AND asset_id = ? ORDER BY uploaded_at_utc DESC'
        : 'SELECT payload_json FROM asset_documents WHERE company_id = ? ORDER BY uploaded_at_utc DESC',
      assetId ? [cid, assetId] : [cid],
    );
    return rows.map((r) => parseJsonField<AssetDocumentRecord>(r.payload_json, {} as AssetDocumentRecord));
  }

  async upsertAssetDocument(doc: AssetDocumentRecord): Promise<void> {
    const cid = assertCompanyId(doc.companyId);
    await this.pool.query(
      `INSERT INTO asset_documents (id, company_id, asset_id, uploaded_at_utc, payload_json) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json)`,
      [doc.id, cid, doc.assetId, toMysqlUtc(doc.uploadedAtUtc), JSON.stringify(doc)],
    );
  }

  async deleteAssetDocument(companyId: string, docId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const [res] = await this.pool.query<mysql.ResultSetHeader>(
      'DELETE FROM asset_documents WHERE id = ? AND company_id = ?',
      [docId, cid],
    );
    return (res.affectedRows ?? 0) > 0;
  }

  async listAssetAuditCycles(companyId: string): Promise<AssetAuditCycle[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM asset_audit_cycles WHERE company_id = ? ORDER BY created_at_utc DESC',
      [cid],
    );
    return rows.map((r) => parseJsonField<AssetAuditCycle>(r.payload_json, {} as AssetAuditCycle));
  }

  async upsertAssetAuditCycle(cycle: AssetAuditCycle): Promise<void> {
    const cid = assertCompanyId(cycle.companyId);
    await this.pool.query(
      `INSERT INTO asset_audit_cycles (id, company_id, status, created_at_utc, payload_json) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE status = VALUES(status), payload_json = VALUES(payload_json)`,
      [cycle.id, cid, cycle.status, toMysqlUtc(cycle.createdAtUtc), JSON.stringify(cycle)],
    );
  }

  async listAssetAuditEntries(companyId: string, cycleId?: string): Promise<AssetAuditEntry[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      cycleId
        ? 'SELECT payload_json FROM asset_audit_entries WHERE company_id = ? AND cycle_id = ?'
        : 'SELECT payload_json FROM asset_audit_entries WHERE company_id = ?',
      cycleId ? [cid, cycleId] : [cid],
    );
    return rows.map((r) => parseJsonField<AssetAuditEntry>(r.payload_json, {} as AssetAuditEntry));
  }

  async upsertAssetAuditEntry(entry: AssetAuditEntry): Promise<void> {
    const cid = assertCompanyId(entry.companyId);
    await this.pool.query(
      `INSERT INTO asset_audit_entries (id, company_id, cycle_id, asset_id, payload_json) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json)`,
      [entry.id, cid, entry.cycleId, entry.assetId, JSON.stringify(entry)],
    );
  }

  async listAssetActivities(companyId: string, assetId?: string): Promise<AssetActivityRecord[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      assetId
        ? 'SELECT payload_json FROM asset_activities WHERE company_id = ? AND asset_id = ? ORDER BY created_at_utc DESC'
        : 'SELECT payload_json FROM asset_activities WHERE company_id = ? ORDER BY created_at_utc DESC',
      assetId ? [cid, assetId] : [cid],
    );
    return rows.map((r) => parseJsonField<AssetActivityRecord>(r.payload_json, {} as AssetActivityRecord));
  }

  async appendAssetActivity(act: AssetActivityRecord): Promise<void> {
    const cid = assertCompanyId(act.companyId);
    await this.pool.query(
      `INSERT INTO asset_activities (id, company_id, asset_id, created_at_utc, payload_json) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json)`,
      [act.id, cid, act.assetId ?? null, toMysqlUtc(act.createdAtUtc), JSON.stringify(act)],
    );
  }

  async listAssetRequests(companyId: string): Promise<AssetRequestRecord[]> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM asset_requests WHERE company_id = ? ORDER BY created_at_utc DESC',
      [cid],
    );
    return rows.map((r) => parseJsonField<AssetRequestRecord>(r.payload_json, {} as AssetRequestRecord));
  }

  async upsertAssetRequest(req: AssetRequestRecord): Promise<void> {
    const cid = assertCompanyId(req.companyId);
    await this.pool.query(
      `INSERT INTO asset_requests (id, company_id, requester_employee_id, created_at_utc, payload_json) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json)`,
      [req.id, cid, req.requesterUserId, toMysqlUtc(req.createdAtUtc), JSON.stringify(req)],
    );
  }

  async getTableColumnPreference(
    companyId: string,
    userId: string,
    tableKey: string,
  ): Promise<TableColumnPreference | null> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT * FROM table_column_preferences WHERE company_id = ? AND user_id = ? AND table_key = ? LIMIT 1',
      [cid, assertString(userId, 'userId'), assertString(tableKey, 'tableKey')],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      companyId: String(r.company_id),
      userId: String(r.user_id),
      tableKey: String(r.table_key),
      visibleColumns: parseJsonField<string[]>(r.visible_columns_json, []),
      columnOrder: parseJsonField<string[]>(r.column_order_json, []),
      updatedAtUtc: toIsoUtc(r.updated_at_utc),
    };
  }

  async saveTableColumnPreference(pref: TableColumnPreference): Promise<void> {
    const cid = assertCompanyId(pref.companyId);
    await this.pool.query(
      `INSERT INTO table_column_preferences (id, company_id, user_id, table_key, visible_columns_json, column_order_json, updated_at_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         visible_columns_json = VALUES(visible_columns_json),
         column_order_json = VALUES(column_order_json),
         updated_at_utc = VALUES(updated_at_utc)`,
      [
        pref.id,
        cid,
        pref.userId,
        pref.tableKey,
        JSON.stringify(pref.visibleColumns || []),
        JSON.stringify(pref.columnOrder || []),
        toMysqlUtc(pref.updatedAtUtc || new Date()),
      ],
    );
  }

  async deleteTableColumnPreference(companyId: string, userId: string, tableKey: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const [res] = await this.pool.query<mysql.ResultSetHeader>(
      'DELETE FROM table_column_preferences WHERE company_id = ? AND user_id = ? AND table_key = ?',
      [cid, assertString(userId, 'userId'), assertString(tableKey, 'tableKey')],
    );
    return (res.affectedRows ?? 0) > 0;
  }

  async listAttendanceAppeals(
    companyId: string,
    filter?: { employeeId?: string; status?: AttendanceAppealStatus },
  ): Promise<AttendanceAppealRecord[]> {
    const cid = assertCompanyId(companyId);
    const conds = ['company_id = ?'];
    const args: unknown[] = [cid];
    if (filter?.employeeId) {
      conds.push('employee_id = ?');
      args.push(filter.employeeId);
    }
    if (filter?.status) {
      conds.push('status = ?');
      args.push(filter.status);
    }
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT payload_json FROM attendance_appeals WHERE ${conds.join(' AND ')} ORDER BY created_at_utc DESC`,
      args,
    );
    return rows.map((r) => parseJsonField<AttendanceAppealRecord>(r.payload_json, {} as AttendanceAppealRecord));
  }

  async getAttendanceAppealById(companyId: string, appealId: string): Promise<AttendanceAppealRecord | null> {
    const cid = assertCompanyId(companyId);
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT payload_json FROM attendance_appeals WHERE company_id = ? AND id = ? LIMIT 1',
      [cid, assertString(appealId, 'appealId')],
    );
    return rows[0] ? parseJsonField<AttendanceAppealRecord>(rows[0].payload_json, {} as AttendanceAppealRecord) : null;
  }

  async upsertAttendanceAppeal(appeal: AttendanceAppealRecord): Promise<void> {
    const cid = assertCompanyId(appeal.companyId);
    await this.pool.query(
      `INSERT INTO attendance_appeals (id, company_id, employee_id, work_date_local, status, payload_json, created_at_utc, updated_at_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         status = VALUES(status),
         payload_json = VALUES(payload_json),
         updated_at_utc = VALUES(updated_at_utc)`,
      [
        appeal.id,
        cid,
        appeal.employeeId,
        appeal.workDateLocal,
        appeal.status,
        JSON.stringify(appeal),
        toMysqlUtc(appeal.createdAtUtc),
        toMysqlUtc(appeal.updatedAtUtc || appeal.createdAtUtc),
      ],
    );
  }

  async saveLocationPing(ping: LocationPingRecord): Promise<void> {
    const cid = assertCompanyId(ping.companyId);
    await this.pool.query(
      `INSERT INTO location_pings (
        id, company_id, employee_id, user_id, work_site_id, latitude, longitude,
        accuracy_meters, inside_zone, captured_at_utc, received_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        latitude = VALUES(latitude),
        longitude = VALUES(longitude)`,
      [
        ping.id,
        cid,
        ping.employeeId,
        ping.userId,
        ping.workSiteId,
        ping.latitude,
        ping.longitude,
        ping.accuracyMeters ?? null,
        ping.insideZone === undefined ? null : ping.insideZone ? 1 : 0,
        toMysqlUtc(ping.capturedAtUtc),
        toMysqlUtc(ping.receivedAtUtc),
      ],
    );
  }

  async listLocationPings(
    companyId: string,
    opts?: { employeeId?: string; sinceUtc?: string; limit?: number },
  ): Promise<LocationPingRecord[]> {
    const cid = assertCompanyId(companyId);
    const conds = ['company_id = ?'];
    const args: unknown[] = [cid];
    if (opts?.employeeId) {
      conds.push('(employee_id = ? OR user_id = ?)');
      args.push(opts.employeeId, opts.employeeId);
    }
    if (opts?.sinceUtc) {
      conds.push('captured_at_utc >= ?');
      args.push(toMysqlUtc(opts.sinceUtc));
    }
    const limitSql = opts?.limit && opts.limit > 0 ? ` LIMIT ${Math.min(5000, Math.floor(opts.limit))}` : '';
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT * FROM location_pings WHERE ${conds.join(' AND ')} ORDER BY captured_at_utc DESC${limitSql}`,
      args,
    );
    return rows.map((r) => ({
      id: String(r.id),
      companyId: String(r.company_id),
      employeeId: String(r.employee_id),
      userId: String(r.user_id),
      workSiteId: String(r.work_site_id),
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      ...(r.accuracy_meters !== null && r.accuracy_meters !== undefined ? { accuracyMeters: Number(r.accuracy_meters) } : {}),
      ...(r.inside_zone !== null && r.inside_zone !== undefined ? { insideZone: Boolean(r.inside_zone) } : {}),
      capturedAtUtc: toIsoUtc(r.captured_at_utc),
      receivedAtUtc: toIsoUtc(r.received_at_utc),
    }));
  }

  async purgeLocationPingsBefore(companyId: string, cutoffUtc: string): Promise<number> {
    const cid = assertCompanyId(companyId);
    const [res] = await this.pool.query<mysql.ResultSetHeader>(
      'DELETE FROM location_pings WHERE company_id = ? AND captured_at_utc < ?',
      [cid, toMysqlUtc(cutoffUtc)],
    );
    return res.affectedRows ?? 0;
  }
}

function toUser(r: RowDataPacket): User {
  const pref = r.theme_preference === 'light' || r.theme_preference === 'dark' ? r.theme_preference : 'system';
  const lang = r.language_preference === 'ar' ? 'ar' : r.language_preference === 'en' ? 'en' : undefined;
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    email: String(r.email),
    ...(r.employee_code ? { employeeCode: String(r.employee_code) } : {}),
    fullName: String(r.full_name),
    passwordHash: String(r.password_hash),
    role: String(r.role) as Role,
    active: Boolean(r.active),
    themePreference: pref,
    ...(lang ? { languagePreference: lang } : {}),
    createdAtUtc: toIsoUtc(r.created_at_utc),
  };
}

function toCompany(r: RowDataPacket): Company {
  const defaults = defaultCompanyPolicies();
  const rawShift = parseJsonField<Partial<ShiftConfig>>(r.default_shift_json, defaults.defaultShift);
  const rawPolicy = parseJsonField<Partial<SignInPolicy>>(r.sign_in_policy_json, defaults.signInPolicy);
  const rawEmail = parseJsonField<Partial<EmailSettings>>(r.email_settings_json, defaults.emailSettings);
  const rawProfile = parseJsonField<Record<string, unknown>>(r.profile_json, {});
  const id = String(r.id);
  const logoFileId = typeof rawProfile.logoFileId === 'string' && rawProfile.logoFileId ? rawProfile.logoFileId : undefined;
  const logoVersion = typeof rawProfile.logoVersion === 'number' ? rawProfile.logoVersion : undefined;
  const logoDataUrl = typeof r.logo_data_url === 'string' && r.logo_data_url ? r.logo_data_url : undefined;

  return {
    id,
    name: String(r.name),
    ...(typeof rawProfile.nameAr === 'string' && rawProfile.nameAr ? { nameAr: rawProfile.nameAr } : {}),
    slug: String(r.slug),
    ...(typeof r.code === 'string' && r.code ? { code: normalizeCompanyCode(r.code) } : {}),
    appName: typeof rawProfile.appName === 'string' && rawProfile.appName ? rawProfile.appName : DEFAULT_APP_NAME,
    workSiteLabel:
      typeof rawProfile.workSiteLabel === 'string' && rawProfile.workSiteLabel
        ? rawProfile.workSiteLabel
        : DEFAULT_WORK_SITE_LABEL,
    isDemo: Boolean(rawProfile.isDemo),
    dedicatedDbConfigured: Boolean(rawProfile.dedicatedDbConfigured),
    ...(typeof rawProfile.dedicatedDbConfigRef === 'string' && rawProfile.dedicatedDbConfigRef
      ? { dedicatedDbConfigRef: rawProfile.dedicatedDbConfigRef }
      : {}),
    ...(typeof rawProfile.registrationNumber === 'string' && rawProfile.registrationNumber
      ? { registrationNumber: rawProfile.registrationNumber }
      : {}),
    ...(typeof rawProfile.address === 'string' && rawProfile.address ? { address: rawProfile.address } : {}),
    ...(typeof rawProfile.contactEmail === 'string' && rawProfile.contactEmail
      ? { contactEmail: rawProfile.contactEmail }
      : {}),
    ...(typeof rawProfile.contactPhone === 'string' && rawProfile.contactPhone
      ? { contactPhone: rawProfile.contactPhone }
      : {}),
    ...(logoDataUrl ? { logoDataUrl } : {}),
    ...(logoFileId ? { logoFileId } : {}),
    ...(typeof logoVersion === 'number' ? { logoVersion } : {}),
    ...(logoFileId
      ? { logoUrl: `/api/v1/companies/${encodeURIComponent(id)}/logo?v=${logoVersion || 1}` }
      : logoDataUrl
        ? { logoUrl: logoDataUrl }
        : {}),
    defaultTimezone: String(r.default_timezone),
    defaultLanguage: r.default_language === 'ar' ? 'ar' : 'en',
    weekendDays: parseJsonField<string[]>(r.weekend_days_json, ['FRI', 'SAT']),
    retentionDays: Number(r.retention_days) || 365,
    enabledModules: parseJsonField<string[]>(r.enabled_modules_json, []),
    departments: parseJsonField<string[]>(r.departments_json, defaults.departments),
    defaultShift: {
      startLocal: String(rawShift.startLocal || defaults.defaultShift.startLocal),
      endLocal: String(rawShift.endLocal || defaults.defaultShift.endLocal),
      graceMinutes: Number(rawShift.graceMinutes ?? defaults.defaultShift.graceMinutes),
    },
    signInPolicy: {
      allowEmail: rawPolicy.allowEmail !== false,
      allowEmployeeId: rawPolicy.allowEmployeeId !== false,
      minPasswordLength: Number(rawPolicy.minPasswordLength || defaults.signInPolicy.minPasswordLength),
      requireUppercase: rawPolicy.requireUppercase !== false,
      requireNumber: rawPolicy.requireNumber !== false,
      sessionTimeoutMinutes: Number(rawPolicy.sessionTimeoutMinutes || defaults.signInPolicy.sessionTimeoutMinutes),
      ssoStatus: 'coming_soon',
    },
    emailSettings: {
      enabled: Boolean(rawEmail.enabled),
      provider: String(rawEmail.provider || 'smtp'),
      host: String(rawEmail.host || ''),
      port: Number(rawEmail.port || 587),
      username: String(rawEmail.username || ''),
      fromEmail: String(rawEmail.fromEmail || ''),
      useTls: rawEmail.useTls !== false,
      hasPassword: Boolean(rawEmail.hasPassword),
    },
    photoSettings:
      rawProfile.photoSettings && typeof rawProfile.photoSettings === 'object'
        ? { ...defaults.photoSettings!, ...(rawProfile.photoSettings as Partial<Company['photoSettings']>) }
        : defaults.photoSettings,
    attendanceWorkflow:
      rawProfile.attendanceWorkflow && typeof rawProfile.attendanceWorkflow === 'object'
        ? {
            ...defaults.attendanceWorkflow!,
            ...(rawProfile.attendanceWorkflow as Partial<Company['attendanceWorkflow']>),
          }
        : defaults.attendanceWorkflow,
    featureFlags: defaultFeatureFlagsMap(
      rawProfile.featureFlags && typeof rawProfile.featureFlags === 'object'
        ? (rawProfile.featureFlags as Record<string, boolean>)
        : undefined,
    ),
    hideSoonBadges: Boolean(rawProfile.hideSoonBadges),
    ...(rawProfile.allowFutureBulkAttendance !== undefined
      ? { allowFutureBulkAttendance: Boolean(rawProfile.allowFutureBulkAttendance) }
      : {}),
    allowEmulatorPunches:
      rawProfile.allowEmulatorPunches !== undefined ? Boolean(rawProfile.allowEmulatorPunches) : Boolean(rawProfile.isDemo),
    earlyCheckoutReasonMode:
      rawProfile.earlyCheckoutReasonMode === 'always' || rawProfile.earlyCheckoutReasonMode === 'early_only'
        ? rawProfile.earlyCheckoutReasonMode
        : 'never',
    appealMaxDaysBack:
      typeof rawProfile.appealMaxDaysBack === 'number' && Number.isFinite(rawProfile.appealMaxDaysBack) && rawProfile.appealMaxDaysBack >= 1
        ? Math.min(90, Math.round(rawProfile.appealMaxDaysBack))
        : 7,
    appealTwoStageApproval: Boolean(rawProfile.appealTwoStageApproval),
    allowedPunchSources:
      Array.isArray(rawProfile.allowedPunchSources) && rawProfile.allowedPunchSources.length > 0
        ? (rawProfile.allowedPunchSources as PunchChannel[])
        : ['web', 'mobile', 'qr'],
    locationTrackingEnabled: rawProfile.locationTrackingEnabled !== false,
    ...(typeof rawProfile.menuVersion === 'string' && rawProfile.menuVersion ? { menuVersion: rawProfile.menuVersion } : {}),
    createdAtUtc: toIsoUtc(r.created_at_utc),
    updatedAtUtc: toIsoUtc(r.updated_at_utc),
  };
}

function toWorkSite(r: RowDataPacket): WorkSite {
  const weekendOverride = parseJsonField<string[] | undefined>(r.weekend_days_override_json, undefined);
  const allowedNetworkCidrs = parseJsonField<string[] | undefined>(r.allowed_network_cidrs_json, undefined);
  const allowedPunchSources = parseJsonField<PunchChannel[] | undefined>(r.allowed_punch_sources_json, undefined);
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    ...(r.code ? { code: String(r.code) } : {}),
    name: String(r.name),
    ...(r.name_ar ? { nameAr: String(r.name_ar) } : {}),
    ...(r.address ? { address: String(r.address) } : {}),
    ...(r.department ? { department: String(r.department) } : {}),
    siteType: r.site_type === 'remote_area' ? 'remote_area' : 'office',
    timezone: String(r.timezone),
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    radiusMeters: Number(r.radius_meters),
    verificationMode: (['geofence', 'remote_reason', 'supervisor_approval'].includes(String(r.verification_mode))
      ? String(r.verification_mode)
      : 'geofence') as WorkSite['verificationMode'],
    ...(r.web_punch_policy ? { webPunchPolicy: String(r.web_punch_policy) as WorkSite['webPunchPolicy'] } : {}),
    ...(Array.isArray(allowedNetworkCidrs) ? { allowedNetworkCidrs } : {}),
    ...(Array.isArray(allowedPunchSources) ? { allowedPunchSources } : {}),
    ...(r.qr_secret ? { qrSecret: String(r.qr_secret) } : {}),
    ...(r.qr_updated_at_utc ? { qrUpdatedAtUtc: toIsoUtc(r.qr_updated_at_utc) } : {}),
    ...(r.default_shift_id ? { defaultShiftId: String(r.default_shift_id) } : {}),
    shiftStartLocal: String(r.shift_start_local),
    shiftEndLocal: String(r.shift_end_local),
    ...(Array.isArray(weekendOverride) && weekendOverride.length > 0 ? { weekendDaysOverride: weekendOverride } : {}),
    ...(r.manager_id ? { managerId: String(r.manager_id) } : {}),
    ...(r.manager_name ? { managerName: String(r.manager_name) } : {}),
    ...(r.contact_phone ? { contactPhone: String(r.contact_phone) } : {}),
    ...(r.notes ? { notes: String(r.notes) } : {}),
    active: Boolean(r.active),
    createdAtUtc: toIsoUtc(r.created_at_utc),
    ...(r.updated_at_utc ? { updatedAtUtc: toIsoUtc(r.updated_at_utc) } : {}),
  };
}

function extractEmployeeProfileMeta(emp: Partial<EmployeeRecord>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const keys = [
    'designation',
    'dob',
    'nationality',
    'gender',
    'address',
    'secondaryPhone',
    'emergencyContactName',
    'emergencyContactPhone',
    'emergencyContactRelation',
    'profileSubmissionStatus',
    'profileReviewComment',
    'profileUpdatedAtUtc',
    'originalPhotoFileId',
    'processedPhotoFileId',
    'pendingPhotoFileId',
    'photoStatus',
    'photoReviewComment',
    'photoConsentAcceptedAtUtc',
    'photoUpdatedAtUtc',
    'photoChinCropRatio',
    'photoProcessorName',
    'managerId',
    'joiningDate',
    'shiftId',
    'geofenceZoneId',
  ] as const;
  for (const k of keys) {
    if (emp[k] !== undefined && emp[k] !== null && emp[k] !== '') {
      out[k] = emp[k];
    }
  }
  return out;
}

function toEmployee(r: RowDataPacket): EmployeeRecord {
  const assignedProjectIds = parseJsonField<string[] | undefined>(r.assigned_project_ids_json, undefined);
  const rawProfile = parseJsonField<Record<string, unknown>>(r.profile_json, {});
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    userId: String(r.user_id),
    ...(r.employee_code ? { employeeCode: String(r.employee_code) } : {}),
    fullName: String(r.full_name),
    ...(r.full_name_ar ? { fullNameAr: String(r.full_name_ar) } : {}),
    email: String(r.email),
    role: String(r.role) as Role,
    ...(Array.isArray(assignedProjectIds) ? { assignedProjectIds } : {}),
    department: String(r.department),
    ...(r.job_title ? { jobTitle: String(r.job_title) } : {}),
    ...(typeof rawProfile.designation === 'string' ? { designation: rawProfile.designation } : {}),
    ...(typeof rawProfile.dob === 'string' ? { dob: rawProfile.dob } : {}),
    ...(typeof rawProfile.nationality === 'string' ? { nationality: rawProfile.nationality } : {}),
    ...(typeof rawProfile.gender === 'string' ? { gender: rawProfile.gender } : {}),
    ...(typeof rawProfile.address === 'string' ? { address: rawProfile.address } : {}),
    ...(typeof rawProfile.secondaryPhone === 'string' ? { secondaryPhone: rawProfile.secondaryPhone } : {}),
    ...(typeof rawProfile.emergencyContactName === 'string' ? { emergencyContactName: rawProfile.emergencyContactName } : {}),
    ...(typeof rawProfile.emergencyContactPhone === 'string' ? { emergencyContactPhone: rawProfile.emergencyContactPhone } : {}),
    ...(typeof rawProfile.emergencyContactRelation === 'string' ? { emergencyContactRelation: rawProfile.emergencyContactRelation } : {}),
    ...(typeof rawProfile.profileSubmissionStatus === 'string'
      ? { profileSubmissionStatus: rawProfile.profileSubmissionStatus as EmployeeRecord['profileSubmissionStatus'] }
      : {}),
    ...(typeof rawProfile.profileReviewComment === 'string' ? { profileReviewComment: rawProfile.profileReviewComment } : {}),
    ...(typeof rawProfile.profileUpdatedAtUtc === 'string' ? { profileUpdatedAtUtc: rawProfile.profileUpdatedAtUtc } : {}),
    ...(r.photo_file_id ? { photoFileId: String(r.photo_file_id) } : {}),
    ...(typeof rawProfile.originalPhotoFileId === 'string' ? { originalPhotoFileId: rawProfile.originalPhotoFileId } : {}),
    ...(typeof rawProfile.processedPhotoFileId === 'string' ? { processedPhotoFileId: rawProfile.processedPhotoFileId } : {}),
    ...(typeof rawProfile.pendingPhotoFileId === 'string' ? { pendingPhotoFileId: rawProfile.pendingPhotoFileId } : {}),
    ...(typeof rawProfile.photoStatus === 'string' ? { photoStatus: rawProfile.photoStatus as EmployeeRecord['photoStatus'] } : {}),
    ...(typeof rawProfile.photoReviewComment === 'string' ? { photoReviewComment: rawProfile.photoReviewComment } : {}),
    ...(typeof rawProfile.photoConsentAcceptedAtUtc === 'string'
      ? { photoConsentAcceptedAtUtc: rawProfile.photoConsentAcceptedAtUtc }
      : {}),
    ...(typeof rawProfile.photoUpdatedAtUtc === 'string' ? { photoUpdatedAtUtc: rawProfile.photoUpdatedAtUtc } : {}),
    ...(typeof rawProfile.photoChinCropRatio === 'number' ? { photoChinCropRatio: rawProfile.photoChinCropRatio } : {}),
    ...(typeof rawProfile.photoProcessorName === 'string' ? { photoProcessorName: rawProfile.photoProcessorName } : {}),
    workSiteId: String(r.work_site_id),
    ...(r.employee_type === 'Contractor' ? { employeeType: 'Contractor' } : r.employee_type === 'TDC' ? { employeeType: 'TDC' } : {}),
    ...(r.contractor_id ? { contractorId: String(r.contractor_id) } : {}),
    ...(typeof rawProfile.managerId === 'string' ? { managerId: rawProfile.managerId } : {}),
    ...(typeof rawProfile.joiningDate === 'string' ? { joiningDate: rawProfile.joiningDate } : {}),
    ...(typeof rawProfile.shiftId === 'string' ? { shiftId: rawProfile.shiftId } : {}),
    ...(typeof rawProfile.geofenceZoneId === 'string' ? { geofenceZoneId: rawProfile.geofenceZoneId } : {}),
    nationalIdEncrypted: String(r.national_id_encrypted),
    nationalIdHash: String(r.national_id_hash),
    nationalIdMasked: String(r.national_id_masked),
    mobileEncrypted: String(r.mobile_encrypted),
    mobileHash: String(r.mobile_hash),
    mobileMasked: String(r.mobile_masked),
    consentRecordedAtUtc: toIsoUtc(r.consent_recorded_at_utc),
    consentVersion: String(r.consent_version),
    retentionUntilUtc: toIsoUtc(r.retention_until_utc),
    active: Boolean(r.active),
    createdAtUtc: toIsoUtc(r.created_at_utc),
  };
}

function extractAttendanceMeta(rec: AttendanceRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const keys = [
    'source',
    'sourceLabel',
    'isEmulator',
    'workDateLocal',
    'bulkStatus',
    'bulkBatchId',
    'bulkActorUserId',
    'bulkActorName',
    'bulkSavedAtUtc',
    'idempotencyKey',
    'supersededAtUtc',
    'supersededById',
    'supersededByUserId',
    'fieldActivityId',
    'fieldActivityCategory',
    'fieldActivityStatus',
    'earlyCheckoutReason',
    'appealId',
    'checkInLatitude',
    'checkInLongitude',
    'checkInAccuracyMeters',
    'checkOutLatitude',
    'checkOutLongitude',
    'checkOutAccuracyMeters',
    'checkOutDistanceMeters',
    'checkOutInsideZone',
  ] as const;
  for (const k of keys) {
    if (rec[k] !== undefined && rec[k] !== null) {
      out[k] = rec[k];
    }
  }
  return out;
}

function toAttendance(r: RowDataPacket): AttendanceRecord {
  const checkedZoneSnapshot = parseJsonField<CheckedZoneSnapshot | undefined>(r.checked_zone_snapshot_json, undefined);
  const meta = parseJsonField<Record<string, unknown>>(r.meta_json, {});
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    employeeId: String(r.employee_id),
    employeeName: String(r.employee_name),
    workSiteId: String(r.work_site_id),
    workSiteName: String(r.work_site_name),
    siteTimezone: String(r.site_timezone),
    checkInUtc: toIsoUtc(r.check_in_utc),
    checkOutUtc: toOptionalIsoUtc(r.check_out_utc),
    mode: r.mode === 'remote_no_biometric' ? 'remote_no_biometric' : 'office_geofence',
    status: String(r.status) as AttendanceRecord['status'],
    approvalStatus: String(r.approval_status) as AttendanceRecord['approvalStatus'],
    distanceMeters: r.distance_meters === null || r.distance_meters === undefined ? null : Number(r.distance_meters),
    ...(r.checked_zone_id ? { checkedZoneId: String(r.checked_zone_id) } : {}),
    ...(r.checked_zone_name ? { checkedZoneName: String(r.checked_zone_name) } : {}),
    ...(checkedZoneSnapshot ? { checkedZoneSnapshot } : {}),
    remoteNote: String(r.remote_note ?? ''),
    workedMinutes: Number(r.worked_minutes) || 0,
    ...(typeof meta.source === 'string' ? { source: meta.source as AttendanceRecord['source'] } : {}),
    ...(typeof meta.sourceLabel === 'string' ? { sourceLabel: meta.sourceLabel } : {}),
    ...(typeof meta.isEmulator === 'boolean' ? { isEmulator: meta.isEmulator } : {}),
    ...(typeof meta.workDateLocal === 'string' ? { workDateLocal: meta.workDateLocal } : {}),
    ...(typeof meta.bulkStatus === 'string' ? { bulkStatus: meta.bulkStatus as AttendanceRecord['bulkStatus'] } : {}),
    ...(typeof meta.bulkBatchId === 'string' ? { bulkBatchId: meta.bulkBatchId } : {}),
    ...(typeof meta.bulkActorUserId === 'string' ? { bulkActorUserId: meta.bulkActorUserId } : {}),
    ...(typeof meta.bulkActorName === 'string' ? { bulkActorName: meta.bulkActorName } : {}),
    ...(typeof meta.bulkSavedAtUtc === 'string' ? { bulkSavedAtUtc: meta.bulkSavedAtUtc } : {}),
    ...(typeof meta.idempotencyKey === 'string' ? { idempotencyKey: meta.idempotencyKey } : {}),
    ...(typeof meta.supersededAtUtc === 'string' ? { supersededAtUtc: meta.supersededAtUtc } : {}),
    ...(typeof meta.supersededById === 'string' ? { supersededById: meta.supersededById } : {}),
    ...(typeof meta.supersededByUserId === 'string' ? { supersededByUserId: meta.supersededByUserId } : {}),
    ...(typeof meta.fieldActivityId === 'string' ? { fieldActivityId: meta.fieldActivityId } : {}),
    ...(typeof meta.fieldActivityCategory === 'string'
      ? { fieldActivityCategory: meta.fieldActivityCategory as AttendanceRecord['fieldActivityCategory'] }
      : {}),
    ...(typeof meta.fieldActivityStatus === 'string'
      ? { fieldActivityStatus: meta.fieldActivityStatus as AttendanceRecord['fieldActivityStatus'] }
      : {}),
    ...(typeof meta.earlyCheckoutReason === 'string' ? { earlyCheckoutReason: meta.earlyCheckoutReason } : {}),
    ...(typeof meta.appealId === 'string' ? { appealId: meta.appealId } : {}),
    ...(typeof meta.checkInLatitude === 'number' ? { checkInLatitude: meta.checkInLatitude } : {}),
    ...(typeof meta.checkInLongitude === 'number' ? { checkInLongitude: meta.checkInLongitude } : {}),
    ...(typeof meta.checkInAccuracyMeters === 'number' ? { checkInAccuracyMeters: meta.checkInAccuracyMeters } : {}),
    ...(typeof meta.checkOutLatitude === 'number' ? { checkOutLatitude: meta.checkOutLatitude } : {}),
    ...(typeof meta.checkOutLongitude === 'number' ? { checkOutLongitude: meta.checkOutLongitude } : {}),
    ...(typeof meta.checkOutAccuracyMeters === 'number' ? { checkOutAccuracyMeters: meta.checkOutAccuracyMeters } : {}),
    ...(meta.checkOutDistanceMeters !== undefined ? { checkOutDistanceMeters: meta.checkOutDistanceMeters as number | null } : {}),
    ...(typeof meta.checkOutInsideZone === 'boolean' ? { checkOutInsideZone: meta.checkOutInsideZone } : {}),
    ...(r.reviewed_by ? { reviewedBy: String(r.reviewed_by) } : {}),
    ...(r.reviewed_at_utc ? { reviewedAtUtc: toIsoUtc(r.reviewed_at_utc) } : {}),
  };
}

function toAuditEntry(r: RowDataPacket): AuditEntry {
  const before = parseJsonField<Record<string, unknown> | undefined>(r.before_json, undefined);
  const after = parseJsonField<Record<string, unknown> | undefined>(r.after_json, undefined);
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    actorUserId: String(r.actor_user_id),
    actorRole: String(r.actor_role),
    action: String(r.action),
    targetType: String(r.target_type),
    targetId: String(r.target_id),
    summary: String(r.summary),
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
    ...(r.reason ? { reason: String(r.reason) } : {}),
    occurredAtUtc: toIsoUtc(r.occurred_at_utc),
  };
}
