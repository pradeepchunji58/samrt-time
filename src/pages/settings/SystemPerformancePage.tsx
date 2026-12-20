import { useCallback, useEffect, useState } from 'react';
import { Gauge, Play, RefreshCw, ShieldCheck, Zap } from 'lucide-react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import type { Lang } from '../../i18n/translations';
import type {
  PerformanceBenchmarkResultDTO,
  ReportingStoreStatusDTO,
} from '../../types/api';

interface Props {
  lang: Lang;
}

export function SystemPerformancePage({ lang }: Props) {
  const isAr = lang === 'ar';
  const [status, setStatus] = useState<ReportingStoreStatusDTO | null>(null);
  const [benchmark, setBenchmark] = useState<PerformanceBenchmarkResultDTO | null>(null);
  const [running, setRunning] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const s = await api.getReportingStoreStatus();
      setStatus(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load reporting status');
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function handleToggleReporting() {
    if (!status) return;
    setToggling(true);
    setError(null);
    try {
      await api.saveDuckDbConfig({ useFastReportingStore: !status.enabled });
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update reporting setting');
    } finally {
      setToggling(false);
    }
  }

  async function handleRebuild() {
    setRebuilding(true);
    setError(null);
    try {
      const res = await api.rebuildReportingStore();
      setStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rebuild reporting store');
    } finally {
      setRebuilding(false);
    }
  }

  async function handleBenchmark() {
    setRunning(true);
    setError(null);
    try {
      const result = await api.runPerformanceBenchmark(200_000);
      setBenchmark(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Benchmark failed');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {error && (
        <div
          className="rounded-2xl px-4 py-3 text-sm"
          style={{
            backgroundColor: 'var(--peach-soft, var(--bg))',
            border: '1px solid var(--border)',
            color: 'var(--text)',
          }}
        >
          {error}
        </div>
      )}

      <Card
        title={isAr ? 'مخزن التقارير السريع (DuckDB)' : 'Fast Reporting Store (DuckDB)'}
        action={
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="secondary" disabled={toggling || !status} onClick={() => void handleToggleReporting()}>
              <Zap size={14} />
              <span>
                {status?.enabled
                  ? isAr
                    ? 'إيقاف التقارير السريعة'
                    : 'Disable fast reports'
                  : isAr
                    ? 'تفعيل التقارير السريعة'
                    : 'Enable fast reports'}
              </span>
            </Button>
            <Button type="button" size="sm" disabled={rebuilding} onClick={() => void handleRebuild()}>
              <RefreshCw size={14} />
              <span>{rebuilding ? (isAr ? 'جاري البناء...' : 'Rebuilding...') : isAr ? 'إعادة البناء' : 'Rebuild'}</span>
            </Button>
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-2xl p-4" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {isAr ? 'الحالة' : 'Status'}
            </div>
            <div className="mt-1 text-base font-semibold">
              {status?.enabled ? (isAr ? 'مفعّل' : 'Enabled') : isAr ? 'متوقف' : 'Disabled'}
            </div>
          </div>
          <div className="rounded-2xl p-4" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {isAr ? 'الوضع' : 'Mode'}
            </div>
            <div className="mt-1 text-base font-semibold">
              {status?.usingPrimaryDuckDb
                ? isAr
                  ? 'قراءة مباشرة من DuckDB'
                  : 'Direct primary DuckDB'
                : isAr
                  ? 'نسخة تحليلية متزامنة'
                  : 'Incremental DuckDB copy'}
            </div>
          </div>
          <div className="rounded-2xl p-4" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {isAr ? 'الحد الأقصى للتأخر قبل العودة للقاعدة الرئيسية' : 'Staleness fallback threshold'}
            </div>
            <div className="mt-1 text-base font-semibold">{status?.maxStalenessSeconds ?? 600}s</div>
          </div>
        </div>
      </Card>

      <Card
        title={isAr ? 'اختبار الأداء (200,000 سجل حضور اصطناعي)' : 'Performance Benchmark (200,000 synthetic rows)'}
        action={
          <Button type="button" disabled={running} onClick={() => void handleBenchmark()}>
            <Play size={14} />
            <span>
              {running
                ? isAr
                  ? 'جاري الاختبار...'
                  : 'Running benchmark...'
                : isAr
                  ? 'تشغيل اختبار الأداء'
                  : 'Benchmark'}
            </span>
          </Button>
        }
      >
        <p className="mb-4 text-sm" style={{ color: 'var(--text-muted)' }}>
          {isAr
            ? 'ينشئ نسخة مؤقتة معزولة تضم 200,000 سجل اصطناعي فقط (دون أي بيانات موظفين حقيقية)، ويقارن زمن التقارير الرئيسية بين القاعدة الرئيسية وDuckDB، ثم يحذف جميع البيانات المؤقتة فوراً.'
            : 'Seeds 200,000 purely synthetic attendance rows into an isolated temporary database (no real employee data), compares main report timings side by side against DuckDB columnar SQL, and deletes all temporary files afterward.'}
        </p>

        {!benchmark ? (
          <div
            className="flex flex-col items-center justify-center gap-2 rounded-2xl py-10 text-center"
            style={{ backgroundColor: 'var(--bg)', border: '1px dashed var(--border)' }}
          >
            <Gauge size={28} style={{ color: 'var(--text-muted)' }} />
            <div className="text-sm font-medium">
              {isAr ? 'لم يتم تشغيل اختبار الأداء بعد' : 'No benchmark results yet'}
            </div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {isAr ? 'اضغط على زر اختبار الأداء لبدء المقارنة' : 'Click Benchmark to measure side-by-side timings.'}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {isAr ? 'الصفوف المختبرة' : 'Synthetic rows'}
                </div>
                <div className="mt-1 text-lg font-semibold">{benchmark.rowCount.toLocaleString()}</div>
              </div>
              <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {isAr ? 'القاعدة الرئيسية' : 'Main DB total'}
                </div>
                <div className="mt-1 text-lg font-semibold">{benchmark.totalMainDbMs.toFixed(1)} ms</div>
              </div>
              <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  DuckDB
                </div>
                <div className="mt-1 text-lg font-semibold">{benchmark.totalDuckDbMs.toFixed(1)} ms</div>
              </div>
              <div className="rounded-2xl p-3" style={{ backgroundColor: 'var(--olive-soft, var(--bg))', border: '1px solid var(--border)' }}>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {isAr ? 'معامل التسريع' : 'Overall speedup'}
                </div>
                <div className="mt-1 text-lg font-semibold">{benchmark.overallSpeedup}x</div>
              </div>
            </div>

            <div className="overflow-x-auto rounded-2xl" style={{ border: '1px solid var(--border)' }}>
              <table className="w-full text-start text-sm">
                <thead style={{ backgroundColor: 'var(--bg)' }}>
                  <tr>
                    <th className="px-4 py-2.5 text-start font-medium">{isAr ? 'التقرير' : 'Report'}</th>
                    <th className="px-4 py-2.5 text-end font-medium">{isAr ? 'القاعدة الرئيسية (ms)' : 'Main DB (ms)'}</th>
                    <th className="px-4 py-2.5 text-end font-medium">DuckDB (ms)</th>
                    <th className="px-4 py-2.5 text-end font-medium">{isAr ? 'الفرق' : 'Speedup'}</th>
                    <th className="px-4 py-2.5 text-center font-medium">{isAr ? 'تطابق النتائج' : 'Matched'}</th>
                  </tr>
                </thead>
                <tbody>
                  {benchmark.metrics.map((m) => (
                    <tr key={m.report} style={{ borderTop: '1px solid var(--border)' }}>
                      <td className="px-4 py-2.5 font-medium">{m.report}</td>
                      <td className="px-4 py-2.5 text-end tabular-nums">{m.mainDbMs.toFixed(2)}</td>
                      <td className="px-4 py-2.5 text-end tabular-nums">{m.duckDbMs.toFixed(2)}</td>
                      <td className="px-4 py-2.5 text-end font-semibold tabular-nums">{m.speedup}x</td>
                      <td className="px-4 py-2.5 text-center">
                        {m.rowCountMatched ? '✓' : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              <ShieldCheck size={14} />
              <span>
                {benchmark.duckDbVersion} ·{' '}
                {benchmark.cleanedUp
                  ? isAr
                    ? 'تم حذف جميع البيانات المؤقتة بنجاح'
                    : 'All temporary synthetic benchmark data was deleted'
                  : isAr
                    ? 'تحذير: تعذر حذف مجلد الاختبار المؤقت'
                    : 'Warning: temp cleanup incomplete'}
              </span>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
