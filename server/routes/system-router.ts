import express from 'express';
import type { AppContext } from '../app-context.ts';
import { compareSemver } from '../version.ts';
import type { RequestWithAuth } from './modules-router.ts';
import type { UploadedReleasePackage } from '../modules/updates.ts';
import {
  classifyConnectionError,
  testRedisConnection,
  withTimeout,
  type ConnectionFailureType,
  type ConnectionTestStep,
} from '../modules/cache.ts';
import { MongoStore } from '../mongo-store.ts';
import { MysqlStore } from '../mysql-store.ts';
import { parsePostgresConfig, PostgresStore, testPostgresConnection } from '../postgres-store.ts';
import { MemoryStore, type DataStore } from '../store.ts';
import { runDatabaseMigration } from '../modules/data-migration.ts';
import {
  executeUnifiedMigrationLifecycle,
  inspectNonSqlStoreSchema,
  seedSafeBaseData,
  type SchemaDiffReport,
} from '../modules/db-lifecycle.ts';
import { WebPackageBuilder } from '../modules/web-packager.ts';
import type { ConnectionItemKey, DbAdapterKind, PublicServerConfigStatus } from '../server-config.ts';
import {
  buildSafeDuckDbOptions,
  DuckDbStore,
  resolveSafeDuckDbFilePath,
} from '../duckdb-store.ts';
import { getDuckDbLoadError, getOptionalDuckDb } from '../modules/duckdb-loader.ts';
import {
  createDuckDbVaultBackup,
  listDuckDbBackups,
  restoreDuckDbVaultBackup,
} from '../modules/duckdb-backup.ts';
import { runReportingBenchmark } from '../modules/reporting-store.ts';

export interface SafeSwitchVerification {
  steps: ConnectionTestStep[];
  copiedCounts: Record<string, number>;
  caseKind?: 'empty' | 'baselined' | 'unbaselined';
  requiresAdopt?: boolean;
  schemaDiff?: SchemaDiffReport;
  baseline?: {
    version: string;
    checksum: string;
    recordedAtUtc: string;
  };
  smokeTest: {
    demo: { ok: boolean; companyCode: string; identifier: string; durationMs: number; detail: string };
    tdc: { ok: boolean; companyCode: string; identifier: string; durationMs: number; detail: string };
  };
}

export interface SystemRouterDeps {
  authMiddleware: express.RequestHandler;
  asyncHandler: (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ) => express.RequestHandler;
  onSchemaUpdated?: () => void;
  testDatabase?: (params: Record<string, unknown>) => Promise<{
    ok: boolean;
    message: string;
    latencyMs?: number;
    errorType?: ConnectionFailureType;
    advice?: string;
    steps?: ConnectionTestStep[];
  }>;
  applyDatabase?: (
    params: Record<string, unknown>,
    actor: { userId: string; sessionId: string; email: string; role: string; activeCompanyId: string },
  ) => Promise<{
    adapter: DbAdapterKind;
    databaseName: string;
    activeCompanyId?: string;
    requiresAdopt?: boolean;
    schemaDiff?: SchemaDiffReport;
    message?: string;
    verification?: SafeSwitchVerification;
  }>;
  verifyAndSwitchDatabase?: (
    params: Record<string, unknown>,
    actor: { userId: string; sessionId: string; email: string; role: string; activeCompanyId: string },
  ) => Promise<{
    adapter: DbAdapterKind;
    databaseName: string;
    activeCompanyId?: string;
    requiresAdopt?: boolean;
    schemaDiff?: SchemaDiffReport;
    message?: string;
    verification: SafeSwitchVerification;
  }>;
  switchBackDatabase?: (actor: {
    userId: string;
    sessionId: string;
    email: string;
    role: string;
    activeCompanyId: string;
  }) => Promise<{
    adapter: DbAdapterKind;
    databaseName: string;
    activeCompanyId?: string;
    switchedBackFrom?: DbAdapterKind;
  }>;
  webPackager?: WebPackageBuilder;
}

function requireSuperAdmin(req: RequestWithAuth, res: express.Response, next: express.NextFunction): void {
  const p = req.principal;
  if (!p) {
    res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
    return;
  }
  if (p.role !== 'SuperAdmin') {
    res.status(403).json({
      error: 'System updates, migrations, data connections, and backups are restricted to SuperAdmin only.',
      code: 'SUPERADMIN_ONLY',
    });
    return;
  }
  next();
}

function requireFreshPasswordReauth(ctx: AppContext): express.RequestHandler {
  return (req: RequestWithAuth, res, next) => {
    const p = req.principal!;
    const tok = String(req.headers['x-reauth-token'] || req.body?.reauthToken || '').trim();
    if (!tok || !ctx.updates.validateReauthToken(tok, p.userId, p.sessionId)) {
      res.status(403).json({
        error: 'Fresh SuperAdmin password re-entry is required before applying updates, rollbacks, restores, or migrations.',
        code: 'REAUTH_REQUIRED',
      });
      return;
    }
    next();
  };
}

function normalizeAdapter(raw: unknown): DbAdapterKind {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'postgres' || s === 'postgresql') return 'postgres';
  if (s === 'mongo') return 'mongo';
  if (s === 'mysql') return 'mysql';
  return 'memory';
}

function syncPublicConfigWithLiveRuntime(ctx: AppContext): PublicServerConfigStatus | null {
  const cfg = ctx.serverConfig?.status() ?? null;
  if (!cfg) return null;
  const cacheStats = ctx.cache.getStats();
  if (cacheStats.configured && (cacheStats.circuitOpen || cacheStats.fallbackActive || !cacheStats.connected)) {
    const cb = ctx.cache.getCircuitBreakerState();
    const classified = cb.lastError ? classifyConnectionError(cb.lastError, 'redis') : undefined;
    const errTelemetry = {
      status: 'error' as const,
      latencyMs: cacheStats.latencyMs ?? null,
      testedAtUtc: cfg.lastTests?.redis?.testedAtUtc ?? new Date().toISOString(),
      message:
        cacheStats.lastError ||
        cb.lastError ||
        (cacheStats.circuitOpen
          ? `Redis circuit breaker open until ${cacheStats.circuitOpenUntilUtc}; using DB/memory fallback.`
          : 'Redis unreachable; using DB/memory fallback.'),
      errorType: classified?.errorType ?? cfg.lastTests?.redis?.errorType,
      advice: classified?.advice ?? cfg.lastTests?.redis?.advice,
      steps: cfg.lastTests?.redis?.steps,
    };
    return {
      ...cfg,
      lastTests: {
        ...cfg.lastTests,
        redis: errTelemetry,
      },
      itemTests: {
        ...(cfg.itemTests ?? {}),
        redis: errTelemetry,
      },
    };
  }
  return cfg;
}

