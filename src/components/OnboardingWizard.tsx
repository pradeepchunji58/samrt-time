import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api } from '../api/client';
import { translations, type Lang } from '../i18n/translations';
import type {
  Company,
  CompanyTemplate,
  DbAdapterKind,
  ModuleDescriptor,
  Principal,
  TestResult,
  WizardDraftPayload,
  WizardWorkSiteDraft,
} from '../types/api';
import styles from './OnboardingWizard.module.css';
import { Button } from './ui/Button';
import { SelectField, TextField } from './ui/Input';

interface OnboardingWizardProps {
  mode: 'first-run' | 'add-company';
  lang: Lang;
  modules?: ModuleDescriptor[];
  onCompleted: (result: { user?: Principal; company: Company }) => void;
  onCancel?: () => void;
}

const SESSION_SETUP_TOKEN_KEY = 'sa_setup_token';
const ALL_WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

const FALLBACK_MODULES: { id: string; name: string; deps: string[] }[] = [
  { id: 'companies', name: 'Companies & Tenant Settings', deps: [] },
  { id: 'auth', name: 'Authentication & Sessions', deps: ['companies'] },
  { id: 'worksites', name: 'Work Sites & Geofences', deps: ['companies'] },
  { id: 'employees', name: 'Employees & Encrypted PII', deps: ['companies', 'worksites'] },
  { id: 'attendance', name: 'Attendance & Time Tracking', deps: ['companies', 'worksites', 'employees'] },
  { id: 'audit', name: 'Audit Trail', deps: ['companies'] },
  { id: 'hello', name: 'Hello Sample Module', deps: ['companies'] },
];

function emptyDraft(mode: 'first-run' | 'add-company'): WizardDraftPayload {
  return {
    currentStep: mode === 'first-run' ? 1 : 3,
    database: { adapter: 'memory', mongoDb: 'smart_attendance', mysqlHost: '', mysqlPort: 3306, mysqlDatabase: 'time_db', mysqlUser: '' },
    admin: { fullName: mode === 'first-run' ? 'Amina Al-Mansoor' : '', email: '', password: '' },
    company: {
      name: mode === 'first-run' ? 'Demo' : '',
      slug: mode === 'first-run' ? 'demo' : '',
      code: mode === 'first-run' ? 'DEMO' : '',
      defaultTimezone: 'Asia/Riyadh',
      defaultLanguage: 'en',
      weekendDays: ['FRI', 'SAT'],
      retentionDays: 365,
    },
    enabledModules: ['companies', 'auth', 'worksites', 'employees', 'attendance', 'audit', 'hello'],
    workSites: [
      {
        name: 'Riyadh Olaya HQ',
        siteType: 'office',
        timezone: 'Asia/Riyadh',
        latitude: 24.7136,
        longitude: 46.6753,
        radiusMeters: 300,
        verificationMode: 'geofence',
      },
    ],
    departments: ['Operations', 'HR', 'Field Engineering'],
    defaultShift: { startLocal: '08:30', endLocal: '17:00', graceMinutes: 10 },
    signInPolicy: {
      allowEmail: true,
      allowEmployeeId: true,
      minPasswordLength: 10,
      requireUppercase: true,
      requireNumber: true,
      sessionTimeoutMinutes: 15,
      ssoStatus: 'coming_soon',
    },
    email: {
      enabled: false,
      provider: 'smtp',
      host: '',
      port: 587,
      username: '',
      password: '',
      fromEmail: '',
      useTls: true,
      hasPassword: false,
    },
    seedSampleWorkspace: mode === 'first-run',
  };
}

