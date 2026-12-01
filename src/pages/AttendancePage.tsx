import { useState } from 'react';
import { api } from '../api/client';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type { AttendanceRecord, Principal } from '../types/api';
import { formatUtcInTimezone } from '../utils/format';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  records: AttendanceRecord[];
  loading: boolean;
  onRefresh: () => void;
}

export function AttendancePage({ lang, user, records, loading, onRefresh }: Props) {
  const t = translations[lang];
  const [filter, setFilter] = useState<'all' | 'pending' | 'remote'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const canReview = user.permissions.includes('*') || user.permissions.includes('attendance:review');

  const filtered = records.filter((r) => {
    if (filter === 'pending') return r.approvalStatus === 'pending_review';
    if (filter === 'remote') return r.mode === 'remote_no_biometric';
    return true;
  });

  async function handleReview(recordId: string, approve: boolean) {
    setBusyId(recordId);
    try {
      await api.reviewAttendance(recordId, approve);
      onRefresh();
    } finally {
      setBusyId(null);
    }
  }

  function exportCsv() {
    const header = ['Employee', 'WorkSite', 'Timezone', 'Mode', 'CheckInUTC', 'CheckOutUTC', 'Status', 'Approval', 'RemoteNote'];
    const rows = filtered.map((r) => [
      r.employeeName,
      r.workSiteName,
      r.siteTimezone,
      r.mode,
      r.checkInUtc,
      r.checkOutUtc || '',
      r.status,
      r.approvalStatus,
      `"${(r.remoteNote || '').replace(/"/g, '""')}"`,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'attendance-log.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const columns: Column<AttendanceRecord>[] = [
    { key: 'emp', header: t.employee, render: (r) => r.employeeName },
    { key: 'site', header: t.site, render: (r) => `${r.workSiteName} · ${r.siteTimezone}` },
    {
      key: 'mode',
      header: t.mode,
      render: (r) => (
        <div>
          <div>{r.mode === 'remote_no_biometric' ? t.remoteNoBiometric : t.officeGeofence}</div>
          {r.remoteNote && <div className={styles.moduleMeta}>{r.remoteNote}</div>}
        </div>
      ),
    },
    {
      key: 'in',
      header: t.checkInTime,
      numeric: true,
      render: (r) => formatUtcInTimezone(r.checkInUtc, r.siteTimezone, lang),
    },
    {
      key: 'out',
      header: t.checkOutTime,
      numeric: true,
      render: (r) => formatUtcInTimezone(r.checkOutUtc, r.siteTimezone, lang),
    },
    {
      key: 'status',
      header: t.status,
      render: (r) => (
        <StatusText
          tone={r.status === 'late' || r.status === 'weekend_work' ? 'warning' : 'neutral'}
          label={r.status.replace('_', ' ')}
        />
      ),
    },
    {
      key: 'approval',
      header: t.approval,
      render: (r) => (
        <StatusText
          tone={
            r.approvalStatus === 'approved' || r.approvalStatus === 'auto_verified'
              ? 'success'
              : r.approvalStatus === 'rejected'
                ? 'danger'
                : 'warning'
          }
          label={r.approvalStatus.replace('_', ' ')}
        />
      ),
    },
  ];

  if (canReview) {
    columns.push({
      key: 'actions',
      header: t.actions,
      render: (r) =>
        r.approvalStatus === 'pending_review' ? (
          <div className={styles.actionRow}>
            <Button size="sm" onClick={() => handleReview(r.id, true)} disabled={busyId === r.id}>
              {t.approve}
            </Button>
            <Button size="sm" variant="danger" onClick={() => handleReview(r.id, false)} disabled={busyId === r.id}>
              {t.reject}
            </Button>
          </div>
        ) : (
          '—'
        ),
    });
  }

  return (
    <Card title={t.attendanceLog}>
      <div className={styles.toolbar}>
        <Tabs
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: t.filterAll },
            { value: 'pending', label: t.filterPending },
            { value: 'remote', label: t.filterRemote },
          ]}
        />
        <Button variant="secondary" size="sm" onClick={exportCsv}>
          {t.exportCsv}
        </Button>
      </div>

      <Table
        columns={columns}
        rows={filtered}
        rowKey={(r) => r.id}
        emptyText={t.emptyState}
        loading={loading}
        loadingText={t.loading}
      />
    </Card>
  );
}