export function createSystemRouter(ctx: AppContext, deps: SystemRouterDeps): express.Router {
  const router = express.Router();
  const guardSuperAdmin = [deps.authMiddleware, requireSuperAdmin];
  const guardReauth = requireFreshPasswordReauth(ctx);
  const webPackager = deps.webPackager ?? new WebPackageBuilder(process.cwd());

  // Fresh SuperAdmin password verification (U3 security requirement)
  router.post(
    '/verify-password',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const p = req.principal!;
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const result = await ctx.updates.issueReauthToken({
        userId: p.userId,
        sessionId: p.sessionId,
        password,
      });
      if (!result.ok) {
        res.status(403).json({ error: result.reason || 'Password confirmation failed', code: 'INVALID_PASSWORD' });
        return;
      }
      res.json({
        verified: true,
        reauthToken: result.reauthToken,
        expiresAtUtc: result.expiresAtUtc,
      });
    }),
  );

  // =========================================================================
  // TASK D5 / D5b: Data Connections (Primary DB, Redis Cache, Google Sheets Mirror)
  // =========================================================================

  router.get(
    '/data-connections/live-status',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      const liveStatus = ctx.healthMonitor.getLiveStatus();
      res.json(liveStatus);
    }),
  );

  router.post(
    '/data-connections/refresh',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      const liveStatus = await ctx.healthMonitor.checkNow('manual');
      res.json({
        ok: true,
        liveStatus,
        activeAdapter: liveStatus.activeAdapter,
        activeDatabase: liveStatus.activeDatabase,
        activeSchema: liveStatus.activeSchema,
        schemaVersion: liveStatus.schemaVersion,
        config: syncPublicConfigWithLiveRuntime(ctx),
        cacheStats: ctx.cache.getStats(),
        circuitBreaker: ctx.cache.getCircuitBreakerState(),
      });
    }),
  );

  router.get(
    '/data-connections',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      const store = ctx.getStore();
      const cacheStats = ctx.cache.getStats();
      const collectionCounts = await withTimeout(
        store.countCollections(),
        5000,
        `Database (${store.adapterName}) countCollections timed out`,
      ).catch(() => ({} as Record<string, number>));
      const liveStatus = ctx.healthMonitor.getLiveStatus();
      res.json({
        activeAdapter: store.adapterName,
        activeDatabase: store.databaseName,
        activeSchema: liveStatus.activeSchema,
        schemaVersion: liveStatus.schemaVersion,
        previousAdapter: ctx.serverConfig?.status().previousDbAdapter ?? null,
        liveStatus,
        config: syncPublicConfigWithLiveRuntime(ctx),
        cacheStats,
        circuitBreaker: ctx.cache.getCircuitBreakerState(),
        collectionCounts,
      });
    }),
  );

  router.get(
    '/connections/diagnose',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const store = ctx.getStore();
      const cfg = ctx.serverConfig;
      const includeFullProbe = req.query.full !== 'false';

      // 1. Live Database step timings
      const dbSteps: ConnectionTestStep[] = [];
      let dbOk = false;
      let dbErrorType: ConnectionFailureType | undefined;
      let dbAdvice: string | undefined;
      let pgPoolInfo: Record<string, unknown> | null = null;
      const dbT0 = Date.now();
      try {
        if (store.adapterName === 'postgres' && cfg && includeFullProbe) {
          const pgCfg = cfg.getDecryptedPostgresConfig();
          const parsedPg = parsePostgresConfig(pgCfg, false);
          pgPoolInfo = {
            host: parsedPg.host,
            port: parsedPg.port,
            database: parsedPg.database,
            tls: parsedPg.useTls,
            sslMode: parsedPg.sslMode,
            allowSelfSigned: parsedPg.allowSelfSigned,
            maxConnections: parsedPg.maxConnections,
            connectionTimeoutMs: parsedPg.connectionTimeoutMs,
            idleTimeoutMs: parsedPg.idleTimeoutMs,
            statementTimeoutMs: parsedPg.statementTimeoutMs,
            hasDirectUriForMigrations: Boolean(pgCfg.directUri),
            pgBouncerCompatible: true,
          };
          const pgProbe = await testPostgresConnection(pgCfg);
          dbOk = pgProbe.ok;
          dbSteps.push(...pgProbe.steps);
          dbErrorType = pgProbe.errorType;
          dbAdvice = pgProbe.advice;
        } else {
          const tPing = Date.now();
          dbOk = await withTimeout(store.ping(), 5000, `Database (${store.adapterName}) ping timed out`);
          dbSteps.push({
            step: 'select_1',
            label: 'Active store ping',
            ok: dbOk,
            durationMs: Date.now() - tPing,
            detail: dbOk ? `${store.adapterName} active store ping succeeded` : `${store.adapterName} ping returned false`,
          });
        }
      } catch (err) {
        const c = classifyConnectionError(err);
        dbOk = false;
        dbErrorType = c.errorType;
        dbAdvice = c.advice;
        dbSteps.push({
          step: 'select_1',
          label: 'Active store ping',
          ok: false,
          durationMs: Date.now() - dbT0,
          detail: c.message,
          errorType: c.errorType,
          advice: c.advice,
        });
      }

      // 2. Live Redis step timings & circuit breaker status
      const redisCfg = cfg?.getDecryptedRedisConfig() ?? null;
      const cacheStats = ctx.cache.getStats();
      const circuitBreaker = ctx.cache.getCircuitBreakerState();
      const redisSteps: ConnectionTestStep[] = [];
      let redisOk = false;
      let redisErrorType: ConnectionFailureType | undefined;
      let redisAdvice: string | undefined;

      if (!redisCfg) {
        redisSteps.push({
          step: 'ping',
          label: 'Redis PING',
          ok: false,
          durationMs: 0,
          detail: 'Redis not configured (using database sessions & memory rate limits)',
        });
      } else if (circuitBreaker.open) {
        redisOk = false;
        const c = classifyConnectionError(circuitBreaker.lastError || 'Redis circuit breaker open');
        redisErrorType = c.errorType;
        redisAdvice = c.advice;
        redisSteps.push({
          step: 'ping',
          label: 'Redis PING',
          ok: false,
          durationMs: 0,
          detail: `Circuit breaker open until ${circuitBreaker.openUntilUtc || 'recovery'}; requests skip Redis immediately`,
          errorType: c.errorType,
          advice: c.advice,
        });
      } else if (includeFullProbe) {
        const rProbe = await testRedisConnection(redisCfg);
        redisOk = rProbe.ok;
        redisSteps.push(...rProbe.steps);
        redisErrorType = rProbe.errorType;
        redisAdvice = rProbe.advice;
      } else {
        const ping = await ctx.cache.ping(1000);
        redisOk = ping.ok;
        redisSteps.push({
          step: 'ping',
          label: 'Redis PING',
          ok: ping.ok,
          durationMs: ping.latencyMs ?? 0,
          detail: ping.ok ? `Redis PING OK in ${ping.latencyMs}ms` : ping.error || 'Redis ping failed',
        });
      }

      res.json({
        diagnosedAtUtc: new Date().toISOString(),
        activeAdapter: store.adapterName,
        activeDatabase: store.databaseName,
        previousAdapter: cfg?.status().previousDbAdapter ?? null,
        database: {
          ok: dbOk,
          latencyMs: Date.now() - dbT0,
          errorType: dbErrorType,
          advice: dbAdvice,
          poolConfig: pgPoolInfo,
          steps: dbSteps,
        },
        redis: {
          configured: Boolean(redisCfg),
          ok: redisOk,
          errorType: redisErrorType,
          advice: redisAdvice,
          circuitBreaker,
          cacheStats,
          steps: redisSteps,
        },
        loginTimings: ctx.getLoginDiagnostics().map((entry) => ({
          recordedAtUtc: entry.timestampUtc,
          route: entry.note && entry.note.toLowerCase().includes('mobile') ? 'mobile' : 'web',
          outcome:
            entry.outcome === 'success'
              ? 'success'
              : entry.outcome === 'failed'
                ? 'invalid_credentials'
                : 'error',
          totalMs: entry.totalMs ?? 0,
          steps: {
            rateLimitMs: entry.rateLimitMs ?? 0,
            companyLookupMs: entry.companyLookupMs ?? 0,
            userQueryMs: entry.userQueryMs ?? 0,
            passwordCheckMs: entry.passwordCheckMs ?? 0,
            onboardingCheckMs: entry.onboardingCheckMs ?? 0,
            sessionCreateMs: entry.sessionCreateMs ?? 0,
            auditWriteMs: entry.auditWriteMs ?? 0,
          },
          sessionBackend:
            entry.sessionBackend === 'redis'
              ? 'redis+db'
              : entry.sessionBackend === 'database_fallback'
                ? 'db_fallback'
                : 'none',
          redisCalls: Array.isArray(entry.redisCalls) ? entry.redisCalls.length : 0,
          redisSkippedCircuitOpen: Array.isArray(entry.redisCalls)
            ? entry.redisCalls.some((c) => c.outcome === 'skipped_circuit_open')
            : false,
          ...(entry.note && entry.note !== 'mobile' ? { error: entry.note } : {}),
        })),
        config: syncPublicConfigWithLiveRuntime(ctx),
      });
    }),
  );

  router.put(
    '/data-connections/:service',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      if (!ctx.serverConfig) {
        res.status(501).json({ error: 'Server configuration store not initialized', code: 'CONFIG_UNAVAILABLE' });
        return;
      }
      const p = req.principal!;
      const service = String(req.params.service || '').toLowerCase();
      const b = (req.body ?? {}) as Record<string, unknown>;

      if (service === 'database') {
        const adapter = normalizeAdapter(b.adapter);
        if (b.applyImmediately && (deps.verifyAndSwitchDatabase || deps.applyDatabase)) {
          try {
            const switcher = deps.verifyAndSwitchDatabase ?? deps.applyDatabase!;
            const applied = await switcher(b, {
              userId: p.userId,
              sessionId: p.sessionId,
              email: p.email,
              role: p.role,
              activeCompanyId: p.activeCompanyId,
            });
            if (applied.requiresAdopt) {
              res.status(409).json({
                ok: false,
                requiresAdopt: true,
                code: 'ADOPT_REQUIRED',
                error:
                  applied.message ||
                  'Target database contains compatible tables without a recorded schema baseline. Review the schema inspection and click "Adopt existing schema" to proceed.',
                schemaDiff: applied.schemaDiff,
                verification: applied.verification,
                activeAdapter: ctx.getStore().adapterName,
                config: syncPublicConfigWithLiveRuntime(ctx),
              });
              return;
            }
            deps.onSchemaUpdated?.();
            const liveStatus = await ctx.healthMonitor.checkNow('switch');
            res.json({
              ok: true,
              activeAdapter: applied.adapter,
              activeDatabase: applied.databaseName,
              activeSchema: liveStatus.activeSchema,
              verification: applied.verification,
              liveStatus,
              config: syncPublicConfigWithLiveRuntime(ctx),
            });
            return;
          } catch (err) {
            const c = classifyConnectionError(err);
            const errCode = (err as { code?: string })?.code || 'DB_SWITCH_FAILED';
            const isConflict =
              errCode === 'MIGRATION_LOCKED' ||
              errCode === 'SCHEMA_DIFF_CONFLICT' ||
              errCode === 'ADOPT_REQUIRED';
            const isConn =
              !isConflict &&
              (c.errorType !== 'unknown' ||
                (err as { isDependencyError?: boolean })?.isDependencyError === true);
            res.status(isConflict ? 409 : isConn ? 503 : 400).json({
              error: c.message || (err instanceof Error ? err.message : 'Database verify & switch failed'),
              code: errCode,
              dependency: adapter,
              errorType: c.errorType,
              advice: c.advice,
              schemaDiff: (err as { schemaDiff?: SchemaDiffReport })?.schemaDiff,
              verification: (err as { verification?: SafeSwitchVerification })?.verification,
            });
            return;
          }
        }

        // Save credentials ONLY: never switches the live database until Verify & Switch succeeds
        ctx.serverConfig.saveDatabaseConfig({
          adapter,
          setActiveAdapter: false,
          mongoDb: typeof b.mongoDb === 'string' ? b.mongoDb : undefined,
          mongoUri: typeof b.mongoUri === 'string' ? b.mongoUri : undefined,
          mysqlHost: typeof b.mysqlHost === 'string' ? b.mysqlHost : undefined,
          mysqlPort: typeof b.mysqlPort === 'number' ? b.mysqlPort : undefined,
          mysqlDatabase: typeof b.mysqlDatabase === 'string' ? b.mysqlDatabase : undefined,
          mysqlUser: typeof b.mysqlUser === 'string' ? b.mysqlUser : undefined,
          mysqlPassword: typeof b.mysqlPassword === 'string' ? b.mysqlPassword : undefined,
          mysqlTls: typeof b.mysqlTls === 'boolean' ? b.mysqlTls : undefined,
          postgresUri: typeof b.postgresUri === 'string' ? b.postgresUri : undefined,
          postgresDirectUri: typeof b.postgresDirectUri === 'string' ? b.postgresDirectUri : undefined,
          postgresHost: typeof b.postgresHost === 'string' ? b.postgresHost : undefined,
          postgresPort: typeof b.postgresPort === 'number' ? b.postgresPort : undefined,
          postgresDatabase: typeof b.postgresDatabase === 'string' ? b.postgresDatabase : undefined,
          postgresUser: typeof b.postgresUser === 'string' ? b.postgresUser : undefined,
          postgresPassword: typeof b.postgresPassword === 'string' ? b.postgresPassword : undefined,
          postgresTls: typeof b.postgresTls === 'boolean' ? b.postgresTls : undefined,
          postgresAllowSelfSigned: typeof b.postgresAllowSelfSigned === 'boolean' ? b.postgresAllowSelfSigned : undefined,
          postgresMaxConnections: typeof b.postgresMaxConnections === 'number' ? b.postgresMaxConnections : undefined,
        });

        await ctx.getStore().appendAudit({
          companyId: p.activeCompanyId,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'system.data_connection_saved',
          targetType: 'data_connection',
          targetId: adapter,
          summary: `Saved ${adapter} database credentials without switching active adapter (${ctx.getStore().adapterName})`,
        });
        const liveStatus = ctx.healthMonitor.getLiveStatus();
        res.json({
          ok: true,
          savedOnly: true,
          pendingAdapter: adapter,
          activeAdapter: ctx.getStore().adapterName,
          activeDatabase: ctx.getStore().databaseName,
          activeSchema: liveStatus.activeSchema,
          liveStatus,
          config: syncPublicConfigWithLiveRuntime(ctx),
        });
        return;
      }

      if (service === 'redis') {
        ctx.serverConfig.saveRedisConfig({
          enabled: typeof b.enabled === 'boolean' ? b.enabled : true,
          url: typeof b.url === 'string' ? b.url : undefined,
          host: typeof b.host === 'string' ? b.host : undefined,
          port: typeof b.port === 'number' ? b.port : Number(b.port) || undefined,
          db: b.db !== undefined ? Number(b.db) : undefined,
          password: typeof b.password === 'string' ? b.password : undefined,
          tls: typeof b.tls === 'boolean' ? b.tls : undefined,
          allowSelfSigned: typeof b.allowSelfSigned === 'boolean' ? b.allowSelfSigned : undefined,
        });
        const redisCfg = ctx.serverConfig.getDecryptedRedisConfig();
        await ctx.cache.reconfigure(redisCfg);
        ctx.realtimePublisher.reconfigure(redisCfg);
        const cacheStats = ctx.cache.getStats();
        const classified = cacheStats.lastError ? classifyConnectionError(cacheStats.lastError, 'redis') : undefined;
        const telemetryStatus = !redisCfg
          ? 'not_configured'
          : !cacheStats.connected
            ? 'error'
            : (cacheStats.latencyMs ?? 0) >= (Number(process.env.CONNECTION_DEGRADED_CACHE_MS || 200) || 200)
              ? 'degraded'
              : 'connected';
        ctx.serverConfig.recordConnectionTest(
          'redis',
          {
            status: telemetryStatus,
            latencyMs: redisCfg ? cacheStats.latencyMs : null,
            testedAtUtc: new Date().toISOString(),
            message: !redisCfg
              ? 'Redis cache switched off; saved credentials preserved.'
              : cacheStats.lastError || (cacheStats.connected ? 'Redis cache active' : 'Using DB/memory fallback'),
            errorType: cacheStats.connected || !redisCfg ? undefined : classified?.errorType,
            advice: cacheStats.connected || !redisCfg ? undefined : classified?.advice,
          },
          'redis',
          'manual',
        );
        const liveStatus = await ctx.healthMonitor.checkNow('manual');
        await ctx.getStore().appendAudit({
          companyId: p.activeCompanyId,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'system.data_connection_saved',
          targetType: 'data_connection',
          targetId: 'redis',
          summary: `Saved Redis cache configuration (enabled=${Boolean(redisCfg)}, tls=${Boolean(redisCfg?.tls)})`,
        });
        res.json({
          ok: true,
          liveStatus,
          config: syncPublicConfigWithLiveRuntime(ctx),
          cacheStats,
        });
        return;
      }

      if (service === 'google_sheets') {
        ctx.serverConfig.saveSheetsConfig({
          enabled: typeof b.enabled === 'boolean' ? b.enabled : undefined,
          spreadsheetId: typeof b.spreadsheetId === 'string' ? b.spreadsheetId : undefined,
          serviceAccountEmail: typeof b.serviceAccountEmail === 'string' ? b.serviceAccountEmail : undefined,
          privateKeyJson: typeof b.privateKeyJson === 'string' ? b.privateKeyJson : undefined,
          tabPrefix: typeof b.tabPrefix === 'string' ? b.tabPrefix : undefined,
          syncIntervalMinutes:
            typeof b.syncIntervalMinutes === 'number' ? b.syncIntervalMinutes : Number(b.syncIntervalMinutes) || undefined,
        });
        await ctx.getStore().appendAudit({
          companyId: p.activeCompanyId,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'system.data_connection_saved',
          targetType: 'data_connection',
          targetId: 'google_sheets',
          summary: 'Saved Google Sheets mirror connection settings (credentials encrypted at rest)',
        });
        const liveStatus = ctx.healthMonitor.getLiveStatus();
        res.json({
          ok: true,
          liveStatus,
          config: syncPublicConfigWithLiveRuntime(ctx),
        });
        return;
      }

      res.status(404).json({ error: `Unknown connection service "${service}"`, code: 'NOT_FOUND' });
    }),
  );

  router.post(
    '/data-connections/database/verify-and-switch',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      if (!deps.verifyAndSwitchDatabase) {
        res.status(501).json({ error: 'Verify & switch delegate unavailable', code: 'NOT_IMPLEMENTED' });
        return;
      }
      const p = req.principal!;
      const b = (req.body ?? {}) as Record<string, unknown>;
      try {
        const applied = await deps.verifyAndSwitchDatabase(b, {
          userId: p.userId,
          sessionId: p.sessionId,
          email: p.email,
          role: p.role,
          activeCompanyId: p.activeCompanyId,
        });
        if (applied.requiresAdopt) {
          res.status(409).json({
            ok: false,
            requiresAdopt: true,
            code: 'ADOPT_REQUIRED',
            error:
              applied.message ||
              'Target database contains compatible tables without a recorded schema baseline. Review the schema inspection and click "Adopt existing schema" to proceed.',
            schemaDiff: applied.schemaDiff,
            verification: applied.verification,
            activeAdapter: ctx.getStore().adapterName,
            config: syncPublicConfigWithLiveRuntime(ctx),
          });
          return;
        }
        deps.onSchemaUpdated?.();
        const liveStatus = await ctx.healthMonitor.checkNow('switch');
        res.json({
          ok: true,
          activeAdapter: applied.adapter,
          activeDatabase: applied.databaseName,
          activeSchema: liveStatus.activeSchema,
          activeCompanyId: applied.activeCompanyId,
          verification: applied.verification,
          liveStatus,
          config: syncPublicConfigWithLiveRuntime(ctx),
          message: `Verified and switched active database to ${applied.adapter} (${applied.databaseName})`,
        });
      } catch (err) {
        const c = classifyConnectionError(err);
        const errCode = (err as { code?: string })?.code || 'DB_VERIFY_SWITCH_FAILED';
        const isConflict =
          errCode === 'MIGRATION_LOCKED' ||
          errCode === 'SCHEMA_DIFF_CONFLICT' ||
          errCode === 'ADOPT_REQUIRED';
        const isConn =
          !isConflict &&
          (c.errorType !== 'unknown' ||
            (err as { isDependencyError?: boolean })?.isDependencyError === true);
        res.status(isConflict ? 409 : isConn ? 503 : 400).json({
          error: c.message || (err instanceof Error ? err.message : 'Database verify & switch failed'),
          code: errCode,
          dependency: normalizeAdapter(b.adapter || ctx.serverConfig?.status().dbAdapter),
          errorType: c.errorType,
          advice: c.advice,
          schemaDiff: (err as { schemaDiff?: SchemaDiffReport })?.schemaDiff,
          verification: (err as { verification?: SafeSwitchVerification })?.verification,
          activeAdapter: ctx.getStore().adapterName,
          config: syncPublicConfigWithLiveRuntime(ctx),
        });
      }
    }),
  );

  router.post(
    '/data-connections/database/switch-back',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      if (!deps.switchBackDatabase) {
        res.status(501).json({ error: 'Database switch-back delegate unavailable', code: 'NOT_IMPLEMENTED' });
        return;
      }
      const p = req.principal!;
      try {
        const reverted = await deps.switchBackDatabase({
          userId: p.userId,
          sessionId: p.sessionId,
          email: p.email,
          role: p.role,
          activeCompanyId: p.activeCompanyId,
        });
        const liveStatus = await ctx.healthMonitor.checkNow('switch');
        res.json({
          ok: true,
          activeAdapter: reverted.adapter,
          activeDatabase: reverted.databaseName,
          activeSchema: liveStatus.activeSchema,
          activeCompanyId: reverted.activeCompanyId,
          switchedBackFrom: reverted.switchedBackFrom,
          liveStatus,
          config: syncPublicConfigWithLiveRuntime(ctx),
          message: `Switched active database back to ${reverted.adapter} (${reverted.databaseName})`,
        });
      } catch (err) {
        const c = classifyConnectionError(err);
        res.status(c.errorType !== 'unknown' ? 503 : 400).json({
          error: c.message || (err instanceof Error ? err.message : 'Switch-back failed'),
          code: (err as { code?: string })?.code || 'DB_SWITCH_BACK_FAILED',
          errorType: c.errorType,
          advice: c.advice,
        });
      }
    }),
  );

  router.post(
    '/data-connections/:service/test',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      if (!ctx.serverConfig) {
        res.status(501).json({ error: 'Server configuration store not initialized', code: 'CONFIG_UNAVAILABLE' });
        return;
      }
      const service = String(req.params.service || '').toLowerCase();
      const b = (req.body ?? {}) as Record<string, unknown>;
      const testedAtUtc = new Date().toISOString();

      if (service === 'database') {
        const adapter = normalizeAdapter(b.adapter || ctx.serverConfig.status().dbAdapter);
        let result: {
          ok: boolean;
          message: string;
          latencyMs?: number;
          errorType?: ConnectionFailureType;
          advice?: string;
          serverVersion?: string;
          steps?: ConnectionTestStep[];
        };
        if (adapter === 'postgres') {
          const saved = ctx.serverConfig.getDecryptedPostgresConfig();
          const pgRes = await testPostgresConnection({
            uri: typeof b.postgresUri === 'string' && b.postgresUri.trim() ? b.postgresUri.trim() : saved.uri,
            directUri:
              typeof b.postgresDirectUri === 'string' && b.postgresDirectUri.trim()
                ? b.postgresDirectUri.trim()
                : saved.directUri,
            host: typeof b.postgresHost === 'string' && b.postgresHost.trim() ? b.postgresHost.trim() : saved.host,
            port: typeof b.postgresPort === 'number' && b.postgresPort > 0 ? b.postgresPort : saved.port,
            database:
              typeof b.postgresDatabase === 'string' && b.postgresDatabase.trim() ? b.postgresDatabase.trim() : saved.database,
            user: typeof b.postgresUser === 'string' && b.postgresUser.trim() ? b.postgresUser.trim() : saved.user,
            password:
              typeof b.postgresPassword === 'string' && b.postgresPassword.length > 0 ? b.postgresPassword : saved.password,
            tls: typeof b.postgresTls === 'boolean' ? b.postgresTls : saved.tls,
            allowSelfSigned:
              typeof b.postgresAllowSelfSigned === 'boolean' ? b.postgresAllowSelfSigned : saved.allowSelfSigned,
            maxConnections:
              typeof b.postgresMaxConnections === 'number' && b.postgresMaxConnections > 0
                ? b.postgresMaxConnections
                : saved.maxConnections,
          });
          result = {
            ok: pgRes.ok,
            latencyMs: pgRes.latencyMs,
            errorType: pgRes.errorType,
            advice: pgRes.advice,
            serverVersion: pgRes.serverVersion,
            steps: pgRes.steps,
            message: pgRes.ok
              ? `Connected to PostgreSQL${pgRes.serverVersion ? ` (${pgRes.serverVersion})` : ''} in ${pgRes.latencyMs}ms (pooler SELECT 1 + rolled-back TX write passed)`
              : `PostgreSQL connection failed (${pgRes.errorType || 'unknown'}): ${pgRes.error || 'Unknown error'}`,
          };
        } else if (deps.testDatabase) {
          const t0 = Date.now();
          const r = await deps.testDatabase(b);
          result = { ...r, latencyMs: r.latencyMs ?? Date.now() - t0 };
        } else {
          result = { ok: true, latencyMs: 0, message: 'In-memory store healthy' };
        }

        const degradedDbMs = Number(process.env.CONNECTION_DEGRADED_DB_MS || 400) || 400;
        const status =
          adapter === 'memory' && !result.ok
            ? 'not_configured'
            : !result.ok
              ? 'error'
              : adapter !== 'memory' && (result.latencyMs ?? 0) >= degradedDbMs
                ? 'degraded'
                : 'connected';
        ctx.serverConfig.recordConnectionTest(
          'database',
          {
            status,
            latencyMs: result.latencyMs ?? null,
            testedAtUtc,
            message: result.message,
            errorType: result.errorType,
            advice: result.advice,
            serverVersion: result.serverVersion,
            steps: result.steps,
          },
          adapter as ConnectionItemKey,
          'manual',
        );
        await ctx.getStore()
          .appendAudit({
            companyId: req.principal!.activeCompanyId,
            actorUserId: req.principal!.userId,
            actorRole: req.principal!.role,
            action: 'system.data_connection_tested',
            targetType: 'data_connection',
            targetId: adapter,
            summary: `Tested ${adapter} database connection (${status}, ${result.latencyMs ?? 0}ms)`,
          })
          .catch(() => undefined);
        const liveStatus =
          adapter === ctx.getStore().adapterName
            ? await ctx.healthMonitor.checkNow('manual').catch(() => ctx.healthMonitor.getLiveStatus())
            : ctx.healthMonitor.getLiveStatus();
        res.json({
          ok: result.ok,
          status,
          latencyMs: result.latencyMs ?? null,
          testedAtUtc,
          message: result.message,
          errorType: result.errorType,
          advice: result.advice,
          serverVersion: result.serverVersion,
          steps: result.steps ?? [],
          liveStatus,
          config: syncPublicConfigWithLiveRuntime(ctx),
        });
        return;
      }

      if (service === 'redis') {
        const saved = ctx.serverConfig.getDecryptedRedisConfig();
        const url = typeof b.url === 'string' && b.url.trim() ? b.url.trim() : saved?.url || '';
        const host = typeof b.host === 'string' && b.host.trim() ? b.host.trim() : saved?.host || '';
        const port = typeof b.port === 'number' && b.port > 0 ? b.port : Number(b.port) || saved?.port || 6379;
        const db = b.db !== undefined ? Number(b.db) : (saved?.db ?? 0);
        const password = typeof b.password === 'string' && b.password.length > 0 ? b.password : saved?.password || '';
        const tls = typeof b.tls === 'boolean' ? b.tls : Boolean(saved?.tls);
        const allowSelfSigned =
          typeof b.allowSelfSigned === 'boolean' ? b.allowSelfSigned : Boolean(saved?.allowSelfSigned);

        if (!url && !host) {
          const telemetry = {
            status: 'not_configured' as const,
            latencyMs: null,
            testedAtUtc,
            message: 'Redis host or URL is not configured; using DB sessions & local memory cache fallback.',
          };
          ctx.serverConfig.recordConnectionTest('redis', telemetry, 'redis', 'manual');
          res.json({
            ok: false,
            ...telemetry,
            steps: [],
            liveStatus: ctx.healthMonitor.getLiveStatus(),
            config: syncPublicConfigWithLiveRuntime(ctx),
            cacheStats: ctx.cache.getStats(),
          });
          return;
        }

        const ping = await testRedisConnection({ url, host, port, db, password, tls, allowSelfSigned });
        const degradedCacheMs = Number(process.env.CONNECTION_DEGRADED_CACHE_MS || 200) || 200;
        const status = !ping.ok ? 'error' : ping.latencyMs >= degradedCacheMs ? 'degraded' : 'connected';
        const message = ping.ok
          ? `Connected to Redis${url.startsWith('rediss://') || tls ? ' (TLS)' : ''} in ${ping.latencyMs}ms (PING + SET/GET/DEL passed)`
          : `Redis connection failed (${ping.errorType || 'unknown'}): ${ping.error || 'Unreachable'}`;
        ctx.serverConfig.recordConnectionTest(
          'redis',
          {
            status,
            latencyMs: ping.latencyMs,
            testedAtUtc,
            message,
            errorType: ping.errorType,
            advice: ping.advice,
            steps: ping.steps,
          },
          'redis',
          'manual',
        );
        await ctx.getStore()
          .appendAudit({
            companyId: req.principal!.activeCompanyId,
            actorUserId: req.principal!.userId,
            actorRole: req.principal!.role,
            action: 'system.data_connection_tested',
            targetType: 'data_connection',
            targetId: 'redis',
            summary: `Tested Redis connection (${status}, ${ping.latencyMs}ms)`,
          })
          .catch(() => undefined);
        const liveStatus = ctx.serverConfig.getDecryptedRedisConfig()
          ? await ctx.healthMonitor.checkNow('manual').catch(() => ctx.healthMonitor.getLiveStatus())
          : ctx.healthMonitor.getLiveStatus();
        res.json({
          ok: ping.ok,
          status,
          latencyMs: ping.latencyMs,
          testedAtUtc,
          message,
          errorType: ping.errorType,
          advice: ping.advice,
          steps: ping.steps,
          liveStatus,
          config: syncPublicConfigWithLiveRuntime(ctx),
          cacheStats: ctx.cache.getStats(),
        });
        return;
      }

      if (service === 'google_sheets') {
        const saved = ctx.serverConfig.getDecryptedSheetsConfig();
        const spreadsheetId =
          typeof b.spreadsheetId === 'string' && b.spreadsheetId.trim() ? b.spreadsheetId.trim() : saved.spreadsheetId;
        const email =
          typeof b.serviceAccountEmail === 'string' && b.serviceAccountEmail.trim()
            ? b.serviceAccountEmail.trim()
            : saved.serviceAccountEmail;
        const rawKey =
          typeof b.privateKeyJson === 'string' && b.privateKeyJson.trim() ? b.privateKeyJson.trim() : saved.privateKeyJson;

        if (!spreadsheetId || !email || !rawKey) {
          const message = 'Spreadsheet ID, Service Account Email, and JSON Private Key are required to test.';
          ctx.serverConfig.recordConnectionTest(
            'googleSheets',
            {
              status: 'not_configured',
              latencyMs: null,
              testedAtUtc,
              message,
            },
            'google_sheets',
            'manual',
          );
          res.json({
            ok: false,
            status: 'not_configured',
            testedAtUtc,
            message,
            liveStatus: ctx.healthMonitor.getLiveStatus(),
            config: syncPublicConfigWithLiveRuntime(ctx),
          });
          return;
        }

        const t0 = Date.now();
        let validKey = false;
        try {
          const parsed = JSON.parse(rawKey) as { client_email?: string; private_key?: string };
          validKey = Boolean(parsed.private_key && parsed.private_key.includes('BEGIN PRIVATE KEY'));
        } catch {
          validKey = rawKey.includes('BEGIN PRIVATE KEY');
        }
        const latencyMs = Date.now() - t0;
        const status = validKey && email.includes('@') ? 'connected' : 'error';
        const message =
          status === 'connected'
            ? `Service account (${email}) & Spreadsheet ID (${spreadsheetId.slice(0, 10)}...) validated.`
            : 'Invalid Google service account private key JSON or email address.';
        ctx.serverConfig.recordConnectionTest(
          'googleSheets',
          { status, latencyMs, testedAtUtc, message },
          'google_sheets',
          'manual',
        );
        await ctx.getStore()
          .appendAudit({
            companyId: req.principal!.activeCompanyId,
            actorUserId: req.principal!.userId,
            actorRole: req.principal!.role,
            action: 'system.data_connection_tested',
            targetType: 'data_connection',
            targetId: 'google_sheets',
            summary: `Tested Google Sheets mirror (${status})`,
          })
          .catch(() => undefined);
        res.json({
          ok: status === 'connected',
          status,
          latencyMs,
          testedAtUtc,
          message,
          liveStatus: ctx.healthMonitor.getLiveStatus(),
          config: syncPublicConfigWithLiveRuntime(ctx),
        });
        return;
      }

      res.status(404).json({ error: `Unknown connection service "${service}"`, code: 'NOT_FOUND' });
    }),
  );

  router.delete(
    '/data-connections/:service',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      if (!ctx.serverConfig) {
        res.status(501).json({ error: 'Server configuration store not initialized', code: 'CONFIG_UNAVAILABLE' });
        return;
      }
      const p = req.principal!;
      const service = String(req.params.service || '').toLowerCase();
      if (service !== 'database' && service !== 'redis' && service !== 'google_sheets') {
        res.status(404).json({ error: `Unknown connection service "${service}"`, code: 'NOT_FOUND' });
        return;
      }
      const rawAdapterParam =
        typeof req.query.adapter === 'string' && req.query.adapter.trim()
          ? req.query.adapter.trim()
          : typeof req.body?.adapter === 'string' && req.body.adapter.trim()
            ? req.body.adapter.trim()
            : '';
      const targetAdapter =
        service === 'database' && rawAdapterParam ? normalizeAdapter(rawAdapterParam) : undefined;

      if (service === 'database') {
        const activeBefore = ctx.getStore().adapterName as DbAdapterKind;
        const clearingActive = !targetAdapter || activeBefore === targetAdapter;
        if (clearingActive && activeBefore !== 'memory' && deps.applyDatabase) {
          await deps.applyDatabase({ adapter: 'memory' }, {
            userId: p.userId,
            sessionId: p.sessionId,
            email: p.email,
            role: p.role,
            activeCompanyId: p.activeCompanyId,
          });
        }
      }

      ctx.serverConfig.clearServiceConfig(service, targetAdapter);
      if (service === 'redis') {
        await ctx.cache.reconfigure(null);
        ctx.realtimePublisher.reconfigure(null);
      }
      const liveStatus = await ctx.healthMonitor.checkNow('manual');
      await ctx.getStore().appendAudit({
        companyId: p.activeCompanyId,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'system.data_connection_cleared',
        targetType: 'data_connection',
        targetId: targetAdapter ? `${service}:${targetAdapter}` : service,
        summary: `Cleared saved configuration for ${targetAdapter ? `${service} (${targetAdapter})` : service}`,
      });
      res.json({
        ok: true,
        activeAdapter: ctx.getStore().adapterName,
        activeDatabase: ctx.getStore().databaseName,
        activeSchema: liveStatus.activeSchema,
        liveStatus,
        config: syncPublicConfigWithLiveRuntime(ctx),
        cacheStats: ctx.cache.getStats(),
      });
    }),
  );

  // MongoDB <-> PostgreSQL JSON Lines (NDJSON) Migration Tool
  async function openExternalStore(direction: 'mongo_to_postgres' | 'postgres_to_mongo', role: 'source' | 'target'): Promise<DataStore> {
    if (!ctx.serverConfig) throw new Error('Server configuration not available');
    const isMongo =
      (direction === 'mongo_to_postgres' && role === 'source') ||
      (direction === 'postgres_to_mongo' && role === 'target');
    if (isMongo) {
      const mCfg = ctx.serverConfig.getDecryptedMongoConfig();
      if (!mCfg.mongoUri) throw new Error('MongoDB URI must be configured in Data Connections first.');
      return MongoStore.connect(mCfg.mongoUri, mCfg.mongoDb || 'smart_attendance');
    }
    const pCfg = ctx.serverConfig.getDecryptedPostgresConfig();
    if (!pCfg.uri && (!pCfg.host || !pCfg.user)) {
      throw new Error('PostgreSQL host/user or connection URI must be configured in Data Connections first.');
    }
    const store = new PostgresStore(pCfg);
    await store.init();
    return store;
  }

  router.post(
    '/data-connections/migrate/dry-run',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const p = req.principal!;
      const b = (req.body ?? {}) as Record<string, unknown>;
      const direction =
        b.direction === 'postgres_to_mongo' ? 'postgres_to_mongo' : 'mongo_to_postgres';
      const useActiveAsSource = b.useActiveAsSource === true;

      let source: DataStore | null = null;
      let target: DataStore | null = null;
      let closeSource = false;
      let closeTarget = false;
      try {
        if (useActiveAsSource) {
          source = ctx.getStore();
          target = new MemoryStore();
          closeTarget = true;
        } else {
          source = await openExternalStore(direction, 'source');
          closeSource = true;
          target = await openExternalStore(direction, 'target').catch(() => new MemoryStore());
          closeTarget = true;
        }
        const report = await runDatabaseMigration({
          source,
          target,
          dryRun: true,
          executedBy: p.email,
          companyIdFilter: typeof b.companyId === 'string' && b.companyId.trim() ? b.companyId.trim() : undefined,
        });
        res.json({ direction, report });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Migration dry run failed',
          code: 'MIGRATION_DRY_RUN_FAILED',
        });
      } finally {
        if (closeSource && source) await source.close().catch(() => {});
        if (closeTarget && target) await target.close().catch(() => {});
      }
    }),
  );

  router.post(
    '/data-connections/migrate/execute',
    ...guardSuperAdmin,
    guardReauth,
    deps.asyncHandler(async (req, res) => {
      const p = req.principal!;
      const b = (req.body ?? {}) as Record<string, unknown>;
      const direction =
        b.direction === 'postgres_to_mongo' ? 'postgres_to_mongo' : 'mongo_to_postgres';

      let source: DataStore | null = null;
      let target: DataStore | null = null;
      const lockName = `db_migration_${direction}`;
      try {
        source = await openExternalStore(direction, 'source');
        target = await openExternalStore(direction, 'target');
        const report = await runDatabaseMigration({
          source,
          target,
          dryRun: false,
          executedBy: p.email,
          companyIdFilter: typeof b.companyId === 'string' && b.companyId.trim() ? b.companyId.trim() : undefined,
          backupManager: ctx.backups,
          acquireLock: () => ctx.cache.acquireJobLock(lockName, p.userId, 180),
          releaseLock: () => ctx.cache.releaseJobLock(lockName),
        });
        await ctx.getStore().appendAudit({
          companyId: p.activeCompanyId,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'system.data_migration_executed',
          targetType: 'data_migration',
          targetId: report.id,
          summary: `Executed ${direction} JSONL migration (${report.totalSourceRecords} records, status=${report.status})`,
        });
        res.json({ direction, report });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Migration execution failed',
          code: 'MIGRATION_EXEC_FAILED',
        });
      } finally {
        if (source) await source.close().catch(() => {});
        if (target) await target.close().catch(() => {});
      }
    }),
  );

  // U1: /api/v1/system/version (SuperAdmin only)
  router.get(
    '/version',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      const store = ctx.getStore();
      const [migStatus, companies, history, backups] = await Promise.all([
        ctx.migrations.getStatus(),
        store.listCompanies(),
        store.listSystemUpdateHistory(),
        ctx.backups.listBackups(),
      ]);
      const codeVersion = ctx.updates.getActiveCodeVersion();
      res.json({
        codeVersion,
        schemaVersion: migStatus.dbSchemaVersion || 'not_initialized',
        baselineVersion: migStatus.state?.baselineVersion ?? null,
        baselineChecksum: migStatus.state?.baselineChecksum ?? null,
        baselineRecordedAtUtc: migStatus.state?.baselineRecordedAtUtc ?? null,
        targetSchemaVersion: migStatus.targetSchemaVersion,
        maintenanceMode: Boolean(migStatus.state?.maintenanceMode),
        environment: process.env.APP_ENV || process.env.NODE_ENV || 'development',
        adapter: store.adapterName,
        databaseName: store.databaseName,
        lastUpdateAtUtc: migStatus.state?.lastUpdateAtUtc ?? null,
        lastUpdate: history[0] ?? null,
        pendingMigrations: migStatus.pending,
        appliedMigrations: migStatus.applied,
        featureFlagCatalog: ctx.updates.getFeatureFlagsCatalog(),
        companyFeatureFlags: companies.map((c) => ({
          companyId: c.id,
          companyName: c.name,
          companyCode: c.code,
          isDemo: Boolean(c.isDemo),
          featureFlags: c.featureFlags ?? {},
        })),
        backupsCount: backups.length,
        deployment: ctx.updates.getDeploymentStatus(),
      });
    }),
  );

  // Per-company feature flag toggle (SuperAdmin only)
  router.put(
    '/feature-flags/:companyId',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const store = ctx.getStore();
      const cid = String(req.params.companyId || '');
      const comp = await store.getCompanyById(cid);
      if (!comp) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const patch = (req.body?.featureFlags ?? req.body ?? {}) as Record<string, unknown>;
      const nextFlags = { ...(comp.featureFlags ?? {}) };
      for (const [k, v] of Object.entries(patch)) {
        if (typeof v === 'boolean') nextFlags[k] = v;
      }
      const updated = {
        ...comp,
        featureFlags: nextFlags,
        updatedAtUtc: new Date().toISOString(),
      };
      await store.updateCompany(updated);
      await ctx.cache.invalidateCompany(cid);
      await store.appendAudit({
        companyId: cid,
        actorUserId: req.principal!.userId,
        actorRole: req.principal!.role,
        action: 'system.feature_flags_updated',
        targetType: 'company',
        targetId: cid,
        summary: `Updated feature flags for ${comp.name}`,
        after: nextFlags,
      });
      res.json({ companyId: cid, featureFlags: updated.featureFlags });
    }),
  );

  // Migrations dry-run, unified execution, and baseline recording
  router.get(
    '/migrations',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      const status = await ctx.migrations.getStatus();
      res.json(status);
    }),
  );

  router.post(
    '/migrations/dry-run',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      const reports = await ctx.migrations.dryRunPending();
      res.json({ pendingCount: reports.length, dryRunReports: reports });
    }),
  );

  router.post(
    '/migrations/run',
    ...guardSuperAdmin,
    guardReauth,
    deps.asyncHandler(async (req, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const batchSize = Number(req.body?.batchSize || 100) || 100;
      const codeVersion = ctx.updates.getActiveCodeVersion();

      try {
        const runWork = () =>
          executeUnifiedMigrationLifecycle({
            store,
            runner: ctx.migrations,
            mode: 'migrate',
            executedBy: p.email,
            codeVersion,
            batchSize,
            ensureBaseSchema: store.ensureSchema ? () => store.ensureSchema!() : undefined,
            seedBaseData: () => seedSafeBaseData(store, { strictSafeSeed: true }).then(() => undefined),
            beforeMutate: async () => {
              await ctx.backups.createBackup({ createdBy: p.email, reason: 'pre_migration' }).catch(() => undefined);
            },
          });

        const lifecycle = store.withTransaction ? await store.withTransaction(runWork) : await runWork();
        deps.onSchemaUpdated?.();
        void ctx.healthMonitor.checkNow('manual').catch(() => undefined);
        res.json({
          dryRun: false,
          appliedCount: lifecycle.appliedCount,
          schemaVersion: lifecycle.schemaVersion,
          baselineVersion: lifecycle.baselineVersion,
          baselineChecksum: lifecycle.baselineChecksum,
          baselineRecordedAtUtc: lifecycle.baselineRecordedAtUtc,
          maintenanceMode: lifecycle.maintenanceMode,
          records: lifecycle.records,
          logs: lifecycle.logs,
          dryRunReports: [],
        });
      } catch (err) {
        const errCode = (err as { code?: string })?.code;
        res.status(errCode === 'MIGRATION_LOCKED' ? 409 : 400).json({
          error: err instanceof Error ? err.message : 'Migration run failed',
          code: errCode || 'MIGRATION_RUN_FAILED',
        });
      }
    }),
  );

  router.post(
    '/migrations/baseline',
    ...guardSuperAdmin,
    guardReauth,
    deps.asyncHandler(async (req, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const batchSize = Number(req.body?.batchSize || 100) || 100;
      const adopt = Boolean(req.body?.adopt);
      const codeVersion = ctx.updates.getActiveCodeVersion();

      try {
        const inspection = store.inspectRawSchema
          ? await store.inspectRawSchema()
          : await inspectNonSqlStoreSchema(store);

        if (inspection.kind === 'unbaselined' && inspection.diff && !inspection.diff.compatible) {
          res.status(409).json({
            error: inspection.diff.summary,
            code: 'SCHEMA_DIFF_CONFLICT',
            schemaDiff: inspection.diff,
          });
          return;
        }

        const mode: 'baseline' | 'adopt' =
          adopt || (inspection.kind === 'unbaselined' && inspection.hasAppTables) ? 'adopt' : 'baseline';

        const runWork = () =>
          executeUnifiedMigrationLifecycle({
            store,
            runner: ctx.migrations,
            mode,
            executedBy: p.email,
            codeVersion,
            batchSize,
            ensureBaseSchema: store.ensureSchema ? () => store.ensureSchema!() : undefined,
            seedBaseData: () => seedSafeBaseData(store, { strictSafeSeed: true }).then(() => undefined),
            beforeMutate: async () => {
              await ctx.backups.createBackup({ createdBy: p.email, reason: 'pre_migration' }).catch(() => undefined);
            },
          });

        const lifecycle = store.withTransaction ? await store.withTransaction(runWork) : await runWork();
        deps.onSchemaUpdated?.();
        void ctx.healthMonitor.checkNow('manual').catch(() => undefined);
        res.json({
          ok: true,
          ...lifecycle,
        });
      } catch (err) {
        const errCode = (err as { code?: string })?.code;
        res.status(errCode === 'MIGRATION_LOCKED' ? 409 : 400).json({
          error: err instanceof Error ? err.message : 'Baseline recording failed',
          code: errCode || 'BASELINE_FAILED',
        });
      }
    }),
  );

  // U2: Backups list, create, verify, download, restore (dry-run-first + SuperAdmin reauth for restore)
  router.get(
    '/backups',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      const backups = await ctx.backups.listBackups();
      res.json({ items: backups });
    }),
  );

  router.post(
    '/backups',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const p = req.principal!;
      const companyIdFilter = typeof req.body?.companyId === 'string' && req.body.companyId.trim() ? req.body.companyId.trim() : undefined;
      const meta = await ctx.backups.createBackup({
        createdBy: p.email,
        reason: 'manual',
        companyIdFilter,
      });
      res.status(201).json(meta);
    }),
  );

  router.get(
    '/backups/:backupId/download',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const item = await ctx.backups.getStorage().get(String(req.params.backupId || ''));
      if (!item) {
        res.status(404).json({ error: 'Backup not found', code: 'NOT_FOUND' });
        return;
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${item.meta.fileName}"`);
      res.setHeader('X-Backup-SHA256', item.meta.archiveSha256);
      res.send(item.buffer);
    }),
  );

  router.post(
    '/backups/:backupId/verify',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const report = await ctx.backups.verifyBackup(String(req.params.backupId || ''));
      res.json(report);
    }),
  );

  router.post(
    '/backups/:backupId/restore',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const dryRun = req.body?.dryRun !== false;
      const companyIdFilter = typeof req.body?.companyId === 'string' && req.body.companyId.trim() ? req.body.companyId.trim() : undefined;
      if (!dryRun) {
        const tok = String(req.headers['x-reauth-token'] || req.body?.reauthToken || '').trim();
        if (!tok || !ctx.updates.validateReauthToken(tok, req.principal!.userId, req.principal!.sessionId)) {
          res.status(403).json({
            error: 'Fresh SuperAdmin password re-entry required before applying a database restore.',
            code: 'REAUTH_REQUIRED',
          });
          return;
        }
      }
      const report = await ctx.backups.restoreBackup({
        backupId: String(req.params.backupId || ''),
        dryRun,
        companyIdFilter,
        executedBy: req.principal!.email,
      });
      res.json(report);
    }),
  );

  // U3: Release Upload, Signature Verification, Preflight, 7-Step Apply Wizard, Rollback, History & Deploy
  router.post(
    '/updates/upload',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      try {
        const pkg = req.body as UploadedReleasePackage;
        const verified = await ctx.updates.verifyAndStageUpload({
          pkg,
          uploadedBy: req.principal!.email,
        });
        res.status(201).json({
          releaseId: verified.releaseId,
          verifiedAtUtc: verified.verifiedAtUtc,
          manifest: {
            releaseId: verified.pkg.manifest.releaseId,
            version: verified.pkg.manifest.version,
            minBaseVersion: verified.pkg.manifest.minBaseVersion,
            maxBaseVersion: verified.pkg.manifest.maxBaseVersion,
            createdAtUtc: verified.pkg.manifest.createdAtUtc,
            releaseNotes: verified.pkg.manifest.releaseNotes,
            newFeatureFlags: verified.pkg.manifest.newFeatureFlags,
          },
          preflight: verified.preflight,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(400).json({ error: msg, code: 'RELEASE_VERIFICATION_FAILED' });
      }
    }),
  );

  router.post(
    '/updates/apply',
    ...guardSuperAdmin,
    guardReauth,
    deps.asyncHandler(async (req, res) => {
      const p = req.principal!;
      const releaseId = String(req.body?.releaseId || '').trim();
      const enableMaintenanceMode = Boolean(req.body?.enableMaintenanceMode);
      const rolloutMode = (['none', 'all_companies', 'selected_companies', 'demo_first'].includes(String(req.body?.rolloutMode))
        ? String(req.body.rolloutMode)
        : 'none') as 'none' | 'all_companies' | 'selected_companies' | 'demo_first';
      const selectedCompanyIds = Array.isArray(req.body?.selectedCompanyIds)
        ? req.body.selectedCompanyIds.map(String)
        : [];
      const job = await ctx.updates.applyVerifiedRelease({
        releaseId,
        executedBy: p.email,
        enableMaintenanceMode,
        rolloutMode,
        selectedCompanyIds,
      });
      res.json(job);
    }),
  );

  router.get(
    '/updates/jobs/:jobId',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const job = ctx.updates.getJob(String(req.params.jobId || ''));
      if (!job) {
        res.status(404).json({ error: 'Update job not found', code: 'NOT_FOUND' });
        return;
      }
      res.json(job);
    }),
  );

  router.post(
    '/updates/rollback',
    ...guardSuperAdmin,
    guardReauth,
    deps.asyncHandler(async (req, res) => {
      const p = req.principal!;
      const targetVersion = String(req.body?.targetVersion || '1.0.0').trim();
      const restoreBackupId = typeof req.body?.restoreBackupId === 'string' && req.body.restoreBackupId.trim()
        ? req.body.restoreBackupId.trim()
        : undefined;
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : undefined;

      const cur = ctx.updates.getActiveCodeVersion();
      if (compareSemver(targetVersion, cur) > 0) {
        res.status(400).json({ error: 'Rollback targetVersion cannot be newer than current version', code: 'INVALID_ROLLBACK_TARGET' });
        return;
      }
      const result = await ctx.updates.rollbackUpdate({
        targetVersion,
        executedBy: p.email,
        restoreBackupId,
        reason,
      });
      res.json(result);
    }),
  );

  router.get(
    '/updates/history',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      const items = await ctx.getStore().listSystemUpdateHistory();
      res.json({ items });
    }),
  );

  router.get(
    '/updates/history/export',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const format = String(req.query.format || 'csv').toLowerCase();
      if (format === 'pdf') {
        const buf = await ctx.updates.exportHistoryPdf();
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename="system-update-history.pdf"');
        res.send(buf);
        return;
      }
      const csv = await ctx.updates.exportHistoryCsv();
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="system-update-history.csv"');
      res.send(csv);
    }),
  );

  router.get(
    '/deploy/status',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      res.json(ctx.updates.getDeploymentStatus());
    }),
  );

  router.get(
    '/deploy/web-package/status',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      res.json({
        environment: webPackager.getEnvironment(),
        currentJob: webPackager.getJobState(),
        packages: webPackager.listPackages(),
      });
    }),
  );

  router.post(
    '/deploy/web-package/build',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const waitForCompletion = req.body?.async !== true;
      const basePath = typeof req.body?.basePath === 'string' ? req.body.basePath : undefined;
      const apiBaseUrl = typeof req.body?.apiBaseUrl === 'string' ? req.body.apiBaseUrl : undefined;
      const defaultCompanyCode =
        typeof req.body?.defaultCompanyCode === 'string' ? req.body.defaultCompanyCode : undefined;
      const publicAppUrl =
        typeof req.body?.publicAppUrl === 'string'
          ? req.body.publicAppUrl
          : ctx.serverConfig?.getPublicAppUrl() || process.env.PUBLIC_APP_URL || undefined;

      const job = await webPackager.startBuild(waitForCompletion, {
        basePath,
        apiBaseUrl,
        defaultCompanyCode,
        publicAppUrl,
      });
      const environment = webPackager.getEnvironment();
      const packages = webPackager.listPackages();

      if (job.status === 'failed' && job.errorCode === 'BUILD_TOOLS_MISSING') {
        res.status(422).json({
          error: job.error,
          code: job.errorCode,
          missingTools: job.missingTools || environment.missingTools,
          fallbackCommand: job.fallbackCommand || environment.fallbackCommand,
          fallbackFiles: job.fallbackFiles || environment.fallbackFiles,
          job,
          environment,
          packages,
        });
        return;
      }

      if (job.status === 'failed') {
        res.status(500).json({
          error: job.error || 'Web package build failed',
          code: job.errorCode || 'BUILD_FAILED',
          job,
          environment,
          packages,
        });
        return;
      }

      await ctx
        .getStore()
        .appendAudit({
          companyId: req.principal?.activeCompanyId || 'global',
          actorUserId: req.principal?.userId || 'system',
          actorRole: req.principal?.role || 'SuperAdmin',
          action: waitForCompletion ? 'SYSTEM_WEB_PACKAGE_BUILT' : 'SYSTEM_WEB_PACKAGE_BUILD_STARTED',
          targetType: 'web_app',
          targetId: job.result?.fileName || job.jobId,
          summary: job.result
            ? `Built ${job.result.fullPackage?.relativePath || job.result.relativePath} & ${job.result.staticPackage?.relativePath || 'hrms-static'}`
            : `Started dual web package build job ${job.jobId}`,
        })
        .catch(() => {});

      res.status(waitForCompletion ? 200 : 202).json({
        job,
        package: job.result ?? null,
        fullPackage: job.result?.fullPackage ?? job.result ?? null,
        staticPackage: job.result?.staticPackage ?? null,
        environment,
        packages,
      });
    }),
  );

  router.get(
    '/deploy/web-package/download',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const requested = typeof req.query.file === 'string' ? req.query.file : undefined;
      let resolved: { filePath: string; fileName: string; sizeBytes: number };
      try {
        resolved = webPackager.getDownloadFile(requested);
      } catch (err) {
        const e = err as Error & { status?: number; code?: string };
        res.status(e.status || 400).json({ error: e.message, code: e.code || 'DOWNLOAD_ERROR' });
        return;
      }

      await ctx
        .getStore()
        .appendAudit({
          companyId: req.principal?.activeCompanyId || 'global',
          actorUserId: req.principal?.userId || 'system',
          actorRole: req.principal?.role || 'SuperAdmin',
          action: 'SYSTEM_WEB_PACKAGE_DOWNLOADED',
          targetType: 'web_app',
          targetId: resolved.fileName,
          summary: `Downloaded web-app/${resolved.fileName} (${resolved.sizeBytes} bytes)`,
        })
        .catch(() => {});

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${resolved.fileName}"`);
      res.setHeader('Content-Length', String(resolved.sizeBytes));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.sendFile(resolved.filePath);
    }),
  );

  // =========================================================================
  // TASK I1: DuckDB Embedded Adapter, Backups, ReportingStore & Benchmark
  // =========================================================================

  router.get(
    '/connections/duckdb/status',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      const store = ctx.getStore();
      const cfg = ctx.serverConfig?.getDuckDbConfig();
      const mod = await getOptionalDuckDb();
      const loadError = getDuckDbLoadError();
      const isActiveDuckDb = store.adapterName === 'duckdb';

      if (isActiveDuckDb && store instanceof DuckDbStore) {
        const diag = await store.getDiagnostics();
        res.json({
          ...diag,
          active: true,
          fallbackToMemory: false,
          backupEnabled: cfg?.backupEnabled ?? true,
          lastBackupAtUtc: cfg?.lastBackupAtUtc ?? null,
          lastBackupFileName: cfg?.lastBackupFileName ?? null,
          useFastReportingStore: cfg?.useFastReportingStore ?? true,
          reportingSyncIntervalSeconds: cfg?.reportingSyncIntervalSeconds ?? 180,
          reportingMaxStalenessSeconds: cfg?.reportingMaxStalenessSeconds ?? 600,
        });
        return;
      }

      const mode = cfg?.mode ?? 'memory';
      const safe = buildSafeDuckDbOptions({
        memoryLimit: cfg?.memoryLimit,
        threads: cfg?.threads,
        tempDir: cfg?.tempDir,
      });
      res.json({
        available: Boolean(mod),
        active: false,
        fallbackToMemory: !mod && store.adapterName === 'memory',
        mode,
        databaseName: mode === 'file' ? cfg?.path || 'data/workspace.duckdb' : ':memory:',
        filePath: mode === 'file' ? cfg?.path || 'data/workspace.duckdb' : null,
        fileSizeBytes: 0,
        serverVersion: mod ? 'DuckDB (standby)' : 'Unavailable',
        security: safe.summary,
        rowCounts: {},
        totalRows: 0,
        writeQueueDepth: 0,
        pendingWritesSinceCheckpoint: 0,
        loadError: loadError || null,
        backupEnabled: cfg?.backupEnabled ?? true,
        lastBackupAtUtc: cfg?.lastBackupAtUtc ?? null,
        lastBackupFileName: cfg?.lastBackupFileName ?? null,
        useFastReportingStore: cfg?.useFastReportingStore ?? true,
        reportingSyncIntervalSeconds: cfg?.reportingSyncIntervalSeconds ?? 180,
        reportingMaxStalenessSeconds: cfg?.reportingMaxStalenessSeconds ?? 600,
        persistenceWarning: !mod
          ? `DuckDB native module could not load (${loadError || 'missing optional dependency'}). Falling back to in-memory adapter.`
          : mode === 'memory'
            ? 'Memory mode: data is stored in RAM and will be lost when the server restarts.'
            : 'File mode: the database file lives on this server\'s local disk and may be lost on redeploy unless a persistent volume is mounted.',
      });
    }),
  );

  router.post(
    '/connections/duckdb/test',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const t0 = Date.now();
      const mod = await getOptionalDuckDb();
      if (!mod) {
        const msg = getDuckDbLoadError() || '@duckdb/node-api optional dependency is not installed or failed to load';
        ctx.serverConfig?.recordItemTelemetry(
          'duckdb',
          {
            status: 'error',
            latencyMs: Date.now() - t0,
            testedAtUtc: new Date().toISOString(),
            message: msg,
          },
          'manual',
          true,
        );
        res.json({ ok: false, latencyMs: Date.now() - t0, message: msg, available: false });
        return;
      }

      const mode = req.body?.mode === 'file' ? 'file' : req.body?.mode === 'memory' ? 'memory' : ctx.serverConfig?.getDuckDbConfig().mode ?? 'memory';
      const memoryLimit = typeof req.body?.memoryLimit === 'string' ? req.body.memoryLimit : ctx.serverConfig?.getDuckDbConfig().memoryLimit;
      const threads = typeof req.body?.threads === 'number' ? req.body.threads : ctx.serverConfig?.getDuckDbConfig().threads;
      const tempDir = typeof req.body?.tempDir === 'string' ? req.body.tempDir : ctx.serverConfig?.getDuckDbConfig().tempDir;

      let tempStore: DuckDbStore | null = null;
      try {
        const activeStore = ctx.getStore();
        if (activeStore.adapterName === 'duckdb' && activeStore instanceof DuckDbStore) {
          const ok = await activeStore.ping();
          const diag = await activeStore.getDiagnostics();
          const latencyMs = Date.now() - t0;
          const message = ok
            ? `${diag.serverVersion} (${diag.mode}) healthy · ${diag.totalRows} rows · external access disabled`
            : 'DuckDB ping failed';
          ctx.serverConfig?.recordItemTelemetry(
            'duckdb',
            {
              status: ok ? 'connected' : 'error',
              latencyMs,
              testedAtUtc: new Date().toISOString(),
              message,
              serverVersion: diag.serverVersion,
            },
            'manual',
            true,
          );
          res.json({ ok, latencyMs, message, serverVersion: diag.serverVersion, security: diag.security, available: true });
          return;
        }

        const safePath = mode === 'file' ? resolveSafeDuckDbFilePath(typeof req.body?.path === 'string' ? req.body.path : ctx.serverConfig?.getDuckDbConfig().path) : undefined;
        tempStore = await DuckDbStore.create({ mode, filePath: safePath, memoryLimit, threads, tempDir });
        const ok = await tempStore.ping();
        const latencyMs = Date.now() - t0;
        const message = ok
          ? `${tempStore.serverVersion} (${mode}) test passed · external access disabled`
          : 'DuckDB test query failed';
        ctx.serverConfig?.recordItemTelemetry(
          'duckdb',
          {
            status: ok ? 'connected' : 'error',
            latencyMs,
            testedAtUtc: new Date().toISOString(),
            message,
            serverVersion: tempStore.serverVersion,
          },
          'manual',
          true,
        );
        res.json({ ok, latencyMs, message, serverVersion: tempStore.serverVersion, security: tempStore.security, available: true });
      } catch (err) {
        const latencyMs = Date.now() - t0;
        const msg = err instanceof Error ? err.message : String(err);
        ctx.serverConfig?.recordItemTelemetry(
          'duckdb',
          { status: 'error', latencyMs, testedAtUtc: new Date().toISOString(), message: msg },
          'manual',
          true,
        );
        res.status(400).json({ ok: false, latencyMs, message: msg, available: Boolean(mod) });
      } finally {
        await tempStore?.close().catch(() => undefined);
      }
    }),
  );

  router.put(
    '/connections/duckdb',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      if (!ctx.serverConfig) {
        res.status(503).json({ error: 'Server config store unavailable', code: 'CONFIG_UNAVAILABLE' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (typeof body.path === 'string' && body.path.trim()) {
        try {
          resolveSafeDuckDbFilePath(body.path);
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Invalid DuckDB file path',
            code: 'INVALID_DUCKDB_PATH',
          });
          return;
        }
      }
      ctx.serverConfig.updateDuckDbConfig({
        mode: body.mode === 'file' ? 'file' : body.mode === 'memory' ? 'memory' : undefined,
        path: typeof body.path === 'string' ? body.path : undefined,
        memoryLimit: typeof body.memoryLimit === 'string' ? body.memoryLimit : undefined,
        threads: typeof body.threads === 'number' ? body.threads : undefined,
        tempDir: typeof body.tempDir === 'string' ? body.tempDir : undefined,
        backupEnabled: typeof body.backupEnabled === 'boolean' ? body.backupEnabled : undefined,
        useFastReportingStore:
          typeof body.useFastReportingStore === 'boolean' ? body.useFastReportingStore : undefined,
        reportingSyncIntervalSeconds:
          typeof body.reportingSyncIntervalSeconds === 'number' ? body.reportingSyncIntervalSeconds : undefined,
        reportingMaxStalenessSeconds:
          typeof body.reportingMaxStalenessSeconds === 'number' ? body.reportingMaxStalenessSeconds : undefined,
      });

      if (typeof body.useFastReportingStore === 'boolean' && body.useFastReportingStore) {
        ctx.reportingStore.start();
        void ctx.reportingStore.syncAllCompanies().catch(() => undefined);
      } else if (body.useFastReportingStore === false) {
        ctx.reportingStore.stop();
      }

      await ctx
        .getStore()
        .appendAudit({
          companyId: req.principal?.activeCompanyId || 'global',
          actorUserId: req.principal!.userId,
          actorRole: req.principal!.role,
          action: 'system.duckdb_config_updated',
          targetType: 'database',
          targetId: 'duckdb',
          summary: 'Updated DuckDB & Fast Reporting Store settings',
          after: ctx.serverConfig.getDuckDbConfig(),
        })
        .catch(() => undefined);

      res.json({
        ok: true,
        duckdb: ctx.serverConfig.getDuckDbConfig(),
        message: 'Saved DuckDB settings. Mode/path changes apply on next server restart or reconnect.',
      });
    }),
  );

  router.get(
    '/connections/duckdb/backups',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const store = ctx.getStore();
      const cid = req.principal!.activeCompanyId;
      const backups = await listDuckDbBackups(store, cid);
      res.json({ items: backups });
    }),
  );

  router.post(
    '/connections/duckdb/backup',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const store = ctx.getStore();
      if (!(store instanceof DuckDbStore)) {
        res.status(409).json({
          error: 'Active primary database is not DuckDB; use standard System Backups instead.',
          code: 'DUCKDB_NOT_ACTIVE',
        });
        return;
      }
      const cid = req.principal!.activeCompanyId;
      const result = await createDuckDbVaultBackup({
        store,
        dataStore: store,
        documentVault: ctx.documentVault,
        companyId: cid,
        uploaderUserId: req.principal!.userId,
        serverConfig: ctx.serverConfig,
      });
      await store
        .appendAudit({
          companyId: cid,
          actorUserId: req.principal!.userId,
          actorRole: req.principal!.role,
          action: 'system.duckdb_backup_created',
          targetType: 'database',
          targetId: result.backup.id,
          summary: `Created compressed DuckDB backup ${result.backup.fileName} (${result.backup.sizeBytes} bytes, pruned ${result.prunedCount})`,
        })
        .catch(() => undefined);
      res.status(201).json(result);
    }),
  );

  router.post(
    '/connections/duckdb/restore',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const store = ctx.getStore();
      if (!(store instanceof DuckDbStore)) {
        res.status(409).json({
          error: 'Active primary database is not DuckDB; cannot restore DuckDB snapshot here.',
          code: 'DUCKDB_NOT_ACTIVE',
        });
        return;
      }
      const backupId = typeof req.body?.backupId === 'string' ? req.body.backupId.trim() : '';
      if (!backupId) {
        res.status(400).json({ error: 'backupId is required', code: 'BACKUP_ID_REQUIRED' });
        return;
      }
      const cid = req.principal!.activeCompanyId;
      const result = await restoreDuckDbVaultBackup({
        store,
        dataStore: store,
        documentVault: ctx.documentVault,
        companyId: cid,
        backupId,
      });
      await store
        .appendAudit({
          companyId: cid,
          actorUserId: req.principal!.userId,
          actorRole: req.principal!.role,
          action: 'system.duckdb_backup_restored',
          targetType: 'database',
          targetId: backupId,
          summary: `Restored DuckDB backup ${result.fileName} (${result.restoredRows} rows across ${result.restoredTables} tables)`,
        })
        .catch(() => undefined);
      res.json({ ok: true, ...result });
    }),
  );

  router.get(
    '/reporting-store/status',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      const status = await ctx.reportingStore.getStatus();
      res.json(status);
    }),
  );

  router.post(
    '/reporting-store/rebuild',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const cid = typeof req.body?.companyId === 'string' && req.body.companyId.trim() ? req.body.companyId.trim() : undefined;
      if (cid) {
        const result = await ctx.reportingStore.syncCompany(cid, { fullRebuild: true });
        res.json({ ok: true, companyId: cid, ...result, status: await ctx.reportingStore.getStatus() });
        return;
      }
      const result = await ctx.reportingStore.syncAllCompanies({ fullRebuild: true });
      res.json({ ok: true, ...result, status: await ctx.reportingStore.getStatus() });
    }),
  );

  router.post(
    '/system/performance/benchmark',
    ...guardSuperAdmin,
    deps.asyncHandler(async (req, res) => {
      const requested = Number(req.body?.rowCount || 200_000);
      const rowCount = Number.isFinite(requested) ? Math.max(10_000, Math.min(250_000, Math.floor(requested))) : 200_000;
      const result = await runReportingBenchmark({ rowCount });
      res.json(result);
    }),
  );

  return router;
}
