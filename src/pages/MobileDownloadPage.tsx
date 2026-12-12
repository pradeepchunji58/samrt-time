import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Copy, Download, ShieldCheck, Smartphone } from 'lucide-react';
import { api } from '../api/client';
import { ArabesqueBackground } from '../components/ArabesqueBackground';
import { CompanyLogo } from '../components/CompanyLogo';
import { QrCodeMatrix } from '../components/QrCodeMatrix';
import { ThemeSwitcher } from '../components/ThemeSwitcher';
import { Button } from '../components/ui/Button';
import type { Lang } from '../i18n/translations';
import type { MobileAppInfoDTO, PublicCompanyBrandingDTO, ThemeMode } from '../types/api';
import styles from './SetupOrLoginPage.module.css';

interface Props {
  lang: Lang;
  onToggleLang: () => void;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  isAuthenticated: boolean;
  onGoSignIn: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso: string | undefined, lang: Lang): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(lang === 'ar' ? 'ar-SA' : 'en-US');
  } catch {
    return iso;
  }
}

export function MobileDownloadPage({
  lang,
  onToggleLang,
  themeMode,
  onChangeTheme,
  isAuthenticated,
  onGoSignIn,
}: Props) {
  const isAr = lang === 'ar';
  const [info, setInfo] = useState<MobileAppInfoDTO | null>(null);
  const [branding, setBranding] = useState<PublicCompanyBrandingDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);

  const loadInfo = useCallback(async () => {
    try {
      const [appInfo, compBranding] = await Promise.all([
        api.mobileAppInfo(),
        api.publicCompanyBranding().catch(() => null),
      ]);
      setInfo(appInfo);
      if (compBranding) setBranding(compBranding);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Android release metadata');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const base = (info?.publicAppUrl || origin || 'https://tdc-work.ai.studio').replace(/\/+$/, '');
  const qrValue = `${base}/download`;
  const pkg = info?.packageInfo || null;
  const appTitle = branding?.appName || info?.appName || 'Smart Attendance';

  function handleDownloadStarted() {
    window.setTimeout(() => {
      void loadInfo();
    }, 1200);
  }

  async function handleCopySha() {
    if (!pkg?.sha256) return;
    try {
      await navigator.clipboard.writeText(pkg.sha256);
      setCopiedSha(true);
      setTimeout(() => setCopiedSha(false), 1800);
    } catch {
      // ignore
    }
  }

  return (
    <div className={styles.page}>
      <ArabesqueBackground />

      <div className={styles.utilityBar} style={{ maxWidth: 620 }}>
        <Button variant="secondary" size="sm" onClick={onGoSignIn}>
          <ArrowLeft size={14} aria-hidden="true" />
          <span>
            {isAuthenticated
              ? isAr
                ? 'العودة إلى مساحة العمل'
                : 'Back to Workspace'
              : isAr
                ? 'تسجيل الدخول'
                : 'Sign In'}
          </span>
        </Button>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <ThemeSwitcher lang={lang} value={themeMode} onChange={onChangeTheme} />
          <Button variant="secondary" size="sm" onClick={onToggleLang}>
            {isAr ? 'English' : 'العربية'}
          </Button>
        </div>
      </div>

      <main className={styles.panel} style={{ maxWidth: 620 }}>
        <div className={styles.topRow}>
          <div className={styles.brandBanner}>
            <CompanyLogo company={branding} size="md" />
            <div>
              <h1 className={styles.brandTitle}>{appTitle}</h1>
              <p className={styles.subtitle}>
                {isAr ? 'تنزيل تطبيق الأندرويد الرسمي' : 'Official Android App Download'}
              </p>
            </div>
          </div>
          {info?.packageReady && (
            <span
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 13,
                fontWeight: 700,
                padding: '4px 10px',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--color-primary-soft)',
                color: 'var(--color-primary)',
              }}
            >
              v{info.version}
            </span>
          )}
        </div>

        {loading && (
          <div className={styles.subtitle}>
            {isAr ? 'جارٍ تحميل معلومات الإصدار...' : 'Loading release details...'}
          </div>
        )}

        {error && <div className={styles.errorBox}>{error}</div>}

        {!loading && !error && !info?.packageReady && (
          <div
            style={{
              padding: 16,
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-border-strong)',
              backgroundColor: 'var(--color-surface-subtle)',
              fontSize: 13,
              color: 'var(--color-text-secondary)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, color: 'var(--color-text)' }}>
              <Smartphone size={16} aria-hidden="true" />
              <span>{isAr ? 'لا يوجد إصدار أندرويد منشور بعد' : 'No Android release published yet'}</span>
            </div>
            <div>
              {isAr
                ? 'اطلب من مشرف النظام (SuperAdmin) رفع حزمة الأندرويد من الإعدادات > تطبيق الجوال.'
                : 'Ask a SuperAdmin to upload the Android APK ZIP in Settings > Mobile Application.'}
            </div>
          </div>
        )}

        {!loading && info?.packageReady && pkg && (
          <>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 20,
                alignItems: 'center',
                padding: 16,
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-border)',
                backgroundColor: 'var(--color-surface-subtle)',
              }}
            >
              <QrCodeMatrix
                value={qrValue}
                size={140}
                label={isAr ? 'رمز QR لتطبيق الأندرويد' : 'Android download QR code'}
              />
              <div style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--color-success)' }}>
                  <CheckCircle2 size={16} aria-hidden="true" />
                  <span>{isAr ? `الإصدار الحالي v${pkg.version}` : `Latest Release v${pkg.version}`}</span>
                </div>
                <div>
                  <strong>{isAr ? 'ملف APK:' : 'APK File:'}</strong>{' '}
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{pkg.apkFileName}</span>
                </div>
                <div>
                  <strong>{isAr ? 'الحجم:' : 'Size:'}</strong>{' '}
                  <span style={{ fontFamily: 'var(--font-mono)' }}>{formatBytes(pkg.sizeBytes)}</span>
                </div>
                <div>
                  <strong>{isAr ? 'تاريخ الإصدار:' : 'Release Date:'}</strong>{' '}
                  {formatDate(pkg.releaseDateUtc || pkg.builtAtUtc, lang)}
                </div>
                <div>
                  <strong>{isAr ? 'مرات التحميل:' : 'Downloads:'}</strong>{' '}
                  <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }} data-testid="download-count">
                    {info.downloadCount ?? pkg.downloadCount ?? 0}
                  </span>
                </div>

                <div style={{ marginTop: 4 }}>
                  <a
                    href={api.mobileDownloadUrl()}
                    download={pkg.zipFileName}
                    onClick={handleDownloadStarted}
                    className={styles.mobileDownloadBtn}
                    style={{ padding: '10px 18px', fontSize: 14 }}
                  >
                    <Download size={16} aria-hidden="true" />
                    <span>{isAr ? `تحميل الأندرويد (v${pkg.version})` : `Download ZIP (v${pkg.version})`}</span>
                  </a>
                </div>
              </div>
            </div>

            <div
              style={{
                padding: 12,
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: 12,
                color: 'var(--color-text-secondary)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, color: 'var(--color-text)' }}>
                  <ShieldCheck size={14} aria-hidden="true" />
                  <span>SHA-256 Checksum</span>
                </span>
                <Button type="button" size="sm" variant="secondary" onClick={() => void handleCopySha()}>
                  <Copy size={12} aria-hidden="true" />
                  <span>{copiedSha ? (isAr ? 'تم النسخ' : 'Copied') : isAr ? 'نسخ' : 'Copy'}</span>
                </Button>
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>{pkg.sha256}</div>
              <div style={{ marginTop: 4 }}>
                {isAr
                  ? `متطلبات النظام: أندرويد ${info.minimumAndroidVersion}. فك ضغط الملف لتثبيت ${pkg.apkFileName} ثم سجّل الدخول برمز الشركة واسم المستخدم (أو الرقم الوظيفي) وكلمة المرور.`
                  : `Requires Android ${info.minimumAndroidVersion}. Extract the ZIP, install ${pkg.apkFileName}, and sign in with Company code, Username (or Employee ID), and Password.`}
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
