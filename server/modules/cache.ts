import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { Redis, type RedisOptions } from 'ioredis';
import {
  InMemoryRealtimePublisher,
  type LocationTrailPoint,
  type RealtimeMessage,
  type RealtimePublisher,
} from './monitoring.ts';

export type { LocationTrailPoint };

export type CacheEntityKind =
  | 'employees_list'
  | 'worksites_list'
  | 'attendance_list'
  | 'lists'
  | 'dashboard'
  | 'attendance_dashboard'
  | 'monitoring_snapshot'
  | 'dashboards'
  | 'company_settings'
  | 'company'
  | 'rbac_matrix'
  | 'settings'
  | 'employee_pii'
  | 'session'
  | 'rate_limit'
  | 'lock';

export type ConnectionFailureType =
  | 'timeout'
  | 'refused'
  | 'certificate'
  | 'authentication'
  | 'dns'
  | 'unknown';

export interface ConnectionTestStep {
  step: string;
  label: string;
  ok: boolean;
  durationMs: number;
  detail?: string;
  errorType?: ConnectionFailureType;
  advice?: string;
}

export function sanitizeConnectionMessage(raw: string): string {
  return (raw || '').replace(/\/\/[^@/\s]+@/g, '//****:****@');
}

export function classifyConnectionError(
  err: unknown,
  context: 'redis' | 'postgres' | 'network' = 'network',
): { errorType: ConnectionFailureType; message: string; advice: string } {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const code = String((err as { code?: unknown } | null)?.code || '').toUpperCase();
  const message = sanitizeConnectionMessage(raw);
  const lower = `${code} ${message}`.toLowerCase();

  if (
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'ENODATA' ||
    lower.includes('enotfound') ||
    lower.includes('getaddrinfo') ||
    lower.includes('dns')
  ) {
    return {
      errorType: 'dns',
      message,
      advice: 'DNS resolution failed. Check that the hostname in the URL/host field is spelled correctly and resolvable from this server.',
    };
  }

  if (code === 'ECONNREFUSED' || lower.includes('econnrefused') || lower.includes('connection refused')) {
    return {
      errorType: 'refused',
      message,
      advice:
        context === 'redis'
          ? 'Connection refused by Redis. Verify the port, TLS mode (redis:// vs rediss://), and confirm the Redis instance allows connections from this server.'
          : 'Connection refused by PostgreSQL. Verify the host, port, and confirm the database or pooler accepts connections from this server.',
    };
  }

  if (
    code.includes('CERT') ||
    code.startsWith('ERR_TLS') ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
    lower.includes('self signed') ||
    lower.includes('self-signed') ||
    lower.includes('unable to verify') ||
    lower.includes('certificate') ||
    lower.includes('wrong version number') ||
    lower.includes('tls handshake') ||
    lower.includes('ssl')
  ) {
    return {
      errorType: 'certificate',
      message,
      advice:
        context === 'redis'
          ? 'TLS certificate verification failed. Provide the CA certificate via REDIS_CA_CERT, or enable the admin-only "Allow self-signed certificate" option if required.'
          : 'TLS certificate verification failed. Provide the CA certificate via POSTGRES_CA_CERT, or enable the admin-only "Allow self-signed certificate" option if using a self-signed certificate.',
    };
  }

  if (
    code === '28P01' ||
    code === '28000' ||
    lower.includes('wrongpass') ||
    lower.includes('noauth') ||
    lower.includes('invalid password') ||
    lower.includes('password authentication failed') ||
    lower.includes('authentication failed') ||
    lower.includes('invalid username-password') ||
    lower.includes('err auth') ||
    lower.includes('acl')
  ) {
    return {
      errorType: 'authentication',
      message,
      advice: 'Authentication failed. Re-enter the username, password, or token and check database/ACL permissions.',
    };
  }

  if (
    code === 'ETIMEDOUT' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code === 'ECONNABORTED' ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes("stream isn't writeable") ||
    lower.includes('connection terminated unexpectedly') ||
    lower.includes('connection is closed') ||
    lower.includes('reached the max retries')
  ) {
    return {
      errorType: 'timeout',
      message,
      advice:
        'Connection timed out. The provider firewall or IP allowlist may be blocking this server’s IP address, or a TLS/plain-text mismatch is stalling the handshake.',
    };
  }

  return {
    errorType: 'unknown',
    message,
    advice: 'Verify host, port, TLS settings, and that the cloud provider allows traffic from this server.',
  };
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  const timeoutMs = Math.max(50, ms);
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(
        Object.assign(new Error(`${label} timed out after ${timeoutMs}ms`), {
          code: 'ETIMEDOUT',
        }),
      );
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function loadOptionalCaCert(envNames: string[]): string | undefined {
  for (const name of envNames) {
    const raw = process.env[name]?.trim();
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

export const CACHE_BLOCKED_ENTITIES = new Set<string>([
  'documents',
  'stored_documents',
  'asset_documents',
  'document_files',
  'binary',
  'files',
  'passwords',
  'secrets',
  'tokens',
  'refresh_tokens',
  'vault_secrets',
  'raw_files',
]);

export const ENTITY_TTL_SECONDS: Record<CacheEntityKind, number> = {
  employees_list: 45,
  worksites_list: 45,
  attendance_list: 45,
  lists: 45,
  dashboard: 20,
  attendance_dashboard: 20,
  monitoring_snapshot: 15,
  dashboards: 20,
  company_settings: 300,
  company: 300,
  rbac_matrix: 300,
  settings: 300,
  employee_pii: 15,
  session: 1800,
  rate_limit: 300,
  lock: 60,
};

export interface CacheKeyParts {
  env?: string;
  companyId: string;
  entity: string;
  permissionVersion: number | string;
  query?: unknown;
}

export function isBlockedCacheEntity(entity: string): boolean {
  const norm = (entity || '').trim().toLowerCase();
  if (!norm) return true;
  if (CACHE_BLOCKED_ENTITIES.has(norm)) return true;
  if (
    norm.includes('password') ||
    norm.includes('secret') ||
    norm.includes('private_key') ||
    norm.includes('binary') ||
    norm.includes('file_bytes') ||
    norm === 'document' ||
    norm === 'documents'
  ) {
    return true;
  }
  return false;
}

function stableStringify(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) {
    return `[${val.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(val as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

export function hashCacheQuery(query?: unknown): string {
  const canonical = stableStringify(query ?? {});
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function getCacheEnvName(): string {
  return (process.env.APP_ENV || process.env.NODE_ENV || 'dev').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
}

export function buildTenantCacheKey(parts: CacheKeyParts): string {
  if (isBlockedCacheEntity(parts.entity)) {
    throw new Error(`Cache policy violation: entity "${parts.entity}" is forbidden from caching`);
  }
  const env = (parts.env || getCacheEnvName()).replace(/:/g, '_');
  const companyId = (parts.companyId || '_global_').replace(/:/g, '_');
  const entity = parts.entity.replace(/:/g, '_');
  const permVer = String(parts.permissionVersion ?? 1).replace(/:/g, '_');
  const queryHash = hashCacheQuery(parts.query);
  return `sa:${env}:${companyId}:${entity}:pv${permVer}:${queryHash}`;
}

export function buildCompanyPrefix(companyId: string, env = getCacheEnvName()): string {
  return `sa:${env.replace(/:/g, '_')}:${companyId.replace(/:/g, '_')}:`;
}

export function getTtlForEntity(entity: string): number {
  const norm = entity.trim() as CacheEntityKind;
  return ENTITY_TTL_SECONDS[norm] ?? 45;
}

export interface CacheStatsSnapshot {
  adapter: 'memory' | 'redis';
  configured: boolean;
  connected: boolean;
  fallbackActive: boolean;
  circuitOpen: boolean;
  circuitOpenUntilUtc?: string;
  consecutiveFailures: number;
  hits: number;
  misses: number;
  sets: number;
  deletes: number;
  errors: number;
  fallbacks: number;
  hitRate: number;
  latencyMs: number | null;
  lastError?: string;
  lastCheckedAtUtc?: string;
}

export interface CacheProvider {
  readonly kind: 'memory' | 'redis';
  get<T = unknown>(key: string): Promise<T | null>;
  set<T = unknown>(key: string, value: T, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  delByPrefix(prefix: string): Promise<number>;
  incr(key: string, ttlSeconds: number): Promise<number>;
  setNx(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  ping(): Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  close(): Promise<void>;
}

interface MemoryEntry {
  value: string;
  expiresAtMs: number;
}

export class MemoryCacheProvider implements CacheProvider {
  readonly kind = 'memory' as const;
  private readonly store = new Map<string, MemoryEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = 10_000) {
    this.maxEntries = maxEntries;
  }

  private pruneIfExpired(key: string): MemoryEntry | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAtMs) {
      this.store.delete(key);
      return null;
    }
    return entry;
  }

  async get<T = unknown>(key: string): Promise<T | null> {
    const entry = this.pruneIfExpired(key);
    if (!entry) return null;
    try {
      return JSON.parse(entry.value) as T;
    } catch {
      return null;
    }
  }

  async set<T = unknown>(key: string, value: T, ttlSeconds: number): Promise<void> {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const firstKey = this.store.keys().next().value;
      if (firstKey !== undefined) this.store.delete(firstKey);
    }
    const ttlMs = Math.max(1, ttlSeconds) * 1000;
    this.store.set(key, {
      value: JSON.stringify(value),
      expiresAtMs: Date.now() + ttlMs,
    });
  }

  async del(key: string): Promise<void> {
    this.store.delete(key);
  }

  async delByPrefix(prefix: string): Promise<number> {
    let count = 0;
    for (const k of Array.from(this.store.keys())) {
      if (k.startsWith(prefix)) {
        this.store.delete(k);
        count++;
      }
    }
    return count;
  }

  async incr(key: string, ttlSeconds: number): Promise<number> {
    const existing = this.pruneIfExpired(key);
    const next = existing ? (Number(JSON.parse(existing.value)) || 0) + 1 : 1;
    const expiresAtMs = existing ? existing.expiresAtMs : Date.now() + Math.max(1, ttlSeconds) * 1000;
    this.store.set(key, { value: JSON.stringify(next), expiresAtMs });
    return next;
  }

  async setNx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    const existing = this.pruneIfExpired(key);
    if (existing) return false;
    this.store.set(key, {
      value: JSON.stringify(value),
      expiresAtMs: Date.now() + Math.max(1, ttlSeconds) * 1000,
    });
    return true;
  }

  async ping(): Promise<{ ok: boolean; latencyMs: number }> {
    return { ok: true, latencyMs: 0 };
  }

  async close(): Promise<void> {
    this.store.clear();
  }
}

export interface RedisConnectionOptions {
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  db?: number;
  tls?: boolean;
  allowSelfSigned?: boolean;
  url?: string;
}

export interface ParsedRedisOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db: number;
  tls: boolean;
  tlsOptions?: tls.ConnectionOptions;
  connectTimeoutMs: number;
  commandTimeoutMs: number;
}

export function sanitizeRedisError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return sanitizeConnectionMessage(msg);
}

export function parseRedisConnectionOptions(opts: RedisConnectionOptions): ParsedRedisOptions {
  const connectTimeoutMs = Number(process.env.REDIS_CONNECT_TIMEOUT_MS || 3000) || 3000;
  const commandTimeoutMs = Number(process.env.REDIS_COMMAND_TIMEOUT_MS || 1000) || 1000;
  const ca = loadOptionalCaCert(['REDIS_CA_CERT']);
  const allowSelfSigned = Boolean(opts.allowSelfSigned) || process.env.REDIS_ALLOW_SELF_SIGNED === 'true';

  let host = opts.host?.trim() || '127.0.0.1';
  let port = Number(opts.port) || 6379;
  let username = opts.username?.trim() || undefined;
  let password = opts.password || undefined;
  let db = Number.isFinite(opts.db) && (opts.db ?? 0) >= 0 ? Math.floor(opts.db ?? 0) : 0;
  let useTls = Boolean(opts.tls);

  if (opts.url && opts.url.trim()) {
    let parsed: URL;
    try {
      parsed = new URL(opts.url.trim());
    } catch {
      throw new Error('Invalid Redis URL format. Expected redis:// or rediss:// URL.');
    }
    if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
      throw new Error(`Unsupported Redis URL scheme "${parsed.protocol}". Expected redis:// or rediss://.`);
    }
    // rediss:// ALWAYS requires TLS with SNI servername — never fall back to plain TCP
    if (parsed.protocol === 'rediss:') {
      useTls = true;
    }
    if (parsed.hostname) {
      host = parsed.hostname;
    }
    if (parsed.port) {
      const p = Number(parsed.port);
      if (Number.isInteger(p) && p > 0 && p <= 65535) {
        port = p;
      }
    }
    if (parsed.username) {
      username = decodeURIComponent(parsed.username);
    }
    if (parsed.password) {
      password = decodeURIComponent(parsed.password);
    }
    const dbMatch = parsed.pathname.match(/^\/(\d+)/);
    if (dbMatch) {
      db = Math.max(0, Math.min(15, Number(dbMatch[1])));
    }
  }

  const tlsOptions: tls.ConnectionOptions | undefined = useTls
    ? {
        ...(net.isIP(host) ? {} : { servername: host }),
        rejectUnauthorized: !allowSelfSigned,
        ...(ca ? { ca } : {}),
      }
    : undefined;

  return {
    host,
    port,
    username,
    password,
    db,
    tls: useTls,
    tlsOptions,
    connectTimeoutMs,
    commandTimeoutMs,
  };
}

export function buildIoredisOptions(opts: RedisConnectionOptions, lazyConnect = true): RedisOptions {
  const parsed = parseRedisConnectionOptions(opts);
  return {
    host: parsed.host,
    port: parsed.port,
    ...(parsed.username ? { username: parsed.username } : {}),
    ...(parsed.password ? { password: parsed.password } : {}),
    db: parsed.db,
    lazyConnect,
    connectTimeout: parsed.connectTimeoutMs,
    commandTimeout: parsed.commandTimeoutMs,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: (times: number) => {
      if (times > 5) return null;
      return Math.min(times * 250, 3000);
    },
    ...(parsed.tlsOptions ? { tls: parsed.tlsOptions } : {}),
  };
}

export function createRedisClient(opts: RedisConnectionOptions, lazyConnect = true): Redis {
  const client = new Redis(buildIoredisOptions(opts, lazyConnect));
  client.on('error', () => {
    // Prevent unhandled 'error' event crashes
  });
  return client;
}

export class RedisCircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private consecutiveFailures = 0;
  private openUntilMs = 0;
  private lastError?: string;

  constructor(failureThreshold = 3, cooldownMs = 30_000) {
    this.failureThreshold = failureThreshold;
    this.cooldownMs = cooldownMs;
  }

  isOpen(nowMs = Date.now()): boolean {
    return this.openUntilMs > nowMs;
  }

  canAttempt(nowMs = Date.now()): boolean {
    return nowMs >= this.openUntilMs;
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.openUntilMs = 0;
    this.lastError = undefined;
  }

  recordFailure(err?: unknown, nowMs = Date.now()): boolean {
    this.consecutiveFailures += 1;
    if (err !== undefined) {
      this.lastError = sanitizeRedisError(err);
    }
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.openUntilMs = nowMs + this.cooldownMs;
      return true;
    }
    return false;
  }

  tripOpen(err?: unknown, nowMs = Date.now()): void {
    this.consecutiveFailures = Math.max(this.consecutiveFailures + 1, this.failureThreshold);
    if (err !== undefined) {
      this.lastError = sanitizeRedisError(err);
    }
    this.openUntilMs = nowMs + this.cooldownMs;
  }

  reset(): void {
    this.consecutiveFailures = 0;
    this.openUntilMs = 0;
    this.lastError = undefined;
  }

  getState(nowMs = Date.now()): {
    open: boolean;
    consecutiveFailures: number;
    openUntilMs: number;
    openUntilUtc?: string;
    lastError?: string;
  } {
    const open = this.isOpen(nowMs);
    return {
      open,
      consecutiveFailures: this.consecutiveFailures,
      openUntilMs: open ? this.openUntilMs : 0,
      ...(open ? { openUntilUtc: new Date(this.openUntilMs).toISOString() } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }
}

export class RedisCacheProvider implements CacheProvider {
  readonly kind = 'redis' as const;
  private readonly client: Redis;
  private readonly connectTimeoutMs: number;
  private readonly commandTimeoutMs: number;

  constructor(opts: RedisConnectionOptions) {
    const parsed = parseRedisConnectionOptions(opts);
    this.connectTimeoutMs = parsed.connectTimeoutMs;
    this.commandTimeoutMs = parsed.commandTimeoutMs;
    this.client = createRedisClient(opts, true);
  }

  private waitForReadyState(): Promise<void> {
    if (this.client.status === 'ready') return Promise.resolve();
    const waitMs = this.connectTimeoutMs + 250;
    return withTimeout(
      new Promise<void>((resolve, reject) => {
        const onReady = () => {
          cleanup();
          resolve();
        };
        const onError = (err: Error) => {
          cleanup();
          reject(err);
        };
        const onClose = () => {
          cleanup();
          reject(new Error('Redis connection closed before ready'));
        };
        const cleanup = () => {
          this.client.off('ready', onReady);
          this.client.off('error', onError);
          this.client.off('close', onClose);
          this.client.off('end', onClose);
        };
        this.client.once('ready', onReady);
        this.client.once('error', onError);
        this.client.once('close', onClose);
        this.client.once('end', onClose);
        if (this.client.status === 'wait' || this.client.status === 'end' || this.client.status === 'close') {
          this.client.connect().catch(onError);
        }
      }),
      waitMs,
      'Redis connect',
    );
  }

  private async ensureReady(): Promise<void> {
    if (this.client.status === 'ready') return;
    await this.waitForReadyState();
  }

  private exec<T>(fn: () => Promise<T>, label = 'Redis command'): Promise<T> {
    return withTimeout(fn(), this.commandTimeoutMs + 250, label);
  }

  async get<T = unknown>(key: string): Promise<T | null> {
    await this.ensureReady();
    const raw = await this.exec(() => this.client.get(key), 'Redis GET');
    if (raw === null) return null;
    return JSON.parse(raw) as T;
  }

  async set<T = unknown>(key: string, value: T, ttlSeconds: number): Promise<void> {
    await this.ensureReady();
    const serialized = JSON.stringify(value);
    const ttl = Math.max(1, Math.round(ttlSeconds));
    await this.exec(() => this.client.set(key, serialized, 'EX', ttl), 'Redis SET');
  }

  async del(key: string): Promise<void> {
    await this.ensureReady();
    await this.exec(() => this.client.del(key), 'Redis DEL');
  }

  async delByPrefix(prefix: string): Promise<number> {
    await this.ensureReady();
    let deleted = 0;
    let cursor = '0';
    do {
      const [nextCursor, keys] = await this.exec(
        () => this.client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 200),
        'Redis SCAN',
      );
      cursor = nextCursor;
      if (keys.length > 0) {
        deleted += await this.exec(() => this.client.del(...keys), 'Redis DEL');
      }
    } while (cursor !== '0');
    return deleted;
  }

  async incr(key: string, ttlSeconds: number): Promise<number> {
    await this.ensureReady();
    const n = await this.exec(() => this.client.incr(key), 'Redis INCR');
    if (n === 1) {
      await this.exec(() => this.client.expire(key, Math.max(1, Math.round(ttlSeconds))), 'Redis EXPIRE');
    }
    return n;
  }

  async setNx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    await this.ensureReady();
    const res = await this.exec(
      () => this.client.set(key, JSON.stringify(value), 'EX', Math.max(1, Math.round(ttlSeconds)), 'NX'),
      'Redis SETNX',
    );
    return res === 'OK';
  }

  async ping(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      await this.ensureReady();
      const pong = await this.exec(() => this.client.ping(), 'Redis PING');
      return { ok: pong === 'PONG', latencyMs: Date.now() - start };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - start, error: sanitizeRedisError(err) };
    }
  }

  async close(): Promise<void> {
    try {
      await withTimeout(this.client.quit(), 800, 'Redis quit');
    } catch {
      this.client.disconnect();
    }
  }
}

