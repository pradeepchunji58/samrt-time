import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Database,
  ExternalLink,
  FileSpreadsheet,
  FolderLock,
  Layers,
  RefreshCw,
} from 'lucide-react';
import { api, type ApiError } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { Table, type Column } from '../../components/ui/Table';
import { DuckDbConnectionPanel } from '../../components/settings/DuckDbConnectionPanel';
import type { Lang } from '../../i18n/translations';
import type {
  ConnectionFailureType,
  ConnectionHealthState,
  ConnectionItemKey,
  ConnectionTestStepDTO,
  ConnectionTestTelemetry,
  ConnectionsDiagnoseResponseDTO,
  DataConnectionsResponseDTO,
  DataMigrationReport,
  DbAdapterKind,
  ItemCheckHistoryEntryDTO,
  LiveConnectionChipDTO,
  LiveConnectionsStatusDTO,
  Principal,
  SafeSwitchVerificationDTO,
  SchemaDiffReportDTO,
} from '../../types/api';
import styles from './DataConnectionsPage.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  onNavigate?: (path: string) => void;
  onRefreshWorkspace?: () => Promise<void> | void;
}

interface ItemFeedback {
  ok: boolean;
  text: string;
  errorType?: ConnectionFailureType;
  advice?: string;
  steps?: ConnectionTestStepDTO[];
}

type TreeGroupId = 'databases' | 'cache' | 'mirrors';

function dotClassForStatus(status?: ConnectionHealthState): string {
  if (status === 'connected') return styles.dotConnected;
  if (status === 'degraded') return styles.dotDegraded;
  if (status === 'error') return styles.dotError;
  return styles.dotOff;
}

function chipClassForStatus(status?: ConnectionHealthState): string {
  if (status === 'connected') return styles.chipConnected;
  if (status === 'degraded') return styles.chipDegraded;
  if (status === 'error') return styles.chipError;
  return styles.chipOff;
}

function chipStateClass(status?: ConnectionHealthState): string {
  if (status === 'connected') return styles.chipStateConnected;
  if (status === 'degraded') return styles.chipStateDegraded;
  if (status === 'error') return styles.chipStateError;
  return styles.chipStateOff;
}

function historyBadgeClass(status: ConnectionHealthState): string {
  if (status === 'connected') return styles.badgeOk;
  if (status === 'degraded') return styles.badgeWarn;
  if (status === 'error') return styles.badgeErr;
  return styles.badgeMuted;
}

function statusLabelText(status: ConnectionHealthState | undefined, isAr: boolean, itemKey?: ConnectionItemKey): string {
  if (status === 'connected') return isAr ? 'متصل' : 'Connected';
  if (status === 'degraded') return isAr ? 'بطيء' : 'Slow';
  if (status === 'error') return isAr ? 'خطأ' : 'Error';
  if (itemKey === 'redis') return isAr ? 'متوقف' : 'Cache off';
  return isAr ? 'غير مهيأ' : 'Not configured';
}

function formatStepName(step: ConnectionTestStepDTO['step'], isAr: boolean): string {
  switch (step) {
    case 'dns':
      return isAr ? 'تحليل DNS' : 'DNS lookup';
    case 'tcp':
      return isAr ? 'اتصال TCP' : 'TCP connect';
    case 'tls':
      return isAr ? 'مصافحة TLS' : 'TLS handshake';
    case 'auth':
      return isAr ? 'المصادقة' : 'Authentication';
    case 'ping':
      return 'PING';
    case 'write_read_del':
      return 'SET / GET / DEL';
    case 'select_1':
      return 'SELECT 1';
    case 'tx_write_rollback':
      return isAr ? 'كتابة وتراجع المعاملة' : 'TX write + rollback';
    case 'connect':
      return isAr ? 'الاتصال بقاعدة البيانات' : 'Connect to database';
    case 'lock':
      return isAr ? 'حجز قفل الترحيل' : 'Acquire migration lock';
    case 'inspect':
      return isAr ? 'فحص البنية الحالية' : 'Inspect database schema';
    case 'migrate':
      return isAr ? 'ترحيل البنية' : 'Migrate schema';
    case 'baseline':
      return isAr ? 'تسجيل خط الأساس' : 'Record schema baseline';
    case 'adopt':
      return isAr ? 'فحص/اعتماد البنية الحالية' : 'Inspect / adopt existing schema';
    case 'seed_copy':
      return isAr ? 'نسخ/تهيئة السجلات' : 'Copy / seed core records';
    case 'smoke_demo':
      return isAr ? 'اختبار دخول DEMO' : 'DEMO login smoke test';
    case 'smoke_tdc':
      return isAr ? 'اختبار دخول TDC' : 'TDC login smoke test';
    case 'switch':
      return isAr ? 'تبديل الاتصال النشط' : 'Switch active database';
    default:
      return step;
  }
}

function formatShortTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace('T', ' ').slice(0, 19) + 'Z';
}

function notifyHeaderStatusUpdated() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('sa:connections-updated'));
  }
}

