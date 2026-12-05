import express from 'express';
import type { AppContext } from '../app-context.ts';
import { compareSemver } from '../version.ts';
import type { RequestWithAuth } from './modules-router.ts';
import type { UploadedReleasePackage } from '../modules/updates.ts';

export interface SystemRouterDeps {
  authMiddleware: express.RequestHandler;
  asyncHandler: (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ) => express.RequestHandler;
}

function requireSuperAdmin(req: RequestWithAuth, res: express.Response, next: express.NextFunction): void {
  const p = req.principal;
  if (!p) {
    res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
    return;
  }
  if (p.role !== 'SuperAdmin') {
    res.status(403).json({
      error: 'System updates, migrations, and backups are restricted to SuperAdmin only.',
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
        error: 'Fresh SuperAdmin password re-entry is required before applying updates, rollbacks, restores, or rollouts.',
        code: 'REAUTH_REQUIRED',
      });
      return;
    }
    next();
  };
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