function testTcpConnect(host: string, port: number, timeoutMs: number): Promise<void> {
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
      finish(Object.assign(new Error(`TCP connection to ${host}:${port} timed out after ${timeoutMs}ms`), { code: 'ETIMEDOUT' }));
    });
    socket.once('connect', () => finish());
    socket.once('error', (err) => finish(err));
  });
}

function testTlsHandshake(host: string, port: number, tlsOptions: tls.ConnectionOptions, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host,
      port,
      ...tlsOptions,
    });
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };
    socket.setTimeout(timeoutMs, () => {
      finish(Object.assign(new Error(`TLS handshake with ${host}:${port} timed out after ${timeoutMs}ms`), { code: 'ETIMEDOUT' }));
    });
    socket.once('secureConnect', () => finish());
    socket.once('error', (err) => finish(err));
  });
}

export async function testRedisConnection(opts: RedisConnectionOptions): Promise<{
  ok: boolean;
  latencyMs: number;
  error?: string;
  errorType?: ConnectionFailureType;
  advice?: string;
  steps: ConnectionTestStep[];
}> {
  const totalStart = Date.now();
  const steps: ConnectionTestStep[] = [];
  let parsed: ParsedRedisOptions;
  try {
    parsed = parseRedisConnectionOptions(opts);
  } catch (err) {
    const classified = classifyConnectionError(err, 'redis');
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
      const lookup = await withTimeout(dns.lookup(parsed.host), 2500, 'Redis DNS lookup');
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
    const classified = classifyConnectionError(err, 'redis');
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
    await testTcpConnect(resolvedHost, parsed.port, parsed.connectTimeoutMs);
    steps.push({
      step: 'tcp',
      label: 'TCP connect',
      ok: true,
      durationMs: Date.now() - tcpStart,
      detail: `${resolvedHost}:${parsed.port}`,
    });
  } catch (err) {
    const classified = classifyConnectionError(err, 'redis');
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

  // Step 3: TLS handshake (when TLS/rediss is active)
  if (parsed.tls && parsed.tlsOptions) {
    const tlsStart = Date.now();
    try {
      await testTlsHandshake(parsed.host, parsed.port, parsed.tlsOptions, parsed.connectTimeoutMs);
      steps.push({
        step: 'tls',
        label: 'TLS handshake',
        ok: true,
        durationMs: Date.now() - tlsStart,
        detail: `SNI=${parsed.host}, verify=${parsed.tlsOptions.rejectUnauthorized ? 'strict' : 'allow-self-signed'}`,
      });
    } catch (err) {
      const classified = classifyConnectionError(err, 'redis');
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
      detail: 'Skipped (plain TCP redis://)',
    });
  }

  // Step 4-6: Runtime client factory -> AUTH, PING, SET/GET/DEL
  const client = createRedisClient(opts, true);
  let lastSocketErr: unknown = null;
  client.on('error', (err) => {
    lastSocketErr = err;
  });
  try {
    const authStart = Date.now();
    try {
      await withTimeout(client.connect(), parsed.connectTimeoutMs + 300, 'Redis connect/auth');
      // Verify AUTH actually succeeded via PING if needed
      const pong = await withTimeout(client.ping(), parsed.commandTimeoutMs + 300, 'Redis PING');
      const authAndPingMs = Date.now() - authStart;
      if (pong !== 'PONG') {
        throw new Error(`Unexpected PING reply: ${String(pong)}`);
      }
      steps.push({
        step: 'auth',
        label: 'Authentication',
        ok: true,
        durationMs: authAndPingMs,
        detail: parsed.password ? 'Credentials verified' : 'No password configured',
      });
      steps.push({
        step: 'ping',
        label: 'PING',
        ok: true,
        durationMs: authAndPingMs,
        detail: 'PONG',
      });
    } catch (err) {
      const effectiveErr =
        lastSocketErr && /connection is closed/i.test(err instanceof Error ? err.message : String(err))
          ? lastSocketErr
          : err;
      const classified = classifyConnectionError(effectiveErr, 'redis');
      const dur = Date.now() - authStart;
      const detail =
        classified.errorType === 'timeout' && /connection is closed/i.test(classified.message)
          ? `Redis server did not respond within ${dur}ms (handshake/command timed out)`
          : classified.message;
      steps.push({
        step: classified.errorType === 'authentication' ? 'auth' : 'ping',
        label: classified.errorType === 'authentication' ? 'Authentication' : 'PING',
        ok: false,
        durationMs: dur,
        detail,
        errorType: classified.errorType,
      });
      return {
        ok: false,
        latencyMs: Date.now() - totalStart,
        error: detail,
        errorType: classified.errorType,
        advice: classified.advice,
        steps,
      };
    }

    const rwStart = Date.now();
    const probeKey = `sa:healthcheck:${crypto.randomUUID()}`;
    const probeVal = `ok:${Date.now()}`;
    try {
      await withTimeout(client.set(probeKey, probeVal, 'EX', 15), parsed.commandTimeoutMs + 250, 'Redis SET');
      const got = await withTimeout(client.get(probeKey), parsed.commandTimeoutMs + 250, 'Redis GET');
      await withTimeout(client.del(probeKey), parsed.commandTimeoutMs + 250, 'Redis DEL');
      if (got !== probeVal) {
        throw new Error('Redis GET probe value mismatch');
      }
      steps.push({
        step: 'write_read_del',
        label: 'SET / GET / DEL test key',
        ok: true,
        durationMs: Date.now() - rwStart,
        detail: 'Short-lived test key written, verified, and deleted',
      });
    } catch (err) {
      const classified = classifyConnectionError(err, 'redis');
      steps.push({
        step: 'write_read_del',
        label: 'SET / GET / DEL test key',
        ok: false,
        durationMs: Date.now() - rwStart,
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
      steps,
    };
  } finally {
    try {
      await withTimeout(client.quit(), 600, 'Redis quit');
    } catch {
      client.disconnect();
    }
  }
}

export interface RedisCallLog {
  op: string;
  durationMs: number;
  outcome: 'ok' | 'skipped_circuit_open' | 'disabled' | 'timeout' | 'error';
  detail?: string;
}

export class ResilientCacheService {
  private readonly fallback = new MemoryCacheProvider();
  private readonly circuitBreaker = new RedisCircuitBreaker(3, 30_000);
  private primary: CacheProvider;
  private redisConfigured = false;
  private connected = false;
  private fallbackActive = false;
  private lastError: string | undefined;
  private lastLatencyMs: number | null = null;
  private lastCheckedAtUtc: string | undefined;
  private hits = 0;
  private misses = 0;
  private sets = 0;
  private deletes = 0;
  private errors = 0;
  private fallbacks = 0;
  private readonly inflight = new Map<string, Promise<unknown>>();
  private onStatusChange?: (snapshot: CacheStatsSnapshot) => void;

  constructor(redisOpts?: RedisConnectionOptions | null) {
    if (redisOpts && (redisOpts.url || redisOpts.host)) {
      this.redisConfigured = true;
      this.primary = new RedisCacheProvider(redisOpts);
    } else {
      this.redisConfigured = false;
      this.primary = this.fallback;
      this.connected = true;
    }
  }

  setOnStatusChange(cb: (snapshot: CacheStatsSnapshot) => void): void {
    this.onStatusChange = cb;
  }

  private emitStatusChange(): void {
    if (this.onStatusChange) {
      try {
        this.onStatusChange(this.getStats());
      } catch {
        // ignore listener errors
      }
    }
  }

  getCircuitBreakerState() {
    return this.circuitBreaker.getState();
  }

  isConfigured(): boolean {
    return this.redisConfigured;
  }

  async ping(timeoutMs = 2500): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    if (!this.redisConfigured || this.primary === this.fallback) {
      return { ok: true, latencyMs: 0 };
    }
    if (!this.circuitBreaker.canAttempt()) {
      return {
        ok: false,
        latencyMs: 0,
        error: this.lastError || 'Circuit breaker open; skipping Redis ping',
      };
    }
    const res = await withTimeout(this.primary.ping(), timeoutMs, 'Redis ping').catch((err) => ({
      ok: false,
      latencyMs: timeoutMs,
      error: sanitizeRedisError(err),
    }));
    if (res.ok) {
      this.markRedisSuccess();
    } else {
      this.markRedisFailure(res.error || 'Redis ping failed');
    }
    return res;
  }

  async reconfigure(redisOpts?: RedisConnectionOptions | null): Promise<void> {
    if (this.primary !== this.fallback) {
      await withTimeout(this.primary.close(), 1000, 'Redis close').catch(() => {});
    }
    this.circuitBreaker.reset();
    this.lastError = undefined;
    if (redisOpts && (redisOpts.url || redisOpts.host)) {
      this.redisConfigured = true;
      try {
        this.primary = new RedisCacheProvider(redisOpts);
      } catch (err) {
        this.primary = this.fallback;
        this.connected = false;
        this.fallbackActive = true;
        this.circuitBreaker.tripOpen(err);
        this.lastError = sanitizeRedisError(err);
        this.lastLatencyMs = 0;
        this.lastCheckedAtUtc = new Date().toISOString();
        this.emitStatusChange();
        return;
      }
      const pingRes = await withTimeout(this.primary.ping(), 3500, 'Redis reconfigure ping').catch((err) => ({
        ok: false,
        latencyMs: 3500,
        error: sanitizeRedisError(err),
      }));
      this.connected = pingRes.ok;
      this.fallbackActive = !pingRes.ok;
      this.lastLatencyMs = pingRes.latencyMs;
      this.lastError = pingRes.error;
      this.lastCheckedAtUtc = new Date().toISOString();
      if (pingRes.ok) {
        this.circuitBreaker.recordSuccess();
      } else {
        this.errors += 1;
        this.fallbacks += 1;
        this.circuitBreaker.tripOpen(pingRes.error || 'Redis ping failed');
      }
      this.emitStatusChange();
    } else {
      this.redisConfigured = false;
      this.primary = this.fallback;
      this.connected = true;
      this.fallbackActive = false;
      this.lastLatencyMs = 0;
      this.lastCheckedAtUtc = new Date().toISOString();
      this.emitStatusChange();
    }
  }

  private canUsePrimary(): boolean {
    if (!this.redisConfigured || this.primary === this.fallback) return false;
    return this.circuitBreaker.canAttempt();
  }

  private markRedisSuccess(): void {
    const wasFallback = this.fallbackActive;
    this.circuitBreaker.recordSuccess();
    this.connected = true;
    this.fallbackActive = false;
    this.lastError = undefined;
    if (wasFallback) this.emitStatusChange();
  }

  private markRedisFailure(err: unknown): void {
    this.errors += 1;
    this.fallbacks += 1;
    this.connected = false;
    this.fallbackActive = true;
    this.lastError = sanitizeRedisError(err);
    this.lastCheckedAtUtc = new Date().toISOString();
    this.circuitBreaker.recordFailure(err);
    this.emitStatusChange();
  }

  async get<T = unknown>(key: string, entity?: string): Promise<T | null> {
    if (entity && isBlockedCacheEntity(entity)) {
      throw new Error(`Refusing to read blocked cache entity "${entity}"`);
    }
    if (this.canUsePrimary()) {
      try {
        const val = await this.primary.get<T>(key);
        this.markRedisSuccess();
        if (val !== null) {
          this.hits += 1;
          return val;
        }
        this.misses += 1;
        return null;
      } catch (err) {
        this.markRedisFailure(err);
      }
    } else if (this.redisConfigured) {
      this.fallbacks += 1;
    }
    const memVal = await this.fallback.get<T>(key);
    if (memVal !== null) {
      this.hits += 1;
      return memVal;
    }
    this.misses += 1;
    return null;
  }

  async set<T = unknown>(key: string, value: T, ttlSeconds: number, entity?: string): Promise<void> {
    if (entity && isBlockedCacheEntity(entity)) {
      throw new Error(`Refusing to cache blocked entity "${entity}" (documents, binaries, secrets, and tokens are never cached)`);
    }
    this.sets += 1;
    await this.fallback.set(key, value, ttlSeconds);
    if (this.canUsePrimary()) {
      try {
        await this.primary.set(key, value, ttlSeconds);
        this.markRedisSuccess();
      } catch (err) {
        this.markRedisFailure(err);
      }
    } else if (this.redisConfigured) {
      this.fallbacks += 1;
    }
  }

  async getOrSetSingleFlight<T>(params: {
    companyId: string;
    entity: string;
    permissionVersion: number | string;
    query?: unknown;
    ttlSeconds?: number;
    loader: () => Promise<T>;
  }): Promise<{ value: T; cacheHit: boolean; key: string }> {
    const key = buildTenantCacheKey({
      companyId: params.companyId,
      entity: params.entity,
      permissionVersion: params.permissionVersion,
      query: params.query,
    });
    const ttl = params.ttlSeconds ?? getTtlForEntity(params.entity);

    const existing = await this.get<T>(key, params.entity);
    if (existing !== null) {
      return { value: existing, cacheHit: true, key };
    }

    const active = this.inflight.get(key) as Promise<T> | undefined;
    if (active) {
      const value = await active;
      return { value, cacheHit: true, key };
    }

    const work = (async () => {
      try {
        const fresh = await params.loader();
        await this.set(key, fresh, ttl, params.entity);
        return fresh;
      } finally {
        this.inflight.delete(key);
      }
    })();

    this.inflight.set(key, work);
    const value = await work;
    return { value, cacheHit: false, key };
  }

  async del(key: string): Promise<void> {
    this.deletes += 1;
    await this.fallback.del(key);
    if (this.canUsePrimary()) {
      try {
        await this.primary.del(key);
        this.markRedisSuccess();
      } catch (err) {
        this.markRedisFailure(err);
      }
    }
  }

  async invalidateCompany(companyId: string, entityPrefix?: string): Promise<number> {
    this.deletes += 1;
    const basePrefix = buildCompanyPrefix(companyId);
    const fullPrefix = entityPrefix ? `${basePrefix}${entityPrefix.replace(/:/g, '_')}:` : basePrefix;
    let total = await this.fallback.delByPrefix(fullPrefix);
    if (this.canUsePrimary()) {
      try {
        total = Math.max(total, await this.primary.delByPrefix(fullPrefix));
        this.markRedisSuccess();
      } catch (err) {
        this.markRedisFailure(err);
      }
    }
    return total;
  }

  async checkRateLimit(
    bucketKey: string,
    limit: number,
    windowSeconds: number,
  ): Promise<{
    allowed: boolean;
    count: number;
    remaining: number;
    redisCall: RedisCallLog;
  }> {
    const fullKey = `sa:${getCacheEnvName()}:ratelimit:${bucketKey}`;
    const t0 = Date.now();
    let count = 0;
    let redisCall: RedisCallLog;

    if (!this.redisConfigured || this.primary === this.fallback) {
      count = await this.fallback.incr(fullKey, windowSeconds);
      redisCall = { op: 'rate_limit.incr', durationMs: Date.now() - t0, outcome: 'disabled' };
    } else if (!this.circuitBreaker.canAttempt()) {
      this.fallbacks += 1;
      count = await this.fallback.incr(fullKey, windowSeconds);
      redisCall = {
        op: 'rate_limit.incr',
        durationMs: Date.now() - t0,
        outcome: 'skipped_circuit_open',
        detail: 'Circuit breaker open; used in-memory rate limit fallback',
      };
    } else {
      try {
        count = await this.primary.incr(fullKey, windowSeconds);
        this.markRedisSuccess();
        redisCall = { op: 'rate_limit.incr', durationMs: Date.now() - t0, outcome: 'ok' };
      } catch (err) {
        this.markRedisFailure(err);
        const msg = sanitizeRedisError(err);
        const isTimeout = msg.toLowerCase().includes('timed out') || msg.toLowerCase().includes('timeout');
        count = await this.fallback.incr(fullKey, windowSeconds);
        redisCall = {
          op: 'rate_limit.incr',
          durationMs: Date.now() - t0,
          outcome: isTimeout ? 'timeout' : 'error',
          detail: msg,
        };
      }
    }

    return {
      allowed: count <= limit,
      count,
      remaining: Math.max(0, limit - count),
      redisCall,
    };
  }

  async setSession(
    tokenHash: string,
    sessionData: unknown,
    ttlSeconds: number,
  ): Promise<{ ok: boolean; redisCall: RedisCallLog }> {
    const key = `sa:${getCacheEnvName()}:session:${tokenHash}`;
    const t0 = Date.now();
    if (!this.redisConfigured || this.primary === this.fallback) {
      return {
        ok: false,
        redisCall: { op: 'session.set', durationMs: 0, outcome: 'disabled' },
      };
    }
    if (!this.circuitBreaker.canAttempt()) {
      this.fallbacks += 1;
      return {
        ok: false,
        redisCall: {
          op: 'session.set',
          durationMs: Date.now() - t0,
          outcome: 'skipped_circuit_open',
          detail: 'Circuit breaker open; session stored in database fallback',
        },
      };
    }
    try {
      await this.primary.set(key, sessionData, Math.max(60, ttlSeconds));
      this.markRedisSuccess();
      return {
        ok: true,
        redisCall: { op: 'session.set', durationMs: Date.now() - t0, outcome: 'ok' },
      };
    } catch (err) {
      this.markRedisFailure(err);
      const msg = sanitizeRedisError(err);
      const isTimeout = msg.toLowerCase().includes('timed out') || msg.toLowerCase().includes('timeout');
      return {
        ok: false,
        redisCall: {
          op: 'session.set',
          durationMs: Date.now() - t0,
          outcome: isTimeout ? 'timeout' : 'error',
          detail: msg,
        },
      };
    }
  }

  async getSession<T = unknown>(tokenHash: string): Promise<{ value: T | null; redisCall: RedisCallLog }> {
    const key = `sa:${getCacheEnvName()}:session:${tokenHash}`;
    const t0 = Date.now();
    if (!this.redisConfigured || this.primary === this.fallback) {
      return { value: null, redisCall: { op: 'session.get', durationMs: 0, outcome: 'disabled' } };
    }
    if (!this.circuitBreaker.canAttempt()) {
      this.fallbacks += 1;
      return {
        value: null,
        redisCall: {
          op: 'session.get',
          durationMs: Date.now() - t0,
          outcome: 'skipped_circuit_open',
        },
      };
    }
    try {
      const val = await this.primary.get<T>(key);
      this.markRedisSuccess();
      return { value: val, redisCall: { op: 'session.get', durationMs: Date.now() - t0, outcome: 'ok' } };
    } catch (err) {
      this.markRedisFailure(err);
      const msg = sanitizeRedisError(err);
      const isTimeout = msg.toLowerCase().includes('timed out') || msg.toLowerCase().includes('timeout');
      return {
        value: null,
        redisCall: {
          op: 'session.get',
          durationMs: Date.now() - t0,
          outcome: isTimeout ? 'timeout' : 'error',
          detail: msg,
        },
      };
    }
  }

  async deleteSession(tokenHash: string): Promise<void> {
    const key = `sa:${getCacheEnvName()}:session:${tokenHash}`;
    if (!this.canUsePrimary()) return;
    try {
      await this.primary.del(key);
      this.markRedisSuccess();
    } catch (err) {
      this.markRedisFailure(err);
    }
  }

  async acquireJobLock(lockName: string, ownerId: string, ttlSeconds = 60): Promise<boolean> {
    const fullKey = `sa:${getCacheEnvName()}:lock:${lockName}`;
    if (this.canUsePrimary()) {
      try {
        const res = await this.primary.setNx(fullKey, ownerId, ttlSeconds);
        this.markRedisSuccess();
        return res;
      } catch (err) {
        this.markRedisFailure(err);
      }
    }
    return await this.fallback.setNx(fullKey, ownerId, ttlSeconds);
  }

  async releaseJobLock(lockName: string): Promise<void> {
    const fullKey = `sa:${getCacheEnvName()}:lock:${lockName}`;
    await this.del(fullKey);
  }

  private locationTrailKey(companyId: string, employeeId: string): string {
    return `${buildCompanyPrefix(companyId)}location_trail:${employeeId}`;
  }

  async recordLocationTrailPoint(
    companyId: string,
    employeeId: string,
    point: LocationTrailPoint,
    maxPoints = 3,
    ttlSeconds = 2700,
  ): Promise<LocationTrailPoint[]> {
    const key = this.locationTrailKey(companyId, employeeId);
    const existing = (await this.fallback.get<LocationTrailPoint[]>(key)) ?? [];
    const next = [...existing.filter((p) => p.recordedAtUtc !== point.recordedAtUtc), point]
      .sort((a, b) => a.recordedAtUtc.localeCompare(b.recordedAtUtc))
      .slice(-Math.max(1, maxPoints));
    await this.fallback.set(key, next, ttlSeconds);
    if (this.canUsePrimary()) {
      try {
        await this.primary.set(key, next, ttlSeconds);
        this.markRedisSuccess();
      } catch (err) {
        this.markRedisFailure(err);
      }
    }
    return next;
  }

  async getLocationTrail(companyId: string, employeeId: string): Promise<LocationTrailPoint[]> {
    const key = this.locationTrailKey(companyId, employeeId);
    if (this.canUsePrimary()) {
      try {
        const remote = await this.primary.get<LocationTrailPoint[]>(key);
        this.markRedisSuccess();
        if (Array.isArray(remote)) {
          await this.fallback.set(key, remote, 2700);
          return remote;
        }
      } catch (err) {
        this.markRedisFailure(err);
      }
    }
    const local = await this.fallback.get<LocationTrailPoint[]>(key);
    return Array.isArray(local) ? local : [];
  }

  async checkHealth(): Promise<CacheStatsSnapshot> {
    if (this.redisConfigured && this.primary !== this.fallback) {
      if (!this.circuitBreaker.canAttempt()) {
        this.connected = false;
        this.fallbackActive = true;
        this.lastCheckedAtUtc = new Date().toISOString();
        return this.getStats();
      }
      const ping = await withTimeout(this.primary.ping(), 2500, 'Redis health ping').catch((err) => ({
        ok: false,
        latencyMs: 2500,
        error: sanitizeRedisError(err),
      }));
      this.connected = ping.ok;
      this.fallbackActive = !ping.ok;
      this.lastLatencyMs = ping.latencyMs;
      this.lastError = ping.error;
      this.lastCheckedAtUtc = new Date().toISOString();
      if (!ping.ok) {
        this.circuitBreaker.recordFailure(ping.error);
        this.emitStatusChange();
      } else {
        this.circuitBreaker.recordSuccess();
      }
    } else {
      this.connected = true;
      this.fallbackActive = false;
      this.lastLatencyMs = 0;
      this.lastCheckedAtUtc = new Date().toISOString();
    }
    return this.getStats();
  }

  getStats(): CacheStatsSnapshot {
    const totalLookups = this.hits + this.misses;
    const cb = this.circuitBreaker.getState();
    return {
      adapter: this.redisConfigured ? 'redis' : 'memory',
      configured: this.redisConfigured,
      connected: this.connected,
      fallbackActive: this.fallbackActive,
      circuitOpen: cb.open,
      ...(cb.openUntilUtc ? { circuitOpenUntilUtc: cb.openUntilUtc } : {}),
      consecutiveFailures: cb.consecutiveFailures,
      hits: this.hits,
      misses: this.misses,
      sets: this.sets,
      deletes: this.deletes,
      errors: this.errors,
      fallbacks: this.fallbacks,
      hitRate: totalLookups > 0 ? Number(((this.hits / totalLookups) * 100).toFixed(1)) : 0,
      latencyMs: this.lastLatencyMs,
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(this.lastCheckedAtUtc ? { lastCheckedAtUtc: this.lastCheckedAtUtc } : {}),
    };
  }

  async close(): Promise<void> {
    if (this.primary !== this.fallback) {
      await withTimeout(this.primary.close(), 800, 'Redis close').catch(() => {});
    }
    await this.fallback.close();
  }
}

export class RedisRealtimePublisher implements RealtimePublisher {
  private readonly local = new InMemoryRealtimePublisher();
  private readonly circuitBreaker = new RedisCircuitBreaker(3, 30_000);
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private readonly subscribedCompanies = new Set<string>();
  private readonly channelPrefix = `sa:${getCacheEnvName()}:realtime:`;

  constructor(opts?: RedisConnectionOptions | null) {
    if (opts && (opts.url || opts.host)) {
      this.connect(opts);
    }
  }

  private connect(opts: RedisConnectionOptions): void {
    try {
      this.pubClient = createRedisClient(opts, true);
      this.subClient = createRedisClient(opts, true);
      this.subClient.on('message', (channel, raw) => {
        try {
          if (!channel.startsWith(this.channelPrefix)) return;
          const companyId = channel.slice(this.channelPrefix.length);
          const msg = JSON.parse(raw) as RealtimeMessage;
          this.local.publish(companyId, msg);
        } catch {
          // ignore malformed pubsub message
        }
      });
    } catch {
      this.pubClient = null;
      this.subClient = null;
    }
  }

  reconfigure(opts?: RedisConnectionOptions | null): void {
    this.close().catch(() => {});
    this.circuitBreaker.reset();
    this.subscribedCompanies.clear();
    if (opts && (opts.url || opts.host)) {
      this.connect(opts);
    }
  }

  publish(companyId: string, msg: RealtimeMessage): void {
    this.local.publish(companyId, msg);
    if (!this.pubClient || !this.circuitBreaker.canAttempt()) return;
    if (this.pubClient.status !== 'ready') {
      if (this.pubClient.status === 'wait') {
        withTimeout(this.pubClient.connect(), 3000, 'Redis pub connect')
          .then(() =>
            this.pubClient
              ? withTimeout(
                  this.pubClient.publish(`${this.channelPrefix}${companyId}`, JSON.stringify(msg)),
                  1000,
                  'Redis pub publish',
                )
              : undefined,
          )
          .then(() => this.circuitBreaker.recordSuccess())
          .catch((err) => this.circuitBreaker.recordFailure(err));
      }
      return;
    }
    withTimeout(this.pubClient.publish(`${this.channelPrefix}${companyId}`, JSON.stringify(msg)), 1000, 'Redis publish')
      .then(() => this.circuitBreaker.recordSuccess())
      .catch((err) => this.circuitBreaker.recordFailure(err));
  }

  subscribe(companyId: string, listener: (msg: RealtimeMessage) => void): () => void {
    const unsubLocal = this.local.subscribe(companyId, listener);
    if (this.subClient && this.circuitBreaker.canAttempt() && !this.subscribedCompanies.has(companyId)) {
      this.subscribedCompanies.add(companyId);
      const ch = `${this.channelPrefix}${companyId}`;
      const doSub = async () => {
        if (!this.subClient) return;
        if (this.subClient.status === 'wait') {
          await withTimeout(this.subClient.connect(), 3000, 'Redis sub connect');
        }
        await withTimeout(this.subClient.subscribe(ch), 1000, 'Redis subscribe');
        this.circuitBreaker.recordSuccess();
      };
      doSub().catch((err) => this.circuitBreaker.recordFailure(err));
    }
    return () => {
      unsubLocal();
    };
  }

  async close(): Promise<void> {
    try {
      if (this.subClient) {
        await withTimeout(this.subClient.quit(), 600, 'Redis sub quit').catch(() => this.subClient?.disconnect());
      }
    } finally {
      this.subClient = null;
    }
    try {
      if (this.pubClient) {
        await withTimeout(this.pubClient.quit(), 600, 'Redis pub quit').catch(() => this.pubClient?.disconnect());
      }
    } finally {
      this.pubClient = null;
    }
  }
}
