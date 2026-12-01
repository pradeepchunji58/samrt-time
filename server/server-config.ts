import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { FieldCipher } from './crypto.ts';

export type DbAdapterKind = 'memory' | 'mongo' | 'mysql';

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
  if (envAdapter === 'mysql' || envAdapter === 'mongo' || envAdapter === 'memory') {
    return envAdapter;
  }
  if (process.env.MYSQL_HOST?.trim() || process.env.MYSQL_URI?.trim()) {
    return 'mysql';
  }
  if (process.env.MONGODB_URI?.trim()) {
    return 'mongo';
  }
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
      smtpPasswordsEncrypted: {},
      updatedAtUtc: new Date().toISOString(),
    };
    if (fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<StoredServerConfig>;
        const parsedAdapter =
          parsed.dbAdapter === 'mysql' || parsed.dbAdapter === 'mongo' || parsed.dbAdapter === 'memory'
            ? parsed.dbAdapter
            : this.data.dbAdapter;
        this.data = {
          setupLocked: Boolean(parsed.setupLocked),
          dbAdapter: parsedAdapter,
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

  isLocked(): boolean {
    return this.data.setupLocked;
  }

  getDecryptedMongoConfig(): { adapter: DbAdapterKind; mongoDb: string; mongoUri: string } {
    let mongoUri = process.env.MONGODB_URI?.trim() || '';
    if (this.data.mongoUriEncrypted) {
      try {
        mongoUri = this.cipher.decrypt(this.data.mongoUriEncrypted);
      } catch {
        // fallback to env if key changed
      }
    }
    return {
      adapter: this.data.dbAdapter,
      mongoDb: this.data.mongoDb,
      mongoUri,
    };
  }

  getDecryptedMysqlConfig(): {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
  } {
    let password = process.env.MYSQL_PASSWORD || '';
    if (this.data.mysqlPasswordEncrypted) {
      try {
        password = this.cipher.decrypt(this.data.mysqlPasswordEncrypted);
      } catch {
        // fallback to env if key changed
      }
    }
    return {
      host: this.data.mysqlHost?.trim() || process.env.MYSQL_HOST?.trim() || '',
      port: this.data.mysqlPort || Number(process.env.MYSQL_PORT || 3306) || 3306,
      database: this.data.mysqlDatabase?.trim() || process.env.MYSQL_DATABASE?.trim() || 'time_db',
      user: this.data.mysqlUser?.trim() || process.env.MYSQL_USER?.trim() || '',
      password,
    };
  }

  status(): PublicServerConfigStatus {
    let uriMasked: string | undefined;
    let hasMongoUri = Boolean(this.data.mongoUriEncrypted || process.env.MONGODB_URI?.trim());
    if (this.data.mongoUriEncrypted) {
      try {
        uriMasked = maskConnectionUri(this.cipher.decrypt(this.data.mongoUriEncrypted));
      } catch {
        hasMongoUri = false;
      }
    } else if (process.env.MONGODB_URI?.trim()) {
      uriMasked = maskConnectionUri(process.env.MONGODB_URI.trim());
    }
    let mysqlHasPassword = Boolean(this.data.mysqlPasswordEncrypted || process.env.MYSQL_PASSWORD);
    if (this.data.mysqlPasswordEncrypted) {
      try {
        this.cipher.decrypt(this.data.mysqlPasswordEncrypted);
      } catch {
        mysqlHasPassword = Boolean(process.env.MYSQL_PASSWORD);
      }
    }
    return {
      setupLocked: this.data.setupLocked,
      dbAdapter: this.data.dbAdapter,
      mongoDb: this.data.mongoDb,
      hasMongoUri,
      uriMasked,
      mysqlHost: this.data.mysqlHost || process.env.MYSQL_HOST?.trim() || '',
      mysqlPort: this.data.mysqlPort || 3306,
      mysqlDatabase: this.data.mysqlDatabase || 'time_db',
      mysqlUser: this.data.mysqlUser || process.env.MYSQL_USER?.trim() || '',
      mysqlHasPassword,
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
    lockSetup?: boolean;
  }): void {
    this.data.dbAdapter = opts.adapter === 'mongo' || opts.adapter === 'mysql' ? opts.adapter : 'memory';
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
    if (opts.lockSetup) {
      this.data.setupLocked = true;
    }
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
