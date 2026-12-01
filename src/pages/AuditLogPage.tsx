import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Table, type Column } from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type { AuditEntry } from '../types/api';
import { formatUtcTimestamp } from '../utils/format';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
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

export function AuditLogPage({ lang, entries, loading, hasMore, onLoadMore }: Props) {
  const t = translations[lang];

  const columns: Column<AuditEntry>[] = [
    { key: 'time', header: t.occurredAt, render: (a) => <span className={styles.monoCell}>{formatUtcTimestamp(a.occurredAtUtc)}</span> },
    { key: 'actor', header: t.actor, render: (a) => `${a.actorRole} · ${a.actorUserId.slice(0, 8)}` },
    { key: 'action', header: t.action, render: (a) => <span className={styles.monoCell}>{a.action}</span> },
    { key: 'target', header: t.target, render: (a) => `${a.targetType} (${a.targetId.slice(0, 8)})` },
    { key: 'summary', header: t.summary, render: (a) => a.summary },
    { key: 'diff', header: t.beforeAfter, render: (a) => <span className={styles.monoCell}>{summarizeDiff(a.before, a.after)}</span> },
    { key: 'reason', header: t.reason, render: (a) => a.reason || '—' },
  ];

  return (
    <Card title={t.auditTrailTitle} subtitle={t.auditSubtitle}>
      <Table
        columns={columns}
        rows={entries}
        rowKey={(a) => a.id}
        emptyText={t.emptyState}
        loading={loading}
        loadingText={t.loading}
      />
      {hasMore && onLoadMore && (
        <div className={styles.toolbar} style={{ marginTop: 'var(--space-4)', marginBottom: 0 }}>
          <Button variant="secondary" onClick={onLoadMore} disabled={loading}>
            {t.loadMore}
          </Button>
        </div>
      )}
    </Card>
  );
}
