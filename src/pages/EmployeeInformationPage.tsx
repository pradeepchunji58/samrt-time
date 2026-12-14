import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  Camera,
  CheckCircle,
  Download,
  FileText,
  KeyRound,
  MonitorSmartphone,
  Pencil,
  Printer,
  ShieldAlert,
  User,
  XCircle,
} from 'lucide-react';
import { api, type ApiError } from '../api/client';
import { appPath } from '../config/runtime';
import { EmployeeAvatar } from '../components/EmployeeAvatar';
import { PhotoPipelineModal } from '../components/PhotoPipelineModal';
import { SharedDocumentViewer } from '../components/SharedDocumentViewer';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../components/ui/Input';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type {
  ContractorDTO,
  EmployeeDetailDTO,
  EmployeeDocumentOverviewItemDTO,
  Principal,
  SessionDeviceDTO,
  WorkSite,
} from '../types/api';
import { formatUtcTimestamp } from '../utils/format';
import styles from './Pages.module.css';

interface EmployeeInformationPageProps {
  employeeId: string;
  initialSection?: 'overview' | 'transfer';
  user: Principal;
  lang?: Lang;
  workSites: WorkSite[];
  onNavigate: (path: string) => void;
  onRefresh: () => void;
}

type SectionTab = 'overview' | 'transfer' | 'documents' | 'security';

