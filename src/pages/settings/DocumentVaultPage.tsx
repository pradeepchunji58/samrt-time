import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api } from '../../api/client';
import { appPublicUrl, getBasePath } from '../../config/runtime';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { TextAreaField, TextField } from '../../components/ui/Input';
import { translations, type Lang } from '../../i18n/translations';
import type {
  Company,
  DocumentVaultOverviewDTO,
  GoogleDriveAccessMode,
  GoogleDriveAuthMode,
  GoogleDriveSharingInfoDTO,
  Principal,
  VaultMigrationJobDTO,
  VaultProvider,
  VaultProviderSummaryDTO,
} from '../../types/api';
import {
  clearInMemoryGoogleToken,
  getInMemoryGoogleToken,
  requestGoogleDriveConsent,
} from '../../utils/googleDriveAuth';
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
    descEn: 'Personal Google Drive via OAuth 2.0 (root folder & sync) or Shared Drive via Service Account.',
    descAr: 'حساب Google Drive الشخصي عبر OAuth 2.0 (مجلد رئيسي ومزامنة) أو Shared Drive عبر حساب خدمة.',
  },
  {
    id: 'onedrive',
    titleEn: 'Microsoft OneDrive',
    titleAr: 'Microsoft OneDrive',
    descEn: 'Microsoft 365 organization drive / SharePoint library via Entra ID.',
    descAr: 'حساب مؤسسة Microsoft 365 / مكتبة SharePoint عبر Entra ID.',
  },
];

