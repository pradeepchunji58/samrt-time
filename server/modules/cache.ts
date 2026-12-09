import crypto from 'node:crypto';
import { Redis } from 'ioredis';
import { InMemoryRealtimePublisher, type RealtimeMessage, type RealtimePublisher } from './monitoring.ts';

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
      // Evict oldest entry (FIFO map order)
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
  password?: string;
  db?: number;
  tls?: boolean;
  url?: string;
}

export function sanitizeRedisError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  // Strip credentials if present in URI-like error messages
  return msg.replace(/\/\/[^@/\s]+@/g, '//****:****@');
}

function createRedisClient(opts: RedisConnectionOptions, lazyConnect = true): Redis {
  const timeoutMs = Number(process.env.REDIS_TIMEOUT_MS || 1500) || 1500;
  if (opts.url && opts.url.trim()) {
    const client = new Redis(opts.url.trim(), {
      lazyConnect,
      connectTimeout: timeoutMs,
      commandTimeout: timeoutMs,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: () => null,
      ...(opts.tls ? { tls: { rejectUnauthorized: false } } : {}),
    });
    client.on('error', () => {
      // Prevent unhandled error event crashes
    });
    return client;
  }
  const client = new Redis({
    host: opts.host?.trim() || '127.0.0.1',
    port: opts.port || 6379,
    password: opts.password || undefined,
    db: opts.db ?? 0,
    lazyConnect,
    connectTimeout: timeoutMs,
    commandTimeout: timeoutMs,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: () => null,
    ...(opts.tls ? { tls: { rejectUnauthorized: false } } : {}),
  });
  client.on('error', () => {
    // Prevent unhandled error event crashes
  });
  return client;
}

export class RedisCacheProvider implements CacheProvider {
  readonly kind = 'redis' as const;
  private readonly client: Redis;

  constructor(opts: RedisConnectionOptions) {
    this.client = createRedisClient(opts, true);
  }

  private async ensureReady(): Promise<void> {
    if (this.client.status === 'ready') return;
    if (this.client.status === 'wait') {
      await this.client.connect();
    } else if (this.client.status === 'end' || this.client.status === 'close') {
      await this.client.connect();
    }
  }

  async get<T = unknown>(key: string): Promise<T | null> {
    await this.ensureReady();
    const raw = await this.client.get(key);
    if (raw === null) return null;
    return JSON.parse(raw) as T;
  }

  async set<T = unknown>(key: string, value: T, ttlSeconds: number): Promise<void> {
    await this.ensureReady();
    const serialized = JSON.stringify(value);
    const ttl = Math.max(1, Math.round(ttlSeconds));
    await this.client.set(key, serialized, 'EX', ttl);
  }

  async del(key: string): Promise<void> {
    await this.ensureReady();
    await this.client.del(key);
  }

  async delByPrefix(prefix: string): Promise<number> {
    await this.ensureReady();
    let deleted = 0;
    let cursor = '0';
    do {
      const [nextCursor, keys] = await this.client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 200);
      cursor = nextCursor;
      if (keys.length > 0) {
        deleted += await this.client.del(...keys);
      }
    } while (cursor !== '0');
    return deleted;
  }

  async incr(key: string, ttlSeconds: number): Promise<number> {
    await this.ensureReady();
    const n = await this.client.incr(key);
    if (n === 1) {
      await this.client.expire(key, Math.max(1, Math.round(ttlSeconds)));
    }
    return n;
  }

  async setNx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    await this.ensureReady();
    const res = await this.client.set(key, JSON.stringify(value), 'EX', Math.max(1, Math.round(ttlSeconds)), 'NX');
    return res === 'OK';
  }

  async ping(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      await this.ensureReady();
      const pong = await this.client.ping();
      return { ok: pong === 'PONG', latencyMs: Date.now() - start };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - start, error: sanitizeRedisError(err) };
    }
  }

  async close(): Promise<void> {
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }
}

export async function testRedisConnection(opts: RedisConnectionOptions): Promise<{
  ok: boolean;
  latencyMs: number;
  error?: string;
}> {
  const provider = new RedisCacheProvider(opts);
  try {
    return await provider.ping();
  } finally {
    await provider.close();
  }
}

export class ResilientCacheService {
  private readonly fallback = new MemoryCacheProvider();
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
  private cooldownUntilMs = 0;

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

  async reconfigure(redisOpts?: RedisConnectionOptions | null): Promise<void> {
    if (this.primary !== this.fallback) {
      await this.primary.close().catch(() => {});
    }
    this.cooldownUntilMs = 0;
    this.lastError = undefined;
    if (redisOpts && (redisOpts.url || redisOpts.host)) {
      this.redisConfigured = true;
      this.primary = new RedisCacheProvider(redisOpts);
      const pingRes = await this.primary.ping();
      this.connected = pingRes.ok;
      this.fallbackActive = !pingRes.ok;
      this.lastLatencyMs = pingRes.latencyMs;
      this.lastError = pingRes.error;
      this.lastCheckedAtUtc = new Date().toISOString();
    } else {
      this.redisConfigured = false;
      this.primary = this.fallback;
      this.connected = true;
      this.fallbackActive = false;
      this.lastLatencyMs = 0;
      this.lastCheckedAtUtc = new Date().toISOString();
    }
  }

  private usePrimary(): boolean {
    if (this.primary === this.fallback) return false;
    if (Date.now() < this.cooldownUntilMs) return false;
    return true;
  }

