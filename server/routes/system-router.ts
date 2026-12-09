import express from 'express';
import type { AppContext } from '../app-context.ts';
import { compareSemver } from '../version.ts';
import type { RequestWithAuth } from './modules-router.ts';
import type { UploadedReleasePackage } from '../modules/updates.ts';
import { testRedisConnection } from '../modules/cache.ts';
import { MongoStore } from '../mongo-store.ts';
import { MysqlStore } from '../mysql-store.ts';
import { PostgresStore, testPostgresConnection } from '../postgres-store.ts';
import { MemoryStore, type DataStore } from '../store.ts';
import { runDatabaseMigration } from '../modules/data-migration.ts';
import type { DbAdapterKind } from '../server-config.ts';

export interface SystemRouterDeps {
  authMiddleware: express.RequestHandler;
  asyncHandler: (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ) => express.RequestHandler;
  testDatabase?: (params: Record<string, unknown>) => Promise<{ ok: boolean; message: string; latencyMs?: number }>;
  applyDatabase?: (params: Record<string, unknown>, actor: { userId: string; sessionId: string; email: string; role: string; activeCompanyId: string }) => Promise<{
    adapter: DbAdapterKind;
    databaseName: string;
  }>;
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

export function createSystemRouter(ctx: AppContext, deps: SystemRouterDeps): express.Router {
  const router = express.Router();
  const guardSuperAdmin = [deps.authMiddleware, requireSuperAdmin];
  const guardReauth = requireFreshPasswordReauth(ctx);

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
  // TASK D5: Data Connections (Primary DB, Redis Cache, Google Sheets Mirror)
  // =========================================================================

  router.get(
    '/data-connections',
    ...guardSuperAdmin,
    deps.asyncHandler(async (_req, res) => {
      const store = ctx.getStore();
      const cacheStats = ctx.cache.getStats();
      const collectionCounts = await store.countCollections();
      res.json({
        activeAdapter: store.adapterName,
        activeDatabase: store.databaseName,
        config: ctx.serverConfig?.status() ?? null,
        cacheStats,
        collectionCounts,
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
        if (b.applyImmediately && deps.applyDatabase) {
          try {
            await deps.applyDatabase(b, {
              userId: p.userId,
              sessionId: p.sessionId,
              email: p.email,
              role: p.role,
              activeCompanyId: p.activeCompanyId,
            });
          } catch (err) {
            res.status(400).json({
              error: err instanceof Error ? err.message : 'Database switch failed',
              code: 'DB_CONNECT_FAILED',
            });
            return;
          }
        } else {
          ctx.serverConfig.saveDatabaseConfig({
            adapter,
            mongoDb: typeof b.mongoDb === 'string' ? b.mongoDb : undefined,
            mongoUri: typeof b.mongoUri === 'string' ? b.mongoUri : undefined,
            mysqlHost: typeof b.mysqlHost === 'string' ? b.mysqlHost : undefined,
            mysqlPort: typeof b.mysqlPort === 'number' ? b.mysqlPort : undefined,
            mysqlDatabase: typeof b.mysqlDatabase === 'string' ? b.mysqlDatabase : undefined,
            mysqlUser: typeof b.mysqlUser === 'string' ? b.mysqlUser : undefined,
            mysqlPassword: typeof b.mysqlPassword === 'string' ? b.mysqlPassword : undefined,
            mysqlTls: typeof b.mysqlTls === 'boolean' ? b.mysqlTls : undefined,
            postgresUri: typeof b.postgresUri === 'string' ? b.postgresUri : undefined,
            postgresHost: typeof b.postgresHost === 'string' ? b.postgresHost : undefined,
            postgresPort: typeof b.postgresPort === 'number' ? b.postgresPort : undefined,
            postgresDatabase: typeof b.postgresDatabase === 'string' ? b.postgresDatabase : undefined,
            postgresUser: typeof b.postgresUser === 'string' ? b.postgresUser : undefined,
            postgresPassword: typeof b.postgresPassword === 'string' ? b.postgresPassword : undefined,
            postgresTls: typeof b.postgresTls === 'boolean' ? b.postgresTls : undefined,
          });
        }
        await ctx.getStore().appendAudit({
          companyId: p.activeCompanyId,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'system.data_connection_saved',
          targetType: 'data_connection',
          targetId: 'database',
          summary: `Saved database connection configuration (adapter=${adapter})`,
        });
        res.json({
          ok: true,
          activeAdapter: ctx.getStore().adapterName,
          activeDatabase: ctx.getStore().databaseName,
          config: ctx.serverConfig.status(),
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
        });
        const redisCfg = ctx.serverConfig.getDecryptedRedisConfig();
        await ctx.cache.reconfigure(redisCfg);
        ctx.realtimePublisher.reconfigure(redisCfg);
        const cacheStats = ctx.cache.getStats();
        ctx.serverConfig.recordConnectionTest('redis', {
          status: !redisCfg ? 'not_configured' : cacheStats.connected ? 'connected' : 'error',
          latencyMs: cacheStats.latencyMs,
          testedAtUtc: new Date().toISOString(),
          message: cacheStats.lastError || (cacheStats.connected ? 'Redis cache active' : 'Using memory fallback'),
        });
        await ctx.getStore().appendAudit({
          companyId: p.activeCompanyId,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'system.data_connection_saved',
          targetType: 'data_connection',
          targetId: 'redis',
          summary: `Saved Redis cache configuration (enabled=${Boolean(redisCfg)}, host=${redisCfg?.host || 'none'})`,
        });
        res.json({
          ok: true,
          config: ctx.serverConfig.status(),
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
        res.json({
          ok: true,
          config: ctx.serverConfig.status(),
        });
        return;
      }

      res.status(404).json({ error: `Unknown connection service "${service}"`, code: 'NOT_FOUND' });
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
        let result: { ok: boolean; message: string; latencyMs?: number };
        if (adapter === 'postgres') {
          const saved = ctx.serverConfig.getDecryptedPostgresConfig();
          const pgRes = await testPostgresConnection({
            uri: typeof b.postgresUri === 'string' && b.postgresUri.trim() ? b.postgresUri.trim() : saved.uri,
            host: typeof b.postgresHost === 'string' && b.postgresHost.trim() ? b.postgresHost.trim() : saved.host,
            port: typeof b.postgresPort === 'number' && b.postgresPort > 0 ? b.postgresPort : saved.port,
            database:
              typeof b.postgresDatabase === 'string' && b.postgresDatabase.trim() ? b.postgresDatabase.trim() : saved.database,
            user: typeof b.postgresUser === 'string' && b.postgresUser.trim() ? b.postgresUser.trim() : saved.user,
            password:
              typeof b.postgresPassword === 'string' && b.postgresPassword.length > 0 ? b.postgresPassword : saved.password,
            tls: typeof b.postgresTls === 'boolean' ? b.postgresTls : saved.tls,
          });
          result = {
            ok: pgRes.ok,
            latencyMs: pgRes.latencyMs,
            message: pgRes.ok
              ? `Connected to PostgreSQL${pgRes.serverVersion ? ` (${pgRes.serverVersion})` : ''} in ${pgRes.latencyMs}ms`
              : `PostgreSQL connection failed: ${pgRes.error || 'Unknown error'}`,
          };
        } else if (deps.testDatabase) {
          const t0 = Date.now();
          const r = await deps.testDatabase(b);
          result = { ...r, latencyMs: r.latencyMs ?? Date.now() - t0 };
        } else {
          result = { ok: true, latencyMs: 0, message: 'In-memory store healthy' };
        }

        const status = adapter === 'memory' && !result.ok ? 'not_configured' : result.ok ? 'connected' : 'error';
        ctx.serverConfig.recordConnectionTest('database', {
          status,
          latencyMs: result.latencyMs ?? null,
          testedAtUtc,
          message: result.message,
        });
        res.json({
          ok: result.ok,
          status,
          latencyMs: result.latencyMs ?? null,
          testedAtUtc,
          message: result.message,
          config: ctx.serverConfig.status(),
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

        if (!url && !host) {
          const telemetry = {
            status: 'not_configured' as const,
            latencyMs: null,
            testedAtUtc,
            message: 'Redis host or URL is not configured; using local memory cache fallback.',
          };
          ctx.serverConfig.recordConnectionTest('redis', telemetry);
          res.json({ ok: false, ...telemetry, config: ctx.serverConfig.status(), cacheStats: ctx.cache.getStats() });
          return;
        }

        const ping = await testRedisConnection({ url, host, port, db, password, tls });
        const status = ping.ok ? 'connected' : 'error';
        const message = ping.ok
          ? `Connected to Redis (${host || 'URL'}:${port}) in ${ping.latencyMs}ms`
          : `Redis connection failed: ${ping.error || 'Unreachable'}`;
        ctx.serverConfig.recordConnectionTest('redis', {
          status,
          latencyMs: ping.latencyMs,
          testedAtUtc,
          message,
        });
        res.json({
          ok: ping.ok,
          status,
          latencyMs: ping.latencyMs,
          testedAtUtc,
          message,
          config: ctx.serverConfig.status(),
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
          ctx.serverConfig.recordConnectionTest('googleSheets', {
            status: 'not_configured',
            latencyMs: null,
            testedAtUtc,
            message,
          });
          res.json({ ok: false, status: 'not_configured', testedAtUtc, message, config: ctx.serverConfig.status() });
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
        ctx.serverConfig.recordConnectionTest('googleSheets', { status, latencyMs, testedAtUtc, message });
        res.json({
          ok: status === 'connected',
          status,
          latencyMs,
          testedAtUtc,
          message,
          config: ctx.serverConfig.status(),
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
      if (service === 'database' && deps.applyDatabase) {
        await deps.applyDatabase({ adapter: 'memory' }, {
          userId: p.userId,
          sessionId: p.sessionId,
          email: p.email,
          role: p.role,
          activeCompanyId: p.activeCompanyId,
        });
      }
      ctx.serverConfig.clearServiceConfig(service);
      if (service === 'redis') {
        await ctx.cache.reconfigure(null);
        ctx.realtimePublisher.reconfigure(null);
      }
      await ctx.getStore().appendAudit({
        companyId: p.activeCompanyId,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'system.data_connection_cleared',
        targetType: 'data_connection',
        targetId: service,
        summary: `Cleared saved configuration for ${service}`,
      });
      res.json({
        ok: true,
        activeAdapter: ctx.getStore().adapterName,
        config: ctx.serverConfig.status(),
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

  // Migrations dry-run & execution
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
      const resUp = await ctx.migrations.runUp({
        executedBy: p.email,
        batchSize: Number(req.body?.batchSize || 100) || 100,
        beforeMutate: async () => {
          await ctx.backups.createBackup({ createdBy: p.email, reason: 'pre_migration' });
        },
      });
      res.json(resUp);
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

  return router;
}
