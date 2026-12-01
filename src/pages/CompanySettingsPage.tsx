import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api } from '../api/client';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { translations, type Lang } from '../i18n/translations';
import type { Company, CompanyTemplate, DatabaseConfigState, DbAdapterKind, ModuleDescriptor, Principal, TestResult } from '../types/api';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  company: Company;
  modules: ModuleDescriptor[];
  onUpdated: (switchCompanyId?: string) => void;
}

const ALL_WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

export function CompanySettingsPage({ lang, user, company, modules, onUpdated }: Props) {
  const t = translations[lang];
  const [defaultTimezone, setDefaultTimezone] = useState(company.defaultTimezone);
  const [defaultLanguage, setDefaultLanguage] = useState<'en' | 'ar'>(company.defaultLanguage || 'en');
  const [weekendDays, setWeekendDays] = useState<string[]>(company.weekendDays);
  const [retentionDays, setRetentionDays] = useState(String(company.retentionDays));
  const [enabledModules, setEnabledModules] = useState<string[]>(company.enabledModules);
  const [shiftStart, setShiftStart] = useState(company.defaultShift?.startLocal || '08:30');
  const [shiftEnd, setShiftEnd] = useState(company.defaultShift?.endLocal || '17:00');
  const [graceMinutes, setGraceMinutes] = useState(String(company.defaultShift?.graceMinutes ?? 10));
  const [allowEmail, setAllowEmail] = useState(company.signInPolicy?.allowEmail ?? true);
  const [allowEmployeeId, setAllowEmployeeId] = useState(company.signInPolicy?.allowEmployeeId ?? true);
  const [minPwdLen, setMinPwdLen] = useState(String(company.signInPolicy?.minPasswordLength ?? 10));

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);

  // SuperAdmin Database Engine & Connection state
  const [dbState, setDbState] = useState<DatabaseConfigState | null>(null);
  const [dbAdapter, setDbAdapter] = useState<DbAdapterKind>('mongo');
  const [mongoDb, setMongoDb] = useState('ASmart');
  const [mongoUri, setMongoUri] = useState('');
  const [mysqlHost, setMysqlHost] = useState('');
  const [mysqlPort, setMysqlPort] = useState('3306');
  const [mysqlDatabase, setMysqlDatabase] = useState('time_db');
  const [mysqlUser, setMysqlUser] = useState('');
  const [mysqlPassword, setMysqlPassword] = useState('');
  const [dbTesting, setDbTesting] = useState(false);
  const [dbSwitching, setDbSwitching] = useState(false);
  const [dbTestResult, setDbTestResult] = useState<TestResult | null>(null);

  const importRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (user.role !== 'SuperAdmin') return;
    api
      .getDatabaseConfig()
      .then((res) => {
        setDbState(res);
        setDbAdapter(res.config.dbAdapter);
        setMongoDb(res.config.mongoDb || 'ASmart');
        setMysqlHost(res.config.mysqlHost || '');
        setMysqlPort(String(res.config.mysqlPort || 3306));
        setMysqlDatabase(res.config.mysqlDatabase || 'time_db');
        setMysqlUser(res.config.mysqlUser || '');
      })
      .catch(() => undefined);
  }, [user.role]);

  useEffect(() => {
    setDefaultTimezone(company.defaultTimezone);
    setDefaultLanguage(company.defaultLanguage || 'en');
    setWeekendDays(company.weekendDays);
    setRetentionDays(String(company.retentionDays));
    setEnabledModules(company.enabledModules);
    setShiftStart(company.defaultShift?.startLocal || '08:30');
    setShiftEnd(company.defaultShift?.endLocal || '17:00');
    setGraceMinutes(String(company.defaultShift?.graceMinutes ?? 10));
    setAllowEmail(company.signInPolicy?.allowEmail ?? true);
    setAllowEmployeeId(company.signInPolicy?.allowEmployeeId ?? true);
    setMinPwdLen(String(company.signInPolicy?.minPasswordLength ?? 10));
  }, [company]);

  function toggleWeekday(day: string) {
    setWeekendDays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]));
  }

  function toggleModule(modId: string) {
    if (modId === 'companies' || modId === 'auth') return;
    setEnabledModules((prev) => (prev.includes(modId) ? prev.filter((m) => m !== modId) : [...prev, modId]));
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      await api.updateCompanySettings(company.id, {
        defaultTimezone,
        defaultLanguage,
        weekendDays,
        retentionDays: Number(retentionDays),
        enabledModules,
        defaultShift: {
          startLocal: shiftStart,
          endLocal: shiftEnd,
          graceMinutes: Math.max(0, Number(graceMinutes) || 0),
        },
        signInPolicy: {
          ...company.signInPolicy,
          allowEmail,
          allowEmployeeId,
          minPasswordLength: Math.max(8, Number(minPwdLen) || 10),
          ssoStatus: 'coming_soon',
        },
      });
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  }

  async function handleExportTemplate() {
    setError(null);
    try {
      const tpl = await api.exportCompanyTemplate(company.id);
      const blob = new Blob([JSON.stringify(tpl, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `company-${company.slug}-template.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export template');
    }
  }

  function handleImportTemplate(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}')) as CompanyTemplate;
        await api.importCompanyTemplate(company.id, parsed);
        setNotice(t.templateImported);
        onUpdated();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to import template');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  async function handleTestDatabase() {
    setDbTesting(true);
    setDbTestResult(null);
    setError(null);
    try {
      const res = await api.testDatabaseConfig({
        adapter: dbAdapter,
        mongoDb: mongoDb.trim() || undefined,
        mongoUri: mongoUri.trim() || undefined,
        mysqlHost: mysqlHost.trim() || undefined,
        mysqlPort: Number(mysqlPort) || 3306,
        mysqlDatabase: mysqlDatabase.trim() || undefined,
        mysqlUser: mysqlUser.trim() || undefined,
        mysqlPassword: mysqlPassword || undefined,
      });
      setDbTestResult(res);
    } catch (err) {
      setDbTestResult({ ok: false, message: err instanceof Error ? err.message : 'Database test failed' });
    } finally {
      setDbTesting(false);
    }
  }

  async function handleApplyDatabase() {
    setDbSwitching(true);
    setDbTestResult(null);
    setError(null);
    setNotice(null);
    try {
      const res = await api.applyDatabaseConfig({
        adapter: dbAdapter,
        mongoDb: mongoDb.trim() || undefined,
        mongoUri: mongoUri.trim() || undefined,
        mysqlHost: mysqlHost.trim() || undefined,
        mysqlPort: Number(mysqlPort) || 3306,
        mysqlDatabase: mysqlDatabase.trim() || undefined,
        mysqlUser: mysqlUser.trim() || undefined,
        mysqlPassword: mysqlPassword || undefined,
      });
      setDbState(res);
      setMongoUri('');
      setMysqlPassword('');
      setDbTestResult({ ok: true, message: res.message || `Active database switched to ${res.activeAdapter}` });
      onUpdated();
    } catch (err) {
      setDbTestResult({ ok: false, message: err instanceof Error ? err.message : 'Database switch failed' });
    } finally {
      setDbSwitching(false);
    }
  }

  if (wizardOpen) {
    return (
      <Card title={t.addCompanyWizard}>
        <OnboardingWizard
          mode="add-company"
          lang={lang}
          modules={modules}
          onCancel={() => setWizardOpen(false)}
          onCompleted={({ company: created }) => {
            setWizardOpen(false);
            onUpdated(created.id);
          }}
        />
      </Card>
    );
  }

  return (
    <Card
      title={`${t.companySettings} · ${company.name}`}
      action={
        <div className={styles.actionRow}>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            className={styles.hiddenInput}
            onChange={handleImportTemplate}
          />
          <Button variant="secondary" size="sm" onClick={() => void handleExportTemplate()}>
            {t.exportTemplate}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => importRef.current?.click()}>
            {t.importTemplate}
          </Button>
          {user.role === 'SuperAdmin' && (
            <Button size="sm" onClick={() => setWizardOpen(true)}>
              {t.addCompanyWizard}
            </Button>
          )}
        </div>
      }
    >
      <form className={styles.modalForm} onSubmit={handleSave}>
        {error && <div className={styles.errorBox}>{error}</div>}
        {notice && <div className={styles.successBox}>{notice}</div>}

        <div className={styles.twoCol}>
          <SelectField
            id="comp-tz"
            label={t.timezone}
            value={defaultTimezone}
            onChange={(e) => setDefaultTimezone(e.target.value)}
          >
            <option value="Asia/Riyadh">Asia/Riyadh</option>
            <option value="Asia/Dubai">Asia/Dubai</option>
            <option value="Asia/Kuwait">Asia/Kuwait</option>
            <option value="Africa/Cairo">Africa/Cairo</option>
            <option value="Europe/London">Europe/London</option>
            <option value="UTC">UTC</option>
          </SelectField>
          <SelectField
            id="comp-lang"
            label={t.defaultLanguage}
            value={defaultLanguage}
            onChange={(e) => setDefaultLanguage(e.target.value === 'ar' ? 'ar' : 'en')}
          >
            <option value="en">English (LTR)</option>
            <option value="ar">العربية (RTL)</option>
          </SelectField>
        </div>

        <div className={styles.twoCol}>
          <TextField
            id="comp-ret"
            type="number"
            min={30}
            label={t.retentionDays}
            value={retentionDays}
            onChange={(e) => setRetentionDays(e.target.value)}
            required
          />
          <TextField
            id="comp-grace"
            type="number"
            min={0}
            label={t.graceMinutes}
            value={graceMinutes}
            onChange={(e) => setGraceMinutes(e.target.value)}
          />
        </div>

        <div className={styles.twoCol}>
          <TextField
            id="comp-shift-start"
            type="time"
            label={t.shiftStart}
            value={shiftStart}
            onChange={(e) => setShiftStart(e.target.value)}
          />
          <TextField
            id="comp-shift-end"
            type="time"
            label={t.shiftEnd}
            value={shiftEnd}
            onChange={(e) => setShiftEnd(e.target.value)}
          />
        </div>

        <div>
          <p className={styles.sectionHeading}>{t.signInPolicyLabel}</p>
          <div className={styles.twoCol}>
            <label className={styles.checkboxRow}>
              <input type="checkbox" checked={allowEmail} onChange={(e) => setAllowEmail(e.target.checked)} />
              <span>{t.allowEmailLogin}</span>
            </label>
            <label className={styles.checkboxRow}>
              <input type="checkbox" checked={allowEmployeeId} onChange={(e) => setAllowEmployeeId(e.target.checked)} />
              <span>{t.allowEmployeeIdLogin}</span>
            </label>
          </div>
          <div className={styles.spacedTwoCol}>
            <TextField
              id="comp-min-pwd"
              type="number"
              min={8}
              label={t.minPasswordLength}
              value={minPwdLen}
              onChange={(e) => setMinPwdLen(e.target.value)}
            />
            <div className={styles.policyMetaEnd}>{t.ssoComingSoon}</div>
          </div>
        </div>

        <div>
          <p className={styles.sectionHeading}>{t.weekendDays}</p>
          <div className={styles.dayGrid}>
            {ALL_WEEKDAYS.map((day) => (
              <label key={day} className={styles.dayChip}>
                <input type="checkbox" checked={weekendDays.includes(day)} onChange={() => toggleWeekday(day)} />
                <span>{day}</span>
              </label>
            ))}
          </div>
        </div>

        <div>
          <p className={styles.sectionHeading}>{t.enabledModules}</p>
          <div className={styles.moduleList}>
            {modules.map((mod) => {
              const locked = mod.id === 'companies' || mod.id === 'auth';
              return (
                <label key={mod.id} className={styles.moduleRow}>
                  <div>
                    <div className={styles.moduleName}>{mod.name}</div>
                    <div className={styles.moduleMeta}>
                      {mod.id}
                      {mod.dependencies.length > 0 ? ` · deps: ${mod.dependencies.join(', ')}` : ''}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={enabledModules.includes(mod.id)}
                    disabled={locked}
                    onChange={() => toggleModule(mod.id)}
                  />
                </label>
              );
            })}
          </div>
        </div>

        <div className={styles.actionRow}>
          <Button type="submit" disabled={saving}>
            {t.saveSettings}
          </Button>
        </div>
      </form>

      {user.role === 'SuperAdmin' && (
        <div className={styles.dbSection}>
          <div>
            <p className={styles.sectionHeading}>{t.databaseEngineTitle}</p>
            <p className={styles.moduleMeta}>{t.databaseEngineHint}</p>
          </div>

          {dbState && (
            <div className={styles.dbStatusRow}>
              <span className={styles.moduleMeta}>{t.activeEngineLabel}</span>
              <span className={styles.dbBadge}>
                {dbState.activeAdapter} · {dbState.activeDatabase}
              </span>
            </div>
          )}

          <div className={styles.twoCol}>
            <SelectField
              id="sys-db-adapter"
              label={t.dbAdapterLabel}
              value={dbAdapter}
              onChange={(e) => setDbAdapter(e.target.value as DbAdapterKind)}
            >
              <option value="mongo">MongoDB</option>
              <option value="mysql">MySQL</option>
              <option value="memory">In-Memory (Development)</option>
            </SelectField>

            {dbAdapter === 'mongo' && (
              <TextField
                id="sys-mongo-db"
                label={t.mongoDbNameLabel}
                value={mongoDb}
                onChange={(e) => setMongoDb(e.target.value)}
              />
            )}

            {dbAdapter === 'mysql' && (
              <TextField
                id="sys-mysql-db"
                label={t.mysqlDbNameLabel}
                value={mysqlDatabase}
                onChange={(e) => setMysqlDatabase(e.target.value)}
              />
            )}
          </div>

          {dbAdapter === 'mongo' && (
            <div>
              <TextField
                id="sys-mongo-uri"
                type="password"
                label={t.mongoUriLabel}
                value={mongoUri}
                onChange={(e) => setMongoUri(e.target.value)}
                placeholder={
                  dbState?.config.uriMasked
                    ? `Saved: ${dbState.config.uriMasked}`
                    : 'mongodb+srv://user:pass@host/db'
                }
              />
              {dbState?.config.hasMongoUri && !mongoUri && (
                <p className={styles.moduleMeta}>{t.dbSavedEncryptedNotice}</p>
              )}
            </div>
          )}

          {dbAdapter === 'mysql' && (
            <>
              <div className={styles.twoCol}>
                <TextField
                  id="sys-mysql-host"
                  label={t.mysqlHostLabel}
                  value={mysqlHost}
                  onChange={(e) => setMysqlHost(e.target.value)}
                  placeholder="118.139.178.40"
                />
                <TextField
                  id="sys-mysql-port"
                  type="number"
                  label={t.mysqlPortLabel}
                  value={mysqlPort}
                  onChange={(e) => setMysqlPort(e.target.value)}
                />
              </div>
              <div className={styles.twoCol}>
                <TextField
                  id="sys-mysql-user"
                  label={t.mysqlUserLabel}
                  value={mysqlUser}
                  onChange={(e) => setMysqlUser(e.target.value)}
                  placeholder="time"
                />
                <TextField
                  id="sys-mysql-pwd"
                  type="password"
                  label={t.mysqlPasswordLabel}
                  value={mysqlPassword}
                  onChange={(e) => setMysqlPassword(e.target.value)}
                  placeholder={dbState?.config.mysqlHasPassword ? 'Saved encrypted on server' : ''}
                />
              </div>
              {dbState?.config.mysqlHasPassword && !mysqlPassword && (
                <p className={styles.moduleMeta}>{t.dbSavedEncryptedNotice}</p>
              )}
            </>
          )}

          {dbTestResult && (
            <div className={dbTestResult.ok ? styles.successBox : styles.errorBox}>{dbTestResult.message}</div>
          )}

          <div className={styles.actionRow}>
            <Button type="button" variant="secondary" disabled={dbTesting} onClick={() => void handleTestDatabase()}>
              {t.testDbButton}
            </Button>
            <Button type="button" disabled={dbSwitching} onClick={() => void handleApplyDatabase()}>
              {t.saveSwitchDbButton}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
