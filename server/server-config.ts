import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { FieldCipher } from './crypto.ts';

export type DbAdapterKind = 'memory' | 'mongo' | 'mysql' | 'postgres';

export type ConnectionHealthState = 'connected' | 'not_configured' | 'error';

export interface ConnectionTestTelemetry {
  status: ConnectionHealthState;
  latencyMs?: number | null;
  testedAtUtc?: string;
  message?: string;
}

export interface StoredServerConfig {
  setupLocked: boolean;
  dbAdapter: DbAdapterKind;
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
  postgresTls?: boolean;
  redisEnabled?: boolean;
  redisHost?: string;
  redisPort?: number;
  redisDb?: number;
  redisPasswordEncrypted?: string;
  redisUrlEncrypted?: string;
  redisTls?: boolean;
  sheetsEnabled?: boolean;
  sheetsSpreadsheetId?: string;
  sheetsServiceAccountEmail?: string;
  sheetsPrivateKeyEncrypted?: string;
  sheetsTabPrefix?: string;
  sheetsSyncIntervalMinutes?: number;
  lastTests?: {
    database?: ConnectionTestTelemetry;
    redis?: ConnectionTestTelemetry;
    googleSheets?: ConnectionTestTelemetry;
  };
  smtpPasswordsEncrypted?: Record<string, string>;
  updatedAtUtc: string;
}

export interface PublicServerConfigStatus {
  setupLocked: boolean;
  dbAdapter: DbAdapterKind;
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
  postgresTls?: boolean;
  redisEnabled: boolean;
  redisHost?: string;
  redisPort?: number;
  redisDb?: number;
  redisHasPassword: boolean;
  redisHasUrl: boolean;
  redisUrlMasked?: string;
  redisTls?: boolean;
  sheetsEnabled: boolean;
  sheetsSpreadsheetId?: string;
  sheetsServiceAccountEmail?: string;
  sheetsHasPrivateKey: boolean;
  sheetsTabPrefix?: string;
  sheetsSyncIntervalMinutes: number;
  envOverrides: {
    database: boolean;
    redis: boolean;
    googleSheets: boolean;
  };
  lastTests: {
    database?: ConnectionTestTelemetry;
    redis?: ConnectionTestTelemetry;
    googleSheets?: ConnectionTestTelemetry;
  };
}

