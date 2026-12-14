import { useCallback, useEffect, useState } from 'react';
import { Download, Lock, Package, RefreshCw, RotateCcw, ShieldCheck, Upload } from 'lucide-react';
import { api, type ApiError } from '../api/client';
import { appPublicUrl, getRuntimeConfig } from '../config/runtime';
import { sharesSameMainDomain } from '../../shared/base-path';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type {
  ApplyUpdateJobDTO,
  BackupMetadataDTO,
  Company,
  DeploymentSlotStateDTO,
  MaintenanceStatusDTO,
  MigrationDryRunResultDTO,
  Principal,
  RestoreValidationReportDTO,
  SystemUpdateHistoryDTO,
  SystemVersionStatusDTO,
  UploadedReleaseResponseDTO,
  WebPackageStatusResponseDTO,
} from '../types/api';
import styles from './SystemUpdatesPage.module.css';

interface SystemUpdatesPageProps {
  lang: Lang;
  user: Principal;
  companies: Company[];
  maintenance?: MaintenanceStatusDTO | null;
  onNavigate?: (path: string) => void;
  onRefreshWorkspace: () => Promise<void>;
}

type SectionTab = 'overview' | 'release' | 'rollback' | 'history' | 'deploy';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

async function readFileAsText(file: File): Promise<string> {
  return file.text();
}

