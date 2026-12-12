import { useEffect, useState, type FormEvent } from 'react';
import { Download, Smartphone } from 'lucide-react';
import { api } from '../api/client';
import { ActivationPortalPage } from '../components/ActivationPortalPage';
import { ArabesqueBackground } from '../components/ArabesqueBackground';
import { CompanyLogo } from '../components/CompanyLogo';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { QrCodeMatrix } from '../components/QrCodeMatrix';
import { ThemeSwitcher } from '../components/ThemeSwitcher';
import { Button } from '../components/ui/Button';
import { TextField } from '../components/ui/Input';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type { MobileAppInfoDTO, Principal, PublicCompanyBrandingDTO, ThemeMode } from '../types/api';
import { DEMO_CODE, getInitialLoginCompanyCode, saveLastRealCompanyCode } from '../utils/theme';
import styles from './SetupOrLoginPage.module.css';

interface Props {
  lang: Lang;
  onToggleLang: () => void;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  needsBootstrap: boolean;
  onAuthenticated: (user: Principal) => Promise<void> | void;
}

const DEMO_ACCOUNTS = [
  { key: 'employee', id: 'EMP-001', pass: 'DemoEmp@123' },
  { key: 'manager', id: 'MGR-001', pass: 'DemoMgr@123' },
  { key: 'projectAdmin', id: 'PJM-001', pass: 'DemoProj@123' },
  { key: 'admin', id: 'ADMIN', pass: 'DemoAdmin@123' },
] as const;

