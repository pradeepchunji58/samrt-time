import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { FieldCipher } from './crypto.ts';
import type { ConnectionFailureType, ConnectionTestStep } from './modules/cache.ts';
import {
  composePublicAppUrl,
  getBasePrefix,
  normalizeBasePath,
} from '../shared/base-path.ts';

export type DbAdapterKind = 'memory' | 'duckdb' | 'mongo' | 'mysql' | 'postgres';

export type ConnectionItemKey = 'duckdb' | 'mongo' | 'postgres' | 'mysql' | 'memory' | 'redis' | 'google_sheets';

export type ConnectionHealthState = 'connected' | 'degraded' | 'not_configured' | 'error';

export interface ConnectionTestTelemetry {
  status: ConnectionHealthState;
  latencyMs?: number | null;
  testedAtUtc?: string;
  message?: string;
  errorType?: ConnectionFailureType;
  advice?: string;
  serverVersion?: string;
  steps?: ConnectionTestStep[];
}

export interface ItemCheckHistoryEntry {
  checkedAtUtc: string;
  status: ConnectionHealthState;
  latencyMs: number | null;
  message: string;
  errorType?: ConnectionFailureType;
  source: 'manual' | 'background' | 'switch';
  serverVersion?: string;
}

export const DEFAULT_PUBLIC_APP_URL = 'https://tdc-work.ai.studio';

export function getConfiguredBasePath(): string {
  return normalizeBasePath(process.env.BASE_PATH);
}

export function getConfiguredBasePrefix(): string {
  return getBasePrefix(getConfiguredBasePath());
}

export function composeRoutePublicUrl(
  basePublicUrl: string,
  routePath: string,
  basePath = getConfiguredBasePath(),
): string {
  const composedBase = composePublicAppUrl(basePublicUrl, basePath) || basePublicUrl.replace(/\/+$/, '');
  const cleanRoute = String(routePath || '/').trim();
  if (!cleanRoute || cleanRoute === '/') {
    return `${composedBase}/`;
  }
  const suffix = cleanRoute.startsWith('/') ? cleanRoute : `/${cleanRoute}`;
  return `${composedBase}${suffix}`;
}

export interface MobilePackageInfo {
  releaseId?: string;
  version: string;
  buildNumber: number;
  zipFileName: string;
  apkFileName: string;
  apkIncluded: boolean;
  sha256: string;
  sizeBytes: number;
  publicAppUrl: string;
  minimumAndroidVersion: string;
  minimumAppVersion: string;
  builtAtUtc: string;
  releaseDateUtc?: string;
  downloadCount?: number;
  storageProvider?: 'builtin' | 'r2' | 'google_drive' | 'onedrive';
  storageKey?: string;
  source?: 'vault' | 'public_downloads';
}

export interface StoredServerConfig {
  setupLocked: boolean;
  dbAdapter: DbAdapterKind;
  previousDbAdapter?: DbAdapterKind;
  mongoDb: string;
  mongoUriEncrypted?: string;
  mysqlHost?: string;
  mysqlPort?: number;
  mysqlDatabase?: string;
  mysqlUser?: string;
  mysqlPasswordEncrypted?: string;
  mysqlTls?: boolean;
  postgresHost?: string;
  postgresPort?: number;
  postgresDatabase?: string;
  postgresUser?: string;
  postgresPasswordEncrypted?: string;
  postgresUriEncrypted?: string;
  postgresDirectUriEncrypted?: string;
  postgresTls?: boolean;
  postgresAllowSelfSigned?: boolean;
  postgresMaxConnections?: number;
  duckdbMode?: 'memory' | 'file';
  duckdbPath?: string;
  duckdbMemoryLimit?: string;
  duckdbThreads?: number;
  duckdbTempDir?: string;
  duckdbBackupEnabled?: boolean;
  duckdbLastBackupAtUtc?: string;
  duckdbLastBackupFileName?: string;
  useFastReportingStore?: boolean;
  reportingSyncIntervalSeconds?: number;
  reportingMaxStalenessSeconds?: number;
  redisEnabled?: boolean;
  redisHost?: string;
  redisPort?: number;
  redisDb?: number;
  redisPasswordEncrypted?: string;
  redisUrlEncrypted?: string;
  redisTls?: boolean;
  redisAllowSelfSigned?: boolean;
  sheetsEnabled?: boolean;
  sheetsSpreadsheetId?: string;
  sheetsServiceAccountEmail?: string;
  sheetsPrivateKeyEncrypted?: string;
  sheetsTabPrefix?: string;
  sheetsSyncIntervalMinutes?: number;
  publicAppUrl?: string;
  mobilePackageInfo?: MobilePackageInfo;
  lastTests?: {
    database?: ConnectionTestTelemetry;
    redis?: ConnectionTestTelemetry;
    googleSheets?: ConnectionTestTelemetry;
  };
  itemTests?: Partial<Record<ConnectionItemKey, ConnectionTestTelemetry>>;
  itemHistories?: Partial<Record<ConnectionItemKey, ItemCheckHistoryEntry[]>>;
  smtpPasswordsEncrypted?: Record<string, string>;
  updatedAtUtc: string;
}

export interface PublicServerConfigStatus {
  setupLocked: boolean;
  dbAdapter: DbAdapterKind;
  previousDbAdapter?: DbAdapterKind;
  mongoDb: string;
  hasMongoUri: boolean;
  uriMasked?: string;
  mysqlHost?: string;
  mysqlPort?: number;
  mysqlDatabase?: string;
  mysqlUser?: string;
  mysqlHasPassword: boolean;
  mysqlTls?: boolean;
  postgresHost?: string;
  postgresPort?: number;
  postgresDatabase?: string;
  postgresUser?: string;
  postgresHasPassword: boolean;
  postgresHasUri: boolean;
  postgresUriMasked?: string;
  postgresHasDirectUri: boolean;
  postgresDirectUriMasked?: string;
  postgresTls?: boolean;
  postgresAllowSelfSigned: boolean;
  postgresMaxConnections?: number;
  duckdbMode: 'memory' | 'file';
  duckdbPath: string;
  duckdbMemoryLimit: string;
  duckdbThreads: number;
  duckdbTempDir: string;
  duckdbBackupEnabled: boolean;
  duckdbLastBackupAtUtc?: string;
  duckdbLastBackupFileName?: string;
  useFastReportingStore: boolean;
  reportingSyncIntervalSeconds: number;
  reportingMaxStalenessSeconds: number;
  redisEnabled: boolean;
  redisHost?: string;
  redisPort?: number;
  redisDb?: number;
  redisHasPassword: boolean;
  redisHasUrl: boolean;
  redisUrlMasked?: string;
  redisTls?: boolean;
  redisAllowSelfSigned: boolean;
  sheetsEnabled: boolean;
  sheetsSpreadsheetId?: string;
  sheetsServiceAccountEmail?: string;
  sheetsHasPrivateKey: boolean;
  sheetsTabPrefix?: string;
  sheetsSyncIntervalMinutes: number;
  publicAppUrl?: string;
  mobilePackageInfo?: MobilePackageInfo;
  envOverrides: {
    database: boolean;
    redis: boolean;
    googleSheets: boolean;
  };
  persistence?: {
    persistent: boolean;
    mode: 'encrypted_file' | 'env_only' | 'ephemeral';
    configPath: string;
    warning?: string;
  };
  lastTests: {
    database?: ConnectionTestTelemetry;
    redis?: ConnectionTestTelemetry;
    googleSheets?: ConnectionTestTelemetry;
  };
  itemTests: Partial<Record<ConnectionItemKey, ConnectionTestTelemetry>>;
  itemHistories: Partial<Record<ConnectionItemKey, ItemCheckHistoryEntry[]>>;
}