function GoogleLogoSvg() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
      />
    </svg>
  );
}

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
  const [enablingFlag, setEnablingFlag] = useState(false);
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

  // Google Drive shared & Personal OAuth fields (E6b)
  const [gdAuthMode, setGdAuthMode] = useState<GoogleDriveAuthMode>('oauth_personal');
  const [gdAccessMode, setGdAccessMode] = useState<GoogleDriveAccessMode>('app_files_only');
  const [gdPendingModeSwitch, setGdPendingModeSwitch] = useState<GoogleDriveAccessMode | null>(null);
  const [gdRootFolderId, setGdRootFolderId] = useState('');
  const [gdSyncIntervalMinutes, setGdSyncIntervalMinutes] = useState('30');
  const [gdAutoSyncEnabled, setGdAutoSyncEnabled] = useState(true);
  const [gdSharing, setGdSharing] = useState<GoogleDriveSharingInfoDTO | null>(null);
  const [gdLoadingSharing, setGdLoadingSharing] = useState(false);

  // Google Drive Service Account fields
  const [gdSharedDriveId, setGdSharedDriveId] = useState('');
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
    const savedAuthMode: GoogleDriveAuthMode =
      gd?.config?.authMode === 'service_account' ? 'service_account' : 'oauth_personal';
    const savedAccessMode: GoogleDriveAccessMode =
      gd?.config?.accessMode === 'full_folder_access' ? 'full_folder_access' : 'app_files_only';
    setGdAuthMode(savedAuthMode);
    setGdAccessMode(savedAccessMode);
    setGdPendingModeSwitch(null);
    setGdSharedDriveId(String(gd?.config?.sharedDriveId || ''));
    setGdRootFolderId(String(gd?.config?.rootFolderId || ''));
    setGdSyncIntervalMinutes(String(gd?.config?.syncIntervalMinutes ?? 30));
    setGdAutoSyncEnabled(gd?.config?.autoSyncEnabled !== false);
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

  const loadSharingInfo = useCallback(async (ov: DocumentVaultOverviewDTO | null) => {
    const gd = ov?.providers.find((p) => p.provider === 'google_drive');
    if (!gd || gd.config?.authMode !== 'oauth_personal' || !gd.config?.rootFolderId) {
      setGdSharing(null);
      return;
    }
    setGdLoadingSharing(true);
    try {
      const memToken = getInMemoryGoogleToken()?.accessToken;
      const info = await api.getGoogleDriveSharing(company.id, memToken);
      setGdSharing(info);
    } catch {
      setGdSharing(null);
    } finally {
      setGdLoadingSharing(false);
    }
  }, [company.id]);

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
      await loadSharingInfo(ov);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Document Vault settings');
    } finally {
      setLoading(false);
    }
  }, [company.id, flagEnabled, isAuthorizedRole, loadSharingInfo, syncFormsFromOverview]);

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

  async function handleEnableVaultFlag() {
    setEnablingFlag(true);
    setError(null);
    try {
      await api.systemToggleFeatureFlag(company.id, {
        ...(company.featureFlags ?? {}),
        documentVault: true,
      });
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to enable Document Vault');
    } finally {
      setEnablingFlag(false);
    }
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
          {error && <div className={styles.errorBox}>{error}</div>}
          <p className={styles.moduleMeta}>{t.vaultFlagDisabledBody}</p>
          {user.role === 'SuperAdmin' && (
            <div>
              <Button type="button" disabled={enablingFlag} onClick={() => void handleEnableVaultFlag()}>
                {enablingFlag
                  ? lang === 'ar'
                    ? 'جارٍ التفعيل...'
                    : 'Enabling...'
                  : lang === 'ar'
                    ? 'تفعيل خزنة المستندات لهذه الشركة'
                    : 'Enable Document Vault'}
              </Button>
            </div>
          )}
        </div>
      </Card>
    );
  }

  const activeSummary: VaultProviderSummaryDTO | undefined = overview?.providers.find(
    (p) => p.provider === selectedProvider,
  );
  const gdSummary = overview?.providers.find((p) => p.provider === 'google_drive');
  const gdSavedAccessMode: GoogleDriveAccessMode =
    gdSummary?.config?.accessMode === 'full_folder_access' ? 'full_folder_access' : 'app_files_only';
  const gdConnectedEmail = String(gdSharing?.connectedEmail || gdSummary?.secretStatus.oauthEmail || gdSummary?.config?.connectedEmail || '');
  const gdFolderName = String(gdSharing?.rootFolderName || gdSummary?.config?.rootFolderName || '');
  const gdFolderUrl =
    gdSharing?.folderUrl ||
    (gdRootFolderId.trim() ? `https://drive.google.com/drive/folders/${encodeURIComponent(gdRootFolderId.trim())}` : '');
  const gdRequiresReconnect = Boolean(gdSummary?.secretStatus.requiresReconnect || gdSummary?.config?.requiresReconnect);
  const gdHasSavedOauth = Boolean(gdSummary?.secretStatus.hasOauthToken && gdSummary?.config?.authMode === 'oauth_personal');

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
      if (gdAuthMode === 'oauth_personal') {
        return {
          authMode: 'oauth_personal',
          accessMode: gdAccessMode,
          rootFolderId: gdRootFolderId.trim(),
          syncIntervalMinutes: Number(gdSyncIntervalMinutes) || 30,
          autoSyncEnabled: gdAutoSyncEnabled,
        };
      }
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
      await loadSharingInfo(res.overview);
      setNotice(
        selectedProvider === 'google_drive' && gdAuthMode === 'oauth_personal'
          ? 'Folder & sync settings saved. Connect with Google if consent is needed, or run Test Connection.'
          : lang === 'ar'
            ? 'تم حفظ بيانات المزود بنجاح. يرجى إجراء اختبار الاتصال قبل التفعيل.'
            : 'Credentials saved securely. Run Test Connection before activating this provider.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save provider credentials');
    } finally {
      setBusy(false);
    }
  }

  async function handleSelectAccessMode(nextMode: GoogleDriveAccessMode) {
    if (nextMode === gdAccessMode) return;
    // If an active/saved Personal OAuth connection exists, confirm switching because it invalidates current OAuth consent
    if (gdHasSavedOauth || (gdSummary?.config?.authMode === 'oauth_personal' && gdSavedAccessMode !== nextMode)) {
      setGdPendingModeSwitch(nextMode);
      return;
    }
    setGdAccessMode(nextMode);
  }

  async function handleConfirmSwitchAccessMode() {
    if (!gdPendingModeSwitch) return;
    const targetMode = gdPendingModeSwitch;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      clearInMemoryGoogleToken();
      const res = await api.switchGoogleDriveAccessMode(
        company.id,
        targetMode,
        gdRootFolderId.trim() || undefined,
      );
      setOverview(res.overview);
      setMigration(res.overview.migration ?? null);
      syncFormsFromOverview(res.overview);
      setGdPendingModeSwitch(null);
      setGdSharing(null);
      setNotice(
        targetMode === 'full_folder_access'
          ? 'Switched to Full access to the chosen folder. Click "Reconnect with Google" to grant the updated consent.'
          : 'Switched to App files only. Click "Reconnect with Google" to grant updated drive.file consent.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch Google Drive access mode');
    } finally {
      setBusy(false);
    }
  }

  async function handleConnectWithGoogle() {
    const folderId = gdRootFolderId.trim();
    if (!folderId) {
      setError('Enter the Google Drive Root Folder ID before connecting your Google account.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const consent = await requestGoogleDriveConsent(gdAccessMode);
      const res = await api.connectPersonalGoogleDrive(company.id, {
        accessToken: consent.accessToken,
        accessMode: gdAccessMode,
        rootFolderId: folderId,
        grantedScope: consent.grantedScope,
        connectedEmail: consent.email,
        syncIntervalMinutes: Number(gdSyncIntervalMinutes) || 30,
        autoSyncEnabled: gdAutoSyncEnabled,
      });
      setOverview(res.overview);
      setMigration(res.overview.migration ?? null);
      setGdSharing(res.sharing);
      syncFormsFromOverview(res.overview);
      setNotice(
        `Connected Personal Google Drive (${gdAccessMode === 'full_folder_access' ? 'Full access to chosen folder' : 'App files only'}) as ${res.sharing.connectedEmail || consent.email || 'Google user'}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive authorization failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncFolderNow() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const memToken = getInMemoryGoogleToken()?.accessToken;
      const res = await api.syncGoogleDriveFolder(company.id, memToken);
      setOverview(res.overview);
      setMigration(res.overview.migration ?? null);
      syncFormsFromOverview(res.overview);
      setNotice(
        `Folder synced: scanned ${res.scannedCount} file(s), ${res.unassignedCount} unassigned file(s) ready under Documents > Unassigned files.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive folder sync failed');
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
      if (selectedProvider === 'google_drive' && gdAuthMode === 'oauth_personal') {
        await loadSharingInfo(res.overview);
      }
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
      if (selectedProvider === 'google_drive') {
        clearInMemoryGoogleToken();
        setGdSharing(null);
      }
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
              <div>
                <div className={styles.sectionHeading} style={{ marginBottom: 8 }}>
                  Google Drive Connection Type
                </div>
                <div className={styles.driveModeSwitchRow}>
                  <Button
                    type="button"
                    size="sm"
                    variant={gdAuthMode === 'oauth_personal' ? 'primary' : 'secondary'}
                    onClick={() => {
                      setGdAuthMode('oauth_personal');
                      setGdPendingModeSwitch(null);
                    }}
                  >
                    Personal Google Drive (OAuth)
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={gdAuthMode === 'service_account' ? 'primary' : 'secondary'}
                    onClick={() => {
                      setGdAuthMode('service_account');
                      setGdPendingModeSwitch(null);
                    }}
                  >
                    Shared Drive (Service Account JSON)
                  </Button>
                </div>
              </div>

              {gdAuthMode === 'oauth_personal' ? (
                <>
                  <div>
                    <div className={styles.sectionHeading} style={{ marginBottom: 8 }}>
                      Access mode
                    </div>
                    <div className={styles.driveOptionList}>
                      <label
                        className={`${styles.driveOptionCard} ${gdAccessMode === 'app_files_only' ? styles.driveOptionCardActive : ''}`}
                      >
                        <input
                          type="radio"
                          name="gd-access-mode"
                          value="app_files_only"
                          checked={gdAccessMode === 'app_files_only'}
                          onChange={() => void handleSelectAccessMode('app_files_only')}
                        />
                        <div>
                          <div className={styles.driveOptionTitle}>App files only (default)</div>
                          <div className={styles.driveOptionDesc}>
                            Requests only the <span className={styles.monoCell}>drive.file</span> permission. The app
                            can access only files created or uploaded by the app itself.
                          </div>
                        </div>
                      </label>

                      <label
                        className={`${styles.driveOptionCard} ${gdAccessMode === 'full_folder_access' ? styles.driveOptionCardActive : ''}`}
                      >
                        <input
                          type="radio"
                          name="gd-access-mode"
                          value="full_folder_access"
                          checked={gdAccessMode === 'full_folder_access'}
                          onChange={() => void handleSelectAccessMode('full_folder_access')}
                        />
                        <div>
                          <div className={styles.driveOptionTitle}>Full access to the chosen folder</div>
                          <div className={styles.driveOptionDesc}>
                            Requests <span className={styles.monoCell}>https://www.googleapis.com/auth/drive</span> so
                            files added directly into the folder in Drive can be discovered and assigned to employees.
                          </div>
                        </div>
                      </label>
                    </div>
                  </div>

                  {(gdAccessMode === 'full_folder_access' || gdPendingModeSwitch === 'full_folder_access') && (
                    <div className={styles.driveWarningBox} data-testid="gd-full-access-warning">
                      <strong>Security notice for Full access mode:</strong> Google only issues folder sync access
                      under a permission scope that technically allows seeing and changing everything in that Google
                      account&apos;s Drive. Although this website checks every item&apos;s parent folder and refuses to
                      list or change anything outside the chosen root folder, we strongly recommend connecting a
                      dedicated Google account that holds only this company&apos;s files.
                    </div>
                  )}

                  {gdPendingModeSwitch && (
                    <div className={styles.vaultSwitchNotice} data-testid="gd-mode-switch-confirm">
                      <div style={{ marginBottom: 8 }}>
                        Switching access mode to{' '}
                        <strong>
                          {gdPendingModeSwitch === 'full_folder_access'
                            ? 'Full access to the chosen folder'
                            : 'App files only'}
                        </strong>{' '}
                        clears your current Google token, writes an audit entry, and requires reconnecting with Google to
                        grant the new consent.
                      </div>
                      <div className={styles.actionRow}>
                        <Button
                          type="button"
                          size="sm"
                          disabled={busy}
                          onClick={() => void handleConfirmSwitchAccessMode()}
                        >
                          Confirm Switch &amp; Require Reconnect
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => setGdPendingModeSwitch(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}

                  <div className={styles.twoCol}>
                    <TextField
                      id="vault-gd-oauth-folder-id"
                      label="Chosen Root Folder ID"
                      value={gdRootFolderId}
                      onChange={(e) => setGdRootFolderId(e.target.value)}
                      placeholder="1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs"
                      required
                    />
                    <TextField
                      id="vault-gd-sync-interval"
                      type="number"
                      min={1}
                      max={1440}
                      label="Auto-Sync Interval (minutes)"
                      value={gdSyncIntervalMinutes}
                      onChange={(e) => setGdSyncIntervalMinutes(e.target.value)}
                      placeholder="30"
                    />
                  </div>

                  <label className={styles.checkboxRow}>
                    <input
                      type="checkbox"
                      checked={gdAutoSyncEnabled}
                      onChange={(e) => setGdAutoSyncEnabled(e.target.checked)}
                    />
                    <span>
                      Automatically scan the chosen folder on schedule (every {gdSyncIntervalMinutes || '30'} minutes)
                      for hand-added files
                    </span>
                  </label>

                  {gdRequiresReconnect && (
                    <div className={styles.vaultSwitchNotice} data-testid="gd-reconnect-required">
                      <strong>Reconnect required:</strong> Authorize with Google so the website receives a valid token
                      for the selected access mode before syncing or activating Google Drive.
                    </div>
                  )}

                  <div className={styles.driveSharingBox}>
                    <div className={styles.vaultProviderTop}>
                      <span className={styles.sectionHeading}>Connection, Sync &amp; Folder Sharing</span>
                      {gdConnectedEmail ? (
                        <span className={`${styles.vaultBadge} ${gdRequiresReconnect ? styles.vaultBadgeError : styles.vaultBadgeConnected}`}>
                          {gdRequiresReconnect ? `Reconnect needed (${gdConnectedEmail})` : `Connected: ${gdConnectedEmail}`}
                        </span>
                      ) : (
                        <span className={`${styles.vaultBadge} ${styles.vaultBadgeNeutral}`}>Not connected</span>
                      )}
                    </div>

                    <div className={styles.moduleMeta} data-testid="gd-oauth-callback-info">
                      <strong>Google OAuth Callback / App Address (BASE_PATH {getBasePath()}):</strong>{' '}
                      <span className={styles.monoCell} style={{ wordBreak: 'break-all' }}>
                        {appPublicUrl('/settings/document-vault')}
                      </span>
                    </div>

                    <div className={styles.actionRow}>
                      <button
                        type="button"
                        className={styles.googleSignInBtn}
                        disabled={busy}
                        onClick={() => void handleConnectWithGoogle()}
                      >
                        <GoogleLogoSvg />
                        <span>
                          {gdHasSavedOauth || gdRequiresReconnect ? 'Reconnect with Google' : 'Connect with Google'}
                        </span>
                      </button>

                      {gdFolderUrl && (
                        <a
                          href={gdFolderUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={styles.vaultScopeTag}
                          style={{ textDecoration: 'none', height: 36 }}
                        >
                          Open {gdFolderName ? `"${gdFolderName}"` : 'folder'} in Google Drive ↗
                        </a>
                      )}

                      <Button
                        type="button"
                        variant="secondary"
                        disabled={busy || !gdRootFolderId.trim() || gdRequiresReconnect || !gdHasSavedOauth}
                        onClick={() => void handleSyncFolderNow()}
                      >
                        Sync now
                      </Button>
                    </div>

                    {gdSummary?.config?.lastSyncedAtUtc && (
                      <div className={styles.moduleMeta}>
                        Last folder sync: {formatDateTime(String(gdSummary.config.lastSyncedAtUtc), lang)} ·{' '}
                        {String(gdSummary.config.lastSyncFilesFound ?? 0)} file(s) scanned ·{' '}
                        {String(gdSummary.config.lastSyncUnassignedCount ?? 0)} unassigned
                      </div>
                    )}

                    <div className={styles.moduleMeta}>
                      You can share this folder from Google Drive with your colleagues&apos; Google accounts (as{' '}
                      <strong>Editor</strong>) so they can drop files there directly. Anyone who opens the folder in
                      Google Drive bypasses this website&apos;s role checks, so keep that collaborator list short.
                    </div>

                    {gdLoadingSharing ? (
                      <div className={styles.moduleMeta}>Loading folder collaborators from Google Drive...</div>
                    ) : gdSharing && gdSharing.permissionsReadable ? (
                      <div className={styles.driveCollaboratorList}>
                        <div style={{ fontSize: 12, fontWeight: 600 }}>
                          Shared with ({gdSharing.collaborators.length})
                        </div>
                        {gdSharing.collaborators.length === 0 ? (
                          <div className={styles.moduleMeta}>No external collaborators listed on this folder.</div>
                        ) : (
                          gdSharing.collaborators.map((c) => (
                            <div key={c.id} className={styles.driveCollaboratorRow}>
                              <div>
                                <strong>{c.displayName || c.emailAddress || c.type}</strong>
                                {c.emailAddress && c.displayName && (
                                  <span className={styles.moduleMeta}> · {c.emailAddress}</span>
                                )}
                              </div>
                              <span className={styles.vaultBadgeNeutral}>{c.role}</span>
                            </div>
                          ))
                        )}
                      </div>
                    ) : gdSharing?.permissionsNote ? (
                      <div className={styles.moduleMeta}>{gdSharing.permissionsNote}</div>
                    ) : null}
                  </div>
                </>
              ) : (
                <>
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
                          Saved Service Account:{' '}
                          <strong className={styles.monoCell}>{activeSummary.secretStatus.serviceAccountEmail}</strong>
                        </span>
                      )}
                    </div>
                  </div>
                </>
              )}

              <div className={styles.actionRow}>
                <Button type="submit" disabled={busy}>
                  {gdAuthMode === 'oauth_personal' ? 'Save Folder & Sync Settings' : t.vaultSaveBtn}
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
                {(activeSummary?.isConfigured || gdSummary?.config?.authMode === 'oauth_personal') &&
                  !activeSummary?.isActive && (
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
