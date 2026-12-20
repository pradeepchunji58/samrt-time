import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { uuidv7, verifyPassword } from '../crypto.ts';
import type { DataStore, SystemUpdateHistoryRecord } from '../store.ts';
import {
  BASELINE_SCHEMA_VERSION,
  compareSemver,
  DEFAULT_FEATURE_FLAGS_CATALOG,
  getBuildMetadata,
  getCodeVersion,
  isValidSemver,
  type FeatureFlagDescriptor,
} from '../version.ts';
import {
  composeRoutePublicUrl,
  getConfiguredBasePath,
  type ServerConfigStore,
} from '../server-config.ts';
import { composePublicAppUrl, normalizeOriginOrUrl } from '../../shared/base-path.ts';
import type { BackupManager, BackupMetadata } from './backup.ts';
import {
  hydrateSerializedMigration,
  MigrationRunner,
  type MigrationDefinition,
  type MigrationDryRunResult,
  type SerializedMigrationDef,
} from './migrations.ts';
import type { FileStorage } from './onboarding.ts';
import { renderGenericTableReportPdf } from './pdf-engine.ts';

export interface ReleaseManifest {
  releaseId: string;
  version: string;
  minBaseVersion: string;
  maxBaseVersion: string;
  createdAtUtc: string;
  appBundleSha256: string;
  migrationPackSha256: string;
  extraFiles?: Array<{ name: string; sha256: string }>;
  releaseNotes: string;
  newFeatureFlags: FeatureFlagDescriptor[];
  deployStrategy: 'persistent_disk' | 'stateless_container' | 'hybrid';
  signatureBase64: string;
  publicKeyFingerprint?: string;
}

export interface ReleaseAppBundle {
  version: string;
  builtAtUtc: string;
  serverEntrySha256: string;
  webBundleSha256: string;
  translationsIncluded: string[];
  featureFlagsCatalog: FeatureFlagDescriptor[];
  bundleContentBase64?: string;
}

export interface ReleaseMigrationPack {
  targetSchemaVersion: string;
  migrations: SerializedMigrationDef[];
  schemaSnapshot: Record<string, unknown>;
  dryRunExpectations?: Record<string, { expectedMinAffected?: number; summary?: string }>;
}

export interface UploadedReleasePackage {
  manifest: ReleaseManifest;
  appBundle: ReleaseAppBundle;
  migrationPack: ReleaseMigrationPack;
  extraFiles?: Array<{ name: string; contentBase64: string }>;
}

export interface VerifiedReleaseSession {
  releaseId: string;
  verifiedAtUtc: string;
  verifiedBy: string;
  pkg: UploadedReleasePackage;
  hydratedMigrations: MigrationDefinition[];
  preflight: PreflightReport;
}

export interface PreflightReport {
  compatible: boolean;
  compatibilityReasons: string[];
  currentCodeVersion: string;
  currentSchemaVersion: string;
  targetVersion: string;
  targetSchemaVersion: string;
  signatureVerified: boolean;
  hashesVerified: boolean;
  freeDiskBytes: number;
  estimatedBackupBytes: number;
  diskSpaceSufficient: boolean;
  pendingMigrations: Array<{
    id: string;
    version: string;
    name: string;
    checksum: string;
    dryRun: MigrationDryRunResult;
  }>;
  totalAffectedRecords: number;
  newFeatureFlags: FeatureFlagDescriptor[];
  estimatedDurationSeconds: number;
  deployMode: 'persistent_disk' | 'stateless_container';
}

export type WizardStepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface ApplyWizardStep {
  stepNumber: number;
  key:
    | 'confirm_auth'
    | 'pre_update_backup'
    | 'maintenance_mode'
    | 'run_migrations'
    | 'smoke_checks'
    | 'feature_rollout'
    | 'finalize';
  title: string;
  status: WizardStepStatus;
  percent: number;
  message: string;
}

export interface ApplyUpdateJob {
  jobId: string;
  releaseId: string;
  fromVersion: string;
  toVersion: string;
  status: 'running' | 'completed' | 'failed' | 'rolled_back';
  executedBy: string;
  startedAtUtc: string;
  finishedAtUtc?: string;
  enableMaintenanceMode: boolean;
  rolloutMode: 'none' | 'all_companies' | 'selected_companies' | 'demo_first';
  selectedCompanyIds: string[];
  preUpdateBackup?: BackupMetadata;
  steps: ApplyWizardStep[];
  logs: string[];
  errorMessage?: string;
}

