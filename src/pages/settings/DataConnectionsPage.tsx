import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { StatusText } from '../../components/ui/StatusText';
import type { Lang } from '../../i18n/translations';
import type {
  ConnectionHealthState,
  ConnectionTestTelemetry,
  DataConnectionsResponseDTO,
  DataMigrationReport,
  DbAdapterKind,
  Principal,
} from '../../types/api';
import styles from './DataConnectionsPage.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  onRefreshWorkspace?: () => Promise<void> | void;
}

function statusToTone(status?: ConnectionHealthState): 'success' | 'danger' | 'warning' {
  if (status === 'connected') return 'success';
  if (status === 'error') return 'danger';
  return 'warning';
}

function statusLabel(status: ConnectionHealthState | undefined, isAr: boolean): string {
  if (status === 'connected') return isAr ? 'متصل' : 'Connected';
  if (status === 'error') return isAr ? 'خطأ' : 'Error';
  return isAr ? 'غير مهيأ' : 'Not configured';
}

export function DataConnectionsPage({ lang, user, onRefreshWorkspace }: Props) {
  const isAr = lang === 'ar';
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [data, setData] = useState<DataConnectionsResponseDTO | null>(null);

  // Primary DB state (secrets always start empty)
  const [dbAdapter, setDbAdapter] = useState<DbAdapterKind>('memory');
  const [mongoDb, setMongoDb] = useState('smart_attendance');
  const [mongoUri, setMongoUri] = useState('');
  const [postgresUri, setPostgresUri] = useState('');
  const [postgresHost, setPostgresHost] = useState('127.0.0.1');
  const [postgresPort, setPostgresPort] = useState('5432');
  const [postgresDatabase, setPostgresDatabase] = useState('smart_attendance');
  const [postgresUser, setPostgresUser] = useState('postgres');
  const [postgresPassword, setPostgresPassword] = useState('');
  const [postgresTls, setPostgresTls] = useState(false);
  const [mysqlHost, setMysqlHost] = useState('127.0.0.1');
  const [mysqlPort, setMysqlPort] = useState('3306');
  const [mysqlDatabase, setMysqlDatabase] = useState('time_db');
  const [mysqlUser, setMysqlUser] = useState('');
  const [mysqlPassword, setMysqlPassword] = useState('');
  const [mysqlTls, setMysqlTls] = useState(false);
  const [dbFeedback, setDbFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [dbBusy, setDbBusy] = useState(false);
  const [confirmSwitchOpen, setConfirmSwitchOpen] = useState(false);

  // Migration state
  const [migDirection, setMigDirection] = useState<'mongo_to_postgres' | 'postgres_to_mongo'>('mongo_to_postgres');
  const [migUseActive, setMigUseActive] = useState(true);
  const [migBusy, setMigBusy] = useState(false);
  const [migError, setMigError] = useState<string | null>(null);
  const [migReport, setMigReport] = useState<DataMigrationReport | null>(null);
  const [reauthModalOpen, setReauthModalOpen] = useState(false);
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthError, setReauthError] = useState<string | null>(null);

  // Redis state (password/url always start blank)
  const [redisEnabled, setRedisEnabled] = useState(false);
  const [redisUrl, setRedisUrl] = useState('');
  const [redisHost, setRedisHost] = useState('127.0.0.1');
  const [redisPort, setRedisPort] = useState('6379');
  const [redisDb, setRedisDb] = useState('0');
  const [redisPassword, setRedisPassword] = useState('');
  const [redisTls, setRedisTls] = useState(false);
  const [redisFeedback, setRedisFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [redisBusy, setRedisBusy] = useState(false);

  // Google Sheets mirror state (privateKeyJson starts blank)
  const [sheetsEnabled, setSheetsEnabled] = useState(false);
  const [sheetsSpreadsheetId, setSheetsSpreadsheetId] = useState('');
  const [sheetsEmail, setSheetsEmail] = useState('');
  const [sheetsPrivateKeyJson, setSheetsPrivateKeyJson] = useState('');
  const [sheetsTabPrefix, setSheetsTabPrefix] = useState('SmartTime_');
  const [sheetsSyncInterval, setSheetsSyncInterval] = useState('15');
  const [sheetsFeedback, setSheetsFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [sheetsBusy, setSheetsBusy] = useState(false);

  const syncFromConfig = useCallback((res: DataConnectionsResponseDTO) => {
    setData(res);
    const cfg = res.config;
    if (!cfg) return;
    setDbAdapter(cfg.dbAdapter || res.activeAdapter || 'memory');
    setMongoDb(cfg.mongoDb || 'smart_attendance');
    setPostgresHost(cfg.postgresHost || '127.0.0.1');
    setPostgresPort(String(cfg.postgresPort || 5432));
    setPostgresDatabase(cfg.postgresDatabase || 'smart_attendance');
    setPostgresUser(cfg.postgresUser || 'postgres');
    setPostgresTls(Boolean(cfg.postgresTls));
    setMysqlHost(cfg.mysqlHost || '127.0.0.1');
    setMysqlPort(String(cfg.mysqlPort || 3306));
    setMysqlDatabase(cfg.mysqlDatabase || 'time_db');
    setMysqlUser(cfg.mysqlUser || '');
    setMysqlTls(Boolean(cfg.mysqlTls));

    setRedisEnabled(Boolean(cfg.redisEnabled));
    setRedisHost(cfg.redisHost || '127.0.0.1');
    setRedisPort(String(cfg.redisPort || 6379));
    setRedisDb(String(cfg.redisDb ?? 0));
    setRedisTls(Boolean(cfg.redisTls));

    setSheetsEnabled(Boolean(cfg.sheetsEnabled));
    setSheetsSpreadsheetId(cfg.sheetsSpreadsheetId || '');
    setSheetsEmail(cfg.sheetsServiceAccountEmail || '');
    setSheetsTabPrefix(cfg.sheetsTabPrefix || 'SmartTime_');
    setSheetsSyncInterval(String(cfg.sheetsSyncIntervalMinutes ?? 15));
  }, []);

  const loadConnections = useCallback(async () => {
    if (user.role !== 'SuperAdmin') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.getDataConnections();
      syncFromConfig(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load data connections');
    } finally {
      setLoading(false);
    }
  }, [user.role, syncFromConfig]);

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  if (user.role !== 'SuperAdmin') {
    return (
      <Card title={isAr ? 'اتصالات البيانات' : 'Data Connections'}>
        <div className={styles.feedbackErr}>
          {isAr
            ? 'يتطلب الوصول إلى صفحة اتصالات البيانات صلاحية SuperAdmin فقط.'
            : 'Data Connections is restricted strictly to SuperAdmin.'}
        </div>
      </Card>
    );
  }

  const buildDatabasePayload = (applyImmediately = false): Record<string, unknown> => ({
    adapter: dbAdapter,
    applyImmediately,
    mongoDb: mongoDb.trim() || 'smart_attendance',
    ...(mongoUri.trim() ? { mongoUri: mongoUri.trim() } : {}),
    ...(postgresUri.trim() ? { postgresUri: postgresUri.trim() } : {}),
    postgresHost: postgresHost.trim() || undefined,
    postgresPort: Number(postgresPort) || 5432,
    postgresDatabase: postgresDatabase.trim() || 'smart_attendance',
    postgresUser: postgresUser.trim() || undefined,
    ...(postgresPassword ? { postgresPassword } : {}),
    postgresTls,
    mysqlHost: mysqlHost.trim() || undefined,
    mysqlPort: Number(mysqlPort) || 3306,
    mysqlDatabase: mysqlDatabase.trim() || 'time_db',
    mysqlUser: mysqlUser.trim() || undefined,
    ...(mysqlPassword ? { mysqlPassword } : {}),
    mysqlTls,
  });

  async function handleSaveDatabase(applyImmediately: boolean) {
    setDbBusy(true);
    setDbFeedback(null);
    setConfirmSwitchOpen(false);
    try {
      const res = await api.saveDataConnection('database', buildDatabasePayload(applyImmediately));
      setMongoUri('');
      setPostgresUri('');
      setPostgresPassword('');
      setMysqlPassword('');
      setDbFeedback({
        ok: true,
        text: applyImmediately
          ? isAr
            ? `تم حفظ الإعدادات وتبديل محرك قاعدة البيانات النشط إلى ${res.activeAdapter}.`
            : `Saved and switched active database engine to ${res.activeAdapter} (${res.activeDatabase}).`
          : isAr
            ? 'تم حفظ إعدادات قاعدة البيانات مشفرة على الخادم.'
            : 'Database connection configuration saved encrypted on the server.',
      });
      await loadConnections();
      if (applyImmediately && onRefreshWorkspace) {
        await onRefreshWorkspace();
      }
    } catch (err) {
      setDbFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to save database configuration' });
    } finally {
      setDbBusy(false);
    }
  }

  async function handleTestDatabase() {
    setDbBusy(true);
    setDbFeedback(null);
    try {
      const res = await api.testDataConnection('database', buildDatabasePayload(false));
      setDbFeedback({ ok: res.ok, text: res.message });
      await loadConnections();
    } catch (err) {
      setDbFeedback({ ok: false, text: err instanceof Error ? err.message : 'Database connection test failed' });
    } finally {
      setDbBusy(false);
    }
  }

  async function handleClearDatabase() {
    setDbBusy(true);
    setDbFeedback(null);
    try {
      await api.clearDataConnection('database');
      setMongoUri('');
      setPostgresUri('');
      setPostgresPassword('');
      setMysqlPassword('');
      setDbFeedback({
        ok: true,
        text: isAr
          ? 'تم مسح بيانات اتصال قاعدة البيانات والعودة إلى التخزين المؤقت بالذاكرة.'
          : 'Cleared saved database credentials and reverted to In-Memory storage.',
      });
      await loadConnections();
    } catch (err) {
      setDbFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to clear database config' });
    } finally {
      setDbBusy(false);
    }
  }

  async function handleDryRunMigration() {
    setMigBusy(true);
    setMigError(null);
    try {
      const res = await api.dryRunDataMigration({
        direction: migDirection,
        useActiveAsSource: migUseActive,
      });
      setMigReport(res.report);
    } catch (err) {
      setMigError(err instanceof Error ? err.message : 'Migration dry run failed');
    } finally {
      setMigBusy(false);
    }
  }

  async function handleExecuteMigration() {
    if (!reauthPassword.trim()) {
      setReauthError(isAr ? 'يرجى إدخال كلمة مرور SuperAdmin.' : 'Enter your SuperAdmin password.');
      return;
    }
    setMigBusy(true);
    setReauthError(null);
    setMigError(null);
    try {
      const { reauthToken } = await api.systemVerifyPassword(reauthPassword);
      const res = await api.executeDataMigration(reauthToken, { direction: migDirection });
      setMigReport(res.report);
      setReauthModalOpen(false);
      setReauthPassword('');
    } catch (err) {
      setReauthError(err instanceof Error ? err.message : 'Migration execution failed');
    } finally {
      setMigBusy(false);
    }
  }

  const buildRedisPayload = () => ({
    enabled: redisEnabled,
    ...(redisUrl.trim() ? { url: redisUrl.trim() } : {}),
    host: redisHost.trim() || undefined,
    port: Number(redisPort) || 6379,
    db: Number(redisDb) || 0,
    ...(redisPassword ? { password: redisPassword } : {}),
    tls: redisTls,
  });

  async function handleSaveRedis() {
    setRedisBusy(true);
    setRedisFeedback(null);
    try {
      const res = await api.saveDataConnection('redis', buildRedisPayload());
      setRedisUrl('');
      setRedisPassword('');
      setRedisFeedback({
        ok: true,
        text:
          res.cacheStats?.connected
            ? isAr
              ? 'تم حفظ إعدادات Redis والاتصال نشط الآن.'
              : `Redis configuration saved and connected (${res.cacheStats.latencyMs ?? 0}ms).`
            : isAr
              ? 'تم حفظ الإعدادات. في حال تعذر الوصول إلى Redis سيعمل التخزين المؤقت بالذاكرة تلقائياً.'
              : 'Redis settings saved. Cache falls back to in-memory automatically if Redis is unreachable.',
      });
      await loadConnections();
    } catch (err) {
      setRedisFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to save Redis settings' });
    } finally {
      setRedisBusy(false);
    }
  }

  async function handleTestRedis() {
    setRedisBusy(true);
    setRedisFeedback(null);
    try {
      const res = await api.testDataConnection('redis', buildRedisPayload());
      setRedisFeedback({ ok: res.ok, text: res.message });
      await loadConnections();
    } catch (err) {
      setRedisFeedback({ ok: false, text: err instanceof Error ? err.message : 'Redis test failed' });
    } finally {
      setRedisBusy(false);
    }
  }

  async function handleClearRedis() {
    setRedisBusy(true);
    setRedisFeedback(null);
    try {
      await api.clearDataConnection('redis');
      setRedisUrl('');
      setRedisPassword('');
      setRedisFeedback({
        ok: true,
        text: isAr ? 'تم مسح إعدادات Redis والعودة للتخزين بالذاكرة.' : 'Cleared Redis credentials; using memory fallback.',
      });
      await loadConnections();
    } catch (err) {
      setRedisFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to clear Redis settings' });
    } finally {
      setRedisBusy(false);
    }
  }

  const buildSheetsPayload = () => ({
    enabled: sheetsEnabled,
    spreadsheetId: sheetsSpreadsheetId.trim() || undefined,
    serviceAccountEmail: sheetsEmail.trim() || undefined,
    ...(sheetsPrivateKeyJson.trim() ? { privateKeyJson: sheetsPrivateKeyJson.trim() } : {}),
    tabPrefix: sheetsTabPrefix.trim() || 'SmartTime_',
    syncIntervalMinutes: Math.max(1, Number(sheetsSyncInterval) || 15),
  });

  async function handleSaveSheets() {
    setSheetsBusy(true);
    setSheetsFeedback(null);
    try {
      await api.saveDataConnection('google_sheets', buildSheetsPayload());
      setSheetsPrivateKeyJson('');
      setSheetsFeedback({
        ok: true,
        text: isAr
          ? 'تم حفظ إعدادات مزامنة Google Sheets مشفرة على الخادم.'
          : 'Google Sheets mirror connection saved encrypted on the server.',
      });
      await loadConnections();
    } catch (err) {
      setSheetsFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to save Google Sheets config' });
    } finally {
      setSheetsBusy(false);
    }
  }

  async function handleTestSheets() {
    setSheetsBusy(true);
    setSheetsFeedback(null);
    try {
      const res = await api.testDataConnection('google_sheets', buildSheetsPayload());
      setSheetsFeedback({ ok: res.ok, text: res.message });
      await loadConnections();
    } catch (err) {
      setSheetsFeedback({ ok: false, text: err instanceof Error ? err.message : 'Google Sheets test failed' });
    } finally {
      setSheetsBusy(false);
    }
  }

  async function handleClearSheets() {
    setSheetsBusy(true);
    setSheetsFeedback(null);
    try {
      await api.clearDataConnection('google_sheets');
      setSheetsPrivateKeyJson('');
      setSheetsFeedback({
        ok: true,
        text: isAr ? 'تم مسح إعدادات Google Sheets.' : 'Cleared Google Sheets mirror configuration.',
      });
      await loadConnections();
    } catch (err) {
      setSheetsFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to clear Google Sheets config' });
    } finally {
      setSheetsBusy(false);
    }
  }

  const cfg = data?.config ?? null;
  const dbTelemetry: ConnectionTestTelemetry | undefined = cfg?.tests?.database;
  const redisTelemetry: ConnectionTestTelemetry | undefined = cfg?.tests?.redis;
  const sheetsTelemetry: ConnectionTestTelemetry | undefined = cfg?.tests?.googleSheets;
  const cacheStats = data?.cacheStats;

  const dbStatus: ConnectionHealthState =
    dbTelemetry?.status ?? (data?.activeAdapter && data.activeAdapter !== 'memory' ? 'connected' : 'not_configured');
  const redisStatus: ConnectionHealthState =
    redisTelemetry?.status ?? (cacheStats?.connected ? 'connected' : cfg?.redisEnabled ? 'error' : 'not_configured');
  const sheetsStatus: ConnectionHealthState =
    sheetsTelemetry?.status ?? (cfg?.sheetsEnabled && cfg?.sheetsSpreadsheetId ? 'connected' : 'not_configured');

  return (
    <div className={styles.stack}>
      <div className={styles.summaryBar}>
        <div className={styles.summaryMeta}>
          <span>{isAr ? 'المحرك النشط:' : 'Active database:'}</span>
          <strong className={styles.mono}>{data?.activeAdapter ?? '—'}</strong>
          <span>·</span>
          <span className={styles.mono}>{data?.activeDatabase ?? '—'}</span>
          <span>·</span>
          <span>{isAr ? 'ذاكرة التخزين المؤقت:' : 'Cache:'}</span>
          <strong className={styles.mono}>
            {cacheStats?.adapter ?? 'memory'}
            {cacheStats?.fallbackActive ? ' (fallback)' : ''}
          </strong>
        </div>
        <Button type="button" variant="secondary" size="sm" disabled={loading} onClick={() => void loadConnections()}>
          {isAr ? 'تحديث' : 'Refresh'}
        </Button>
      </div>

      {loadError && <div className={styles.feedbackErr}>{loadError}</div>}

      {/* Card 1: Primary Database + MongoDB <-> PostgreSQL JSONL Migration */}
      <Card
        title={isAr ? 'قاعدة البيانات الرئيسية' : 'Primary Database'}
        subtitle={
          isAr
            ? 'تهيئة MongoDB أو PostgreSQL أو MySQL وتبديل محرك البيانات النشط وأداة الترحيل الآمن.'
            : 'Configure Memory, MongoDB, PostgreSQL, or MySQL, test connectivity, and migrate between MongoDB and PostgreSQL.'
        }
        action={
          <div className={styles.cardHeaderRight}>
            {dbTelemetry?.latencyMs != null && (
              <span className={styles.latencyText}>{dbTelemetry.latencyMs} ms</span>
            )}
            <StatusText tone={statusToTone(dbStatus)} label={statusLabel(dbStatus, isAr)} />
          </div>
        }
      >
        {cfg?.envOverrides?.database && (
          <div className={styles.envNotice}>
            {isAr
              ? 'ملاحظة: توجد متغيرات بيئة (ENV) لقاعدة البيانات على مستوى الخادم.'
              : 'Environment override active: server-level database ENV variables detected alongside saved settings.'}
          </div>
        )}

        <div className={styles.fieldGrid}>
          <SelectField
            id="dc-db-adapter"
            label={isAr ? 'محرك قاعدة البيانات' : 'Database Engine'}
            value={dbAdapter}
            onChange={(e) => {
              setDbAdapter(e.target.value as DbAdapterKind);
              setConfirmSwitchOpen(false);
            }}
          >
            <option value="memory">In-Memory (Development)</option>
            <option value="mongo">MongoDB</option>
            <option value="postgres">PostgreSQL</option>
            <option value="mysql">MySQL</option>
          </SelectField>

          {dbAdapter === 'mongo' && (
            <TextField
              id="dc-mongo-db"
              label={isAr ? 'اسم قاعدة بيانات MongoDB' : 'MongoDB Database Name'}
              value={mongoDb}
              onChange={(e) => setMongoDb(e.target.value)}
            />
          )}

          {dbAdapter === 'postgres' && (
            <TextField
              id="dc-pg-db"
              label={isAr ? 'اسم قاعدة بيانات PostgreSQL' : 'PostgreSQL Database'}
              value={postgresDatabase}
              onChange={(e) => setPostgresDatabase(e.target.value)}
            />
          )}

          {dbAdapter === 'mysql' && (
            <TextField
              id="dc-mysql-db"
              label={isAr ? 'اسم قاعدة بيانات MySQL' : 'MySQL Database'}
              value={mysqlDatabase}
              onChange={(e) => setMysqlDatabase(e.target.value)}
            />
          )}
        </div>

        {dbAdapter === 'mongo' && (
          <div style={{ marginTop: 12 }}>
            <TextField
              id="dc-mongo-uri"
              type="password"
              label={isAr ? 'رابط اتصال MongoDB (سري)' : 'MongoDB Connection URI (secret)'}
              value={mongoUri}
              onChange={(e) => setMongoUri(e.target.value)}
              placeholder={
                cfg?.uriMasked ? `Saved: ${cfg.uriMasked}` : 'mongodb+srv://user:password@cluster.example/smart_attendance'
              }
            />
            {cfg?.hasMongoUri && !mongoUri && (
              <div className={styles.secretHint}>
                {isAr ? 'تم حفظ الرابط مشفراً على الخادم — اترك الحقل فارغاً للإبقاء عليه.' : 'Encrypted on server — leave blank to keep existing URI.'}
              </div>
            )}
          </div>
        )}

        {dbAdapter === 'postgres' && (
          <div className={styles.stack} style={{ marginTop: 12 }}>
            <div>
              <TextField
                id="dc-pg-uri"
                type="password"
                label={isAr ? 'رابط PostgreSQL الكامل (اختياري، يتجاوز الحقول أدناه)' : 'PostgreSQL Connection URI (optional, overrides host/port)'}
                value={postgresUri}
                onChange={(e) => setPostgresUri(e.target.value)}
                placeholder={
                  cfg?.postgresUriMasked
                    ? `Saved: ${cfg.postgresUriMasked}`
                    : 'postgresql://postgres:password@host:5432/smart_attendance'
                }
              />
              {cfg?.postgresHasUri && !postgresUri && (
                <div className={styles.secretHint}>
                  {isAr ? 'الرابط محفوظ مشفراً — اتركه فارغاً للإبقاء عليه.' : 'Encrypted URI saved — leave blank to keep existing.'}
                </div>
              )}
            </div>
            <div className={styles.fieldGrid}>
              <TextField
                id="dc-pg-host"
                label={isAr ? 'المضيف (Host)' : 'Host'}
                value={postgresHost}
                onChange={(e) => setPostgresHost(e.target.value)}
                placeholder="127.0.0.1"
              />
              <TextField
                id="dc-pg-port"
                type="number"
                label={isAr ? 'المنفذ (Port)' : 'Port'}
                value={postgresPort}
                onChange={(e) => setPostgresPort(e.target.value)}
              />
              <TextField
                id="dc-pg-user"
                label={isAr ? 'المستخدم (User)' : 'User'}
                value={postgresUser}
                onChange={(e) => setPostgresUser(e.target.value)}
              />
              <TextField
                id="dc-pg-pwd"
                type="password"
                label={isAr ? 'كلمة المرور (سرية)' : 'Password (secret)'}
                value={postgresPassword}
                onChange={(e) => setPostgresPassword(e.target.value)}
                placeholder={cfg?.postgresHasPassword ? 'Saved encrypted — leave blank to keep' : ''}
              />
            </div>
            <label className={styles.checkboxRow}>
              <input
                id="dc-pg-tls"
                type="checkbox"
                checked={postgresTls}
                onChange={(e) => setPostgresTls(e.target.checked)}
              />
              <span>{isAr ? 'تفعيل اتصال TLS / SSL' : 'Require TLS / SSL'}</span>
            </label>
          </div>
        )}

        {dbAdapter === 'mysql' && (
          <div className={styles.stack} style={{ marginTop: 12 }}>
            <div className={styles.fieldGrid}>
              <TextField
                id="dc-mysql-host"
                label={isAr ? 'المضيف (Host)' : 'Host'}
                value={mysqlHost}
                onChange={(e) => setMysqlHost(e.target.value)}
              />
              <TextField
                id="dc-mysql-port"
                type="number"
                label={isAr ? 'المنفذ (Port)' : 'Port'}
                value={mysqlPort}
                onChange={(e) => setMysqlPort(e.target.value)}
              />
              <TextField
                id="dc-mysql-user"
                label={isAr ? 'المستخدم (User)' : 'User'}
                value={mysqlUser}
                onChange={(e) => setMysqlUser(e.target.value)}
              />
              <TextField
                id="dc-mysql-pwd"
                type="password"
                label={isAr ? 'كلمة المرور (سرية)' : 'Password (secret)'}
                value={mysqlPassword}
                onChange={(e) => setMysqlPassword(e.target.value)}
                placeholder={cfg?.mysqlHasPassword ? 'Saved encrypted — leave blank to keep' : ''}
              />
            </div>
            <label className={styles.checkboxRow}>
              <input
                id="dc-mysql-tls"
                type="checkbox"
                checked={mysqlTls}
                onChange={(e) => setMysqlTls(e.target.checked)}
              />
              <span>{isAr ? 'تفعيل اتصال TLS / SSL' : 'Require TLS / SSL'}</span>
            </label>
          </div>
        )}

        <div className={styles.telemetryRow}>
          <span>{isAr ? 'آخر اختبار:' : 'Last test:'}</span>
          <span className={styles.mono}>{dbTelemetry?.testedAtUtc || (isAr ? 'لم يختبر بعد' : 'Never')}</span>
          <span>·</span>
          <span>{dbTelemetry?.message || (isAr ? 'جاهز للاختبار' : 'Ready to test')}</span>
        </div>

        {dbFeedback && (
          <div className={dbFeedback.ok ? styles.feedbackOk : styles.feedbackErr}>{dbFeedback.text}</div>
        )}

        {confirmSwitchOpen && (
          <div className={styles.warningBanner}>
            <div>
              {isAr
                ? `تأكيد تبديل المحرك النشط إلى "${dbAdapter}"؟ تأكد من نجاح اختبار الاتصال وترحيل البيانات قبل التبديل في بيئة الإنتاج.`
                : `Confirm switching the live active engine from "${data?.activeAdapter}" to "${dbAdapter}"? Run Test Connection and migrate existing data before switching production traffic.`}
            </div>
            <div className={styles.actionsRow} style={{ marginTop: 0 }}>
              <Button type="button" size="sm" disabled={dbBusy} onClick={() => void handleSaveDatabase(true)}>
                {isAr ? 'تأكيد والتبديل الآن' : 'Confirm Switch'}
              </Button>
              <Button type="button" size="sm" variant="secondary" disabled={dbBusy} onClick={() => setConfirmSwitchOpen(false)}>
                {isAr ? 'إلغاء' : 'Cancel'}
              </Button>
            </div>
          </div>
        )}

        <div className={styles.actionsRow}>
          <Button type="button" disabled={dbBusy} onClick={() => void handleSaveDatabase(false)}>
            {isAr ? 'حفظ' : 'Save'}
          </Button>
          <Button type="button" variant="secondary" disabled={dbBusy} onClick={() => void handleTestDatabase()}>
            {isAr ? 'اختبار الاتصال' : 'Test connection'}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={dbBusy}
            onClick={() => {
              if (dbAdapter !== data?.activeAdapter) {
                setConfirmSwitchOpen(true);
              } else {
                void handleSaveDatabase(true);
              }
            }}
          >
            {isAr ? 'حفظ وتبديل المحرك النشط' : 'Save & Switch Active DB'}
          </Button>
          <Button type="button" variant="secondary" disabled={dbBusy} onClick={() => void handleClearDatabase()}>
            {isAr ? 'مسح' : 'Clear'}
          </Button>
        </div>

        {/* MongoDB <-> PostgreSQL JSON Lines (NDJSON) Migration Tool */}
        <div className={styles.migrationBox}>
          <div>
            <h3 className={styles.sectionTitle}>
              {isAr ? 'أداة ترحيل البيانات MongoDB ↔ PostgreSQL (NDJSON)' : 'MongoDB ↔ PostgreSQL JSON Lines (NDJSON) Migration'}
            </h3>
            <p className={styles.sectionSub}>
              {isAr
                ? 'معاينة الأعداد وبصمة التحقق SHA-256 وخطة التراجع قبل تنفيذ الترحيل مع نسخة احتياطية إلزامية.'
                : 'Preview per-collection counts, SHA-256 verification checksums, and rollback steps via Dry Run before executing with an automatic snapshot backup.'}
            </p>
          </div>

          <div className={styles.fieldGrid}>
            <SelectField
              id="dc-mig-direction"
              label={isAr ? 'اتجاه الترحيل' : 'Migration Direction'}
              value={migDirection}
              onChange={(e) => setMigDirection(e.target.value as 'mongo_to_postgres' | 'postgres_to_mongo')}
            >
              <option value="mongo_to_postgres">MongoDB → PostgreSQL</option>
              <option value="postgres_to_mongo">PostgreSQL → MongoDB</option>
            </SelectField>
            <div style={{ alignSelf: 'end', paddingBottom: 8 }}>
              <label className={styles.checkboxRow}>
                <input
                  id="dc-mig-active-source"
                  type="checkbox"
                  checked={migUseActive}
                  onChange={(e) => setMigUseActive(e.target.checked)}
                />
                <span>
                  {isAr
                    ? 'في المعاينة التجريبية (Dry run): استخدام المحرك النشط كمصدر'
                    : 'For Dry Run: inspect active store as source'}
                </span>
              </label>
            </div>
          </div>

          <div className={styles.actionsRow} style={{ marginTop: 0 }}>
            <Button type="button" variant="secondary" disabled={migBusy} onClick={() => void handleDryRunMigration()}>
              {isAr ? 'معاينة تجريبية (Dry Run)' : 'Dry Run'}
            </Button>
            <Button
              type="button"
              disabled={migBusy}
              onClick={() => {
                setReauthError(null);
                setReauthPassword('');
                setReauthModalOpen(true);
              }}
            >
              {isAr ? 'تنفيذ الترحيل (يتطلب كلمة المرور)' : 'Execute Migration'}
            </Button>
          </div>

          {migError && <div className={styles.feedbackErr}>{migError}</div>}

          {migReport && (
            <div className={styles.stack}>
              <div className={styles.telemetryRow}>
                <strong>{migReport.dryRun ? 'DRY RUN' : 'EXECUTED'}</strong>
                <span>·</span>
                <span className={styles.mono}>{migReport.sourceAdapter} → {migReport.targetAdapter}</span>
                <span>·</span>
                <span className={styles.mono}>Records: {migReport.totalSourceRecords} → {migReport.totalTargetRecords}</span>
                <span>·</span>
                <span className={styles.mono}>SHA-256: {migReport.overallSha256.slice(0, 16)}…</span>
                {migReport.rollbackBackupId && (
                  <>
                    <span>·</span>
                    <span className={styles.mono}>Backup: {migReport.rollbackBackupId}</span>
                  </>
                )}
              </div>

              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>{isAr ? 'المجموعة' : 'Collection'}</th>
                      <th>{isAr ? 'المصدر' : 'Source'}</th>
                      <th>{isAr ? 'الهدف' : 'Target'}</th>
                      <th>{isAr ? 'متحقق' : 'Verified'}</th>
                      <th>SHA-256</th>
                    </tr>
                  </thead>
                  <tbody>
                    {migReport.collections.map((c) => (
                      <tr key={c.collection}>
                        <td className={styles.mono}>{c.collection}</td>
                        <td className={styles.mono}>{c.sourceCount}</td>
                        <td className={styles.mono}>{c.targetCount}</td>
                        <td>{c.verified ? (isAr ? 'نعم' : 'Yes') : (isAr ? 'اختلاف' : 'Mismatch')}</td>
                        <td className={styles.mono}>{c.sha256.slice(0, 14)}…</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {migReport.ndjsonPreviewSample && (
                <div>
                  <div className={styles.metricLabel}>
                    {isAr ? 'عينة JSON Lines (NDJSON)' : 'Sample NDJSON Preview'}
                  </div>
                  <pre className={styles.previewPre}>{migReport.ndjsonPreviewSample}</pre>
                </div>
              )}

              {migReport.rollbackPlan.length > 0 && (
                <div>
                  <div className={styles.metricLabel}>{isAr ? 'خطة التراجع الآمن' : 'Rollback Plan'}</div>
                  <ul className={styles.planList}>
                    {migReport.rollbackPlan.map((step, idx) => (
                      <li key={idx}>{step}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </Card>

      {/* Card 2: Redis Cache */}
      <Card
        title={isAr ? 'ذاكرة التخزين المؤقت Redis' : 'Redis Cache'}
        subtitle={
          isAr
            ? 'تسريع القوائم والجلسات والأقفال مع العودة التلقائية للذاكرة عند التعطل. مستبعدة: المستندات والملفات والأسرار.'
            : 'Read-through cache & rate/job locks with automatic memory fallback. Blocked from cache: documents, binaries, secrets, tokens, previews.'
        }
        action={
          <div className={styles.cardHeaderRight}>
            {(redisTelemetry?.latencyMs ?? cacheStats?.latencyMs) != null && (
              <span className={styles.latencyText}>
                {redisTelemetry?.latencyMs ?? cacheStats?.latencyMs} ms
              </span>
            )}
            <StatusText tone={statusToTone(redisStatus)} label={statusLabel(redisStatus, isAr)} />
          </div>
        }
      >
        {cfg?.envOverrides?.redis && (
          <div className={styles.envNotice}>
            {isAr
              ? 'ملاحظة: توجد إعدادات REDIS_URL / REDIS_HOST في متغيرات البيئة.'
              : 'Environment override active: REDIS_URL or REDIS_HOST detected in environment.'}
          </div>
        )}

        {cacheStats && (
          <div className={styles.metricStrip}>
            <div className={styles.metricCell}>
              <div className={styles.metricLabel}>{isAr ? 'الوضع النشط' : 'Active Backend'}</div>
              <div className={styles.metricValue}>
                {cacheStats.adapter}
                {cacheStats.fallbackActive ? ' (fallback)' : ''}
              </div>
            </div>
            <div className={styles.metricCell}>
              <div className={styles.metricLabel}>{isAr ? 'إصابات (Hits)' : 'Hits'}</div>
              <div className={styles.metricValue}>{cacheStats.hits}</div>
            </div>
            <div className={styles.metricCell}>
              <div className={styles.metricLabel}>{isAr ? 'إخفاقات (Misses)' : 'Misses'}</div>
              <div className={styles.metricValue}>{cacheStats.misses}</div>
            </div>
            <div className={styles.metricCell}>
              <div className={styles.metricLabel}>{isAr ? 'معدل الإصابة' : 'Hit Rate'}</div>
              <div className={styles.metricValue}>{cacheStats.hitRate}%</div>
            </div>
            <div className={styles.metricCell}>
              <div className={styles.metricLabel}>{isAr ? 'الأخطاء' : 'Errors'}</div>
              <div className={styles.metricValue}>{cacheStats.errors}</div>
            </div>
          </div>
        )}

        <label className={styles.checkboxRow} style={{ marginBottom: 12 }}>
          <input
            id="dc-redis-enabled"
            type="checkbox"
            checked={redisEnabled}
            onChange={(e) => setRedisEnabled(e.target.checked)}
          />
          <span>{isAr ? 'تفعيل Redis (مع التراجع التلقائي للذاكرة عند الانقطاع)' : 'Enable Redis cache (automatic in-memory fallback if offline)'}</span>
        </label>

        <div className={styles.stack}>
          <div>
            <TextField
              id="dc-redis-url"
              type="password"
              label={isAr ? 'رابط Redis (اختياري، سري)' : 'Redis URL (optional, secret)'}
              value={redisUrl}
              onChange={(e) => setRedisUrl(e.target.value)}
              placeholder={cfg?.redisUrlMasked ? `Saved: ${cfg.redisUrlMasked}` : 'rediss://default:password@host:6379/0'}
            />
            {cfg?.redisHasUrl && !redisUrl && (
              <div className={styles.secretHint}>
                {isAr ? 'الرابط محفوظ مشفراً — اتركه فارغاً للإبقاء عليه.' : 'Encrypted URL saved — leave blank to keep existing.'}
              </div>
            )}
          </div>
          <div className={styles.fieldGrid}>
            <TextField
              id="dc-redis-host"
              label={isAr ? 'المضيف (Host)' : 'Host'}
              value={redisHost}
              onChange={(e) => setRedisHost(e.target.value)}
              placeholder="127.0.0.1"
            />
            <TextField
              id="dc-redis-port"
              type="number"
              label={isAr ? 'المنفذ (Port)' : 'Port'}
              value={redisPort}
              onChange={(e) => setRedisPort(e.target.value)}
            />
            <TextField
              id="dc-redis-db"
              type="number"
              label={isAr ? 'رقم قاعدة Redis (DB)' : 'DB Index'}
              value={redisDb}
              onChange={(e) => setRedisDb(e.target.value)}
            />
            <TextField
              id="dc-redis-pwd"
              type="password"
              label={isAr ? 'كلمة المرور (سرية)' : 'Password (secret)'}
              value={redisPassword}
              onChange={(e) => setRedisPassword(e.target.value)}
              placeholder={cfg?.redisHasPassword ? 'Saved encrypted — leave blank to keep' : ''}
            />
          </div>
          <label className={styles.checkboxRow}>
            <input
              id="dc-redis-tls"
              type="checkbox"
              checked={redisTls}
              onChange={(e) => setRedisTls(e.target.checked)}
            />
            <span>{isAr ? 'تفعيل اتصال TLS / SSL' : 'Require TLS / SSL'}</span>
          </label>
        </div>

        <div className={styles.telemetryRow}>
          <span>{isAr ? 'آخر اختبار:' : 'Last test:'}</span>
          <span className={styles.mono}>{redisTelemetry?.testedAtUtc || (isAr ? 'لم يختبر بعد' : 'Never')}</span>
          <span>·</span>
          <span>{redisTelemetry?.message || cacheStats?.lastError || (isAr ? 'جاهز للاختبار' : 'Ready to test')}</span>
        </div>

        {redisFeedback && (
          <div className={redisFeedback.ok ? styles.feedbackOk : styles.feedbackErr}>{redisFeedback.text}</div>
        )}

        <div className={styles.actionsRow}>
          <Button type="button" disabled={redisBusy} onClick={() => void handleSaveRedis()}>
            {isAr ? 'حفظ' : 'Save'}
          </Button>
          <Button type="button" variant="secondary" disabled={redisBusy} onClick={() => void handleTestRedis()}>
            {isAr ? 'اختبار الاتصال' : 'Test connection'}
          </Button>
          <Button type="button" variant="secondary" disabled={redisBusy} onClick={() => void handleClearRedis()}>
            {isAr ? 'مسح' : 'Clear'}
          </Button>
        </div>
      </Card>

      {/* Card 3: Google Sheets Mirror */}
      <Card
        title={isAr ? 'مرآة جداول بيانات Google (Google Sheets Mirror)' : 'Google Sheets Mirror'}
        subtitle={
          isAr
            ? 'اتصال مزامنة احتياطية مجدولة للقراءة فقط مع تشفير مفتاح حساب الخدمة في الخادم.'
            : 'Scheduled read-only backup mirror connection with encrypted Google Service Account credentials at rest.'
        }
        action={
          <div className={styles.cardHeaderRight}>
            {sheetsTelemetry?.latencyMs != null && (
              <span className={styles.latencyText}>{sheetsTelemetry.latencyMs} ms</span>
            )}
            <StatusText tone={statusToTone(sheetsStatus)} label={statusLabel(sheetsStatus, isAr)} />
          </div>
        }
      >
        {cfg?.envOverrides?.googleSheets && (
          <div className={styles.envNotice}>
            {isAr
              ? 'ملاحظة: توجد متغيرات بيئة (ENV) لإعدادات Google Sheets.'
              : 'Environment override active: GOOGLE_SHEETS_* variables detected in environment.'}
          </div>
        )}

        <label className={styles.checkboxRow} style={{ marginBottom: 12 }}>
          <input
            id="dc-sheets-enabled"
            type="checkbox"
            checked={sheetsEnabled}
            onChange={(e) => setSheetsEnabled(e.target.checked)}
          />
          <span>{isAr ? 'تفعيل مرآة Google Sheets المجدولة' : 'Enable scheduled Google Sheets mirror'}</span>
        </label>

        <div className={styles.fieldGrid}>
          <TextField
            id="dc-sheets-id"
            label={isAr ? 'معرّف جدول البيانات (Spreadsheet ID)' : 'Spreadsheet ID'}
            value={sheetsSpreadsheetId}
            onChange={(e) => setSheetsSpreadsheetId(e.target.value)}
            placeholder="1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"
          />
          <TextField
            id="dc-sheets-email"
            label={isAr ? 'بريد حساب الخدمة (Service Account Email)' : 'Service Account Email'}
            value={sheetsEmail}
            onChange={(e) => setSheetsEmail(e.target.value)}
            placeholder="mirror-sync@project-id.iam.gserviceaccount.com"
          />
          <TextField
            id="dc-sheets-prefix"
            label={isAr ? 'بادئة أوراق الجدول (Tab Prefix)' : 'Tab Prefix'}
            value={sheetsTabPrefix}
            onChange={(e) => setSheetsTabPrefix(e.target.value)}
          />
          <TextField
            id="dc-sheets-interval"
            type="number"
            label={isAr ? 'فاصل المزامنة (بالدقائق)' : 'Sync Interval (minutes)'}
            value={sheetsSyncInterval}
            onChange={(e) => setSheetsSyncInterval(e.target.value)}
          />
        </div>

        <div style={{ marginTop: 12 }}>
          <TextAreaField
            id="dc-sheets-key"
            label={isAr ? 'مفتاح حساب الخدمة JSON (سري)' : 'Service Account Private Key JSON (secret)'}
            value={sheetsPrivateKeyJson}
            onChange={(e) => setSheetsPrivateKeyJson(e.target.value)}
            placeholder={
              cfg?.sheetsHasPrivateKey
                ? 'Saved encrypted on server — leave blank to keep existing key'
                : '{"type": "service_account", "private_key": "-----BEGIN PRIVATE KEY-----..."}'
            }
          />
        </div>

        <div className={styles.telemetryRow}>
          <span>{isAr ? 'آخر اختبار:' : 'Last test:'}</span>
          <span className={styles.mono}>{sheetsTelemetry?.testedAtUtc || (isAr ? 'لم يختبر بعد' : 'Never')}</span>
          <span>·</span>
          <span>{sheetsTelemetry?.message || (isAr ? 'جاهز للاختبار' : 'Ready to test')}</span>
        </div>

        {sheetsFeedback && (
          <div className={sheetsFeedback.ok ? styles.feedbackOk : styles.feedbackErr}>{sheetsFeedback.text}</div>
        )}

        <div className={styles.actionsRow}>
          <Button type="button" disabled={sheetsBusy} onClick={() => void handleSaveSheets()}>
            {isAr ? 'حفظ' : 'Save'}
          </Button>
          <Button type="button" variant="secondary" disabled={sheetsBusy} onClick={() => void handleTestSheets()}>
            {isAr ? 'اختبار الاتصال' : 'Test connection'}
          </Button>
          <Button type="button" variant="secondary" disabled={sheetsBusy} onClick={() => void handleClearSheets()}>
            {isAr ? 'مسح' : 'Clear'}
          </Button>
        </div>
      </Card>

      <Modal
        open={reauthModalOpen}
        title={isAr ? 'تأكيد تنفيذ ترحيل البيانات' : 'Confirm Database Migration'}
        subtitle={
          isAr
            ? 'أدخل كلمة مرور SuperAdmin لتفويض الترحيل وأخذ نسخة احتياطية قبل التنفيذ.'
            : 'Re-enter your SuperAdmin password to authorize migration with an automatic pre-migration snapshot.'
        }
        onClose={() => setReauthModalOpen(false)}
      >
        <div className={styles.stack}>
          <TextField
            id="dc-mig-reauth-password"
            type="password"
            label={isAr ? 'كلمة مرور SuperAdmin' : 'SuperAdmin Password'}
            value={reauthPassword}
            onChange={(e) => setReauthPassword(e.target.value)}
          />
          {reauthError && <div className={styles.feedbackErr}>{reauthError}</div>}
          <div className={styles.actionsRow}>
            <Button type="button" disabled={migBusy} onClick={() => void handleExecuteMigration()}>
              {isAr ? 'تأكيد وتنفيذ الترحيل' : 'Verify & Execute Migration'}
            </Button>
            <Button type="button" variant="secondary" disabled={migBusy} onClick={() => setReauthModalOpen(false)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