async function readFileAsBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function SystemUpdatesPage({ lang, user, companies, maintenance, onNavigate, onRefreshWorkspace }: SystemUpdatesPageProps) {
  const t = translations[lang];
  const isAr = lang === 'ar';
  const runtimeCfg = getRuntimeConfig();
  const [activeTab, setActiveTab] = useState<SectionTab>('overview');
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<SystemVersionStatusDTO | null>(null);
  const [backups, setBackups] = useState<BackupMetadataDTO[]>([]);
  const [history, setHistory] = useState<SystemUpdateHistoryDTO[]>([]);
  const [deploy, setDeploy] = useState<DeploymentSlotStateDTO | null>(null);
  const [webPkgStatus, setWebPkgStatus] = useState<WebPackageStatusResponseDTO | null>(null);
  const [buildingWebPkg, setBuildingWebPkg] = useState(false);
  const [pkgBasePath, setPkgBasePath] = useState(runtimeCfg.basePath || '/');
  const [pkgApiBaseUrl, setPkgApiBaseUrl] = useState(runtimeCfg.apiBaseUrl || '');
  const [pkgDefaultCompanyCode, setPkgDefaultCompanyCode] = useState(runtimeCfg.defaultCompanyCode || '');
  const [pkgOptionsInitialized, setPkgOptionsInitialized] = useState(false);

  const [banner, setBanner] = useState<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Re-authentication state (fresh SuperAdmin password required for sensitive writes)
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthToken, setReauthToken] = useState<string>('');
  const [reauthExpiresAt, setReauthExpiresAt] = useState<string>('');

  // Migrations dry-run state
  const [migDryRun, setMigDryRun] = useState<
    Array<{ id: string; version: string; name: string; checksum: string; result: MigrationDryRunResultDTO }>
  >([]);

  // Backup & restore state
  const [backupCompanyScope, setBackupCompanyScope] = useState<string>('');
  const [restoreCompanyScope, setRestoreCompanyScope] = useState<string>('');
  const [restoreReport, setRestoreReport] = useState<RestoreValidationReportDTO | null>(null);

  // Release upload & apply wizard state
  const [manifestJsonText, setManifestJsonText] = useState('');
  const [appBundleJsonText, setAppBundleJsonText] = useState('');
  const [migrationPackJsonText, setMigrationPackJsonText] = useState('');
  const [extraFiles, setExtraFiles] = useState<Array<{ name: string; contentBase64: string }>>([]);
  const [stagedUpload, setStagedUpload] = useState<UploadedReleaseResponseDTO | null>(null);
  const [enableMaintenanceMode, setEnableMaintenanceMode] = useState(false);
  const [rolloutMode, setRolloutMode] = useState<'none' | 'all_companies' | 'selected_companies' | 'demo_first'>('none');
  const [selectedRolloutCompanyIds, setSelectedRolloutCompanyIds] = useState<string[]>([]);
  const [applyJob, setApplyJob] = useState<ApplyUpdateJobDTO | null>(null);

  // Rollback state
  const [rollbackTargetVersion, setRollbackTargetVersion] = useState('1.0.0');
  const [rollbackBackupId, setRollbackBackupId] = useState('');
  const [rollbackReason, setRollbackReason] = useState('');
  const [rollbackResult, setRollbackResult] = useState<{
    rolledBackMigrations: number;
    restoredBackup: boolean;
    schemaVersion: string;
    dataLossWindowExplanation: string;
  } | null>(null);

  const loadAll = useCallback(async () => {
    if (user.role !== 'SuperAdmin') {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [verRes, bkRes, histRes, depRes, pkgRes] = await Promise.all([
        api.systemVersion(),
        api.systemBackups(),
        api.systemUpdateHistory(),
        api.systemDeployStatus(),
        api.systemWebPackageStatus(),
      ]);
      setStatus(verRes);
      setBackups(bkRes.items);
      setHistory(histRes.items);
      setDeploy(depRes);
      setWebPkgStatus(pkgRes);
      if (!pkgOptionsInitialized) {
        setPkgBasePath(depRes.basePath || runtimeCfg.basePath || '/');
        setPkgApiBaseUrl(depRes.apiBaseUrl || runtimeCfg.apiBaseUrl || '');
        setPkgDefaultCompanyCode(depRes.defaultCompanyCode || runtimeCfg.defaultCompanyCode || '');
        setPkgOptionsInitialized(true);
      }
    } catch (err) {
      setBanner({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Failed to load system updates status',
      });
    } finally {
      setLoading(false);
    }
  }, [user.role, pkgOptionsInitialized, runtimeCfg.apiBaseUrl, runtimeCfg.basePath, runtimeCfg.defaultCompanyCode]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (webPkgStatus?.currentJob.status !== 'running') {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const next = await api.systemWebPackageStatus();
        setWebPkgStatus(next);
        if (next.currentJob.status === 'completed' && next.currentJob.result) {
          setBuildingWebPkg(false);
          const fullName = next.currentJob.result.fullPackage?.relativePath || next.currentJob.result.relativePath;
          const staticName = next.currentJob.result.staticPackage?.relativePath || '';
          setBanner({
            tone: 'success',
            text: staticName
              ? `Built ${fullName} and ${staticName} inside web-app/.`
              : `Built ${fullName} (${formatBytes(next.currentJob.result.sizeBytes)}).`,
          });
        } else if (next.currentJob.status === 'failed') {
          setBuildingWebPkg(false);
          setBanner({
            tone: 'danger',
            text: next.currentJob.error || 'Web package build failed.',
          });
        }
      } catch {
        // ignore transient poll hiccup
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [webPkgStatus?.currentJob.status]);

  if (user.role !== 'SuperAdmin') {
    return (
      <Card title={t.accessDeniedTitle} subtitle={t.accessDeniedBody}>
        <StatusText tone="danger" label="HTTP 403 — SuperAdmin only" />
      </Card>
    );
  }

  async function handleConfirmPassword() {
    if (!reauthPassword.trim()) {
      setBanner({ tone: 'warning', text: 'Enter your SuperAdmin password first.' });
      return;
    }
    setBusy(true);
    try {
      const res = await api.systemVerifyPassword(reauthPassword);
      setReauthToken(res.reauthToken);
      setReauthExpiresAt(res.expiresAtUtc);
      setReauthPassword('');
      setBanner({ tone: 'success', text: `SuperAdmin password confirmed until ${res.expiresAtUtc.slice(11, 19)} UTC.` });
    } catch (err) {
      setBanner({ tone: 'danger', text: err instanceof Error ? err.message : 'Password verification failed' });
    } finally {
      setBusy(false);
    }
  }

  async function ensureReauth(): Promise<string | null> {
    if (reauthToken && reauthExpiresAt && Date.parse(reauthExpiresAt) > Date.now() + 5000) {
      return reauthToken;
    }
    setBanner({
      tone: 'warning',
      text: 'Confirm your SuperAdmin password in the authorization bar before running this operation.',
    });
    return null;
  }

  async function handleDryRunMigrations() {
    setBusy(true);
    try {
      const res = await api.systemDryRunMigrations();
      setMigDryRun(res.dryRunReports);
      setBanner({ tone: 'success', text: `Dry-run completed: ${res.pendingCount} pending migration(s) inspected.` });
    } catch (err) {
      setBanner({ tone: 'danger', text: err instanceof Error ? err.message : 'Migration dry-run failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleRunMigrations() {
    const tok = await ensureReauth();
    if (!tok) return;
    setBusy(true);
    try {
      const res = await api.systemRunMigrations(tok, 100);
      setBanner({
        tone: 'success',
        text: `Applied ${res.appliedCount} migration(s). Schema version is now ${res.schemaVersion}${res.baselineVersion ? ` (baseline ${res.baselineVersion})` : ''}.`,
      });
      await loadAll();
      await onRefreshWorkspace();
    } catch (err) {
      setBanner({ tone: 'danger', text: err instanceof Error ? err.message : 'Migration execution failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleRecordBaseline() {
    const tok = await ensureReauth();
    if (!tok) return;
    setBusy(true);
    try {
      const res = await api.systemMigrationsBaseline(tok);
      setBanner({
        tone: 'success',
        text: `Baseline recorded at v${res.baselineVersion} (checksum ${res.baselineChecksum.slice(0, 12)}..., ${res.appliedCount} migration(s) marked).`,
      });
      await loadAll();
      await onRefreshWorkspace();
    } catch (err) {
      setBanner({ tone: 'danger', text: err instanceof Error ? err.message : 'Recording baseline failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateBackup() {
    setBusy(true);
    try {
      const bk = await api.systemCreateBackup(backupCompanyScope || undefined);
      setBanner({
        tone: 'success',
        text: `Encrypted backup ${bk.fileName} created (${formatBytes(bk.encryptedBytes)}, SHA-256 ${bk.archiveSha256.slice(0, 12)}...).`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ tone: 'danger', text: err instanceof Error ? err.message : 'Backup creation failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyBackup(backupId: string) {
    setBusy(true);
    try {
      const report = await api.systemVerifyBackup(backupId);
      setRestoreReport(report);
      setBanner({
        tone: report.valid ? 'success' : 'danger',
        text: report.valid
          ? `Backup ${backupId} passed decryption, SHA-256, and schema compatibility checks.`
          : `Backup verification failed: ${report.errors.join('; ')}`,
      });
    } catch (err) {
      setBanner({ tone: 'danger', text: err instanceof Error ? err.message : 'Verify failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleRestoreBackup(backupId: string, dryRun: boolean) {
    let tok: string | undefined;
    if (!dryRun) {
      const verified = await ensureReauth();
      if (!verified) return;
      tok = verified;
    }
    setBusy(true);
    try {
      const report = await api.systemRestoreBackup(backupId, {
        dryRun,
        companyId: restoreCompanyScope || undefined,
        reauthToken: tok,
      });
      setRestoreReport(report);
      setBanner({
        tone: report.valid ? 'success' : 'danger',
        text: dryRun
          ? `Restore dry-run inspected ${Object.values(report.collectionCounts).reduce((a, b) => a + b, 0)} record(s).`
          : `Restore completed cleanly from backup ${backupId}.`,
      });
      if (!dryRun) {
        await loadAll();
        await onRefreshWorkspace();
      }
    } catch (err) {
      setBanner({ tone: 'danger', text: err instanceof Error ? err.message : 'Restore failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleFlag(companyId: string, flagKey: string, nextValue: boolean) {
    setBusy(true);
    try {
      await api.systemToggleFeatureFlag(companyId, { [flagKey]: nextValue });
      await loadAll();
      await onRefreshWorkspace();
    } catch (err) {
      setBanner({ tone: 'danger', text: err instanceof Error ? err.message : 'Feature flag update failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadRelease() {
    if (!manifestJsonText.trim() || !appBundleJsonText.trim() || !migrationPackJsonText.trim()) {
      setBanner({ tone: 'warning', text: 'Select or paste all 3 release files: manifest, app bundle, and migration pack.' });
      return;
    }
    setBusy(true);
    try {
      const manifest = JSON.parse(manifestJsonText);
      const appBundle = JSON.parse(appBundleJsonText);
      const migrationPack = JSON.parse(migrationPackJsonText);
      const res = await api.systemUploadRelease({
        manifest,
        appBundle,
        migrationPack,
        extraFiles: extraFiles.length > 0 ? extraFiles : undefined,
      });
      setStagedUpload(res);
      setApplyJob(null);
      setBanner({
        tone: res.preflight.compatible ? 'success' : 'warning',
        text: res.preflight.compatible
          ? `Release v${res.manifest.version} signature & hashes verified. Review the preflight report below.`
          : `Signature verified, but preflight flagged compatibility issues.`,
      });
    } catch (err) {
      setBanner({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Release upload or signature verification failed',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyRelease() {
    if (!stagedUpload) return;
    const tok = await ensureReauth();
    if (!tok) return;
    setBusy(true);
    try {
      const job = await api.systemApplyRelease(tok, {
        releaseId: stagedUpload.releaseId,
        enableMaintenanceMode,
        rolloutMode,
        selectedCompanyIds: rolloutMode === 'selected_companies' ? selectedRolloutCompanyIds : undefined,
      });
      setApplyJob(job);
      setBanner({
        tone: job.status === 'completed' ? 'success' : 'danger',
        text:
          job.status === 'completed'
            ? `Release v${job.toVersion} applied successfully in 7 steps.`
            : `Apply halted: ${job.errorMessage || 'Unknown error'}`,
      });
      await loadAll();
      await onRefreshWorkspace();
    } catch (err) {
      setBanner({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Update apply failed. Use the Rollback section if needed.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleRollback() {
    const tok = await ensureReauth();
    if (!tok) return;
    setBusy(true);
    try {
      const res = await api.systemRollbackUpdate(tok, {
        targetVersion: rollbackTargetVersion.trim() || '1.0.0',
        restoreBackupId: rollbackBackupId || undefined,
        reason: rollbackReason.trim() || undefined,
      });
      setRollbackResult(res);
      setBanner({
        tone: 'success',
        text: `Rollback complete. Schema version is now ${res.schemaVersion}.`,
      });
      await loadAll();
      await onRefreshWorkspace();
    } catch (err) {
      setBanner({ tone: 'danger', text: err instanceof Error ? err.message : 'Rollback failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleBuildWebPackage() {
    setBuildingWebPkg(true);
    setBanner(null);
    try {
      const res = await api.systemWebPackageBuild({
        async: true,
        basePath: pkgBasePath.trim() || '/',
        apiBaseUrl: pkgApiBaseUrl.trim(),
        defaultCompanyCode: pkgDefaultCompanyCode.trim().toUpperCase(),
      });
      setWebPkgStatus({
        environment: res.environment,
        currentJob: res.job,
        packages: res.packages,
      });
      if (res.job.status === 'completed' && res.job.result) {
        setBuildingWebPkg(false);
        const fullName = res.job.result.fullPackage?.relativePath || res.job.result.relativePath;
        const staticName = res.job.result.staticPackage?.relativePath || '';
        setBanner({
          tone: 'success',
          text: staticName
            ? `Built ${fullName} and ${staticName} inside web-app/.`
            : `Built ${fullName} (${formatBytes(res.job.result.sizeBytes)}).`,
        });
      }
    } catch (err) {
      setBuildingWebPkg(false);
      const apiErr = err as ApiError;
      const fallbackNote = apiErr.fallbackCommand
        ? ` Use \`${apiErr.fallbackCommand}\` or check ${(apiErr.fallbackFiles || ['deploy/build-package.mjs', 'web-app/README.txt']).join(', ')}.`
        : '';
      setBanner({
        tone: 'danger',
        text: `${apiErr.message || 'Web package build failed.'}${fallbackNote}`,
      });
      try {
        const refreshed = await api.systemWebPackageStatus();
        setWebPkgStatus(refreshed);
      } catch {
        // ignore
      }
    }
  }

  async function handleDownloadWebPackage(fileName?: string) {
    try {
      const url = api.systemWebPackageDownloadUrl(fileName);
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const targetName = fileName || webPkgStatus?.packages[0]?.fileName || 'hrms-full.zip';
      const objUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objUrl;
      link.download = targetName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objUrl);
    } catch (err) {
      setBanner({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Failed to download web package zip',
      });
    }
  }

  return (
    <div className={styles.stack}>
      <Card
        title={t.systemUpdatesTitle}
        subtitle={t.systemUpdatesSubtitle}
        action={
          <Button variant="secondary" size="sm" onClick={() => void loadAll()} disabled={loading || busy}>
            <RefreshCw size={14} aria-hidden="true" /> Refresh
          </Button>
        }
      >
        <div className={styles.stack}>
          {/* SuperAdmin Password Confirmation Bar */}
          <div className={styles.notice}>
            <div className={styles.headerRow}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Lock size={16} aria-hidden="true" />
                <strong>{t.systemReauthLabel}</strong>
                {reauthToken ? (
                  <StatusText tone="success" label={`Confirmed until ${reauthExpiresAt.slice(11, 19)} UTC`} />
                ) : (
                  <StatusText tone="warning" label="Required before apply, migrations, restore, or rollback" />
                )}
              </div>
              <div className={styles.actionsRow}>
                <input
                  type="password"
                  className={styles.input}
                  placeholder={t.systemReauthPlaceholder}
                  value={reauthPassword}
                  onChange={(e) => setReauthPassword(e.target.value)}
                  aria-label={t.systemReauthLabel}
                />
                <Button size="sm" onClick={() => void handleConfirmPassword()} disabled={busy}>
                  <ShieldCheck size={14} aria-hidden="true" /> {t.systemReauthUnlockBtn}
                </Button>
              </div>
            </div>
          </div>

          {(maintenance?.active || status?.maintenanceMode) && (
            <div className={`${styles.notice} ${styles.noticeWarning}`} role="alert" data-testid="updates-maintenance-banner">
              <div className={styles.headerRow}>
                <div>
                  <strong>{isAr ? 'وضع الصيانة نشط' : 'Maintenance Mode Active'}</strong>{' '}
                  <span>
                    —{' '}
                    {maintenance?.message ||
                      (isAr
                        ? 'أكّد كلمة مرور SuperAdmin أدناه ثم شغّل الترحيلات أو سجّل خط الأساس لإعادة تفعيل النظام.'
                        : 'Confirm your SuperAdmin password below, then click Run migrations or Record baseline to bring the workspace back online.')}
                  </span>
                </div>
                <div className={styles.actionsRow}>
                  <Button
                    size="sm"
                    onClick={() => {
                      setActiveTab('overview');
                      void handleRunMigrations();
                    }}
                    disabled={busy}
                  >
                    {isAr ? 'تشغيل الترحيلات' : 'Run migrations'}
                  </Button>
                  {onNavigate && (
                    <Button size="sm" variant="secondary" onClick={() => onNavigate('/settings/data-connections')}>
                      {isAr ? 'اتصالات البيانات' : 'Data Connections'}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}

          {banner && (
            <div
              className={`${styles.notice} ${
                banner.tone === 'success'
                  ? styles.noticeSuccess
                  : banner.tone === 'warning'
                    ? styles.noticeWarning
                    : styles.noticeDanger
              }`}
              role="status"
            >
              {banner.text}
            </div>
          )}

          {/* Section Tabs */}
          <div className={styles.tabBar} role="tablist">
            <button
              type="button"
              className={`${styles.tabBtn} ${activeTab === 'overview' ? styles.tabBtnActive : ''}`}
              onClick={() => setActiveTab('overview')}
            >
              {t.systemOverviewSection}
            </button>
            <button
              type="button"
              className={`${styles.tabBtn} ${activeTab === 'release' ? styles.tabBtnActive : ''}`}
              onClick={() => setActiveTab('release')}
            >
              Upload, Preflight & Apply Wizard
            </button>
            <button
              type="button"
              className={`${styles.tabBtn} ${activeTab === 'rollback' ? styles.tabBtnActive : ''}`}
              onClick={() => setActiveTab('rollback')}
            >
              {t.systemRollbackSection}
            </button>
            <button
              type="button"
              className={`${styles.tabBtn} ${activeTab === 'history' ? styles.tabBtnActive : ''}`}
              onClick={() => setActiveTab('history')}
            >
              {t.systemHistorySection}
            </button>
            <button
              type="button"
              className={`${styles.tabBtn} ${activeTab === 'deploy' ? styles.tabBtnActive : ''}`}
              onClick={() => setActiveTab('deploy')}
            >
              {t.systemDeploySection}
            </button>
          </div>
        </div>
      </Card>

      {/* TAB 1: Overview, Backups, Migrations & Per-Company Feature Flags */}
      {activeTab === 'overview' && status && (
        <>
          <Card title={t.systemOverviewSection}>
            <div className={styles.stack}>
              <div className={styles.summaryGrid}>
                <div className={styles.metricTile}>
                  <span className={styles.metricLabel}>App Code Version</span>
                  <span className={styles.metricValue}>{status.codeVersion}</span>
                </div>
                <div className={styles.metricTile}>
                  <span className={styles.metricLabel}>Database Schema Version</span>
                  <span className={styles.metricValue}>{status.schemaVersion}</span>
                </div>
                <div className={styles.metricTile}>
                  <span className={styles.metricLabel}>Target Schema</span>
                  <span className={styles.metricValue}>{status.targetSchemaVersion}</span>
                </div>
                <div className={styles.metricTile}>
                  <span className={styles.metricLabel}>Database Engine</span>
                  <span className={styles.metricValue}>{status.adapter} ({status.databaseName})</span>
                </div>
                <div className={styles.metricTile}>
                  <span className={styles.metricLabel}>Environment</span>
                  <span className={styles.metricValue}>{status.environment}</span>
                </div>
                <div className={styles.metricTile}>
                  <span className={styles.metricLabel}>Pending Migrations</span>
                  <span className={styles.metricValue}>{status.pendingMigrations.length}</span>
                </div>
                <div className={styles.metricTile}>
                  <span className={styles.metricLabel}>Recorded Baseline</span>
                  <span className={styles.metricValue}>
                    {status.baselineVersion ? `v${status.baselineVersion}` : 'Not recorded'}
                  </span>
                  {status.baselineChecksum && (
                    <span className={styles.muted}>
                      {status.baselineChecksum.slice(0, 12)}... · {status.baselineRecordedAtUtc?.slice(0, 19).replace('T', ' ')}Z
                    </span>
                  )}
                </div>
              </div>

              <div className={styles.actionsRow}>
                <Button variant="secondary" size="sm" onClick={() => void handleDryRunMigrations()} disabled={busy}>
                  {t.systemDryRunMigrationsBtn}
                </Button>
                <Button
                  size="sm"
                  onClick={() => void handleRunMigrations()}
                  disabled={
                    busy ||
                    (status.pendingMigrations.length === 0 &&
                      !maintenance?.active &&
                      !status.maintenanceMode &&
                      Boolean(status.baselineVersion))
                  }
                >
                  {t.systemRunMigrationsBtn}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleRecordBaseline()}
                  disabled={busy}
                  data-testid="record-baseline-btn"
                >
                  {isAr ? 'تسجيل خط الأساس' : 'Record baseline'}
                </Button>
              </div>

              {migDryRun.length > 0 && (
                <div className={styles.logBox}>
                  {migDryRun.map((m) => `[DRY-RUN] ${m.id} (${m.version}): ${m.result.summary} | affected=${m.result.affectedCount}`).join('\n')}
                </div>
              )}

              <Table
                tableId="system-applied-migrations"
                userId={user.userId}
                rows={status.appliedMigrations}
                rowKey={(m) => m.id}
                emptyText="No applied migrations recorded."
                columns={[
                  { key: 'id', header: 'Migration ID', sortType: 'text', filterType: 'text', sortValue: (m) => m.id, filterValue: (m) => m.id, render: (m) => <span className={styles.mono}>{m.id}</span> },
                  { key: 'version', header: 'Version', sortType: 'text', filterType: 'text', sortValue: (m) => m.version, filterValue: (m) => m.version, render: (m) => <span className={styles.mono}>{m.version}</span> },
                  {
                    key: 'status',
                    header: 'Status',
                    sortType: 'text',
                    filterType: 'select',
                    sortValue: (m) => m.status,
                    filterValue: (m) => m.status,
                    render: (m) => (
                      <StatusText
                        tone={m.status === 'completed' ? 'success' : m.status === 'failed' ? 'danger' : 'warning'}
                        label={m.status}
                      />
                    ),
                  },
                  { key: 'checksum', header: 'Checksum', sortType: 'text', filterType: 'text', sortValue: (m) => m.checksum, filterValue: (m) => m.checksum, render: (m) => <span className={styles.mono}>{m.checksum.slice(0, 14)}...</span> },
                  { key: 'executedBy', header: 'Executed By', sortType: 'text', filterType: 'select', sortValue: (m) => m.executedBy, filterValue: (m) => m.executedBy, render: (m) => m.executedBy },
                  { key: 'finishedAtUtc', header: 'Finished (UTC)', sortType: 'date', filterType: 'date', sortValue: (m) => m.finishedAtUtc || m.startedAtUtc, render: (m) => <span className={styles.mono}>{m.finishedAtUtc || m.startedAtUtc}</span> },
                ]}
              />
            </div>
          </Card>

          <Card
            title={isAr ? 'حالة النشر (للقراءة فقط)' : 'Deployment Summary (Read-Only)'}
            subtitle={
              isAr
                ? 'معلومات وقت التشغيل الحالية والرابط العام والمسار الأساسي وإعدادات ملفات الارتباط وعنوان استدعاء OAuth.'
                : 'Live runtime metadata including mode, BASE_PATH, API_BASE_URL, cookies, and OAuth callback URIs.'
            }
            data-testid="system-deployment-card"
          >
            <div className={styles.summaryGrid}>
              <div className={styles.metricTile}>
                <span className={styles.metricLabel}>{isAr ? 'إصدار التطبيق' : 'App Version'}</span>
                <span className={styles.metricValue}>
                  v{deploy?.activeVersion || status.deployment?.activeVersion || status.codeVersion}
                </span>
              </div>
              <div className={styles.metricTile}>
                <span className={styles.metricLabel}>Build Mode / Base Path</span>
                <span className={styles.metricValue}>
                  {runtimeCfg.mode} · {deploy?.basePath || runtimeCfg.basePath || '/'}
                </span>
              </div>
              <div className={styles.metricTile}>
                <span className={styles.metricLabel}>PUBLIC_APP_URL</span>
                <span className={styles.mono}>
                  {deploy?.publicAppUrl || status.deployment?.publicAppUrl || appPublicUrl('/')}
                </span>
              </div>
              <div className={styles.metricTile}>
                <span className={styles.metricLabel}>Document Vault / Google OAuth Callback</span>
                <span className={styles.mono}>
                  {deploy?.googleOAuthCallbackUrl || appPublicUrl('/settings/document-vault')}
                </span>
              </div>
              <div className={styles.metricTile}>
                <span className={styles.metricLabel}>{isAr ? 'إصدار Node' : 'Node Version'}</span>
                <span className={styles.metricValue}>
                  {deploy?.nodeVersion || status.deployment?.nodeVersion || 'Node 22'}
                </span>
              </div>
              <div className={styles.metricTile}>
                <span className={styles.metricLabel}>{isAr ? 'محرك قاعدة البيانات' : 'Database Engine'}</span>
                <span className={styles.metricValue}>
                  {(deploy?.databaseEngine || status.deployment?.databaseEngine || status.adapter)}
                  {(deploy?.databaseName || status.deployment?.databaseName || status.databaseName)
                    ? ` (${deploy?.databaseName || status.deployment?.databaseName || status.databaseName})`
                    : ''}
                </span>
              </div>
              <div className={styles.metricTile}>
                <span className={styles.metricLabel}>{isAr ? 'تاريخ البناء (UTC)' : 'Build Date (UTC)'}</span>
                <span className={styles.metricValue}>
                  {(deploy?.buildDateUtc || status.deployment?.buildDateUtc)
                    ? String(deploy?.buildDateUtc || status.deployment?.buildDateUtc).slice(0, 19).replace('T', ' ') + 'Z'
                    : isAr
                      ? 'بناء التطوير المباشر'
                      : 'Dev runtime (unbundled)'}
                </span>
              </div>
            </div>
          </Card>

          <Card
            title="Encrypted Backups & Restore (AES-256-GCM)"
            subtitle="Backups export all collections and uploaded files with SHA-256 verification. Restore defaults to dry-run first."
          >
            <div className={styles.stack}>
              <div className={styles.actionsRow}>
                <select
                  className={styles.select}
                  value={backupCompanyScope}
                  onChange={(e) => setBackupCompanyScope(e.target.value)}
                  aria-label="Backup scope"
                >
                  <option value="">Full Database (All Companies)</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      Single Company: {c.name} ({c.code || c.slug})
                    </option>
                  ))}
                </select>
                <Button size="sm" onClick={() => void handleCreateBackup()} disabled={busy}>
                  {t.systemCreateBackupBtn}
                </Button>

                <select
                  className={styles.select}
                  value={restoreCompanyScope}
                  onChange={(e) => setRestoreCompanyScope(e.target.value)}
                  aria-label="Restore target company filter"
                >
                  <option value="">Restore Target: Full Backup Scope</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      Isolate Single Company: {c.name}
                    </option>
                  ))}
                </select>
              </div>

              {restoreReport && (
                <div className={`${styles.notice} ${restoreReport.valid ? styles.noticeSuccess : styles.noticeDanger}`}>
                  <strong>{restoreReport.dryRun ? 'Restore Dry-Run Report' : 'Restore Applied'}</strong> — Backup{' '}
                  <span className={styles.mono}>{restoreReport.backupId || ''}</span> (schema {restoreReport.archiveSchemaVersion}), checksum{' '}
                  {restoreReport.checksumVerified ? 'MATCHED' : 'FAILED'}, files checked={restoreReport.uploadedFilesCount}.
                  {restoreReport.errors.length > 0 && <div>Errors: {restoreReport.errors.join('; ')}</div>}
                  {restoreReport.warnings.length > 0 && <div>Warnings: {restoreReport.warnings.join('; ')}</div>}
                </div>
              )}

              <Table
                tableId="system-backups"
                userId={user.userId}
                rows={backups}
                rowKey={(b) => b.id}
                emptyText="No encrypted backups stored yet."
                columns={
                  [
                    { key: 'fileName', header: 'Backup File', sortType: 'text', filterType: 'text', sortValue: (b) => b.fileName, filterValue: (b) => b.fileName, render: (b) => <span className={styles.mono}>{b.fileName}</span> },
                    { key: 'reason', header: 'Reason', sortType: 'text', filterType: 'select', sortValue: (b) => b.reason, filterValue: (b) => b.reason, render: (b) => b.reason },
                    {
                      key: 'versions',
                      header: 'Versions',
                      sortType: 'text',
                      filterType: 'text',
                      sortValue: (b) => `${b.appVersion} / ${b.schemaVersion}`,
                      filterValue: (b) => `code=${b.appVersion} schema=${b.schemaVersion}`,
                      render: (b) => (
                        <span className={styles.mono}>
                          code={b.appVersion} / schema={b.schemaVersion}
                        </span>
                      ),
                    },
                    {
                      key: 'sizeFiles',
                      header: 'Size / Files',
                      numeric: true,
                      sortType: 'number',
                      filterType: 'text',
                      sortValue: (b) => b.encryptedBytes,
                      filterValue: (b) => `${formatBytes(b.encryptedBytes)} ${b.uploadedFilesCount} files`,
                      render: (b) => `${formatBytes(b.encryptedBytes)} · ${b.uploadedFilesCount} files`,
                    },
                    { key: 'createdAtUtc', header: 'Created (UTC)', sortType: 'date', filterType: 'date', sortValue: (b) => b.createdAtUtc, render: (b) => <span className={styles.mono}>{b.createdAtUtc}</span> },
                    {
                      key: 'actions',
                      header: 'Actions',
                      sortable: false,
                      filterType: 'none',
                      render: (b) => (
                        <div className={styles.actionsRow}>
                          <Button variant="secondary" size="sm" onClick={() => void handleVerifyBackup(b.id)} disabled={busy}>
                            Verify
                          </Button>
                          <Button variant="secondary" size="sm" onClick={() => void handleRestoreBackup(b.id, true)} disabled={busy}>
                            Dry-Run Restore
                          </Button>
                          <Button variant="danger" size="sm" onClick={() => void handleRestoreBackup(b.id, false)} disabled={busy}>
                            Restore
                          </Button>
                          <a
                            href={api.systemDownloadBackupUrl(b.id)}
                            download={b.fileName}
                            className={styles.tabBtn}
                          >
                            <Download size={12} aria-hidden="true" /> Download
                          </a>
                        </div>
                      ),
                    },
                  ] satisfies Column<BackupMetadataDTO>[]
                }
              />
            </div>
          </Card>

          <Card
            title={t.systemFeatureFlagsTitle}
            subtitle="SuperAdmin controls per-company feature flags persisted in the database and enforced on server endpoints & menu API."
          >
            <div className={styles.flagGrid}>
              {status.companyFeatureFlags.map((cf) => (
                <div key={cf.companyId} className={styles.flagCard}>
                  <div>
                    <strong>{cf.companyName}</strong>{' '}
                    <span className={styles.muted}>({cf.companyCode || cf.companyId})</span>
                  </div>
                  {status.featureFlagCatalog.map((flag) => {
                    const checked = Boolean(cf.featureFlags[flag.key]);
                    return (
                      <label key={flag.key} className={styles.checkboxRow}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => void handleToggleFlag(cf.companyId, flag.key, e.target.checked)}
                          disabled={busy}
                        />
                        <span>
                          <strong>{lang === 'ar' ? flag.labelAr : flag.labelEn}</strong>{' '}
                          <span className={styles.muted}>({flag.key})</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              ))}
            </div>
          </Card>
        </>
      )}

      {/* TAB 2: Upload Signed Release Package, Preflight Report & 7-Step Apply Wizard */}
      {activeTab === 'release' && (
        <div className={styles.stack}>
          <Card
            title={t.systemUploadSection}
            subtitle="Upload the 3 signed release artifacts produced by `make release VERSION=x.y.z`: manifest, app bundle, and migration pack. Verified with the Ed25519 public key."
          >
            <div className={styles.stack}>
              <div className={styles.fieldGrid}>
                <div className={styles.fileDrop}>
                  <span className={styles.fieldLabel}>1. Release Manifest (.json)</span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setManifestJsonText(await readFileAsText(f));
                    }}
                  />
                  <textarea
                    className={styles.textarea}
                    rows={4}
                    placeholder='Paste manifest JSON or pick file above'
                    value={manifestJsonText}
                    onChange={(e) => setManifestJsonText(e.target.value)}
                  />
                </div>
                <div className={styles.fileDrop}>
                  <span className={styles.fieldLabel}>2. App Bundle (.json)</span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setAppBundleJsonText(await readFileAsText(f));
                    }}
                  />
                  <textarea
                    className={styles.textarea}
                    rows={4}
                    placeholder='Paste app-bundle JSON or pick file above'
                    value={appBundleJsonText}
                    onChange={(e) => setAppBundleJsonText(e.target.value)}
                  />
                </div>
                <div className={styles.fileDrop}>
                  <span className={styles.fieldLabel}>3. Migration Pack (.json)</span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setMigrationPackJsonText(await readFileAsText(f));
                    }}
                  />
                  <textarea
                    className={styles.textarea}
                    rows={4}
                    placeholder='Paste migration-pack JSON or pick file above'
                    value={migrationPackJsonText}
                    onChange={(e) => setMigrationPackJsonText(e.target.value)}
                  />
                </div>
              </div>

              <div className={styles.field}>
                <span className={styles.fieldLabel}>Optional Extra Files (assets/configs)</span>
                <input
                  type="file"
                  multiple
                  onChange={async (e) => {
                    const list = Array.from(e.target.files || []);
                    const loaded = await Promise.all(
                      list.map(async (f) => ({ name: f.name, contentBase64: await readFileAsBase64(f) })),
                    );
                    setExtraFiles(loaded);
                  }}
                />
              </div>

              <div className={styles.actionsRow}>
                <Button onClick={() => void handleUploadRelease()} disabled={busy}>
                  <Upload size={14} aria-hidden="true" /> {t.systemUploadVerifyBtn}
                </Button>
              </div>
            </div>
          </Card>

          {stagedUpload && (
            <>
              <Card
                title={`${t.systemPreflightSection} — v${stagedUpload.manifest.version}`}
                subtitle={stagedUpload.manifest.releaseNotes}
              >
                <div className={styles.stack}>
                  <div className={styles.summaryGrid}>
                    <div className={styles.metricTile}>
                      <span className={styles.metricLabel}>Compatibility</span>
                      <StatusText
                        tone={stagedUpload.preflight.compatible ? 'success' : 'danger'}
                        label={stagedUpload.preflight.compatible ? 'Compatible' : 'Blocked'}
                      />
                    </div>
                    <div className={styles.metricTile}>
                      <span className={styles.metricLabel}>Ed25519 Signature & Hashes</span>
                      <StatusText
                        tone={stagedUpload.preflight.signatureVerified ? 'success' : 'danger'}
                        label={stagedUpload.preflight.signatureVerified ? 'Verified' : 'Failed'}
                      />
                    </div>
                    <div className={styles.metricTile}>
                      <span className={styles.metricLabel}>Disk Space vs Estimated Backup</span>
                      <span className={styles.mono}>
                        {formatBytes(stagedUpload.preflight.freeDiskBytes)} free /{' '}
                        {formatBytes(stagedUpload.preflight.estimatedBackupBytes)} est.
                      </span>
                    </div>
                    <div className={styles.metricTile}>
                      <span className={styles.metricLabel}>Pending Migrations / Affected</span>
                      <span className={styles.mono}>
                        {stagedUpload.preflight.pendingMigrations.length} migrations ({stagedUpload.preflight.totalAffectedRecords} rows)
                      </span>
                    </div>
                    <div className={styles.metricTile}>
                      <span className={styles.metricLabel}>Estimated Duration</span>
                      <span className={styles.metricValue}>{stagedUpload.preflight.estimatedDurationSeconds}s</span>
                    </div>
                  </div>

                  {stagedUpload.preflight.compatibilityReasons.length > 0 && (
                    <div className={`${styles.notice} ${styles.noticeDanger}`}>
                      {stagedUpload.preflight.compatibilityReasons.join(' | ')}
                    </div>
                  )}

                  {stagedUpload.preflight.pendingMigrations.length > 0 && (
                    <div className={styles.logBox}>
                      {stagedUpload.preflight.pendingMigrations
                        .map((m) => `${m.id} (v${m.version}): ${m.dryRun.summary} — affected: ${m.dryRun.affectedCount}`)
                        .join('\n')}
                    </div>
                  )}
                </div>
              </Card>

              <Card title={t.systemApplySection}>
                <div className={styles.stack}>
                  <div className={styles.fieldGrid}>
                    <label className={styles.checkboxRow}>
                      <input
                        type="checkbox"
                        checked={enableMaintenanceMode}
                        onChange={(e) => setEnableMaintenanceMode(e.target.checked)}
                      />
                      <span>Enable Maintenance Mode (503 page) during migrations</span>
                    </label>
                    <div className={styles.field}>
                      <span className={styles.fieldLabel}>New Feature Flag Rollout</span>
                      <select
                        className={styles.select}
                        value={rolloutMode}
                        onChange={(e) => setRolloutMode(e.target.value as typeof rolloutMode)}
                      >
                        <option value="none">Keep off (manual toggle later)</option>
                        <option value="demo_first">Enable for Demo company first</option>
                        <option value="selected_companies">Enable for selected companies</option>
                        <option value="all_companies">Enable for all companies</option>
                      </select>
                    </div>
                  </div>

                  {rolloutMode === 'selected_companies' && (
                    <div className={styles.actionsRow}>
                      {companies.map((c) => (
                        <label key={c.id} className={styles.checkboxRow}>
                          <input
                            type="checkbox"
                            checked={selectedRolloutCompanyIds.includes(c.id)}
                            onChange={(e) =>
                              setSelectedRolloutCompanyIds((prev) =>
                                e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id),
                              )
                            }
                          />
                          <span>{c.name}</span>
                        </label>
                      ))}
                    </div>
                  )}

                  <div className={styles.actionsRow}>
                    <Button
                      onClick={() => void handleApplyRelease()}
                      disabled={busy || !stagedUpload.preflight.compatible}
                    >
                      {t.systemApplyUpdateBtn}
                    </Button>
                  </div>

                  {applyJob && (
                    <div className={styles.stepList}>
                      {applyJob.steps.map((s) => (
                        <div key={s.key} className={styles.stepCard}>
                          <div className={styles.stepTop}>
                            <strong>
                              Step {s.stepNumber}: {s.title}
                            </strong>
                            <StatusText
                              tone={
                                s.status === 'completed'
                                  ? 'success'
                                  : s.status === 'failed'
                                    ? 'danger'
                                    : s.status === 'running'
                                      ? 'warning'
                                      : 'neutral'
                              }
                              label={`${s.status} (${s.percent}%)`}
                            />
                          </div>
                          <div className={styles.progressTrack}>
                            <div className={styles.progressFill} style={{ width: `${s.percent}%` }} />
                          </div>
                          <span className={styles.muted}>{s.message}</span>
                        </div>
                      ))}
                      {applyJob.status === 'failed' && (
                        <div className={`${styles.notice} ${styles.noticeDanger}`}>
                          Update stopped on failure. Switch to Rollback to revert schema and restore pre-update snapshot{' '}
                          <span className={styles.mono}>{applyJob.preUpdateBackup?.id || ''}</span>.
                        </div>
                      )}
                      <div className={styles.logBox}>{applyJob.logs.join('\n')}</div>
                    </div>
                  )}
                </div>
              </Card>
            </>
          )}
        </div>
      )}

      {/* TAB 3: Rollback & Snapshot Recovery */}
      {activeTab === 'rollback' && (
        <Card
          title={t.systemRollbackSection}
          subtitle="Runs numbered down-migrations to target schema version. Optionally restores a pre-update encrypted backup snapshot."
        >
          <div className={styles.stack}>
            <div className={`${styles.notice} ${styles.noticeWarning}`}>
              <strong>Data-Loss Window Notice:</strong> Running down-migrations alone drops only rollback-safe schema additions while preserving tenant data. Restoring a backup snapshot reverts all attendance punches, onboarding uploads, and configuration edits written after that backup timestamp.
            </div>
            <div className={styles.fieldGrid}>
              <div className={styles.field}>
                <span className={styles.fieldLabel}>Target Schema / Code Version</span>
                <input
                  className={styles.input}
                  value={rollbackTargetVersion}
                  onChange={(e) => setRollbackTargetVersion(e.target.value)}
                  placeholder="1.0.0"
                />
              </div>
              <div className={styles.field}>
                <span className={styles.fieldLabel}>Optional Backup Snapshot to Restore</span>
                <select
                  className={styles.select}
                  value={rollbackBackupId}
                  onChange={(e) => setRollbackBackupId(e.target.value)}
                >
                  <option value="">Schema down-migrations only (no data wipe)</option>
                  {backups.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.createdAtUtc} — {b.fileName} ({b.reason})
                    </option>
                  ))}
                </select>
              </div>
              <div className={styles.field}>
                <span className={styles.fieldLabel}>Rollback Reason (recorded in audit log)</span>
                <input
                  className={styles.input}
                  value={rollbackReason}
                  onChange={(e) => setRollbackReason(e.target.value)}
                  placeholder="Smoke test failed after rollout"
                />
              </div>
            </div>

            <div className={styles.actionsRow}>
              <Button variant="danger" onClick={() => void handleRollback()} disabled={busy}>
                <RotateCcw size={14} aria-hidden="true" /> {t.systemRollbackBtn}
              </Button>
            </div>

            {rollbackResult && (
              <div className={`${styles.notice} ${styles.noticeSuccess}`}>
                <div>
                  <strong>Rolled back migrations:</strong> {rollbackResult.rolledBackMigrations} ·{' '}
                  <strong>Snapshot restored:</strong> {rollbackResult.restoredBackup ? 'Yes' : 'No'} ·{' '}
                  <strong>Schema Version:</strong> {rollbackResult.schemaVersion}
                </div>
                <div>{rollbackResult.dataLossWindowExplanation}</div>
              </div>
            )}
          </div>
        </Card>
      )}

      {/* TAB 4: Update & Migration History + CSV / PDF Export */}
      {activeTab === 'history' && (
        <Card
          title={t.systemHistorySection}
          action={
            <div className={styles.actionsRow}>
              <a href={api.systemHistoryExportUrl('csv')} download="system-update-history.csv" className={styles.tabBtn}>
                {t.systemExportCsv}
              </a>
              <a href={api.systemHistoryExportUrl('pdf')} download="system-update-history.pdf" className={styles.tabBtn}>
                {t.systemExportPdf}
              </a>
            </div>
          }
        >
          <Table
            tableId="system-update-history"
            userId={user.userId}
            rows={history}
            rowKey={(h) => h.id}
            emptyText="No system updates or rollbacks recorded yet."
            columns={
              [
                { key: 'startedAtUtc', header: 'When (UTC)', sortType: 'date', filterType: 'date', sortValue: (h) => h.startedAtUtc, render: (h) => <span className={styles.mono}>{h.startedAtUtc}</span> },
                { key: 'type', header: 'Type', sortType: 'text', filterType: 'select', sortValue: (h) => h.type, filterValue: (h) => h.type, render: (h) => h.type },
                { key: 'versions', header: 'From → To', sortType: 'text', filterType: 'text', sortValue: (h) => `${h.fromVersion} → ${h.toVersion}`, filterValue: (h) => `${h.fromVersion} ${h.toVersion}`, render: (h) => <span className={styles.mono}>{h.fromVersion} → {h.toVersion}</span> },
                { key: 'executedBy', header: 'Who', sortType: 'text', filterType: 'select', sortValue: (h) => h.executedBy, filterValue: (h) => h.executedBy, render: (h) => h.executedBy },
                { key: 'durationMs', header: 'Duration', numeric: true, sortType: 'number', filterType: 'text', sortValue: (h) => h.durationMs ?? 0, filterValue: (h) => (h.durationMs ? `${h.durationMs} ms` : ''), render: (h) => <span className={styles.mono}>{h.durationMs ? `${h.durationMs} ms` : '—'}</span> },
                {
                  key: 'status',
                  header: 'Result',
                  sortType: 'text',
                  filterType: 'select',
                  sortValue: (h) => h.status,
                  filterValue: (h) => h.status,
                  render: (h) => (
                    <StatusText
                      tone={h.status === 'completed' ? 'success' : h.status === 'failed' ? 'danger' : 'warning'}
                      label={h.status}
                    />
                  ),
                },
                {
                  key: 'notes',
                  header: 'Notes / Logs',
                  sortType: 'text',
                  filterType: 'text',
                  sortValue: (h) => h.notes || '',
                  filterValue: (h) => `${h.notes || ''} ${h.logs.slice(-2).join(' ')}`,
                  render: (h) => (
                    <div>
                      <div>{h.notes || '—'}</div>
                      {h.logs.length > 0 && <div className={styles.muted}>{h.logs.slice(-2).join(' · ')}</div>}
                    </div>
                  ),
                },
              ] satisfies Column<SystemUpdateHistoryDTO>[]
            }
          />
        </Card>
      )}

      {/* TAB 5: Dual Deployment Packages (web-app/: hrms-full + hrms-static) & Runtime Summary */}
      {activeTab === 'deploy' && deploy && (() => {
        const latestFullFile =
          webPkgStatus?.currentJob.result?.fullPackage?.fileName ||
          webPkgStatus?.packages.find((p) => p.kind === 'full')?.fileName;
        const latestStaticFile =
          webPkgStatus?.currentJob.result?.staticPackage?.fileName ||
          webPkgStatus?.packages.find((p) => p.kind === 'static')?.fileName;
        const domainCheck = sharesSameMainDomain(
          deploy.publicAppUrl || (typeof window !== 'undefined' ? window.location.origin : ''),
          pkgApiBaseUrl.trim() || deploy.apiBaseUrl,
        );

        return (
          <div className={styles.stack}>
            <Card
              title={
                isAr
                  ? 'حزم نشر الويب (web-app/: الكاملة + الثابتة)'
                  : 'Web Deployment Packages (web-app/: hrms-full + hrms-static)'
              }
              subtitle={
                isAr
                  ? 'أنشئ الحزمة الكاملة لـ GoDaddy Node.js 22 وحزمة cPanel الثابتة معاً داخل web-app/ مع دعم BASE_PATH و config.json.'
                  : 'Builds BOTH hrms-full-v{version}.zip (Node.js 22 server + UI) and hrms-static-v{version}.zip (cPanel static UI + config.json + .htaccess) directly into web-app/.'
              }
              data-testid="web-package-card"
            >
              <div className={styles.stack}>
                {webPkgStatus && !webPkgStatus.environment.canBuild && (
                  <div className={`${styles.notice} ${styles.noticeWarning}`} role="alert" data-testid="web-package-missing-tools">
                    <strong>Missing build tool(s) in this runtime:</strong>{' '}
                    {webPkgStatus.environment.missingTools.join(', ')}.{' '}
                    <span>{webPkgStatus.environment.message}</span>
                  </div>
                )}

                <div className={styles.fieldGrid}>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>BASE_PATH (default "/")</span>
                    <input
                      type="text"
                      className={styles.input}
                      placeholder="/ or /hrms/"
                      value={pkgBasePath}
                      onChange={(e) => setPkgBasePath(e.target.value)}
                      data-testid="web-pkg-base-path-input"
                    />
                    <span className={styles.muted}>
                      Used for Vite base, router, assets, API links, manifest, sw.js, and cookies.
                    </span>
                  </label>

                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>API_BASE_URL (for hrms-static config.json)</span>
                    <input
                      type="url"
                      className={styles.input}
                      placeholder="https://hrms-api.your-domain.com"
                      value={pkgApiBaseUrl}
                      onChange={(e) => setPkgApiBaseUrl(e.target.value)}
                      data-testid="web-pkg-api-base-url-input"
                    />
                    <span className={styles.muted}>
                      Written into config.json; editable on cPanel without rebuilding.
                    </span>
                  </label>

                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>Default Company Code (optional)</span>
                    <input
                      type="text"
                      className={styles.input}
                      placeholder="e.g. TDC"
                      value={pkgDefaultCompanyCode}
                      onChange={(e) => setPkgDefaultCompanyCode(e.target.value)}
                      data-testid="web-pkg-company-code-input"
                    />
                    <span className={styles.muted}>
                      Pre-fills login company code in static & single-tenant deployments.
                    </span>
                  </label>
                </div>

                {pkgApiBaseUrl.trim() && domainCheck.comparable && !domainCheck.sameMainDomain && (
                  <div
                    className={`${styles.notice} ${styles.noticeWarning}`}
                    role="alert"
                    data-testid="deploy-domain-mismatch-warning"
                  >
                    <strong>Different main domain detected:</strong> Frontend host ({domainCheck.domainA}) and API server (
                    {domainCheck.domainB}) do not share the same main domain. For reliable session cookies in{' '}
                    <span className={styles.mono}>hrms-static</span>, host them as subdomains under one domain (for example{' '}
                    <span className={styles.mono}>app.{domainCheck.domainA}</span> +{' '}
                    <span className={styles.mono}>hrms-api.{domainCheck.domainA}</span>) and set{' '}
                    <span className={styles.mono}>COOKIE_DOMAIN=.{domainCheck.domainA}</span>.
                  </div>
                )}

                <div className={styles.actionsRow}>
                  <Button
                    size="sm"
                    onClick={() => void handleBuildWebPackage()}
                    disabled={buildingWebPkg || webPkgStatus?.currentJob.status === 'running'}
                    data-testid="build-web-package-btn"
                  >
                    <Package size={14} aria-hidden="true" />{' '}
                    {buildingWebPkg || webPkgStatus?.currentJob.status === 'running'
                      ? isAr
                        ? 'جارٍ بناء الحزمتين...'
                        : 'Building full + static packages...'
                      : isAr
                        ? 'بناء حزمة الويب'
                        : 'Build web package'}
                  </Button>

                  {latestFullFile && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleDownloadWebPackage(latestFullFile)}
                      data-testid="download-full-package-btn"
                    >
                      <Download size={14} aria-hidden="true" /> Download {latestFullFile}
                    </Button>
                  )}

                  {latestStaticFile && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleDownloadWebPackage(latestStaticFile)}
                      data-testid="download-static-package-btn"
                    >
                      <Download size={14} aria-hidden="true" /> Download {latestStaticFile}
                    </Button>
                  )}
                </div>

                {webPkgStatus?.currentJob && webPkgStatus.currentJob.status !== 'idle' && (
                  <div className={styles.stack} data-testid="web-package-progress">
                    <div className={styles.stepTop}>
                      <strong>Build Progress</strong>
                      <StatusText
                        tone={
                          webPkgStatus.currentJob.status === 'completed'
                            ? 'success'
                            : webPkgStatus.currentJob.status === 'failed'
                              ? 'danger'
                              : 'warning'
                        }
                        label={`${webPkgStatus.currentJob.status} (${webPkgStatus.currentJob.percent}%)`}
                      />
                    </div>
                    <progress
                      className={styles.progressNative}
                      value={webPkgStatus.currentJob.percent}
                      max={100}
                    />

                    <div className={styles.stepList}>
                      {webPkgStatus.currentJob.steps.map((s) => (
                        <div key={s.key} className={styles.stepCard}>
                          <div className={styles.stepTop}>
                            <strong>
                              Step {s.stepNumber}/{s.totalSteps}: {s.label}
                            </strong>
                            <StatusText
                              tone={
                                s.status === 'completed'
                                  ? 'success'
                                  : s.status === 'failed'
                                    ? 'danger'
                                    : s.status === 'running'
                                      ? 'warning'
                                      : 'neutral'
                              }
                              label={s.status}
                            />
                          </div>
                          <span className={styles.muted}>{s.message}</span>
                        </div>
                      ))}
                    </div>

                    {webPkgStatus.currentJob.status === 'failed' && webPkgStatus.currentJob.error && (
                      <div className={`${styles.notice} ${styles.noticeDanger}`} role="alert">
                        <div>
                          <strong>Build failed:</strong> {webPkgStatus.currentJob.error}
                        </div>
                        {webPkgStatus.currentJob.fallbackCommand && (
                          <div>
                            Use command <span className={styles.mono}>{webPkgStatus.currentJob.fallbackCommand}</span>{' '}
                            with{' '}
                            <span className={styles.mono}>
                              {(webPkgStatus.currentJob.fallbackFiles || ['deploy/build-package.mjs']).join(', ')}
                            </span>
                            .
                          </div>
                        )}
                      </div>
                    )}

                    {webPkgStatus.currentJob.result && (() => {
                      const res = webPkgStatus.currentJob.result;
                      const fullArt = res.fullPackage || res;
                      const staticArt = res.staticPackage;
                      return (
                        <div className={styles.stack} data-testid="web-package-result">
                          <div className={styles.twoCol}>
                            <div className={styles.stepCard}>
                              <div className={styles.stepTop}>
                                <strong>Full Node.js 22 Package (hrms-full)</strong>
                                <StatusText tone="success" label={fullArt.fileName} />
                              </div>
                              <div className={styles.mono}>{fullArt.relativePath}</div>
                              <div className={styles.muted}>
                                {formatBytes(fullArt.sizeBytes)} ({fullArt.sizeBytes.toLocaleString()} bytes) ·{' '}
                                {fullArt.fileCount} files · BASE_PATH={fullArt.basePath}
                              </div>
                              <div className={styles.mono}>SHA-256: {fullArt.sha256}</div>
                              <div className={styles.muted}>
                                Root: {fullArt.includedTopLevelItems.join(', ')}
                              </div>
                            </div>

                            {staticArt && (
                              <div className={styles.stepCard}>
                                <div className={styles.stepTop}>
                                  <strong>Static cPanel Package (hrms-static)</strong>
                                  <StatusText tone="success" label={staticArt.fileName} />
                                </div>
                                <div className={styles.mono}>{staticArt.relativePath}</div>
                                <div className={styles.muted}>
                                  {formatBytes(staticArt.sizeBytes)} ({staticArt.sizeBytes.toLocaleString()} bytes) ·{' '}
                                  {staticArt.fileCount} files · BASE_PATH={staticArt.basePath}
                                </div>
                                <div className={styles.mono}>SHA-256: {staticArt.sha256}</div>
                                <div className={styles.muted}>
                                  Root: {staticArt.includedTopLevelItems.join(', ')}
                                </div>
                              </div>
                            )}
                          </div>

                          <div className={styles.notice}>
                            <strong>Excluded cleanly (never packed into either zip):</strong>
                            <ul className={styles.bulletList}>
                              {res.excludedItems.map((item) => (
                                <li key={item}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {webPkgStatus && webPkgStatus.packages.length > 0 && (
                  <Table
                    tableId="system-web-packages"
                    userId={user.userId}
                    rows={webPkgStatus.packages}
                    rowKey={(p) => p.fileName}
                    emptyText="No deployment zips built in web-app/ yet."
                    columns={
                      [
                        {
                          key: 'kind',
                          header: 'Type',
                          sortType: 'text',
                          filterType: 'select',
                          sortValue: (p) => p.kind,
                          filterValue: (p) => (p.kind === 'static' ? 'Static (cPanel)' : 'Full (Node 22)'),
                          render: (p) => (
                            <StatusText
                              tone={p.kind === 'static' ? 'warning' : 'success'}
                              label={p.kind === 'static' ? 'Static (cPanel)' : 'Full (Node 22)'}
                            />
                          ),
                        },
                        {
                          key: 'fileName',
                          header: 'Zip File (web-app/)',
                          sortType: 'text',
                          filterType: 'text',
                          sortValue: (p) => p.fileName,
                          filterValue: (p) => p.relativePath,
                          render: (p) => <span className={styles.mono}>{p.relativePath}</span>,
                        },
                        {
                          key: 'sizeBytes',
                          header: 'Size',
                          numeric: true,
                          sortType: 'number',
                          filterType: 'text',
                          sortValue: (p) => p.sizeBytes,
                          filterValue: (p) => formatBytes(p.sizeBytes),
                          render: (p) => formatBytes(p.sizeBytes),
                        },
                        {
                          key: 'sha256',
                          header: 'SHA-256',
                          sortType: 'text',
                          filterType: 'text',
                          sortValue: (p) => p.sha256,
                          filterValue: (p) => p.sha256,
                          render: (p) => <span className={styles.mono}>{p.sha256.slice(0, 16)}...</span>,
                        },
                        {
                          key: 'createdAtUtc',
                          header: 'Built (UTC)',
                          sortType: 'date',
                          filterType: 'date',
                          sortValue: (p) => p.createdAtUtc,
                          render: (p) => <span className={styles.mono}>{p.createdAtUtc}</span>,
                        },
                        {
                          key: 'actions',
                          header: 'Download',
                          sortable: false,
                          filterType: 'none',
                          render: (p) => (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void handleDownloadWebPackage(p.fileName)}
                            >
                              <Download size={12} aria-hidden="true" /> Download
                            </Button>
                          ),
                        },
                      ] satisfies Column<WebPackageStatusResponseDTO['packages'][number]>[]
                    }
                  />
                )}
              </div>
            </Card>

            <Card title={t.systemDeploySection}>
              <div className={styles.stack}>
                <div className={styles.summaryGrid}>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>App Version</span>
                    <span className={styles.metricValue}>v{deploy.activeVersion}</span>
                  </div>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>Build Mode</span>
                    <span className={styles.metricValue}>{runtimeCfg.mode || deploy.buildMode}</span>
                  </div>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>BASE_PATH</span>
                    <span className={styles.metricValue}>{deploy.basePath || runtimeCfg.basePath || '/'}</span>
                  </div>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>API_BASE_URL</span>
                    <span className={styles.mono}>{deploy.apiBaseUrl || runtimeCfg.apiBaseUrl || 'Same origin'}</span>
                  </div>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>PUBLIC_APP_URL</span>
                    <span className={styles.mono}>{deploy.publicAppUrl || appPublicUrl('/')}</span>
                  </div>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>ALLOWED_ORIGINS</span>
                    <span className={styles.mono}>
                      {deploy.allowedOrigins?.length ? deploy.allowedOrigins.join(', ') : 'Same origin only'}
                    </span>
                  </div>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>Session Cookie Scope</span>
                    <span className={styles.mono}>
                      Path={deploy.cookiePath || '/'} · SameSite={deploy.cookieSameSite || 'auto'}
                      {deploy.cookieDomain ? ` · Domain=${deploy.cookieDomain}` : ''}
                    </span>
                  </div>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>Document Vault / Google OAuth Callback</span>
                    <span className={styles.mono}>
                      {deploy.googleOAuthCallbackUrl || appPublicUrl('/settings/document-vault')}
                    </span>
                  </div>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>Node Version</span>
                    <span className={styles.metricValue}>{deploy.nodeVersion || 'Node 22'}</span>
                  </div>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>Database Engine</span>
                    <span className={styles.metricValue}>
                      {deploy.databaseEngine || status?.adapter || 'memory'}
                      {deploy.databaseName ? ` (${deploy.databaseName})` : ''}
                    </span>
                  </div>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>Build Date (UTC)</span>
                    <span className={styles.metricValue}>
                      {deploy.buildDateUtc ? deploy.buildDateUtc.slice(0, 19).replace('T', ' ') + 'Z' : 'Dev runtime'}
                    </span>
                  </div>
                  <div className={styles.metricTile}>
                    <span className={styles.metricLabel}>Output Directory</span>
                    <span className={styles.metricValue}>{deploy.packageOutputDir || 'web-app/'}</span>
                  </div>
                </div>

                <div className={styles.logBox}>{deploy.containerInstructions.join('\n')}</div>

                {deploy.stagedVersions.length > 0 && (
                  <Table
                    tableId="system-staged-versions"
                    userId={user.userId}
                    rows={deploy.stagedVersions}
                    rowKey={(s) => s.releaseId}
                    emptyText="No staged versions."
                    columns={[
                      { key: 'version', header: 'Version', sortType: 'text', filterType: 'text', sortValue: (s) => s.version, filterValue: (s) => s.version, render: (s) => <span className={styles.mono}>{s.version}</span> },
                      { key: 'releaseId', header: 'Release ID', sortType: 'text', filterType: 'text', sortValue: (s) => s.releaseId, filterValue: (s) => s.releaseId, render: (s) => <span className={styles.mono}>{s.releaseId}</span> },
                      { key: 'stagedAtUtc', header: 'Staged At (UTC)', sortType: 'date', filterType: 'date', sortValue: (s) => s.stagedAtUtc, render: (s) => <span className={styles.mono}>{s.stagedAtUtc}</span> },
                      { key: 'bundleSha256', header: 'Bundle SHA-256', sortType: 'text', filterType: 'text', sortValue: (s) => s.bundleSha256, filterValue: (s) => s.bundleSha256, render: (s) => <span className={styles.mono}>{s.bundleSha256.slice(0, 16)}...</span> },
                    ]}
                  />
                )}
              </div>
            </Card>
          </div>
        );
      })()}
    </div>
  );
}