export function DataConnectionsPage({ lang, user, onNavigate, onRefreshWorkspace }: Props) {
  const isAr = lang === 'ar';
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [data, setData] = useState<DataConnectionsResponseDTO | null>(null);
  const [liveStatus, setLiveStatus] = useState<LiveConnectionsStatusDTO | null>(null);

  // Tree navigation & expandable groups
  const [selectedItem, setSelectedItem] = useState<ConnectionItemKey>('postgres');
  const [hasInitializedSelection, setHasInitializedSelection] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<TreeGroupId, boolean>>({
    databases: true,
    cache: true,
    mirrors: true,
  });

  // Database credentials (secrets always start blank!)
  const [mongoDb, setMongoDb] = useState('smart_attendance');
  const [mongoUri, setMongoUri] = useState('');
  const [postgresUri, setPostgresUri] = useState('');
  const [postgresDirectUri, setPostgresDirectUri] = useState('');
  const [postgresHost, setPostgresHost] = useState('127.0.0.1');
  const [postgresPort, setPostgresPort] = useState('5432');
  const [postgresDatabase, setPostgresDatabase] = useState('smart_attendance');
  const [postgresUser, setPostgresUser] = useState('postgres');
  const [postgresPassword, setPostgresPassword] = useState('');
  const [postgresTls, setPostgresTls] = useState(false);
  const [postgresAllowSelfSigned, setPostgresAllowSelfSigned] = useState(false);
  const [postgresMaxConnections, setPostgresMaxConnections] = useState('10');
  const [mysqlHost, setMysqlHost] = useState('127.0.0.1');
  const [mysqlPort, setMysqlPort] = useState('3306');
  const [mysqlDatabase, setMysqlDatabase] = useState('time_db');
  const [mysqlUser, setMysqlUser] = useState('');
  const [mysqlPassword, setMysqlPassword] = useState('');
  const [mysqlTls, setMysqlTls] = useState(false);

  const [dbFeedbackByItem, setDbFeedbackByItem] = useState<Partial<Record<DbAdapterKind, ItemFeedback>>>({});
  const [switchVerification, setSwitchVerification] = useState<SafeSwitchVerificationDTO | null>(null);
  const [schemaDiffReport, setSchemaDiffReport] = useState<{ adapter: DbAdapterKind; diff: SchemaDiffReportDTO; requiresAdopt: boolean; message: string } | null>(null);
  const [dbBusy, setDbBusy] = useState(false);
  const [confirmSwitchOpen, setConfirmSwitchOpen] = useState(false);

  // Redis credentials & state (url/password start blank!)
  const [redisEnabled, setRedisEnabled] = useState(false);
  const [redisUrl, setRedisUrl] = useState('');
  const [redisHost, setRedisHost] = useState('127.0.0.1');
  const [redisPort, setRedisPort] = useState('6379');
  const [redisDb, setRedisDb] = useState('0');
  const [redisPassword, setRedisPassword] = useState('');
  const [redisTls, setRedisTls] = useState(false);
  const [redisAllowSelfSigned, setRedisAllowSelfSigned] = useState(false);
  const [redisFeedback, setRedisFeedback] = useState<ItemFeedback | null>(null);
  const [redisBusy, setRedisBusy] = useState(false);

  // Google Sheets mirror state (privateKeyJson starts blank!)
  const [sheetsEnabled, setSheetsEnabled] = useState(false);
  const [sheetsSpreadsheetId, setSheetsSpreadsheetId] = useState('');
  const [sheetsEmail, setSheetsEmail] = useState('');
  const [sheetsPrivateKeyJson, setSheetsPrivateKeyJson] = useState('');
  const [sheetsTabPrefix, setSheetsTabPrefix] = useState('SmartTime_');
  const [sheetsSyncInterval, setSheetsSyncInterval] = useState('15');
  const [sheetsFeedback, setSheetsFeedback] = useState<ItemFeedback | null>(null);
  const [sheetsBusy, setSheetsBusy] = useState(false);

  // MongoDB <-> PostgreSQL Migration & Diagnostics
  const [migOpen, setMigOpen] = useState(false);
  const [migDirection, setMigDirection] = useState<'mongo_to_postgres' | 'postgres_to_mongo'>('mongo_to_postgres');
  const [migUseActive, setMigUseActive] = useState(true);
  const [migBusy, setMigBusy] = useState(false);
  const [migError, setMigError] = useState<string | null>(null);
  const [migReport, setMigReport] = useState<DataMigrationReport | null>(null);
  const [reauthModalOpen, setReauthModalOpen] = useState(false);
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthError, setReauthError] = useState<string | null>(null);

  const [diagOpen, setDiagOpen] = useState(false);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [diagReport, setDiagReport] = useState<ConnectionsDiagnoseResponseDTO | null>(null);

  const syncFromResponse = useCallback(
    (res: DataConnectionsResponseDTO) => {
      setData(res);
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      const cfg = res.config;
      if (!hasInitializedSelection) {
        const active = (res.activeAdapter || cfg?.dbAdapter || 'memory') as ConnectionItemKey;
        setSelectedItem(active);
        setHasInitializedSelection(true);
      }
      if (!cfg) return;

      setMongoDb(cfg.mongoDb || 'smart_attendance');
      setPostgresHost(cfg.postgresHost || '127.0.0.1');
      setPostgresPort(String(cfg.postgresPort || 5432));
      setPostgresDatabase(cfg.postgresDatabase || 'smart_attendance');
      setPostgresUser(cfg.postgresUser || 'postgres');
      setPostgresTls(Boolean(cfg.postgresTls));
      setPostgresAllowSelfSigned(Boolean(cfg.postgresAllowSelfSigned));
      setPostgresMaxConnections(String(cfg.postgresMaxConnections || 10));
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
      setRedisAllowSelfSigned(Boolean(cfg.redisAllowSelfSigned));

      setSheetsEnabled(Boolean(cfg.sheetsEnabled));
      setSheetsSpreadsheetId(cfg.sheetsSpreadsheetId || '');
      setSheetsEmail(cfg.sheetsServiceAccountEmail || '');
      setSheetsTabPrefix(cfg.sheetsTabPrefix || 'SmartTime_');
      setSheetsSyncInterval(String(cfg.sheetsSyncIntervalMinutes ?? 15));
    },
    [hasInitializedSelection],
  );

  const loadConnections = useCallback(async () => {
    if (user.role !== 'SuperAdmin') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.getDataConnections();
      syncFromResponse(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load data connections');
    } finally {
      setLoading(false);
    }
  }, [user.role, syncFromResponse]);

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  // Keep status bar & check histories synced with the server 30s background monitor
  useEffect(() => {
    if (user.role !== 'SuperAdmin') return;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const res = await api.getDataConnections();
          syncFromResponse(res);
        } catch {
          // Preserve current snapshot if transient poll fails
        }
      })();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [user.role, syncFromResponse]);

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

  async function handleManualRefresh() {
    setRefreshing(true);
    setLoadError(null);
    try {
      const refreshed = await api.refreshDataConnections();
      setLiveStatus(refreshed.liveStatus);
      setData((prev) => ({
        activeAdapter: refreshed.activeAdapter,
        activeDatabase: refreshed.activeDatabase,
        activeSchema: refreshed.activeSchema,
        schemaVersion: refreshed.schemaVersion,
        previousAdapter: prev?.previousAdapter ?? refreshed.config?.previousDbAdapter ?? null,
        config: refreshed.config,
        cacheStats: refreshed.cacheStats,
        circuitBreaker: refreshed.circuitBreaker ?? prev?.circuitBreaker,
        collectionCounts: prev?.collectionCounts ?? {},
        liveStatus: refreshed.liveStatus,
      }));
      notifyHeaderStatusUpdated();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Refresh check failed');
    } finally {
      setRefreshing(false);
    }
  }

  const isDbItem =
    selectedItem === 'mongo' ||
    selectedItem === 'postgres' ||
    selectedItem === 'mysql' ||
    selectedItem === 'memory';
  const activeDbAdapter: DbAdapterKind = (liveStatus?.activeAdapter || data?.activeAdapter || 'memory') as DbAdapterKind;
  const selectedDbAdapter: DbAdapterKind = isDbItem ? (selectedItem as DbAdapterKind) : activeDbAdapter;

  const buildDatabasePayloadFor = (adapter: DbAdapterKind): Record<string, unknown> => {
    if (adapter === 'mongo') {
      return {
        adapter: 'mongo',
        mongoDb: mongoDb.trim() || 'smart_attendance',
        ...(mongoUri.trim() ? { mongoUri: mongoUri.trim() } : {}),
      };
    }
    if (adapter === 'postgres') {
      return {
        adapter: 'postgres',
        ...(postgresUri.trim() ? { postgresUri: postgresUri.trim() } : {}),
        ...(postgresDirectUri.trim() ? { postgresDirectUri: postgresDirectUri.trim() } : {}),
        postgresHost: postgresHost.trim() || undefined,
        postgresPort: Number(postgresPort) || 5432,
        postgresDatabase: postgresDatabase.trim() || 'smart_attendance',
        postgresUser: postgresUser.trim() || undefined,
        ...(postgresPassword ? { postgresPassword } : {}),
        postgresTls,
        postgresAllowSelfSigned,
        postgresMaxConnections: Math.max(1, Number(postgresMaxConnections) || 10),
      };
    }
    if (adapter === 'mysql') {
      return {
        adapter: 'mysql',
        mysqlHost: mysqlHost.trim() || undefined,
        mysqlPort: Number(mysqlPort) || 3306,
        mysqlDatabase: mysqlDatabase.trim() || 'time_db',
        mysqlUser: mysqlUser.trim() || undefined,
        ...(mysqlPassword ? { mysqlPassword } : {}),
        mysqlTls,
      };
    }
    return { adapter: 'memory' };
  };

  function setDbItemFeedback(adapter: DbAdapterKind, fb: ItemFeedback | null) {
    setDbFeedbackByItem((prev) => {
      const next = { ...prev };
      if (!fb) delete next[adapter];
      else next[adapter] = fb;
      return next;
    });
  }

  async function handleSaveDatabaseOnly(adapter: DbAdapterKind) {
    setDbBusy(true);
    setDbItemFeedback(adapter, null);
    setConfirmSwitchOpen(false);
    try {
      const res = await api.saveDataConnection('database', buildDatabasePayloadFor(adapter));
      if (adapter === 'mongo') setMongoUri('');
      if (adapter === 'postgres') {
        setPostgresUri('');
        setPostgresDirectUri('');
        setPostgresPassword('');
      }
      if (adapter === 'mysql') setMysqlPassword('');
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setDbItemFeedback(adapter, {
        ok: true,
        text: isAr
          ? 'تم حفظ بيانات الاتصال مشفرة على الخادم دون تبديل قاعدة البيانات النشطة. استخدم "اختبار الاتصال" ثم "التحقق والتبديل".'
          : 'Credentials saved encrypted on server. Active primary database was NOT switched yet — use Test connection, then Verify and switch.',
      });
      await loadConnections();
      notifyHeaderStatusUpdated();
    } catch (err) {
      const apiErr = err as ApiError;
      setDbItemFeedback(adapter, {
        ok: false,
        text: apiErr.message || 'Failed to save database configuration',
        errorType: apiErr.errorType,
        advice: apiErr.advice,
      });
    } finally {
      setDbBusy(false);
    }
  }

  async function handleTestDatabase(adapter: DbAdapterKind) {
    setDbBusy(true);
    setDbItemFeedback(adapter, null);
    try {
      const res = await api.testDataConnection('database', buildDatabasePayloadFor(adapter));
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setDbItemFeedback(adapter, {
        ok: res.ok,
        text: res.message,
        errorType: res.errorType,
        advice: res.advice,
        steps: res.steps,
      });
      await loadConnections();
      notifyHeaderStatusUpdated();
    } catch (err) {
      const apiErr = err as ApiError;
      setDbItemFeedback(adapter, {
        ok: false,
        text: apiErr.message || 'Database connection test failed',
        errorType: apiErr.errorType,
        advice: apiErr.advice,
      });
    } finally {
      setDbBusy(false);
    }
  }

  async function handleVerifyAndSwitchDatabase(adapter: DbAdapterKind, adoptExistingSchema = false) {
    setDbBusy(true);
    setDbItemFeedback(adapter, null);
    setSwitchVerification(null);
    setSchemaDiffReport(null);
    setConfirmSwitchOpen(false);
    try {
      const basePayload = buildDatabasePayloadFor(adapter);
      const payload = adoptExistingSchema ? { ...basePayload, adoptExistingSchema: true } : basePayload;
      const res = await api.verifyAndSwitchDatabase(payload);
      if (adapter === 'mongo') setMongoUri('');
      if (adapter === 'postgres') {
        setPostgresUri('');
        setPostgresDirectUri('');
        setPostgresPassword('');
      }
      if (adapter === 'mysql') setMysqlPassword('');
      setSwitchVerification(res.verification);
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setDbItemFeedback(adapter, {
        ok: true,
        text: res.message,
        steps: res.verification.steps,
      });
      await loadConnections();
      notifyHeaderStatusUpdated();
      if (onRefreshWorkspace) {
        await onRefreshWorkspace();
      }
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.verification) setSwitchVerification(apiErr.verification);
      const diff = apiErr.schemaDiff ?? apiErr.verification?.schemaDiff;
      const requiresAdopt = Boolean(apiErr.requiresAdopt || apiErr.code === 'ADOPT_REQUIRED' || apiErr.verification?.requiresAdopt);
      if (diff) {
        setSchemaDiffReport({
          adapter,
          diff,
          requiresAdopt,
          message: apiErr.message || diff.summary,
        });
      }
      setDbItemFeedback(adapter, {
        ok: requiresAdopt,
        text: apiErr.message || 'Verify and switch failed — previous database remains active.',
        errorType: requiresAdopt ? undefined : apiErr.errorType,
        advice: apiErr.advice,
        steps: apiErr.verification?.steps,
      });
      await loadConnections();
      notifyHeaderStatusUpdated();
    } finally {
      setDbBusy(false);
    }
  }

  async function handleSwitchBackDatabase(currentSelected: DbAdapterKind) {
    setDbBusy(true);
    setDbItemFeedback(currentSelected, null);
    try {
      const res = await api.switchBackDatabase();
      setSwitchVerification(null);
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setDbItemFeedback(res.activeAdapter, {
        ok: true,
        text: res.message,
      });
      setSelectedItem(res.activeAdapter);
      await loadConnections();
      notifyHeaderStatusUpdated();
      if (onRefreshWorkspace) {
        await onRefreshWorkspace();
      }
    } catch (err) {
      const apiErr = err as ApiError;
      setDbItemFeedback(currentSelected, {
        ok: false,
        text: apiErr.message || 'Switch back failed',
        errorType: apiErr.errorType,
        advice: apiErr.advice,
      });
    } finally {
      setDbBusy(false);
    }
  }

  async function handleClearDatabase(adapter: DbAdapterKind) {
    setDbBusy(true);
    setDbItemFeedback(adapter, null);
    setSwitchVerification(null);
    setConfirmSwitchOpen(false);
    try {
      const res = await api.clearDataConnection('database', adapter);
      if (adapter === 'mongo') setMongoUri('');
      if (adapter === 'postgres') {
        setPostgresUri('');
        setPostgresDirectUri('');
        setPostgresPassword('');
        setPostgresAllowSelfSigned(false);
      }
      if (adapter === 'mysql') setMysqlPassword('');
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setDbItemFeedback(adapter, {
        ok: true,
        text: isAr
          ? `تم مسح إعدادات ${adapter} بنجاح.`
          : `Cleared saved ${adapter} configuration${res.activeAdapter === 'memory' && activeDbAdapter === adapter ? ' and reverted active database to Memory.' : '.'}`,
      });
      await loadConnections();
      notifyHeaderStatusUpdated();
    } catch (err) {
      setDbItemFeedback(adapter, {
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to clear database config',
      });
    } finally {
      setDbBusy(false);
    }
  }

  const buildRedisPayload = (enabledOverride?: boolean) => ({
    enabled: enabledOverride !== undefined ? enabledOverride : redisEnabled,
    ...(redisUrl.trim() ? { url: redisUrl.trim() } : {}),
    host: redisHost.trim() || undefined,
    port: Number(redisPort) || 6379,
    db: Number(redisDb) || 0,
    ...(redisPassword ? { password: redisPassword } : {}),
    tls: redisTls,
    allowSelfSigned: redisAllowSelfSigned,
  });

  async function handleToggleRedisEnabled() {
    const nextEnabled = !redisEnabled;
    setRedisEnabled(nextEnabled);
    setRedisBusy(true);
    setRedisFeedback(null);
    try {
      const res = await api.saveDataConnection('redis', buildRedisPayload(nextEnabled));
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setRedisFeedback({
        ok: !nextEnabled || Boolean(res.cacheStats?.connected),
        text: !nextEnabled
          ? isAr
            ? 'تم إيقاف ذاكرة Redis المؤقتة مع الاحتفاظ ببيانات الاتصال المشفرة.'
            : 'Redis cache switched off; saved encrypted credentials preserved.'
          : res.cacheStats?.connected
            ? isAr
              ? 'تم تشغيل Redis والاتصال نشط الآن.'
              : `Redis cache enabled and connected (${res.cacheStats.latencyMs ?? 0}ms).`
            : isAr
              ? 'تم تشغيل Redis، يتعذر الوصول حالياً — يتم استخدام التراجع التلقائي.'
              : `Redis enabled; ${res.cacheStats?.lastError ? `${res.cacheStats.lastError} — ` : ''}using fallback.`,
      });
      await loadConnections();
      notifyHeaderStatusUpdated();
    } catch (err) {
      setRedisEnabled(!nextEnabled);
      const apiErr = err as ApiError;
      setRedisFeedback({
        ok: false,
        text: apiErr.message || 'Failed to update Redis switch',
        errorType: apiErr.errorType,
        advice: apiErr.advice,
      });
    } finally {
      setRedisBusy(false);
    }
  }

  async function handleSaveRedis() {
    setRedisBusy(true);
    setRedisFeedback(null);
    try {
      const res = await api.saveDataConnection('redis', buildRedisPayload());
      setRedisUrl('');
      setRedisPassword('');
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setRedisFeedback({
        ok: Boolean(res.cacheStats?.connected || !redisEnabled),
        text: !redisEnabled
          ? isAr
            ? 'تم حفظ إعدادات Redis (متوقف حالياً).'
            : 'Redis credentials saved encrypted on server (cache currently switched off).'
          : res.cacheStats?.connected
            ? isAr
              ? 'تم حفظ إعدادات Redis والاتصال نشط الآن.'
              : `Redis configuration saved and connected (${res.cacheStats.latencyMs ?? 0}ms).`
            : isAr
              ? 'تم حفظ الإعدادات. تعذر الوصول إلى Redis — يتم استخدام قاعدة البيانات/الذاكرة تلقائياً.'
              : `Redis settings saved. ${res.cacheStats?.lastError ? `Offline (${res.cacheStats.lastError}) — ` : ''}Using fallback.`,
      });
      await loadConnections();
      notifyHeaderStatusUpdated();
    } catch (err) {
      const apiErr = err as ApiError;
      setRedisFeedback({
        ok: false,
        text: apiErr.message || 'Failed to save Redis settings',
        errorType: apiErr.errorType,
        advice: apiErr.advice,
      });
    } finally {
      setRedisBusy(false);
    }
  }

  async function handleTestRedis() {
    setRedisBusy(true);
    setRedisFeedback(null);
    try {
      const res = await api.testDataConnection('redis', buildRedisPayload());
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setRedisFeedback({
        ok: res.ok,
        text: res.message,
        errorType: res.errorType,
        advice: res.advice,
        steps: res.steps,
      });
      await loadConnections();
      notifyHeaderStatusUpdated();
    } catch (err) {
      const apiErr = err as ApiError;
      setRedisFeedback({
        ok: false,
        text: apiErr.message || 'Redis test failed',
        errorType: apiErr.errorType,
        advice: apiErr.advice,
      });
    } finally {
      setRedisBusy(false);
    }
  }

  async function handleClearRedis() {
    setRedisBusy(true);
    setRedisFeedback(null);
    try {
      const res = await api.clearDataConnection('redis');
      setRedisUrl('');
      setRedisPassword('');
      setRedisAllowSelfSigned(false);
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setRedisFeedback({
        ok: true,
        text: isAr
          ? 'تم مسح إعدادات Redis والعودة للتخزين بالذاكرة.'
          : 'Cleared Redis credentials; cache switched off.',
      });
      await loadConnections();
      notifyHeaderStatusUpdated();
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
      const res = await api.saveDataConnection('google_sheets', buildSheetsPayload());
      setSheetsPrivateKeyJson('');
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setSheetsFeedback({
        ok: true,
        text: isAr
          ? 'تم حفظ إعدادات مزامنة Google Sheets مشفرة على الخادم.'
          : 'Google Sheets mirror settings saved encrypted on the server.',
      });
      await loadConnections();
      notifyHeaderStatusUpdated();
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
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setSheetsFeedback({ ok: res.ok, text: res.message });
      await loadConnections();
      notifyHeaderStatusUpdated();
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
      const res = await api.clearDataConnection('google_sheets');
      setSheetsPrivateKeyJson('');
      if (res.liveStatus) setLiveStatus(res.liveStatus);
      setSheetsFeedback({
        ok: true,
        text: isAr ? 'تم مسح إعدادات Google Sheets.' : 'Cleared Google Sheets mirror configuration.',
      });
      await loadConnections();
      notifyHeaderStatusUpdated();
    } catch (err) {
      setSheetsFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to clear Google Sheets config' });
    } finally {
      setSheetsBusy(false);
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

  async function handleRunDiagnostics() {
    setDiagBusy(true);
    setDiagError(null);
    try {
      const rep = await api.diagnoseConnections(true);
      setDiagReport(rep);
      await loadConnections();
      notifyHeaderStatusUpdated();
    } catch (err) {
      setDiagError(err instanceof Error ? err.message : 'Diagnostics probe failed');
    } finally {
      setDiagBusy(false);
    }
  }

  const cfg = data?.config ?? null;
  const cacheStats = data?.cacheStats;
  const previousAdapter = data?.previousAdapter ?? cfg?.previousDbAdapter ?? null;

  const fallbackPrimaryChip: LiveConnectionChipDTO = liveStatus?.primaryDb ?? {
    kind: 'database',
    adapter: activeDbAdapter,
    label:
      activeDbAdapter === 'postgres'
        ? 'PostgreSQL'
        : activeDbAdapter === 'mongo'
          ? 'MongoDB'
          : activeDbAdapter === 'mysql'
            ? 'MySQL'
            : 'Memory',
    status: activeDbAdapter === 'memory' ? 'connected' : 'not_configured',
    stateLabel: activeDbAdapter === 'memory' ? 'Connected' : 'Not configured',
    live: true,
    databaseName: data?.activeDatabase ?? 'in-memory',
    schemaName: data?.activeSchema,
    schemaVersion: data?.schemaVersion,
    latencyMs: 0,
    usingFallback: false,
    checkedAtUtc: new Date().toISOString(),
  };

  const fallbackCacheChip: LiveConnectionChipDTO = liveStatus?.cache ?? {
    kind: 'cache',
    adapter: cfg?.redisEnabled ? 'redis' : 'memory',
    label: 'Redis cache',
    status: cfg?.redisEnabled ? (cacheStats?.connected ? 'connected' : 'error') : 'not_configured',
    stateLabel: cfg?.redisEnabled ? (cacheStats?.connected ? 'Connected' : 'Error') : 'Cache off',
    live: Boolean(cfg?.redisEnabled && cacheStats?.connected),
    latencyMs: cfg?.redisEnabled ? (cacheStats?.latencyMs ?? null) : null,
    hitRate: cacheStats?.hitRate ?? 0,
    usingFallback: Boolean(cfg?.redisEnabled && (cacheStats?.fallbackActive || cacheStats?.circuitOpen)),
    checkedAtUtc: new Date().toISOString(),
  };

  const localizeChipEngine = (label: string) => {
    if (!isAr) return label;
    if (label === 'Redis cache') return 'ذاكرة Redis المؤقتة';
    if (label === 'Memory') return 'الذاكرة';
    return label;
  };

  const localizeChipState = (chip: LiveConnectionChipDTO) => {
    if (!isAr) return chip.stateLabel;
    if (chip.stateLabel === 'Cache off') return 'التخزين المؤقت متوقف';
    if (chip.status === 'connected') return 'متصل';
    if (chip.status === 'degraded') return 'بطيء';
    if (chip.status === 'error') return 'خطأ';
    return 'غير مهيأ';
  };

  const renderChip = (chip: LiveConnectionChipDTO, isCache = false) => {
    const engineTitle = localizeChipEngine(chip.label);
    const stateText = localizeChipState(chip);
    const showLive = chip.live && (chip.status === 'connected' || chip.status === 'degraded');
    const cacheOn = chip.stateLabel !== 'Cache off';

    return (
      <div
        key={chip.kind}
        className={`${styles.chip} ${chipClassForStatus(chip.status)}`}
        data-testid={isCache ? 'status-chip-cache' : 'status-chip-db'}
      >
        <span className={`${styles.dot} ${dotClassForStatus(chip.status)}`} aria-hidden="true" />
        <span className={styles.chipEngine}>{engineTitle}</span>
        <span className={styles.chipSep}>·</span>
        <span className={chipStateClass(chip.status)}>{stateText}</span>
        {showLive && (
          <>
            <span className={styles.chipSep}>·</span>
            <span className={styles.chipLiveTag}>{isAr ? 'مباشر' : 'Live'}</span>
          </>
        )}
        {!isCache && chip.databaseName && (
          <>
            <span className={styles.chipSep}>·</span>
            <span className={styles.chipMeta}>{chip.databaseName}</span>
          </>
        )}
        {chip.latencyMs != null && (
          <>
            <span className={styles.chipSep}>·</span>
            <span className={styles.chipMeta}>{chip.latencyMs} ms</span>
          </>
        )}
        {!isCache && chip.serverVersion && (
          <>
            <span className={styles.chipSep}>·</span>
            <span className={styles.chipMeta}>{chip.serverVersion}</span>
          </>
        )}
        {isCache && cacheOn && chip.hitRate != null && (
          <>
            <span className={styles.chipSep}>·</span>
            <span className={styles.chipMeta}>
              {chip.hitRate}% {isAr ? 'إصابة' : 'hit'}
            </span>
          </>
        )}
        {chip.status === 'error' && chip.errorType && (
          <>
            <span className={styles.chipSep}>·</span>
            <span className={styles.chipMeta}>{chip.errorType}</span>
          </>
        )}
        {chip.usingFallback && (
          <>
            <span className={styles.chipSep}>·</span>
            <span className={styles.chipFallback}>{isAr ? 'وضع احتياطي' : 'Using fallback'}</span>
          </>
        )}
      </div>
    );
  };

  const renderStepsTable = (steps?: ConnectionTestStepDTO[], keyPrefix = 'steps') => {
    if (!steps || steps.length === 0) return null;
    const rows = steps.map((s, idx) => ({ ...s, _rowKey: `${s.step}-${idx}` }));
    const cols: Column<(typeof rows)[number]>[] = [
      {
        key: 'step',
        header: isAr ? 'الخطوة' : 'Step',
        sortType: 'text',
        filterType: 'text',
        sortValue: (s) => formatStepName(s.step, isAr),
        filterValue: (s) => formatStepName(s.step, isAr),
        render: (s) => <span className={styles.mono}>{formatStepName(s.step, isAr)}</span>,
      },
      {
        key: 'ok',
        header: isAr ? 'النتيجة' : 'Result',
        sortType: 'text',
        filterType: 'select',
        sortValue: (s) => (s.ok ? 'PASS' : s.errorType ? s.errorType.toUpperCase() : 'FAIL'),
        filterValue: (s) => (s.ok ? 'PASS' : s.errorType ? s.errorType.toUpperCase() : 'FAIL'),
        render: (s) => (
          <span className={s.ok ? styles.badgeOk : styles.badgeErr}>
            {s.ok ? 'PASS' : s.errorType ? s.errorType.toUpperCase() : 'FAIL'}
          </span>
        ),
      },
      {
        key: 'durationMs',
        header: isAr ? 'المدة' : 'Duration',
        numeric: true,
        sortType: 'number',
        filterType: 'text',
        sortValue: (s) => s.durationMs,
        filterValue: (s) => `${s.durationMs} ms`,
        render: (s) => <span className={styles.mono}>{s.durationMs} ms</span>,
      },
      {
        key: 'detail',
        header: isAr ? 'التفاصيل' : 'Detail',
        sortType: 'text',
        filterType: 'text',
        sortValue: (s) => s.detail,
        filterValue: (s) => s.detail,
        render: (s) => s.detail,
      },
    ];
    return (
      <Table
        tableId={`data-conn-${keyPrefix}`}
        userId={user.userId}
        columns={cols}
        rows={rows}
        rowKey={(s) => s._rowKey}
        emptyText={isAr ? 'لا توجد خطوات.' : 'No steps.'}
      />
    );
  };

  const renderHistorySection = (itemKey: ConnectionItemKey) => {
    const entries: ItemCheckHistoryEntryDTO[] = cfg?.itemHistories?.[itemKey] ?? [];
    const rows = entries.slice(0, 10).map((entry, idx) => ({ ...entry, _rowKey: `${entry.checkedAtUtc}-${idx}` }));
    const cols: Column<(typeof rows)[number]>[] = [
      {
        key: 'checkedAtUtc',
        header: isAr ? 'الوقت (UTC)' : 'Checked (UTC)',
        sortType: 'date',
        filterType: 'date',
        sortValue: (e) => e.checkedAtUtc,
        render: (e) => <span className={styles.mono}>{formatShortTime(e.checkedAtUtc)}</span>,
      },
      {
        key: 'source',
        header: isAr ? 'المصدر' : 'Source',
        sortType: 'text',
        filterType: 'select',
        sortValue: (e) => e.source,
        filterValue: (e) => e.source,
        render: (e) => <span className={styles.mono}>{e.source}</span>,
      },
      {
        key: 'status',
        header: isAr ? 'الحالة' : 'Status',
        sortType: 'text',
        filterType: 'select',
        sortValue: (e) => statusLabelText(e.status, isAr, itemKey),
        filterValue: (e) => statusLabelText(e.status, isAr, itemKey),
        render: (e) => (
          <span className={historyBadgeClass(e.status)}>
            {statusLabelText(e.status, isAr, itemKey)}
          </span>
        ),
      },
      {
        key: 'latencyMs',
        header: isAr ? 'الزمن' : 'Latency',
        numeric: true,
        sortType: 'number',
        filterType: 'text',
        sortValue: (e) => (e.latencyMs != null ? e.latencyMs : -1),
        filterValue: (e) => (e.latencyMs != null ? `${e.latencyMs} ms` : ''),
        render: (e) => <span className={styles.mono}>{e.latencyMs != null ? `${e.latencyMs} ms` : '—'}</span>,
      },
      {
        key: 'message',
        header: isAr ? 'التفاصيل' : 'Result',
        sortType: 'text',
        filterType: 'text',
        sortValue: (e) => `${e.errorType ? `[${e.errorType}] ` : ''}${e.message}`,
        filterValue: (e) => `${e.errorType ? `[${e.errorType}] ` : ''}${e.message}`,
        render: (e) => (
          <span>
            {e.errorType ? `[${e.errorType}] ` : ''}
            {e.message}
          </span>
        ),
      },
    ];
    return (
      <div className={styles.sectionBlock} data-testid={`history-${itemKey}`}>
        <div className={styles.sectionHeader}>
          <div>
            <h3 className={styles.sectionTitle}>{isAr ? 'آخر 10 فحوصات' : 'Last 10 checks'}</h3>
            <p className={styles.sectionSub}>
              {isAr
                ? 'تشمل الفحوصات الخلفية كل 30 ثانية والفحوصات اليدوية.'
                : 'Includes automatic 30s background server checks and manual tests.'}
            </p>
          </div>
        </div>
        <Table
          tableId={`data-conn-history-${itemKey}`}
          userId={user.userId}
          columns={cols}
          rows={rows}
          rowKey={(e) => e._rowKey}
          emptyText={isAr ? 'لم يتم تسجيل فحوصات لهذا العنصر بعد.' : 'No health checks recorded for this item yet.'}
        />
      </div>
    );
  };

  const getItemDotStatus = (itemKey: ConnectionItemKey): ConnectionHealthState => {
    const liveItem = liveStatus?.items?.[itemKey];
    if (liveItem) return liveItem.status;
    if (itemKey === 'memory') return activeDbAdapter === 'memory' ? 'connected' : 'not_configured';
    if (itemKey === 'redis') return fallbackCacheChip.status;
    if (itemKey === 'google_sheets') {
      return cfg?.sheetsEnabled && cfg?.sheetsSpreadsheetId ? 'connected' : 'not_configured';
    }
    return cfg?.itemTests?.[itemKey]?.status ?? 'not_configured';
  };

  const treeGroups: Array<{
    id: TreeGroupId;
    label: string;
    icon: ReactNode;
    items: Array<{ key: ConnectionItemKey; label: string }>;
  }> = [
    {
      id: 'databases',
      label: isAr ? 'قواعد البيانات' : 'Databases',
      icon: <Database size={14} aria-hidden="true" />,
      items: [
        { key: 'duckdb', label: isAr ? 'DuckDB (مدمج)' : 'DuckDB (embedded)' },
        { key: 'mongo', label: 'MongoDB' },
        { key: 'postgres', label: 'PostgreSQL' },
        { key: 'mysql', label: 'MySQL' },
        { key: 'memory', label: isAr ? 'الذاكرة (للاختبار فقط)' : 'Memory (test only)' },
      ],
    },
    {
      id: 'cache',
      label: isAr ? 'التخزين المؤقت' : 'Cache',
      icon: <Layers size={14} aria-hidden="true" />,
      items: [{ key: 'redis', label: 'Redis' }],
    },
    {
      id: 'mirrors',
      label: isAr ? 'النسخ الاحتياطي والمرايا' : 'Mirrors',
      icon: <FileSpreadsheet size={14} aria-hidden="true" />,
      items: [{ key: 'google_sheets', label: 'Google Sheets' }],
    },
  ];

  const itemTelemetry: ConnectionTestTelemetry | undefined =
    cfg?.itemTests?.[selectedItem] ??
    (selectedItem === activeDbAdapter
      ? cfg?.lastTests?.database
      : selectedItem === 'redis'
        ? cfg?.lastTests?.redis
        : selectedItem === 'google_sheets'
          ? cfg?.lastTests?.googleSheets
          : undefined);

  const selectedFeedback = isDbItem
    ? dbFeedbackByItem[selectedDbAdapter]
    : selectedItem === 'redis'
      ? redisFeedback
      : sheetsFeedback;

  const selectedSteps = selectedFeedback?.steps ?? itemTelemetry?.steps;
  const selectedErrorType = selectedFeedback?.errorType ?? (!selectedFeedback?.ok ? itemTelemetry?.errorType : undefined);
  const selectedAdvice = selectedFeedback?.advice ?? (!selectedFeedback?.ok ? itemTelemetry?.advice : undefined);
  const selectedItemStatus = getItemDotStatus(selectedItem);
  const selectedIsActivePrimaryDb = isDbItem && activeDbAdapter === selectedDbAdapter;

  const activeDbDisplayName =
    liveStatus?.activeDatabase ||
    data?.activeDatabase ||
    (activeDbAdapter === 'postgres'
      ? postgresDatabase
      : activeDbAdapter === 'mongo'
        ? mongoDb
        : activeDbAdapter === 'mysql'
          ? mysqlDatabase
          : 'in-memory');
  const activeSchemaName =
    liveStatus?.activeSchema ||
    data?.activeSchema ||
    (activeDbAdapter === 'postgres' ? 'public' : activeDbAdapter === 'memory' ? 'in-memory' : activeDbDisplayName);
  const activeSchemaVersion = liveStatus?.schemaVersion || data?.schemaVersion;

  return (
    <div className={styles.page}>
      {/* Always-visible Top Status Bar */}
      <div className={styles.statusBar} role="region" aria-label={isAr ? 'حالة الاتصالات المباشرة' : 'Live connection status'}>
        <div className={styles.chipsGroup}>
          {renderChip(fallbackPrimaryChip, false)}
          {renderChip(fallbackCacheChip, true)}
        </div>
        <div className={styles.statusBarActions}>
          <span className={styles.checkedStamp} title={liveStatus?.checkedAtUtc || ''}>
            {isAr ? 'فحص تلقائي كل 30ث' : 'Auto 30s'} · {formatShortTime(liveStatus?.checkedAtUtc)}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading || refreshing}
            onClick={() => void handleManualRefresh()}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>{refreshing ? (isAr ? 'جارٍ الفحص…' : 'Refreshing…') : (isAr ? 'تحديث' : 'Refresh')}</span>
          </Button>
          {onNavigate && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onNavigate('/settings/document-vault')}
            >
              <FolderLock size={14} aria-hidden="true" />
              <span>{isAr ? 'خزينة المستندات' : 'Document Vault'}</span>
            </Button>
          )}
        </div>
      </div>

      {loadError && <div className={styles.feedbackErr}>{loadError}</div>}

      {(cfg?.persistence?.ephemeralWarning || cfg?.persistence?.persistent === false) && (
        <div className={styles.warningBanner} role="alert" data-testid="ephemeral-persistence-warning">
          <strong>
            {isAr
              ? 'تحذير: التخزين الدائم للإعدادات غير متاح — سيعود التطبيق إلى وضع الذاكرة بعد إعادة التشغيل.'
              : 'Restart Persistence Warning: App will return to memory mode after a restart.'}
          </strong>
          <div>
            {cfg.persistence?.advice ||
              (isAr
                ? 'نظام الملفات مؤقت على هذا الخادم؛ اضبط متغيرات البيئة لقاعدة البيانات حتى يستمر الاتصال بعد إعادة التشغيل.'
                : 'The encrypted bootstrap config store cannot survive container restarts on this host. Configure database environment variables to persist connections across restarts.')}
          </div>
        </div>
      )}

      {/* Stacked Tree Menu (Left) + Selected Connection Form (Right) */}
      <div className={styles.workspace}>
        <nav className={styles.treePanel} aria-label={isAr ? 'قائمة اتصالات البيانات' : 'Data connections tree'}>
          <div className={styles.treeTitle}>{isAr ? 'الاتصالات' : 'Connections'}</div>
          {treeGroups.map((group) => {
            const expanded = expandedGroups[group.id];
            return (
              <div key={group.id} className={styles.treeGroup}>
                <button
                  type="button"
                  className={styles.treeGroupToggle}
                  aria-expanded={expanded}
                  onClick={() =>
                    setExpandedGroups((prev) => ({
                      ...prev,
                      [group.id]: !prev[group.id],
                    }))
                  }
                >
                  <span className={styles.treeItemMain}>
                    {group.icon}
                    <span>{group.label}</span>
                  </span>
                  {expanded ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : isAr ? (
                    <ChevronLeft size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )}
                </button>

                {expanded && (
                  <div className={styles.treeGroupItems}>
                    {group.items.map((item) => {
                      const dotStatus = getItemDotStatus(item.key);
                      const isActivePrimary =
                        (item.key === 'mongo' ||
                          item.key === 'postgres' ||
                          item.key === 'mysql' ||
                          item.key === 'memory') &&
                        activeDbAdapter === item.key;
                      const isSelected = selectedItem === item.key;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => {
                            setSelectedItem(item.key);
                            setConfirmSwitchOpen(false);
                            setSchemaDiffReport(null);
                          }}
                          className={`${styles.treeItemBtn} ${isSelected ? styles.treeItemSelected : ''}`}
                          data-testid={`tree-item-${item.key}`}
                        >
                          <span className={styles.treeItemMain}>
                            <span className={`${styles.dot} ${dotClassForStatus(dotStatus)}`} aria-hidden="true" />
                            <span className={styles.treeItemLabel}>{item.label}</span>
                          </span>
                          {isActivePrimary && (
                            <span className={styles.activeBadge}>{isAr ? 'نشط' : 'Active'}</span>
                          )}
                          {item.key === 'redis' && (
                            <span className={styles.subtleStateTag}>
                              {redisEnabled ? (isAr ? 'مفعّل' : 'On') : (isAr ? 'متوقف' : 'Off')}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {onNavigate && (
            <>
              <div className={styles.treeDivider} />
              <button
                type="button"
                className={styles.vaultLinkBtn}
                onClick={() => onNavigate('/settings/document-vault')}
              >
                <span className={styles.treeItemMain}>
                  <FolderLock size={14} aria-hidden="true" />
                  <span>{isAr ? 'خزينة المستندات (إعداد منفصل)' : 'Document Vault'}</span>
                </span>
                <ExternalLink size={13} aria-hidden="true" />
              </button>
            </>
          )}
        </nav>

        {/* Right Detail Panel */}
        <div className={styles.detailStack}>
          <div className={styles.detailCard} data-testid={`detail-panel-${selectedItem}`}>
            {/* Panel Header */}
            <div className={styles.detailHeader}>
              <div className={styles.detailTitleGroup}>
                <div className={styles.detailTitleRow}>
                  <span className={`${styles.dot} ${dotClassForStatus(selectedItemStatus)}`} aria-hidden="true" />
                  <h2 className={styles.detailTitle}>
                    {selectedItem === 'duckdb'
                      ? isAr
                        ? 'DuckDB (مدمج)'
                        : 'DuckDB (embedded)'
                      : selectedItem === 'postgres'
                        ? 'PostgreSQL'
                        : selectedItem === 'mongo'
                          ? 'MongoDB'
                          : selectedItem === 'mysql'
                            ? 'MySQL'
                            : selectedItem === 'memory'
                              ? isAr
                                ? 'الذاكرة (للاختبار فقط)'
                                : 'Memory (test only)'
                              : selectedItem === 'redis'
                                ? 'Redis Cache'
                                : 'Google Sheets Mirror'}
                  </h2>
                  {selectedIsActivePrimaryDb && (
                    <span className={styles.activeBadge}>{isAr ? 'القاعدة النشطة' : 'Active'}</span>
                  )}
                </div>
                <p className={styles.detailSubtitle}>
                  {selectedItem === 'duckdb'
                    ? isAr
                      ? 'قاعدة بيانات تحليلية مدمجة سريعة في الذاكرة أو ملف محلي مع إعدادات أمان صارمة ونسخ احتياطية مضغوطة.'
                      : 'Embedded analytical database in memory or local file mode with locked-down security settings and compressed vault backups.'
                    : selectedItem === 'postgres'
                      ? isAr
                        ? 'يدعم مجمّع اتصالات PgBouncer مع TLS وخيار الرابط المباشر للترحيل الآمن.'
                        : 'Supports PgBouncer pooler URLs over TLS and an optional direct URL for migrations.'
                      : selectedItem === 'mongo'
                        ? isAr
                          ? 'قاعدة بيانات مستندات MongoDB مشفرة الأسرار مع التحقق قبل التبديل.'
                          : 'Encrypted MongoDB connection URI with pre-switch verification and smoke tests.'
                        : selectedItem === 'mysql'
                          ? isAr
                            ? 'اتصال MySQL قياسي مع تشفير TLS واختبار خطوات الاتصال.'
                            : 'MySQL connection configuration with TLS and step-by-step verification.'
                          : selectedItem === 'memory'
                            ? isAr
                              ? 'تخزين مؤقت داخل الذاكرة للتطوير والاختبار فقط — يُمسح عند إعادة التشغيل.'
                              : 'Ephemeral in-memory storage for testing only; records are not persisted across restarts.'
                            : selectedItem === 'redis'
                              ? isAr
                                ? 'تسريع الجلسات والقوائم ومحدد المعدل مع العودة التلقائية للقاعدة والذاكرة عند الانقطاع.'
                                : 'Sessions, read-through cache, and rate limits over TLS with automatic DB/memory fallback.'
                              : isAr
                                ? 'مرآة احتياطية مجدولة للقراءة فقط إلى Google Sheets بمفتاح حساب الخدمة.'
                                : 'Scheduled read-only backup mirror using an encrypted Google Service Account key.'}
                </p>
              </div>

              <div className={styles.cardHeaderRight}>
                {selectedItem === 'redis' && (
                  <div className={styles.switchControl}>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={redisEnabled}
                      aria-label={isAr ? 'تفعيل Redis' : 'Enable Redis cache'}
                      disabled={redisBusy}
                      onClick={() => void handleToggleRedisEnabled()}
                      className={`${styles.switchTrack} ${redisEnabled ? styles.switchTrackOn : ''}`}
                      data-testid="redis-enable-switch"
                    >
                      <span className={styles.switchThumb} />
                    </button>
                    <span className={styles.switchLabel}>
                      {redisEnabled ? (isAr ? 'مفعّل' : 'Enabled') : (isAr ? 'متوقف' : 'Off')}
                    </span>
                  </div>
                )}
                {(itemTelemetry?.latencyMs ?? liveStatus?.items?.[selectedItem]?.latencyMs) != null && (
                  <span className={styles.latencyText}>
                    {itemTelemetry?.latencyMs ?? liveStatus?.items?.[selectedItem]?.latencyMs} ms
                  </span>
                )}
                <span className={historyBadgeClass(selectedItemStatus)}>
                  {statusLabelText(selectedItemStatus, isAr, selectedItem)}
                </span>
              </div>
            </div>

            {/* Active DB shows Database Name + Schema */}
            {selectedIsActivePrimaryDb && (
              <div className={styles.activeContextStrip} data-testid="active-db-schema-info">
                <span>
                  {isAr ? 'قاعدة البيانات النشطة:' : 'Database:'}{' '}
                  <strong className={styles.mono}>{activeDbDisplayName}</strong>
                </span>
                <span>·</span>
                <span>
                  {isAr ? 'المخطط (Schema):' : 'Schema:'}{' '}
                  <strong className={styles.mono}>{activeSchemaName}</strong>
                </span>
                {activeSchemaVersion && (
                  <>
                    <span>·</span>
                    <span>
                      {isAr ? 'إصدار المخطط:' : 'Schema version:'}{' '}
                      <strong className={styles.mono}>{activeSchemaVersion}</strong>
                    </span>
                  </>
                )}
                {fallbackPrimaryChip.serverVersion && (
                  <>
                    <span>·</span>
                    <span>
                      {isAr ? 'إصدار الخادم:' : 'Server:'}{' '}
                      <strong className={styles.mono}>{fallbackPrimaryChip.serverVersion}</strong>
                    </span>
                  </>
                )}
              </div>
            )}

            {/* Environment variable overrides notice */}
            {isDbItem && cfg?.envOverrides?.database && (
              <div className={styles.envNotice}>
                {isAr
                  ? 'ملاحظة: توجد متغيرات بيئة (ENV) لقاعدة البيانات على مستوى الخادم.'
                  : 'Environment override active: server-level database ENV variables detected alongside saved settings.'}
              </div>
            )}
            {selectedItem === 'redis' && cfg?.envOverrides?.redis && (
              <div className={styles.envNotice}>
                {isAr
                  ? 'ملاحظة: توجد إعدادات REDIS_URL / REDIS_HOST في متغيرات البيئة.'
                  : 'Environment override active: REDIS_URL or REDIS_HOST detected in environment.'}
              </div>
            )}
            {selectedItem === 'google_sheets' && cfg?.envOverrides?.googleSheets && (
              <div className={styles.envNotice}>
                {isAr
                  ? 'ملاحظة: توجد متغيرات بيئة (ENV) لإعدادات Google Sheets.'
                  : 'Environment override active: GOOGLE_SHEETS_* variables detected in environment.'}
              </div>
            )}

            {/* PostgreSQL Form */}
            {selectedItem === 'postgres' && (
              <div className={styles.stack}>
                <div>
                  <TextField
                    id="dc-pg-uri"
                    type="password"
                    label={isAr ? 'رابط PostgreSQL المجمع / التطبيق (سري)' : 'PostgreSQL Pooled / App Connection URI (secret)'}
                    value={postgresUri}
                    onChange={(e) => setPostgresUri(e.target.value)}
                    placeholder={
                      cfg?.postgresUriMasked
                        ? `Saved: ${cfg.postgresUriMasked}`
                        : 'postgresql://user:password@pooler-host:6543/tdc_pg?sslmode=require'
                    }
                  />
                  {cfg?.postgresHasUri && !postgresUri && (
                    <div className={styles.secretHint}>
                      {isAr ? 'الرابط محفوظ مشفراً — اترك الحقل فارغاً للإبقاء على الموجود.' : 'Leave blank to keep existing encrypted URI.'}
                    </div>
                  )}
                </div>

                <div>
                  <TextField
                    id="dc-pg-direct-uri"
                    type="password"
                    label={isAr ? 'رابط الاتصال المباشر للترحيل والأقفال (اختياري لـ PgBouncer)' : 'PostgreSQL Direct URI for Migrations (optional, secret)'}
                    value={postgresDirectUri}
                    onChange={(e) => setPostgresDirectUri(e.target.value)}
                    placeholder={
                      cfg?.postgresDirectUriMasked
                        ? `Saved: ${cfg.postgresDirectUriMasked}`
                        : 'postgresql://user:password@direct-host:5432/tdc_pg?sslmode=require'
                    }
                  />
                  {cfg?.postgresHasDirectUri && !postgresDirectUri && (
                    <div className={styles.secretHint}>
                      {isAr ? 'الرابط المباشر محفوظ مشفراً — اترك الحقل فارغاً للإبقاء على الموجود.' : 'Leave blank to keep existing encrypted direct URI.'}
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
                    id="dc-pg-db"
                    label={isAr ? 'اسم قاعدة البيانات' : 'Database Name'}
                    value={postgresDatabase}
                    onChange={(e) => setPostgresDatabase(e.target.value)}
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
                    placeholder={cfg?.postgresHasPassword ? 'Saved: ******** — Leave blank to keep existing' : ''}
                  />
                  <TextField
                    id="dc-pg-max-conns"
                    type="number"
                    label={isAr ? 'أقصى عدد اتصالات المجمّع' : 'Max Pool Connections'}
                    value={postgresMaxConnections}
                    onChange={(e) => setPostgresMaxConnections(e.target.value)}
                  />
                </div>
                {cfg?.postgresHasPassword && !postgresPassword && (
                  <div className={styles.secretHint}>
                    {isAr ? 'كلمة المرور محفوظة مشفرة — اترك الحقل فارغاً للإبقاء على الموجود.' : 'Leave blank to keep existing password.'}
                  </div>
                )}

                <div className={styles.checkboxGroup}>
                  <label className={styles.checkboxRow}>
                    <input
                      id="dc-pg-tls"
                      type="checkbox"
                      checked={postgresTls}
                      onChange={(e) => setPostgresTls(e.target.checked)}
                    />
                    <span>{isAr ? 'تفعيل اتصال TLS / SSL' : 'Require TLS / SSL'}</span>
                  </label>
                  <label className={styles.checkboxRow}>
                    <input
                      id="dc-pg-self-signed"
                      type="checkbox"
                      checked={postgresAllowSelfSigned}
                      onChange={(e) => setPostgresAllowSelfSigned(e.target.checked)}
                    />
                    <span>
                      {isAr ? 'السماح بشهادة TLS موقعة ذاتياً (للمشرف فقط)' : 'Allow self-signed certificate (admin only)'}
                    </span>
                  </label>
                </div>
              </div>
            )}

            {/* MongoDB Form */}
            {selectedItem === 'mongo' && (
              <div className={styles.stack}>
                <TextField
                  id="dc-mongo-db"
                  label={isAr ? 'اسم قاعدة بيانات MongoDB' : 'MongoDB Database Name'}
                  value={mongoDb}
                  onChange={(e) => setMongoDb(e.target.value)}
                />
                <div>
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
                      {isAr ? 'تم حفظ الرابط مشفراً — اترك الحقل فارغاً للإبقاء على الموجود.' : 'Leave blank to keep existing encrypted URI.'}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* MySQL Form */}
            {selectedItem === 'mysql' && (
              <div className={styles.stack}>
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
                    id="dc-mysql-db"
                    label={isAr ? 'اسم قاعدة البيانات' : 'MySQL Database'}
                    value={mysqlDatabase}
                    onChange={(e) => setMysqlDatabase(e.target.value)}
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
                    placeholder={cfg?.mysqlHasPassword ? 'Saved: ******** — Leave blank to keep existing' : ''}
                  />
                </div>
                {cfg?.mysqlHasPassword && !mysqlPassword && (
                  <div className={styles.secretHint}>
                    {isAr ? 'كلمة المرور محفوظة مشفرة — اترك الحقل فارغاً للإبقاء على الموجود.' : 'Leave blank to keep existing password.'}
                  </div>
                )}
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

            {/* DuckDB (embedded) Panel */}
            {selectedItem === 'duckdb' && (
              <DuckDbConnectionPanel
                lang={lang}
                onStatusChanged={() => {
                  notifyHeaderStatusUpdated();
                  void loadConnections();
                }}
              />
            )}

            {/* Memory (test only) Form */}
            {selectedItem === 'memory' && (
              <div className={styles.stack}>
                <div className={styles.metricStrip}>
                  <div className={styles.metricCell}>
                    <div className={styles.metricLabel}>{isAr ? 'المحرك النشط حالياً' : 'Current Engine'}</div>
                    <div className={styles.metricValue}>{activeDbAdapter}</div>
                  </div>
                  <div className={styles.metricCell}>
                    <div className={styles.metricLabel}>{isAr ? 'الشركات' : 'Companies'}</div>
                    <div className={styles.metricValue}>{data?.collectionCounts?.companies ?? '—'}</div>
                  </div>
                  <div className={styles.metricCell}>
                    <div className={styles.metricLabel}>{isAr ? 'المستخدمون' : 'Users'}</div>
                    <div className={styles.metricValue}>{data?.collectionCounts?.users ?? '—'}</div>
                  </div>
                  <div className={styles.metricCell}>
                    <div className={styles.metricLabel}>{isAr ? 'سجلات الحضور' : 'Attendance'}</div>
                    <div className={styles.metricValue}>{data?.collectionCounts?.attendance ?? '—'}</div>
                  </div>
                </div>
              </div>
            )}

            {/* Redis Form */}
            {selectedItem === 'redis' && (
              <div className={styles.stack}>
                {cacheStats && (
                  <div className={styles.metricStrip}>
                    <div className={styles.metricCell}>
                      <div className={styles.metricLabel}>{isAr ? 'الوضع النشط' : 'Backend'}</div>
                      <div className={styles.metricValue}>
                        {!redisEnabled ? 'off' : cacheStats.adapter}
                        {redisEnabled && cacheStats.fallbackActive ? ' (fallback)' : ''}
                      </div>
                    </div>
                    <div className={styles.metricCell}>
                      <div className={styles.metricLabel}>{isAr ? 'قاطع الدائرة' : 'Circuit Breaker'}</div>
                      <div className={styles.metricValue}>
                        {cacheStats.circuitOpen ? (isAr ? 'مفتوح (30ث)' : 'Open (30s)') : (isAr ? 'مغلق' : 'Closed')}
                      </div>
                    </div>
                    <div className={styles.metricCell}>
                      <div className={styles.metricLabel}>{isAr ? 'معدل الإصابة' : 'Hit Rate'}</div>
                      <div className={styles.metricValue}>{cacheStats.hitRate}%</div>
                    </div>
                    <div className={styles.metricCell}>
                      <div className={styles.metricLabel}>{isAr ? 'الإصابات / الإخفاقات' : 'Hits / Misses'}</div>
                      <div className={styles.metricValue}>
                        {cacheStats.hits} / {cacheStats.misses}
                      </div>
                    </div>
                  </div>
                )}

                <div>
                  <TextField
                    id="dc-redis-url"
                    type="password"
                    label={isAr ? 'رابط Redis (اختياري، سري — يدعم rediss:// مع TLS)' : 'Redis URL (optional, secret — rediss:// enforces TLS)'}
                    value={redisUrl}
                    onChange={(e) => setRedisUrl(e.target.value)}
                    placeholder={cfg?.redisUrlMasked ? `Saved: ${cfg.redisUrlMasked}` : 'rediss://default:password@host:6379/0'}
                  />
                  {cfg?.redisHasUrl && !redisUrl && (
                    <div className={styles.secretHint}>
                      {isAr ? 'الرابط محفوظ مشفراً — اترك الحقل فارغاً للإبقاء على الموجود.' : 'Leave blank to keep existing encrypted URL.'}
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
                    placeholder={cfg?.redisHasPassword ? 'Saved: ******** — Leave blank to keep existing' : ''}
                  />
                </div>
                {cfg?.redisHasPassword && !redisPassword && (
                  <div className={styles.secretHint}>
                    {isAr ? 'كلمة المرور محفوظة مشفرة — اترك الحقل فارغاً للإبقاء على الموجود.' : 'Leave blank to keep existing password.'}
                  </div>
                )}

                <div className={styles.checkboxGroup}>
                  <label className={styles.checkboxRow}>
                    <input
                      id="dc-redis-tls"
                      type="checkbox"
                      checked={redisTls}
                      onChange={(e) => setRedisTls(e.target.checked)}
                    />
                    <span>{isAr ? 'تفعيل اتصال TLS / SSL' : 'Require TLS / SSL'}</span>
                  </label>
                  <label className={styles.checkboxRow}>
                    <input
                      id="dc-redis-self-signed"
                      type="checkbox"
                      checked={redisAllowSelfSigned}
                      onChange={(e) => setRedisAllowSelfSigned(e.target.checked)}
                    />
                    <span>
                      {isAr ? 'السماح بشهادة TLS موقعة ذاتياً (للمشرف فقط)' : 'Allow self-signed certificate (admin only)'}
                    </span>
                  </label>
                </div>
              </div>
            )}

            {/* Google Sheets Mirror Form */}
            {selectedItem === 'google_sheets' && (
              <div className={styles.stack}>
                <label className={styles.checkboxRow}>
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

                <div>
                  <TextAreaField
                    id="dc-sheets-key"
                    label={isAr ? 'مفتاح حساب الخدمة JSON (سري)' : 'Service Account Private Key JSON (secret)'}
                    value={sheetsPrivateKeyJson}
                    onChange={(e) => setSheetsPrivateKeyJson(e.target.value)}
                    placeholder={
                      cfg?.sheetsHasPrivateKey
                        ? 'Saved encrypted — leave blank to keep existing key'
                        : '{"type": "service_account", "private_key": "-----BEGIN PRIVATE KEY-----..."}'
                    }
                  />
                  {cfg?.sheetsHasPrivateKey && !sheetsPrivateKeyJson && (
                    <div className={styles.secretHint}>
                      {isAr ? 'المفتاح محفوظ مشفراً — اترك الحقل فارغاً للإبقاء على الموجود.' : 'Leave blank to keep existing private key.'}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Telemetry summary line */}
            <div className={styles.telemetryRow}>
              <span>{isAr ? 'آخر فحص:' : 'Last check:'}</span>
              <span className={styles.mono}>{formatShortTime(itemTelemetry?.testedAtUtc)}</span>
              <span>·</span>
              <span>{itemTelemetry?.message || (isAr ? 'جاهز للاختبار' : 'Ready to test')}</span>
            </div>

            {selectedFeedback && (
              <div className={selectedFeedback.ok ? styles.feedbackOk : styles.feedbackErr}>{selectedFeedback.text}</div>
            )}

            {(selectedErrorType || selectedAdvice) && (
              <div className={styles.adviceBox}>
                {selectedErrorType && (
                  <div>
                    <strong>{isAr ? 'نوع الخطأ:' : 'Failure type:'}</strong>{' '}
                    <span className={styles.mono}>{selectedErrorType}</span>
                  </div>
                )}
                {selectedAdvice && <div>{selectedAdvice}</div>}
              </div>
            )}

            {renderStepsTable(selectedSteps)}

            {isDbItem && schemaDiffReport && schemaDiffReport.adapter === selectedDbAdapter && (
              <div
                className={schemaDiffReport.requiresAdopt ? styles.warningBanner : styles.feedbackErr}
                role="region"
                data-testid="schema-diff-panel"
              >
                <div>
                  <strong>
                    {schemaDiffReport.requiresAdopt
                      ? isAr
                        ? 'تم العثور على بنية جداول متوافقة بدون خط أساس'
                        : 'Compatible Existing Schema Detected (No Baseline Recorded)'
                      : isAr
                        ? 'تعارض في مقارنة البنية — تم الإيقاف دون تعديل'
                        : 'Schema Diff Conflict — Stopped Without Changing Data'}
                  </strong>
                  <div>{schemaDiffReport.message}</div>
                </div>
                <ul className={styles.schemaDiffList}>
                  {schemaDiffReport.diff.missingTables.length > 0 && (
                    <li>Missing tables: {schemaDiffReport.diff.missingTables.join(', ')}</li>
                  )}
                  {schemaDiffReport.diff.missingColumns.length > 0 && (
                    <li>
                      Missing columns:{' '}
                      {schemaDiffReport.diff.missingColumns.map((c) => `${c.table}.${c.column}`).join(', ')}
                    </li>
                  )}
                  {schemaDiffReport.diff.typeMismatches.length > 0 && (
                    <li>
                      Type mismatches:{' '}
                      {schemaDiffReport.diff.typeMismatches
                        .map((m) => `${m.table}.${m.column} (expected ${m.expected}, found ${m.actual})`)
                        .join('; ')}
                    </li>
                  )}
                  {schemaDiffReport.diff.extraTables.length > 0 && (
                    <li>Extra tables: {schemaDiffReport.diff.extraTables.join(', ')}</li>
                  )}
                </ul>
                {schemaDiffReport.requiresAdopt && (
                  <div className={styles.actionsRow}>
                    <Button
                      type="button"
                      size="sm"
                      disabled={dbBusy}
                      data-testid="adopt-existing-schema-btn"
                      onClick={() => void handleVerifyAndSwitchDatabase(schemaDiffReport.adapter, true)}
                    >
                      {isAr ? 'اعتماد البنية الحالية' : 'Adopt existing schema'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={dbBusy}
                      onClick={() => setSchemaDiffReport(null)}
                    >
                      {isAr ? 'إلغاء' : 'Cancel'}
                    </Button>
                  </div>
                )}
              </div>
            )}

            {isDbItem && switchVerification && (
              <div className={styles.telemetryRow}>
                {switchVerification.caseKind && (
                  <>
                    <span>
                      <strong>Case:</strong> <span className={styles.mono}>{switchVerification.caseKind}</span>
                    </span>
                    <span>·</span>
                  </>
                )}
                {switchVerification.baseline && (
                  <>
                    <span>
                      <strong>Baseline:</strong>{' '}
                      <span className={styles.mono}>
                        v{switchVerification.baseline.version} ({switchVerification.baseline.checksum.slice(0, 10)}…)
                      </span>
                    </span>
                    <span>·</span>
                  </>
                )}
                <span>
                  <strong>DEMO smoke test:</strong> {switchVerification.smokeTest.demo.ok ? 'PASS' : 'FAIL'} (
                  {switchVerification.smokeTest.demo.durationMs}ms)
                </span>
                <span>·</span>
                <span>
                  <strong>TDC smoke test:</strong> {switchVerification.smokeTest.tdc.ok ? 'PASS' : 'FAIL'} (
                  {switchVerification.smokeTest.tdc.durationMs}ms)
                </span>
              </div>
            )}

            {isDbItem && confirmSwitchOpen && (
              <div className={styles.warningBanner}>
                <div>
                  {isAr
                    ? `تأكيد التحقق وتبديل قاعدة البيانات النشطة من "${activeDbAdapter}" إلى "${selectedDbAdapter}"؟ سيتم ترحيل الجداول ونسخ السجلات الأساسية وتشغيل اختبار دخول DEMO و TDC قبل التبديل الفعلي.`
                    : `Verify and switch live primary database from "${activeDbAdapter}" to "${selectedDbAdapter}"? Runs migrations, copies/seeds required records (companies, roles, users, menus, settings), smoke-tests DEMO & TDC logins, and keeps "${activeDbAdapter}" active if any step fails.`}
                </div>
                <div className={styles.actionsRow}>
                  <Button
                    type="button"
                    size="sm"
                    disabled={dbBusy}
                    onClick={() => void handleVerifyAndSwitchDatabase(selectedDbAdapter)}
                  >
                    {isAr ? 'بدء التحقق والتبديل' : 'Run Verify & Switch'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={dbBusy}
                    onClick={() => setConfirmSwitchOpen(false)}
                  >
                    {isAr ? 'إلغاء' : 'Cancel'}
                  </Button>
                </div>
              </div>
            )}

            {/* Scoped Actions Row */}
            {isDbItem && (
              <div className={styles.actionsRow}>
                {selectedItem !== 'memory' && (
                  <Button
                    type="button"
                    disabled={dbBusy}
                    onClick={() => void handleSaveDatabaseOnly(selectedDbAdapter)}
                  >
                    {isAr ? 'حفظ' : 'Save'}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  disabled={dbBusy}
                  onClick={() => void handleTestDatabase(selectedDbAdapter)}
                >
                  {isAr ? 'اختبار الاتصال' : 'Test connection'}
                </Button>
                <Button
                  type="button"
                  variant={selectedItem === 'memory' ? 'primary' : 'secondary'}
                  disabled={dbBusy}
                  onClick={() => setConfirmSwitchOpen(true)}
                >
                  {isAr ? 'التحقق والتبديل' : 'Verify and switch'}
                </Button>
                {previousAdapter && previousAdapter !== activeDbAdapter && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={dbBusy}
                    onClick={() => void handleSwitchBackDatabase(selectedDbAdapter)}
                  >
                    {isAr ? `العودة إلى ${previousAdapter}` : `Switch back to ${previousAdapter}`}
                  </Button>
                )}
                {selectedItem !== 'memory' && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={dbBusy}
                    onClick={() => void handleClearDatabase(selectedDbAdapter)}
                  >
                    {isAr ? 'مسح' : 'Clear'}
                  </Button>
                )}
              </div>
            )}

            {selectedItem === 'redis' && (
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
            )}

            {selectedItem === 'google_sheets' && (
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
            )}

            {/* MongoDB <-> PostgreSQL NDJSON Migration (shown cleanly on Mongo / Postgres) */}
            {(selectedItem === 'mongo' || selectedItem === 'postgres') && (
              <div className={styles.sectionBlock}>
                <div className={styles.sectionHeader}>
                  <div>
                    <h3 className={styles.sectionTitle}>
                      {isAr ? 'ترحيل البيانات MongoDB ↔ PostgreSQL (NDJSON)' : 'MongoDB ↔ PostgreSQL Migration (NDJSON)'}
                    </h3>
                    <p className={styles.sectionSub}>
                      {isAr
                        ? 'معاينة الأعداد وبصمة SHA-256 وخطة التراجع قبل تنفيذ الترحيل.'
                        : 'Dry-run counts, SHA-256 checksums, and safe rollback plan before execution.'}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setMigOpen((prev) => !prev)}
                  >
                    {migOpen ? (isAr ? 'إخفاء' : 'Hide') : (isAr ? 'فتح أداة الترحيل' : 'Open Migration Tool')}
                  </Button>
                </div>

                {migOpen && (
                  <div className={styles.stack}>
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
                              ? 'في المعاينة التجريبية: استخدام المحرك النشط كمصدر'
                              : 'For Dry Run: inspect active store as source'}
                          </span>
                        </label>
                      </div>
                    </div>

                    <div className={styles.actionsRow}>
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
                        {isAr ? 'تنفيذ الترحيل' : 'Execute Migration'}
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
                        </div>
                        <Table
                          tableId="data-conn-migration-collections"
                          userId={user.userId}
                          rows={migReport.collections}
                          rowKey={(c) => c.collection}
                          emptyText={isAr ? 'لا توجد مجموعات.' : 'No collections.'}
                          columns={[
                            {
                              key: 'collection',
                              header: isAr ? 'المجموعة' : 'Collection',
                              sortType: 'text',
                              filterType: 'text',
                              sortValue: (c) => c.collection,
                              filterValue: (c) => c.collection,
                              render: (c) => <span className={styles.mono}>{c.collection}</span>,
                            },
                            {
                              key: 'sourceCount',
                              header: isAr ? 'المصدر' : 'Source',
                              numeric: true,
                              sortType: 'number',
                              filterType: 'text',
                              sortValue: (c) => c.sourceCount,
                              filterValue: (c) => String(c.sourceCount),
                              render: (c) => <span className={styles.mono}>{c.sourceCount}</span>,
                            },
                            {
                              key: 'targetCount',
                              header: isAr ? 'الهدف' : 'Target',
                              numeric: true,
                              sortType: 'number',
                              filterType: 'text',
                              sortValue: (c) => c.targetCount,
                              filterValue: (c) => String(c.targetCount),
                              render: (c) => <span className={styles.mono}>{c.targetCount}</span>,
                            },
                            {
                              key: 'verified',
                              header: isAr ? 'متحقق' : 'Verified',
                              sortType: 'text',
                              filterType: 'select',
                              sortValue: (c) => (c.verified ? 'Yes' : 'Mismatch'),
                              filterValue: (c) => (c.verified ? 'Yes' : 'Mismatch'),
                              render: (c) => (c.verified ? (isAr ? 'نعم' : 'Yes') : (isAr ? 'اختلاف' : 'Mismatch')),
                            },
                            {
                              key: 'sha256',
                              header: 'SHA-256',
                              sortType: 'text',
                              filterType: 'text',
                              sortValue: (c) => c.sha256,
                              filterValue: (c) => c.sha256,
                              render: (c) => <span className={styles.mono}>{c.sha256.slice(0, 14)}…</span>,
                            },
                          ]}
                        />
                        {migReport.ndjsonPreviewSample && (
                          <pre className={styles.previewPre}>{migReport.ndjsonPreviewSample}</pre>
                        )}
                        {migReport.rollbackPlan.length > 0 && (
                          <ul className={styles.planList}>
                            {migReport.rollbackPlan.map((step, idx) => (
                              <li key={idx}>{step}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Compact Last 10 Checks History for Selected Item */}
            {renderHistorySection(selectedItem)}
          </div>

          {/* Diagnostics & Login Timings Drawer Card */}
          <div className={styles.detailCard}>
            <div className={styles.sectionHeader}>
              <div>
                <h3 className={styles.sectionTitle}>
                  {isAr ? 'تشخيص الاتصالات وتوقيت تسجيل الدخول' : 'Live Diagnostics & Login Timings'}
                </h3>
                <p className={styles.sectionSub}>
                  {isAr
                    ? 'تفاصيل خطوات الشبكة و TLS والمصادقة وتوقيت خطوات تسجيل الدخول الأخيرة.'
                    : 'DNS/TCP/TLS/Auth step breakdown, PG pool config, circuit breaker state, and login step latencies.'}
                </p>
              </div>
              <div className={styles.actionsRow}>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={diagBusy}
                  onClick={() => {
                    setDiagOpen(true);
                    void handleRunDiagnostics();
                  }}
                >
                  <Activity size={14} aria-hidden="true" />
                  <span>{diagBusy ? (isAr ? 'جارٍ الفحص…' : 'Running…') : (isAr ? 'تشغيل التشخيص' : 'Run Diagnostics')}</span>
                </Button>
                {diagReport && (
                  <Button type="button" size="sm" variant="secondary" onClick={() => setDiagOpen((p) => !p)}>
                    {diagOpen ? (isAr ? 'طي' : 'Collapse') : (isAr ? 'عرض' : 'Expand')}
                  </Button>
                )}
              </div>
            </div>

            {diagError && <div className={styles.feedbackErr}>{diagError}</div>}

            {diagOpen && diagReport && (
              <div className={styles.stack}>
                <div className={styles.telemetryRow}>
                  <strong>{isAr ? 'تم الفحص:' : 'Diagnosed:'}</strong>
                  <span className={styles.mono}>{formatShortTime(diagReport.diagnosedAtUtc)}</span>
                  <span>·</span>
                  <span>DB: {diagReport.database.ok ? 'OK' : diagReport.database.errorType || 'ERROR'}</span>
                  <span>·</span>
                  <span>
                    Redis:{' '}
                    {!diagReport.redis.configured
                      ? 'Off / Not configured'
                      : diagReport.redis.ok
                        ? 'OK'
                        : diagReport.redis.errorType || 'ERROR'}
                  </span>
                </div>

                {diagReport.database.poolConfig && (
                  <div className={styles.telemetryRow}>
                    <span>
                      Pool Max: <strong className={styles.mono}>{String(diagReport.database.poolConfig.maxConnections)}</strong>
                    </span>
                    <span>·</span>
                    <span>
                      Connect Timeout: <strong className={styles.mono}>{String(diagReport.database.poolConfig.connectionTimeoutMs)}ms</strong>
                    </span>
                    <span>·</span>
                    <span>
                      Statement Timeout: <strong className={styles.mono}>{String(diagReport.database.poolConfig.statementTimeoutMs)}ms</strong>
                    </span>
                    <span>·</span>
                    <span>
                      PgBouncer Safe: <strong className={styles.mono}>{String(diagReport.database.poolConfig.pgBouncerCompatible)}</strong>
                    </span>
                  </div>
                )}

                <div>
                  <h4 className={styles.sectionTitle} style={{ marginBottom: 6 }}>
                    {isAr ? 'خطوات فحص قاعدة البيانات' : 'Database Probe Steps'}
                  </h4>
                  {renderStepsTable(diagReport.database.steps, 'db-steps')}
                </div>

                <div>
                  <h4 className={styles.sectionTitle} style={{ marginBottom: 6 }}>
                    {isAr ? 'خطوات فحص Redis' : 'Redis Probe Steps'}
                  </h4>
                  {renderStepsTable(diagReport.redis.steps, 'redis-steps')}
                </div>

                <div>
                  <h4 className={styles.sectionTitle} style={{ marginBottom: 6 }}>
                    {isAr ? 'أحدث قياسات تسجيل الدخول (ms)' : 'Recent Login Step Timings (ms)'}
                  </h4>
                  <Table
                    tableId="data-conn-login-timings"
                    userId={user.userId}
                    rows={(diagReport.loginTimings || []).slice(0, 15).map((entry, idx) => {
                      const flat = entry as unknown as Partial<Record<
                        'rateLimitMs' | 'companyLookupMs' | 'userQueryMs' | 'passwordCheckMs' | 'onboardingCheckMs' | 'sessionCreateMs' | 'auditWriteMs',
                        number
                      >> & { timestampUtc?: string };
                      return {
                        ...entry,
                        recordedAtUtc: entry.recordedAtUtc || flat.timestampUtc || '',
                        route: entry.route || 'web',
                        steps: entry.steps ?? {
                          rateLimitMs: flat.rateLimitMs ?? 0,
                          companyLookupMs: flat.companyLookupMs ?? 0,
                          userQueryMs: flat.userQueryMs ?? 0,
                          passwordCheckMs: flat.passwordCheckMs ?? 0,
                          onboardingCheckMs: flat.onboardingCheckMs ?? 0,
                          sessionCreateMs: flat.sessionCreateMs ?? 0,
                          auditWriteMs: flat.auditWriteMs ?? 0,
                        },
                        _rowKey: `${entry.recordedAtUtc || flat.timestampUtc || 'row'}-${idx}`,
                      };
                    })}
                    rowKey={(entry) => entry._rowKey}
                    emptyText={
                      isAr
                        ? 'لم يتم تسجيل محاولات دخول منذ بدء تشغيل الخادم.'
                        : 'No login attempts recorded yet in this process.'
                    }
                    columns={[
                      { key: 'route', header: 'Route', sortType: 'text', filterType: 'text', sortValue: (e) => e.route, filterValue: (e) => e.route, render: (e) => <span className={styles.mono}>{e.route}</span> },
                      { key: 'outcome', header: 'Outcome', sortType: 'text', filterType: 'select', sortValue: (e) => e.outcome, filterValue: (e) => e.outcome, render: (e) => <span className={styles.mono}>{e.outcome}</span> },
                      { key: 'totalMs', header: 'Total', numeric: true, sortType: 'number', filterType: 'text', sortValue: (e) => e.totalMs ?? 0, filterValue: (e) => String(e.totalMs ?? 0), render: (e) => <span className={styles.mono}>{e.totalMs ?? 0} ms</span> },
                      { key: 'rateLimitMs', header: 'RateLimit', numeric: true, sortType: 'number', filterType: 'text', sortValue: (e) => e.steps?.rateLimitMs ?? 0, render: (e) => <span className={styles.mono}>{e.steps?.rateLimitMs ?? 0} ms</span> },
                      { key: 'companyLookupMs', header: 'Company', numeric: true, sortType: 'number', filterType: 'text', sortValue: (e) => e.steps?.companyLookupMs ?? 0, render: (e) => <span className={styles.mono}>{e.steps?.companyLookupMs ?? 0} ms</span> },
                      { key: 'userQueryMs', header: 'User', numeric: true, sortType: 'number', filterType: 'text', sortValue: (e) => e.steps?.userQueryMs ?? 0, render: (e) => <span className={styles.mono}>{e.steps?.userQueryMs ?? 0} ms</span> },
                      { key: 'passwordCheckMs', header: 'Pwd', numeric: true, sortType: 'number', filterType: 'text', sortValue: (e) => e.steps?.passwordCheckMs ?? 0, render: (e) => <span className={styles.mono}>{e.steps?.passwordCheckMs ?? 0} ms</span> },
                      { key: 'sessionCreateMs', header: 'Session', numeric: true, sortType: 'number', filterType: 'text', sortValue: (e) => e.steps?.sessionCreateMs ?? 0, render: (e) => <span className={styles.mono}>{e.steps?.sessionCreateMs ?? 0} ms</span> },
                      { key: 'auditWriteMs', header: 'Audit', numeric: true, sortType: 'number', filterType: 'text', sortValue: (e) => e.steps?.auditWriteMs ?? 0, render: (e) => <span className={styles.mono}>{e.steps?.auditWriteMs ?? 0} ms</span> },
                      { key: 'sessionBackend', header: 'Backend', sortType: 'text', filterType: 'select', sortValue: (e) => e.sessionBackend, filterValue: (e) => e.sessionBackend, render: (e) => <span className={styles.mono}>{e.sessionBackend}</span> },
                    ]}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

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
