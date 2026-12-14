import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { api } from '../api/client';
import { apiUrl, appPublicUrl } from '../config/runtime';
import { DocumentSplitPreviewPane, type PreviewableDocumentItem } from '../components/DocumentSplitPreviewPane';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type {
  EmployeeDTO,
  GeofenceZoneDTO,
  ImportRowResult,
  InvitationDTO,
  NationalIdType,
  OnboardingDashboardDTO,
  OnboardingSubmissionDTO,
  Principal,
  ShiftDefinitionDTO,
  WorkSite,
} from '../types/api';
import pagesStyles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  workSites: WorkSite[];
  employees: EmployeeDTO[];
  initialTab?: 'allowlist' | 'import' | 'reviews';
  mode?: 'dashboard' | 'candidates' | 'tasks';
  onOpenPhoto?: () => void;
  onOpenSecurity?: () => void;
  onRefreshWorkspace: () => void;
}

type QueueBucket = 'ready' | 'incomplete' | 'all';

const MISSING_LABELS: Record<string, { en: string; ar: string }> = {
  fullNameEn: { en: 'Full Name (EN)', ar: 'الاسم بالإنجليزية' },
  department: { en: 'Department', ar: 'القسم' },
  emergencyContactName: { en: 'Emergency Contact Name', ar: 'اسم جهة الطوارئ' },
  emergencyContactPhone: { en: 'Emergency Phone', ar: 'هاتف الطوارئ' },
  consentAccepted: { en: 'Signed Consent', ar: 'إقرار الموافقة' },
  photoFileId: { en: 'Portrait Photo', ar: 'الصورة الشخصية' },
  idDocumentFileId: { en: 'ID Document', ar: 'وثيقة الهوية' },
};

function formatMissingItem(key: string, lang: Lang): string {
  const entry = MISSING_LABELS[key];
  if (!entry) return key;
  return lang === 'ar' ? entry.ar : entry.en;
}

