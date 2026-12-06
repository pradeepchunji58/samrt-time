import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { TextAreaField, TextField } from '../../components/ui/Input';
import { translations, type Lang } from '../../i18n/translations';
import type {
  Company,
  DocumentVaultOverviewDTO,
  Principal,
  VaultMigrationJobDTO,
  VaultProvider,
  VaultProviderSummaryDTO,
} from '../../types/api';
import styles from '../Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  company: Company;
  onRefresh?: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDateTime(iso: string | null | undefined, lang: Lang): string {
  if (!iso) return translations[lang].vaultNeverTested;
  try {
    return new Date(iso).toLocaleString(lang === 'ar' ? 'ar-SA' : 'en-US');
  } catch {
    return iso;
  }
}

const PROVIDER_CARDS: Array<{
  id: VaultProvider;
  titleEn: string;
  titleAr: string;
  descEn: string;
  descAr: string;
}> = [
  {
    id: 'builtin',
    titleEn: 'Built-in Storage',
    titleAr: 'التخزين المدمج',
    descEn: 'Default managed server storage enclosed inside the workspace deployment.',
    descAr: 'التخزين الافتراضي المدمج داخل خادم مساحة العمل.',
  },
  {
    id: 'r2',
    titleEn: 'Cloudflare R2',
    titleAr: 'Cloudflare R2',
    descEn: 'S3-compatible object storage signed with AWS SigV4 (region: auto).',
    descAr: 'تخزين كائنات متوافق مع S3 بتوقيع AWS SigV4 (المنطقة: auto).',
  },
  {
    id: 'google_drive',
    titleEn: 'Google Drive',
    titleAr: 'Google Drive',
    descEn: 'Google Shared Drive via Service Account JSON credentials.',
    descAr: 'مساحة Google Shared Drive عبر ملف حساب خدمة JSON.',
  },
  {
    id: 'onedrive',
    titleEn: 'Microsoft OneDrive',
    titleAr: 'Microsoft OneDrive',
    descEn: 'Microsoft 365 organization drive / SharePoint library via Entra ID.',
    descAr: 'حساب مؤسسة Microsoft 365 / مكتبة SharePoint عبر Entra ID.',
  },
];

