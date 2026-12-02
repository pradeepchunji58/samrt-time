import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { ActivationPortalPage } from '../components/ActivationPortalPage';
import { CompanyLogo } from '../components/CompanyLogo';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { Button } from '../components/ui/Button';
import { TextField } from '../components/ui/Input';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type { Principal, PublicCompanyBrandingDTO } from '../types/api';
import styles from './SetupOrLoginPage.module.css';

interface Props {
  lang: Lang;
  onToggleLang: () => void;
  needsBootstrap: boolean;
  onAuthenticated: (user: Principal) => Promise<void> | void;
  onEnterDirectWorkspace?: () => Promise<void>;
}

export function SetupOrLoginPage({ lang, onToggleLang, needsBootstrap, onAuthenticated, onEnterDirectWorkspace }: Props) {
  const t = translations[lang];
  const [showLoginOverride, setShowLoginOverride] = useState(false);
  const [authTab, setAuthTab] = useState<'login' | 'activate'>('login');
  const [linkToken, setLinkToken] = useState('');
  const [initialCode, setInitialCode] = useState('');
  const [companyCode, setCompanyCode] = useState('arabian-desert-ops');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [branding, setBranding] = useState<PublicCompanyBrandingDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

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
    const timer = window.setTimeout(() => {
      api
        .publicCompanyBranding(companyCode.trim() || undefined)
        .then((res) => {
          if (active) setBranding(res);
        })
        .catch(() => {
          if (active && companyCode.trim()) {
            // Keep existing fallback or clear unknown slug cleanly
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

  async function handleLoginSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const user = await api.login(identifier, password, companyCode);
      await onAuthenticated(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  }

  if (inSetupMode) {
    return (
      <div className={styles.page}>
        <div className={styles.wizardContainer}>
          <div className={styles.wizardTopBar}>
            <div>
              <h1 className={styles.title}>{t.setupTitle}</h1>
              <p className={styles.subtitle}>{t.setupSubtitle}</p>
            </div>
            <div className={styles.topActions}>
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
                  setError(err instanceof Error ? err.message : 'Authentication failed');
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
        <div className={styles.wizardContainer}>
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

  const brandName =
    lang === 'ar' && branding?.nameAr ? branding.nameAr : branding?.name || t.appName;

  return (
    <div className={styles.page}>
      <div className={styles.panel}>
        <div className={styles.topRow}>
          <div className={styles.brandBanner}>
            <CompanyLogo company={branding} size="md" />
            <div style={{ minWidth: 0 }}>
              <div className={styles.brandTitle}>{brandName}</div>
              <div className={styles.brandSub}>
                {branding?.registrationNumber
                  ? `${t.signInTitle} · ${branding.registrationNumber}`
                  : t.signInTitle}
              </div>
            </div>
          </div>
          <Button variant="secondary" size="sm" onClick={onToggleLang}>
            {t.languageLabel}
          </Button>
        </div>

        <div style={{ marginBottom: 14 }}>
          <Tabs
            value={authTab}
            onChange={(v) => setAuthTab(v)}
            options={[
              { value: 'login', label: t.signInTab },
              { value: 'activate', label: t.activateAccountTab },
            ]}
          />
        </div>

        {error && <div className={styles.errorBox}>{error}</div>}

        <form className={styles.form} onSubmit={handleLoginSubmit}>
          <TextField
            id="auth-company-code"
            label={t.companyCodeLabel}
            value={companyCode}
            onChange={(e) => setCompanyCode(e.target.value)}
            placeholder={t.companyCodePlaceholder}
          />
          <TextField
            id="auth-identifier"
            label={t.signInIdentifier}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            placeholder={t.signInIdentifierPlaceholder}
            required
          />
          <TextField
            id="auth-password"
            type="password"
            label={t.password}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />

          <Button type="submit" disabled={submitting}>
            {t.signIn}
          </Button>

          {onEnterDirectWorkspace && (
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={async () => {
                setError(null);
                setSubmitting(true);
                try {
                  await onEnterDirectWorkspace();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Unable to enter workspace');
                } finally {
                  setSubmitting(false);
                }
              }}
            >
              Continue to Attendance &amp; Geofencing (No Sign-In)
            </Button>
          )}

          {!needsBootstrap && (
            <div className={styles.defaultAdminBox}>
              <span>{t.defaultAdminNotice}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setCompanyCode('arabian-desert-ops');
                    setIdentifier('ADMIN');
                    setPassword('admin@123');
                  }}
                >
                  {t.fillDefaultAdmin}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setCompanyCode('arabian-desert-ops');
                    setIdentifier('MGR-001');
                    setPassword('Manager@1234');
                  }}
                >
                  Manager (MGR-001)
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setCompanyCode('arabian-desert-ops');
                    setIdentifier('EMP-001');
                    setPassword('Employee@1234');
                  }}
                >
                  Employee (EMP-001)
                </Button>
              </div>
            </div>
          )}

          {needsBootstrap && (
            <Button variant="secondary" size="sm" onClick={() => setShowLoginOverride(false)}>
              {t.switchToSetup}
            </Button>
          )}
        </form>
      </div>
    </div>
  );
}
