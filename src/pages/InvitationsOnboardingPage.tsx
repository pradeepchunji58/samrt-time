import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { api } from '../api/client';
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
  const [tab, setTab] = useState<'allowlist' | 'import' | 'reviews'>(
    initialTab || (mode === 'candidates' ? 'reviews' : 'allowlist'),
  );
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

  // Admin review modal
  const [activeReview, setActiveReview] = useState<{
    submission: OnboardingSubmissionDTO;
    invitation: InvitationDTO | null;
  } | null>(null);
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
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  const loadAll = useCallback(async () => {
    if (!canReadInvitations) return;
    setLoading(true);
    setError(null);
    try {
      const [invRes, revRes, shRes, znRes] = await Promise.all([
        api.invitations(),
        api.onboardingReviews(),
        api.schedulingShifts().catch(() => ({ items: [] })),
        api.geofenceZones().catch(() => ({ zones: [] })),
      ]);
      setInvitations(invRes.items);
      setReviews(revRes.items);
      setShifts(shRes.items);
      setZones(znRes.zones);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load invitations and onboarding queue');
    } finally {
      setLoading(false);
    }
  }, [canReadInvitations]);

  useEffect(() => {
    if (canReadInvitations) void loadAll();
  }, [canReadInvitations, loadAll]);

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
        workSiteId: workSiteId || workSites[0]?.id,
        managerId: managerId || undefined,
        joiningDate,
      });
      setAddOpen(false);
      setEmail('');
      setMobile('');
      setNationalId('');
      setFullName('');
      setNotice('Person added to invitation allowlist with masked & hashed keys.');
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
        workSiteId: reviewSiteId || activeReview.submission.workSiteId || workSites[0]?.id,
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
      }
      setReviewComment('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    }
  }

  const invColumns: Column<InvitationDTO>[] = [
    {
      key: 'person',
      header: 'Allowlisted Person',
      render: (r) => (
        <div>
          <div>{r.fullName || r.email}</div>
          <div className={pagesStyles.moduleMeta}>
            {r.email}
            {r.department ? ` · ${r.department}` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'nid',
      header: 'National ID / Iqama',
      render: (r) => (
        <span className={pagesStyles.monoCell}>
          {r.nationalIdType} · {r.nationalIdMasked}
        </span>
      ),
    },
    {
      key: 'mobile',
      header: 'Mobile',
      render: (r) => <span className={pagesStyles.monoCell}>{r.mobileMasked}</span>,
    },
    {
      key: 'status',
      header: t.status,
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
      header: 'Expires',
      numeric: true,
      render: (r) => <span className={pagesStyles.monoCell}>{r.expiresAtUtc.slice(0, 10)}</span>,
    },
    {
      key: 'actions',
      header: t.actions,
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
                {lang === 'ar' ? 'الصورة الشخصية القياسية (600×750)' : 'Standard Profile Portrait (600×750)'}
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
                {lang === 'ar' ? 'أمان الحساب وكلمة المرور' : 'Account Password & Device Sessions'}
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
                {lang === 'ar' ? 'مواقع العمل المعينة' : 'Assigned Work Sites'}
              </div>
              <div className={pagesStyles.moduleMeta}>
                {workSites.map((w) => w.name).join(' · ') || 'No assigned sites'}
              </div>
            </div>
            <StatusText tone={workSites.length > 0 ? 'success' : 'neutral'} label={`${workSites.length} site(s)`} />
          </div>
        </div>
      </Card>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title={
          mode === 'candidates'
            ? lang === 'ar'
              ? 'المرشحون وقائمة الدعوات'
              : 'Onboarding Candidates & Allowlist'
            : mode === 'tasks'
              ? lang === 'ar'
                ? 'مهام التهيئة والاعتماد'
                : 'Onboarding Tasks & Verification Queue'
              : t.invitationsTitle
        }
        action={
          <div className={pagesStyles.actionRow}>
            <Tabs
              value={tab}
              onChange={(v) => setTab(v)}
              options={[
                { value: 'allowlist', label: `Allowlist (${invitations.length})` },
                { value: 'import', label: 'CSV / Excel Import' },
                { value: 'reviews', label: `Approval Queue (${reviews.length})` },
              ]}
            />
            {canWrite && (
              <Button size="sm" onClick={() => setAddOpen(true)}>
                Add Person
              </Button>
            )}
          </div>
        }
      >
        {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={pagesStyles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

        {tab === 'allowlist' && (
          <Table
            columns={invColumns}
            rows={invitations}
            rowKey={(r) => r.id}
            loading={loading}
            emptyText="No invitations yet. Add an individual or bulk-import CSV/Excel."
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
                  columns={[
                    { key: 'row', header: 'Row #', numeric: true, render: (r) => r.rowNumber },
                    { key: 'email', header: 'Email', render: (r) => r.email || '—' },
                    {
                      key: 'st',
                      header: 'Result',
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
          <Table
            columns={[
              {
                key: 'cand',
                header: 'Candidate',
                render: (r) => (
                  <div>
                    <div>{r.submission.fullNameEn}</div>
                    <div className={pagesStyles.moduleMeta}>
                      {r.submission.fullNameAr || ''} · {r.invitation?.email}
                    </div>
                  </div>
                ),
              },
              {
                key: 'dept',
                header: 'Dept & Site',
                render: (r) => `${r.submission.department} · ${workSites.find((w) => w.id === r.submission.workSiteId)?.name || 'Unassigned'}`,
              },
              {
                key: 'st',
                header: 'Status',
                render: (r) => (
                  <StatusText
                    tone={
                      r.submission.status === 'Approved'
                        ? 'success'
                        : r.submission.status === 'Rejected'
                          ? 'danger'
                          : 'warning'
                    }
                    label={r.submission.status}
                  />
                ),
              },
              {
                key: 'act',
                header: 'Review',
                render: (r) => (
                  <Button
                    size="sm"
                    onClick={() => {
                      setApprovedCreds(null);
                      setActiveReview(r);
                      setReviewSiteId(r.submission.workSiteId || r.invitation?.workSiteId || workSites[0]?.id || '');
                      setReviewShiftId(shifts[0]?.id || '');
                      setReviewZoneId(zones[0]?.id || '');
                    }}
                  >
                    Compare & Review
                  </Button>
                ),
              },
            ]}
            rows={reviews}
            rowKey={(r) => r.submission.invitationId}
            emptyText="No onboarding submissions awaiting review yet."
          />
        )}
      </Card>

      {/* Create Single Invitation Modal */}
      <Modal open={addOpen} title="Add Person to Allowlist" onClose={() => setAddOpen(false)}>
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
            <SelectField id="inv-site" label="Site (optional)" value={workSiteId} onChange={(e) => setWorkSiteId(e.target.value)}>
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

      {/* One-time Activation Link & Code Modal (shown to HR to copy and share) */}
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
                {`${window.location.origin}${issuedActivation.activationPath}`}
              </code>
            </div>
            <Button onClick={() => setIssuedActivation(null)}>Done</Button>
          </div>
        )}
      </Modal>

      {/* Side-by-Side Comparison & Approval Modal */}
      <Modal
        open={Boolean(activeReview)}
        title="Onboarding Review — Invited vs Entered Data"
        onClose={() => {
          setActiveReview(null);
          setApprovedCreds(null);
        }}
      >
        {activeReview && (
          <div className={pagesStyles.modalForm}>
            {approvedCreds ? (
              <div className={pagesStyles.successBox}>
                <div>
                  <strong>Approved! Employee record created.</strong>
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
                    <strong>Submitted Onboarding Form</strong>
                    <div>Name (EN): {activeReview.submission.fullNameEn}</div>
                    <div>Name (AR): {activeReview.submission.fullNameAr || '—'}</div>
                    <div>Dept: {activeReview.submission.department}</div>
                    <div>Emergency: {activeReview.submission.emergencyContactName} ({activeReview.submission.emergencyContactPhone})</div>
                    <div>Consent: {activeReview.submission.consentAccepted ? activeReview.submission.consentVersion : 'Missing'}</div>
                  </div>
                </div>

                {(activeReview.submission.photoFileId || activeReview.submission.idDocumentFileId) && (
                  <div className={pagesStyles.actionRow}>
                    {activeReview.submission.photoFileId && (
                      <a
                        href={`/api/v1/onboarding/files/${activeReview.submission.photoFileId}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        View Uploaded Photo
                      </a>
                    )}
                    {activeReview.submission.idDocumentFileId && (
                      <a
                        href={`/api/v1/onboarding/files/${activeReview.submission.idDocumentFileId}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        View Uploaded ID Document
                      </a>
                    )}
                  </div>
                )}

                <div className={pagesStyles.twoCol}>
                  <SelectField id="rev-site" label="Assign Site" value={reviewSiteId} onChange={(e) => setReviewSiteId(e.target.value)}>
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