export function DocumentVaultPage({ lang, user, company, onRefresh }: Props) {
  const t = translations[lang];
  const isAuthorizedRole =
    user.role === 'SuperAdmin' || (user.role === 'CompanyAdmin' && user.companyId === company.id);
  const flagEnabled = Boolean(company.featureFlags?.documentVault);

  const [overview, setOverview] = useState<DocumentVaultOverviewDTO | null>(null);
  const [migration, setMigration] = useState<VaultMigrationJobDTO | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<VaultProvider>('builtin');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmClearProvider, setConfirmClearProvider] = useState<VaultProvider | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // R2 fields
  const [r2AccountId, setR2AccountId] = useState('');
  const [r2AccessKeyId, setR2AccessKeyId] = useState('');
  const [r2SecretAccessKey, setR2SecretAccessKey] = useState('');
  const [r2BucketName, setR2BucketName] = useState('');
  const [r2CustomEndpoint, setR2CustomEndpoint] = useState('');
  const [r2KeyPrefix, setR2KeyPrefix] = useState('');

  // Google Drive fields
  const [gdSharedDriveId, setGdSharedDriveId] = useState('');
  const [gdRootFolderId, setGdRootFolderId] = useState('');
  const [gdServiceAccountJson, setGdServiceAccountJson] = useState('');
  const saFileRef = useRef<HTMLInputElement | null>(null);

  // OneDrive fields
  const [odTenantId, setOdTenantId] = useState('');
  const [odClientId, setOdClientId] = useState('');
  const [odClientSecret, setOdClientSecret] = useState('');
  const [odDriveId, setOdDriveId] = useState('');
  const [odSiteId, setOdSiteId] = useState('');
  const [odLibraryName, setOdLibraryName] = useState('');
  const [odRootFolderPath, setOdRootFolderPath] = useState('');

  const syncFormsFromOverview = useCallback((ov: DocumentVaultOverviewDTO) => {
    const r2 = ov.providers.find((p) => p.provider === 'r2');
    setR2AccountId(String(r2?.config?.accountId || ''));
    setR2BucketName(String(r2?.config?.bucketName || ''));
    setR2CustomEndpoint(String(r2?.config?.customEndpoint || ''));
    setR2KeyPrefix(String(r2?.config?.keyPrefix || ''));
    setR2AccessKeyId('');
    setR2SecretAccessKey('');

    const gd = ov.providers.find((p) => p.provider === 'google_drive');
    setGdSharedDriveId(String(gd?.config?.sharedDriveId || ''));
    setGdRootFolderId(String(gd?.config?.rootFolderId || ''));
    setGdServiceAccountJson('');

    const od = ov.providers.find((p) => p.provider === 'onedrive');
    setOdTenantId(String(od?.config?.tenantId || ''));
    setOdClientId(String(od?.config?.clientId || ''));
    setOdDriveId(String(od?.config?.driveId || ''));
    setOdSiteId(String(od?.config?.siteId || ''));
    setOdLibraryName(String(od?.config?.libraryName || ''));
    setOdRootFolderPath(String(od?.config?.rootFolderPath || ''));
    setOdClientSecret('');
  }, []);

  const loadVault = useCallback(async () => {
    if (!isAuthorizedRole || !flagEnabled) {
      setOverview(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setNotice(null);
    setConfirmClearProvider(null);
    try {
      const ov = await api.getDocumentVault(company.id);
      setOverview(ov);
      setMigration(ov.migration ?? null);
      setSelectedProvider(ov.activeProvider || 'builtin');
      syncFormsFromOverview(ov);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Document Vault settings');
    } finally {
      setLoading(false);
    }
  }, [company.id, flagEnabled, isAuthorizedRole, syncFormsFromOverview]);

  useEffect(() => {
    void loadVault();
  }, [loadVault]);

  if (!isAuthorizedRole) {
    return (
      <Card title={t.accessDeniedTitle}>
        <p className={styles.moduleMeta}>{t.vaultAdminOnlyBody}</p>
      </Card>
    );
  }

  if (!flagEnabled) {
    return (
      <Card title={t.vaultFlagDisabledTitle}>
        <div className={styles.vaultStack}>
          <div className={styles.vaultCompanyBanner}>
            <div className={styles.vaultCompanyMeta}>
              <strong>{company.name}</strong>
              <span className={styles.monoCell}>({company.code || company.slug.toUpperCase()})</span>
            </div>
            <span className={styles.vaultScopeTag}>{t.vaultScopedNotice}</span>
          </div>
          <p className={styles.moduleMeta}>{t.vaultFlagDisabledBody}</p>
        </div>
      </Card>
    );
  }

  const activeSummary: VaultProviderSummaryDTO | undefined = overview?.providers.find(
    (p) => p.provider === selectedProvider,
  );

  function buildPayloadForProvider(p: VaultProvider): Record<string, unknown> {
    if (p === 'r2') {
      return {
        accountId: r2AccountId.trim(),
        bucketName: r2BucketName.trim(),
        customEndpoint: r2CustomEndpoint.trim(),
        keyPrefix: r2KeyPrefix.trim(),
        ...(r2AccessKeyId.trim() ? { accessKeyId: r2AccessKeyId.trim() } : {}),
        ...(r2SecretAccessKey.trim() ? { secretAccessKey: r2SecretAccessKey.trim() } : {}),
      };
    }
    if (p === 'google_drive') {
      return {
        authMode: 'service_account',
        sharedDriveId: gdSharedDriveId.trim(),
        rootFolderId: gdRootFolderId.trim(),
        ...(gdServiceAccountJson.trim() ? { serviceAccountJson: gdServiceAccountJson.trim() } : {}),
      };
    }
    if (p === 'onedrive') {
      return {
        tenantId: odTenantId.trim(),
        clientId: odClientId.trim(),
        driveId: odDriveId.trim(),
        siteId: odSiteId.trim(),
        libraryName: odLibraryName.trim(),
        rootFolderPath: odRootFolderPath.trim(),
        ...(odClientSecret.trim() ? { clientSecret: odClientSecret.trim() } : {}),
      };
    }
    return {};
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.saveDocumentVaultProvider(
        company.id,
        selectedProvider,
        buildPayloadForProvider(selectedProvider),
      );
      setOverview(res.overview);
      setMigration(res.overview.migration ?? null);
      syncFormsFromOverview(res.overview);
      setNotice(
        lang === 'ar'
          ? 'تم حفظ بيانات المزود بنجاح. يرجى إجراء اختبار الاتصال قبل التفعيل.'
          : 'Credentials saved securely. Run Test Connection before activating this provider.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save provider credentials');
    } finally {
      setBusy(false);
    }
  }

  async function handleTestConnection() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.testDocumentVaultProvider(company.id, selectedProvider);
      setOverview(res.overview);
      setMigration(res.overview.migration ?? null);
      if (res.ok) {
        setNotice(res.message);
      } else {
        setError(res.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed');
      await loadVault();
    } finally {
      setBusy(false);
    }
  }

  async function handleActivate() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const ov = await api.activateDocumentVaultProvider(company.id, selectedProvider);
      setOverview(ov);
      setMigration(ov.migration ?? null);
      setNotice(
        lang === 'ar'
          ? 'تم تفعيل مزود التخزين للشركة بنجاح.'
          : `${PROVIDER_CARDS.find((c) => c.id === selectedProvider)?.titleEn} is now the active storage provider.`,
      );
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Activation failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleClearCredentials() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const ov = await api.clearDocumentVaultProvider(company.id, selectedProvider);
      setOverview(ov);
      setMigration(ov.migration ?? null);
      syncFormsFromOverview(ov);
      setConfirmClearProvider(null);
      setNotice(lang === 'ar' ? 'تم مسح بيانات المزود.' : 'Saved credentials cleared.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear credentials');
    } finally {
      setBusy(false);
    }
  }

  async function handleStartMigration() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const job = await api.startDocumentVaultMigration(company.id);
      setMigration(job);
      const ov = await api.getDocumentVault(company.id);
      setOverview(ov);
      setNotice(
        lang === 'ar'
          ? `انتهت عملية الترحيل (${job.copiedFiles} منسوخ، ${job.failedFiles} فاشل).`
          : `Migration finished: ${job.copiedFiles} copied, ${job.verifiedFiles} verified, ${job.failedFiles} failed.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Migration failed');
    } finally {
      setBusy(false);
    }
  }

  function handleSaFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setGdServiceAccountJson(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  const healthLabel =
    overview?.connectionHealth === 'connected'
      ? t.vaultHealthConnected
      : overview?.connectionHealth === 'error'
        ? t.vaultHealthError
        : t.vaultHealthNotConfigured;

  const healthBadgeClass =
    overview?.connectionHealth === 'connected'
      ? `${styles.vaultBadge} ${styles.vaultBadgeConnected}`
      : overview?.connectionHealth === 'error'
        ? `${styles.vaultBadge} ${styles.vaultBadgeError}`
        : `${styles.vaultBadge} ${styles.vaultBadgeNeutral}`;

  const activeProviderCard = PROVIDER_CARDS.find((c) => c.id === overview?.activeProvider);

  return (
    <div className={styles.vaultStack}>
      <Card
        title={t.vaultTitle}
        subtitle={t.vaultSubtitle}
        action={
          <Button variant="secondary" size="sm" onClick={() => void loadVault()} disabled={loading || busy}>
            {t.vaultRefreshBtn}
          </Button>
        }
      >
        <div className={styles.vaultStack}>
          <div className={styles.vaultCompanyBanner}>
            <div className={styles.vaultCompanyMeta}>
              <strong>{overview?.companyName || company.name}</strong>
              <span className={styles.monoCell}>
                ({overview?.companyCode || company.code || company.slug.toUpperCase()})
              </span>
            </div>
            <span className={styles.vaultScopeTag}>{t.vaultScopedNotice}</span>
          </div>

          {error && <div className={styles.errorBox}>{error}</div>}
          {notice && <div className={styles.successBox}>{notice}</div>}

          <div className={styles.sectionHeading}>{t.vaultStatusTitle}</div>
          <div className={styles.vaultStatusGrid}>
            <div className={styles.vaultStatusItem}>
              <span className={styles.vaultStatusLabel}>{t.vaultActiveProviderLabel}</span>
              <span className={styles.vaultStatusValue}>
                {lang === 'ar'
                  ? activeProviderCard?.titleAr || overview?.activeProvider || '—'
                  : activeProviderCard?.titleEn || overview?.activeProvider || '—'}
              </span>
            </div>
            <div className={styles.vaultStatusItem}>
              <span className={styles.vaultStatusLabel}>{t.vaultHealthLabel}</span>
              <span className={healthBadgeClass}>{healthLabel}</span>
            </div>
            <div className={styles.vaultStatusItem}>
              <span className={styles.vaultStatusLabel}>{t.vaultLastTestLabel}</span>
              <span className={styles.vaultStatusValue}>
                {formatDateTime(overview?.lastTestAtUtc, lang)}
              </span>
              {overview?.lastTestMessage && (
                <span className={styles.moduleMeta}>{overview.lastTestMessage}</span>
              )}
            </div>
            <div className={styles.vaultStatusItem}>
              <span className={styles.vaultStatusLabel}>{t.vaultStoredFilesLabel}</span>
              <span className={styles.vaultStatusValue}>
                {overview ? `${overview.stats.filesCount} · ${formatBytes(overview.stats.totalSizeBytes)}` : '—'}
              </span>
            </div>
          </div>
        </div>
      </Card>

      <Card title={t.vaultProvidersHeading}>
        <div className={styles.vaultProviderGrid}>
          {PROVIDER_CARDS.map((card) => {
            const summary = overview?.providers.find((p) => p.provider === card.id);
            const selected = selectedProvider === card.id;
            return (
              <button
                key={card.id}
                type="button"
                data-testid={`vault-card-${card.id}`}
                className={`${styles.vaultProviderCard} ${selected ? styles.vaultProviderCardSelected : ''}`}
                onClick={() => {
                  setSelectedProvider(card.id);
                  setConfirmClearProvider(null);
                  setError(null);
                }}
              >
                <div className={styles.vaultProviderTop}>
                  <span className={styles.vaultProviderTitle}>
                    {lang === 'ar' ? card.titleAr : card.titleEn}
                  </span>
                  <div className={styles.vaultProviderBadges}>
                    {summary?.isActive && (
                      <span className={`${styles.vaultBadge} ${styles.vaultBadgeConnected}`}>
                        {t.vaultProviderActiveBadge}
                      </span>
                    )}
                    {summary?.isConfigured && !summary.isActive && card.id !== 'builtin' && (
                      <span className={`${styles.vaultBadge} ${styles.vaultBadgePrimary}`}>
                        {t.vaultProviderConfiguredBadge}
                      </span>
                    )}
                  </div>
                </div>
                <span className={styles.moduleMeta}>
                  {lang === 'ar' ? card.descAr : card.descEn}
                </span>
              </button>
            );
          })}
        </div>

        <div className={styles.vaultFormPanel} data-testid={`vault-form-${selectedProvider}`}>
          {selectedProvider === 'builtin' && (
            <div className={styles.vaultStack}>
              <p className={styles.moduleMeta}>
                {lang === 'ar'
                  ? 'يتم حفظ ملفات الموظفين والصور المعالجة في التخزين المحلي المدمج مع إمكانية التبديل لمزود سحابي لاحقاً.'
                  : 'Employee documents and processed photos are stored in local workspace storage unless an external vault provider is activated.'}
              </p>
              <div className={styles.actionRow}>
                <Button variant="secondary" disabled={busy} onClick={() => void handleTestConnection()}>
                  {t.vaultTestBtn}
                </Button>
                {!activeSummary?.isActive && (
                  <Button disabled={busy} onClick={() => void handleActivate()}>
                    {t.vaultActivateBtn}
                  </Button>
                )}
              </div>
              {!activeSummary?.isActive && (
                <div className={styles.vaultSwitchNotice}>{t.vaultSwitchNotice}</div>
              )}
            </div>
          )}

          {selectedProvider === 'r2' && (
            <form className={styles.modalForm} onSubmit={(e) => void handleSave(e)}>
              <div className={styles.twoCol}>
                <TextField
                  id="vault-r2-account"
                  label="Cloudflare Account ID"
                  value={r2AccountId}
                  onChange={(e) => setR2AccountId(e.target.value)}
                  placeholder="32-char Cloudflare account ID"
                  required
                />
                <TextField
                  id="vault-r2-bucket"
                  label="Bucket Name"
                  value={r2BucketName}
                  onChange={(e) => setR2BucketName(e.target.value)}
                  placeholder="smart-attendance-docs"
                  required
                />
              </div>

              <div className={styles.twoCol}>
                <div>
                  <TextField
                    id="vault-r2-access-key"
                    type="password"
                    label="Access Key ID"
                    value={r2AccessKeyId}
                    onChange={(e) => setR2AccessKeyId(e.target.value)}
                    placeholder={
                      activeSummary?.secretStatus.hasAccessKeyId
                        ? activeSummary.secretStatus.accessKeyIdMasked || 'Saved (leave blank to keep)'
                        : 'Enter R2 Access Key ID'
                    }
                    required={!activeSummary?.secretStatus.hasAccessKeyId}
                  />
                  {activeSummary?.secretStatus.hasAccessKeyId && (
                    <div className={styles.vaultSecretHint}>
                      Saved: <span className={styles.monoCell}>{activeSummary.secretStatus.accessKeyIdMasked}</span> (leave blank to keep)
                    </div>
                  )}
                </div>
                <div>
                  <TextField
                    id="vault-r2-secret-key"
                    type="password"
                    label="Secret Access Key"
                    value={r2SecretAccessKey}
                    onChange={(e) => setR2SecretAccessKey(e.target.value)}
                    placeholder={
                      activeSummary?.secretStatus.hasSecretAccessKey
                        ? activeSummary.secretStatus.secretAccessKeyMasked || 'Saved (leave blank to keep)'
                        : 'Enter R2 Secret Access Key'
                    }
                    required={!activeSummary?.secretStatus.hasSecretAccessKey}
                  />
                  {activeSummary?.secretStatus.hasSecretAccessKey && (
                    <div className={styles.vaultSecretHint}>
                      Saved: <span className={styles.monoCell}>{activeSummary.secretStatus.secretAccessKeyMasked}</span> (leave blank to keep)
                    </div>
                  )}
                </div>
              </div>

              <div className={styles.twoCol}>
                <TextField
                  id="vault-r2-endpoint"
                  label="Custom S3 Endpoint (Optional)"
                  value={r2CustomEndpoint}
                  onChange={(e) => setR2CustomEndpoint(e.target.value)}
                  placeholder="https://<account-id>.r2.cloudflarestorage.com"
                />
                <TextField
                  id="vault-r2-prefix"
                  label="Optional Key Prefix"
                  value={r2KeyPrefix}
                  onChange={(e) => setR2KeyPrefix(e.target.value)}
                  placeholder="production/vault"
                />
              </div>

              <div className={styles.actionRow}>
                <Button type="submit" disabled={busy}>
                  {t.vaultSaveBtn}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy || !activeSummary?.isConfigured}
                  onClick={() => void handleTestConnection()}
                >
                  {t.vaultTestBtn}
                </Button>
                {!activeSummary?.isActive && (
                  <Button
                    type="button"
                    disabled={busy || !activeSummary?.canActivate}
                    onClick={() => void handleActivate()}
                  >
                    {t.vaultActivateBtn}
                  </Button>
                )}
                {activeSummary?.isConfigured && !activeSummary.isActive && (
                  confirmClearProvider === 'r2' ? (
                    <Button type="button" variant="danger" disabled={busy} onClick={() => void handleClearCredentials()}>
                      {t.vaultClearConfirmBtn}
                    </Button>
                  ) : (
                    <Button type="button" variant="secondary" disabled={busy} onClick={() => setConfirmClearProvider('r2')}>
                      {t.vaultClearBtn}
                    </Button>
                  )
                )}
              </div>
              {!activeSummary?.isActive && (
                <div className={styles.vaultSwitchNotice}>
                  {activeSummary?.canActivate ? t.vaultSwitchNotice : t.vaultTestRequiredHint}
                </div>
              )}
            </form>
          )}

          {selectedProvider === 'google_drive' && (
            <form className={styles.modalForm} onSubmit={(e) => void handleSave(e)}>
              <div className={styles.twoCol}>
                <TextField
                  id="vault-gd-drive-id"
                  label="Shared Drive ID"
                  value={gdSharedDriveId}
                  onChange={(e) => setGdSharedDriveId(e.target.value)}
                  placeholder="0AJ..."
                  required
                />
                <TextField
                  id="vault-gd-folder-id"
                  label="Optional Root Folder ID"
                  value={gdRootFolderId}
                  onChange={(e) => setGdRootFolderId(e.target.value)}
                  placeholder="1BxiMVs0XRA5..."
                />
              </div>

              <div>
                <TextAreaField
                  id="vault-gd-sa-json"
                  label="Service Account JSON"
                  value={gdServiceAccountJson}
                  onChange={(e) => setGdServiceAccountJson(e.target.value)}
                  placeholder={
                    activeSummary?.secretStatus.hasServiceAccountJson
                      ? `Saved for ${activeSummary.secretStatus.serviceAccountEmail || 'service account'} — paste new JSON only to replace`
                      : '{"type":"service_account","client_email":"...","private_key":"-----BEGIN PRIVATE KEY-----..."}'
                  }
                  required={!activeSummary?.secretStatus.hasServiceAccountJson}
                />
                <div className={styles.actionRow} style={{ marginTop: 8 }}>
                  <input
                    ref={saFileRef}
                    type="file"
                    accept="application/json,.json"
                    className={styles.hiddenInput}
                    onChange={handleSaFileUpload}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => saFileRef.current?.click()}
                  >
                    Upload .json Key File
                  </Button>
                  {activeSummary?.secretStatus.hasServiceAccountJson && (
                    <span className={styles.vaultSecretHint}>
                      Saved Service Account: <strong className={styles.monoCell}>{activeSummary.secretStatus.serviceAccountEmail}</strong>
                    </span>
                  )}
                </div>
              </div>

              <div className={styles.actionRow}>
                <Button type="submit" disabled={busy}>
                  {t.vaultSaveBtn}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy || !activeSummary?.isConfigured}
                  onClick={() => void handleTestConnection()}
                >
                  {t.vaultTestBtn}
                </Button>
                {!activeSummary?.isActive && (
                  <Button
                    type="button"
                    disabled={busy || !activeSummary?.canActivate}
                    onClick={() => void handleActivate()}
                  >
                    {t.vaultActivateBtn}
                  </Button>
                )}
                {activeSummary?.isConfigured && !activeSummary.isActive && (
                  confirmClearProvider === 'google_drive' ? (
                    <Button type="button" variant="danger" disabled={busy} onClick={() => void handleClearCredentials()}>
                      {t.vaultClearConfirmBtn}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => setConfirmClearProvider('google_drive')}
                    >
                      {t.vaultClearBtn}
                    </Button>
                  )
                )}
              </div>
              {!activeSummary?.isActive && (
                <div className={styles.vaultSwitchNotice}>
                  {activeSummary?.canActivate ? t.vaultSwitchNotice : t.vaultTestRequiredHint}
                </div>
              )}
            </form>
          )}

          {selectedProvider === 'onedrive' && (
            <form className={styles.modalForm} onSubmit={(e) => void handleSave(e)}>
              <div className={styles.twoCol}>
                <TextField
                  id="vault-od-tenant"
                  label="Entra Tenant ID"
                  value={odTenantId}
                  onChange={(e) => setOdTenantId(e.target.value)}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  required
                />
                <TextField
                  id="vault-od-client"
                  label="Application (Client) ID"
                  value={odClientId}
                  onChange={(e) => setOdClientId(e.target.value)}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  required
                />
              </div>

              <div className={styles.twoCol}>
                <div>
                  <TextField
                    id="vault-od-secret"
                    type="password"
                    label="Client Secret"
                    value={odClientSecret}
                    onChange={(e) => setOdClientSecret(e.target.value)}
                    placeholder={
                      activeSummary?.secretStatus.hasClientSecret
                        ? activeSummary.secretStatus.clientSecretMasked || 'Saved (leave blank to keep)'
                        : 'Enter Entra Client Secret'
                    }
                    required={!activeSummary?.secretStatus.hasClientSecret}
                  />
                  {activeSummary?.secretStatus.hasClientSecret && (
                    <div className={styles.vaultSecretHint}>
                      Saved: <span className={styles.monoCell}>{activeSummary.secretStatus.clientSecretMasked}</span> (leave blank to keep)
                    </div>
                  )}
                </div>
                <TextField
                  id="vault-od-drive"
                  label="Drive ID (or leave blank & set Site ID)"
                  value={odDriveId}
                  onChange={(e) => setOdDriveId(e.target.value)}
                  placeholder="b!..."
                />
              </div>

              <div className={styles.twoCol}>
                <TextField
                  id="vault-od-site"
                  label="SharePoint Site ID (if Drive ID empty)"
                  value={odSiteId}
                  onChange={(e) => setOdSiteId(e.target.value)}
                  placeholder="contoso.sharepoint.com,..."
                />
                <TextField
                  id="vault-od-library"
                  label="Document Library Name"
                  value={odLibraryName}
                  onChange={(e) => setOdLibraryName(e.target.value)}
                  placeholder="Documents"
                />
              </div>

              <TextField
                id="vault-od-root"
                label="Optional Root Folder Path"
                value={odRootFolderPath}
                onChange={(e) => setOdRootFolderPath(e.target.value)}
                placeholder="SmartAttendanceVault"
              />

              <div className={styles.actionRow}>
                <Button type="submit" disabled={busy}>
                  {t.vaultSaveBtn}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy || !activeSummary?.isConfigured}
                  onClick={() => void handleTestConnection()}
                >
                  {t.vaultTestBtn}
                </Button>
                {!activeSummary?.isActive && (
                  <Button
                    type="button"
                    disabled={busy || !activeSummary?.canActivate}
                    onClick={() => void handleActivate()}
                  >
                    {t.vaultActivateBtn}
                  </Button>
                )}
                {activeSummary?.isConfigured && !activeSummary.isActive && (
                  confirmClearProvider === 'onedrive' ? (
                    <Button type="button" variant="danger" disabled={busy} onClick={() => void handleClearCredentials()}>
                      {t.vaultClearConfirmBtn}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => setConfirmClearProvider('onedrive')}
                    >
                      {t.vaultClearBtn}
                    </Button>
                  )
                )}
              </div>
              {!activeSummary?.isActive && (
                <div className={styles.vaultSwitchNotice}>
                  {activeSummary?.canActivate ? t.vaultSwitchNotice : t.vaultTestRequiredHint}
                </div>
              )}
            </form>
          )}
        </div>
      </Card>

      <Card title={t.vaultMigrationTitle} subtitle={t.vaultMigrationDesc}>
        <div className={styles.vaultStack}>
          {migration && (
            <div className={styles.vaultStatusGrid}>
              <div className={styles.vaultStatusItem}>
                <span className={styles.vaultStatusLabel}>Status</span>
                <span className={styles.vaultStatusValue}>{migration.status}</span>
              </div>
              <div className={styles.vaultStatusItem}>
                <span className={styles.vaultStatusLabel}>Target Provider</span>
                <span className={styles.vaultStatusValue}>{migration.targetProvider}</span>
              </div>
              <div className={styles.vaultStatusItem}>
                <span className={styles.vaultStatusLabel}>Copied / Verified</span>
                <span className={styles.vaultStatusValue}>
                  {migration.copiedFiles} / {migration.totalFiles} ({migration.verifiedFiles} verified)
                </span>
              </div>
              <div className={styles.vaultStatusItem}>
                <span className={styles.vaultStatusLabel}>Failed / Skipped</span>
                <span className={styles.vaultStatusValue}>
                  {migration.failedFiles} / {migration.skippedFiles}
                </span>
              </div>
            </div>
          )}
          <div className={styles.actionRow}>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void handleStartMigration()}
            >
              {t.vaultMigrationStartBtn}
            </Button>
          </div>
          {migration?.note && <div className={styles.moduleMeta}>{migration.note}</div>}
        </div>
      </Card>
    </div>
  );
}