export function loadOrCreateServerKey(envKey: string | undefined, keyFilePath: string): Buffer {
  if (envKey && envKey.trim()) {
    return Buffer.from(envKey.trim(), 'utf8');
  }
  const abs = path.resolve(process.cwd(), keyFilePath);
  if (fs.existsSync(abs)) {
    const raw = fs.readFileSync(abs, 'utf8').trim();
    if (raw.length >= 32) {
      return Buffer.from(raw, 'hex');
    }
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(abs, generated.toString('hex'), { mode: 0o600 });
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

function detectEnvAdapter(): DbAdapterKind {
  const envAdapter = process.env.DB_ADAPTER?.trim().toLowerCase();
  if (envAdapter === 'postgres' || envAdapter === 'postgresql') return 'postgres';
  if (envAdapter === 'mysql' || envAdapter === 'mongo' || envAdapter === 'memory') {
    return envAdapter;
  }
  if (process.env.POSTGRES_HOST?.trim() || process.env.POSTGRES_URI?.trim() || process.env.DATABASE_URL?.trim()) {
    return 'postgres';
  }
  if (process.env.MYSQL_HOST?.trim() || process.env.MYSQL_URI?.trim()) {
    return 'mysql';
  }
  if (process.env.MONGODB_URI?.trim()) {
    return 'mongo';
  }
  return 'memory';
}

function normalizeAdapterKind(raw: unknown): DbAdapterKind {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'postgres' || s === 'postgresql') return 'postgres';
  if (s === 'mongo') return 'mongo';
  if (s === 'mysql') return 'mysql';
  return 'memory';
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
      redisEnabled: Boolean(process.env.REDIS_URL?.trim() || process.env.REDIS_HOST?.trim()),
      redisHost: process.env.REDIS_HOST?.trim() || '',
      redisPort: Number(process.env.REDIS_PORT || 6379) || 6379,
      redisDb: Number(process.env.REDIS_DB || 0) || 0,
      redisTls: process.env.REDIS_TLS === 'true',
      sheetsEnabled: false,
      sheetsTabPrefix: 'SA_',
      sheetsSyncIntervalMinutes: 15,
      lastTests: {},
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
          postgresTls: typeof parsed.postgresTls === 'boolean' ? parsed.postgresTls : this.data.postgresTls,
          redisEnabled: typeof parsed.redisEnabled === 'boolean' ? parsed.redisEnabled : this.data.redisEnabled,
          redisHost: typeof parsed.redisHost === 'string' ? parsed.redisHost : this.data.redisHost,
          redisPort: typeof parsed.redisPort === 'number' && parsed.redisPort > 0 ? parsed.redisPort : this.data.redisPort,
          redisDb: typeof parsed.redisDb === 'number' && parsed.redisDb >= 0 ? parsed.redisDb : this.data.redisDb,
          redisPasswordEncrypted:
            typeof parsed.redisPasswordEncrypted === 'string' ? parsed.redisPasswordEncrypted : undefined,
          redisUrlEncrypted:
            typeof parsed.redisUrlEncrypted === 'string' ? parsed.redisUrlEncrypted : undefined,
          redisTls: typeof parsed.redisTls === 'boolean' ? parsed.redisTls : this.data.redisTls,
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
          lastTests: parsed.lastTests && typeof parsed.lastTests === 'object' ? parsed.lastTests : {},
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
    const envUri = process.env.MONGODB_URI?.trim() || '';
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
    return {
      host: process.env.MYSQL_HOST?.trim() || this.data.mysqlHost?.trim() || '',
      port: Number(process.env.MYSQL_PORT || 0) || this.data.mysqlPort || 3306,
      database: process.env.MYSQL_DATABASE?.trim() || this.data.mysqlDatabase?.trim() || 'time_db',
      user: process.env.MYSQL_USER?.trim() || this.data.mysqlUser?.trim() || '',
      password: process.env.MYSQL_PASSWORD || this.safeDecrypt(this.data.mysqlPasswordEncrypted),
      tls: process.env.MYSQL_TLS === 'true' || Boolean(this.data.mysqlTls),
    };
  }

  getDecryptedPostgresConfig(): {
    uri: string;
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
    tls: boolean;
  } {
    const envUri = process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URI?.trim() || '';
    const storedUri = this.safeDecrypt(this.data.postgresUriEncrypted);
    return {
      uri: envUri || storedUri,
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

  status(): PublicServerConfigStatus {
    const mongo = this.getDecryptedMongoConfig();
    const mysql = this.getDecryptedMysqlConfig();
    const pg = this.getDecryptedPostgresConfig();
    const redisUrl = process.env.REDIS_URL?.trim() || this.safeDecrypt(this.data.redisUrlEncrypted);
    const redisPass = process.env.REDIS_PASSWORD || this.safeDecrypt(this.data.redisPasswordEncrypted);
    const sheets = this.getDecryptedSheetsConfig();

    const envDbOverride = Boolean(
      process.env.DB_ADAPTER?.trim() ||
        process.env.MONGODB_URI?.trim() ||
        process.env.MYSQL_HOST?.trim() ||
        process.env.DATABASE_URL?.trim() ||
        process.env.POSTGRES_HOST?.trim(),
    );
    const envRedisOverride = Boolean(process.env.REDIS_URL?.trim() || process.env.REDIS_HOST?.trim());
    const envSheetsOverride = Boolean(
      process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim() || process.env.GOOGLE_SHEETS_CREDENTIALS_JSON?.trim(),
    );

    return {
      setupLocked: this.data.setupLocked,
      dbAdapter: this.getActiveAdapter(),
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
      postgresTls: pg.tls,
      redisEnabled: Boolean(envRedisOverride || this.data.redisEnabled),
      redisHost: process.env.REDIS_HOST?.trim() || this.data.redisHost || '',
      redisPort: Number(process.env.REDIS_PORT || 0) || this.data.redisPort || 6379,
      redisDb: Number(process.env.REDIS_DB ?? this.data.redisDb ?? 0) || 0,
      redisHasPassword: Boolean(redisPass),
      redisHasUrl: Boolean(redisUrl),
      redisUrlMasked: redisUrl ? maskConnectionUri(redisUrl) : undefined,
      redisTls: process.env.REDIS_TLS === 'true' || Boolean(this.data.redisTls),
      sheetsEnabled: sheets.enabled,
      sheetsSpreadsheetId: sheets.spreadsheetId,
      sheetsServiceAccountEmail: sheets.serviceAccountEmail,
      sheetsHasPrivateKey: Boolean(sheets.privateKeyJson),
      sheetsTabPrefix: sheets.tabPrefix,
      sheetsSyncIntervalMinutes: sheets.syncIntervalMinutes,
      envOverrides: {
        database: envDbOverride,
        redis: envRedisOverride,
        googleSheets: envSheetsOverride,
      },
      lastTests: this.data.lastTests ?? {},
    };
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
    postgresHost?: string;
    postgresPort?: number;
    postgresDatabase?: string;
    postgresUser?: string;
    postgresPassword?: string;
    postgresTls?: boolean;
    lockSetup?: boolean;
  }): void {
    this.data.dbAdapter = normalizeAdapterKind(opts.adapter);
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
    if (opts.lockSetup) {
      this.data.setupLocked = true;
    }
    this.data.updatedAtUtc = new Date().toISOString();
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

  clearServiceConfig(service: 'database' | 'redis' | 'google_sheets'): void {
    if (service === 'database') {
      this.data.dbAdapter = 'memory';
      this.data.mongoUriEncrypted = undefined;
      this.data.mysqlHost = '';
      this.data.mysqlUser = '';
      this.data.mysqlPasswordEncrypted = undefined;
      this.data.mysqlTls = false;
      this.data.postgresHost = '';
      this.data.postgresUser = '';
      this.data.postgresPasswordEncrypted = undefined;
      this.data.postgresUriEncrypted = undefined;
      this.data.postgresTls = false;
      if (this.data.lastTests) delete this.data.lastTests.database;
    } else if (service === 'redis') {
      this.data.redisEnabled = false;
      this.data.redisHost = '';
      this.data.redisPort = 6379;
      this.data.redisDb = 0;
      this.data.redisPasswordEncrypted = undefined;
      this.data.redisUrlEncrypted = undefined;
      this.data.redisTls = false;
      if (this.data.lastTests) delete this.data.lastTests.redis;
    } else if (service === 'google_sheets') {
      this.data.sheetsEnabled = false;
      this.data.sheetsSpreadsheetId = '';
      this.data.sheetsServiceAccountEmail = '';
      this.data.sheetsPrivateKeyEncrypted = undefined;
      if (this.data.lastTests) delete this.data.lastTests.googleSheets;
    }
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
  }

  recordConnectionTest(
    service: 'database' | 'redis' | 'googleSheets',
    telemetry: ConnectionTestTelemetry,
  ): void {
    if (!this.data.lastTests) this.data.lastTests = {};
    this.data.lastTests[service] = telemetry;
    this.data.updatedAtUtc = new Date().toISOString();
    this.persist();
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
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), { mode: 0o600 });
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