export function OnboardingWizard({ mode, lang, modules, onCompleted, onCancel }: OnboardingWizardProps) {
  const t = translations[lang];
  const steps = mode === 'first-run' ? [1, 2, 3, 4, 5, 6, 7, 8, 9] : [3, 4, 5, 6, 7, 8, 9];

  const [setupToken, setSetupToken] = useState<string>(() =>
    mode === 'first-run' ? sessionStorage.getItem(SESSION_SETUP_TOKEN_KEY) || '' : '',
  );
  const [tokenVerified, setTokenVerified] = useState<boolean>(mode === 'add-company');
  const [draft, setDraft] = useState<WizardDraftPayload>(() => emptyDraft(mode));
  const [loadingDraft, setLoadingDraft] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [applying, setApplying] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dbTest, setDbTest] = useState<TestResult | null>(null);
  const [emailTest, setEmailTest] = useState<TestResult | null>(null);

  // Ephemeral secret inputs (kept in state during wizard session, encrypted on server)
  const [mongoUriInput, setMongoUriInput] = useState('');
  const [mysqlPwdInput, setMysqlPwdInput] = useState('');
  const [adminPwdInput, setAdminPwdInput] = useState('');
  const [smtpPwdInput, setSmtpPwdInput] = useState('');

  // Step 5 local add builders
  const [newDept, setNewDept] = useState('');
  const [newSiteName, setNewSiteName] = useState('');
  const [newSiteType, setNewSiteType] = useState<'office' | 'remote_area'>('remote_area');
  const [newSiteTz, setNewSiteTz] = useState('Asia/Riyadh');
  const [newSiteRadius, setNewSiteRadius] = useState('600');

  const tplInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (mode === 'add-company') {
      setLoadingDraft(true);
      api
        .getOnboardingDraft()
        .then((loaded) => {
          setDraft({
            ...loaded,
            currentStep: loaded.currentStep >= 3 && loaded.currentStep <= 9 ? loaded.currentStep : 3,
          });
        })
        .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load onboarding draft'))
        .finally(() => setLoadingDraft(false));
    } else if (setupToken) {
      setLoadingDraft(true);
      api
        .getSetupDraft(setupToken)
        .then((loaded) => {
          setTokenVerified(true);
          setDraft(loaded);
        })
        .catch(() => {
          sessionStorage.removeItem(SESSION_SETUP_TOKEN_KEY);
          setTokenVerified(false);
        })
        .finally(() => setLoadingDraft(false));
    }
  }, [mode, setupToken]);

  async function handleUnlockToken(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoadingDraft(true);
    try {
      await api.verifySetupToken(setupToken.trim());
      sessionStorage.setItem(SESSION_SETUP_TOKEN_KEY, setupToken.trim());
      const loaded = await api.getSetupDraft(setupToken.trim());
      setDraft(loaded);
      setTokenVerified(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid setup token');
    } finally {
      setLoadingDraft(false);
    }
  }

  function buildPayloadWithSecrets(nextStep: number): WizardDraftPayload {
    return {
      ...draft,
      currentStep: nextStep,
      database: {
        ...draft.database,
        ...(mongoUriInput.trim() ? { mongoUri: mongoUriInput.trim() } : {}),
        ...(mysqlPwdInput ? { mysqlPassword: mysqlPwdInput } : {}),
      },
      admin: {
        ...draft.admin,
        ...(adminPwdInput ? { password: adminPwdInput } : {}),
      },
      email: {
        ...draft.email,
        ...(smtpPwdInput ? { password: smtpPwdInput } : {}),
      },
    };
  }

  async function persistDraft(nextStep: number, silent = false) {
    setError(null);
    if (!silent) setNotice(null);
    setSaving(true);
    try {
      const payload = buildPayloadWithSecrets(nextStep);
      const saved =
        mode === 'first-run'
          ? await api.saveSetupDraft(setupToken.trim(), payload)
          : await api.saveOnboardingDraft(payload);
      setDraft(saved);
      if (!silent) setNotice('Draft saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save draft');
    } finally {
      setSaving(false);
    }
  }

  async function goToStep(targetStep: number) {
    setNotice(null);
    await persistDraft(targetStep, true);
  }

  async function handleTestDb() {
    setError(null);
    setDbTest(null);
    try {
      const res = await api.testSetupDb(setupToken.trim(), {
        adapter: draft.database.adapter,
        mongoDb: draft.database.mongoDb,
        mongoUri: mongoUriInput.trim() || undefined,
        mysqlHost: draft.database.mysqlHost,
        mysqlPort: draft.database.mysqlPort,
        mysqlDatabase: draft.database.mysqlDatabase,
        mysqlUser: draft.database.mysqlUser,
        mysqlPassword: mysqlPwdInput || undefined,
      });
      setDbTest(res);
    } catch (err) {
      setDbTest({ ok: false, message: err instanceof Error ? err.message : 'Database test failed' });
    }
  }

  async function handleTestEmail() {
    setError(null);
    setEmailTest(null);
    try {
      const payload = { ...draft.email, ...(smtpPwdInput ? { password: smtpPwdInput } : {}) };
      const res =
        mode === 'first-run'
          ? await api.testSetupEmail(setupToken.trim(), payload)
          : await api.testOnboardingEmail(payload);
      setEmailTest(res);
    } catch (err) {
      setEmailTest({ ok: false, message: err instanceof Error ? err.message : 'Email test failed' });
    }
  }

  async function handleApply() {
    setError(null);
    setNotice(null);
    setApplying(true);
    try {
      const payload = buildPayloadWithSecrets(9);
      if (mode === 'first-run') {
        const res = await api.applyFirstRunSetup(setupToken.trim(), payload);
        sessionStorage.removeItem(SESSION_SETUP_TOKEN_KEY);
        onCompleted({ user: res.user, company: res.company });
      } else {
        const company = await api.applyCompanyOnboarding(payload);
        onCompleted({ company });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply configuration');
    } finally {
      setApplying(false);
    }
  }

  function handleLogoUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 200 * 1024) {
      setError('Logo image must be smaller than 200 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setDraft((prev) => ({
          ...prev,
          company: { ...prev.company, logoDataUrl: reader.result as string },
        }));
      }
    };
    reader.readAsDataURL(file);
  }

  function handleImportTemplateFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const tpl = JSON.parse(String(reader.result || '{}')) as CompanyTemplate;
        setDraft((prev) => ({
          ...prev,
          company: {
            ...prev.company,
            defaultTimezone: tpl.defaultTimezone || prev.company.defaultTimezone,
            defaultLanguage: tpl.defaultLanguage === 'ar' ? 'ar' : 'en',
            weekendDays: Array.isArray(tpl.weekendDays) && tpl.weekendDays.length ? tpl.weekendDays : prev.company.weekendDays,
            retentionDays: typeof tpl.retentionDays === 'number' && tpl.retentionDays >= 30 ? tpl.retentionDays : prev.company.retentionDays,
          },
          enabledModules: Array.isArray(tpl.enabledModules) && tpl.enabledModules.length ? tpl.enabledModules : prev.enabledModules,
          departments: Array.isArray(tpl.departments) && tpl.departments.length ? tpl.departments : prev.departments,
          defaultShift: tpl.defaultShift ?? prev.defaultShift,
          signInPolicy: tpl.signInPolicy ?? prev.signInPolicy,
          email: tpl.emailSettings ? { ...tpl.emailSettings, hasPassword: false } : prev.email,
        }));
        setNotice(t.templateImported);
      } catch {
        setError('Invalid template JSON file.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function stepLabel(stepNum: number): string {
    switch (stepNum) {
      case 1:
        return t.step1Title;
      case 2:
        return t.step2Title;
      case 3:
        return t.step3Title;
      case 4:
        return t.step4Title;
      case 5:
        return t.step5Title;
      case 6:
        return t.step6Title;
      case 7:
        return t.step7Title;
      case 8:
        return t.step8Title;
      default:
        return t.step9Title;
    }
  }

  if (mode === 'first-run' && !tokenVerified) {
    return (
      <form className={styles.tokenGateCard} onSubmit={handleUnlockToken}>
        <div>
          <h2 className={styles.stepTitle}>{t.setupTokenTitle}</h2>
          <p className={styles.stepHint}>{t.setupTokenDesc}</p>
        </div>
        {error && <div className={styles.errorBox}>{error}</div>}
        <TextField
          id="setup-token-input"
          label={t.setupTokenLabel}
          value={setupToken}
          onChange={(e) => setSetupToken(e.target.value)}
          placeholder="32-hex character token from server console"
          required
        />
        <div className={styles.footerGroup}>
          <Button type="submit" disabled={loadingDraft}>
            {t.unlockSetup}
          </Button>
        </div>
      </form>
    );
  }

  const moduleItems =
    modules && modules.length > 0
      ? modules.map((m) => ({ id: m.id, name: m.name, deps: m.dependencies }))
      : FALLBACK_MODULES;

  const currentIdx = steps.indexOf(draft.currentStep);
  const prevStep = currentIdx > 0 ? steps[currentIdx - 1] : null;
  const nextStep = currentIdx >= 0 && currentIdx < steps.length - 1 ? steps[currentIdx + 1] : null;

  return (
    <div className={styles.wizardShell}>
      <nav className={styles.stepNav} aria-label="Onboarding steps">
        {steps.map((s) => (
          <button
            key={s}
            type="button"
            className={`${styles.stepNavBtn} ${draft.currentStep === s ? styles.stepNavActive : ''}`}
            onClick={() => void goToStep(s)}
          >
            {stepLabel(s)}
          </button>
        ))}
      </nav>

      <div className={styles.stepBody}>
        <div className={styles.stepHeader}>
          <div>
            <h2 className={styles.stepTitle}>{stepLabel(draft.currentStep)}</h2>
            <p className={styles.stepHint}>{mode === 'first-run' ? t.setupSubtitle : t.addCompanyWizardSubtitle}</p>
          </div>
          {draft.currentStep === 3 && (
            <div className={styles.footerGroup}>
              <input
                ref={tplInputRef}
                type="file"
                accept="application/json,.json"
                className={styles.hiddenInput}
                onChange={handleImportTemplateFile}
              />
              <Button variant="secondary" size="sm" onClick={() => tplInputRef.current?.click()}>
                {t.importTemplate}
              </Button>
            </div>
          )}
        </div>

        {loadingDraft && <div className={styles.infoBox}>{t.loading}</div>}
        {error && <div className={styles.errorBox}>{error}</div>}
        {notice && <div className={styles.okBox}>{notice}</div>}

        {draft.currentStep === 1 && (
          <div className={styles.stepBody}>
            <div className={styles.twoCol}>
              <SelectField
                id="wiz-db-adapter"
                label={t.dbAdapterLabel}
                value={draft.database.adapter}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    database: { ...prev.database, adapter: e.target.value as DbAdapterKind },
                  }))
                }
              >
                <option value="mongo">MongoDB</option>
                <option value="mysql">MySQL</option>
                <option value="memory">In-Memory (Development)</option>
              </SelectField>
              {draft.database.adapter === 'mongo' && (
                <TextField
                  id="wiz-db-name"
                  label={t.mongoDbNameLabel}
                  value={draft.database.mongoDb}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      database: { ...prev.database, mongoDb: e.target.value },
                    }))
                  }
                />
              )}
              {draft.database.adapter === 'mysql' && (
                <TextField
                  id="wiz-mysql-db"
                  label={t.mysqlDbNameLabel}
                  value={draft.database.mysqlDatabase || 'time_db'}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      database: { ...prev.database, mysqlDatabase: e.target.value },
                    }))
                  }
                />
              )}
            </div>

            {draft.database.adapter === 'mongo' && (
              <div className={styles.fieldRow}>
                <TextField
                  id="wiz-mongo-uri"
                  type="password"
                  label={t.mongoUriLabel}
                  value={mongoUriInput}
                  onChange={(e) => setMongoUriInput(e.target.value)}
                  placeholder={draft.database.uriMasked ? `Saved: ${draft.database.uriMasked}` : 'mongodb+srv://user:pass@host/db'}
                />
                {draft.database.hasUri && !mongoUriInput && (
                  <span className={styles.itemMeta}>Encrypted URI already saved on server ({draft.database.uriMasked}). Leave blank to keep.</span>
                )}
              </div>
            )}

            {draft.database.adapter === 'mysql' && (
              <>
                <div className={styles.twoCol}>
                  <TextField
                    id="wiz-mysql-host"
                    label={t.mysqlHostLabel}
                    value={draft.database.mysqlHost || ''}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        database: { ...prev.database, mysqlHost: e.target.value },
                      }))
                    }
                    placeholder="118.139.178.40"
                  />
                  <TextField
                    id="wiz-mysql-port"
                    type="number"
                    label={t.mysqlPortLabel}
                    value={String(draft.database.mysqlPort || 3306)}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        database: { ...prev.database, mysqlPort: Number(e.target.value) || 3306 },
                      }))
                    }
                  />
                </div>
                <div className={styles.twoCol}>
                  <TextField
                    id="wiz-mysql-user"
                    label={t.mysqlUserLabel}
                    value={draft.database.mysqlUser || ''}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        database: { ...prev.database, mysqlUser: e.target.value },
                      }))
                    }
                    placeholder="time"
                  />
                  <TextField
                    id="wiz-mysql-pwd"
                    type="password"
                    label={t.mysqlPasswordLabel}
                    value={mysqlPwdInput}
                    onChange={(e) => setMysqlPwdInput(e.target.value)}
                    placeholder={draft.database.mysqlHasPassword ? 'Saved encrypted on server' : ''}
                  />
                </div>
                {draft.database.mysqlHasPassword && !mysqlPwdInput && (
                  <span className={styles.itemMeta}>{t.dbSavedEncryptedNotice}</span>
                )}
              </>
            )}

            <div className={styles.footerGroup}>
              <Button variant="secondary" onClick={handleTestDb}>
                {t.testDbButton}
              </Button>
            </div>
            {dbTest && <div className={dbTest.ok ? styles.okBox : styles.errorBox}>{dbTest.message}</div>}
          </div>
        )}

        {draft.currentStep === 2 && (
          <div className={styles.stepBody}>
            <div className={styles.twoCol}>
              <TextField
                id="wiz-admin-name"
                label={t.fullName}
                value={draft.admin.fullName}
                onChange={(e) => setDraft((prev) => ({ ...prev, admin: { ...prev.admin, fullName: e.target.value } }))}
                required
              />
              <TextField
                id="wiz-admin-email"
                type="email"
                label={t.email}
                value={draft.admin.email}
                onChange={(e) => setDraft((prev) => ({ ...prev, admin: { ...prev.admin, email: e.target.value } }))}
                placeholder="admin@company.sa"
                required
              />
            </div>
            <TextField
              id="wiz-admin-pwd"
              type="password"
              label={`${t.password} (min ${draft.signInPolicy.minPasswordLength} chars)`}
              value={adminPwdInput}
              onChange={(e) => setAdminPwdInput(e.target.value)}
              required
            />
          </div>
        )}

        {draft.currentStep === 3 && (
          <div className={styles.stepBody}>
            <div className={styles.twoCol}>
              <TextField
                id="wiz-comp-name"
                label={t.companyName}
                value={draft.company.name}
                onChange={(e) => {
                  const name = e.target.value;
                  const autoSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
                  setDraft((prev) => ({
                    ...prev,
                    company: { ...prev.company, name, slug: prev.company.slug || autoSlug },
                  }));
                }}
                required
              />
              <TextField
                id="wiz-comp-slug"
                label={t.companySlug}
                value={draft.company.slug}
                onChange={(e) => setDraft((prev) => ({ ...prev, company: { ...prev.company, slug: e.target.value } }))}
                placeholder="acme-ops"
                required
              />
            </div>

            <TextField
              id="wiz-comp-code"
              label={t.companyCodeRuleLabel}
              value={draft.company.code || ''}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  company: { ...prev.company, code: e.target.value.toUpperCase() },
                }))
              }
              placeholder="ACME"
              maxLength={5}
            />

            <div className={styles.twoCol}>
              <SelectField
                id="wiz-comp-tz"
                label={t.timezone}
                value={draft.company.defaultTimezone}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, company: { ...prev.company, defaultTimezone: e.target.value } }))
                }
              >
                <option value="Asia/Riyadh">Asia/Riyadh</option>
                <option value="Asia/Dubai">Asia/Dubai</option>
                <option value="Asia/Kuwait">Asia/Kuwait</option>
                <option value="Africa/Cairo">Africa/Cairo</option>
                <option value="Europe/London">Europe/London</option>
                <option value="UTC">UTC</option>
              </SelectField>
              <SelectField
                id="wiz-comp-lang"
                label={t.defaultLanguage}
                value={draft.company.defaultLanguage}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    company: { ...prev.company, defaultLanguage: e.target.value === 'ar' ? 'ar' : 'en' },
                  }))
                }
              >
                <option value="en">English (LTR)</option>
                <option value="ar">العربية (RTL)</option>
              </SelectField>
            </div>

            <div className={styles.twoCol}>
              <div className={styles.fieldRow}>
                <label className={styles.label}>{t.companyLogo}</label>
                <input
                  className={styles.fileInput}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleLogoUpload}
                />
                {draft.company.logoDataUrl && (
                  <div className={styles.logoPreviewRow}>
                    <img src={draft.company.logoDataUrl} alt="Company logo preview" className={styles.logoPreview} />
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        setDraft((prev) => ({ ...prev, company: { ...prev.company, logoDataUrl: undefined } }))
                      }
                    >
                      {t.clearLogo}
                    </Button>
                  </div>
                )}
              </div>
              <TextField
                id="wiz-comp-ret"
                type="number"
                min={30}
                label={t.retentionDays}
                value={String(draft.company.retentionDays)}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    company: { ...prev.company, retentionDays: Math.max(30, Number(e.target.value) || 365) },
                  }))
                }
              />
            </div>

            <div className={styles.fieldRow}>
              <span className={styles.label}>{t.weekendDays}</span>
              <div className={styles.dayGrid}>
                {ALL_WEEKDAYS.map((day) => {
                  const checked = draft.company.weekendDays.includes(day);
                  return (
                    <label key={day} className={styles.dayChip}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setDraft((prev) => ({
                            ...prev,
                            company: {
                              ...prev.company,
                              weekendDays: checked
                                ? prev.company.weekendDays.filter((d) => d !== day)
                                : [...prev.company.weekendDays, day],
                            },
                          }))
                        }
                      />
                      <span>{day}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {draft.currentStep === 4 && (
          <div className={styles.listBox}>
            {moduleItems.map((mod) => {
              const locked = mod.id === 'companies' || mod.id === 'auth';
              const checked = draft.enabledModules.includes(mod.id);
              return (
                <label key={mod.id} className={styles.listRow}>
                  <div>
                    <div className={styles.itemTitle}>{mod.name}</div>
                    <div className={styles.itemMeta}>
                      {mod.id}
                      {mod.deps.length > 0 ? ` · deps: ${mod.deps.join(', ')}` : ''}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={locked}
                    onChange={() =>
                      setDraft((prev) => ({
                        ...prev,
                        enabledModules: checked
                          ? prev.enabledModules.filter((m) => m !== mod.id)
                          : [...prev.enabledModules, mod.id],
                      }))
                    }
                  />
                </label>
              );
            })}
          </div>
        )}

        {draft.currentStep === 5 && (
          <div className={styles.stepBody}>
            <div className={styles.fieldRow}>
              <span className={styles.label}>{t.workSites}</span>
              <div className={styles.listBox}>
                {draft.workSites.map((ws, idx) => (
                  <div key={`${ws.name}-${idx}`} className={styles.listRow}>
                    <div>
                      <div className={styles.itemTitle}>{ws.name}</div>
                      <div className={styles.itemMeta}>
                        {ws.siteType} · {ws.timezone} · {ws.radiusMeters}m ({ws.verificationMode})
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          workSites: prev.workSites.filter((_, i) => i !== idx),
                        }))
                      }
                    >
                      Remove
                    </Button>
                  </div>
                ))}
              </div>
              <div className={styles.threeCol}>
                <TextField
                  id="wiz-ws-name"
                  label={t.siteName}
                  value={newSiteName}
                  onChange={(e) => setNewSiteName(e.target.value)}
                  placeholder="Abqaiq Field Camp"
                />
                <SelectField
                  id="wiz-ws-type"
                  label={t.siteType}
                  value={newSiteType}
                  onChange={(e) => setNewSiteType(e.target.value as 'office' | 'remote_area')}
                >
                  <option value="office">{t.officeGeofence}</option>
                  <option value="remote_area">{t.remoteNoBiometric}</option>
                </SelectField>
                <TextField
                  id="wiz-ws-tz"
                  label={t.timezone}
                  value={newSiteTz}
                  onChange={(e) => setNewSiteTz(e.target.value)}
                />
              </div>
              <div className={styles.footerGroup}>
                <TextField
                  id="wiz-ws-radius"
                  type="number"
                  label={t.radiusMeters}
                  value={newSiteRadius}
                  onChange={(e) => setNewSiteRadius(e.target.value)}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (!newSiteName.trim()) return;
                    const entry: WizardWorkSiteDraft = {
                      name: newSiteName.trim(),
                      siteType: newSiteType,
                      timezone: newSiteTz.trim() || draft.company.defaultTimezone,
                      latitude: 24.7136,
                      longitude: 46.6753,
                      radiusMeters: Math.max(50, Number(newSiteRadius) || 300),
                      verificationMode: newSiteType === 'remote_area' ? 'remote_reason' : 'geofence',
                    };
                    setDraft((prev) => ({ ...prev, workSites: [...prev.workSites, entry] }));
                    setNewSiteName('');
                  }}
                >
                  {t.addWorkSite}
                </Button>
              </div>
            </div>

            <div className={styles.fieldRow}>
              <span className={styles.label}>{t.departmentsLabel}</span>
              <div className={styles.dayGrid}>
                {draft.departments.map((dept) => (
                  <span key={dept} className={styles.dayChip}>
                    <span>{dept}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          departments: prev.departments.filter((d) => d !== dept),
                        }))
                      }
                      className={styles.removeChipBtn}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <div className={styles.footerGroup}>
                <TextField
                  id="wiz-dept-add"
                  label={t.addDepartment}
                  value={newDept}
                  onChange={(e) => setNewDept(e.target.value)}
                  placeholder="Logistics"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (!newDept.trim()) return;
                    setDraft((prev) => ({
                      ...prev,
                      departments: Array.from(new Set([...prev.departments, newDept.trim()])),
                    }));
                    setNewDept('');
                  }}
                >
                  {t.addDepartment}
                </Button>
              </div>
            </div>
          </div>
        )}

        {draft.currentStep === 6 && (
          <div className={styles.threeCol}>
            <TextField
              id="wiz-shift-start"
              type="time"
              label={t.shiftStart}
              value={draft.defaultShift.startLocal}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, defaultShift: { ...prev.defaultShift, startLocal: e.target.value } }))
              }
            />
            <TextField
              id="wiz-shift-end"
              type="time"
              label={t.shiftEnd}
              value={draft.defaultShift.endLocal}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, defaultShift: { ...prev.defaultShift, endLocal: e.target.value } }))
              }
            />
            <TextField
              id="wiz-shift-grace"
              type="number"
              min={0}
              max={120}
              label={t.graceMinutes}
              value={String(draft.defaultShift.graceMinutes)}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  defaultShift: { ...prev.defaultShift, graceMinutes: Math.max(0, Number(e.target.value) || 0) },
                }))
              }
            />
          </div>
        )}

        {draft.currentStep === 7 && (
          <div className={styles.stepBody}>
            <label className={styles.checkboxRow}>
              <input
                type="checkbox"
                checked={draft.signInPolicy.allowEmail}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, signInPolicy: { ...prev.signInPolicy, allowEmail: e.target.checked } }))
                }
              />
              <span>{t.allowEmailLogin}</span>
            </label>
            <label className={styles.checkboxRow}>
              <input
                type="checkbox"
                checked={draft.signInPolicy.allowEmployeeId}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    signInPolicy: { ...prev.signInPolicy, allowEmployeeId: e.target.checked },
                  }))
                }
              />
              <span>{t.allowEmployeeIdLogin}</span>
            </label>
            <div className={styles.twoCol}>
              <TextField
                id="wiz-min-pwd"
                type="number"
                min={8}
                max={64}
                label={t.minPasswordLength}
                value={String(draft.signInPolicy.minPasswordLength)}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    signInPolicy: { ...prev.signInPolicy, minPasswordLength: Math.max(8, Number(e.target.value) || 10) },
                  }))
                }
              />
              <TextField
                id="wiz-sess-ttl"
                type="number"
                min={5}
                max={240}
                label={t.sessionTimeoutMinutes}
                value={String(draft.signInPolicy.sessionTimeoutMinutes)}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    signInPolicy: { ...prev.signInPolicy, sessionTimeoutMinutes: Math.max(5, Number(e.target.value) || 15) },
                  }))
                }
              />
            </div>
            <label className={styles.checkboxRow}>
              <input
                type="checkbox"
                checked={draft.signInPolicy.requireUppercase}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    signInPolicy: { ...prev.signInPolicy, requireUppercase: e.target.checked },
                  }))
                }
              />
              <span>{t.requireUppercase}</span>
            </label>
            <label className={styles.checkboxRow}>
              <input
                type="checkbox"
                checked={draft.signInPolicy.requireNumber}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    signInPolicy: { ...prev.signInPolicy, requireNumber: e.target.checked },
                  }))
                }
              />
              <span>{t.requireNumber}</span>
            </label>
          </div>
        )}

        {draft.currentStep === 8 && (
          <div className={styles.stepBody}>
            <label className={styles.checkboxRow}>
              <input
                type="checkbox"
                checked={draft.email.enabled}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, email: { ...prev.email, enabled: e.target.checked } }))
                }
              />
              <span>{t.emailEnabledLabel}</span>
            </label>
            {draft.email.enabled && (
              <>
                <div className={styles.twoCol}>
                  <TextField
                    id="wiz-smtp-host"
                    label={t.smtpHost}
                    value={draft.email.host}
                    onChange={(e) => setDraft((prev) => ({ ...prev, email: { ...prev.email, host: e.target.value } }))}
                    placeholder="smtp.sendgrid.net"
                  />
                  <TextField
                    id="wiz-smtp-port"
                    type="number"
                    label={t.smtpPort}
                    value={String(draft.email.port)}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, email: { ...prev.email, port: Number(e.target.value) || 587 } }))
                    }
                  />
                </div>
                <div className={styles.twoCol}>
                  <TextField
                    id="wiz-smtp-user"
                    label={t.smtpUsername}
                    value={draft.email.username}
                    onChange={(e) => setDraft((prev) => ({ ...prev, email: { ...prev.email, username: e.target.value } }))}
                  />
                  <TextField
                    id="wiz-smtp-pass"
                    type="password"
                    label={t.smtpPassword}
                    value={smtpPwdInput}
                    onChange={(e) => setSmtpPwdInput(e.target.value)}
                    placeholder={draft.email.hasPassword ? 'Saved encrypted on server' : ''}
                  />
                </div>
                <div className={styles.twoCol}>
                  <TextField
                    id="wiz-smtp-from"
                    type="email"
                    label={t.smtpFrom}
                    value={draft.email.fromEmail}
                    onChange={(e) => setDraft((prev) => ({ ...prev, email: { ...prev.email, fromEmail: e.target.value } }))}
                    placeholder="attendance@company.sa"
                  />
                  <label className={`${styles.checkboxRow} ${styles.checkboxEnd}`}>
                    <input
                      type="checkbox"
                      checked={draft.email.useTls}
                      onChange={(e) => setDraft((prev) => ({ ...prev, email: { ...prev.email, useTls: e.target.checked } }))}
                    />
                    <span>{t.smtpTls}</span>
                  </label>
                </div>
              </>
            )}
            <div className={styles.footerGroup}>
              <Button variant="secondary" onClick={handleTestEmail}>
                {t.testEmailButton}
              </Button>
            </div>
            {emailTest && <div className={emailTest.ok ? styles.okBox : styles.errorBox}>{emailTest.message}</div>}
          </div>
        )}

        {draft.currentStep === 9 && (
          <div className={styles.stepBody}>
            <table className={styles.summaryTable}>
              <tbody>
                {mode === 'first-run' && (
                  <>
                    <tr>
                      <th>{t.dbAdapterLabel}</th>
                      <td>
                        {draft.database.adapter === 'mysql'
                          ? `mysql (${draft.database.mysqlHost || 'localhost'}:${draft.database.mysqlPort || 3306}/${draft.database.mysqlDatabase || 'time_db'})`
                          : draft.database.adapter === 'mongo'
                            ? `mongo (${draft.database.mongoDb})`
                            : 'memory'}
                      </td>
                    </tr>
                    <tr>
                      <th>{t.step2Title}</th>
                      <td>
                        {draft.admin.fullName} · {draft.admin.email}
                      </td>
                    </tr>
                  </>
                )}
                <tr>
                  <th>{t.companyName}</th>
                  <td>
                    {draft.company.name} ({draft.company.slug}) · {draft.company.defaultTimezone} · {draft.company.defaultLanguage.toUpperCase()}
                  </td>
                </tr>
                <tr>
                  <th>{t.weekendDays}</th>
                  <td>
                    {draft.company.weekendDays.join(', ')} · {draft.company.retentionDays} days
                  </td>
                </tr>
                <tr>
                  <th>{t.enabledModules}</th>
                  <td>{draft.enabledModules.join(', ')}</td>
                </tr>
                <tr>
                  <th>{t.step5Title}</th>
                  <td>
                    {draft.workSites.length} work site(s) · Departments: {draft.departments.join(', ')}
                  </td>
                </tr>
                <tr>
                  <th>{t.defaultShiftLabel}</th>
                  <td>
                    {draft.defaultShift.startLocal} – {draft.defaultShift.endLocal} (grace {draft.defaultShift.graceMinutes}m)
                  </td>
                </tr>
                <tr>
                  <th>{t.signInPolicyLabel}</th>
                  <td>
                    Email: {draft.signInPolicy.allowEmail ? 'Yes' : 'No'} · Employee ID: {draft.signInPolicy.allowEmployeeId ? 'Yes' : 'No'} · Min {draft.signInPolicy.minPasswordLength} chars
                  </td>
                </tr>
                <tr>
                  <th>{t.emailSettingsLabel}</th>
                  <td>{draft.email.enabled ? `${draft.email.host}:${draft.email.port}` : 'Disabled'}</td>
                </tr>
              </tbody>
            </table>

            {mode === 'first-run' && (
              <label className={styles.checkboxRow}>
                <input
                  type="checkbox"
                  checked={draft.seedSampleWorkspace}
                  onChange={(e) => setDraft((prev) => ({ ...prev, seedSampleWorkspace: e.target.checked }))}
                />
                <span>{t.seedDemo}</span>
              </label>
            )}

            {mode === 'add-company' && (
              <div className={styles.stepBody}>
                <span className={styles.label}>{t.optionalCompanyAdmin}</span>
                <div className={styles.threeCol}>
                  <TextField
                    id="wiz-cadmin-name"
                    label={t.fullName}
                    value={draft.admin.fullName}
                    onChange={(e) => setDraft((prev) => ({ ...prev, admin: { ...prev.admin, fullName: e.target.value } }))}
                  />
                  <TextField
                    id="wiz-cadmin-email"
                    type="email"
                    label={t.email}
                    value={draft.admin.email}
                    onChange={(e) => setDraft((prev) => ({ ...prev, admin: { ...prev.admin, email: e.target.value } }))}
                  />
                  <TextField
                    id="wiz-cadmin-pwd"
                    type="password"
                    label={t.password}
                    value={adminPwdInput}
                    onChange={(e) => setAdminPwdInput(e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        <div className={styles.footerBar}>
          <div className={styles.footerGroup}>
            {prevStep !== null && (
              <Button variant="secondary" onClick={() => void goToStep(prevStep)}>
                {t.stepPrevious}
              </Button>
            )}
            {onCancel && (
              <Button variant="secondary" onClick={onCancel}>
                {t.cancel}
              </Button>
            )}
          </div>

          <div className={styles.footerGroup}>
            <Button variant="secondary" disabled={saving} onClick={() => void persistDraft(draft.currentStep)}>
              {t.saveDraftButton}
            </Button>
            {nextStep !== null ? (
              <Button disabled={saving} onClick={() => void goToStep(nextStep)}>
                {t.stepNext}
              </Button>
            ) : (
              <Button disabled={applying} onClick={() => void handleApply()}>
                {mode === 'first-run' ? t.applyWizardButton : t.applyCompanyButton}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