  private markRedisFailure(err: unknown): void {
    this.errors += 1;
    this.fallbacks += 1;
    this.connected = false;
    this.fallbackActive = true;
    this.lastError = sanitizeRedisError(err);
    this.lastCheckedAtUtc = new Date().toISOString();
    this.cooldownUntilMs = Date.now() + 15_000;
  }

  async get<T = unknown>(key: string, entity?: string): Promise<T | null> {
    if (entity && isBlockedCacheEntity(entity)) {
      throw new Error(`Refusing to read blocked cache entity "${entity}"`);
    }
    if (this.usePrimary()) {
      try {
        const val = await this.primary.get<T>(key);
        this.connected = true;
        this.fallbackActive = false;
        if (val !== null) {
          this.hits += 1;
          return val;
        }
        this.misses += 1;
        return null;
      } catch (err) {
        this.markRedisFailure(err);
      }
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
    // Always keep memory fallback warm so sudden Redis loss does not lose local short-TTL items
    await this.fallback.set(key, value, ttlSeconds);
    if (this.usePrimary()) {
      try {
        await this.primary.set(key, value, ttlSeconds);
        this.connected = true;
        this.fallbackActive = false;
      } catch (err) {
        this.markRedisFailure(err);
      }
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
    if (this.usePrimary()) {
      try {
        await this.primary.del(key);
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
    if (this.usePrimary()) {
      try {
        total = Math.max(total, await this.primary.delByPrefix(fullPrefix));
      } catch (err) {
        this.markRedisFailure(err);
      }
    }
    return total;
  }

  async checkRateLimit(bucketKey: string, limit: number, windowSeconds: number): Promise<{
    allowed: boolean;
    count: number;
    remaining: number;
  }> {
    const fullKey = `sa:${getCacheEnvName()}:ratelimit:${bucketKey}`;
    let count = 0;
    if (this.usePrimary()) {
      try {
        count = await this.primary.incr(fullKey, windowSeconds);
      } catch (err) {
        this.markRedisFailure(err);
        count = await this.fallback.incr(fullKey, windowSeconds);
      }
    } else {
      count = await this.fallback.incr(fullKey, windowSeconds);
    }
    return {
      allowed: count <= limit,
      count,
      remaining: Math.max(0, limit - count),
    };
  }

  async acquireJobLock(lockName: string, ownerId: string, ttlSeconds = 60): Promise<boolean> {
    const fullKey = `sa:${getCacheEnvName()}:lock:${lockName}`;
    if (this.usePrimary()) {
      try {
        return await this.primary.setNx(fullKey, ownerId, ttlSeconds);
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

  async checkHealth(): Promise<CacheStatsSnapshot> {
    if (this.redisConfigured && this.primary !== this.fallback) {
      const ping = await this.primary.ping();
      this.connected = ping.ok;
      this.fallbackActive = !ping.ok;
      this.lastLatencyMs = ping.latencyMs;
      this.lastError = ping.error;
      this.lastCheckedAtUtc = new Date().toISOString();
      if (!ping.ok) {
        this.cooldownUntilMs = Date.now() + 15_000;
      } else {
        this.cooldownUntilMs = 0;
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
    return {
      adapter: this.redisConfigured ? 'redis' : 'memory',
      configured: this.redisConfigured,
      connected: this.connected,
      fallbackActive: this.fallbackActive,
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
      await this.primary.close().catch(() => {});
    }
    await this.fallback.close();
  }
}

export class RedisRealtimePublisher implements RealtimePublisher {
  private readonly local = new InMemoryRealtimePublisher();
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
    this.subscribedCompanies.clear();
    if (opts && (opts.url || opts.host)) {
      this.connect(opts);
    }
  }

  publish(companyId: string, msg: RealtimeMessage): void {
    if (!this.pubClient || this.pubClient.status !== 'ready') {
      // Local delivery when Redis pubsub is not live
      this.local.publish(companyId, msg);
      if (this.pubClient && this.pubClient.status === 'wait') {
        this.pubClient
          .connect()
          .then(() => this.pubClient?.publish(`${this.channelPrefix}${companyId}`, JSON.stringify(msg)))
          .catch(() => {});
      }
      return;
    }
    this.pubClient.publish(`${this.channelPrefix}${companyId}`, JSON.stringify(msg)).catch(() => {
      this.local.publish(companyId, msg);
    });
  }

  subscribe(companyId: string, listener: (msg: RealtimeMessage) => void): () => void {
    const unsubLocal = this.local.subscribe(companyId, listener);
    if (this.subClient && !this.subscribedCompanies.has(companyId)) {
      this.subscribedCompanies.add(companyId);
      const ch = `${this.channelPrefix}${companyId}`;
      const doSub = async () => {
        if (!this.subClient) return;
        if (this.subClient.status === 'wait') await this.subClient.connect();
        await this.subClient.subscribe(ch);
      };
      doSub().catch(() => {});
    }
    return () => {
      unsubLocal();
    };
  }

  async close(): Promise<void> {
    try {
      if (this.subClient) await this.subClient.quit().catch(() => this.subClient?.disconnect());
    } finally {
      this.subClient = null;
    }
    try {
      if (this.pubClient) await this.pubClient.quit().catch(() => this.pubClient?.disconnect());
    } finally {
      this.pubClient = null;
    }
  }
}