export function SetupOrLoginPage({
  lang,
  onToggleLang,
  themeMode,
  onChangeTheme,
  needsBootstrap,
  onAuthenticated,
}: Props) {
  const t = translations[lang];
  const [showLoginOverride, setShowLoginOverride] = useState(false);
  const [authTab, setAuthTab] = useState<'login' | 'activate'>('login');
  const [linkToken, setLinkToken] = useState('');
  const [initialCode, setInitialCode] = useState('');
  const [companyCode, setCompanyCode] = useState<string>(() => getInitialLoginCompanyCode());
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [branding, setBranding] = useState<PublicCompanyBrandingDTO | null>(null);
  const [mobileInfo, setMobileInfo] = useState<MobileAppInfoDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .mobileAppInfo()
      .then((info) => {
        if (active) setMobileInfo(info);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tok = params.get('token');
    const code = params.get('code');
    if (window.location.pathname === '/activate' || tok) {
      setAuthTab('activate');
      if (tok) setLinkToken(tok);
      if (code) setInitialCode(code);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const trimmed = companyCode.trim();
    const timer = window.setTimeout(() => {
      api
        .publicCompanyBranding(trimmed || undefined)
        .then((res) => {
          if (active) setBranding(res);
        })
        .catch(() => {
          if (active && trimmed) {
            setBranding(null);
          }
        });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [companyCode]);

  const inSetupMode = needsBootstrap && !showLoginOverride;
  const normalizedCode = companyCode.trim().toUpperCase();
  const showDemoHelper = !needsBootstrap && normalizedCode === DEMO_CODE;
  const appTitle = branding?.appName || t.appName;

  useEffect(() => {
    document.title = appTitle;
  }, [appTitle]);

  async function handleLoginSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const user = await api.login(identifier, password, companyCode);
      saveLastRealCompanyCode(companyCode);
      await onAuthenticated(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.invalidCredentialsFallback);
    } finally {
      setSubmitting(false);
    }
  }

  function demoRoleLabel(key: (typeof DEMO_ACCOUNTS)[number]['key']): string {
    switch (key) {
      case 'employee':
        return t.demoRoleEmployee;
      case 'manager':
        return t.demoRoleManager;
      case 'projectAdmin':
        return t.demoRoleProjectAdmin;
      case 'admin':
        return t.demoRoleAdmin;
    }
  }

  if (inSetupMode) {
    return (
      <div className={styles.page}>
        <ArabesqueBackground />
        <div className={styles.wizardContainer}>
          <div className={styles.wizardTopBar}>
            <div>
              <h1 className={styles.title}>{t.setupTitle}</h1>
              <p className={styles.subtitle}>{t.setupSubtitle}</p>
            </div>
            <div className={styles.topActions}>
              <ThemeSwitcher lang={lang} value={themeMode} onChange={onChangeTheme} />
              <Button variant="secondary" size="sm" onClick={() => setShowLoginOverride(true)}>
                {t.switchToLogin}
              </Button>
              <Button variant="secondary" size="sm" onClick={onToggleLang}>
                {t.languageLabel}
              </Button>
            </div>
          </div>

          {error && <div className={styles.errorBox}>{error}</div>}

          <OnboardingWizard
            mode="first-run"
            lang={lang}
            onCompleted={async ({ user }) => {
              if (user) {
                try {
                  setError(null);
                  await onAuthenticated(user);
                } catch (err) {
                  setError(err instanceof Error ? err.message : t.invalidCredentialsFallback);
                }
              }
            }}
          />
        </div>
      </div>
    );
  }

  if (authTab === 'activate') {
    return (
      <div className={styles.page}>
        <ArabesqueBackground />
        <div className={styles.wizardContainer}>
          <div className={styles.wizardTopBar}>
            <div className={styles.brandBanner}>
              <CompanyLogo company={branding} size="sm" />
              <span className={styles.brandTitle}>{appTitle}</span>
            </div>
            <div className={styles.topActions}>
              <ThemeSwitcher lang={lang} value={themeMode} onChange={onChangeTheme} />
              <Button variant="secondary" size="sm" onClick={onToggleLang}>
                {t.languageLabel}
              </Button>
            </div>
          </div>
          <ActivationPortalPage
            lang={lang}
            initialLinkToken={linkToken}
            initialCode={initialCode}
            onBackToLogin={() => setAuthTab('login')}
          />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <ArabesqueBackground />

      <div className={styles.utilityBar}>
        <ThemeSwitcher lang={lang} value={themeMode} onChange={onChangeTheme} />
        <Button variant="secondary" size="sm" onClick={onToggleLang}>
          {t.languageLabel}
        </Button>
      </div>

      <div className={styles.panel}>
        <div className={styles.topRow}>
          <div className={styles.brandBanner}>
            <CompanyLogo company={branding} size="md" />
            <h1 className={styles.brandTitle}>{appTitle}</h1>
          </div>
        </div>

        <Tabs
          value={authTab}
          onChange={(v) => setAuthTab(v)}
          options={[
            { value: 'login', label: t.signInTab },
            { value: 'activate', label: t.activateAccountTab },
          ]}
        />

        {error && <div className={styles.errorBox}>{error}</div>}

        <form className={styles.form} onSubmit={handleLoginSubmit}>
          <TextField
            id="auth-company-code"
            label={t.companyCodeLabel}
            value={companyCode}
            onChange={(e) => setCompanyCode(e.target.value.toUpperCase())}
            placeholder={t.companyCodePlaceholder}
            autoComplete="organization"
            required
          />
          <TextField
            id="auth-identifier"
            label={t.signInIdentifier}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            placeholder={t.signInIdentifierPlaceholder}
            autoComplete="username"
            required
          />
          <TextField
            id="auth-password"
            type="password"
            label={t.password}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />

          <Button type="submit" disabled={submitting}>
            {t.signIn}
          </Button>

          {showDemoHelper && (
            <div className={styles.demoBox}>
              <div className={styles.demoHeader}>
                <span>{t.demoAccountsTitle}</span>
              </div>
              <p className={styles.demoHint}>{t.demoAccountsHint}</p>
              <div className={styles.demoGrid}>
                {DEMO_ACCOUNTS.map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    className={styles.demoRoleBtn}
                    onClick={() => {
                      setCompanyCode(DEMO_CODE);
                      setIdentifier(acc.id);
                      setPassword(acc.pass);
                    }}
                  >
                    <span className={styles.demoRoleTitle}>{demoRoleLabel(acc.key)}</span>
                    <span className={styles.demoRoleCreds}>
                      {acc.id} / {acc.pass}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {needsBootstrap && (
            <Button type="button" variant="secondary" size="sm" onClick={() => setShowLoginOverride(false)}>
              {t.switchToSetup}
            </Button>
          )}
        </form>
      </div>

      {mobileInfo?.packageReady && (
        <section className={styles.mobileDownloadCard} aria-label="Download Android App">
          <div className={styles.mobileDownloadHeader}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Smartphone size={16} aria-hidden="true" />
              <span>{lang === 'ar' ? 'تحميل تطبيق الأندرويد' : 'Download Android App'}</span>
            </span>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--color-text-muted)' }}>
              v{mobileInfo.version}
            </span>
          </div>
          <div className={styles.mobileDownloadBody}>
            <QrCodeMatrix
              value={`${(mobileInfo.publicAppUrl || (typeof window !== 'undefined' ? window.location.origin : 'https://tdc-work.ai.studio')).replace(/\/+$/, '')}/download`}
              size={104}
              label="Android App Download QR"
            />
            <div className={styles.mobileDownloadMeta}>
              <div>
                {lang === 'ar'
                  ? `أندرويد ${mobileInfo.minimumAndroidVersion} · ${(mobileInfo.packageInfo?.sizeBytes ? (mobileInfo.packageInfo.sizeBytes / (1024 * 1024)).toFixed(2) : '0')} MB`
                  : `Android ${mobileInfo.minimumAndroidVersion} · ${mobileInfo.packageInfo?.sizeBytes ? `${(mobileInfo.packageInfo.sizeBytes / (1024 * 1024)).toFixed(2)} MB` : '—'}`}
              </div>
              {mobileInfo.packageInfo?.releaseDateUtc && (
                <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                  {lang === 'ar' ? 'التاريخ:' : 'Released:'}{' '}
                  {new Date(mobileInfo.packageInfo.releaseDateUtc).toLocaleDateString(lang === 'ar' ? 'ar-SA' : 'en-US')}
                  {' · '}
                  {lang === 'ar' ? 'التحميلات:' : 'Downloads:'} {mobileInfo.downloadCount ?? mobileInfo.packageInfo.downloadCount ?? 0}
                </div>
              )}
              {mobileInfo.packageInfo?.sha256 && (
                <div
                  style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--color-text-muted)' }}
                  title={mobileInfo.packageInfo.sha256}
                >
                  SHA-256: {mobileInfo.packageInfo.sha256.slice(0, 16)}…
                </div>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginTop: 2 }}>
                <a
                  href={api.mobileDownloadUrl()}
                  download={mobileInfo.packageInfo?.zipFileName || `smart-attendance-android-v${mobileInfo.version}.zip`}
                  onClick={() => {
                    window.setTimeout(() => {
                      void api
                        .mobileAppInfo()
                        .then((fresh) => setMobileInfo(fresh))
                        .catch(() => undefined);
                    }, 1200);
                  }}
                  className={styles.mobileDownloadBtn}
                >
                  <Download size={14} aria-hidden="true" />
                  <span>{lang === 'ar' ? 'تحميل ZIP' : 'Download ZIP'}</span>
                </a>
                <a
                  href="/download"
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--color-primary)',
                    textDecoration: 'none',
                  }}
                >
                  {lang === 'ar' ? 'صفحة التحميل' : 'Details (/download)'}
                </a>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
