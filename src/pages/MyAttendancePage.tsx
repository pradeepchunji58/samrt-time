import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { Clock, LogIn, LogOut, QrCode, FileWarning } from 'lucide-react';
import { api, fileToBase64 } from '../api/client';
import { TimeAmPmInput } from '../components/TimeAmPmInput';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../components/ui/Input';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import type { Lang } from '../i18n/translations';
import type {
  AttendanceAppealDTO,
  AttendanceMyStatusDTO,
  GreetingPeriod,
  Principal,
} from '../types/api';
import pagesStyles from './Pages.module.css';
import styles from './MyAttendancePage.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  onRefresh: () => void;
}

const APPEAL_REASONS = [
  'Forgot to punch',
  'System / GPS issue',
  'Field visit',
  'Approved mission',
  'Other',
];

function addDaysIso(isoDate: string | undefined | null, delta: number): string {
  const safe = typeof isoDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(isoDate)
    ? isoDate.slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const [y, m, d] = safe.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function formatLiveClockInTz(serverDate: Date, timezone: string): {
  time12: string;
  dateStr: string;
  greeting: GreetingPeriod;
} {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'UTC',
      hour12: false,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(serverDate);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
    const h24 = Number(get('hour')) % 24;
    const min = get('minute');
    const sec = get('second');
    const ampm = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    const greeting: GreetingPeriod = h24 < 12 ? 'morning' : h24 < 18 ? 'afternoon' : 'evening';
    return {
      time12: `${String(h12).padStart(2, '0')}:${min}:${sec} ${ampm}`,
      dateStr: `${get('weekday')}, ${get('day')} ${get('month')} ${get('year')}`,
      greeting,
    };
  } catch {
    return { time12: '--:--:--', dateStr: serverDate.toISOString().slice(0, 10), greeting: 'morning' };
  }
}

function greetingLabel(period: GreetingPeriod, lang: Lang): string {
  if (lang === 'ar') {
    if (period === 'morning') return 'صباح الخير';
    if (period === 'afternoon') return 'مساء الخير';
    return 'طاب مساؤك';
  }
  if (period === 'morning') return 'Good morning';
  if (period === 'afternoon') return 'Good afternoon';
  return 'Good evening';
}

function appealStatusTone(status: AttendanceAppealDTO['status']): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'approved') return 'success';
  if (status === 'rejected') return 'danger';
  if (status === 'returned' || status === 'pending' || status === 'pending_stage2') return 'warning';
  return 'neutral';
}

function appealStatusLabel(status: AttendanceAppealDTO['status'], lang: Lang): string {
  if (lang === 'ar') {
    if (status === 'pending') return 'قيد مراجعة المرحلة 1';
    if (status === 'pending_stage2') return 'قيد اعتماد المرحلة 2';
    if (status === 'approved') return 'معتمد';
    if (status === 'rejected') return 'مرفوض';
    return 'مُعاد للموظف';
  }
  if (status === 'pending') return 'Pending Stage 1';
  if (status === 'pending_stage2') return 'Pending Stage 2';
  if (status === 'approved') return 'Approved';
  if (status === 'rejected') return 'Rejected';
  return 'Returned';
}

