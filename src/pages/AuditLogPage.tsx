import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { Card } from '../components/ui/Card';
import {
  getStoredPageSize,
  Table,
  type Column,
  type ColumnFilterValue,
  type SortDirection,
} from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type { AuditEntry } from '../types/api';
import { formatUtcTimestamp } from '../utils/format';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  userId?: string;
  entries: AuditEntry[];
  loading: boolean;
  hasMore?: boolean;
  onLoadMore?: () => void;
}

function summarizeDiff(before?: Record<string, unknown>, after?: Record<string, unknown>): string {
  if (!before && !after) return '—';
  const parts: string[] = [];
  if (before && Object.keys(before).length > 0) {
    parts.push(`before: ${JSON.stringify(before)}`);
  }
  if (after && Object.keys(after).length > 0) {
    parts.push(`after: ${JSON.stringify(after)}`);
  }
  return parts.join(' → ') || '—';
}

export function AuditLogPage({ lang, userId, entries, loading: initialLoading }: Props) {
  const t = translations[lang];
  const [items, setItems] = useState<AuditEntry[]>(entries);
  const [total, setTotal] = useState<number>(entries.length);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(() => getStoredPageSize('audit-logs', userId));
  const [sortBy, setSortBy] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<SortDirection | null>(null);
  const [q, setQ] = useState('');
  const [columnFilters, setColumnFilters] = useState<Record<string, ColumnFilterValue>>({});
  const [selectOptionsByCol, setSelectOptionsByCol] = useState<Record<string, string[]>>({});
  const [serverLoading, setServerLoading] = useState(false);

  const loadAuditLogs = useCallback(async () => {
    setServerLoading(true);
    try {
      const actorF = columnFilters.actor?.kind === 'select' ? columnFilters.actor.value : '';
      const actionF = columnFilters.action?.kind === 'select' ? columnFilters.action.value : '';
      const targetF = columnFilters.target?.kind === 'select' ? columnFilters.target.value : '';
      const summaryF = columnFilters.summary?.kind === 'text' ? columnFilters.summary.value : '';
      const diffF = columnFilters.diff?.kind === 'text' ? columnFilters.diff.value : '';
      const reasonF = columnFilters.reason?.kind === 'text' ? columnFilters.reason.value : '';
      const dateFilter = columnFilters.occurredAtUtc?.kind === 'date' ? columnFilters.occurredAtUtc : undefined;

      const res = await api.auditLogs({
        page,
        pageSize,
        q: q.trim() || undefined,
        actor: actorF || undefined,
        action: actionF || undefined,
        target: targetF || undefined,
        summary: summaryF.trim() || undefined,
        diff: diffF.trim() || undefined,
        reason: reasonF.trim() || undefined,
        dateFrom: dateFilter?.from || undefined,
        dateTo: dateFilter?.to || undefined,
        sortBy: sortBy ?? 'none',
        sortDir: sortDir ?? 'none',
      });
      setItems(res.items || []);
      setTotal(typeof res.total === 'number' ? res.total : (res.items || []).length);
      if (res.selectOptions) {
        setSelectOptionsByCol(res.selectOptions);
      }
    } catch {
      // Fallback to initial entries if offline/error
      setItems(entries);
      setTotal(entries.length);
    } finally {
      setServerLoading(false);
    }
  }, [page, pageSize, sortBy, sortDir, q, columnFilters, entries]);

  useEffect(() => {
    void loadAuditLogs();
  }, [loadAuditLogs]);

  const columns = useMemo<Column<AuditEntry>[]>(
    () => [
      {
        key: 'occurredAtUtc',
        header: t.occurredAt,
        sortType: 'date',
        filterType: 'date',
        sortValue: (a) => a.occurredAtUtc,
        render: (a) => <span className={styles.monoCell}>{formatUtcTimestamp(a.occurredAtUtc)}</span>,
      },
      {
        key: 'actor',
        header: t.actor,
        sortType: 'text',
        filterType: 'select',
        sortValue: (a) => a.actorUserId,
        filterValue: (a) => a.actorUserId,
        render: (a) => `${a.actorRole} · ${a.actorUserId.slice(0, 8)}`,
      },
      {
        key: 'action',
        header: t.action,
        sortType: 'text',
        filterType: 'select',
        sortValue: (a) => a.action,
        filterValue: (a) => a.action,
        render: (a) => <span className={styles.monoCell}>{a.action}</span>,
      },
      {
        key: 'target',
        header: t.target,
        sortType: 'text',
        filterType: 'select',
        sortValue: (a) => `${a.targetType}:${a.targetId}`,
        filterValue: (a) => a.targetType,
        render: (a) => `${a.targetType} (${a.targetId.slice(0, 8)})`,
      },
      {
        key: 'summary',
        header: t.summary,
        sortType: 'text',
        filterType: 'text',
        sortValue: (a) => a.summary,
        filterValue: (a) => a.summary,
        render: (a) => a.summary,
      },
      {
        key: 'diff',
        header: t.beforeAfter,
        sortType: 'text',
        filterType: 'text',
        sortValue: (a) => summarizeDiff(a.before, a.after),
        filterValue: (a) => summarizeDiff(a.before, a.after),
        render: (a) => <span className={styles.monoCell}>{summarizeDiff(a.before, a.after)}</span>,
      },
      {
        key: 'reason',
        header: t.reason,
        sortType: 'text',
        filterType: 'text',
        sortValue: (a) => a.reason || '',
        filterValue: (a) => a.reason || '',
        render: (a) => a.reason || '—',
      },
    ],
    [t],
  );

  return (
    <Card title={t.auditTrailTitle} subtitle={t.auditSubtitle}>
      <Table
        tableId="audit-logs"
        userId={userId}
        columns={columns}
        rows={items}
        rowKey={(a) => a.id}
        emptyText={t.emptyState}
        loading={initialLoading || serverLoading}
        loadingText={t.loading}
        serverMode={{
          total,
          page,
          pageSize,
          sortBy,
          sortDir,
          search: q,
          columnFilters,
          selectOptionsByCol,
          onStateChange: (next) => {
            setPage(next.page);
            setPageSize(next.pageSize);
            setSortBy(next.sortBy);
            setSortDir(next.sortDir);
            setQ(next.search);
            setColumnFilters(next.columnFilters);
          },
        }}
      />
    </Card>
  );
}
