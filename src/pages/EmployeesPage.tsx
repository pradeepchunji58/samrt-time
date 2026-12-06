import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { EmployeeAvatar } from '../components/EmployeeAvatar';
import { PhotoPipelineModal } from '../components/PhotoPipelineModal';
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
  MobileProfileReviewItemDTO,
  PhotoReviewItemDTO,
  Principal,
  SessionDeviceDTO,
  WorkSite,
} from '../types/api';
import { formatUtcTimestamp } from '../utils/format';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  employees: EmployeeDTO[];
  workSites: WorkSite[];
  loading: boolean;
  initialTab?: 'directory' | 'photos' | 'reviews';
  initialOpenAdd?: boolean;
  onSearch: (q: string) => void;
  onRefresh: () => void;
}

export function EmployeesPage({
  lang,
  user,
  employees,
  workSites,
  loading,
  initialTab,
  initialOpenAdd,
  onSearch,
  onRefresh,
}: Props) {
  const t = translations[lang];
  const [tab, setTab] = useState<'directory' | 'photos' | 'reviews'>(initialTab || 'directory');
  const [query, setQuery] = useState('');
  const [modalOpen, setModalOpen] = useState(Boolean(initialOpenAdd));
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [employeeCode, setEmployeeCode] = useState('');
  const [role, setRole] = useState('Employee');
  const [department, setDepartment] = useState('Field Operations');
  const [workSiteId, setWorkSiteId] = useState(workSites[0]?.id || '');
  const [assignedProjectsDraft, setAssignedProjectsDraft] = useState<string[]>([]);
  const [nationalId, setNationalId] = useState('');
  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Edit role / project assignments modal (R7)
  const [editTarget, setEditTarget] = useState<EmployeeDTO | null>(null);
  const [editRole, setEditRole] = useState('Employee');
  const [editSiteId, setEditSiteId] = useState('');
  const [editAssignedProjects, setEditAssignedProjects] = useState<string[]>([]);
  const [editBusy, setEditBusy] = useState(false);

  // Photo pipeline modal (R6)
  const [photoTarget, setPhotoTarget] = useState<{
    userId: string;
    name: string;
    currentPhotoUrl?: string | null;
  } | null>(null);
  const [photoReviews, setPhotoReviews] = useState<PhotoReviewItemDTO[]>([]);
  const [photoReviewsLoading, setPhotoReviewsLoading] = useState(false);

  const [resetResult, setResetResult] = useState<{
    employeeName: string;
    employeeCode?: string;
    temporaryPassword: string;
  } | null>(null);
  const [resetBusyId, setResetBusyId] = useState<string | null>(null);

  // HR/Admin per-employee device sessions modal state
  const [deviceTarget, setDeviceTarget] = useState<EmployeeDTO | null>(null);
  const [deviceRows, setDeviceRows] = useState<SessionDeviceDTO[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  // HR/Admin mobile profile review queue state
  const [reviews, setReviews] = useState<MobileProfileReviewItemDTO[]>([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [activeReview, setActiveReview] = useState<MobileProfileReviewItemDTO | null>(null);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);

  const canWrite = user.permissions.includes('*') || user.permissions.includes('employees:write');
  const canResetPwd = user.permissions.includes('*') || user.permissions.includes('auth:reset_password');
  const isHrOrAdmin = ['SuperAdmin', 'CompanyAdmin', 'HR'].includes(user.role);

  const loadPhotoReviews = useCallback(async () => {
    if (!isHrOrAdmin) return;
    setPhotoReviewsLoading(true);
    try {
      const res = await api.photoReviews();
      setPhotoReviews(res.items);
    } catch {
      setPhotoReviews([]);
    } finally {
      setPhotoReviewsLoading(false);
    }
  }, [isHrOrAdmin]);

  const loadReviews = useCallback(async () => {
    if (!isHrOrAdmin) return;
    setReviewsLoading(true);
    try {
      const res = await api.mobileProfileReviews();
      setReviews(res.items);
    } catch {
      setReviews([]);
    } finally {
      setReviewsLoading(false);
    }
  }, [isHrOrAdmin]);

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (initialOpenAdd) {
      setTab('directory');
      setModalOpen(true);
    }
  }, [initialOpenAdd]);

  useEffect(() => {
    if (tab === 'reviews' && isHrOrAdmin) void loadReviews();
    if (tab === 'photos' && isHrOrAdmin) {
      void loadPhotoReviews();
      void loadReviews();
    }
  }, [tab, isHrOrAdmin, loadReviews, loadPhotoReviews]);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.createEmployee({
        fullName,
        email,
        employeeCode: employeeCode.trim() || undefined,
        role,
        department,
        workSiteId: workSiteId || workSites[0]?.id || '',
        assignedProjectIds:
          role === 'ProjectAdmin' || role === 'ProjectManager' ? assignedProjectsDraft : undefined,
        nationalId,
        mobile,
        consentAccepted,
        consentVersion: 'v1.0',
        password: password || undefined,
      });
      setModalOpen(false);
      setFullName('');
      setEmail('');
      setEmployeeCode('');
      setAssignedProjectsDraft([]);
      setNationalId('');
      setMobile('');
      setPassword('');
      setConsentAccepted(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create employee');
    }
  }

  async function handleSaveAssignment(e: FormEvent) {
    e.preventDefault();
    if (!editTarget) return;
    setEditBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.updateEmployee(editTarget.id, {
        role: editRole,
        workSiteId: editSiteId,
        assignedProjectIds:
          editRole === 'ProjectAdmin' || editRole === 'ProjectManager' ? editAssignedProjects : [editSiteId],
      });
      setNotice(`Updated role & project assignments for ${editTarget.fullName}.`);
      setEditTarget(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update role/project assignment');
    } finally {
      setEditBusy(false);
    }
  }

  async function handleExportEmployees() {
    setError(null);
    try {
      const csv = await api.exportEmployeesCsv(query);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `employees-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    }
  }

  async function handleResetPassword(emp: EmployeeDTO) {
    setResetBusyId(emp.id);
    setError(null);
    try {
      const res = await api.resetEmployeePassword(emp.id);
      setResetResult({
        employeeName: emp.fullName,
        employeeCode: res.employeeCode || emp.employeeCode,
        temporaryPassword: res.temporaryPassword,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password reset failed');
    } finally {
      setResetBusyId(null);
    }
  }

  async function openEmployeeDevices(emp: EmployeeDTO) {
    setDeviceTarget(emp);
    setDeviceRows([]);
    setDevicesLoading(true);
    setError(null);
    try {
      const res = await api.employeeSessions(emp.id);
      setDeviceRows(res.devices);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load employee device sessions');
    } finally {
      setDevicesLoading(false);
    }
  }

  async function handleRevokeEmployeeSession(sessionId: string) {
    if (!deviceTarget) return;
    setRevokingId(sessionId);
    setError(null);
    try {
      await api.revokeEmployeeSession(deviceTarget.id, sessionId);
      const res = await api.employeeSessions(deviceTarget.id);
      setDeviceRows(res.devices);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke session');
    } finally {
      setRevokingId(null);
    }
  }

  async function handleReviewDecision(decision: 'approve' | 'request_changes' | 'reject') {
    if (!activeReview) return;
    setReviewBusy(true);
    setError(null);
    try {
      await api.decideMobileProfileReview(activeReview.userId, decision, reviewComment);
      setActiveReview(null);
      setReviewComment('');
      await loadReviews();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit profile review');
    } finally {
      setReviewBusy(false);
    }
  }

  async function handlePhotoDecision(userId: string, decision: 'approve' | 'reject') {
    setError(null);
    setNotice(null);
    try {
      await api.approveEmployeePhoto(userId, decision);
      setNotice(`Photo ${decision}d.`);
      await loadPhotoReviews();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Photo approval failed');
    }
  }

  const columns: Column<EmployeeDTO>[] = [
    {
      key: 'name',
      header: t.fullName,
      render: (e) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <EmployeeAvatar name={e.fullName} photoUrl={e.processedPhotoUrl} photoStatus={e.photoStatus} size="sm" />
          <div>
            <div>{e.fullName}</div>
            <div className={styles.moduleMeta}>
              {e.email}
              {e.employeeCode ? ` · ${e.employeeCode}` : ''}
              {e.photoStatus === 'needs_review' ? ` · ${t.photoNeedsReviewBadge}` : ''}
            </div>
          </div>
        </div>
      ),
    },
    {
      key: 'dept',
      header: `${t.department} / ${t.role}`,
      render: (e) => {
        const projCount = e.assignedProjectIds?.length || 1;
        return (
          <div>
            <div>{e.department} · {e.role}</div>
            {(e.role === 'ProjectAdmin' || e.role === 'ProjectManager') && (
              <div className={styles.moduleMeta}>{projCount} project(s) assigned</div>
            )}
          </div>
        );
      },
    },
    { key: 'nid', header: t.nationalId, render: (e) => <span className={styles.monoCell}>{e.nationalIdMasked}</span> },
    { key: 'mob', header: t.mobile, render: (e) => <span className={styles.monoCell}>{e.mobileMasked}</span> },
    {
      key: 'consent',
      header: t.consentRecorded,
      render: (e) => <span className={styles.monoCell}>{e.consentVersion} · {e.consentRecordedAtUtc.slice(0, 10)}</span>,
    },
    {
      key: 'actions',
      header: t.actions,
      render: (e) => (
        <div className={styles.actionRow}>
          {(isHrOrAdmin || e.userId === user.userId) && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                setPhotoTarget({
                  userId: e.userId,
                  name: e.fullName,
                  currentPhotoUrl: e.processedPhotoUrl,
                })
              }
            >
              Photo
            </Button>
          )}
          {canWrite && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setEditTarget(e);
                setEditRole(e.role);
                setEditSiteId(e.workSiteId || workSites[0]?.id || '');
                setEditAssignedProjects(
                  e.assignedProjectIds && e.assignedProjectIds.length > 0
                    ? e.assignedProjectIds
                    : e.workSiteId
                      ? [e.workSiteId]
                      : [],
                );
              }}
            >
              Projects
            </Button>
          )}
          {isHrOrAdmin && (
            <Button size="sm" variant="secondary" onClick={() => void openEmployeeDevices(e)}>
              {t.employeeDevicesBtn}
            </Button>
          )}
          {canResetPwd && (
            <Button size="sm" variant="secondary" disabled={resetBusyId === e.id} onClick={() => void handleResetPassword(e)}>
              {t.resetPasswordHr}
            </Button>
          )}
        </div>
      ),
    },
  ];

  const photoReviewColumns: Column<PhotoReviewItemDTO>[] = [
    {
      key: 'emp',
      header: t.employee,
      render: (p) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <EmployeeAvatar name={p.fullName} photoUrl={p.pendingPhotoUrl || p.processedPhotoUrl} photoStatus={p.photoStatus} size="sm" />
          <div>
            <div>{p.fullName}</div>
            <div className={styles.moduleMeta}>{p.employeeCode || p.userId} · {p.department}</div>
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      header: t.status,
      render: (p) => (
        <div>
          <StatusText
            tone={p.photoStatus === 'pending_hr' ? 'warning' : 'danger'}
            label={p.photoStatus.replace('_', ' ')}
          />
          {p.photoReviewComment && <div className={styles.moduleMeta}>{p.photoReviewComment}</div>}
        </div>
      ),
    },
    {
      key: 'links',
      header: 'Originals / Pending',
      render: (p) => (
        <div className={styles.actionRow}>
          {p.originalPhotoUrl && (
            <a href={p.originalPhotoUrl} target="_blank" rel="noreferrer" className={styles.monoCell}>
              Private Original
            </a>
          )}
          {p.pendingPhotoUrl && (
            <a href={p.pendingPhotoUrl} target="_blank" rel="noreferrer" className={styles.monoCell}>
              Processed 600×750
            </a>
          )}
        </div>
      ),
    },
    {
      key: 'act',
      header: t.actions,
      render: (p) => (
        <div className={styles.actionRow}>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              setPhotoTarget({
                userId: p.userId,
                name: p.fullName,
                currentPhotoUrl: p.pendingPhotoUrl || p.processedPhotoUrl,
              })
            }
          >
            Reprocess / Replace
          </Button>
          {p.pendingPhotoUrl && (
            <>
              <Button size="sm" onClick={() => void handlePhotoDecision(p.userId, 'approve')}>
                {t.approve}
              </Button>
              <Button size="sm" variant="danger" onClick={() => void handlePhotoDecision(p.userId, 'reject')}>
                {t.reject}
              </Button>
            </>
          )}
        </div>
      ),
    },
  ];

  const deviceColumns: Column<SessionDeviceDTO>[] = [
    {
      key: 'device',
      header: 'Device',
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
      header: 'Last Active (UTC)',
      numeric: true,
      render: (d) => <span className={styles.monoCell}>{formatUtcTimestamp(d.lastSeenAtUtc)}</span>,
    },
    {
      key: 'status',
      header: t.status,
      render: (d) => (
        <StatusText tone={d.revoked ? 'danger' : 'success'} label={d.revoked ? 'Revoked' : 'Active'} />
      ),
    },
    {
      key: 'act',
      header: t.actions,
      render: (d) =>
        !d.revoked ? (
          <Button
            size="sm"
            variant="danger"
            disabled={revokingId === d.id}
            onClick={() => void handleRevokeEmployeeSession(d.id)}
          >
            {t.revokeSession}
          </Button>
        ) : (
          '—'
        ),
    },
  ];

  const reviewColumns: Column<MobileProfileReviewItemDTO>[] = [
    {
      key: 'emp',
      header: t.employee,
      render: (r) => (
        <div>
          <div>{r.fullNameEn || r.employeeId}</div>
          <div className={styles.moduleMeta}>
            {r.fullNameAr ? `${r.fullNameAr} · ` : ''}
            {r.employeeId} · {r.department}
          </div>
        </div>
      ),
    },
    {
      key: 'docs',
      header: t.uploadedDocumentsLabel,
      numeric: true,
      render: (r) => <span className={styles.monoCell}>{r.documents.length}</span>,
    },
    {
      key: 'status',
      header: t.status,
      render: (r) => (
        <StatusText
          tone={
            r.submissionStatus === 'Approved'
              ? 'success'
              : r.submissionStatus === 'Rejected'
                ? 'danger'
                : r.submissionStatus === 'Submitted' || r.submissionStatus === 'ChangesRequested'
                  ? 'warning'
                  : 'neutral'
          }
          label={r.submissionStatus}
        />
      ),
    },
    {
      key: 'action',
      header: t.actions,
      render: (r) => (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setActiveReview(r);
            setReviewComment(r.latestHrComment || '');
          }}
        >
          {t.reviewProfileAction}
        </Button>
      ),
    },
  ];

  return (
    <>
      <Card
        title={t.employees}
        action={
          isHrOrAdmin ? (
            <Tabs
              value={tab}
              onChange={setTab}
              options={[
                { value: 'directory', label: t.employees },
                { value: 'photos', label: `Photo Reviews (${photoReviews.length})` },
                { value: 'reviews', label: `${t.mobileProfileReviewsTitle} (${reviews.filter((r) => r.submissionStatus === 'Submitted').length})` },
              ]}
            />
          ) : undefined
        }
      >
        {error && <div className={styles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={styles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

        {tab === 'directory' && (
          <>
            <div className={styles.toolbar}>
              <div className={styles.toolbarGroup}>
                <input
                  type="search"
                  className={styles.searchInput}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    onSearch(e.target.value);
                  }}
                  placeholder={t.searchEmployeesPlaceholder}
                />
              </div>
              <div className={styles.actionRow}>
                <Button variant="secondary" size="sm" onClick={() => void handleExportEmployees()}>
                  {t.exportCsv}
                </Button>
                {canWrite && (
                  <Button onClick={() => setModalOpen(true)}>{t.addEmployee}</Button>
                )}
              </div>
            </div>

            <Table
              columns={columns}
              rows={employees}
              rowKey={(e) => e.id}
              emptyText={t.emptyState}
              loading={loading}
              loadingText={t.loading}
            />
          </>
        )}

        {tab === 'photos' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <Table
              columns={photoReviewColumns}
              rows={photoReviews}
              rowKey={(p) => p.employeeId}
              emptyText="No photos pending HR review or marked needs review."
              loading={photoReviewsLoading}
              loadingText={t.loading}
            />
            {reviews.some((r) => r.documents.length > 0) && (
              <div>
                <div className={styles.sectionHeading}>{t.uploadedDocumentsLabel}</div>
                <div className={styles.moduleList}>
                  {reviews.flatMap((r) =>
                    r.documents.map((doc) => (
                      <div key={doc.id} className={styles.moduleRow}>
                        <div>
                          <div className={styles.moduleName}>
                            {r.fullNameEn || r.employeeId} — {doc.fileName}
                          </div>
                          <div className={styles.moduleMeta}>
                            {doc.kind} · {doc.mimeType} · {Math.round(doc.sizeBytes / 1024)} KB
                          </div>
                        </div>
                        <a href={doc.url} target="_blank" rel="noreferrer" className={styles.monoCell}>
                          View
                        </a>
                      </div>
                    )),
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'reviews' && (
          <Table
            columns={reviewColumns}
            rows={reviews}
            rowKey={(r) => r.userId}
            emptyText={t.mobileProfileReviewsEmpty}
            loading={reviewsLoading}
            loadingText={t.loading}
          />
        )}
      </Card>

      <Modal open={modalOpen} title={t.addEmployee} onClose={() => setModalOpen(false)}>
        <form className={styles.modalForm} onSubmit={handleCreate}>
          {error && <div className={styles.errorBox}>{error}</div>}
          <TextField id="emp-name" label={t.fullName} value={fullName} onChange={(e) => setFullName(e.target.value)} required />
          <div className={styles.twoCol}>
            <TextField id="emp-email" type="email" label={t.email} value={email} onChange={(e) => setEmail(e.target.value)} required />
            <SelectField id="emp-role" label={t.role} value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="Employee">Employee</option>
              <option value="ProjectAdmin">ProjectAdmin</option>
              <option value="ProjectManager">ProjectManager</option>
              <option value="Manager">Manager</option>
              <option value="HR">HR</option>
              <option value="CompanyAdmin">CompanyAdmin</option>
            </SelectField>
          </div>
          <div className={styles.twoCol}>
            <TextField id="emp-dept" label={t.department} value={department} onChange={(e) => setDepartment(e.target.value)} required />
            <SelectField id="emp-site" label={t.selectWorkSite} value={workSiteId || workSites[0]?.id || ''} onChange={(e) => setWorkSiteId(e.target.value)}>
              {workSites.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </SelectField>
          </div>
          {(role === 'ProjectAdmin' || role === 'ProjectManager') && (
            <div>
              <div className={styles.sectionHeading}>Assigned Projects ({role})</div>
              <div className={styles.dayGrid}>
                {workSites.map((ws) => (
                  <label key={ws.id} className={styles.dayChip}>
                    <input
                      type="checkbox"
                      checked={assignedProjectsDraft.includes(ws.id)}
                      onChange={(e) =>
                        setAssignedProjectsDraft((prev) =>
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
          <div className={styles.twoCol}>
            <TextField id="emp-nid" label={t.nationalId} value={nationalId} onChange={(e) => setNationalId(e.target.value)} required />
            <TextField id="emp-mob" label={t.mobile} value={mobile} onChange={(e) => setMobile(e.target.value)} required />
          </div>
          <div className={styles.twoCol}>
            <TextField
              id="emp-code"
              label={t.employeeCode}
              value={employeeCode}
              onChange={(e) => setEmployeeCode(e.target.value)}
              placeholder="EMP-1042"
            />
            <TextField
              id="emp-pass"
              type="password"
              label={`${t.password} (optional login)`}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <label className={styles.checkboxRow}>
            <input type="checkbox" checked={consentAccepted} onChange={(e) => setConsentAccepted(e.target.checked)} required />
            <span>{t.consentLabel}</span>
          </label>
          <div className={styles.actionRow}>
            <Button type="submit">{t.save}</Button>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              {t.cancel}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(editTarget)}
        title={editTarget ? `Role & Project Assignments · ${editTarget.fullName}` : ''}
        onClose={() => setEditTarget(null)}
      >
        {editTarget && (
          <form className={styles.modalForm} onSubmit={handleSaveAssignment}>
            <SelectField id="edit-role" label={t.role} value={editRole} onChange={(e) => setEditRole(e.target.value)}>
              <option value="Employee">Employee</option>
              <option value="ProjectAdmin">ProjectAdmin</option>
              <option value="ProjectManager">ProjectManager</option>
              <option value="Manager">Manager</option>
              <option value="HR">HR</option>
              <option value="CompanyAdmin">CompanyAdmin</option>
            </SelectField>
            <SelectField id="edit-site" label="Primary Project / Site" value={editSiteId} onChange={(e) => setEditSiteId(e.target.value)}>
              {workSites.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </SelectField>
            {(editRole === 'ProjectAdmin' || editRole === 'ProjectManager') && (
              <div>
                <div className={styles.sectionHeading}>Assigned Projects (Server-Enforced Scope)</div>
                <div className={styles.dayGrid}>
                  {workSites.map((ws) => (
                    <label key={ws.id} className={styles.dayChip}>
                      <input
                        type="checkbox"
                        checked={editAssignedProjects.includes(ws.id)}
                        onChange={(e) =>
                          setEditAssignedProjects((prev) =>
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
            <div className={styles.actionRow}>
              <Button type="submit" disabled={editBusy}>
                {editBusy ? 'Saving...' : t.save}
              </Button>
              <Button type="button" variant="secondary" onClick={() => setEditTarget(null)}>
                {t.cancel}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={Boolean(resetResult)} title={t.resetPasswordHr} onClose={() => setResetResult(null)}>
        {resetResult && (
          <div className={styles.modalForm}>
            <p className={styles.moduleMeta}>
              One-time temporary password issued for <strong>{resetResult.employeeName}</strong>
              {resetResult.employeeCode ? ` (${resetResult.employeeCode})` : ''}. Existing active sessions have been revoked, and the employee will be forced to change this password on first sign-in.
            </p>
            <div className={styles.dbStatusRow}>
              <span className={styles.moduleMeta}>Temporary Password</span>
              <span className={styles.dbBadge}>{resetResult.temporaryPassword}</span>
            </div>
            <div className={styles.actionRow}>
              <Button onClick={() => setResetResult(null)}>Done</Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(deviceTarget)}
        title={deviceTarget ? `${t.employeeDevicesTitle} · ${deviceTarget.fullName}` : t.employeeDevicesTitle}
        onClose={() => setDeviceTarget(null)}
      >
        <div className={styles.modalForm}>
          <Table
            columns={deviceColumns}
            rows={deviceRows}
            rowKey={(d) => d.id}
            loading={devicesLoading}
            loadingText={t.loading}
            emptyText="No device sessions recorded for this employee."
          />
        </div>
      </Modal>

      <Modal
        open={Boolean(activeReview)}
        title={activeReview ? `${t.reviewProfileAction} · ${activeReview.fullNameEn}` : t.reviewProfileAction}
        onClose={() => setActiveReview(null)}
      >
        {activeReview && (
          <div className={styles.modalForm}>
            <div className={styles.dbStatusRow}>
              <div>
                <div>{activeReview.fullNameEn}</div>
                {activeReview.fullNameAr && <div className={styles.moduleMeta}>{activeReview.fullNameAr}</div>}
              </div>
              <StatusText
                tone={
                  activeReview.submissionStatus === 'Approved'
                    ? 'success'
                    : activeReview.submissionStatus === 'Rejected'
                      ? 'danger'
                      : 'warning'
                }
                label={activeReview.submissionStatus}
              />
            </div>

            {activeReview.documents.length > 0 && (
              <div>
                <div className={styles.sectionHeading}>{t.uploadedDocumentsLabel}</div>
                <div className={styles.moduleList}>
                  {activeReview.documents.map((doc) => (
                    <div key={doc.id} className={styles.moduleRow}>
                      <div>
                        <div className={styles.moduleName}>{doc.fileName}</div>
                        <div className={styles.moduleMeta}>
                          {doc.kind} · {doc.mimeType} · {Math.round(doc.sizeBytes / 1024)} KB
                        </div>
                      </div>
                      <a href={doc.url} target="_blank" rel="noreferrer" className={styles.monoCell}>
                        View
                      </a>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label htmlFor="hr-profile-comment" className={styles.sectionHeading} style={{ display: 'block' }}>
                {t.hrCommentLabel}
              </label>
              <textarea
                id="hr-profile-comment"
                className={styles.reviewTextarea}
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                placeholder={t.hrCommentPlaceholder}
              />
            </div>

            <div className={styles.actionRow}>
              <Button disabled={reviewBusy} onClick={() => void handleReviewDecision('approve')}>
                {t.approve}
              </Button>
              <Button
                variant="secondary"
                disabled={reviewBusy}
                onClick={() => void handleReviewDecision('request_changes')}
              >
                {t.requestChangesAction}
              </Button>
              <Button variant="danger" disabled={reviewBusy} onClick={() => void handleReviewDecision('reject')}>
                {t.reject}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <PhotoPipelineModal
        open={Boolean(photoTarget)}
        targetUserId={photoTarget?.userId || 'me'}
        targetName={photoTarget?.name || ''}
        currentPhotoUrl={photoTarget?.currentPhotoUrl}
        canHrManage={isHrOrAdmin}
        onClose={() => setPhotoTarget(null)}
        onCompleted={() => {
          void loadPhotoReviews();
          onRefresh();
        }}
      />
    </>
  );
}