export interface DeploymentSlotState {
  mode: 'persistent_disk' | 'stateless_container';
  buildMode: 'full' | 'static';
  activeVersion: string;
  previousVersion?: string;
  publicAppUrl?: string;
  basePath: string;
  apiBaseUrl?: string;
  allowedOrigins: string[];
  cookieDomain?: string;
  cookiePath: string;
  cookieSameSite?: string;
  defaultCompanyCode?: string;
  documentVaultCallbackUrl?: string;
  googleOAuthCallbackUrl?: string;
  packageOutputDir: string;
  nodeVersion?: string;
  databaseEngine?: string;
  databaseName?: string;
  buildDateUtc?: string | null;
  environment?: string;
  stagedVersions: Array<{ version: string; releaseId: string; stagedAtUtc: string; bundleSha256: string }>;
  containerInstructions: string[];
}

export function canonicalReleasePayload(manifest: Omit<ReleaseManifest, 'signatureBase64' | 'publicKeyFingerprint'>): string {
  const orderedExtra = [...(manifest.extraFiles ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const orderedFlags = [...(manifest.newFeatureFlags ?? [])]
    .map((f) => f.key)
    .sort();
  return JSON.stringify({
    releaseId: manifest.releaseId,
    version: manifest.version,
    minBaseVersion: manifest.minBaseVersion,
    maxBaseVersion: manifest.maxBaseVersion,
    createdAtUtc: manifest.createdAtUtc,
    appBundleSha256: manifest.appBundleSha256,
    migrationPackSha256: manifest.migrationPackSha256,
    extraFiles: orderedExtra,
    releaseNotesHash: crypto.createHash('sha256').update(manifest.releaseNotes || '', 'utf8').digest('hex'),
    featureFlagKeys: orderedFlags,
    deployStrategy: manifest.deployStrategy,
  });
}

export function sha256Json(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function verifyReleasePackageSignature(
  pkg: UploadedReleasePackage,
  publicKeyPem: string,
): { ok: boolean; reason?: string } {
  const cleanPem = (publicKeyPem || '').trim();
  if (!cleanPem) {
    return { ok: false, reason: 'RELEASE_SIGNING_PUBLIC_KEY is not configured on the server.' };
  }
  const sigB64 = (pkg.manifest?.signatureBase64 || '').trim();
  if (!sigB64) {
    return { ok: false, reason: 'Release manifest is missing digital signature (signatureBase64).' };
  }

  // Verify artifact hashes before signature check
  const actualAppHash = sha256Json(pkg.appBundle);
  if (actualAppHash !== pkg.manifest.appBundleSha256) {
    return {
      ok: false,
      reason: `App bundle SHA-256 mismatch (expected=${pkg.manifest.appBundleSha256}, actual=${actualAppHash}).`,
    };
  }
  const actualMigHash = sha256Json(pkg.migrationPack);
  if (actualMigHash !== pkg.manifest.migrationPackSha256) {
    return {
      ok: false,
      reason: `Migration pack SHA-256 mismatch (expected=${pkg.manifest.migrationPackSha256}, actual=${actualMigHash}).`,
    };
  }
  if (pkg.manifest.extraFiles && pkg.manifest.extraFiles.length > 0) {
    const provided = new Map((pkg.extraFiles ?? []).map((f) => [f.name, f.contentBase64]));
    for (const ef of pkg.manifest.extraFiles) {
      const b64 = provided.get(ef.name);
      if (!b64) {
        return { ok: false, reason: `Missing extra release file "${ef.name}"` };
      }
      const actual = crypto.createHash('sha256').update(Buffer.from(b64, 'base64')).digest('hex');
      if (actual !== ef.sha256) {
        return { ok: false, reason: `Extra file "${ef.name}" SHA-256 mismatch.` };
      }
    }
  }

  const canonical = canonicalReleasePayload({
    releaseId: pkg.manifest.releaseId,
    version: pkg.manifest.version,
    minBaseVersion: pkg.manifest.minBaseVersion,
    maxBaseVersion: pkg.manifest.maxBaseVersion,
    createdAtUtc: pkg.manifest.createdAtUtc,
    appBundleSha256: pkg.manifest.appBundleSha256,
    migrationPackSha256: pkg.manifest.migrationPackSha256,
    extraFiles: pkg.manifest.extraFiles,
    releaseNotes: pkg.manifest.releaseNotes,
    newFeatureFlags: pkg.manifest.newFeatureFlags,
    deployStrategy: pkg.manifest.deployStrategy,
  });

  try {
    const keyObj = crypto.createPublicKey(cleanPem);
    const ok = crypto.verify(null, Buffer.from(canonical, 'utf8'), keyObj, Buffer.from(sigB64, 'base64'));
    if (!ok) {
      return { ok: false, reason: 'Ed25519 signature verification failed (unsigned or tampered release package).' };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      reason: `Invalid signature or public key format: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export class UpdateManager {
  private readonly getStore: () => DataStore;
  private readonly runner: MigrationRunner;
  private readonly backupManager: BackupManager;
  private readonly publicKeyOverride?: string;
  private readonly verifiedReleases = new Map<string, VerifiedReleaseSession>();
  private readonly jobs = new Map<string, ApplyUpdateJob>();
  private readonly reauthTokens = new Map<string, { userId: string; sessionId: string; expiresAtMs: number }>();
  private runtimeVersionOverride: string | null = null;
  private readonly stagingDir: string;
  private readonly fileStorage?: FileStorage;
  private readonly serverConfig?: ServerConfigStore;

  constructor(options: {
    getStore: () => DataStore;
    runner: MigrationRunner;
    backupManager: BackupManager;
    fileStorage?: FileStorage;
    serverConfig?: ServerConfigStore;
    publicKeyPem?: string;
    stagingDir?: string;
  }) {
    this.getStore = options.getStore;
    this.runner = options.runner;
    this.backupManager = options.backupManager;
    this.fileStorage = options.fileStorage;
    this.serverConfig = options.serverConfig;
    this.publicKeyOverride = options.publicKeyPem;
    this.stagingDir = path.resolve(options.stagingDir ?? path.join(process.cwd(), '.smart-attendance-releases'));
  }

  getPublicKeyPem(): string {
    return (this.publicKeyOverride ?? process.env.RELEASE_SIGNING_PUBLIC_KEY ?? '').trim();
  }

  getActiveCodeVersion(): string {
    return this.runtimeVersionOverride || getCodeVersion();
  }

  setRuntimeCodeVersionForApply(version: string | null): void {
    this.runtimeVersionOverride = version;
  }

  async issueReauthToken(params: {
    userId: string;
    sessionId: string;
    password: string;
  }): Promise<{ ok: boolean; reauthToken?: string; expiresAtUtc?: string; reason?: string }> {
    const store = this.getStore();
    const user = await store.getUserById(params.userId);
    if (!user || !user.active || user.role !== 'SuperAdmin') {
      return { ok: false, reason: 'SuperAdmin account not found or inactive' };
    }
    if (!params.password || !verifyPassword(params.password, user.passwordHash)) {
      return { ok: false, reason: 'Incorrect password for SuperAdmin confirmation' };
    }
    const token = crypto.randomBytes(24).toString('hex');
    const expiresAtMs = Date.now() + 10 * 60_000;
    this.reauthTokens.set(token, { userId: params.userId, sessionId: params.sessionId, expiresAtMs });
    return {
      ok: true,
      reauthToken: token,
      expiresAtUtc: new Date(expiresAtMs).toISOString(),
    };
  }

  validateReauthToken(token: string, userId: string, sessionId: string): boolean {
    const rec = this.reauthTokens.get((token || '').trim());
    if (!rec) return false;
    if (rec.expiresAtMs < Date.now()) {
      this.reauthTokens.delete(token);
      return false;
    }
    return rec.userId === userId && rec.sessionId === sessionId;
  }

  getFeatureFlagsCatalog(): FeatureFlagDescriptor[] {
    const extra: FeatureFlagDescriptor[] = [];
    for (const rel of this.verifiedReleases.values()) {
      for (const f of rel.pkg.manifest.newFeatureFlags ?? []) {
        if (!DEFAULT_FEATURE_FLAGS_CATALOG.some((d) => d.key === f.key) && !extra.some((e) => e.key === f.key)) {
          extra.push(f);
        }
      }
    }
    return [...DEFAULT_FEATURE_FLAGS_CATALOG, ...extra];
  }

  private detectDeployMode(): 'persistent_disk' | 'stateless_container' {
    if (process.env.K_SERVICE || process.env.CONTAINER_DEPLOY_MODE === 'stateless') {
      return 'stateless_container';
    }
    return 'persistent_disk';
  }

  private getFreeDiskBytes(): number {
    try {
      const stat = fs.statfsSync(process.cwd());
      return Number(stat.bavail) * Number(stat.bsize);
    } catch {
      return 10 * 1024 * 1024 * 1024;
    }
  }

  async verifyAndStageUpload(params: {
    pkg: UploadedReleasePackage;
    uploadedBy: string;
    publicKeyPem?: string;
  }): Promise<VerifiedReleaseSession> {
    const { pkg } = params;
    if (!pkg?.manifest || !pkg?.appBundle || !pkg?.migrationPack) {
      throw new Error('Release upload must include manifest, appBundle, and migrationPack');
    }
    if (!isValidSemver(pkg.manifest.version)) {
      throw new Error(`Invalid release semantic version "${pkg.manifest.version}"`);
    }
    if (pkg.appBundle.version !== pkg.manifest.version) {
      throw new Error(`Version mismatch between manifest (${pkg.manifest.version}) and appBundle (${pkg.appBundle.version})`);
    }
    if (pkg.migrationPack.targetSchemaVersion !== pkg.manifest.version && compareSemver(pkg.migrationPack.targetSchemaVersion, pkg.manifest.version) > 0) {
      throw new Error(`Migration pack target schema (${pkg.migrationPack.targetSchemaVersion}) exceeds release version (${pkg.manifest.version})`);
    }
    const forbiddenExtra = (pkg.extraFiles ?? []).find((f) => /(^|[\\/])openspec([\\/]|$)/i.test(String(f?.name || '')));
    const forbiddenManifestExtra = (pkg.manifest.extraFiles ?? []).find((f) => /(^|[\\/])openspec([\\/]|$)/i.test(String(f?.name || '')));
    if (forbiddenExtra || forbiddenManifestExtra) {
      const err = new Error('Release bundle must not contain files under openspec/.') as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }

    const sigCheck = verifyReleasePackageSignature(pkg, params.publicKeyPem ?? this.getPublicKeyPem());
    if (!sigCheck.ok) {
      const err = new Error(sigCheck.reason || 'Release signature verification failed') as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }

    const hydratedMigrations: MigrationDefinition[] = (pkg.migrationPack.migrations ?? []).map((spec) =>
      hydrateSerializedMigration(spec),
    );

    const store = this.getStore();
    const state = await store.getSystemSchemaState();
    const currentCodeVersion = this.getActiveCodeVersion();
    const currentSchemaVersion = state?.schemaVersion || BASELINE_SCHEMA_VERSION;
    const reasons: string[] = [];

    if (compareSemver(pkg.manifest.version, currentCodeVersion) <= 0) {
      reasons.push(`Release version (${pkg.manifest.version}) must be newer than current code version (${currentCodeVersion}).`);
    }
    if (compareSemver(currentCodeVersion, pkg.manifest.minBaseVersion) < 0) {
      reasons.push(`Current version (${currentCodeVersion}) is below release minimum base version (${pkg.manifest.minBaseVersion}).`);
    }
    if (compareSemver(currentCodeVersion, pkg.manifest.maxBaseVersion) > 0) {
      reasons.push(`Current version (${currentCodeVersion}) exceeds release maximum base version (${pkg.manifest.maxBaseVersion}).`);
    }

    // Dry-run pending migrations without mutating anything or altering main runner registry
    const tempRunner = new MigrationRunner(store, this.runner.listDefinitions());
    tempRunner.registerDynamicMigrations(hydratedMigrations);
    const dryRuns = await tempRunner.dryRunPending();
    const totalAffectedRecords = dryRuns.reduce((sum, item) => sum + item.result.affectedCount, 0);

    const estimatedBackupBytes = await this.backupManager.estimateBackupSizeBytes();
    const freeDiskBytes = this.getFreeDiskBytes();
    const diskSpaceSufficient = freeDiskBytes > estimatedBackupBytes * 3;
    if (!diskSpaceSufficient) {
      reasons.push('Insufficient free disk space for safe pre-update backup and staging.');
    }

    const preflight: PreflightReport = {
      compatible: reasons.length === 0,
      compatibilityReasons: reasons,
      currentCodeVersion,
      currentSchemaVersion,
      targetVersion: pkg.manifest.version,
      targetSchemaVersion: pkg.migrationPack.targetSchemaVersion,
      signatureVerified: true,
      hashesVerified: true,
      freeDiskBytes,
      estimatedBackupBytes,
      diskSpaceSufficient,
      pendingMigrations: dryRuns.map((d) => ({
        id: d.id,
        version: d.version,
        name: d.name,
        checksum: d.checksum,
        dryRun: d.result,
      })),
      totalAffectedRecords,
      newFeatureFlags: pkg.manifest.newFeatureFlags ?? [],
      estimatedDurationSeconds: Math.max(5, Math.ceil(totalAffectedRecords / 50) + 4),
      deployMode: this.detectDeployMode(),
    };

    const session: VerifiedReleaseSession = {
      releaseId: pkg.manifest.releaseId,
      verifiedAtUtc: new Date().toISOString(),
      verifiedBy: params.uploadedBy,
      pkg,
      hydratedMigrations,
      preflight,
    };
    this.verifiedReleases.set(session.releaseId, session);
    return session;
  }

  getVerifiedRelease(releaseId: string): VerifiedReleaseSession | null {
    return this.verifiedReleases.get(releaseId) ?? null;
  }

  getJob(jobId: string): ApplyUpdateJob | null {
    return this.jobs.get(jobId) ?? null;
  }

  async applyVerifiedRelease(params: {
    releaseId: string;
    executedBy: string;
    enableMaintenanceMode: boolean;
    rolloutMode: ApplyUpdateJob['rolloutMode'];
    selectedCompanyIds?: string[];
  }): Promise<ApplyUpdateJob> {
    const verified = this.verifiedReleases.get(params.releaseId);
    if (!verified) {
      throw new Error(`Verified release "${params.releaseId}" was not found. Re-upload and run preflight first.`);
    }
    if (!verified.preflight.compatible) {
      throw new Error(`Release preflight failed: ${verified.preflight.compatibilityReasons.join('; ')}`);
    }

    const store = this.getStore();
    const fromVersion = this.getActiveCodeVersion();
    const toVersion = verified.pkg.manifest.version;
    const jobId = uuidv7();
    const startedMs = Date.now();
    const startedAtUtc = new Date(startedMs).toISOString();

    const steps: ApplyWizardStep[] = [
      { stepNumber: 1, key: 'confirm_auth', title: 'Confirm release & SuperAdmin authorization', status: 'completed', percent: 100, message: `Authorized by ${params.executedBy}` },
      { stepNumber: 2, key: 'pre_update_backup', title: 'Automatic pre-update encrypted backup & verify', status: 'pending', percent: 0, message: 'Waiting' },
      { stepNumber: 3, key: 'maintenance_mode', title: 'Maintenance mode toggle', status: 'pending', percent: 0, message: 'Waiting' },
      { stepNumber: 4, key: 'run_migrations', title: 'Run batched schema migrations', status: 'pending', percent: 0, message: 'Waiting' },
      { stepNumber: 5, key: 'smoke_checks', title: 'Health, checksum & data smoke checks', status: 'pending', percent: 0, message: 'Waiting' },
      { stepNumber: 6, key: 'feature_rollout', title: 'Switch on new features per company', status: 'pending', percent: 0, message: 'Waiting' },
      { stepNumber: 7, key: 'finalize', title: 'Finalize release state & history', status: 'pending', percent: 0, message: 'Waiting' },
    ];

    const job: ApplyUpdateJob = {
      jobId,
      releaseId: params.releaseId,
      fromVersion,
      toVersion,
      status: 'running',
      executedBy: params.executedBy,
      startedAtUtc,
      enableMaintenanceMode: params.enableMaintenanceMode,
      rolloutMode: params.rolloutMode,
      selectedCompanyIds: params.selectedCompanyIds ?? [],
      steps,
      logs: [`[${startedAtUtc}] Starting 7-step update ${fromVersion} -> ${toVersion}`],
    };
    this.jobs.set(jobId, job);

    const setStep = (idx: number, patch: Partial<ApplyWizardStep>) => {
      steps[idx] = { ...steps[idx], ...patch };
    };

    try {
      // Step 2: Mandatory pre-update encrypted backup + verify
      setStep(1, { status: 'running', percent: 25, message: 'Creating AES-256-GCM pre-update backup...' });
      const backupMeta = await this.backupManager.createBackup({
        createdBy: params.executedBy,
        reason: 'pre_update',
      });
      const backupVerify = await this.backupManager.verifyBackup(backupMeta.id);
      if (!backupVerify.valid) {
        throw new Error(`Pre-update backup verification failed: ${backupVerify.errors.join('; ')}`);
      }
      job.preUpdateBackup = backupMeta;
      job.logs.push(`Pre-update backup ${backupMeta.id} verified (sha256=${backupMeta.archiveSha256.slice(0, 12)}...)`);
      setStep(1, { status: 'completed', percent: 100, message: `Backup ${backupMeta.id.slice(0, 8)} verified` });

      // Step 3: Optional maintenance mode
      if (params.enableMaintenanceMode) {
        setStep(2, { status: 'running', percent: 50, message: 'Enabling maintenance mode...' });
        const curState = await store.getSystemSchemaState();
        await store.saveSystemSchemaState({
          id: 'global',
          schemaVersion: curState?.schemaVersion || BASELINE_SCHEMA_VERSION,
          codeVersionAtUpdate: fromVersion,
          lastUpdateAtUtc: new Date().toISOString(),
          maintenanceMode: true,
          maintenanceReason: `Applying release ${toVersion}`,
          activeReleaseId: params.releaseId,
        });
        job.logs.push('Maintenance mode enabled for update window');
        setStep(2, { status: 'completed', percent: 100, message: 'Maintenance mode enabled' });
      } else {
        setStep(2, { status: 'skipped', percent: 100, message: 'Zero-downtime online migration selected' });
      }

      // Step 4: Register hydrated migrations & run batched up
      setStep(3, { status: 'running', percent: 10, message: 'Running batched database migrations...' });
      this.runner.registerDynamicMigrations(verified.hydratedMigrations);
      const migResult = await this.runner.runUp({
        executedBy: params.executedBy,
        batchSize: 100,
        onProgress(ev) {
          setStep(3, { status: 'running', percent: ev.percent, message: ev.message });
          job.logs.push(`[${ev.migrationId}] ${ev.percent}% - ${ev.message}`);
        },
      });
      setStep(3, {
        status: 'completed',
        percent: 100,
        message: `Applied ${migResult.appliedCount} migration(s); schema now ${migResult.schemaVersion}`,
      });

      // Step 5: Health & smoke checks
      setStep(4, { status: 'running', percent: 30, message: 'Verifying database ping, checksums & collection counts...' });
      const dbOk = await store.ping();
      if (!dbOk) throw new Error('Database health ping failed after migration');
      const chk = await this.runner.verifyChecksums();
      if (!chk.ok) throw new Error(chk.mismatch || 'Migration checksum check failed');
      const counts = await store.countCollections();
      job.logs.push(`Smoke check passed: DB ping OK, collections=${JSON.stringify(counts)}`);
      setStep(4, { status: 'completed', percent: 100, message: 'Database & checksum smoke checks passed' });

      // Step 6: Feature flag rollout
      const flagKeys = (verified.pkg.manifest.newFeatureFlags ?? []).map((f) => f.key);
      if (params.rolloutMode !== 'none' && flagKeys.length > 0) {
        setStep(5, { status: 'running', percent: 40, message: `Applying feature rollout (${params.rolloutMode})...` });
        const companies = await store.listCompanies();
        let enabledCount = 0;
        for (const comp of companies) {
          const shouldEnable =
            params.rolloutMode === 'all_companies' ||
            (params.rolloutMode === 'demo_first' && (comp.isDemo || comp.slug === 'demo')) ||
            (params.rolloutMode === 'selected_companies' && (params.selectedCompanyIds ?? []).includes(comp.id));
          if (shouldEnable) {
            const nextFlags = { ...(comp.featureFlags ?? {}) };
            for (const fk of flagKeys) nextFlags[fk] = true;
            await store.updateCompany({
              ...comp,
              featureFlags: nextFlags,
              updatedAtUtc: new Date().toISOString(),
            });
            enabledCount++;
          }
        }
        job.logs.push(`Enabled feature flag(s) [${flagKeys.join(', ')}] for ${enabledCount} company(s)`);
        setStep(5, { status: 'completed', percent: 100, message: `Enabled for ${enabledCount} company(s)` });
      } else {
        setStep(5, { status: 'skipped', percent: 100, message: 'New feature flags left off for manual SuperAdmin toggle' });
      }

      // Step 7: Finalize state, persistent staging slot & history
      if (this.detectDeployMode() === 'persistent_disk') {
        await this.stagePersistentRelease(verified.pkg);
      }
      this.setRuntimeCodeVersionForApply(toVersion);
      const finishedAtUtc = new Date().toISOString();
      await store.saveSystemSchemaState({
        id: 'global',
        schemaVersion: migResult.schemaVersion || verified.pkg.migrationPack.targetSchemaVersion,
        codeVersionAtUpdate: toVersion,
        lastUpdateAtUtc: finishedAtUtc,
        maintenanceMode: false,
        activeReleaseId: params.releaseId,
      });

      const historyRec: SystemUpdateHistoryRecord = {
        id: jobId,
        type: 'update',
        fromVersion,
        toVersion,
        status: 'completed',
        executedBy: params.executedBy,
        startedAtUtc,
        finishedAtUtc,
        durationMs: Math.max(1, Date.now() - startedMs),
        preUpdateBackupId: backupMeta.id,
        dryRunAffectedCount: verified.preflight.totalAffectedRecords,
        logs: [...job.logs],
        notes: verified.pkg.manifest.releaseNotes,
      };
      await store.appendSystemUpdateHistory(historyRec);
      await store.appendAudit({
        companyId: 'system',
        actorUserId: params.executedBy,
        actorRole: 'SuperAdmin',
        action: 'system.update_applied',
        targetType: 'release',
        targetId: params.releaseId,
        summary: `Applied release ${fromVersion} -> ${toVersion}`,
        after: { toVersion, preUpdateBackupId: backupMeta.id, rolloutMode: params.rolloutMode },
      }).catch(() => undefined);

      job.status = 'completed';
      job.finishedAtUtc = finishedAtUtc;
      setStep(6, { status: 'completed', percent: 100, message: `System successfully updated to ${toVersion}` });
      return job;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      job.status = 'failed';
      job.errorMessage = msg;
      job.finishedAtUtc = new Date().toISOString();
      job.logs.push(`ERROR: ${msg}`);
      const failedIdx = steps.findIndex((s) => s.status === 'running' || s.status === 'pending');
      if (failedIdx >= 0) {
        setStep(failedIdx, { status: 'failed', message: msg });
      }
      await store.appendSystemUpdateHistory({
        id: jobId,
        type: 'update',
        fromVersion,
        toVersion,
        status: 'failed',
        executedBy: params.executedBy,
        startedAtUtc,
        finishedAtUtc: job.finishedAtUtc,
        durationMs: Math.max(1, Date.now() - startedMs),
        preUpdateBackupId: job.preUpdateBackup?.id,
        logs: [...job.logs],
        notes: msg,
      });
      throw err;
    }
  }

  async rollbackUpdate(params: {
    targetVersion: string;
    executedBy: string;
    restoreBackupId?: string;
    reason?: string;
  }): Promise<{
    rolledBackMigrations: number;
    restoredBackup: boolean;
    schemaVersion: string;
    dataLossWindowExplanation: string;
  }> {
    const store = this.getStore();
    const curState = await store.getSystemSchemaState();
    const fromVersion = curState?.schemaVersion || this.getActiveCodeVersion();
    const startedMs = Date.now();
    const startedAtUtc = new Date(startedMs).toISOString();
    const logs: string[] = [`Rollback initiated by ${params.executedBy}: ${fromVersion} -> ${params.targetVersion}`];

    const downRes = await this.runner.runDown({
      targetVersion: params.targetVersion,
      executedBy: params.executedBy,
    });
    logs.push(`Down migrations reverted ${downRes.rolledBackCount} migration(s); schemaVersion=${downRes.schemaVersion}`);

    let restoredBackup = false;
    let dataLossWindowExplanation =
      'Schema down-migrations ran cleanly without restoring a snapshot; existing tenant records remain intact.';
    if (params.restoreBackupId) {
      const metaList = await this.backupManager.listBackups();
      const targetMeta = metaList.find((b) => b.id === params.restoreBackupId);
      const restoreRes = await this.backupManager.restoreBackup({
        backupId: params.restoreBackupId,
        dryRun: false,
        executedBy: params.executedBy,
      });
      restoredBackup = restoreRes.valid;
      dataLossWindowExplanation = targetMeta
        ? `Restored snapshot from ${targetMeta.createdAtUtc}. Any attendance punches, onboarding uploads, or edits saved between ${targetMeta.createdAtUtc} and ${startedAtUtc} were rolled back.`
        : 'Restored pre-update backup snapshot.';
      logs.push(dataLossWindowExplanation);
    }

    this.setRuntimeCodeVersionForApply(
      params.targetVersion === BASELINE_SCHEMA_VERSION ? null : params.targetVersion,
    );
    await store.saveSystemSchemaState({
      id: 'global',
      schemaVersion: downRes.schemaVersion,
      codeVersionAtUpdate: this.getActiveCodeVersion(),
      lastUpdateAtUtc: new Date().toISOString(),
      maintenanceMode: false,
    });

    await store.appendSystemUpdateHistory({
      id: uuidv7(),
      type: 'rollback',
      fromVersion,
      toVersion: downRes.schemaVersion,
      status: 'rolled_back',
      executedBy: params.executedBy,
      startedAtUtc,
      finishedAtUtc: new Date().toISOString(),
      durationMs: Math.max(1, Date.now() - startedMs),
      preUpdateBackupId: params.restoreBackupId,
      logs,
      notes: params.reason || dataLossWindowExplanation,
    });

    return {
      rolledBackMigrations: downRes.rolledBackCount,
      restoredBackup,
      schemaVersion: downRes.schemaVersion,
      dataLossWindowExplanation,
    };
  }

  async stagePersistentRelease(pkg: UploadedReleasePackage): Promise<DeploymentSlotState> {
    fs.mkdirSync(this.stagingDir, { recursive: true });
    const slotPath = path.join(this.stagingDir, `v${pkg.manifest.version}.json`);
    await fs.promises.writeFile(
      slotPath,
      JSON.stringify(
        {
          version: pkg.manifest.version,
          releaseId: pkg.manifest.releaseId,
          stagedAtUtc: new Date().toISOString(),
          bundleSha256: pkg.manifest.appBundleSha256,
        },
        null,
        2,
      ),
      'utf8',
    );
    return this.getDeploymentStatus();
  }

  getDeploymentStatus(): DeploymentSlotState {
    const mode = this.detectDeployMode();
    const activeVersion = this.getActiveCodeVersion();
    const stagedVersions: DeploymentSlotState['stagedVersions'] = [];
    if (fs.existsSync(this.stagingDir)) {
      for (const f of fs.readdirSync(this.stagingDir)) {
        if (f.endsWith('.json')) {
          try {
            const parsed = JSON.parse(fs.readFileSync(path.join(this.stagingDir, f), 'utf8'));
            if (parsed?.version) stagedVersions.push(parsed);
          } catch {
            // ignore
          }
        }
      }
    }
    stagedVersions.sort((a, b) => b.stagedAtUtc.localeCompare(a.stagedAtUtc));
    const previous = stagedVersions.find((s) => s.version !== activeVersion)?.version;
    const store = this.getStore();
    const buildMeta = getBuildMetadata();
    const basePath = getConfiguredBasePath();
    const rawPublic = this.serverConfig?.getPublicAppUrl() || process.env.PUBLIC_APP_URL || '';
    const effectivePublicUrl = rawPublic
      ? composePublicAppUrl(rawPublic, basePath) || rawPublic
      : undefined;
    const allowedOrigins = String(process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => normalizeOriginOrUrl(s))
      .filter(Boolean);
    const cookieDomain = (process.env.COOKIE_DOMAIN || '').trim() || undefined;
    const cookiePath = process.env.COOKIE_PATH?.trim() || basePath;
    const cookieSameSite = (process.env.COOKIE_SAMESITE || '').trim().toLowerCase() || (cookieDomain ? 'lax' : 'auto');
    const vaultCallback = effectivePublicUrl
      ? composeRoutePublicUrl(effectivePublicUrl, '/settings/document-vault', basePath)
      : undefined;
    return {
      mode,
      buildMode: 'full',
      activeVersion,
      previousVersion: previous,
      publicAppUrl: effectivePublicUrl,
      basePath,
      apiBaseUrl: normalizeOriginOrUrl(process.env.API_BASE_URL || '') || undefined,
      allowedOrigins,
      cookieDomain,
      cookiePath,
      cookieSameSite,
      defaultCompanyCode: (process.env.DEFAULT_COMPANY_CODE || '').trim().toUpperCase() || undefined,
      documentVaultCallbackUrl: vaultCallback,
      googleOAuthCallbackUrl: vaultCallback,
      packageOutputDir: 'web-app/',
      nodeVersion: buildMeta.nodeVersion,
      databaseEngine: store.adapterName,
      databaseName: store.databaseName,
      buildDateUtc: buildMeta.buildDateUtc,
      environment: process.env.APP_ENV || process.env.NODE_ENV || 'development',
      stagedVersions,
      containerInstructions: [
        '1. Build & push container image tagged with the target release version (e.g. app:1.1.0).',
        '2. Deploy new Cloud Run / ECS / Compose revision WITHOUT changing database credentials.',
        '3. Because the new code enforces N-1 schema compatibility and starts in maintenance mode when DB schema is older, health endpoints stay safe.',
        '4. Open Admin > System > Updates as SuperAdmin (or run `npx tsx server/cli/migrate.ts up`) to complete Step 4 database migrations and turn on feature flags.',
      ],
    };
  }

  async exportHistoryCsv(): Promise<string> {
    const store = this.getStore();
    const rows = await store.listSystemUpdateHistory();
    const escape = (val: unknown) => {
      const str = String(val ?? '');
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };
    const header = ['id', 'type', 'fromVersion', 'toVersion', 'status', 'executedBy', 'startedAtUtc', 'finishedAtUtc', 'durationMs', 'preUpdateBackupId', 'notes'];
    const lines = [
      header.join(','),
      ...rows.map((r) =>
        [
          r.id,
          r.type,
          r.fromVersion,
          r.toVersion,
          r.status,
          r.executedBy,
          r.startedAtUtc,
          r.finishedAtUtc ?? '',
          r.durationMs ?? '',
          r.preUpdateBackupId ?? '',
          r.notes ?? '',
        ]
          .map(escape)
          .join(','),
      ),
    ];
    return '\uFEFF' + lines.join('\r\n');
  }

  async exportHistoryPdf(): Promise<Buffer> {
    const store = this.getStore();
    const [rows, companies] = await Promise.all([
      store.listSystemUpdateHistory(),
      store.listCompanies().catch(() => []),
    ]);
    const comp = companies[0] ?? { id: 'system', name: 'Platform Operations' };
    return renderGenericTableReportPdf({
      company: comp,
      fileStorage: this.fileStorage,
      title: 'System Updates & Rollback History Report',
      subtitle: `Current Code Version: ${this.getActiveCodeVersion()}`,
      paperSize: 'A4',
      orientation: 'landscape',
      columns: [
        { key: 'started', header: 'Started UTC', widthWeight: 1.5 },
        { key: 'type', header: 'Type', widthWeight: 0.9 },
        { key: 'from', header: 'From', widthWeight: 0.9 },
        { key: 'to', header: 'To', widthWeight: 0.9 },
        { key: 'status', header: 'Status', widthWeight: 1.0 },
        { key: 'actor', header: 'Executed By', widthWeight: 1.4 },
        { key: 'notes', header: 'Notes', widthWeight: 2.8 },
      ],
      rows: rows.slice(0, 100).map((r) => ({
        started: r.startedAtUtc.slice(0, 19).replace('T', ' '),
        type: r.type.toUpperCase(),
        from: r.fromVersion,
        to: r.toVersion,
        status: r.status,
        actor: r.executedBy,
        notes: r.notes || '—',
      })),
      footerNote: 'Black & White System Audit Export',
    });
  }
}
