import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { TextField } from '../components/ui/Input';
import { Table, type Column } from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import { formatUtcTimestamp } from '../utils/format';
import styles from './Pages.module.css';

interface Greeting {
  id: string;
  message: string;
  createdBy: string;
  createdAtUtc: string;
}

interface Props {
  lang: Lang;
  userId?: string;
}

export function HelloPage({ lang, userId }: Props) {
  const t = translations[lang];
  const [items, setItems] = useState<Greeting[]>([]);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.helloList();
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load hello module');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handlePing(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.helloPing(message);
      setMessage('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ping failed');
    }
  }

  const columns: Column<Greeting>[] = [
    {
      key: 'msg',
      header: t.helloMessageLabel,
      sortType: 'text',
      filterType: 'text',
      sortValue: (g) => g.message,
      filterValue: (g) => g.message,
      render: (g) => g.message,
    },
    {
      key: 'by',
      header: t.actor,
      sortType: 'text',
      filterType: 'select',
      sortValue: (g) => g.createdBy,
      filterValue: (g) => g.createdBy,
      render: (g) => g.createdBy,
    },
    {
      key: 'at',
      header: t.occurredAt,
      sortType: 'date',
      filterType: 'date',
      sortValue: (g) => g.createdAtUtc,
      render: (g) => <span className={styles.monoCell}>{formatUtcTimestamp(g.createdAtUtc)}</span>,
    },
  ];

  return (
    <Card title={t.helloTitle} subtitle={t.helloSubtitle}>
      {error && <div className={styles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
      <form className={styles.toolbar} onSubmit={handlePing}>
        <div className={styles.toolbarGroup}>
          <TextField
            id="hello-msg"
            label={t.helloMessageLabel}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={t.helloPlaceholder}
          />
        </div>
        <Button type="submit">{t.helloSendPing}</Button>
      </form>
      <Table
        tableId="hello-messages"
        userId={userId}
        columns={columns}
        rows={items}
        rowKey={(g) => g.id}
        emptyText={t.emptyState}
        loading={loading}
        loadingText={t.loading}
      />
    </Card>
  );
}
