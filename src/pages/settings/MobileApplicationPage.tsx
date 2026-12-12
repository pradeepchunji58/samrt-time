import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  HardDrive,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Upload,
} from 'lucide-react';
import { api } from '../../api/client';
import { QrCodeMatrix } from '../../components/QrCodeMatrix';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Input';
import { Table, type Column } from '../../components/ui/Table';
import type { Lang } from '../../i18n/translations';
import type { Company, MobileReleaseRecordDTO, MobileReleasesResponseDTO, Principal } from '../../types/api';
import styles from '../Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  onNavigate?: (path: string) => void;
  onRefreshWorkspace?: () => void;
}

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso: string | undefined, lang: Lang): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(lang === 'ar' ? 'ar-SA' : 'en-US');
  } catch {
    return iso;
  }
}

function inferVersionFromFilename(fileName: string): string {
  const m = fileName.match(/(?:^|[-_v])(\d+\.\d+(?:\.\d+)?(?:\+\d+)?)(?=\.zip$|\.apk$|[-_+]|$)/i);
  return m?.[1] || '';
}

export function MobileApplicationPage({ lang, user, company, onNavigate, onRefreshWorkspace }: Props) {
  const isAr = lang === 'ar';
  const [data, setData] = useState<MobileReleasesResponseDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [openingVault, setOpeningVault] = useState(false);
  const [publicUrlInput, setPublicUrlInput] = useState('https://tdc-work.ai.studio');
  const [savingUrl, setSavingUrl] = useState(false);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [versionInput, setVersionInput] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [activatingId, setActivatingId] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.mobileReleases();
      setData(res);
      setPublicUrlInput(res.publicAppUrl || res.defaultPublicAppUrl || 'https://tdc-work.ai.studio');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Mobile Application settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (user.role !== 'SuperAdmin') {
    return (
      <Card title={isAr ? 'تطبيق الجوال' : 'Mobile Application'}>
        <div className={styles.errorBox}>
          {isAr
            ? 'هذه الصفحة متاحة لمشرف النظام العام (SuperAdmin) فقط.'
            : 'This settings page is restricted to SuperAdmin.'}
        </div>
      </Card>
    );
  }

  function pickFile(file: File | null) {
    setError(null);
    setNotice(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setError(
        isAr
          ? 'يرجى اختيار ملف بصيغة .zip يحتوي على ملف APK واحد فقط.'
          : 'Please select a .zip archive containing a single .apk file.',
      );
      return;
    }
    if (file.size === 0) {
      setError(isAr ? 'الملف المختار فارغ.' : 'Selected file is empty.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(
        isAr
          ? 'يتجاوز حجم الملف الحد الأقصى المسموح به (200 ميجابايت).'
          : 'Selected .zip file exceeds the maximum allowed size of 200 MB.',
      );
      return;
    }
    setSelectedFile(file);
    const inferred = inferVersionFromFilename(file.name);
    if (inferred) {
      setVersionInput(inferred);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0] || null;
    pickFile(file);
  }

  async function handleSavePublicUrl() {
    setError(null);
    setNotice(null);
    const trimmed = publicUrlInput.trim() || 'https://tdc-work.ai.studio';
    setSavingUrl(true);
    try {
      const res = await api.updateMobilePublicUrl(trimmed);
      setPublicUrlInput(res.publicAppUrl);
      setNotice(
        isAr
          ? `تم حفظ عنوان التطبيق العام: ${res.publicAppUrl}`
          : `Saved PUBLIC_APP_URL: ${res.publicAppUrl}`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update PUBLIC_APP_URL');
    } finally {
      setSavingUrl(false);
    }
  }

  async function handleUploadRelease() {
    if (!selectedFile) {
      setError(isAr ? 'يرجى اختيار ملف .zip أولاً.' : 'Please select a .zip file first.');
      return;
    }
    setError(null);
    setNotice(null);
    setUploading(true);
    setUploadProgress(0);
    try {
      const res = await api.uploadMobileRelease(selectedFile, versionInput, (pct) => setUploadProgress(pct));
      setSelectedFile(null);
      setVersionInput('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setNotice(
        isAr
          ? `تم رفع ونشر الإصدار v${res.release.version} عبر ${res.storage.providerLabel}.`
          : `Published release v${res.release.version} (${res.release.zipFileName}) to ${res.storage.providerLabel}.`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload mobile release');
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  }

  async function handleMakeCurrent(rel: MobileReleaseRecordDTO) {
    setError(null);
    setNotice(null);
    setActivatingId(rel.id);
    try {
      await api.makeCurrentMobileRelease(rel.id);
      setNotice(
        isAr
          ? `تم تعيين الإصدار v${rel.version} كإصدار حالي.`
          : `Release v${rel.version} is now marked as the current release.`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to switch current release');
    } finally {
      setActivatingId(null);
    }
  }

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore
    }
  }

  function handleTriggerDownload() {
    window.setTimeout(() => {
      void loadData();
    }, 1200);
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const resolvedBase = (data?.publicAppUrl || publicUrlInput || origin || 'https://tdc-work.ai.studio').replace(/\/+$/, '');
  const fullDownloadPageUrl = `${resolvedBase}/download`;
  const activePkg = data?.packageInfo ?? null;
  const externalConfigured = Boolean(data?.storage.externalProviderConfigured);

  return (
    <div className={styles.vaultStack}>
      {error && <div className={styles.errorBox}>{error}</div>}
      {notice && <div className={styles.successBox}>{notice}</div>}

      {/* Storage provider check + warning & fallback instructions */}
      {data && !externalConfigured && (
        <div className={styles.warningBannerBox} role="status" data-testid="mobile-storage-warning">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
              <strong>
                {isAr
                  ? 'تنبيه: لم يتم تهيئة مزود تخزين خارجي في خزينة المستندات (Document Vault)'
                  : 'Warning: No external Document Vault storage provider is configured'}
              </strong>
              <div>
                {isAr
                  ? 'الملفات المحفوظة على القرص المحلي قد تُفقد عند إعادة تشغيل الاستضافة أو إعادة النشر. قم بتفعيل Cloudflare R2 أو Google Drive أو OneDrive في خزينة المستندات، أو استخدم الخيار الاحتياطي: ضع ملف .zip في مجلد المشروع public/downloads ثم أعد النشر.'
                  : 'Files written to the app disk can be lost when hosting restarts or redeploys. Configure Cloudflare R2, Google Drive, or OneDrive in Document Vault, or use the fallback: place the APK-only .zip in the project folder public/downloads and publish again.'}
              </div>
              {data.fallbackRelease && (
                <div style={{ fontSize: 12 }}>
                  <strong>{isAr ? 'تم اكتشاف ملف احتياطي في public/downloads:' : 'Detected fallback in public/downloads:'}</strong>{' '}
                  <span className={styles.monoCell}>{data.fallbackRelease.zipFileName}</span> (v{data.fallbackRelease.version},{' '}
                  {formatBytes(data.fallbackRelease.sizeBytes)})
                </div>
              )}
              {onNavigate && (
                <div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={openingVault}
                    onClick={async () => {
                      if (company && !company.featureFlags?.documentVault && user.role === 'SuperAdmin') {
                        setOpeningVault(true);
                        try {
                          await api.systemToggleFeatureFlag(company.id, {
                            ...(company.featureFlags ?? {}),
                            documentVault: true,
                          });
                          onRefreshWorkspace?.();
                        } catch {
                          // DocumentVaultPage still renders with manual enable fallback
                        } finally {
                          setOpeningVault(false);
                        }
                      }
                      onNavigate('/settings/document-vault');
                    }}
                  >
                    <HardDrive size={14} aria-hidden="true" />
                    <span>{isAr ? 'فتح إعدادات خزينة المستندات' : 'Open Document Vault Settings'}</span>
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Server PUBLIC_APP_URL Setting */}
      <Card
        title={isAr ? 'إعدادات تطبيق الجوال والعنوان العام' : 'Mobile Application & Public Server URL'}
        subtitle={
          isAr
            ? 'العنوان الافتراضي المدمج في تطبيق الجوال هو https://tdc-work.ai.studio. حقول تسجيل الدخول في التطبيق هي: رمز الشركة، اسم المستخدم (أو الرقم الوظيفي)، وكلمة المرور.'
            : 'The mobile build bakes in PUBLIC_APP_URL (default https://tdc-work.ai.studio). Sign-in fields in the app are strictly Company code, Username (or Employee ID), and Password.'
        }
      >
        <div className={styles.urlReadonlyRow} style={{ alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 320px', minWidth: 0 }}>
            <TextField
              id="mobile-settings-public-url"
              type="url"
              label={isAr ? 'عنوان التطبيق العام (PUBLIC_APP_URL)' : 'PUBLIC_APP_URL'}
              value={publicUrlInput}
              disabled={savingUrl}
              onChange={(e) => setPublicUrlInput(e.target.value)}
              placeholder="https://tdc-work.ai.studio"
            />
          </div>
          <Button type="button" disabled={savingUrl} onClick={() => void handleSavePublicUrl()}>
            {savingUrl ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : isAr ? 'حفظ العنوان العام' : 'Save PUBLIC_APP_URL'}
          </Button>
          <Button type="button" variant="secondary" onClick={() => void loadData()} disabled={loading}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>{isAr ? 'تحديث' : 'Refresh'}</span>
          </Button>
        </div>

        <div className={styles.dbStatusRow} style={{ marginTop: 12 }}>
          <span className={styles.moduleMeta}>
            {isAr ? 'مزود تخزين الإصدارات النشط:' : 'Active release storage provider:'}
          </span>
          <span
            className={`${styles.vaultBadge} ${externalConfigured ? styles.vaultBadgeConnected : styles.vaultBadgeNeutral}`}
          >
            {data?.storage.providerLabel || 'Built-in storage'}
          </span>
        </div>
      </Card>

      {/* Upload Box */}
      <Card
        title={isAr ? 'رفع إصدار أندرويد جديد (.zip يحتوي على APK واحد)' : 'Upload Android Release (.zip with single .apk)'}
        subtitle={
          isAr
            ? 'الحد الأقصى 200 ميجابايت. يجب أن يحتوي الأرشيف على ملف .apk واحد فقط بدون ملفات README أو SHA256. يتم حفظ الحزمة عبر مزود خزينة المستندات وتعيينها كإصدار حالي.'
            : 'Maximum 200 MB. Archive must hold exactly one .apk file (no checksum, version, or README files inside). Stored in Document Vault and marked as current; keeps the previous 3 releases.'
        }
      >
        <div
          role="button"
          tabIndex={0}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          style={{
            border: `2px dashed ${dragOver ? 'var(--color-primary)' : 'var(--color-border-strong)'}`,
            borderRadius: 'var(--radius-md)',
            backgroundColor: dragOver ? 'var(--color-primary-soft)' : 'var(--color-surface-subtle)',
            padding: '24px 16px',
            textAlign: 'center',
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <Upload size={22} style={{ color: 'var(--color-primary)' }} aria-hidden="true" />
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            {selectedFile
              ? `${selectedFile.name} (${formatBytes(selectedFile.size)})`
              : isAr
                ? 'اسحب وأفلت ملف .zip هنا أو اضغط للاختيار'
                : 'Drag and drop a single-APK .zip here, or click to browse'}
          </div>
          <div className={styles.moduleMeta}>
            {isAr
              ? 'مثال: smart-attendance-android-v1.0.0.zip (الحد الأقصى 200 MB)'
              : 'Example: smart-attendance-android-v1.0.0.zip (max 200 MB)'}
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip"
            className={styles.hiddenInput}
            onChange={(e) => pickFile(e.target.files?.[0] || null)}
          />
        </div>

        <div className={styles.spacedTwoCol} style={{ alignItems: 'end', marginTop: 14 }}>
          <TextField
            id="mobile-release-version"
            label={isAr ? 'رقم الإصدار (يُقرأ من اسم الملف أو يُدخل يدوياً)' : 'Version (auto-read from filename or override)'}
            value={versionInput}
            onChange={(e) => setVersionInput(e.target.value)}
            placeholder="1.0.0"
            disabled={uploading}
          />
          <div className={styles.actionRow}>
            <Button
              type="button"
              disabled={!selectedFile || uploading}
              onClick={() => void handleUploadRelease()}
            >
              <Upload size={15} aria-hidden="true" />
              <span>
                {uploading
                  ? isAr
                    ? `جارٍ الرفع (${uploadProgress}%)...`
                    : `Uploading (${uploadProgress}%)...`
                  : isAr
                    ? 'رفع ونشر كإصدار حالي'
                    : 'Upload & Publish as Current'}
              </span>
            </Button>
            {selectedFile && !uploading && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setSelectedFile(null);
                  setVersionInput('');
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
              >
                {isAr ? 'مسح' : 'Clear'}
              </Button>
            )}
          </div>
        </div>
      </Card>

      {/* Current Release & Public /download Card */}
      <Card
        title={isAr ? 'الإصدار الحالي ورابط التحميل العام (/download)' : 'Current Release & Public Download (/download)'}
        action={
          <a
            href="/download"
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 13,
              fontWeight: 600,
              color: 'var(--color-primary)',
              textDecoration: 'none',
            }}
          >
            <span>{isAr ? 'فتح صفحة التحميل العامة' : 'Open /download'}</span>
            <ExternalLink size={14} aria-hidden="true" />
          </a>
        }
      >
        {activePkg ? (
          <div className={styles.mobileQrSection} style={{ marginTop: 0, paddingTop: 0, borderTop: 'none' }}>
            <QrCodeMatrix
              value={fullDownloadPageUrl}
              size={148}
              label={isAr ? 'رمز QR لتحميل تطبيق الأندرويد' : 'Android app download QR code'}
            />
            <div className={styles.mobileQrBody}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <span className={`${styles.vaultBadge} ${styles.vaultBadgeConnected}`}>
                  <CheckCircle2 size={13} style={{ marginInlineEnd: 5 }} aria-hidden="true" />
                  {isAr ? `الإصدار الحالي v${activePkg.version}` : `Current v${activePkg.version}`}
                </span>
                <span className={styles.monoCell}>{formatBytes(activePkg.sizeBytes)}</span>
                <span className={styles.moduleMeta}>
                  {isAr ? 'التحميلات:' : 'Downloads:'} <strong>{activePkg.downloadCount ?? 0}</strong>
                </span>
              </div>

              <div className={styles.moduleMeta}>
                <strong>{isAr ? 'ملف APK داخل الحزمة:' : 'APK inside ZIP:'}</strong>{' '}
                <span className={styles.monoCell}>{activePkg.apkFileName}</span>
              </div>
              <div className={styles.moduleMeta}>
                <strong>{isAr ? 'تاريخ الإصدار:' : 'Release date:'}</strong>{' '}
                {formatDateTime(activePkg.releaseDateUtc || activePkg.builtAtUtc, lang)}
              </div>
              <div className={styles.moduleMeta} style={{ wordBreak: 'break-all' }}>
                <strong>SHA-256:</strong> <span className={styles.monoCell}>{activePkg.sha256}</span>
              </div>
              {activePkg.storageKey && (
                <div className={styles.moduleMeta} style={{ wordBreak: 'break-all' }}>
                  <strong>{isAr ? 'مفتاح التخزين:' : 'Storage key:'}</strong>{' '}
                  <span className={styles.monoCell}>
                    {activePkg.storageProvider}: {activePkg.storageKey}
                  </span>
                </div>
              )}
              {activePkg.source === 'public_downloads' && (
                <div className={styles.moduleMeta}>
                  <strong>{isAr ? 'المصدر:' : 'Source:'}</strong>{' '}
                  <span className={styles.monoCell}>public/downloads/{activePkg.zipFileName}</span>
                </div>
              )}

              <div className={styles.actionRow} style={{ marginTop: 6 }}>
                <a
                  href={api.mobileDownloadUrl()}
                  download={activePkg.zipFileName}
                  onClick={handleTriggerDownload}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '7px 14px',
                    borderRadius: 'var(--radius-md)',
                    backgroundColor: 'var(--color-primary)',
                    color: 'var(--color-primary-contrast, #fff)',
                    fontSize: 13,
                    fontWeight: 600,
                    textDecoration: 'none',
                  }}
                >
                  <Download size={15} aria-hidden="true" />
                  <span>{isAr ? 'تحميل حزمة APK' : 'Download APK ZIP'}</span>
                </a>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => void copyText('pageUrl', fullDownloadPageUrl)}
                >
                  <Copy size={14} aria-hidden="true" />
                  <span>
                    {copiedKey === 'pageUrl'
                      ? isAr
                        ? 'تم النسخ'
                        : 'Copied'
                      : isAr
                        ? 'نسخ رابط /download'
                        : 'Copy /download URL'}
                  </span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => void copyText('sha', activePkg.sha256)}
                >
                  <Copy size={14} aria-hidden="true" />
                  <span>{copiedKey === 'sha' ? (isAr ? 'تم النسخ' : 'Copied') : 'Copy SHA-256'}</span>
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className={styles.moduleMeta}>
            <Smartphone size={15} style={{ verticalAlign: 'text-bottom', marginInlineEnd: 6 }} aria-hidden="true" />
            {isAr
              ? 'لا يوجد إصدار أندرويد منشور حالياً. ارفع ملف .zip أعلاه أو ضع الملف في public/downloads.'
              : 'No Android release is published yet. Upload a single-APK .zip above or place one in public/downloads.'}
          </div>
        )}
      </Card>

      {/* Retained Release History (Current + Previous 3) */}
      <Card
        title={isAr ? 'سجل الإصدارات المحتفظ بها (الحالي + آخر 3 إصدارات)' : 'Release History (Current + Previous 3)'}
      >
        <Table
          tableId="mobile-releases"
          userId={user.userId}
          rows={data?.releases ?? []}
          rowKey={(rel) => rel.id}
          emptyText={isAr ? 'لا توجد إصدارات مرفوعة بعد.' : 'No uploaded releases stored yet.'}
          columns={
            [
              {
                key: 'version',
                header: isAr ? 'الإصدار' : 'Version',
                sortType: 'text',
                filterType: 'text',
                sortValue: (rel) => rel.version,
                filterValue: (rel) => `${rel.version} ${rel.isCurrent ? 'Current' : ''}`,
                render: (rel) => (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                    <span className={styles.monoCell}>v{rel.version}</span>
                    {rel.isCurrent && (
                      <span className={`${styles.vaultBadge} ${styles.vaultBadgeConnected}`}>
                        {isAr ? 'الحالي' : 'Current'}
                      </span>
                    )}
                  </div>
                ),
              },
              {
                key: 'releasedAtUtc',
                header: isAr ? 'التاريخ' : 'Date',
                sortType: 'date',
                filterType: 'date',
                sortValue: (rel) => rel.releasedAtUtc || '',
                render: (rel) => formatDateTime(rel.releasedAtUtc, lang),
              },
              {
                key: 'sizeBytes',
                header: isAr ? 'الحجم' : 'Size',
                numeric: true,
                sortType: 'number',
                filterType: 'text',
                sortValue: (rel) => rel.sizeBytes,
                filterValue: (rel) => formatBytes(rel.sizeBytes),
                render: (rel) => <span className={styles.monoCell}>{formatBytes(rel.sizeBytes)}</span>,
              },
              {
                key: 'sha256',
                header: 'SHA-256',
                sortType: 'text',
                filterType: 'text',
                sortValue: (rel) => rel.sha256,
                filterValue: (rel) => rel.sha256,
                render: (rel) => (
                  <span className={styles.monoCell} title={rel.sha256}>
                    {rel.sha256.slice(0, 16)}…
                  </span>
                ),
              },
              {
                key: 'storageProvider',
                header: isAr ? 'التخزين' : 'Storage',
                sortType: 'text',
                filterType: 'select',
                sortValue: (rel) => rel.storageProvider,
                filterValue: (rel) => rel.storageProvider,
                searchValue: (rel) => `${rel.storageProvider} ${rel.storageKey}`,
                render: (rel) => (
                  <div>
                    <div style={{ fontSize: 12 }}>{rel.storageProvider}</div>
                    <div className={styles.monoCell} style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                      {rel.storageKey}
                    </div>
                  </div>
                ),
              },
              {
                key: 'downloadCount',
                header: isAr ? 'التحميلات' : 'Downloads',
                numeric: true,
                sortType: 'number',
                filterType: 'text',
                sortValue: (rel) => rel.downloadCount,
                filterValue: (rel) => String(rel.downloadCount),
                render: (rel) => <span className={styles.monoCell}>{rel.downloadCount}</span>,
              },
              {
                key: 'actions',
                header: isAr ? 'الإجراء' : 'Action',
                sortable: false,
                filterType: 'none',
                render: (rel) =>
                  rel.isCurrent ? (
                    <span className={styles.moduleMeta}>{isAr ? 'نشط' : 'Active'}</span>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={activatingId === rel.id}
                      onClick={() => void handleMakeCurrent(rel)}
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      <span>
                        {activatingId === rel.id
                          ? isAr
                            ? 'جارٍ التعيين...'
                            : 'Switching...'
                          : isAr
                            ? 'تعيين كحالي'
                            : 'Make current'}
                      </span>
                    </Button>
                  ),
              },
            ] satisfies Column<MobileReleaseRecordDTO>[]
          }
        />
      </Card>
    </div>
  );
}
