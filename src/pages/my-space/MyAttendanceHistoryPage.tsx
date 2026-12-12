import { useCallback, useEffect, useState } from 'react';
import { FileDown } from 'lucide-react';
import { api } from '../../api/client';
import { PdfViewerModal } from '../../components/PdfViewerModal';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Input';
import { StatusText } from '../../components/ui/StatusText';
import { Table, type Column } from '../../components/ui/Table';
import type { Lang } from '../../i18n/translations';
import type { MyAttendanceHistoryDTO } from '../../types/api';
import styles from '../Pages.module.css';

interface Props {
  lang: Lang;
}

function statusTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'Present' || status === 'Appealed') return 'success';
  if (status === 'Late' || status === 'Leave') return 'warning';
  if (status === 'Absent') return 'danger';
  return 'neutral';
}

export function MyAttendanceHistoryPage({ lang }: Props) {
  const [yearMonth, setYearMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [data, setData] = useState<MyAttendanceHistoryDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pdfOpen, setPdfOpen] = useState(false);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.myAttendanceHistory(yearMonth);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load attendance history');
    } finally {
      setLoading(false);
    }
  }, [yearMonth]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const columns: Column<MyAttendanceHistoryDTO['rows'][number]>[] = [
    {
      key: 'date',
      header: lang === 'ar' ? 'التاريخ' : 'Date',
      sortType: 'date',
      sortValue: (r) => r.workDateLocal,
      filterType: 'date',
      filterValue: (r) => r.workDateLocal,
      searchValue: (r) => `${r.workDateLocal} ${r.weekday}`,
      render: (r) => <span className={styles.monoCell}>{r.workDateLocal} ({r.weekday})</span>,
    },
    {
      key: 'code',
      header: lang === 'ar' ? 'الرمز' : 'Code',
      filterType: 'select',
      render: (r) => <span className={styles.monoCell}>{r.code}</span>,
    },
    {
      key: 'status',
      header: lang === 'ar' ? 'الحالة' : 'Status',
      filterType: 'select',
      filterValue: (r) => r.status,
      render: (r) => <StatusText tone={statusTone(r.status)} label={r.status} />,
    },
    {
      key: 'in',
      header: lang === 'ar' ? 'الدخول' : 'Check-In',
      render: (r) => <span className={styles.monoCell}>{r.checkInLocal12 || '—'}</span>,
    },
    {
      key: 'out',
      header: lang === 'ar' ? 'الخروج' : 'Check-Out',
      render: (r) => <span className={styles.monoCell}>{r.checkOutLocal12 || '—'}</span>,
    },
    {
      key: 'source',
      header: lang === 'ar' ? 'المصدر' : 'Channel',
      filterType: 'select',
      render: (r) => r.source,
    },
    {
      key: 'hours',
      header: lang === 'ar' ? 'الساعات' : 'Worked',
      numeric: true,
      sortType: 'number',
      sortValue: (r) => r.workedMinutes,
      filterType: 'text',
      filterValue: (r) =>
        r.workedMinutes > 0 ? `${Math.floor(r.workedMinutes / 60)}h ${String(r.workedMinutes % 60).padStart(2, '0')}m` : '—',
      render: (r) => (
        <span className={styles.monoCell}>
          {r.workedMinutes > 0 ? `${Math.floor(r.workedMinutes / 60)}h ${String(r.workedMinutes % 60).padStart(2, '0')}m` : '—'}
        </span>
      ),
    },
    {
      key: 'notes',
      header: lang === 'ar' ? 'ملاحظات / السبب' : 'Notes / Reason',
      render: (r) => r.earlyCheckoutReason || r.notes || '—',
    },
  ];

  const counts = data?.counts;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      {error && <div className={styles.errorBox}>{error}</div>}

      <Card
        title={lang === 'ar' ? 'سجل حضوري الشهري' : 'My Attendance History'}
        action={
          <div className={styles.actionRow}>
            <TextField
              id="my-history-month"
              type="month"
              label=""
              value={yearMonth}
              onChange={(e) => setYearMonth(e.target.value)}
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setPdfOpen(true)}
            >
              <FileDown size={14} />
              <span>{lang === 'ar' ? 'تصدير PDF' : 'Export B&W PDF'}</span>
            </Button>
          </div>
        }
      >
        {counts && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
              gap: 'var(--space-3)',
              marginBottom: 'var(--space-4)',
            }}
          >
            {[
              { label: lang === 'ar' ? 'حاضر' : 'Present', value: counts.present },
              { label: lang === 'ar' ? 'متأخر' : 'Late', value: counts.late },
              { label: lang === 'ar' ? 'غائب' : 'Absent', value: counts.absent },
              { label: lang === 'ar' ? 'إجازة' : 'Leave', value: counts.leave },
              { label: lang === 'ar' ? 'عطلة' : 'Holiday', value: counts.holiday },
              { label: lang === 'ar' ? 'استئنافات معتمدة' : 'Appealed', value: counts.appealed },
              {
                label: lang === 'ar' ? 'إجمالي الساعات' : 'Total Hours',
                value: (counts.totalWorkedMinutes / 60).toFixed(1),
              },
            ].map((item) => (
              <div
                key={item.label}
                style={{
                  padding: 'var(--space-3)',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--color-border)',
                  backgroundColor: 'var(--color-surface-subtle)',
                }}
              >
                <div style={{ fontSize: 11, color: 'var(--color-text-muted)', fontWeight: 600 }}>
                  {item.label}
                </div>
                <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--color-text)', marginTop: 2 }}>
                  {item.value}
                </div>
              </div>
            ))}
          </div>
        )}

        {loading && !data ? (
          <div style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>Loading monthly attendance history...</div>
        ) : (
          <Table
            tableId="my-attendance-history"
            columns={columns}
            rows={data?.rows || []}
            rowKey={(r) => r.workDateLocal}
            emptyText={lang === 'ar' ? 'لا توجد سجلات لهذا الشهر.' : 'No attendance records found for this month.'}
          />
        )}
      </Card>

      {data && data.appeals.length > 0 && (
        <Card title={lang === 'ar' ? 'طلبات الاستئناف في هذا الشهر' : 'Appeals in Selected Month'}>
          <Table
            tableId="my-attendance-month-appeals"
            columns={[
              {
                key: 'd',
                header: 'Date',
                sortType: 'date',
                sortValue: (a) => a.workDateLocal,
                filterType: 'date',
                filterValue: (a) => a.workDateLocal,
                render: (a) => <span className={styles.monoCell}>{a.workDateLocal}</span>,
              },
              { key: 'w', header: 'Requested Window', render: (a) => `${a.requestedCheckIn12h || a.requestedCheckInLocal} – ${a.requestedCheckOut12h || a.requestedCheckOutLocal}` },
              { key: 'r', header: 'Reason', filterType: 'select', render: (a) => a.reasonCategory },
              { key: 's', header: 'Status', filterType: 'select', filterValue: (a) => a.status, render: (a) => <StatusText tone={a.status === 'approved' ? 'success' : a.status === 'rejected' ? 'danger' : 'warning'} label={a.status} /> },
              { key: 'c', header: 'Comment', render: (a) => a.decisionComment || '—' },
            ]}
            rows={data.appeals}
            rowKey={(a) => a.id}
            emptyText="No appeals"
          />
        </Card>
      )}

      <PdfViewerModal
        open={pdfOpen}
        onClose={() => setPdfOpen(false)}
        title={lang === 'ar' ? 'كشف سجل الحضور الشهري' : 'My Attendance History PDF'}
        pdfPath={api.myAttendanceHistoryPdfPath(yearMonth)}
        filename={`my-attendance-${yearMonth}.pdf`}
        subtitle={`${data?.employee.fullName || ''} · ${yearMonth}`}
      />
    </div>
  );
}
