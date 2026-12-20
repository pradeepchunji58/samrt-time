import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  Database,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { api } from '../../api/client';
import { Button } from '../ui/Button';
import { SelectField, TextField } from '../ui/Input';
import type { Lang } from '../../i18n/translations';
import type {
  DuckDbBackupItemDTO,
  DuckDbDiagnosticsDTO,
  ReportingStoreStatusDTO,
} from '../../types/api';

interface Props {
  lang: Lang;
  onStatusChanged?: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DuckDbConnectionPanel({ lang, onStatusChanged }: Props) {
  const isAr = lang === 'ar';
  const [diag, setDiag] = useState<DuckDbDiagnosticsDTO | null>(null);
  const [rptStatus, setRptStatus] = useState<ReportingStoreStatusDTO | null>(null);
  const [backups, setBackups] = useState<DuckDbBackupItemDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const [mode, setMode] = useState<'memory' | 'file'>('memory');
  const [dbPath, setDbPath] = useState('data/workspace.duckdb');
  const [memoryLimit, setMemoryLimit] = useState('256MB');
  const [threads, setThreads] = useState('2');
  const [tempDir, setTempDir] = useState('data/duckdb-tmp');
  const [backupEnabled, setBackupEnabled] = useState(true);
  const [useFastReporting, setUseFastReporting] = useState(true);
  const [restoreConfirmId, setRestoreConfirmId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [statusRes, rptRes, bkRes] = await Promise.all([
        api.getDuckDbStatus(),
        api.getReportingStoreStatus().catch(() => null),
        api.listDuckDbBackups().catch(() => ({ items: [] })),
      ]);
      setDiag(statusRes);
      setRptStatus(rptRes);
      setBackups(bkRes.items || []);
      setMode(statusRes.mode);
      setDbPath(statusRes.filePath || 'data/workspace.duckdb');
      setMemoryLimit(statusRes.security?.memoryLimit || '256MB');
      setThreads(String(statusRes.security?.threads ?? 2));
      setTempDir(statusRes.security?.tempDirectory || 'data/duckdb-tmp');
      setBackupEnabled(Boolean(statusRes.backupEnabled));
      setUseFastReporting(Boolean(statusRes.useFastReportingStore));
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to load DuckDB status' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleTest() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.testDuckDbConnection({
        mode,
        path: mode === 'file' ? dbPath.trim() : undefined,
        memoryLimit: memoryLimit.trim(),
        threads: Number(threads) || 2,
        tempDir: tempDir.trim(),
      });
      setFeedback({ ok: res.ok, text: `${res.message} (${res.latencyMs}ms)` });
      await loadAll();
      onStatusChanged?.();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'DuckDB test failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleSave() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.saveDuckDbConfig({
        mode,
        path: dbPath.trim(),
        memoryLimit: memoryLimit.trim(),
        threads: Number(threads) || 2,
        tempDir: tempDir.trim(),
        backupEnabled,
        useFastReportingStore: useFastReporting,
      });
      setFeedback({ ok: true, text: res.message });
      await loadAll();
      onStatusChanged?.();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Failed to save DuckDB settings' });
    } finally {
      setBusy(false);
    }
  }

  async function handleBackupNow() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createDuckDbBackup();
      setFeedback({
        ok: true,
        text: isAr
          ? `تم إنشاء النسخة الاحتياطية ${res.backup.fileName} (${formatBytes(res.backup.sizeBytes)}).`
          : `Created compressed backup ${res.backup.fileName} (${formatBytes(res.backup.sizeBytes)}). Pruned ${res.prunedCount} older backups.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Backup failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleRestore(backupId: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.restoreDuckDbBackup(backupId);
      setRestoreConfirmId(null);
      setFeedback({
        ok: true,
        text: isAr
          ? `تمت استعادة ${res.restoredRows} صف من ${res.fileName}.`
          : `Restored ${res.restoredRows} rows across ${res.restoredTables} tables from ${res.fileName}.`,
      });
      await loadAll();
      onStatusChanged?.();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Restore failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleRebuildReporting() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.rebuildReportingStore();
      setRptStatus(res.status);
      setFeedback({
        ok: true,
        text: isAr ? 'تمت إعادة بناء نسخة التقارير السريعة.' : 'Rebuilt DuckDB fast reporting store.',
      });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Rebuild failed' });
    } finally {
      setBusy(false);
    }
  }

  if (loading && !diag) {
    return (
      <div className="py-6 text-sm" style={{ color: 'var(--text-muted)' }}>
        {isAr ? 'جاري تحميل حالة DuckDB...' : 'Loading DuckDB status...'}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {diag && !diag.available && (
        <div
          className="flex items-start gap-3 rounded-2xl p-4 text-sm"
          style={{
            backgroundColor: 'var(--peach-soft, var(--warning-soft, var(--surface-alt, var(--bg))))',
            border: '1px solid var(--border)',
            color: 'var(--text)',
          }}
        >
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div>
            <div className="font-semibold">
              {isAr ? 'الوحدة الاختيارية DuckDB غير محملة' : 'DuckDB optional module unavailable — running fallback'}
            </div>
            <div className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
              {diag.persistenceWarning}
            </div>
          </div>
        </div>
      )}

      {diag && diag.available && (
        <div
          className="flex items-start gap-3 rounded-2xl p-4 text-sm"
          style={{
            backgroundColor: 'var(--peach-soft, var(--warning-soft, var(--surface-alt, var(--bg))))',
            border: '1px solid var(--border)',
            color: 'var(--text)',
          }}
        >
          <HardDrive size={18} className="mt-0.5 shrink-0" />
          <div>
            <div className="font-semibold">
              {diag.mode === 'memory'
                ? isAr
                  ? 'وضع الذاكرة — تُفقد البيانات عند إعادة التشغيل'
                  : 'Memory mode — data is lost on server restart'
                : isAr
                  ? 'وضع الملف — ملف محلي على القرص'
                  : 'File mode — local disk storage warning'}
            </div>
            <div className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
              {diag.persistenceWarning}
            </div>
          </div>
        </div>
      )}

      {/* Diagnostics summary grid */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {isAr ? 'الوضع' : 'Mode'}
          </div>
          <div className="mt-1 text-base font-semibold capitalize">{diag?.mode ?? mode}</div>
        </div>
        <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {isAr ? 'حجم الملف' : 'File size'}
          </div>
          <div className="mt-1 text-base font-semibold">
            {diag?.mode === 'file' ? formatBytes(diag.fileSizeBytes) : isAr ? 'في الذاكرة' : 'In-memory'}
          </div>
        </div>
        <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {isAr ? 'إجمالي الصفوف' : 'Total rows'}
          </div>
          <div className="mt-1 text-base font-semibold">{(diag?.totalRows ?? 0).toLocaleString()}</div>
        </div>
        <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {isAr ? 'آخر نسخة احتياطية' : 'Last backup'}
          </div>
          <div className="mt-1 text-xs font-semibold">
            {diag?.lastBackupAtUtc ? new Date(diag.lastBackupAtUtc).toISOString().slice(0, 16).replace('T', ' ') + 'Z' : '—'}
          </div>
        </div>
      </div>

      {/* Security Posture */}
      <div className="rounded-2xl p-4" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <ShieldCheck size={16} />
          <span>{isAr ? 'إعدادات الأمان المفروضة' : 'Enforced DuckDB Security Settings'}</span>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <span className="rounded-full px-3 py-1" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
            enable_external_access = false
          </span>
          <span className="rounded-full px-3 py-1" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
            allow_unsigned_extensions = false
          </span>
          <span className="rounded-full px-3 py-1" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
            autoinstall_known_extensions = false
          </span>
          <span className="rounded-full px-3 py-1" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
            autoload_known_extensions = false
          </span>
        </div>
      </div>

      {/* Configuration */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <SelectField
          id="duckdb-mode"
          label={isAr ? 'وضع التشغيل' : 'Storage Mode'}
          value={mode}
          onChange={(e) => setMode(e.target.value === 'file' ? 'file' : 'memory')}
        >
          <option value="memory">{isAr ? 'الذاكرة (للتجربة والاختبار)' : 'Memory (default for demo & testing)'}</option>
          <option value="file">{isAr ? 'ملف محلي على القرص (DUCKDB_PATH)' : 'File (local disk path)'}</option>
        </SelectField>
        <TextField
          id="duckdb-path"
          label={isAr ? 'مسار ملف DuckDB' : 'Database File Path'}
          value={dbPath}
          onChange={(e) => setDbPath(e.target.value)}
          placeholder="data/workspace.duckdb"
          disabled={mode !== 'file'}
        />
        <TextField
          id="duckdb-mem"
          label={isAr ? 'حد الذاكرة' : 'Memory Limit'}
          value={memoryLimit}
          onChange={(e) => setMemoryLimit(e.target.value)}
          placeholder="256MB"
        />
        <TextField
          id="duckdb-threads"
          type="number"
          label={isAr ? 'عدد الخيوط' : 'Worker Threads'}
          value={threads}
          onChange={(e) => setThreads(e.target.value)}
        />
        <TextField
          id="duckdb-tmp"
          label={isAr ? 'مجلد الملفات المؤقتة' : 'Temp Directory'}
          value={tempDir}
          onChange={(e) => setTempDir(e.target.value)}
          placeholder="data/duckdb-tmp"
        />
      </div>

      <div className="flex flex-col gap-3 rounded-2xl p-4" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
        <label className="flex items-center gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={backupEnabled}
            onChange={(e) => setBackupEnabled(e.target.checked)}
          />
          <span>
            {isAr
              ? 'نسخ احتياطي يومي مضغوط إلى خزنة المستندات (يحتفظ بآخر 7 نسخ)'
              : 'Automatic daily compressed backup to Document Vault in file mode (keep last 7)'}
          </span>
        </label>
        <label className="flex items-center gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={useFastReporting}
            onChange={(e) => setUseFastReporting(e.target.checked)}
          />
          <span>
            {isAr
              ? 'استخدام مخزن التقارير السريع (DuckDB)'
              : 'Use fast reporting store (DuckDB analytical copy)'}
          </span>
        </label>
        {rptStatus && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            <span className="inline-flex items-center gap-1.5">
              <Zap size={13} />
              {rptStatus.usingPrimaryDuckDb
                ? isAr
                  ? 'يقرأ مباشرة من قاعدة DuckDB الأساسية بدون نسخة مكررة'
                  : 'Reading directly from primary DuckDB (no duplicate copy needed)'
                : isAr
                  ? `الفاصل الزمني للمزامنة: ${rptStatus.syncIntervalSeconds}ث · الحد الأقصى للتأخر: ${rptStatus.maxStalenessSeconds}ث`
                  : `Sync interval: ${rptStatus.syncIntervalSeconds}s · Max staleness: ${rptStatus.maxStalenessSeconds}s`}
            </span>
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void handleRebuildReporting()}>
              <RefreshCw size={13} />
              <span>{isAr ? 'إعادة البناء' : 'Rebuild'}</span>
            </Button>
          </div>
        )}
      </div>

      {feedback && (
        <div
          className="rounded-xl px-4 py-2.5 text-sm"
          style={{
            backgroundColor: feedback.ok
              ? 'var(--olive-soft, var(--bg))'
              : 'var(--peach-soft, var(--bg))',
            border: '1px solid var(--border)',
            color: 'var(--text)',
          }}
        >
          {feedback.text}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy} onClick={() => void handleSave()}>
          <Database size={14} />
          <span>{isAr ? 'حفظ الإعدادات' : 'Save DuckDB settings'}</span>
        </Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void handleTest()}>
          <RefreshCw size={14} />
          <span>{isAr ? 'اختبار الاتصال' : 'Test connection'}</span>
        </Button>
        {diag?.active && (
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void handleBackupNow()}>
            <ArchiveRestore size={14} />
            <span>{isAr ? 'نسخ احتياطي الآن' : 'Backup now'}</span>
          </Button>
        )}
      </div>

      {/* Vault Backups list */}
      <div className="rounded-2xl p-4" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
        <div className="mb-3 flex items-center justify-between">
          <div className="text-sm font-semibold">
            {isAr ? 'النسخ الاحتياطية في خزنة المستندات (آخر 7)' : 'Document Vault Backups (latest 7)'}
          </div>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {backups.length} / 7
          </span>
        </div>
        {backups.length === 0 ? (
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {isAr
              ? 'لا توجد نسخ احتياطية مضغوطة حتى الآن.'
              : 'No compressed DuckDB backups recorded yet.'}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {backups.map((b) => (
              <div
                key={b.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs"
                style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{b.fileName}</div>
                  <div style={{ color: 'var(--text-muted)' }}>
                    {formatBytes(b.sizeBytes)} · {new Date(b.uploadedAtUtc).toISOString().replace('T', ' ').slice(0, 19)}Z
                  </div>
                </div>
                {restoreConfirmId === b.id ? (
                  <div className="flex items-center gap-1.5">
                    <Button type="button" size="sm" disabled={busy} onClick={() => void handleRestore(b.id)}>
                      {isAr ? 'تأكيد الاستعادة' : 'Confirm restore'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => setRestoreConfirmId(null)}
                    >
                      {isAr ? 'إلغاء' : 'Cancel'}
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy || !diag?.active}
                    onClick={() => setRestoreConfirmId(b.id)}
                  >
                    {isAr ? 'استعادة' : 'Restore'}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