export function InvitationsOnboardingPage({
  lang,
  user,
  workSites,
  employees,
  initialTab,
  mode = 'dashboard',
  onOpenPhoto,
  onOpenSecurity,
  onRefreshWorkspace,
}: Props) {
  const t = translations[lang];
  const isAr = lang === 'ar';

  const [tab, setTab] = useState<'overview' | 'allowlist' | 'import' | 'reviews'>(
    mode === 'dashboard'
      ? 'overview'
      : initialTab || (mode === 'candidates' ? 'reviews' : 'allowlist'),
  );
  const [queueBucket, setQueueBucket] = useState<QueueBucket>('all');
  const [dashSiteFilter, setDashSiteFilter] = useState('');
  const [dashboard, setDashboard] = useState<OnboardingDashboardDTO | null>(null);
  const [invitations, setInvitations] = useState<InvitationDTO[]>([]);
  const [reviews, setReviews] = useState<Array<{ submission: OnboardingSubmissionDTO; invitation: InvitationDTO | null }>>([]);
  const [shifts, setShifts] = useState<ShiftDefinitionDTO[]>([]);
  const [zones, setZones] = useState<GeofenceZoneDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add invitation modal
  const [addOpen, setAddOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [nationalIdType, setNationalIdType] = useState<NationalIdType>('saudi_national_id');
  const [nationalId, setNationalId] = useState('');
  const [fullName, setFullName] = useState('');
  const [department, setDepartment] = useState('Operations');
  const [workSiteId, setWorkSiteId] = useState(workSites[0]?.id || '');
  const [managerId, setManagerId] = useState('');
  const [joiningDate, setJoiningDate] = useState(new Date().toISOString().slice(0, 10));

  // Activation code display modal (shown to HR to copy)
  const [issuedActivation, setIssuedActivation] = useState<{
    code: string;
    activationPath: string;
    expiresAtUtc: string;
    email: string;
  } | null>(null);

  // CSV/Excel import state
  const [csvText, setCsvText] = useState(
    'email,mobile,nationalIdType,nationalId,name,department\nali.new@example.sa,0507778899,saudi_national_id,1099112233,Ali Al-Zahrani,Operations',
  );
  const [importReport, setImportReport] = useState<{
    importedCount: number;
    errorCount: number;
    results: ImportRowResult[];
  } | null>(null);

  // Admin review modal & split document preview
  const [activeReview, setActiveReview] = useState<{
    submission: OnboardingSubmissionDTO;
    invitation: InvitationDTO | null;
  } | null>(null);
  const [previewDoc, setPreviewDoc] = useState<PreviewableDocumentItem | null>(null);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewSiteId, setReviewSiteId] = useState('');
  const [reviewShiftId, setReviewShiftId] = useState('');
  const [reviewZoneId, setReviewZoneId] = useState('');
  const [reviewManagerId, setReviewManagerId] = useState('');
  const [reviewRole, setReviewRole] = useState('Employee');
  const [approvedCreds, setApprovedCreds] = useState<{ employeeCode: string; temporaryPassword: string } | null>(null);

  const canReadInvitations = user.permissions.includes('*') || user.permissions.includes('invitations:read');
  const canWrite = user.permissions.includes('*') || user.permissions.includes('invitations:write');

  useEffect(() => {
    if (mode === 'dashboard') {
      setTab('overview');
    } else if (initialTab) {
      setTab(initialTab);
    }
  }, [initialTab, mode]);

  const loadAll = useCallback(async () => {
    if (!canReadInvitations) return;
    setLoading(true);
    setError(null);
    try {
      const [dashRes, invRes, revRes, shRes, znRes] = await Promise.all([
        api.onboardingDashboard(dashSiteFilter || undefined),
        api.invitations(),
        api.onboardingReviews(),
        api.schedulingShifts().catch(() => ({ items: [] })),
        api.geofenceZones().catch(() => ({ zones: [] })),
      ]);
      setDashboard(dashRes);
      setInvitations(invRes.items);
      setReviews(revRes.items);
      setShifts(shRes.items);
      setZones(znRes.zones);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load onboarding data');
    } finally {
      setLoading(false);
    }
  }, [canReadInvitations, dashSiteFilter]);

  useEffect(() => {
    if (canReadInvitations) void loadAll();
  }, [canReadInvitations, loadAll]);

  const combinedQueue = useMemo(() => {
    const revByInv = new Map(reviews.map((r) => [r.submission.invitationId, r]));
    const siteLookup = new Map(workSites.map((s) => [s.id, s.name]));
    return invitations
      .map((inv) => {
        const rev = revByInv.get(inv.id);
        const submission = rev?.submission ?? null;
        const pct = submission?.completenessPercent ?? inv.completenessPercent ?? 0;
        const missing = submission?.missingItems ?? inv.missingItems ?? [];
        const isReady =
          submission?.status === 'Submitted' ||
          (pct === 100 && inv.status !== 'Approved' && inv.status !== 'Rejected' && inv.status !== 'Revoked' && inv.status !== 'Expired');
        const isIncomplete =
          inv.status !== 'Approved' &&
          inv.status !== 'Rejected' &&
          inv.status !== 'Revoked' &&
          inv.status !== 'Expired' &&
          !isReady;
        const siteId = submission?.workSiteId || inv.workSiteId || '';
        return {
          invitation: inv,
          submission,
          completenessPercent: pct,
          missingItems: missing,
          isReady,
          isIncomplete,
          siteName: siteLookup.get(siteId) || 'Unassigned',
        };
      })
      .filter((item) => {
        if (queueBucket === 'ready') return item.isReady;
        if (queueBucket === 'incomplete') return item.isIncomplete;
        return true;
      });
  }, [invitations, reviews, workSites, queueBucket]);

  const queueCounts = useMemo(() => {
    const revByInv = new Map(reviews.map((r) => [r.submission.invitationId, r]));
    let ready = 0;
    let incomplete = 0;
    for (const inv of invitations) {
      const sub = revByInv.get(inv.id)?.submission;
      const pct = sub?.completenessPercent ?? inv.completenessPercent ?? 0;
      const isClosed = inv.status === 'Approved' || inv.status === 'Rejected' || inv.status === 'Revoked' || inv.status === 'Expired';
      if (isClosed) continue;
      if (sub?.status === 'Submitted' || pct === 100) {
        ready += 1;
      } else {
        incomplete += 1;
      }
    }
    return { ready, incomplete, total: invitations.length };
  }, [invitations, reviews]);

  async function handleCreateInvite(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await api.createInvitation({
        email,
        mobile,
        nationalIdType,
        nationalId,
        fullName,
        department,
        workSiteId: workSiteId || undefined,
        managerId: managerId || undefined,
        joiningDate,
      });
      setAddOpen(false);
      setEmail('');
      setMobile('');
      setNationalId('');
      setFullName('');
      setNotice(isAr ? 'تمت إضافة المرشح إلى قائمة الدعوات.' : 'Candidate added to invitation allowlist.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create invitation');
    }
  }

  async function handleIssueActivation(inv: InvitationDTO) {
    setError(null);
    try {
      const res = await api.issueActivation(inv.id, 48);
      setIssuedActivation({ ...res, email: inv.email });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not issue activation code');
    }
  }

  async function handleSpreadsheetFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const resultStr = String(reader.result || '');
        const base64 = resultStr.includes(',') ? resultStr.split(',').pop() || '' : '';
        const report = await api.importInvitations({ base64, filename: file.name });
        setImportReport(report);
        await loadAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Import failed');
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  async function handleImportCsvText() {
    setError(null);
    try {
      const report = await api.importInvitations({ text: csvText });
      setImportReport(report);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    }
  }

  async function handleDecision(decision: 'approve' | 'reject' | 'request_changes') {
    if (!activeReview) return;
    setError(null);
    try {
      const res = await api.decideOnboardingReview(activeReview.submission.invitationId, {
        decision,
        comment: reviewComment,
        workSiteId: reviewSiteId || activeReview.submission.workSiteId || undefined,
        shiftId: reviewShiftId || shifts[0]?.id,
        geofenceZoneId: reviewZoneId || undefined,
        managerId: reviewManagerId || undefined,
        role: reviewRole,
      });
      if (decision === 'approve' && res.employeeCode && res.temporaryPassword) {
        setApprovedCreds({ employeeCode: res.employeeCode, temporaryPassword: res.temporaryPassword });
        onRefreshWorkspace();
      } else {
        setActiveReview(null);
        setPreviewDoc(null);
      }
      setReviewComment('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    }
  }

  function openCandidateReview(sub: OnboardingSubmissionDTO, inv: InvitationDTO | null) {
    setApprovedCreds(null);
    setActiveReview({ submission: sub, invitation: inv });
    setReviewSiteId(sub.workSiteId || inv?.workSiteId || workSites[0]?.id || '');
    setReviewShiftId(shifts[0]?.id || '');
    setReviewZoneId(zones[0]?.id || '');
    setReviewManagerId(inv?.managerId || '');
    if (sub.idDocumentFileId) {
      setPreviewDoc({
        id: sub.idDocumentFileId,
        title: `${sub.fullNameEn || inv?.email || 'Candidate'} — ID Document`,
        docType: 'National ID / Iqama / Passport',
        mimeType: 'application/pdf',
        url: apiUrl(`/onboarding/files/${encodeURIComponent(sub.idDocumentFileId)}`),
      });
    } else if (sub.photoFileId) {
      setPreviewDoc({
        id: sub.photoFileId,
        title: `${sub.fullNameEn || inv?.email || 'Candidate'} — Portrait Photo`,
        docType: 'Portrait Photo',
        mimeType: 'image/jpeg',
        url: apiUrl(`/onboarding/files/${encodeURIComponent(sub.photoFileId)}`),
      });
    } else {
      setPreviewDoc(null);
    }
  }

  const invColumns: Column<InvitationDTO>[] = [
    {
      key: 'person',
      header: isAr ? 'المرشح' : 'Candidate',
      sortValue: (r) => r.fullName || r.email,
      filterType: 'text',
      filterValue: (r) => `${r.fullName || ''} ${r.email} ${r.department || ''}`,
      searchValue: (r) => `${r.fullName || ''} ${r.email} ${r.department || ''}`,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.fullName || r.email}</div>
          <div className={pagesStyles.moduleMeta}>
            {r.email}
            {r.department ? ` · ${r.department}` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'nid',
      header: isAr ? 'الهوية / الإقامة' : 'National ID / Iqama',
      filterType: 'text',
      render: (r) => (
        <span className={pagesStyles.monoCell}>
          {r.nationalIdType} · {r.nationalIdMasked}
        </span>
      ),
    },
    {
      key: 'completeness',
      header: isAr ? 'الاكتمال' : 'Completeness',
      numeric: true,
      sortType: 'number',
      sortValue: (r) => r.completenessPercent ?? 0,
      filterType: 'text',
      filterValue: (r) => `${r.completenessPercent ?? 0}%`,
      render: (r) => {
        const pct = r.completenessPercent ?? 0;
        return (
          <div style={{ minWidth: 110 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 4 }}>
              <span className={pagesStyles.monoCell}>{pct}%</span>
              {r.missingItems && r.missingItems.length > 0 && (
                <span className={pagesStyles.moduleMeta}>{r.missingItems.length} missing</span>
              )}
            </div>
            <div style={{ height: 6, borderRadius: 3, background: 'var(--color-surface-subtle)', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${pct}%`,
                  height: '100%',
                  background: pct === 100 ? 'var(--color-success)' : 'var(--color-primary)',
                }}
              />
            </div>
          </div>
        );
      },
    },
    {
      key: 'status',
      header: t.status,
      filterType: 'select',
      filterValue: (r) => r.status,
      render: (r) => (
        <StatusText
          tone={
            r.status === 'Approved'
              ? 'success'
              : r.status === 'Rejected' || r.status === 'Revoked' || r.status === 'Expired'
                ? 'danger'
                : r.status === 'Submitted' || r.status === 'ChangesRequested'
                  ? 'warning'
                  : 'neutral'
          }
          label={r.status}
        />
      ),
    },
    {
      key: 'exp',
      header: isAr ? 'تنتهي' : 'Expires',
      numeric: true,
      sortType: 'date',
      sortValue: (r) => r.expiresAtUtc,
      filterType: 'date',
      filterValue: (r) => r.expiresAtUtc,
      render: (r) => <span className={pagesStyles.monoCell}>{r.expiresAtUtc.slice(0, 10)}</span>,
    },
    {
      key: 'actions',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (r) =>
        canWrite && r.status !== 'Approved' && r.status !== 'Revoked' ? (
          <div className={pagesStyles.actionRow}>
            <Button size="sm" onClick={() => void handleIssueActivation(r)}>
              Activation Code
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                await api.resendInvitation(r.id);
                await loadAll();
              }}
            >
              Resend
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={async () => {
                await api.revokeInvitation(r.id);
                await loadAll();
              }}
            >
              Revoke
            </Button>
          </div>
        ) : (
          '—'
        ),
    },
  ];

  if (!canReadInvitations) {
    return (
      <Card title={t.myOnboardingTasksTitle}>
        <div className={pagesStyles.moduleList}>
          <div className={pagesStyles.moduleRow}>
            <div>
              <div className={pagesStyles.moduleName}>
                {isAr ? 'الصورة الشخصية القياسية (600×750)' : 'Standard Profile Portrait (600×750)'}
              </div>
              <div className={pagesStyles.moduleMeta}>
                {user.photoConsentLine || 'Profile photos are used only for identification in workspace tiles and reports.'}
              </div>
            </div>
            <div className={pagesStyles.actionRow}>
              <StatusText
                tone={
                  user.photoStatus === 'approved'
                    ? 'success'
                    : user.photoStatus === 'needs_review' || user.photoStatus === 'rejected'
                      ? 'danger'
                      : 'warning'
                }
                label={(user.photoStatus || 'none').replace('_', ' ')}
              />
              {onOpenPhoto && (
                <Button size="sm" variant="secondary" onClick={onOpenPhoto}>
                  {t.updatePhotoBtn}
                </Button>
              )}
            </div>
          </div>

          <div className={pagesStyles.moduleRow}>
            <div>
              <div className={pagesStyles.moduleName}>
                {isAr ? 'أمان الحساب وكلمة المرور' : 'Account Password & Device Sessions'}
              </div>
              <div className={pagesStyles.moduleMeta}>
                {user.mustChangePassword
                  ? 'Temporary password change required.'
                  : 'Personal password active and device sessions managed.'}
              </div>
            </div>
            <div className={pagesStyles.actionRow}>
              <StatusText
                tone={user.mustChangePassword ? 'warning' : 'success'}
                label={user.mustChangePassword ? 'Action Required' : 'Completed'}
              />
              {onOpenSecurity && (
                <Button size="sm" variant="secondary" onClick={onOpenSecurity}>
                  {t.sessionsAndSecurity}
                </Button>
              )}
            </div>
          </div>

          <div className={pagesStyles.moduleRow}>
            <div>
              <div className={pagesStyles.moduleName}>
                {isAr ? 'مواقع العمل المعينة' : 'Assigned Work Sites'}
              </div>
              <div className={pagesStyles.moduleMeta}>
                {workSites.map((w) => w.name).join(' · ') || (isAr ? 'لا توجد مشاريع بعد' : 'No projects yet')}
              </div>
            </div>
            <StatusText tone={workSites.length > 0 ? 'success' : 'neutral'} label={`${workSites.length} site(s)`} />
          </div>
        </div>
      </Card>
    );
  }

  const kpis = dashboard?.kpis ?? { invited: 0, inProgress: 0, readyForReview: 0, approved: 0, rejectedOrExpired: 0, total: 0 };
  const inc = dashboard?.incompleteBreakdown ?? { missingDoc: 0, missingPhoto: 0, missingFields: 0 };

  const statusChartSegments = [
    { key: 'invited', label: isAr ? 'مدعوون' : 'Invited', count: kpis.invited, color: 'var(--color-chart-1)' },
    { key: 'inProgress', label: isAr ? 'قيد الإكمال' : 'In Progress (<100%)', count: kpis.inProgress, color: 'var(--color-chart-3)' },
    { key: 'ready', label: isAr ? 'جاهز للمراجعة' : 'Ready for Review', count: kpis.readyForReview, color: 'var(--color-chart-5)' },
    { key: 'approved', label: isAr ? 'معتمد' : 'Approved', count: kpis.approved, color: 'var(--color-chart-2)' },
    { key: 'rejected', label: isAr ? 'مرفوض / منتهي' : 'Rejected / Expired', count: kpis.rejectedOrExpired, color: 'var(--color-danger)' },
  ];
  const maxStatusCount = Math.max(1, ...statusChartSegments.map((s) => s.count));
  const incompleteMax = Math.max(1, inc.missingDoc, inc.missingPhoto, inc.missingFields);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title={
          mode === 'dashboard'
            ? isAr
              ? 'لوحة تحكم التوظيف والتهيئة'
              : 'Onboarding Dashboard'
            : isAr
              ? 'المرشحون والاعتماد'
              : 'Onboarding Candidates'
        }
        action={
          <div className={pagesStyles.actionRow}>
            {mode === 'dashboard' && (
              <select
                value={dashSiteFilter}
                onChange={(e) => setDashSiteFilter(e.target.value)}
                aria-label="Filter by Project"
                style={{
                  padding: '6px 10px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-border-strong)',
                  background: 'var(--color-surface)',
                  color: 'var(--color-text)',
                  fontSize: 13,
                }}
              >
                <option value="">{isAr ? 'كل المشاريع' : 'All Projects'}</option>
                {workSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            <Tabs
              value={tab}
              onChange={(v) => setTab(v)}
              options={[
                ...(mode === 'dashboard'
                  ? [{ value: 'overview' as const, label: isAr ? 'نظرة عامة' : 'Overview' }]
                  : []),
                { value: 'reviews', label: `${isAr ? 'المرشحون' : 'Candidate Queue'} (${queueCounts.total})` },
                { value: 'allowlist', label: `${isAr ? 'قائمة الدعوات' : 'Allowlist'} (${invitations.length})` },
                { value: 'import', label: isAr ? 'استيراد CSV / Excel' : 'Bulk Import' },
              ]}
            />
            {canWrite && (
              <Button size="sm" onClick={() => setAddOpen(true)}>
                {isAr ? 'دعوة مرشح' : 'Invite Candidate'}
              </Button>
            )}
          </div>
        }
      >
        {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={pagesStyles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

        {tab === 'overview' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            {/* KPI Summary Grid */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: 12,
              }}
            >
              {[
                { label: isAr ? 'مدعوون' : 'Invited', value: kpis.invited, tone: 'var(--color-chart-1)' },
                { label: isAr ? 'قيد الإكمال (<100%)' : 'In Progress (<100%)', value: kpis.inProgress, tone: 'var(--color-chart-3)' },
                { label: isAr ? 'جاهز للمراجعة' : 'Ready for Review', value: kpis.readyForReview, tone: 'var(--color-chart-5)' },
                { label: isAr ? 'تم الاعتماد' : 'Approved', value: kpis.approved, tone: 'var(--color-chart-2)' },
                { label: isAr ? 'مرفوض / منتهي' : 'Rejected / Expired', value: kpis.rejectedOrExpired, tone: 'var(--color-danger)' },
              ].map((card) => (
                <div
                  key={card.label}
                  style={{
                    padding: '14px 16px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--color-border)',
                    borderTop: `3px solid ${card.tone}`,
                    background: 'var(--color-surface-subtle)',
                  }}
                >
                  <div className={pagesStyles.moduleMeta}>{card.label}</div>
                  <div style={{ fontSize: 26, fontWeight: 700, marginTop: 6, color: 'var(--color-text)' }}>
                    {card.value}
                  </div>
                </div>
              ))}
            </div>

            {/* Dual SVG Breakdown Charts */}
            <div className={pagesStyles.twoCol}>
              <div
                style={{
                  padding: 16,
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--color-border)',
                  background: 'var(--color-surface)',
                }}
              >
                <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 12 }}>
                  {isAr ? 'توزيع حالات التوظيف' : `Pipeline Status Breakdown (${kpis.total} Total)`}
                </div>
                <svg viewBox="0 0 420 175" width="100%" height="175" role="img" aria-label="Onboarding Pipeline Status Chart">
                  {statusChartSegments.map((seg, i) => {
                    const y = 10 + i * 33;
                    const barWidth = Math.max(4, Math.round((seg.count / maxStatusCount) * 200));
                    return (
                      <g key={seg.key} transform={`translate(0, ${y})`}>
                        <text x="0" y="16" fontSize="12" fill="var(--color-text)">
                          {seg.label}
                        </text>
                        <rect
                          x="155"
                          y="4"
                          width="200"
                          height="16"
                          rx="4"
                          fill="var(--color-surface-subtle)"
                        />
                        <rect
                          x="155"
                          y="4"
                          width={barWidth}
                          height="16"
                          rx="4"
                          fill={seg.color}
                        />
                        <text x="366" y="16" fontSize="12" fontWeight="700" fill="var(--color-text)">
                          {seg.count}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>

              <div
                style={{
                  padding: 16,
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--color-border)',
                  background: 'var(--color-surface)',
                }}
              >
                <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 12 }}>
                  {isAr ? 'نواقص الملفات غير المكتملة' : 'Missing Items Breakdown (Incomplete Candidates)'}
                </div>
                <svg viewBox="0 0 420 140" width="100%" height="140" role="img" aria-label="Missing Onboarding Items Chart">
                  {[
                    { key: 'doc', label: isAr ? 'وثيقة الهوية مفقودة' : 'Missing ID Document', count: inc.missingDoc, color: 'var(--color-chart-4)' },
                    { key: 'photo', label: isAr ? 'الصورة الشخصية مفقودة' : 'Missing Portrait Photo', count: inc.missingPhoto, color: 'var(--color-chart-6)' },
                    { key: 'fields', label: isAr ? 'حقول إلزامية ناقصة' : 'Incomplete Profile Fields', count: inc.missingFields, color: 'var(--color-chart-3)' },
                  ].map((item, i) => {
                    const y = 12 + i * 40;
                    const barWidth = Math.max(4, Math.round((item.count / incompleteMax) * 195));
                    return (
                      <g key={item.key} transform={`translate(0, ${y})`}>
                        <text x="0" y="16" fontSize="12" fill="var(--color-text)">
                          {item.label}
                        </text>
                        <rect
                          x="160"
                          y="4"
                          width="195"
                          height="16"
                          rx="4"
                          fill="var(--color-surface-subtle)"
                        />
                        <rect
                          x="160"
                          y="4"
                          width={barWidth}
                          height="16"
                          rx="4"
                          fill={item.color}
                        />
                        <text x="368" y="16" fontSize="12" fontWeight="700" fill="var(--color-text)">
                          {item.count}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>

            {/* Per-Project Onboarding Table */}
            <div>
              <div className={pagesStyles.sectionHeading}>
                {isAr ? 'حالة التهيئة حسب المشروع' : 'Onboarding Funnel by Project / Site'}
              </div>
              <Table
                tableId="onboarding-funnel"
                userId={user.userId}
                columns={[
                  { key: 'site', header: isAr ? 'المشروع / الموقع' : 'Project / Site', filterType: 'select', render: (r) => r.workSiteName },
                  { key: 'inv', header: isAr ? 'مدعو' : 'Invited', numeric: true, sortType: 'number', sortValue: (r) => r.invited, render: (r) => r.invited },
                  { key: 'prog', header: isAr ? 'قيد الإكمال' : 'In Progress', numeric: true, sortType: 'number', sortValue: (r) => r.inProgress, render: (r) => r.inProgress },
                  { key: 'rev', header: isAr ? 'للمراجعة' : 'Ready for Review', numeric: true, sortType: 'number', sortValue: (r) => r.readyForReview, render: (r) => r.readyForReview },
                  { key: 'app', header: isAr ? 'معتمد' : 'Approved', numeric: true, sortType: 'number', sortValue: (r) => r.approved, render: (r) => r.approved },
                  { key: 'rej', header: isAr ? 'مرفوض/منتهي' : 'Rejected/Expired', numeric: true, sortType: 'number', sortValue: (r) => r.rejectedOrExpired, render: (r) => r.rejectedOrExpired },
                  { key: 'tot', header: isAr ? 'الإجمالي' : 'Total', numeric: true, sortType: 'number', sortValue: (r) => r.total, render: (r) => <strong>{r.total}</strong> },
                ]}
                rows={dashboard?.byProject ?? []}
                rowKey={(r) => r.workSiteId}
                loading={loading}
                emptyText="No onboarding records found for this filter."
              />
            </div>
          </div>
        )}

        {tab === 'allowlist' && (
          <Table
            tableId="onboarding-allowlist"
            userId={user.userId}
            columns={invColumns}
            rows={invitations}
            rowKey={(r) => r.id}
            loading={loading}
            emptyText="No invitations yet. Invite a candidate or bulk-import CSV/Excel."
          />
        )}

        {tab === 'import' && (
          <div className={pagesStyles.modalForm}>
            <div className={pagesStyles.dbStatusRow}>
              <div>
                <strong>Import CSV or Excel (.xlsx)</strong>
                <div className={pagesStyles.moduleMeta}>
                  Required columns: email, mobile, nationalIdType (saudi_national_id | iqama | passport), nationalId
                </div>
              </div>
              <input type="file" accept=".csv,.tsv,.xlsx" onChange={(e) => void handleSpreadsheetFile(e)} />
            </div>

            <textarea
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              rows={5}
              style={{
                width: '100%',
                padding: 10,
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                border: '1px solid var(--color-border-strong)',
                borderRadius: 6,
                background: 'var(--color-surface)',
                color: 'var(--color-text)',
              }}
            />
            <div className={pagesStyles.actionRow}>
              <Button onClick={() => void handleImportCsvText()} disabled={!canWrite}>
                Import Pasted CSV
              </Button>
            </div>

            {importReport && (
              <div style={{ marginTop: 12 }}>
                <div className={pagesStyles.sectionHeading}>
                  Import Result: {importReport.importedCount} imported · {importReport.errorCount} errors
                </div>
                <Table
                  tableId="onboarding-import"
                  userId={user.userId}
                  columns={[
                    { key: 'row', header: 'Row #', numeric: true, sortType: 'number', sortValue: (r) => r.rowNumber, render: (r) => r.rowNumber },
                    { key: 'email', header: 'Email', render: (r) => r.email || '—' },
                    {
                      key: 'st',
                      header: 'Result',
                      filterType: 'select',
                      filterValue: (r) => r.status,
                      render: (r) => (
                        <StatusText tone={r.status === 'imported' ? 'success' : 'danger'} label={r.status} />
                      ),
                    },
                    { key: 'err', header: 'Details', render: (r) => r.error || 'Imported to allowlist' },
                  ]}
                  rows={importReport.results}
                  rowKey={(r) => `${r.rowNumber}-${r.email}`}
                  emptyText="No rows processed"
                />
              </div>
            )}
          </div>
        )}

        {tab === 'reviews' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <Tabs
                value={queueBucket}
                onChange={(v) => setQueueBucket(v)}
                options={[
                  { value: 'all', label: `${isAr ? 'الكل' : 'All Candidates'} (${queueCounts.total})` },
                  { value: 'ready', label: `${isAr ? 'جاهز للمراجعة' : 'Ready for Review'} (${queueCounts.ready})` },
                  { value: 'incomplete', label: `${isAr ? 'غير مكتمل (<100%)' : 'Incomplete (<100%)'} (${queueCounts.incomplete})` },
                ]}
              />
            </div>

            <Table
              tableId="onboarding-candidates"
              userId={user.userId}
              columns={[
                {
                  key: 'cand',
                  header: isAr ? 'المرشح' : 'Candidate',
                  sortValue: (r) => r.submission?.fullNameEn || r.invitation.fullName || r.invitation.email,
                  filterType: 'text',
                  filterValue: (r) => `${r.submission?.fullNameEn || r.invitation.fullName || ''} ${r.invitation.email} ${r.siteName}`,
                  searchValue: (r) => `${r.submission?.fullNameEn || r.invitation.fullName || ''} ${r.invitation.email} ${r.siteName}`,
                  render: (r) => (
                    <div>
                      <div style={{ fontWeight: 600 }}>
                        {r.submission?.fullNameEn || r.invitation.fullName || r.invitation.email}
                      </div>
                      <div className={pagesStyles.moduleMeta}>
                        {r.invitation.email} · {r.siteName}
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'progress',
                  header: isAr ? 'الاكتمال والنواقص' : 'Completeness & Missing Items',
                  numeric: true,
                  sortType: 'number',
                  sortValue: (r) => r.completenessPercent,
                  filterType: 'text',
                  filterValue: (r) => `${r.completenessPercent}%`,
                  render: (r) => (
                    <div style={{ minWidth: 180 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                        <strong className={pagesStyles.monoCell}>{r.completenessPercent}%</strong>
                        <span className={pagesStyles.moduleMeta}>
                          {r.missingItems.length === 0
                            ? isAr ? 'مكتمل' : 'Complete'
                            : r.missingItems.map((k) => formatMissingItem(k, lang)).slice(0, 2).join(', ') +
                              (r.missingItems.length > 2 ? ` +${r.missingItems.length - 2}` : '')}
                        </span>
                      </div>
                      <div style={{ height: 6, borderRadius: 3, background: 'var(--color-surface-subtle)', overflow: 'hidden' }}>
                        <div
                          style={{
                            width: `${r.completenessPercent}%`,
                            height: '100%',
                            background: r.completenessPercent === 100 ? 'var(--color-success)' : 'var(--color-warning-fill)',
                          }}
                        />
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'st',
                  header: t.status,
                  sortValue: (r) => r.submission?.status || r.invitation.status,
                  filterType: 'select',
                  filterValue: (r) => r.submission?.status || r.invitation.status,
                  render: (r) => {
                    const st = r.submission?.status || r.invitation.status;
                    return (
                      <StatusText
                        tone={
                          st === 'Approved'
                            ? 'success'
                            : st === 'Rejected' || st === 'Revoked' || st === 'Expired'
                              ? 'danger'
                              : st === 'Submitted' || st === 'ChangesRequested'
                                ? 'warning'
                                : 'neutral'
                        }
                        label={st}
                      />
                    );
                  },
                },
                {
                  key: 'act',
                  header: t.actions,
                  sortable: false,
                  filterType: 'none',
                  render: (r) =>
                    r.submission ? (
                      <Button
                        size="sm"
                        onClick={() => openCandidateReview(r.submission!, r.invitation)}
                      >
                        {isAr ? 'مراجعة المستندات والاعتماد' : 'Review & Preview'}
                      </Button>
                    ) : canWrite && r.invitation.status !== 'Approved' && r.invitation.status !== 'Revoked' ? (
                      <Button size="sm" variant="secondary" onClick={() => void handleIssueActivation(r.invitation)}>
                        {isAr ? 'إصدار رمز التفعيل' : 'Activation Code'}
                      </Button>
                    ) : (
                      '—'
                    ),
                },
              ]}
              rows={combinedQueue}
              rowKey={(r) => r.invitation.id}
              loading={loading}
              emptyText="No candidates match this queue filter."
            />
          </div>
        )}
      </Card>

      {/* Create Single Invitation Modal */}
      <Modal open={addOpen} title={isAr ? 'دعوة مرشح جديد' : 'Invite Candidate to Allowlist'} onClose={() => setAddOpen(false)}>
        <form className={pagesStyles.modalForm} onSubmit={handleCreateInvite}>
          <div className={pagesStyles.twoCol}>
            <TextField id="inv-email" type="email" label="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            <TextField id="inv-mob" label="Mobile (E.164 or 05XXXXXXXX)" value={mobile} onChange={(e) => setMobile(e.target.value)} required />
          </div>
          <div className={pagesStyles.twoCol}>
            <SelectField
              id="inv-nid-type"
              label="ID Type"
              value={nationalIdType}
              onChange={(e) => setNationalIdType(e.target.value as NationalIdType)}
            >
              <option value="saudi_national_id">Saudi National ID (starts 1, 10 digits)</option>
              <option value="iqama">Iqama (starts 2, 10 digits)</option>
              <option value="passport">Passport</option>
            </SelectField>
            <TextField id="inv-nid" label="National ID / Iqama / Passport" value={nationalId} onChange={(e) => setNationalId(e.target.value)} required />
          </div>
          <div className={pagesStyles.twoCol}>
            <TextField id="inv-name" label="Full Name (optional)" value={fullName} onChange={(e) => setFullName(e.target.value)} />
            <TextField id="inv-dept" label="Department (optional)" value={department} onChange={(e) => setDepartment(e.target.value)} />
          </div>
          <div className={pagesStyles.twoCol}>
            <SelectField id="inv-site" label={isAr ? 'المشروع / الموقع (اختياري)' : 'Project / Site (optional)'} value={workSiteId} onChange={(e) => setWorkSiteId(e.target.value)}>
              <option value="">{isAr ? 'بدون مشروع' : 'No project'}</option>
              {workSites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </SelectField>
            <SelectField id="inv-mgr" label="Manager (optional)" value={managerId} onChange={(e) => setManagerId(e.target.value)}>
              <option value="">None</option>
              {employees.map((e) => (
                <option key={e.userId} value={e.userId}>
                  {e.fullName} ({e.role})
                </option>
              ))}
            </SelectField>
          </div>
          <TextField id="inv-join" type="date" label="Joining Date" value={joiningDate} onChange={(e) => setJoiningDate(e.target.value)} />
          <div className={pagesStyles.actionRow}>
            <Button type="submit">Add to Allowlist</Button>
            <Button variant="secondary" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </Modal>

      {/* One-time Activation Link & Code Modal */}
      <Modal
        open={Boolean(issuedActivation)}
        title="One-Time Activation Link & Code"
        onClose={() => setIssuedActivation(null)}
      >
        {issuedActivation && (
          <div className={pagesStyles.modalForm}>
            <p className={pagesStyles.moduleMeta}>
              Copy and send these one-time activation details to <strong>{issuedActivation.email}</strong>. The code is
              stored hashed server-side and works once until {issuedActivation.expiresAtUtc.slice(0, 16).replace('T', ' ')} UTC.
            </p>
            <div className={pagesStyles.dbStatusRow}>
              <span>Activation Code</span>
              <strong className={pagesStyles.monoCell} style={{ fontSize: 16 }}>
                {issuedActivation.code}
              </strong>
            </div>
            <div className={pagesStyles.dbStatusRow}>
              <span>Activation URL</span>
              <code className={pagesStyles.monoCell} style={{ wordBreak: 'break-all' }}>
                {appPublicUrl(issuedActivation.activationPath)}
              </code>
            </div>
            <Button onClick={() => setIssuedActivation(null)}>Done</Button>
          </div>
        )}
      </Modal>

      {/* Side-by-Side Comparison, Split Document Preview & Approval Modal */}
      <Modal
        open={Boolean(activeReview)}
        title={isAr ? 'مراجعة المرشح والمستندات' : 'Candidate Review — Data & Documents'}
        onClose={() => {
          setActiveReview(null);
          setApprovedCreds(null);
          setPreviewDoc(null);
        }}
      >
        {activeReview && (
          <div className={pagesStyles.modalForm}>
            {approvedCreds ? (
              <div className={pagesStyles.successBox}>
                <div>
                  <strong>Approved! Employee record created and login unlocked.</strong>
                </div>
                <div style={{ marginTop: 8 }}>
                  Employee ID: <strong className={pagesStyles.monoCell}>{approvedCreds.employeeCode}</strong>
                </div>
                <div style={{ marginTop: 4 }}>
                  One-Time Temporary Password (copy now, shown once):{' '}
                  <strong className={pagesStyles.monoCell}>{approvedCreds.temporaryPassword}</strong>
                </div>
              </div>
            ) : (
              <>
                <div className={pagesStyles.twoCol}>
                  <div className={pagesStyles.dbStatusRow} style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
                    <strong>Invited Record (Masked)</strong>
                    <div>Name: {activeReview.invitation?.fullName || '—'}</div>
                    <div>Email: {activeReview.invitation?.email}</div>
                    <div>Mobile: {activeReview.invitation?.mobileMasked}</div>
                    <div>ID: {activeReview.invitation?.nationalIdMasked}</div>
                    <div>Dept: {activeReview.invitation?.department || '—'}</div>
                  </div>
                  <div className={pagesStyles.dbStatusRow} style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
                    <strong>Submitted Onboarding Form ({activeReview.submission.completenessPercent ?? 0}%)</strong>
                    <div>Name (EN): {activeReview.submission.fullNameEn || '—'}</div>
                    <div>Name (AR): {activeReview.submission.fullNameAr || '—'}</div>
                    <div>Dept: {activeReview.submission.department || '—'}</div>
                    <div>Emergency: {activeReview.submission.emergencyContactName || '—'} ({activeReview.submission.emergencyContactPhone || '—'})</div>
                    <div>Consent: {activeReview.submission.consentAccepted ? activeReview.submission.consentVersion : 'Missing'}</div>
                  </div>
                </div>

                {(activeReview.submission.idDocumentFileId || activeReview.submission.photoFileId) && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div className={pagesStyles.actionRow}>
                      {activeReview.submission.idDocumentFileId && (
                        <Button
                          size="sm"
                          variant={previewDoc?.id === activeReview.submission.idDocumentFileId ? 'primary' : 'secondary'}
                          onClick={() =>
                            setPreviewDoc({
                              id: activeReview.submission.idDocumentFileId!,
                              title: `${activeReview.submission.fullNameEn || 'Candidate'} — ID Document`,
                              docType: 'National ID / Iqama / Passport',
                              mimeType: 'application/pdf',
                              url: apiUrl(`/onboarding/files/${encodeURIComponent(activeReview.submission.idDocumentFileId!)}`),
                            })
                          }
                        >
                          Preview ID Document
                        </Button>
                      )}
                      {activeReview.submission.photoFileId && (
                        <Button
                          size="sm"
                          variant={previewDoc?.id === activeReview.submission.photoFileId ? 'primary' : 'secondary'}
                          onClick={() =>
                            setPreviewDoc({
                              id: activeReview.submission.photoFileId!,
                              title: `${activeReview.submission.fullNameEn || 'Candidate'} — Portrait Photo`,
                              docType: 'Portrait Photo',
                              mimeType: 'image/jpeg',
                              url: apiUrl(`/onboarding/files/${encodeURIComponent(activeReview.submission.photoFileId!)}`),
                            })
                          }
                        >
                          Preview Portrait Photo
                        </Button>
                      )}
                    </div>
                    <DocumentSplitPreviewPane document={previewDoc} />
                  </div>
                )}

                <div className={pagesStyles.twoCol}>
                  <SelectField id="rev-site" label={isAr ? 'تعيين مشروع (اختياري)' : 'Assign Site (optional)'} value={reviewSiteId} onChange={(e) => setReviewSiteId(e.target.value)}>
                    <option value="">{isAr ? 'بدون مشروع' : 'No project'}</option>
                    {workSites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </SelectField>
                  <SelectField id="rev-shift" label="Assign Shift" value={reviewShiftId} onChange={(e) => setReviewShiftId(e.target.value)}>
                    {shifts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </SelectField>
                </div>

                <div className={pagesStyles.twoCol}>
                  <SelectField id="rev-zone" label="Assign Geofence Zone" value={reviewZoneId} onChange={(e) => setReviewZoneId(e.target.value)}>
                    <option value="">Site Default</option>
                    {zones.map((z) => (
                      <option key={z.id} value={z.id}>
                        {z.name} ({z.shape})
                      </option>
                    ))}
                  </SelectField>
                  <SelectField id="rev-role" label="Assign Role" value={reviewRole} onChange={(e) => setReviewRole(e.target.value)}>
                    <option value="Employee">Employee</option>
                    <option value="Manager">Manager</option>
                    <option value="HR">HR</option>
                  </SelectField>
                </div>

                <SelectField id="rev-mgr" label="Manager" value={reviewManagerId} onChange={(e) => setReviewManagerId(e.target.value)}>
                  <option value="">Unassigned</option>
                  {employees.map((e) => (
                    <option key={e.userId} value={e.userId}>
                      {e.fullName}
                    </option>
                  ))}
                </SelectField>

                <TextField
                  id="rev-comment"
                  label="Review Comment (required for Request Changes / Reject)"
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                />

                {canWrite && activeReview.submission.status !== 'Approved' && (
                  <div className={pagesStyles.actionRow}>
                    <Button onClick={() => void handleDecision('approve')}>Approve & Issue Temp Password</Button>
                    <Button variant="secondary" onClick={() => void handleDecision('request_changes')}>
                      Request Changes
                    </Button>
                    <Button variant="danger" onClick={() => void handleDecision('reject')}>
                      Reject
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