export function loadOrCreateServerKey(envKey: string | undefined, keyFilePath: string): Buffer {
  if (envKey && envKey.trim()) {
    return Buffer.from(envKey.trim(), 'utf8');
  }
  const abs = path.resolve(process.cwd(), keyFilePath);
  const tmpAbs = path.join(os.tmpdir(), path.basename(keyFilePath));
  for (const candidate of [abs, tmpAbs]) {
    try {
      if (fs.existsSync(candidate)) {
        const raw = fs.readFileSync(candidate, 'utf8').trim();
        if (raw.length >= 32) {
          return Buffer.from(raw, 'hex');
        }
      }
    } catch {
      // Try next location
    }
  }
  const generated = crypto.randomBytes(32);
  for (const candidate of [abs, tmpAbs]) {
    try {
      fs.writeFileSync(candidate, generated.toString('hex'), { mode: 0o600 });
      return generated;
    } catch {
      // Fall back to tmp or ephemeral memory key in read-only containers
    }
  }
  return generated;
}

export function maskConnectionUri(raw: string): string {
  const trimmed = raw.trim();
  const schemeIdx = trimmed.indexOf('://');
  if (schemeIdx < 0) return '****';
  const rest = trimmed.slice(schemeIdx + 3);
  const atIdx = rest.indexOf('@');
  if (atIdx < 0) return trimmed;
  return `${trimmed.slice(0, schemeIdx + 3)}****:****@${rest.slice(atIdx + 1)}`;
}

function isDisallowedIp(ip: string): boolean {
  if (ip === '::1' || ip === '::' || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) {
    return true;
  }
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) {
    return false;
  }
  const [a, b] = parts;
  if (a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export async function isBlockedExternalHost(host: string): Promise<boolean> {
  const clean = host.trim().toLowerCase();
  if (!clean || clean === 'localhost' || clean.endsWith('.local') || clean.endsWith('.internal')) {
    return true;
  }
  if (net.isIP(clean)) {
    return isDisallowedIp(clean);
  }
  try {
    const records = await dns.lookup(clean, { all: true });
    return records.some((r) => isDisallowedIp(r.address));
  } catch {
    return false;
  }
}

export function detectDatabaseScheme(rawUrl: string): DbAdapterKind | null {
  const s = (rawUrl || '').trim().toLowerCase();
  if (s.startsWith('mysql://') || s.startsWith('mysql2://')) return 'mysql';
  if (s.startsWith('postgres://') || s.startsWith('postgresql://')) return 'postgres';
  if (s.startsWith('mongodb://') || s.startsWith('mongodb+srv://')) return 'mongo';
  return null;
}

export function parseMysqlConnectionUrl(rawUrl: string): {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  tls: boolean;
} | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const normalized = trimmed.startsWith('mysql2://') ? `mysql://${trimmed.slice(9)}` : trimmed;
    const parsed = new URL(normalized);
    if (!parsed.protocol.startsWith('mysql')) return null;
    const sslParam = (parsed.searchParams.get('ssl') || parsed.searchParams.get('ssl-mode') || '').toLowerCase();
    const tls = sslParam === 'true' || sslParam === '1' || sslParam === 'required' || sslParam === 'verify_ca' || sslParam === 'verify_identity';
    return {
      host: parsed.hostname || '',
      port: Number(parsed.port || 3306) || 3306,
      database: parsed.pathname ? decodeURIComponent(parsed.pathname.replace(/^\/+/, '')) : '',
      user: decodeURIComponent(parsed.username || ''),
      password: decodeURIComponent(parsed.password || ''),
      tls,
    };
  } catch {
    return null;
  }
}

function detectEnvAdapter(): DbAdapterKind {
  const envAdapter = process.env.DB_ADAPTER?.trim().toLowerCase();
  if (envAdapter === 'postgres' || envAdapter === 'postgresql') return 'postgres';
  if (envAdapter === 'duckdb' || envAdapter === 'mysql' || envAdapter === 'mongo' || envAdapter === 'memory') {
    return envAdapter;
  }
  const dbUrl = process.env.DATABASE_URL?.trim() || '';
  if (dbUrl) {
    const scheme = detectDatabaseScheme(dbUrl);
    if (scheme) return scheme;
    return 'postgres';
  }
  if (process.env.MYSQL_HOST?.trim() || process.env.MYSQL_URI?.trim() || process.env.MYSQL_URL?.trim()) {
    return 'mysql';
  }
  if (process.env.POSTGRES_HOST?.trim() || process.env.POSTGRES_URI?.trim()) {
    return 'postgres';
  }
  if (process.env.MONGODB_URI?.trim()) {
    return 'mongo';
  }
  if (process.env.DUCKDB_PATH?.trim() || process.env.DUCKDB_MODE?.trim()) {
    return 'duckdb';
  }
  return 'memory';
}

function normalizeAdapterKind(raw: unknown): DbAdapterKind {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'postgres' || s === 'postgresql') return 'postgres';
  if (s === 'duckdb') return 'duckdb';
  if (s === 'mongo') return 'mongo';
  if (s === 'mysql') return 'mysql';
  return 'memory';
}

export function normalizePublicAppUrlInput(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname) return '';
    return parsed.origin + (parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '');
  } catch {
    return '';
  }
}

export class ServerConfigStore {
  private filePath: string;
  private cipher: FieldCipher;
  private data: StoredServerConfig;