export function MyAttendancePage({ lang, user, onRefresh }: Props) {
  const [status, setStatus] = useState<AttendanceMyStatusDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyPunch, setBusyPunch] = useState(false);

  // Server-seeded ticking clock
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Punch controls
  const [earlyReason, setEarlyReason] = useState('');
  const [earlyReasonForced, setEarlyReasonForced] = useState(false);
  const [qrTokenInput, setQrTokenInput] = useState('');

  // C6 Appeal later controls
  const [appealOpen, setAppealOpen] = useState(false);
  const [appealDate, setAppealDate] = useState('');
  const [appealCheckIn, setAppealCheckIn] = useState('08:30');
  const [appealCheckOut, setAppealCheckOut] = useState('17:00');
  const [appealReasonCat, setAppealReasonCat] = useState(APPEAL_REASONS[0]);
  const [appealNote, setAppealNote] = useState('');
  const [appealProof, setAppealProof] = useState<{
    originalName: string;
    mimeType: string;
    dataBase64: string;
  } | null>(null);
  const [submittingAppeal, setSubmittingAppeal] = useState(false);

  const loadStatus = useCallback(async () => {
    setError(null);
    try {
      const res = await api.attendanceMyStatus();
      setStatus(res);
      const srvMs = Date.parse(res.serverNowUtc);
      if (Number.isFinite(srvMs)) {
        setClockOffsetMs(srvMs - Date.now());
      }
      const dateBase = res.workDateLocal || new Date().toISOString().slice(0, 10);
      setAppealDate((prev) => prev || addDaysIso(dateBase, -1));
      setAppealCheckIn((prev) => prev || res.shift?.startLocal24 || '08:30');
      setAppealCheckOut((prev) => prev || res.shift?.endLocal24 || '17:00');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load attendance status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const liveClock = useMemo(() => {
    const srvNow = new Date(nowTick + clockOffsetMs);
    return formatLiveClockInTz(srvNow, status?.timezone || 'Asia/Riyadh');
  }, [nowTick, clockOffsetMs, status?.timezone]);

  const mustProvideEarlyReason = useMemo(() => {
    if (!status) return false;
    if (earlyReasonForced) return true;
    return status.earlyCheckoutReasonRequiredNow;
  }, [status, earlyReasonForced]);

  const appealMinDate = useMemo(() => {
    if (!status) return '';
    return addDaysIso(status.workDateLocal, -Math.max(1, status.appealMaxDaysBack || 7));
  }, [status]);

  const appealMaxDate = useMemo(() => {
    if (!status) return '';
    return addDaysIso(status.workDateLocal, -1);
  }, [status]);

  async function executePunch(punchType: 'check_in' | 'check_out', useQr: boolean) {
    if (!status) return;
    setError(null);
    setNotice(null);

    if (punchType === 'check_out' && mustProvideEarlyReason && !earlyReason.trim()) {
      setEarlyReasonForced(true);
      setError(
        lang === 'ar'
          ? 'يرجى إدخال سبب الانصراف المبكر قبل تأكيد الخروج.'
          : 'Please enter an early check-out reason before checking out.',
      );
      return;
    }

    if (useQr && !qrTokenInput.trim()) {
      setError(lang === 'ar' ? 'أدخل رمز QR للمشروع أولاً.' : 'Please scan or paste the project QR token.');
      return;
    }

    setBusyPunch(true);
    try {
      const res = await api.punch({
        workSiteId: status.employee.workSiteId,
        punchType,
        source: useQr ? 'qr' : 'web',
        qrToken: useQr ? qrTokenInput.trim() : undefined,
        earlyCheckoutReason: punchType === 'check_out' && earlyReason.trim() ? earlyReason.trim() : undefined,
        idempotencyKey: `web-${user.userId}-${punchType}-${Date.now()}`,
      });
      setEarlyReason('');
      setEarlyReasonForced(false);
      if (useQr) setQrTokenInput('');
      setNotice(
        punchType === 'check_in'
          ? `Checked in successfully via ${res.source || (useQr ? 'qr' : 'web')}.`
          : `Checked out successfully via ${res.source || (useQr ? 'qr' : 'web')}.`,
      );
      await loadStatus();
      onRefresh();
    } catch (err) {
      const apiErr = err as Error & { code?: string };
      if (apiErr.code === 'EARLY_CHECKOUT_REASON_REQUIRED') {
        setEarlyReasonForced(true);
      }
      setError(apiErr.message || 'Punch failed');
    } finally {
      setBusyPunch(false);
    }
  }

  async function handleProofFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setError('Proof attachment must not exceed 2 MB.');
      return;
    }
    const base64 = await fileToBase64(file);
    setAppealProof({
      originalName: file.name,
      mimeType: file.type || 'application/octet-stream',
      dataBase64: base64,
    });
  }

  async function handleSubmitAppeal(e: FormEvent) {
    e.preventDefault();
    if (!appealDate || !appealCheckIn || !appealCheckOut) {
      setError('Appeal date, check-in time, and check-out time are required.');
      return;
    }
    setSubmittingAppeal(true);
    setError(null);
    setNotice(null);
    try {
      await api.submitAttendanceAppeal({
        workDateLocal: appealDate,
        requestedCheckInLocal: appealCheckIn,
        requestedCheckOutLocal: appealCheckOut,
        reasonCategory: appealReasonCat,
        reasonNote: appealNote.trim() || undefined,
        proofFile: appealProof || undefined,
      });
      setAppealNote('');
      setAppealProof(null);
      setAppealOpen(false);
      setNotice(
        lang === 'ar'
          ? 'تم إرسال استئناف الحضور للمراجعة.'
          : 'Attendance appeal submitted for manager review.',
      );
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit appeal');
    } finally {
      setSubmittingAppeal(false);
    }
  }

  const appealColumns: Column<AttendanceAppealDTO>[] = [
    {
      key: 'date',
      header: lang === 'ar' ? 'التاريخ' : 'Date',
      sortType: 'date',
      sortValue: (a) => a.workDateLocal,
      filterType: 'date',
      filterValue: (a) => a.workDateLocal,
      render: (a) => <span className={pagesStyles.monoCell}>{a.workDateLocal}</span>,
    },
    {
      key: 'times',
      header: lang === 'ar' ? 'الوقت المطلوب' : 'Requested Window',
      sortValue: (a) => `${a.requestedCheckInLocal} – ${a.requestedCheckOutLocal}`,
      filterType: 'text',
      filterValue: (a) => `${a.requestedCheckIn12h || a.requestedCheckInLocal} – ${a.requestedCheckOut12h || a.requestedCheckOutLocal}`,
      render: (a) => (
        <span className={pagesStyles.monoCell}>
          {a.requestedCheckIn12h || a.requestedCheckInLocal} – {a.requestedCheckOut12h || a.requestedCheckOutLocal}
        </span>
      ),
    },
    {
      key: 'reason',
      header: lang === 'ar' ? 'السبب' : 'Reason',
      filterType: 'select',
      render: (a) => a.reasonCategory,
    },
    {
      key: 'status',
      header: lang === 'ar' ? 'الحالة' : 'Status',
      filterType: 'select',
      filterValue: (a) => appealStatusLabel(a.status, lang),
      render: (a) => <StatusText tone={appealStatusTone(a.status)} label={appealStatusLabel(a.status, lang)} />,
    },
    {
      key: 'comment',
      header: lang === 'ar' ? 'ملاحظة المراجع' : 'Reviewer Comment',
      filterType: 'text',
      render: (a) => a.decisionComment || '—',
    },
  ];

  const recentColumns: Column<AttendanceMyStatusDTO['recentRecords'][number]>[] = [
    {
      key: 'date',
      header: lang === 'ar' ? 'التاريخ' : 'Date',
      sortType: 'date',
      sortValue: (r) => r.workDateLocal,
      filterType: 'date',
      filterValue: (r) => r.workDateLocal,
      render: (r) => <span className={pagesStyles.monoCell}>{r.workDateLocal}</span>,
    },
    { key: 'in', header: lang === 'ar' ? 'الدخول' : 'Check-In', render: (r) => r.checkInLocal12 || '—' },
    { key: 'out', header: lang === 'ar' ? 'الخروج' : 'Check-Out', render: (r) => r.checkOutLocal12 || '—' },
    {
      key: 'source',
      header: lang === 'ar' ? 'المصدر' : 'Channel',
      filterType: 'select',
      render: (r) => r.source || 'web',
    },
    {
      key: 'status',
      header: lang === 'ar' ? 'الحالة' : 'Status',
      filterType: 'select',
      render: (r) => r.status,
    },
  ];

  if (loading && !status) {
    return (
      <Card title={lang === 'ar' ? 'حضوري' : 'My Attendance'}>
        <div style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>Loading attendance workspace...</div>
      </Card>
    );
  }

  const webEnabled = Boolean(status && status.webPunchAllowed && status.allowedPunchSources.includes('web'));
  const qrEnabled = Boolean(status && status.allowedPunchSources.includes('qr'));
  const checkedIn = Boolean(status?.todayRecord?.checkInUtc && !status?.todayRecord?.checkOutUtc);

  return (
    <div className={styles.pageWrap}>
      {error && <div className={pagesStyles.errorBox}>{error}</div>}
      {notice && <div className={pagesStyles.successBox}>{notice}</div>}

      {status && (
        <section className={styles.heroCard}>
          <div className={styles.greetingBlock}>
            <h1 className={styles.greetingTitle}>
              {greetingLabel(liveClock.greeting, lang)}, {status.employee.fullName}
            </h1>
            <div className={styles.greetingMeta}>
              {status.employee.employeeCode ? `${status.employee.employeeCode} · ` : ''}
              {status.employee.department} · {status.employee.workSiteName}
            </div>
          </div>

          <div className={styles.clockBlock}>
            <div className={styles.clockDigits}>{liveClock.time12}</div>
            <div className={styles.clockSub}>
              {liveClock.dateStr} · {status.timezone} ({status.timezoneOffsetLabel})
            </div>
          </div>
        </section>
      )}

      {status && (
        <div className={styles.gridTwo}>
          <Card title={lang === 'ar' ? 'تسجيل الحضور والانصراف' : 'Clock In / Clock Out'}>
            <div className={styles.shiftInfoRow}>
              <div className={styles.shiftStat}>
                <span className={styles.shiftStatLabel}>{lang === 'ar' ? 'الوردية اليوم' : "Today's Shift"}</span>
                <span className={styles.shiftStatValue}>
                  {status.shift.startLocal12} – {status.shift.endLocal12}
                </span>
              </div>
              <div className={styles.shiftStat}>
                <span className={styles.shiftStatLabel}>{lang === 'ar' ? 'حالة اليوم' : "Today's Status"}</span>
                <span className={styles.shiftStatValue}>
                  {status.todayRecord?.checkOutLocal12
                    ? `${lang === 'ar' ? 'انصرف' : 'Completed'} (${status.todayRecord.checkInLocal12} → ${status.todayRecord.checkOutLocal12})`
                    : status.todayRecord?.checkInLocal12
                      ? `${lang === 'ar' ? 'متواجد منذ' : 'Checked in at'} ${status.todayRecord.checkInLocal12}`
                      : lang === 'ar'
                        ? 'لم يسجل بعد'
                        : 'Not checked in yet'}
                </span>
              </div>
            </div>

            {!webEnabled && (
              <div className={styles.blockedNotice}>
                {status.webPunchBlockedReason ||
                  (lang === 'ar'
                    ? 'افتح تطبيق Workspace على الجوال لتسجيل الحضور.'
                    : 'Open the Workspace app to punch.')}
              </div>
            )}

            <div className={styles.punchRow}>
              <button
                type="button"
                className={styles.checkInBtn}
                disabled={busyPunch || !webEnabled}
                onClick={() => void executePunch('check_in', false)}
              >
                <LogIn size={18} />
                <span>{lang === 'ar' ? 'تسجيل دخول' : 'Check In'}</span>
              </button>
              <button
                type="button"
                className={styles.checkOutBtn}
                disabled={busyPunch || !webEnabled}
                onClick={() => void executePunch('check_out', false)}
              >
                <LogOut size={18} />
                <span>{lang === 'ar' ? 'تسجيل خروج' : 'Check Out'}</span>
              </button>
            </div>

            {(checkedIn || mustProvideEarlyReason) && status.earlyCheckoutReasonMode !== 'never' && (
              <div className={styles.earlyBox}>
                <div className={styles.earlyTitle}>
                  <Clock size={14} style={{ verticalAlign: 'middle', marginInlineEnd: 6 }} />
                  {mustProvideEarlyReason
                    ? lang === 'ar'
                      ? 'مطلوب سبب الانصراف المبكر'
                      : 'Early Check-Out Reason Required'
                    : lang === 'ar'
                      ? 'سبب الانصراف المبكر (اختياري)'
                      : 'Early Check-Out Reason (Optional)'}
                </div>
                <TextField
                  id="my-early-checkout-reason"
                  label=""
                  value={earlyReason}
                  onChange={(e) => setEarlyReason(e.target.value)}
                  placeholder={
                    lang === 'ar'
                      ? 'مثال: موعد طبي، مهمة ميدانية...'
                      : 'e.g., Medical appointment, urgent family errand, client departure'
                  }
                />
              </div>
            )}

            {qrEnabled && (
              <div className={styles.qrCard}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  <QrCode size={16} />
                  <span>{lang === 'ar' ? 'تسجيل الحضور عبر رمز QR للموقع' : 'Project QR Check-In / Check-Out'}</span>
                </div>
                <TextField
                  id="my-qr-token"
                  label=""
                  value={qrTokenInput}
                  onChange={(e) => setQrTokenInput(e.target.value)}
                  placeholder="Paste scanned QR token or sa-qr://... payload"
                />
                <div className={styles.punchRow}>
                  <button
                    type="button"
                    className={styles.checkInBtn}
                    disabled={busyPunch}
                    onClick={() => void executePunch('check_in', true)}
                  >
                    <QrCode size={16} />
                    <span>{lang === 'ar' ? 'دخول عبر QR' : 'QR Check In'}</span>
                  </button>
                  <button
                    type="button"
                    className={styles.checkOutBtn}
                    disabled={busyPunch}
                    onClick={() => void executePunch('check_out', true)}
                  >
                    <QrCode size={16} />
                    <span>{lang === 'ar' ? 'خروج عبر QR' : 'QR Check Out'}</span>
                  </button>
                </div>
              </div>
            )}
          </Card>

          <Card
            title={lang === 'ar' ? 'استئناف الحضور الفائت (Appeal later)' : 'Missed Punch? Appeal Later'}
            action={
              <Button
                type="button"
                size="sm"
                variant={appealOpen ? 'secondary' : 'primary'}
                onClick={() => setAppealOpen((o) => !o)}
              >
                <FileWarning size={14} />
                <span>{appealOpen ? (lang === 'ar' ? 'إغلاق' : 'Close') : (lang === 'ar' ? 'تقديم استئناف' : 'Appeal later')}</span>
              </Button>
            }
          >
            <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginTop: 0 }}>
              {lang === 'ar'
                ? `يمكنك تقديم طلب استئناف للأيام السابقة حتى ${status.appealMaxDaysBack} يوماً من تاريخ اليوم.`
                : `Submit a retrospective attendance correction for past days within the configured ${status.appealMaxDaysBack}-day window.`}
            </p>

            {appealOpen && (
              <form onSubmit={handleSubmitAppeal}>
                <div className={styles.appealFormGrid}>
                  <TextField
                    id="appeal-date"
                    type="date"
                    label={lang === 'ar' ? 'تاريخ العمل' : 'Work Date (Past Only)'}
                    min={appealMinDate}
                    max={appealMaxDate}
                    value={appealDate}
                    onChange={(e) => setAppealDate(e.target.value)}
                    required
                  />
                  <SelectField
                    id="appeal-reason-category"
                    label={lang === 'ar' ? 'فئة السبب' : 'Reason'}
                    value={appealReasonCat}
                    onChange={(e) => setAppealReasonCat(e.target.value)}
                  >
                    {APPEAL_REASONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </SelectField>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                      {lang === 'ar' ? 'وقت الدخول' : 'Check-In Time (AM/PM)'}
                    </div>
                    <TimeAmPmInput
                      id="appeal-in-time"
                      value={appealCheckIn}
                      onChange={setAppealCheckIn}
                      ariaLabelPrefix="Appeal check-in"
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                      {lang === 'ar' ? 'وقت الخروج' : 'Check-Out Time (AM/PM)'}
                    </div>
                    <TimeAmPmInput
                      id="appeal-out-time"
                      value={appealCheckOut}
                      onChange={setAppealCheckOut}
                      ariaLabelPrefix="Appeal check-out"
                    />
                  </div>
                </div>
                <div style={{ marginTop: 12 }}>
                  <TextAreaField
                    id="appeal-note"
                    label={lang === 'ar' ? 'تفاصيل إضافية' : 'Additional Details'}
                    value={appealNote}
                    onChange={(e) => setAppealNote(e.target.value)}
                    placeholder="Optional explanation for manager & HR review"
                  />
                </div>
                <div className={styles.fileRow}>
                  <label style={{ cursor: 'pointer', fontWeight: 600 }}>
                    <input
                      type="file"
                      accept="image/*,application/pdf"
                      style={{ display: 'none' }}
                      onChange={(e) => void handleProofFile(e)}
                    />
                    <span style={{ textDecoration: 'underline' }}>
                      {appealProof
                        ? `Attached: ${appealProof.originalName}`
                        : lang === 'ar'
                          ? 'إرفاق إثبات (PDF/صورة، حد 2 ميجابايت)'
                          : 'Attach Proof (PDF/Image, max 2 MB)'}
                    </span>
                  </label>
                  {appealProof && (
                    <Button type="button" size="sm" variant="secondary" onClick={() => setAppealProof(null)}>
                      Remove
                    </Button>
                  )}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
                  <Button type="submit" disabled={submittingAppeal}>
                    {submittingAppeal ? 'Submitting...' : lang === 'ar' ? 'إرسال الاستئناف' : 'Submit Appeal'}
                  </Button>
                </div>
              </form>
            )}

            <div style={{ marginTop: 16 }}>
              <Table
                tableId="my-attendance-appeals"
                userId={user.userId}
                columns={appealColumns}
                rows={status.recentAppeals}
                rowKey={(a) => a.id}
                emptyText={lang === 'ar' ? 'لا توجد طلبات استئناف حديثة.' : 'No recent attendance appeals.'}
              />
            </div>
          </Card>
        </div>
      )}

      {status && (
        <Card title={lang === 'ar' ? 'سجلات الحضور الأخيرة' : 'Recent Attendance Records'}>
          <Table
            tableId="my-attendance-recent"
            userId={user.userId}
            columns={recentColumns}
            rows={status.recentRecords}
            rowKey={(r) => r.id}
            emptyText={lang === 'ar' ? 'لا توجد سجلات حضور حديثة.' : 'No recent attendance records.'}
          />
        </Card>
      )}
    </div>
  );
}
