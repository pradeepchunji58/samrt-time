import type { DataStore } from '../store.ts';
import type { MigrationRunner } from './migrations.ts';
import {
  classifyConnectionError,
  ResilientCacheService,
  sanitizeConnectionMessage,
  withTimeout,
  type ConnectionFailureType,
} from './cache.ts';
import type {
  ConnectionHealthState,
  ConnectionItemKey,
  DbAdapterKind,
  ServerConfigStore,
} from '../server-config.ts';

export interface LiveConnectionChipDTO {
  kind: 'database' | 'cache';
  adapter: DbAdapterKind | 'redis' | 'memory';
  label: string;
  status: ConnectionHealthState;
  stateLabel: 'Connected' | 'Slow' | 'Error' | 'Not configured' | 'Cache off';
  live: boolean;
  databaseName?: string;
  schemaName?: string;
  schemaVersion?: string;
  serverVersion?: string;
  latencyMs: number | null;
  hitRate?: number;
  errorType?: ConnectionFailureType;
  usingFallback: boolean;
  message?: string;
  checkedAtUtc: string;
}

export interface LiveTreeItemStatusDTO {
  key: ConnectionItemKey;
  configured: boolean;
  active: boolean;
  enabled?: boolean;
  status: ConnectionHealthState;
  latencyMs: number | null;
  databaseName?: string;
  schemaName?: string;
  schemaVersion?: string;
  serverVersion?: string;
  errorType?: ConnectionFailureType;
  usingFallback?: boolean;
  message?: string;
  lastCheckedAtUtc?: string;
}

export interface LiveConnectionsStatusDTO {
  checkedAtUtc: string;
  degradedThresholdDbMs: number;
  degradedThresholdCacheMs: number;
  activeAdapter: DbAdapterKind;
  activeDatabase: string;
  activeSchema: string;
  schemaVersion?: string;
  primaryDb: LiveConnectionChipDTO;
  cache: LiveConnectionChipDTO;
  items: Record<ConnectionItemKey, LiveTreeItemStatusDTO>;
}

const ADAPTER_LABELS: Record<DbAdapterKind, string> = {
  postgres: 'PostgreSQL',
  mongo: 'MongoDB',
  mysql: 'MySQL',
  duckdb: 'DuckDB (embedded)',
  memory: 'Memory',
};

export interface ConnectionHealthMonitorOptions {
  getStore: () => DataStore;
  cache: ResilientCacheService;
  migrations?: MigrationRunner;
  serverConfig?: ServerConfigStore;
  degradedThresholdDbMs?: number;
  degradedThresholdCacheMs?: number;
}

export class ConnectionHealthMonitor {
  private readonly getStore: () => DataStore;
  private readonly cache: ResilientCacheService;
  private readonly migrations?: MigrationRunner;
  private readonly serverConfig?: ServerConfigStore;
  private readonly degradedDbMs: number;
  private readonly degradedCacheMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<LiveConnectionsStatusDTO> | null = null;
  private lastStatus: LiveConnectionsStatusDTO | null = null;

  constructor(opts: ConnectionHealthMonitorOptions) {
    this.getStore = opts.getStore;
    this.cache = opts.cache;
    this.migrations = opts.migrations;
    this.serverConfig = opts.serverConfig;
    this.degradedDbMs = Math.max(
      20,
      opts.degradedThresholdDbMs ?? (Number(process.env.CONNECTION_DEGRADED_DB_MS || 400) || 400),
    );
    this.degradedCacheMs = Math.max(
      10,
      opts.degradedThresholdCacheMs ?? (Number(process.env.CONNECTION_DEGRADED_CACHE_MS || 200) || 200),
    );
  }