  constructor(filePath: string, cipher: FieldCipher) {
    this.filePath = path.resolve(process.cwd(), filePath || '.smart-attendance.config.enc.json');
    this.cipher = cipher;
    this.data = {
      setupLocked: false,
      dbAdapter: detectEnvAdapter(),
      previousDbAdapter: undefined,
      mongoDb: process.env.DB_NAME?.trim() || process.env.MONGODB_DB?.trim() || 'smart_attendance',
      mysqlHost: process.env.MYSQL_HOST?.trim() || '',
      mysqlPort: Number(process.env.MYSQL_PORT || 3306) || 3306,
      mysqlDatabase: process.env.MYSQL_DATABASE?.trim() || 'time_db',
      mysqlUser: process.env.MYSQL_USER?.trim() || '',
      mysqlTls: process.env.MYSQL_TLS === 'true',
      postgresHost: process.env.POSTGRES_HOST?.trim() || '',
      postgresPort: Number(process.env.POSTGRES_PORT || 5432) || 5432,
      postgresDatabase: process.env.POSTGRES_DATABASE?.trim() || process.env.POSTGRES_DB?.trim() || 'smart_attendance',
      postgresUser: process.env.POSTGRES_USER?.trim() || '',
      postgresTls: process.env.POSTGRES_TLS === 'true',
      postgresAllowSelfSigned: process.env.POSTGRES_ALLOW_SELF_SIGNED === 'true',
      postgresMaxConnections: Number(process.env.PG_POOL_MAX || 10) || 10,
      duckdbMode: process.env.DUCKDB_MODE?.trim().toLowerCase() === 'file' ? 'file' : 'memory',
      duckdbPath: process.env.DUCKDB_PATH?.trim() || 'data/workspace.duckdb',
      duckdbMemoryLimit: process.env.DUCKDB_MEMORY_LIMIT?.trim() || '256MB',
      duckdbThreads: Math.max(1, Math.min(16, Number(process.env.DUCKDB_THREADS || 2) || 2)),
      duckdbTempDir: process.env.DUCKDB_TEMP_DIR?.trim() || 'data/duckdb-tmp',
      duckdbBackupEnabled: process.env.DUCKDB_BACKUP_ENABLED !== 'false',
      useFastReportingStore: process.env.USE_FAST_REPORTING_STORE !== 'false',
      reportingSyncIntervalSeconds: Math.max(30, Number(process.env.REPORTING_SYNC_INTERVAL_SECONDS || 180) || 180),
      reportingMaxStalenessSeconds: Math.max(60, Number(process.env.REPORTING_MAX_STALENESS_SECONDS || 600) || 600),
      redisEnabled: Boolean(process.env.REDIS_URL?.trim() || process.env.REDIS_HOST?.trim()),
      redisHost: process.env.REDIS_HOST?.trim() || '',
      redisPort: Number(process.env.REDIS_PORT || 6379) || 6379,
      redisDb: Number(process.env.REDIS_DB || 0) || 0,
      redisTls: process.env.REDIS_TLS === 'true',
      redisAllowSelfSigned: process.env.REDIS_ALLOW_SELF_SIGNED === 'true',
      sheetsEnabled: false,
      sheetsTabPrefix: 'SA_',
      sheetsSyncIntervalMinutes: 15,
      publicAppUrl:
        normalizePublicAppUrlInput(process.env.PUBLIC_APP_URL || '') ||
        DEFAULT_PUBLIC_APP_URL,
      lastTests: {},
      itemTests: {},
      itemHistories: {},
      smtpPasswordsEncrypted: {},
      updatedAtUtc: new Date().toISOString(),
    };
    if (fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<StoredServerConfig>;
        const parsedAdapter = parsed.dbAdapter ? normalizeAdapterKind(parsed.dbAdapter) : this.data.dbAdapter;
        this.data = {
          ...this.data,
          setupLocked: Boolean(parsed.setupLocked),
          dbAdapter: process.env.DB_ADAPTER ? detectEnvAdapter() : parsedAdapter,
          previousDbAdapter: parsed.previousDbAdapter ? normalizeAdapterKind(parsed.previousDbAdapter) : undefined,
          mongoDb: typeof parsed.mongoDb === 'string' && parsed.mongoDb.trim() ? parsed.mongoDb.trim() : this.data.mongoDb,
          mongoUriEncrypted: typeof parsed.mongoUriEncrypted === 'string' ? parsed.mongoUriEncrypted : undefined,
          mysqlHost: typeof parsed.mysqlHost === 'string' ? parsed.mysqlHost : this.data.mysqlHost,
          mysqlPort: typeof parsed.mysqlPort === 'number' && parsed.mysqlPort > 0 ? parsed.mysqlPort : this.data.mysqlPort,
          mysqlDatabase:
            typeof parsed.mysqlDatabase === 'string' && parsed.mysqlDatabase.trim()
              ? parsed.mysqlDatabase.trim()
              : this.data.mysqlDatabase,
          mysqlUser: typeof parsed.mysqlUser === 'string' ? parsed.mysqlUser : this.data.mysqlUser,
          mysqlPasswordEncrypted:
            typeof parsed.mysqlPasswordEncrypted === 'string' ? parsed.mysqlPasswordEncrypted : undefined,
          mysqlTls: typeof parsed.mysqlTls === 'boolean' ? parsed.mysqlTls : this.data.mysqlTls,
          postgresHost: typeof parsed.postgresHost === 'string' ? parsed.postgresHost : this.data.postgresHost,
          postgresPort: typeof parsed.postgresPort === 'number' && parsed.postgresPort > 0 ? parsed.postgresPort : this.data.postgresPort,
          postgresDatabase:
            typeof parsed.postgresDatabase === 'string' && parsed.postgresDatabase.trim()
              ? parsed.postgresDatabase.trim()
              : this.data.postgresDatabase,
          postgresUser: typeof parsed.postgresUser === 'string' ? parsed.postgresUser : this.data.postgresUser,
          postgresPasswordEncrypted:
            typeof parsed.postgresPasswordEncrypted === 'string' ? parsed.postgresPasswordEncrypted : undefined,
          postgresUriEncrypted:
            typeof parsed.postgresUriEncrypted === 'string' ? parsed.postgresUriEncrypted : undefined,
          postgresDirectUriEncrypted:
            typeof parsed.postgresDirectUriEncrypted === 'string' ? parsed.postgresDirectUriEncrypted : undefined,
          postgresTls: typeof parsed.postgresTls === 'boolean' ? parsed.postgresTls : this.data.postgresTls,
          postgresAllowSelfSigned:
            typeof parsed.postgresAllowSelfSigned === 'boolean'
              ? parsed.postgresAllowSelfSigned
              : this.data.postgresAllowSelfSigned,
          postgresMaxConnections:
            typeof parsed.postgresMaxConnections === 'number' && parsed.postgresMaxConnections >= 1
              ? parsed.postgresMaxConnections
              : this.data.postgresMaxConnections,
          duckdbMode: parsed.duckdbMode === 'file' ? 'file' : parsed.duckdbMode === 'memory' ? 'memory' : this.data.duckdbMode,
          duckdbPath: typeof parsed.duckdbPath === 'string' && parsed.duckdbPath.trim() ? parsed.duckdbPath.trim() : this.data.duckdbPath,
          duckdbMemoryLimit:
            typeof parsed.duckdbMemoryLimit === 'string' && parsed.duckdbMemoryLimit.trim()
              ? parsed.duckdbMemoryLimit.trim()
              : this.data.duckdbMemoryLimit,
          duckdbThreads:
            typeof parsed.duckdbThreads === 'number' && parsed.duckdbThreads >= 1 && parsed.duckdbThreads <= 16
              ? Math.floor(parsed.duckdbThreads)
              : this.data.duckdbThreads,
          duckdbTempDir:
            typeof parsed.duckdbTempDir === 'string' && parsed.duckdbTempDir.trim()
              ? parsed.duckdbTempDir.trim()
              : this.data.duckdbTempDir,
          duckdbBackupEnabled:
            typeof parsed.duckdbBackupEnabled === 'boolean' ? parsed.duckdbBackupEnabled : this.data.duckdbBackupEnabled,
          duckdbLastBackupAtUtc:
            typeof parsed.duckdbLastBackupAtUtc === 'string' ? parsed.duckdbLastBackupAtUtc : undefined,
          duckdbLastBackupFileName:
            typeof parsed.duckdbLastBackupFileName === 'string' ? parsed.duckdbLastBackupFileName : undefined,
          useFastReportingStore:
            typeof parsed.useFastReportingStore === 'boolean' ? parsed.useFastReportingStore : this.data.useFastReportingStore,
          reportingSyncIntervalSeconds:
            typeof parsed.reportingSyncIntervalSeconds === 'number' && parsed.reportingSyncIntervalSeconds >= 30
              ? Math.floor(parsed.reportingSyncIntervalSeconds)
              : this.data.reportingSyncIntervalSeconds,
          reportingMaxStalenessSeconds:
            typeof parsed.reportingMaxStalenessSeconds === 'number' && parsed.reportingMaxStalenessSeconds >= 60
              ? Math.floor(parsed.reportingMaxStalenessSeconds)
              : this.data.reportingMaxStalenessSeconds,
          redisEnabled: typeof parsed.redisEnabled === 'boolean' ? parsed.redisEnabled : this.data.redisEnabled,
          redisHost: typeof parsed.redisHost === 'string' ? parsed.redisHost : this.data.redisHost,
          redisPort: typeof parsed.redisPort === 'number' && parsed.redisPort > 0 ? parsed.redisPort : this.data.redisPort,
          redisDb: typeof parsed.redisDb === 'number' && parsed.redisDb >= 0 ? parsed.redisDb : this.data.redisDb,
          redisPasswordEncrypted:
            typeof parsed.redisPasswordEncrypted === 'string' ? parsed.redisPasswordEncrypted : undefined,
          redisUrlEncrypted:
            typeof parsed.redisUrlEncrypted === 'string' ? parsed.redisUrlEncrypted : undefined,
          redisTls: typeof parsed.redisTls === 'boolean' ? parsed.redisTls : this.data.redisTls,
          redisAllowSelfSigned:
            typeof parsed.redisAllowSelfSigned === 'boolean' ? parsed.redisAllowSelfSigned : this.data.redisAllowSelfSigned,
          sheetsEnabled: typeof parsed.sheetsEnabled === 'boolean' ? parsed.sheetsEnabled : this.data.sheetsEnabled,
          sheetsSpreadsheetId:
            typeof parsed.sheetsSpreadsheetId === 'string' ? parsed.sheetsSpreadsheetId : undefined,
          sheetsServiceAccountEmail:
            typeof parsed.sheetsServiceAccountEmail === 'string' ? parsed.sheetsServiceAccountEmail : undefined,
          sheetsPrivateKeyEncrypted:
            typeof parsed.sheetsPrivateKeyEncrypted === 'string' ? parsed.sheetsPrivateKeyEncrypted : undefined,
          sheetsTabPrefix:
            typeof parsed.sheetsTabPrefix === 'string' && parsed.sheetsTabPrefix.trim()
              ? parsed.sheetsTabPrefix.trim()
              : this.data.sheetsTabPrefix,
          sheetsSyncIntervalMinutes:
            typeof parsed.sheetsSyncIntervalMinutes === 'number' && parsed.sheetsSyncIntervalMinutes >= 1
              ? parsed.sheetsSyncIntervalMinutes
              : this.data.sheetsSyncIntervalMinutes,
          publicAppUrl:
            typeof parsed.publicAppUrl === 'string' && parsed.publicAppUrl.trim()
              ? normalizePublicAppUrlInput(parsed.publicAppUrl) || this.data.publicAppUrl
              : this.data.publicAppUrl,
          mobilePackageInfo:
            parsed.mobilePackageInfo && typeof parsed.mobilePackageInfo === 'object'
              ? parsed.mobilePackageInfo
              : undefined,
          lastTests: parsed.lastTests && typeof parsed.lastTests === 'object' ? parsed.lastTests : {},
          itemTests: parsed.itemTests && typeof parsed.itemTests === 'object' ? parsed.itemTests : {},
          itemHistories: parsed.itemHistories && typeof parsed.itemHistories === 'object' ? parsed.itemHistories : {},
          smtpPasswordsEncrypted:
            parsed.smtpPasswordsEncrypted && typeof parsed.smtpPasswordsEncrypted === 'object'
              ? parsed.smtpPasswordsEncrypted
              : {},
          updatedAtUtc: typeof parsed.updatedAtUtc === 'string' ? parsed.updatedAtUtc : new Date().toISOString(),
        };
      } catch {
        // ignore corrupted/empty config and initialize clean
      }
    }
  }

  private safeDecrypt(enc?: string): string {
    if (!enc) return '';
    try {
      return this.cipher.decrypt(enc);
    } catch {
      return '';
    }
  }

  isLocked(): boolean {
    return this.data.setupLocked;
  }

  getActiveAdapter(): DbAdapterKind {
    if (process.env.DB_ADAPTER?.trim()) {
      return detectEnvAdapter();
    }
    return this.data.dbAdapter;
  }

  getDecryptedMongoConfig(): { adapter: DbAdapterKind; mongoDb: string; mongoUri: string } {
    const dbUrl = process.env.DATABASE_URL?.trim() || '';
    const dbUrlMongo = detectDatabaseScheme(dbUrl) === 'mongo' ? dbUrl : '';
    const envUri = process.env.MONGODB_URI?.trim() || dbUrlMongo || '';
    const storedUri = this.safeDecrypt(this.data.mongoUriEncrypted);
    return {
      adapter: this.getActiveAdapter(),
      mongoDb: process.env.MONGODB_DB?.trim() || process.env.DB_NAME?.trim() || this.data.mongoDb,
      mongoUri: envUri || storedUri,
    };
  }

  getDecryptedMysqlConfig(): {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
    tls: boolean;
  } {
    const dbUrl = process.env.DATABASE_URL?.trim() || '';
    const rawMysqlUri =
      process.env.MYSQL_URI?.trim() ||
      process.env.MYSQL_URL?.trim() ||
      (detectDatabaseScheme(dbUrl) === 'mysql' ? dbUrl : '');
    const uriParsed = rawMysqlUri ? parseMysqlConnectionUrl(rawMysqlUri) : null;
    return {
      host: process.env.MYSQL_HOST?.trim() || uriParsed?.host || this.data.mysqlHost?.trim() || '',
      port: Number(process.env.MYSQL_PORT || 0) || uriParsed?.port || this.data.mysqlPort || 3306,
      database:
        process.env.MYSQL_DATABASE?.trim() ||
        uriParsed?.database ||
        this.data.mysqlDatabase?.trim() ||
        'time_db',
      user: process.env.MYSQL_USER?.trim() || uriParsed?.user || this.data.mysqlUser?.trim() || '',
      password:
        process.env.MYSQL_PASSWORD ||
        uriParsed?.password ||
        this.safeDecrypt(this.data.mysqlPasswordEncrypted),
      tls:
        process.env.MYSQL_TLS === 'true' ||
        Boolean(uriParsed?.tls) ||
        Boolean(this.data.mysqlTls),
    };
  }

  getDecryptedPostgresConfig(): {
    uri: string;
    directUri: string;
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
    tls: boolean;
    allowSelfSigned: boolean;
    maxConnections: number;
  } {
    const dbUrl = process.env.DATABASE_URL?.trim() || '';
    const dbUrlScheme = detectDatabaseScheme(dbUrl);
    const dbUrlPg = dbUrl && (dbUrlScheme === null || dbUrlScheme === 'postgres') ? dbUrl : '';
    const envUri = dbUrlPg || process.env.POSTGRES_URI?.trim() || '';
    const storedUri = this.safeDecrypt(this.data.postgresUriEncrypted);
    const envDirectUri = process.env.POSTGRES_DIRECT_URI?.trim() || '';
    const storedDirectUri = this.safeDecrypt(this.data.postgresDirectUriEncrypted);
    return {
      uri: envUri || storedUri,
      directUri: envDirectUri || storedDirectUri,
      host: process.env.POSTGRES_HOST?.trim() || this.data.postgresHost?.trim() || '',
      port: Number(process.env.POSTGRES_PORT || 0) || this.data.postgresPort || 5432,
      database:
        process.env.POSTGRES_DATABASE?.trim() ||
        process.env.POSTGRES_DB?.trim() ||
        this.data.postgresDatabase?.trim() ||
        'smart_attendance',
      user: process.env.POSTGRES_USER?.trim() || this.data.postgresUser?.trim() || '',
      password: process.env.POSTGRES_PASSWORD || this.safeDecrypt(this.data.postgresPasswordEncrypted),
      tls: process.env.POSTGRES_TLS === 'true' || Boolean(this.data.postgresTls),
      allowSelfSigned:
        process.env.POSTGRES_ALLOW_SELF_SIGNED === 'true' || Boolean(this.data.postgresAllowSelfSigned),
      maxConnections: Number(process.env.PG_POOL_MAX || 0) || this.data.postgresMaxConnections || 10,
    };
  }

  getDecryptedRedisConfig(): {
    enabled: boolean;
    url: string;
    host: string;
    port: number;
    db: number;
    password: string;
    tls: boolean;
    allowSelfSigned: boolean;
  } | null {
    const envUrl = process.env.REDIS_URL?.trim() || '';
    const envHost = process.env.REDIS_HOST?.trim() || '';
    const storedUrl = this.safeDecrypt(this.data.redisUrlEncrypted);
    const storedHost = this.data.redisHost?.trim() || '';
    const envActive = Boolean(envUrl || envHost);
    const enabled = envActive || Boolean(this.data.redisEnabled && (storedUrl || storedHost));
    if (!enabled) return null;
    return {
      enabled: true,
      url: envUrl || storedUrl,
      host: envHost || storedHost || '127.0.0.1',
      port: Number(process.env.REDIS_PORT || 0) || this.data.redisPort || 6379,
      db: Number(process.env.REDIS_DB ?? this.data.redisDb ?? 0) || 0,
      password: process.env.REDIS_PASSWORD || this.safeDecrypt(this.data.redisPasswordEncrypted),
      tls: process.env.REDIS_TLS === 'true' || Boolean(this.data.redisTls),
      allowSelfSigned:
        process.env.REDIS_ALLOW_SELF_SIGNED === 'true' || Boolean(this.data.redisAllowSelfSigned),
    };
  }

  getDecryptedSheetsConfig(): {
    enabled: boolean;
    spreadsheetId: string;
    serviceAccountEmail: string;
    privateKeyJson: string;
    tabPrefix: string;
    syncIntervalMinutes: number;
  } {
    return {
      enabled: Boolean(this.data.sheetsEnabled),
      spreadsheetId: process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim() || this.data.sheetsSpreadsheetId?.trim() || '',
      serviceAccountEmail:
        process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL?.trim() || this.data.sheetsServiceAccountEmail?.trim() || '',
      privateKeyJson:
        process.env.GOOGLE_SHEETS_CREDENTIALS_JSON?.trim() || this.safeDecrypt(this.data.sheetsPrivateKeyEncrypted),
      tabPrefix: this.data.sheetsTabPrefix || 'SA_',
      syncIntervalMinutes: this.data.sheetsSyncIntervalMinutes || 15,
    };
  }

  getDuckDbConfig(): {
    mode: 'memory' | 'file';
    path: string;
    memoryLimit: string;
    threads: number;
    tempDir: string;
    backupEnabled: boolean;
    lastBackupAtUtc?: string;
    lastBackupFileName?: string;
    useFastReportingStore: boolean;
    reportingSyncIntervalSeconds: number;
    reportingMaxStalenessSeconds: number;
  } {
    const envMode = process.env.DUCKDB_MODE?.trim().toLowerCase();
    const mode: 'memory' | 'file' =
      envMode === 'file' ? 'file' : envMode === 'memory' ? 'memory' : this.data.duckdbMode === 'file' ? 'file' : 'memory';
    const rawThreads = Number(process.env.DUCKDB_THREADS || 0) || this.data.duckdbThreads || 2;
    return {
      mode,
      path: process.env.DUCKDB_PATH?.trim() || this.data.duckdbPath || 'data/workspace.duckdb',
      memoryLimit: process.env.DUCKDB_MEMORY_LIMIT?.trim() || this.data.duckdbMemoryLimit || '256MB',
      threads: Math.max(1, Math.min(16, Math.floor(rawThreads))),
      tempDir: process.env.DUCKDB_TEMP_DIR?.trim() || this.data.duckdbTempDir || 'data/duckdb-tmp',
      backupEnabled:
        process.env.DUCKDB_BACKUP_ENABLED !== undefined
          ? process.env.DUCKDB_BACKUP_ENABLED !== 'false'
          : this.data.duckdbBackupEnabled !== false,
      lastBackupAtUtc: this.data.duckdbLastBackupAtUtc,
      lastBackupFileName: this.data.duckdbLastBackupFileName,
      useFastReportingStore:
        process.env.USE_FAST_REPORTING_STORE !== undefined
          ? process.env.USE_FAST_REPORTING_STORE !== 'false'
          : this.data.useFastReportingStore !== false,
      reportingSyncIntervalSeconds: Math.max(
        30,
        Number(process.env.REPORTING_SYNC_INTERVAL_SECONDS || 0) || this.data.reportingSyncIntervalSeconds || 180,
      ),
      reportingMaxStalenessSeconds: Math.max(
        60,
        Number(process.env.REPORTING_MAX_STALENESS_SECONDS || 0) || this.data.reportingMaxStalenessSeconds || 600,
      ),
    };
  }

  status(): PublicServerConfigStatus {
    const mongo = this.getDecryptedMongoConfig();
    const mysql = this.getDecryptedMysqlConfig();
    const pg = this.getDecryptedPostgresConfig();
    const duckdb = this.getDuckDbConfig();
    const redisUrl = process.env.REDIS_URL?.trim() || this.safeDecrypt(this.data.redisUrlEncrypted);
    const redisPass = process.env.REDIS_PASSWORD || this.safeDecrypt(this.data.redisPasswordEncrypted);
    const sheets = this.getDecryptedSheetsConfig();

    const envDbOverride = Boolean(
      process.env.DB_ADAPTER?.trim() ||
        process.env.MONGODB_URI?.trim() ||
        process.env.MYSQL_HOST?.trim() ||
        process.env.MYSQL_URI?.trim() ||
        process.env.MYSQL_URL?.trim() ||
        process.env.DATABASE_URL?.trim() ||
        process.env.POSTGRES_URI?.trim() ||
        process.env.POSTGRES_HOST?.trim(),
    );
    const envRedisOverride = Boolean(process.env.REDIS_URL?.trim() || process.env.REDIS_HOST?.trim());
    const envSheetsOverride = Boolean(
      process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim() || process.env.GOOGLE_SHEETS_CREDENTIALS_JSON?.trim(),
    );

    return {
      setupLocked: this.data.setupLocked,
      dbAdapter: this.getActiveAdapter(),
      previousDbAdapter: this.data.previousDbAdapter,
      mongoDb: mongo.mongoDb,
      hasMongoUri: Boolean(mongo.mongoUri),
      uriMasked: mongo.mongoUri ? maskConnectionUri(mongo.mongoUri) : undefined,
      mysqlHost: mysql.host,
      mysqlPort: mysql.port,
      mysqlDatabase: mysql.database,
      mysqlUser: mysql.user,
      mysqlHasPassword: Boolean(mysql.password),
      mysqlTls: mysql.tls,
      postgresHost: pg.host,
      postgresPort: pg.port,
      postgresDatabase: pg.database,
      postgresUser: pg.user,
      postgresHasPassword: Boolean(pg.password),
      postgresHasUri: Boolean(pg.uri),
      postgresUriMasked: pg.uri ? maskConnectionUri(pg.uri) : undefined,
      postgresHasDirectUri: Boolean(pg.directUri),
      postgresDirectUriMasked: pg.directUri ? maskConnectionUri(pg.directUri) : undefined,
      postgresTls: pg.tls,
      postgresAllowSelfSigned: pg.allowSelfSigned,
      postgresMaxConnections: pg.maxConnections,
      duckdbMode: duckdb.mode,
      duckdbPath: duckdb.path,
      duckdbMemoryLimit: duckdb.memoryLimit,
      duckdbThreads: duckdb.threads,
      duckdbTempDir: duckdb.tempDir,
      duckdbBackupEnabled: duckdb.backupEnabled,
      duckdbLastBackupAtUtc: duckdb.lastBackupAtUtc,
      duckdbLastBackupFileName: duckdb.lastBackupFileName,
      useFastReportingStore: duckdb.useFastReportingStore,
      reportingSyncIntervalSeconds: duckdb.reportingSyncIntervalSeconds,
      reportingMaxStalenessSeconds: duckdb.reportingMaxStalenessSeconds,
      redisEnabled: Boolean(envRedisOverride || this.data.redisEnabled),
      redisHost: process.env.REDIS_HOST?.trim() || this.data.redisHost || '',
      redisPort: Number(process.env.REDIS_PORT || 0) || this.data.redisPort || 6379,
      redisDb: Number(process.env.REDIS_DB ?? this.data.redisDb ?? 0) || 0,
      redisHasPassword: Boolean(redisPass),
      redisHasUrl: Boolean(redisUrl),
      redisUrlMasked: redisUrl ? maskConnectionUri(redisUrl) : undefined,
      redisTls: process.env.REDIS_TLS === 'true' || Boolean(this.data.redisTls),
      redisAllowSelfSigned:
        process.env.REDIS_ALLOW_SELF_SIGNED === 'true' || Boolean(this.data.redisAllowSelfSigned),
      sheetsEnabled: sheets.enabled,
      sheetsSpreadsheetId: sheets.spreadsheetId,
      sheetsServiceAccountEmail: sheets.serviceAccountEmail,
      sheetsHasPrivateKey: Boolean(sheets.privateKeyJson),
      sheetsTabPrefix: sheets.tabPrefix,
      sheetsSyncIntervalMinutes: sheets.syncIntervalMinutes,
      publicAppUrl: this.getPublicAppUrl() || undefined,
      mobilePackageInfo: this.data.mobilePackageInfo,
      envOverrides: {
        database: envDbOverride,
        redis: envRedisOverride,
        googleSheets: envSheetsOverride,
      },
      persistence: this.getPersistenceDiagnostics(envDbOverride),
      lastTests: this.data.lastTests ?? {},
      itemTests: this.data.itemTests ?? {},
      itemHistories: this.data.itemHistories ?? {},
    };
  }

  getPersistenceDiagnostics(envDbOverride = false): {
    persistent: boolean;
    mode: 'encrypted_file' | 'env_only' | 'ephemeral';
    configPath: string;
    warning?: string;
  } {
    const isExplicitEphemeral = process.env.EPHEMERAL_FILESYSTEM === 'true' || process.env.READ_ONLY_FS === 'true';
    const isTmpPath = this.filePath.startsWith('/tmp/') || this.filePath.startsWith('/dev/shm/');
    let writable = false;
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      writable = true;
    } catch {
      writable = false;
    }
    if (envDbOverride) {
      return {
        persistent: true,
        mode: 'env_only',
        configPath: path.basename(this.filePath),
      };
    }
    if (!writable || isExplicitEphemeral || isTmpPath) {
      return {
        persistent: false,
        mode: 'ephemeral',
        configPath: path.basename(this.filePath),
        warning:
          'Host filesystem appears ephemeral or read-only. Saved database settings may revert to memory mode after a restart unless stored in environment variables or a persistent volume.',
      };
    }
    return {
      persistent: true,
      mode: 'encrypted_file',
      configPath: path.basename(this.filePath),
    };
  }

  getPublicAppUrl(fallbackOrigin?: string): string {
    const stored = normalizePublicAppUrlInput(this.data.publicAppUrl || '');
    if (stored && stored !== DEFAULT_PUBLIC_APP_URL) return stored;
    const fromEnv = normalizePublicAppUrlInput(process.env.PUBLIC_APP_URL || '');
    if (fromEnv) return fromEnv;
    if (stored) return stored;
    return DEFAULT_PUBLIC_APP_URL || normalizePublicAppUrlInput(fallbackOrigin || '');
  }

  setPublicAppUrl(rawUrl: string): string {
    const clean = rawUrl.trim();
    if (!clean) {
      this.data.publicAppUrl = undefined;
      this.data.updatedAtUtc = new Date().toISOString();
      this.persist();
      return '';
    }
    const normalized = normalizePublicAppUrlInput(clean);
    if (!normalized) {
      throw new Error('PUBLIC_APP_URL must be a valid http:// or https:// URL');
    }
    this.data.publicAppUrl = normalized;
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
    return normalized;
  }

  getMobilePackageInfo(): MobilePackageInfo | null {
    return this.data.mobilePackageInfo ?? null;
  }

  saveMobilePackageInfo(info: MobilePackageInfo): void {
    this.data.mobilePackageInfo = info;
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
  }

  saveDatabaseConfig(opts: {
    adapter: DbAdapterKind;
    mongoDb?: string;
    mongoUri?: string;
    mysqlHost?: string;
    mysqlPort?: number;
    mysqlDatabase?: string;
    mysqlUser?: string;
    mysqlPassword?: string;
    mysqlTls?: boolean;
    postgresUri?: string;
    postgresDirectUri?: string;
    postgresHost?: string;
    postgresPort?: number;
    postgresDatabase?: string;
    postgresUser?: string;
    postgresPassword?: string;
    postgresTls?: boolean;
    postgresAllowSelfSigned?: boolean;
    postgresMaxConnections?: number;
    lockSetup?: boolean;
    setActiveAdapter?: boolean;
    recordPreviousAdapter?: DbAdapterKind;
  }): void {
    const nextAdapter = normalizeAdapterKind(opts.adapter);
    if (opts.setActiveAdapter) {
      const prev = opts.recordPreviousAdapter ?? this.data.dbAdapter;
      if (prev && prev !== nextAdapter) {
        this.data.previousDbAdapter = prev;
      }
      this.data.dbAdapter = nextAdapter;
    }
    if (opts.mongoDb && opts.mongoDb.trim()) {
      this.data.mongoDb = opts.mongoDb.trim();
    }
    if (opts.mongoUri && opts.mongoUri.trim()) {
      this.data.mongoUriEncrypted = this.cipher.encrypt(opts.mongoUri.trim());
    }
    if (typeof opts.mysqlHost === 'string' && opts.mysqlHost.trim()) {
      this.data.mysqlHost = opts.mysqlHost.trim();
    }
    if (typeof opts.mysqlPort === 'number' && opts.mysqlPort > 0 && opts.mysqlPort <= 65535) {
      this.data.mysqlPort = opts.mysqlPort;
    }
    if (typeof opts.mysqlDatabase === 'string' && opts.mysqlDatabase.trim()) {
      this.data.mysqlDatabase = opts.mysqlDatabase.trim();
    }
    if (typeof opts.mysqlUser === 'string' && opts.mysqlUser.trim()) {
      this.data.mysqlUser = opts.mysqlUser.trim();
    }
    if (typeof opts.mysqlPassword === 'string' && opts.mysqlPassword.length > 0) {
      this.data.mysqlPasswordEncrypted = this.cipher.encrypt(opts.mysqlPassword);
    }
    if (typeof opts.mysqlTls === 'boolean') {
      this.data.mysqlTls = opts.mysqlTls;
    }
    if (typeof opts.postgresUri === 'string' && opts.postgresUri.trim()) {
      this.data.postgresUriEncrypted = this.cipher.encrypt(opts.postgresUri.trim());
    }
    if (typeof opts.postgresDirectUri === 'string' && opts.postgresDirectUri.trim()) {
      this.data.postgresDirectUriEncrypted = this.cipher.encrypt(opts.postgresDirectUri.trim());
    }
    if (typeof opts.postgresHost === 'string' && opts.postgresHost.trim()) {
      this.data.postgresHost = opts.postgresHost.trim();
    }
    if (typeof opts.postgresPort === 'number' && opts.postgresPort > 0 && opts.postgresPort <= 65535) {
      this.data.postgresPort = opts.postgresPort;
    }
    if (typeof opts.postgresDatabase === 'string' && opts.postgresDatabase.trim()) {
      this.data.postgresDatabase = opts.postgresDatabase.trim();
    }
    if (typeof opts.postgresUser === 'string' && opts.postgresUser.trim()) {
      this.data.postgresUser = opts.postgresUser.trim();
    }
    if (typeof opts.postgresPassword === 'string' && opts.postgresPassword.length > 0) {
      this.data.postgresPasswordEncrypted = this.cipher.encrypt(opts.postgresPassword);
    }
    if (typeof opts.postgresTls === 'boolean') {
      this.data.postgresTls = opts.postgresTls;
    }
    if (typeof opts.postgresAllowSelfSigned === 'boolean') {
      this.data.postgresAllowSelfSigned = opts.postgresAllowSelfSigned;
    }
    if (typeof opts.postgresMaxConnections === 'number' && opts.postgresMaxConnections >= 1 && opts.postgresMaxConnections <= 50) {
      this.data.postgresMaxConnections = Math.floor(opts.postgresMaxConnections);
    }
    if (opts.lockSetup) {
      this.data.setupLocked = true;
    }
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
  }

  updateDuckDbConfig(opts: {
    mode?: 'memory' | 'file';
    path?: string;
    memoryLimit?: string;
    threads?: number;
    tempDir?: string;
    backupEnabled?: boolean;
    useFastReportingStore?: boolean;
    reportingSyncIntervalSeconds?: number;
    reportingMaxStalenessSeconds?: number;
  }): void {
    if (opts.mode === 'memory' || opts.mode === 'file') {
      this.data.duckdbMode = opts.mode;
    }
    if (typeof opts.path === 'string' && opts.path.trim()) {
      this.data.duckdbPath = opts.path.trim();
    }
    if (typeof opts.memoryLimit === 'string' && /^\d+(KB|MB|GB)$/i.test(opts.memoryLimit.trim())) {
      this.data.duckdbMemoryLimit = opts.memoryLimit.trim().toUpperCase();
    }
    if (typeof opts.threads === 'number' && Number.isFinite(opts.threads)) {
      this.data.duckdbThreads = Math.max(1, Math.min(16, Math.floor(opts.threads)));
    }
    if (typeof opts.tempDir === 'string' && opts.tempDir.trim()) {
      this.data.duckdbTempDir = opts.tempDir.trim();
    }
    if (typeof opts.backupEnabled === 'boolean') {
      this.data.duckdbBackupEnabled = opts.backupEnabled;
    }
    if (typeof opts.useFastReportingStore === 'boolean') {
      this.data.useFastReportingStore = opts.useFastReportingStore;
    }
    if (typeof opts.reportingSyncIntervalSeconds === 'number' && Number.isFinite(opts.reportingSyncIntervalSeconds)) {
      this.data.reportingSyncIntervalSeconds = Math.max(30, Math.min(3600, Math.floor(opts.reportingSyncIntervalSeconds)));
    }
    if (typeof opts.reportingMaxStalenessSeconds === 'number' && Number.isFinite(opts.reportingMaxStalenessSeconds)) {
      this.data.reportingMaxStalenessSeconds = Math.max(60, Math.min(86400, Math.floor(opts.reportingMaxStalenessSeconds)));
    }
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
  }

  recordDuckDbBackup(fileName: string, atUtc = new Date().toISOString()): void {
    this.data.duckdbLastBackupFileName = fileName;
    this.data.duckdbLastBackupAtUtc = atUtc;
    this.data.updatedAtUtc = atUtc;
    this.persist();
  }

  saveRedisConfig(opts: {
    enabled?: boolean;
    url?: string;
    host?: string;
    port?: number;
    db?: number;
    password?: string;
    tls?: boolean;
    allowSelfSigned?: boolean;
  }): void {
    if (typeof opts.enabled === 'boolean') {
      this.data.redisEnabled = opts.enabled;
    } else if (opts.url?.trim() || opts.host?.trim()) {
      this.data.redisEnabled = true;
    }
    if (typeof opts.url === 'string' && opts.url.trim()) {
      this.data.redisUrlEncrypted = this.cipher.encrypt(opts.url.trim());
    }
    if (typeof opts.host === 'string') {
      this.data.redisHost = opts.host.trim();
    }
    if (typeof opts.port === 'number' && opts.port > 0 && opts.port <= 65535) {
      this.data.redisPort = opts.port;
    }
    if (typeof opts.db === 'number' && opts.db >= 0 && opts.db <= 15) {
      this.data.redisDb = Math.floor(opts.db);
    }
    if (typeof opts.password === 'string' && opts.password.length > 0) {
      this.data.redisPasswordEncrypted = this.cipher.encrypt(opts.password);
    }
    if (typeof opts.tls === 'boolean') {
      this.data.redisTls = opts.tls;
    }
    if (typeof opts.allowSelfSigned === 'boolean') {
      this.data.redisAllowSelfSigned = opts.allowSelfSigned;
    }
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
  }

  saveSheetsConfig(opts: {
    enabled?: boolean;
    spreadsheetId?: string;
    serviceAccountEmail?: string;
    privateKeyJson?: string;
    tabPrefix?: string;
    syncIntervalMinutes?: number;
  }): void {
    if (typeof opts.enabled === 'boolean') this.data.sheetsEnabled = opts.enabled;
    if (typeof opts.spreadsheetId === 'string') this.data.sheetsSpreadsheetId = opts.spreadsheetId.trim();
    if (typeof opts.serviceAccountEmail === 'string') this.data.sheetsServiceAccountEmail = opts.serviceAccountEmail.trim();
    if (typeof opts.privateKeyJson === 'string' && opts.privateKeyJson.trim()) {
      this.data.sheetsPrivateKeyEncrypted = this.cipher.encrypt(opts.privateKeyJson.trim());
    }
    if (typeof opts.tabPrefix === 'string' && opts.tabPrefix.trim()) {
      this.data.sheetsTabPrefix = opts.tabPrefix.trim();
    }
    if (typeof opts.syncIntervalMinutes === 'number' && opts.syncIntervalMinutes >= 1) {
      this.data.sheetsSyncIntervalMinutes = Math.min(1440, Math.round(opts.syncIntervalMinutes));
    }
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
  }

  clearServiceConfig(
    service: 'database' | 'redis' | 'google_sheets',
    adapter?: DbAdapterKind,
  ): void {
    if (service === 'database') {
      const clearAll = !adapter;
      if (clearAll || adapter === 'mongo') {
        this.data.mongoUriEncrypted = undefined;
        this.data.mongoDb = 'smart_attendance';
        if (this.data.itemTests) delete this.data.itemTests.mongo;
        if (this.data.itemHistories) delete this.data.itemHistories.mongo;
      }
      if (clearAll || adapter === 'mysql') {
        this.data.mysqlHost = '';
        this.data.mysqlUser = '';
        this.data.mysqlDatabase = 'time_db';
        this.data.mysqlPasswordEncrypted = undefined;
        this.data.mysqlTls = false;
        if (this.data.itemTests) delete this.data.itemTests.mysql;
        if (this.data.itemHistories) delete this.data.itemHistories.mysql;
      }
      if (clearAll || adapter === 'postgres') {
        this.data.postgresHost = '';
        this.data.postgresUser = '';
        this.data.postgresDatabase = 'smart_attendance';
        this.data.postgresPasswordEncrypted = undefined;
        this.data.postgresUriEncrypted = undefined;
        this.data.postgresDirectUriEncrypted = undefined;
        this.data.postgresTls = false;
        this.data.postgresAllowSelfSigned = false;
        this.data.postgresMaxConnections = 10;
        if (this.data.itemTests) delete this.data.itemTests.postgres;
        if (this.data.itemHistories) delete this.data.itemHistories.postgres;
      }
      if (clearAll || adapter === 'duckdb') {
        if (this.data.itemTests) delete this.data.itemTests.duckdb;
        if (this.data.itemHistories) delete this.data.itemHistories.duckdb;
      }
      if (clearAll || this.data.dbAdapter === adapter) {
        this.data.dbAdapter = 'memory';
        this.data.previousDbAdapter = undefined;
        if (this.data.lastTests) delete this.data.lastTests.database;
      }
    } else if (service === 'redis') {
      this.data.redisEnabled = false;
      this.data.redisHost = '';
      this.data.redisPort = 6379;
      this.data.redisDb = 0;
      this.data.redisPasswordEncrypted = undefined;
      this.data.redisUrlEncrypted = undefined;
      this.data.redisTls = false;
      this.data.redisAllowSelfSigned = false;
      if (this.data.lastTests) delete this.data.lastTests.redis;
      if (this.data.itemTests) delete this.data.itemTests.redis;
      if (this.data.itemHistories) delete this.data.itemHistories.redis;
    } else if (service === 'google_sheets') {
      this.data.sheetsEnabled = false;
      this.data.sheetsSpreadsheetId = '';
      this.data.sheetsServiceAccountEmail = '';
      this.data.sheetsPrivateKeyEncrypted = undefined;
      if (this.data.lastTests) delete this.data.lastTests.googleSheets;
      if (this.data.itemTests) delete this.data.itemTests.google_sheets;
      if (this.data.itemHistories) delete this.data.itemHistories.google_sheets;
    }
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
  }

  recordConnectionTest(
    service: 'database' | 'redis' | 'googleSheets',
    telemetry: ConnectionTestTelemetry,
    itemKey?: ConnectionItemKey,
    historySource?: 'manual' | 'background' | 'switch' | 'skip',
  ): void {
    if (!this.data.lastTests) this.data.lastTests = {};
    this.data.lastTests[service] = telemetry;
    if (itemKey) {
      this.recordItemTelemetry(itemKey, telemetry, historySource);
    }
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
  }

  recordItemTelemetry(
    itemKey: ConnectionItemKey,
    telemetry: ConnectionTestTelemetry,
    historySource: 'manual' | 'background' | 'switch' | 'skip' = 'manual',
    persistImmediately = false,
  ): void {
    if (!this.data.itemTests) this.data.itemTests = {};
    this.data.itemTests[itemKey] = telemetry;
    if (historySource !== 'skip') {
      if (!this.data.itemHistories) this.data.itemHistories = {};
      const existing = Array.isArray(this.data.itemHistories[itemKey]) ? this.data.itemHistories[itemKey]! : [];
      const entry: ItemCheckHistoryEntry = {
        checkedAtUtc: telemetry.testedAtUtc || new Date().toISOString(),
        status: telemetry.status,
        latencyMs: telemetry.latencyMs ?? null,
        message: telemetry.message || telemetry.status,
        ...(telemetry.errorType ? { errorType: telemetry.errorType } : {}),
        source: historySource,
        ...(telemetry.serverVersion ? { serverVersion: telemetry.serverVersion } : {}),
      };
      this.data.itemHistories[itemKey] = [entry, ...existing].slice(0, 10);
    }
    if (persistImmediately) {
      this.data.updatedAtUtc = new Date().toISOString();
      this.persist();
    }
  }

  saveSmtpPassword(companySlug: string, password: string): void {
    if (!companySlug.trim() || !password) return;
    if (!this.data.smtpPasswordsEncrypted) {
      this.data.smtpPasswordsEncrypted = {};
    }
    this.data.smtpPasswordsEncrypted[companySlug.trim().toLowerCase()] = this.cipher.encrypt(password);
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
  }

  markLocked(): void {
    this.data.setupLocked = true;
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
  }

  private persist(): void {
    const payload = JSON.stringify(this.data, null, 2);
    try {
      fs.writeFileSync(this.filePath, payload, { mode: 0o600 });
    } catch {
      try {
        const fallback = path.join(os.tmpdir(), path.basename(this.filePath));
        fs.writeFileSync(fallback, payload, { mode: 0o600 });
      } catch {
        // Non-fatal in read-only containers
      }
    }
  }
}

export class SetupTokenManager {
  private token: string;
  private locked = false;

  constructor(preset?: string) {
    this.token = preset && preset.trim() ? preset.trim() : crypto.randomBytes(16).toString('hex');
  }

  getToken(): string {
    return this.token;
  }

  verify(candidate: string): boolean {
    if (this.locked || !this.token) return false;
    const clean = (candidate || '').trim();
    const expectedBuf = Buffer.from(this.token, 'utf8');
    const actualBuf = Buffer.from(clean, 'utf8');
    if (expectedBuf.length !== actualBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  }

  markLocked(): void {
    this.locked = true;
  }
}
