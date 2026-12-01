import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { Button } from '../components/ui/Button';
import { TextField } from '../components/ui/Input';
import { translations, type Lang } from '../i18n/translations';
import type { Principal } from '../types/api';
import styles from './SetupOrLoginPage.module.css';

interface Props {
  lang: Lang;
  onToggleLang: () => void;
  needsBootstrap: boolean;
  onAuthenticated: (user: Principal) => void;
}

export function SetupOrLoginPage({ lang, onToggleLang, needsBootstrap, onAuthenticated }: Props) {
  const t = translations[lang];
  const [showLoginOverride, setShowLoginOverride] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const inSetupMode = needsBootstrap && !showLoginOverride;

  async function handleLoginSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const user = await api.login(identifier, password);
      onAuthenticated(user);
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

          <OnboardingWizard
            mode="first-run"
            lang={lang}
            onCompleted={({ user }) => {
              if (user) {
                onAuthenticated(user);
              }
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <div className={styles.panel}>
        <div className={styles.topRow}>
          <div>
            <h1 className={styles.title}>{t.signInTitle}</h1>
          </div>
          <Button variant="secondary" size="sm" onClick={onToggleLang}>
            {t.languageLabel}
          </Button>
        </div>

        {error && <div className={styles.errorBox}>{error}</div>}

        <form className={styles.form} onSubmit={handleLoginSubmit}>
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

          {!needsBootstrap && (
            <div className={styles.defaultAdminBox}>
              <span>{t.defaultAdminNotice}</span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setIdentifier('admin');
                  setPassword('admin@123');
                }}
              >
                {t.fillDefaultAdmin}
              </Button>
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
