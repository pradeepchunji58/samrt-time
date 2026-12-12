import { useCallback, useEffect, useState } from 'react';
import { Download, Lock, RefreshCw, RotateCcw, ShieldCheck, Upload } from 'lucide-react';
import { api } from '../api/client';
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
  MigrationDryRunResultDTO,
  Principal,
  RestoreValidationReportDTO,
  SystemUpdateHistoryDTO,
  SystemVersionStatusDTO,
  UploadedReleaseResponseDTO,
} from '../types/api';
import styles from './SystemUpdatesPage.module.css';

interface SystemUpdatesPageProps {
  lang: Lang;
  user: Principal;
  companies: Company[];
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

export function SystemUpdatesPage({ lang, user, companies, onRefreshWorkspace }: SystemUpdatesPageProps) {
  const t = translations[lang];
  const [activeTab, setActiveTab] = useState<SectionTab>('overview');
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<SystemVersionStatusDTO | null>(null);
  const [backups, setBackups] = useState<BackupMetadataDTO[]>([]);
  const [history, setHistory] = useState<SystemUpdateHistoryDTO[]>([]);
  const [deploy, setDeploy] = useState<DeploymentSlotStateDTO | null>(null);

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
      const [verRes, bkRes, histRes, depRes] = await Promise.all([
        api.systemVersion(),
        api.systemBackups(),
        api.systemUpdateHistory(),
        api.systemDeployStatus(),
      ]);
      setStatus(verRes);
      setBackups(bkRes.items);
      setHistory(histRes.items);
      setDeploy(depRes);
    } catch (err) {
      setBanner({
        tone: 'danger',
        text: err instanceof Error ? err.message : 'Failed to load system updates status',
      });
    } finally {
      setLoading(false);
    }
  }, [user.role]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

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
        text: `Applied ${res.appliedCount} migration(s). Schema version is now ${res.schemaVersion}.`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ tone: 'danger', text: err instanceof Error ? err.message : 'Migration execution failed' });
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
              </div>

              <div className={styles.actionsRow}>
                <Button variant="secondary" size="sm" onClick={() => void handleDryRunMigrations()} disabled={busy}>
                  {t.systemDryRunMigrationsBtn}
                </Button>
                <Button size="sm" onClick={() => void handleRunMigrations()} disabled={busy || status.pendingMigrations.length === 0}>
                  {t.systemRunMigrationsBtn}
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

      {/* TAB 5: Deployment Strategy */}
      {activeTab === 'deploy' && deploy && (
        <Card title={t.systemDeploySection}>
          <div className={styles.stack}>
            <div className={styles.summaryGrid}>
              <div className={styles.metricTile}>
                <span className={styles.metricLabel}>Deployment Mode</span>
                <span className={styles.metricValue}>{deploy.mode}</span>
              </div>
              <div className={styles.metricTile}>
                <span className={styles.metricLabel}>Active Code Version</span>
                <span className={styles.metricValue}>{deploy.activeVersion}</span>
              </div>
              <div className={styles.metricTile}>
                <span className={styles.metricLabel}>Previous Staged Version</span>
                <span className={styles.metricValue}>{deploy.previousVersion || '—'}</span>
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
      )}
    </div>
  );
}