  start(intervalMs = Number(process.env.CONNECTION_HEALTH_INTERVAL_MS || 30_000) || 30_000): void {
    this.stop();
    const safeMs = Math.max(25, intervalMs);
    this.timer = setInterval(() => {
      void this.checkNow('background').catch(() => undefined);
    }, safeMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getLiveStatus(): LiveConnectionsStatusDTO {
    if (this.lastStatus) {
      return this.reconcileCacheAndConfig(this.lastStatus);
    }
    return this.buildInitialSnapshot();
  }

  async checkNow(source: 'background' | 'manual' | 'switch' = 'background'): Promise<LiveConnectionsStatusDTO> {
    if (this.inFlight && source !== 'switch') {
      return this.inFlight;
    }
    const task = this.runChecks(source).finally(() => {
      if (this.inFlight === task) {
        this.inFlight = null;
      }
    });
    this.inFlight = task;
    return task;
  }

  private buildInitialSnapshot(): LiveConnectionsStatusDTO {
    const store = this.getStore();
    const adapter = store.adapterName as DbAdapterKind;
    const nowIso = new Date().toISOString();
    const cfg = this.serverConfig?.status();
    const pgMeta = store as DataStore & { schemaName?: string; serverVersion?: string };
    const activeSchema = pgMeta.schemaName || (adapter === 'postgres' ? 'public' : adapter);
    const cacheStats = this.cache.getStats();
    const cacheChip = this.buildCacheChipFromStats(cacheStats, nowIso);
    const dbLast = cfg?.itemTests?.[adapter] ?? cfg?.lastTests?.database;
    const dbStatus: ConnectionHealthState = dbLast?.status ?? 'connected';

    const primaryDb: LiveConnectionChipDTO = {
      kind: 'database',
      adapter,
      label: ADAPTER_LABELS[adapter] || adapter,
      status: dbStatus,
      stateLabel:
        dbStatus === 'error'
          ? 'Error'
          : dbStatus === 'degraded'
            ? 'Slow'
            : 'Connected',
      live: dbStatus === 'connected' || dbStatus === 'degraded',
      databaseName: store.databaseName,
      schemaName: activeSchema,
      serverVersion: pgMeta.serverVersion ?? dbLast?.serverVersion,
      latencyMs: dbLast?.latencyMs ?? null,
      errorType: dbLast?.errorType,
      usingFallback: dbStatus === 'error',
      message: dbLast?.message,
      checkedAtUtc: dbLast?.testedAtUtc || nowIso,
    };

    const items = this.buildItemsMap(primaryDb, cacheChip, activeSchema, undefined);
    return {
      checkedAtUtc: nowIso,
      degradedThresholdDbMs: this.degradedDbMs,
      degradedThresholdCacheMs: this.degradedCacheMs,
      activeAdapter: adapter,
      activeDatabase: store.databaseName,
      activeSchema,
      primaryDb,
      cache: cacheChip,
      items,
    };
  }

  private reconcileCacheAndConfig(snapshot: LiveConnectionsStatusDTO): LiveConnectionsStatusDTO {
    const store = this.getStore();
    const adapter = store.adapterName as DbAdapterKind;
    const nowIso = new Date().toISOString();
    const cacheStats = this.cache.getStats();
    const cacheChip = this.buildCacheChipFromStats(cacheStats, snapshot.cache.checkedAtUtc || nowIso);
    const pgMeta = store as DataStore & { schemaName?: string; serverVersion?: string };
    const activeSchema = pgMeta.schemaName || snapshot.activeSchema || (adapter === 'postgres' ? 'public' : adapter);
    const primaryDb: LiveConnectionChipDTO =
      adapter !== snapshot.activeAdapter || store.databaseName !== snapshot.activeDatabase
        ? {
            ...snapshot.primaryDb,
            adapter,
            label: ADAPTER_LABELS[adapter] || adapter,
            databaseName: store.databaseName,
            schemaName: activeSchema,
            serverVersion: pgMeta.serverVersion ?? snapshot.primaryDb.serverVersion,
          }
        : snapshot.primaryDb;

    return {
      ...snapshot,
      activeAdapter: adapter,
      activeDatabase: store.databaseName,
      activeSchema,
      primaryDb,
      cache: cacheChip,
      items: this.buildItemsMap(primaryDb, cacheChip, activeSchema, snapshot.schemaVersion),
    };
  }

  private buildCacheChipFromStats(
    cacheStats: ReturnType<ResilientCacheService['getStats']>,
    checkedAtUtc: string,
  ): LiveConnectionChipDTO {
    const redisCfg = this.serverConfig?.getDecryptedRedisConfig() ?? null;
    const enabled = Boolean(redisCfg) || cacheStats.configured;

    if (!enabled) {
      return {
        kind: 'cache',
        adapter: 'memory',
        label: 'Redis cache',
        status: 'not_configured',
        stateLabel: 'Cache off',
        live: false,
        latencyMs: null,
        hitRate: cacheStats.hitRate,
        usingFallback: false,
        message: 'Redis cache is switched off; using local memory.',
        checkedAtUtc: cacheStats.lastCheckedAtUtc || checkedAtUtc,
      };
    }

    const cb = this.cache.getCircuitBreakerState();
    const healthy = cacheStats.connected && !cacheStats.fallbackActive && !cacheStats.circuitOpen;
    if (!healthy) {
      const classified = classifyConnectionError(
        cacheStats.lastError || cb.lastError || 'Redis unreachable',
        'redis',
      );
      return {
        kind: 'cache',
        adapter: 'redis',
        label: 'Redis cache',
        status: 'error',
        stateLabel: 'Error',
        live: false,
        latencyMs: cacheStats.latencyMs,
        hitRate: cacheStats.hitRate,
        errorType: classified.errorType,
        usingFallback: true,
        message: sanitizeConnectionMessage(
          cacheStats.lastError ||
            cb.lastError ||
            'Redis unreachable; using fallback.',
        ),
        checkedAtUtc: cacheStats.lastCheckedAtUtc || checkedAtUtc,
      };
    }

    const latencyMs = cacheStats.latencyMs ?? 0;
    const isSlow = latencyMs >= this.degradedCacheMs;
    return {
      kind: 'cache',
      adapter: 'redis',
      label: 'Redis cache',
      status: isSlow ? 'degraded' : 'connected',
      stateLabel: isSlow ? 'Slow' : 'Connected',
      live: true,
      latencyMs,
      hitRate: cacheStats.hitRate,
      usingFallback: false,
      message: isSlow
        ? `Redis responding slowly (${latencyMs}ms >= ${this.degradedCacheMs}ms)`
        : `Redis connected (${latencyMs}ms)`,
      checkedAtUtc: cacheStats.lastCheckedAtUtc || checkedAtUtc,
    };
  }

  private buildItemsMap(
    primaryDb: LiveConnectionChipDTO,
    cacheChip: LiveConnectionChipDTO,
    activeSchema: string,
    schemaVersion?: string,
  ): Record<ConnectionItemKey, LiveTreeItemStatusDTO> {
    const cfg = this.serverConfig?.status();
    const itemTests = cfg?.itemTests ?? {};
    const dbKeys: DbAdapterKind[] = ['duckdb', 'mongo', 'postgres', 'mysql', 'memory'];

    const items: Record<ConnectionItemKey, LiveTreeItemStatusDTO> = {
      duckdb: { key: 'duckdb', configured: true, active: false, status: 'not_configured', latencyMs: null },
      mongo: { key: 'mongo', configured: false, active: false, status: 'not_configured', latencyMs: null },
      postgres: { key: 'postgres', configured: false, active: false, status: 'not_configured', latencyMs: null },
      mysql: { key: 'mysql', configured: false, active: false, status: 'not_configured', latencyMs: null },
      memory: { key: 'memory', configured: true, active: false, status: 'connected', latencyMs: 0 },
      redis: {
        key: 'redis',
        configured: Boolean(cfg?.redisHasUrl || cfg?.redisHost),
        enabled: Boolean(cfg?.redisEnabled),
        active: Boolean(cfg?.redisEnabled && cacheChip.live),
        status: cacheChip.status,
        latencyMs: cacheChip.latencyMs,
        errorType: cacheChip.errorType,
        usingFallback: cacheChip.usingFallback,
        message: cacheChip.message,
        lastCheckedAtUtc: cacheChip.checkedAtUtc,
      },
      google_sheets: {
        key: 'google_sheets',
        configured: Boolean(cfg?.sheetsSpreadsheetId),
        enabled: Boolean(cfg?.sheetsEnabled),
        active: Boolean(cfg?.sheetsEnabled && cfg?.sheetsSpreadsheetId),
        status:
          cfg?.sheetsEnabled && cfg?.sheetsSpreadsheetId
            ? itemTests.google_sheets?.status ?? cfg?.lastTests?.googleSheets?.status ?? 'connected'
            : 'not_configured',
        latencyMs: itemTests.google_sheets?.latencyMs ?? cfg?.lastTests?.googleSheets?.latencyMs ?? null,
        errorType: itemTests.google_sheets?.errorType ?? cfg?.lastTests?.googleSheets?.errorType,
        message: itemTests.google_sheets?.message ?? cfg?.lastTests?.googleSheets?.message,
        lastCheckedAtUtc: itemTests.google_sheets?.testedAtUtc ?? cfg?.lastTests?.googleSheets?.testedAtUtc,
      },
    };

    for (const k of dbKeys) {
      const configured =
        k === 'duckdb'
          ? true
          : k === 'mongo'
            ? Boolean(cfg?.hasMongoUri)
            : k === 'postgres'
              ? Boolean(cfg?.postgresHasUri || (cfg?.postgresHost && cfg?.postgresUser))
              : k === 'mysql'
                ? Boolean(cfg?.mysqlHost && cfg?.mysqlUser)
                : true;

      if (k === primaryDb.adapter) {
        items[k] = {
          key: k,
          configured: true,
          active: true,
          status: primaryDb.status,
          latencyMs: primaryDb.latencyMs,
          databaseName: primaryDb.databaseName,
          schemaName: activeSchema,
          schemaVersion,
          serverVersion: primaryDb.serverVersion,
          errorType: primaryDb.errorType,
          usingFallback: primaryDb.usingFallback,
          message: primaryDb.message,
          lastCheckedAtUtc: primaryDb.checkedAtUtc,
        };
      } else {
        const last = itemTests[k];
        items[k] = {
          key: k,
          configured,
          active: false,
          status: last?.status ?? (k === 'memory' ? 'connected' : 'not_configured'),
          latencyMs: last?.latencyMs ?? (k === 'memory' ? 0 : null),
          databaseName:
            k === 'duckdb'
              ? cfg?.duckdbMode === 'file'
                ? cfg?.duckdbPath
                : ':memory:'
              : k === 'mongo'
                ? cfg?.mongoDb
                : k === 'postgres'
                  ? cfg?.postgresDatabase
                  : k === 'mysql'
                    ? cfg?.mysqlDatabase
                    : 'in-memory',
          serverVersion: last?.serverVersion,
          errorType: last?.errorType,
          usingFallback: last?.status === 'error',
          message: last?.message,
          lastCheckedAtUtc: last?.testedAtUtc,
        };
      }
    }

    return items;
  }

  private async runChecks(source: 'background' | 'manual' | 'switch'): Promise<LiveConnectionsStatusDTO> {
    const nowIso = new Date().toISOString();
    const store = this.getStore();
    const activeAdapter = store.adapterName as DbAdapterKind;
    const pgMeta = store as DataStore & { schemaName?: string; serverVersion?: string };

    // 1. Check active primary database with bounded timeout
    const dbT0 = Date.now();
    let dbStatus: ConnectionHealthState = 'connected';
    let dbLatencyMs: number | null = 0;
    let dbErrorType: ConnectionFailureType | undefined;
    let dbMessage = `${ADAPTER_LABELS[activeAdapter]} (${store.databaseName}) healthy`;

    try {
      const ok = await withTimeout(
        store.ping(),
        2500,
        `Database (${activeAdapter}) background ping timed out`,
      );
      dbLatencyMs = Math.max(0, Date.now() - dbT0);
      if (!ok) {
        dbStatus = 'error';
        dbErrorType = 'unknown';
        dbMessage = `${ADAPTER_LABELS[activeAdapter]} ping returned false; database unavailable`;
      } else if (activeAdapter !== 'memory' && dbLatencyMs >= this.degradedDbMs) {
        dbStatus = 'degraded';
        dbMessage = `${ADAPTER_LABELS[activeAdapter]} responding slowly (${dbLatencyMs}ms >= ${this.degradedDbMs}ms)`;
      } else {
        dbMessage = `${ADAPTER_LABELS[activeAdapter]} (${store.databaseName}) healthy in ${dbLatencyMs}ms`;
      }
    } catch (err) {
      dbLatencyMs = Math.max(0, Date.now() - dbT0);
      const classified = classifyConnectionError(
        err,
        activeAdapter === 'postgres' ? 'postgres' : 'network',
      );
      dbStatus = 'error';
      dbErrorType = classified.errorType;
      dbMessage = sanitizeConnectionMessage(classified.message || `${ADAPTER_LABELS[activeAdapter]} health check failed`);
    }

    let schemaVersion: string | undefined;
    if (this.migrations && dbStatus !== 'error') {
      const migStatus = await withTimeout(this.migrations.getStatus(), 1500, 'Schema version lookup').catch(() => null);
      schemaVersion = migStatus?.dbSchemaVersion || undefined;
    }

    const activeSchema = pgMeta.schemaName || (activeAdapter === 'postgres' ? 'public' : activeAdapter);
    const serverVersion = pgMeta.serverVersion;

    const primaryDb: LiveConnectionChipDTO = {
      kind: 'database',
      adapter: activeAdapter,
      label: ADAPTER_LABELS[activeAdapter] || activeAdapter,
      status: dbStatus,
      stateLabel:
        dbStatus === 'error'
          ? 'Error'
          : dbStatus === 'degraded'
            ? 'Slow'
            : 'Connected',
      live: dbStatus === 'connected' || dbStatus === 'degraded',
      databaseName: store.databaseName,
      schemaName: activeSchema,
      schemaVersion,
      serverVersion,
      latencyMs: dbLatencyMs,
      errorType: dbErrorType,
      usingFallback: dbStatus === 'error',
      message: dbMessage,
      checkedAtUtc: nowIso,
    };

    if (this.serverConfig) {
      this.serverConfig.recordItemTelemetry(
        activeAdapter,
        {
          status: dbStatus,
          latencyMs: dbLatencyMs,
          testedAtUtc: nowIso,
          message: dbMessage,
          ...(dbErrorType ? { errorType: dbErrorType } : {}),
          ...(serverVersion ? { serverVersion } : {}),
        },
        source,
        true,
      );
    }

    // 2. Check cache server (Redis) if configured & enabled
    const redisCfg = this.serverConfig?.getDecryptedRedisConfig() ?? null;
    if (redisCfg || this.cache.isConfigured()) {
      await this.cache.checkHealth().catch(() => undefined);
    }
    const cacheStats = this.cache.getStats();
    const cacheChip = this.buildCacheChipFromStats(cacheStats, nowIso);

    if (this.serverConfig) {
      const shouldRecordRedisHistory = Boolean(redisCfg) || source !== 'background';
      if (shouldRecordRedisHistory) {
        this.serverConfig.recordItemTelemetry(
          'redis',
          {
            status: cacheChip.status,
            latencyMs: cacheChip.latencyMs,
            testedAtUtc: cacheChip.checkedAtUtc,
            message: cacheChip.message || cacheChip.stateLabel,
            ...(cacheChip.errorType ? { errorType: cacheChip.errorType } : {}),
          },
          redisCfg ? source : 'skip',
          true,
        );
      }
    }

    const snapshot: LiveConnectionsStatusDTO = {
      checkedAtUtc: nowIso,
      degradedThresholdDbMs: this.degradedDbMs,
      degradedThresholdCacheMs: this.degradedCacheMs,
      activeAdapter,
      activeDatabase: store.databaseName,
      activeSchema,
      schemaVersion,
      primaryDb,
      cache: cacheChip,
      items: this.buildItemsMap(primaryDb, cacheChip, activeSchema, schemaVersion),
    };
    this.lastStatus = snapshot;
    return snapshot;
  }
}