export function EmployeeInformationPage({
  employeeId,
  initialSection = 'overview',
  user,
  lang = 'en',
  workSites,
  onNavigate,
  onRefresh,
}: EmployeeInformationPageProps) {
  const t = translations[lang];
  const isAr = lang === 'ar';

  const [section, setSection] = useState<SectionTab>(initialSection);
  const [detail, setDetail] = useState<EmployeeDetailDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Inline Profile Edit
  const [editing, setEditing] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [editFullName, setEditFullName] = useState('');
  const [editFullNameAr, setEditFullNameAr] = useState('');
  const [editJobTitle, setEditJobTitle] = useState('');
  const [editDepartment, setEditDepartment] = useState('');

  // In-Page Transfer to Another Project (A6/R7 custody policy)
  const [activeRoleOptions, setActiveRoleOptions] = useState<
    Array<{ key: string; nameEn: string; nameAr: string; projectScope?: string }>
  >([]);
  const [contractors, setContractors] = useState<ContractorDTO[]>([]);
  const [transferRole, setTransferRole] = useState('Employee');
  const [transferEmployeeType, setTransferEmployeeType] = useState<'TDC' | 'Contractor'>('TDC');
  const [transferContractorId, setTransferContractorId] = useState('');
  const [transferSiteId, setTransferSiteId] = useState('');
  const [transferAssignedProjects, setTransferAssignedProjects] = useState<string[]>([]);
  const [transferBusy, setTransferBusy] = useState(false);
  const [projectMoveReason, setProjectMoveReason] = useState('');
  const [custodyMovePrompt, setCustodyMovePrompt] = useState<{
    code: 'CUSTODY_BLOCKED' | 'CUSTODY_REASON_REQUIRED';
    message: string;
    assets: NonNullable<ApiError['outstandingAssets']>;
  } | null>(null);

  // Documents
  const [docs, setDocs] = useState<EmployeeDocumentOverviewItemDTO[]>([]);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);

  // Security / Sessions / Photo
  const [sessions, setSessions] = useState<SessionDeviceDTO[]>([]);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  const [reviewComment, setReviewComment] = useState('');
  const [photoReviewBusy, setPhotoReviewBusy] = useState(false);

  const canWrite = user.permissions.includes('*') || user.permissions.includes('employees:write');
  const canResetPwd = user.permissions.includes('*') || user.permissions.includes('auth:reset_password');
  const isHrOrAdmin = ['SuperAdmin', 'CompanyAdmin', 'HR'].includes(user.role);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection, employeeId]);

  const loadEmployeeWorkspace = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const emp = await api.getEmployeeById(employeeId);
      setDetail(emp);
      setEditFullName(emp.fullName || '');
      setEditFullNameAr(emp.fullNameAr || '');
      setEditJobTitle(emp.jobTitle || emp.designation || '');
      setEditDepartment(emp.department || '');

      setTransferRole(emp.role);
      setTransferEmployeeType(emp.employeeType || 'TDC');
      setTransferContractorId(emp.contractorId || '');
      setTransferSiteId(emp.workSiteId || workSites[0]?.id || '');
      setTransferAssignedProjects(
        emp.assignedProjectIds && emp.assignedProjectIds.length > 0
          ? emp.assignedProjectIds
          : emp.workSiteId
            ? [emp.workSiteId]
            : [],
      );

      const [docsRes, sessRes, rolesRes, contrRes] = await Promise.all([
        api.employeeDocumentsOverview({ employeeId: emp.id }).catch(() => ({ items: [] })),
        isHrOrAdmin
          ? api.employeeSessions(emp.id).catch(() => ({ devices: [] }))
          : Promise.resolve({ devices: [] }),
        api.getRolesAndPermissions().catch(() => ({ roles: [] })),
        api.listContractors().catch(() => ({ items: [] })),
      ]);
      setDocs(docsRes.items || []);
      setSelectedDocId((prev) =>
        prev && (docsRes.items || []).some((d) => d.id === prev) ? prev : docsRes.items?.[0]?.id ?? null,
      );
      setSessions(sessRes.devices || []);
      setActiveRoleOptions((rolesRes.roles || []).filter((r: { active?: boolean }) => r.active !== false));
      setContractors(contrRes.items || []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load employee profile');
    } finally {
      setLoading(false);
    }
  }, [employeeId, isHrOrAdmin, workSites]);

  useEffect(() => {
    void loadEmployeeWorkspace();
  }, [loadEmployeeWorkspace]);

  const selectedDoc = useMemo(
    () => docs.find((d) => d.id === selectedDocId) ?? null,
    [docs, selectedDocId],
  );

  const transferNeedsMultiProjects =
    transferRole === 'ProjectAdmin' ||
    transferRole === 'ProjectManager' ||
    activeRoleOptions.find((r) => r.key === transferRole)?.projectScope === 'assigned';

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setEditBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      await api.updateEmployee(detail.id, {
        fullName: editFullName.trim(),
        fullNameAr: editFullNameAr.trim() || undefined,
        jobTitle: editJobTitle.trim(),
        department: editDepartment.trim(),
      });
      setEditing(false);
      setNotice(isAr ? 'تم حفظ بيانات الموظف.' : 'Employee profile updated.');
      onRefresh();
      await loadEmployeeWorkspace();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update employee');
    } finally {
      setEditBusy(false);
    }
  }

  async function submitProjectTransfer(withReason?: string) {
    if (!detail) return;
    setTransferBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      await api.updateEmployee(detail.id, {
        role: transferRole,
        workSiteId: transferSiteId,
        assignedProjectIds: transferNeedsMultiProjects ? transferAssignedProjects : [transferSiteId],
        employeeType: transferEmployeeType,
        contractorId: transferEmployeeType === 'Contractor' ? transferContractorId || null : null,
        ...(withReason ? { projectMoveReason: withReason } : {}),
      });
      setCustodyMovePrompt(null);
      setProjectMoveReason('');
      setNotice(
        isAr
          ? `تم تحديث مشروع/دور ${detail.fullName}.`
          : `Updated project & role assignment for ${detail.fullName}.`,
      );
      onRefresh();
      await loadEmployeeWorkspace();
    } catch (err) {
      const apiErr = err as ApiError;
      if (
        (apiErr.code === 'CUSTODY_BLOCKED' || apiErr.code === 'CUSTODY_REASON_REQUIRED') &&
        apiErr.outstandingAssets
      ) {
        setCustodyMovePrompt({
          code: apiErr.code,
          message: apiErr.message,
          assets: apiErr.outstandingAssets,
        });
      } else {
        setActionError(apiErr.message || 'Failed to transfer employee project');
      }
    } finally {
      setTransferBusy(false);
    }
  }

  async function handleResetPassword() {
    if (!detail) return;
    setResetBusy(true);
    setActionError(null);
    setTempPassword(null);
    try {
      const res = await api.resetEmployeePassword(detail.id);
      setTempPassword(res.temporaryPassword);
      setNotice(isAr ? 'تم إنشاء كلمة مرور مؤقتة وإبطال الجلسات النشطة.' : 'One-time temporary password issued and active sessions revoked.');
      await loadEmployeeWorkspace();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Password reset failed');
    } finally {
      setResetBusy(false);
    }
  }

  async function handleRevokeSession(sessionId: string) {
    if (!detail) return;
    setRevokingId(sessionId);
    setActionError(null);
    try {
      await api.revokeEmployeeSession(detail.id, sessionId);
      const sessRes = await api.employeeSessions(detail.id);
      setSessions(sessRes.devices || []);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to revoke session');
    } finally {
      setRevokingId(null);
    }
  }

  async function handlePhotoDecision(decision: 'approve' | 'reject') {
    if (!detail) return;
    setPhotoReviewBusy(true);
    setActionError(null);
    try {
      await api.approveEmployeePhoto(detail.userId, decision, reviewComment.trim() || undefined);
      setReviewComment('');
      setNotice(decision === 'approve' ? 'Employee photo approved.' : 'Employee photo rejected.');
      onRefresh();
      await loadEmployeeWorkspace();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Photo approval failed');
    } finally {
      setPhotoReviewBusy(false);
    }
  }

  const sessionColumns: Column<SessionDeviceDTO>[] = [
    {
      key: 'device',
      header: isAr ? 'الجهاز' : 'Device',
      sortValue: (d) => d.deviceLabel,
      filterType: 'text',
      filterValue: (d) => `${d.deviceLabel} ${d.sessionKind} ${d.platform || ''} ${d.ipAddress}`,
      searchValue: (d) => `${d.deviceLabel} ${d.sessionKind} ${d.platform || ''} ${d.ipAddress}`,
      render: (d) => (
        <div>
          <div>{d.deviceLabel}</div>
          <div className={styles.moduleMeta}>
            {d.sessionKind === 'mobile' ? `Mobile · ${d.platform || 'device'}` : 'Web'} · {d.ipAddress}
          </div>
        </div>
      ),
    },
    {
      key: 'last',
      header: isAr ? 'آخر نشاط' : 'Last Active (UTC)',
      numeric: true,
      sortType: 'date',
      sortValue: (d) => d.lastSeenAtUtc,
      filterType: 'date',
      filterValue: (d) => d.lastSeenAtUtc,
      searchValue: (d) => formatUtcTimestamp(d.lastSeenAtUtc),
      render: (d) => <span className={styles.monoCell}>{formatUtcTimestamp(d.lastSeenAtUtc)}</span>,
    },
    {
      key: 'status',
      header: t.status,
      filterType: 'select',
      filterValue: (d) => (d.revoked ? 'Revoked' : 'Active'),
      render: (d) => (
        <StatusText tone={d.revoked ? 'danger' : 'success'} label={d.revoked ? 'Revoked' : 'Active'} />
      ),
    },
    {
      key: 'act',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (d) =>
        !d.revoked ? (
          <Button
            size="sm"
            variant="danger"
            disabled={revokingId === d.id}
            onClick={() => void handleRevokeSession(d.id)}
          >
            {t.revokeSession}
          </Button>
        ) : (
          '—'
        ),
    },
  ];

  if (loading && !detail) {
    return (
      <Card title={isAr ? 'ملف الموظف' : 'Employee Profile'}>
        <div style={{ padding: 24, color: 'var(--color-text-muted)' }}>{t.loading}</div>
      </Card>
    );
  }

  if (loadError || !detail) {
    return (
      <Card title={isAr ? 'ملف الموظف' : 'Employee Profile'}>
        <div className={styles.errorBox}>{loadError || 'Employee not found'}</div>
        <div style={{ marginTop: 12 }}>
          <Button variant="secondary" size="sm" onClick={() => onNavigate('/teams/employees')}>
            {isAr ? 'العودة إلى الموظفين' : 'Back to All Employees'}
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Breadcrumb & Back bar */}
      <div className={styles.breadcrumbBar}>
        <div className={styles.breadcrumbTrail}>
          <button type="button" className={styles.breadcrumbLink} onClick={() => onNavigate('/teams/employees')}>
            {isAr ? 'جميع الموظفين' : 'All Employees'}
          </button>
          <span aria-hidden="true">/</span>
          <span className={styles.monoCell}>{detail.employeeCode || detail.id}</span>
          <span aria-hidden="true">·</span>
          <span style={{ fontWeight: 600, color: 'var(--color-text)' }}>{detail.fullName}</span>
          {section === 'transfer' && (
            <>
              <span aria-hidden="true">/</span>
              <span style={{ fontWeight: 600, color: 'var(--color-primary)' }}>
                {isAr ? 'نقل المشروع' : 'Transfer Project'}
              </span>
            </>
          )}
        </div>

        <div className={styles.actionRow}>
          <Button variant="secondary" size="sm" onClick={() => window.print()}>
            <Printer size={14} style={{ marginInlineEnd: 6 }} />
            {isAr ? 'طباعة' : 'Print'}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onNavigate('/teams/employees')}>
            {isAr ? <ArrowRight size={14} style={{ marginInlineEnd: 6 }} /> : <ArrowLeft size={14} style={{ marginInlineEnd: 6 }} />}
            {isAr ? 'العودة' : 'Back'}
          </Button>
        </div>
      </div>

      {/* Header Profile Summary Card */}
      <Card
        action={
          <Tabs
            value={section}
            onChange={(val) => {
              setSection(val);
              const baseEmpPath = `/teams/employees/${encodeURIComponent(detail.id)}`;
              if (val === 'transfer' && !window.location.pathname.endsWith('/transfer')) {
                window.history.replaceState(null, '', appPath(`${baseEmpPath}/transfer`));
              } else if (val !== 'transfer' && window.location.pathname.endsWith('/transfer')) {
                window.history.replaceState(null, '', appPath(baseEmpPath));
              }
            }}
            options={[
              { value: 'overview', label: isAr ? 'النظرة العامة' : 'Overview' },
              ...(canWrite
                ? [{ value: 'transfer' as const, label: isAr ? 'نقل لمشروع آخر' : 'Project Transfer' }]
                : []),
              { value: 'documents', label: `${isAr ? 'المستندات' : 'Documents'} (${docs.length})` },
              { value: 'security', label: `${isAr ? 'الأمان والأجهزة' : 'Security & Devices'} (${sessions.length})` },
            ]}
          />
        }
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginBottom: 14, paddingBottom: 14, borderBottom: '1px solid var(--color-border)' }}>
          <EmployeeAvatar
            name={detail.fullName}
            photoUrl={detail.processedPhotoUrl}
            photoStatus={detail.photoStatus}
            size="lg"
          />
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 18, fontWeight: 700 }}>{detail.fullName}</span>
              <StatusText
                tone={detail.active ? 'success' : 'neutral'}
                label={detail.active ? (isAr ? 'نشط' : 'Active') : isAr ? 'غير نشط' : 'Inactive'}
              />
              {detail.outstandingCustodiesCount > 0 && (
                <StatusText
                  tone="warning"
                  label={`${detail.outstandingCustodiesCount} active asset custody`}
                />
              )}
            </div>
            <div className={styles.moduleMeta} style={{ marginTop: 4 }}>
              {detail.employeeCode || detail.userId} · {detail.workSiteName || (detail.workSiteId ? detail.workSiteId : isAr ? 'بدون مشروع' : 'No project')} · {detail.department} · {detail.role}
            </div>
          </div>
        </div>
        {actionError && <div className={styles.errorBox} style={{ marginBottom: 12 }}>{actionError}</div>}
        {notice && <div className={styles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

        {section === 'overview' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
            <div style={{ padding: 16, border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', backgroundColor: 'var(--color-surface-subtle)', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 700, fontSize: 14, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <User size={16} />
                  <span>{isAr ? 'البيانات الشخصية والوظيفة' : 'Personal & Job Details'}</span>
                </span>
                {canWrite && !editing && (
                  <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
                    <Pencil size={13} style={{ marginInlineEnd: 4 }} />
                    {isAr ? 'تعديل' : 'Edit'}
                  </Button>
                )}
              </div>

              {editing ? (
                <form onSubmit={handleSaveProfile} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <TextField
                    id="emp-detail-name"
                    label={t.fullName}
                    value={editFullName}
                    onChange={(e) => setEditFullName(e.target.value)}
                    required
                  />
                  <TextField
                    id="emp-detail-name-ar"
                    label={isAr ? 'الاسم بالعربية' : 'Arabic Name'}
                    value={editFullNameAr}
                    onChange={(e) => setEditFullNameAr(e.target.value)}
                  />
                  <TextField
                    id="emp-detail-job"
                    label={isAr ? 'المسمى الوظيفي' : 'Job Title / Designation'}
                    value={editJobTitle}
                    onChange={(e) => setEditJobTitle(e.target.value)}
                  />
                  <TextField
                    id="emp-detail-dept"
                    label={t.department}
                    value={editDepartment}
                    onChange={(e) => setEditDepartment(e.target.value)}
                    required
                  />
                  <div className={styles.actionRow}>
                    <Button type="submit" size="sm" disabled={editBusy}>
                      {editBusy ? t.loading : t.save}
                    </Button>
                    <Button type="button" size="sm" variant="secondary" onClick={() => setEditing(false)}>
                      {t.cancel}
                    </Button>
                  </div>
                </form>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12, fontSize: 13 }}>
                  <div>
                    <div className={styles.moduleMeta}>{t.email}</div>
                    <div style={{ fontWeight: 500 }}>{detail.email}</div>
                  </div>
                  <div>
                    <div className={styles.moduleMeta}>{t.mobile}</div>
                    <div className={styles.monoCell}>
                      {detail.canUnmaskPhone && detail.mobile ? detail.mobile : detail.mobileMasked}
                    </div>
                  </div>
                  <div>
                    <div className={styles.moduleMeta}>Iqama / National ID</div>
                    <div className={styles.monoCell}>
                      {detail.canViewSensitive && detail.nationalId ? detail.nationalId : detail.nationalIdMasked}
                    </div>
                  </div>
                  <div>
                    <div className={styles.moduleMeta}>{isAr ? 'نوع الموظف' : 'Personnel Type'}</div>
                    <div style={{ fontWeight: 500 }}>{detail.employeeType || 'TDC'}</div>
                  </div>
                  <div>
                    <div className={styles.moduleMeta}>{isAr ? 'المسمى الوظيفي' : 'Designation'}</div>
                    <div style={{ fontWeight: 500 }}>{detail.designation || detail.jobTitle || '—'}</div>
                  </div>
                  <div>
                    <div className={styles.moduleMeta}>{isAr ? 'الموافقة' : 'PDPL Consent'}</div>
                    <div className={styles.monoCell}>
                      {detail.consentVersion} · {detail.consentRecordedAtUtc.slice(0, 10)}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ padding: 16, border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', backgroundColor: 'var(--color-surface-subtle)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontWeight: 700, fontSize: 14 }}>{isAr ? 'صورة الهوية والمراجعة' : 'Portrait & HR Review'}</span>
                  {(isHrOrAdmin || detail.userId === user.userId) && (
                    <Button size="sm" variant="secondary" onClick={() => setPhotoModalOpen(true)}>
                      <Camera size={14} style={{ marginInlineEnd: 6 }} />
                      {isAr ? 'إدارة الصورة' : 'Update Photo'}
                    </Button>
                  )}
                </div>
                <div className={styles.moduleMeta}>
                  Status: <span className={styles.monoCell}>{detail.photoStatus || 'none'}</span>
                </div>
                {isHrOrAdmin && (detail.photoStatus === 'pending_hr' || detail.photoStatus === 'needs_review') && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <input
                      type="text"
                      className={styles.searchInput}
                      placeholder={isAr ? 'ملاحظات المراجعة...' : 'Review comment (optional)...'}
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                    />
                    <div className={styles.actionRow}>
                      <Button size="sm" disabled={photoReviewBusy} onClick={() => void handlePhotoDecision('approve')}>
                        <CheckCircle size={14} style={{ marginInlineEnd: 4 }} />
                        {t.approve}
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={photoReviewBusy}
                        onClick={() => void handlePhotoDecision('reject')}
                      >
                        <XCircle size={14} style={{ marginInlineEnd: 4 }} />
                        {t.reject}
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              <div style={{ padding: 16, border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', backgroundColor: 'var(--color-surface-subtle)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontWeight: 700, fontSize: 14 }}>{isAr ? 'العهد والأصول النشطة' : 'Active Asset Custody'}</span>
                  {canWrite && (
                    <Button size="sm" variant="secondary" onClick={() => setSection('transfer')}>
                      <ArrowRightLeft size={14} style={{ marginInlineEnd: 6 }} />
                      {isAr ? 'نقل المشروع' : 'Transfer Project'}
                    </Button>
                  )}
                </div>
                {detail.outstandingAssets.length === 0 ? (
                  <div className={styles.moduleMeta}>{isAr ? 'لا توجد أصول في عهدة الموظف حالياً.' : 'No active custody assets assigned to this employee.'}</div>
                ) : (
                  <ul style={{ margin: '4px 0 0 18px', fontSize: 13 }}>
                    {detail.outstandingAssets.map((a) => (
                      <li key={a.id}>
                        <span className={styles.monoCell}>{a.assetTag}</span> — {a.description} ({a.custodyNumber}, {a.role})
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}

        {section === 'transfer' && (
          <form
            className={styles.modalForm}
            style={{ maxWidth: 680 }}
            onSubmit={(e) => {
              e.preventDefault();
              void submitProjectTransfer();
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 15, display: 'flex', alignItems: 'center', gap: 8 }}>
              <ArrowRightLeft size={16} />
              <span>{isAr ? 'نقل الموظف لمشروع آخر وتعيين الدور' : 'Transfer to Another Project & Role Assignment'}</span>
            </div>

            {detail.outstandingAssets.length > 0 && (
              <div className={styles.warningBannerBox}>
                <strong>{isAr ? 'تنبيه العهد النشطة:' : 'Active Asset Custody Notice:'}</strong>{' '}
                {isAr
                  ? `يحمل الموظف حالياً ${detail.outstandingAssets.length} عهدة نشطة. تخضع عملية النقل لسياسة العهد في النظام.`
                  : `This employee currently holds ${detail.outstandingAssets.length} active custody asset(s). Project moves enforce your custody policy.`}
              </div>
            )}

            <SelectField id="tr-role" label={t.role} value={transferRole} onChange={(e) => setTransferRole(e.target.value)}>
              {activeRoleOptions.length > 0 ? (
                activeRoleOptions.map((r) => (
                  <option key={r.key} value={r.key}>
                    {lang === 'ar' ? r.nameAr : r.nameEn}
                  </option>
                ))
              ) : (
                <>
                  <option value="Employee">Employee</option>
                  <option value="ProjectAdmin">ProjectAdmin</option>
                  <option value="ProjectManager">ProjectManager</option>
                  <option value="Manager">Manager</option>
                  <option value="HR">HR</option>
                  <option value="CompanyAdmin">CompanyAdmin</option>
                </>
              )}
            </SelectField>

            <div className={styles.twoCol}>
              <SelectField
                id="tr-type"
                label={isAr ? 'نوع الموظف' : 'Personnel Type'}
                value={transferEmployeeType}
                onChange={(e) => setTransferEmployeeType(e.target.value as 'TDC' | 'Contractor')}
              >
                <option value="TDC">TDC Employee</option>
                <option value="Contractor">Contractor Staff</option>
              </SelectField>
              {transferEmployeeType === 'Contractor' && (
                <SelectField
                  id="tr-contractor"
                  label="Contractor Company"
                  value={transferContractorId}
                  onChange={(e) => setTransferContractorId(e.target.value)}
                >
                  <option value="">Select Contractor...</option>
                  {contractors.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.companyName}
                    </option>
                  ))}
                </SelectField>
              )}
            </div>

            <SelectField
              id="tr-site"
              label={isAr ? 'المشروع / الموقع الأساسي' : 'Target Primary Project / Site'}
              value={transferSiteId}
              onChange={(e) => setTransferSiteId(e.target.value)}
            >
              {workSites.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </SelectField>

            {transferNeedsMultiProjects && (
              <div>
                <div className={styles.sectionHeading}>Assigned Projects (Server-Enforced Scope)</div>
                <div className={styles.dayGrid}>
                  {workSites.map((ws) => (
                    <label key={ws.id} className={styles.dayChip}>
                      <input
                        type="checkbox"
                        checked={transferAssignedProjects.includes(ws.id)}
                        onChange={(e) =>
                          setTransferAssignedProjects((prev) =>
                            e.target.checked ? [...prev, ws.id] : prev.filter((id) => id !== ws.id),
                          )
                        }
                      />
                      <span>{ws.name}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {custodyMovePrompt && (
              <div className={styles.errorBox}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, marginBottom: 4 }}>
                  <ShieldAlert size={16} />
                  <span>{custodyMovePrompt.message}</span>
                </div>
                <ul style={{ margin: '4px 0 10px 18px', fontSize: 12 }}>
                  {custodyMovePrompt.assets.map((oa) => (
                    <li key={oa.id}>
                      <strong>{oa.assetTag}</strong> — {oa.description} ({oa.custodyNumber})
                    </li>
                  ))}
                </ul>
                {custodyMovePrompt.code === 'CUSTODY_REASON_REQUIRED' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <TextAreaField
                      id="tr-move-reason"
                      label={isAr ? 'سبب نقل المشروع (مطلوب)' : 'Project Move Reason (required by company policy)'}
                      value={projectMoveReason}
                      onChange={(e) => setProjectMoveReason(e.target.value)}
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={transferBusy || !projectMoveReason.trim()}
                      onClick={() => void submitProjectTransfer(projectMoveReason.trim())}
                    >
                      {isAr ? 'تأكيد النقل مع السبب' : 'Confirm Project Move with Reason'}
                    </Button>
                  </div>
                ) : (
                  <div style={{ fontSize: 12 }}>
                    {isAr
                      ? 'يجب إرجاع العهدة النشطة من شاشة التسليم والأصول قبل نقل هذا الموظف لمشروع آخر.'
                      : 'Return active asset custody from Deploy & Handover before transferring this employee to another project.'}
                  </div>
                )}
              </div>
            )}

            <div className={styles.actionRow}>
              <Button type="submit" disabled={transferBusy}>
                {transferBusy ? (isAr ? 'جارٍ الحفظ...' : 'Transferring...') : isAr ? 'حفظ النقل والتعيين' : 'Confirm Transfer'}
              </Button>
              <Button type="button" variant="secondary" onClick={() => onNavigate('/teams/employees')}>
                {t.cancel}
              </Button>
            </div>
          </form>
        )}

        {section === 'documents' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 1fr) minmax(320px, 1.3fr)', gap: 16 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {docs.length === 0 ? (
                <div className={styles.moduleMeta}>{isAr ? 'لا توجد مستندات مرفوعة لهذا الموظف.' : 'No uploaded documents found for this employee.'}</div>
              ) : (
                docs.map((doc) => {
                  const active = doc.id === selectedDoc?.id;
                  return (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() => setSelectedDocId(doc.id)}
                      style={{
                        textAlign: 'start',
                        padding: 12,
                        borderRadius: 'var(--radius-md)',
                        border: active ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
                        backgroundColor: active ? 'var(--color-primary-soft)' : 'var(--color-surface)',
                        cursor: 'pointer',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <FileText size={16} style={{ color: 'var(--color-primary)', flexShrink: 0 }} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {doc.originalName}
                          </div>
                          <div className={styles.moduleMeta}>
                            {doc.docType} · {Math.max(1, Math.round(doc.sizeBytes / 1024))} KB
                          </div>
                        </div>
                      </div>
                      <StatusText
                        tone={doc.reviewStatus === 'approved' ? 'success' : doc.reviewStatus === 'rejected' ? 'danger' : 'warning'}
                        label={doc.reviewStatus}
                      />
                    </button>
                  );
                })
              )}
            </div>

            <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', minHeight: 420, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
              {selectedDoc ? (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderBottom: '1px solid var(--color-border)', backgroundColor: 'var(--color-surface-subtle)' }}>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>{selectedDoc.originalName}</span>
                    <a
                      href={selectedDoc.url}
                      download={selectedDoc.originalName}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--color-primary)', fontWeight: 600, textDecoration: 'none' }}
                    >
                      <Download size={14} />
                      <span>{isAr ? 'تنزيل' : 'Download'}</span>
                    </a>
                  </div>
                  <div style={{ flex: 1, minHeight: 380 }}>
                    <SharedDocumentViewer
                      url={selectedDoc.url}
                      fileName={selectedDoc.originalName}
                      mimeType={selectedDoc.mimeType}
                      isOpen={true}
                      onClose={() => setSelectedDocId(null)}
                      lang={lang}
                    />
                  </div>
                </>
              ) : (
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-muted)', padding: 24, fontSize: 13 }}>
                  {isAr ? 'اختر مستنداً للمعاينة داخل الصفحة.' : 'Select a document to preview inline without auto-downloading.'}
                </div>
              )}
            </div>
          </div>
        )}

        {section === 'security' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {canResetPwd && (
              <div style={{ padding: 14, border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', backgroundColor: 'var(--color-surface-subtle)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <KeyRound size={16} />
                    <span style={{ fontWeight: 700, fontSize: 14 }}>{t.resetPasswordHr}</span>
                  </div>
                  <Button size="sm" variant="secondary" disabled={resetBusy} onClick={() => void handleResetPassword()}>
                    {resetBusy ? t.loading : t.resetPasswordHr}
                  </Button>
                </div>
                {tempPassword && (
                  <div className={styles.dbStatusRow}>
                    <span className={styles.moduleMeta}>Temporary Password</span>
                    <span className={styles.dbBadge}>{tempPassword}</span>
                  </div>
                )}
              </div>
            )}

            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, fontWeight: 700, fontSize: 14 }}>
                <MonitorSmartphone size={16} />
                <span>{t.employeeDevicesTitle}</span>
              </div>
              <Table
                tableId="employee-sessions"
                userId={user.userId}
                columns={sessionColumns}
                rows={sessions}
                rowKey={(d) => d.id}
                emptyText="No device sessions recorded for this employee."
              />
            </div>
          </div>
        )}
      </Card>

      <PhotoPipelineModal
        open={photoModalOpen}
        targetUserId={detail.userId}
        targetName={detail.fullName}
        currentPhotoUrl={detail.processedPhotoUrl}
        canHrManage={isHrOrAdmin}
        onClose={() => setPhotoModalOpen(false)}
        onCompleted={() => {
          onRefresh();
          void loadEmployeeWorkspace();
        }}
      />
    </div>
  );
}
