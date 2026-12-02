import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { Table, type Column } from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type { EmployeeDTO, Principal, WorkSite } from '../types/api';
import { formatUtcTimestamp } from '../utils/format';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  employees: EmployeeDTO[];
  workSites: WorkSite[];
  loading: boolean;
  onSearch: (q: string) => void;
  onRefresh: () => void;
}

export function EmployeesPage({ lang, user, employees, workSites, loading, onSearch, onRefresh }: Props) {
  const t = translations[lang];
  const [query, setQuery] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [employeeCode, setEmployeeCode] = useState('');
  const [role, setRole] = useState('Employee');
  const [department, setDepartment] = useState('Field Operations');
  const [workSiteId, setWorkSiteId] = useState(workSites[0]?.id || '');
  const [nationalId, setNationalId] = useState('');
  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [resetResult, setResetResult] = useState<{ employeeName: string; employeeCode?: string; temporaryPassword: string } | null>(null);
  const [resetBusyId, setResetBusyId] = useState<string | null>(null);

  const canWrite = user.permissions.includes('*') || user.permissions.includes('employees:write');
  const canResetPwd = user.permissions.includes('*') || user.permissions.includes('auth:reset_password');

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
      setNationalId('');
      setMobile('');
      setPassword('');
      setConsentAccepted(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create employee');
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

  const columns: Column<EmployeeDTO>[] = [
    {
      key: 'name',
      header: t.fullName,
      render: (e) => (
        <div>
          <div>{e.fullName}</div>
          <div className={styles.moduleMeta}>
            {e.email}
            {e.employeeCode ? ` · ${e.employeeCode}` : ''}
          </div>
        </div>
      ),
    },
    { key: 'dept', header: t.department, render: (e) => `${e.department} · ${e.role}` },
    { key: 'nid', header: t.nationalId, render: (e) => <span className={styles.monoCell}>{e.nationalIdMasked}</span> },
    { key: 'mob', header: t.mobile, render: (e) => <span className={styles.monoCell}>{e.mobileMasked}</span> },
    {
      key: 'consent',
      header: t.consentRecorded,
      render: (e) => <span className={styles.monoCell}>{e.consentVersion} · {e.consentRecordedAtUtc.slice(0, 10)}</span>,
    },
    {
      key: 'retention',
      header: t.retentionUntil,
      render: (e) => <span className={styles.monoCell}>{formatUtcTimestamp(e.retentionUntilUtc).slice(0, 10)}</span>,
    },
  ];

  if (canResetPwd) {
    columns.push({
      key: 'actions',
      header: t.actions,
      render: (e) => (
        <Button size="sm" variant="secondary" disabled={resetBusyId === e.id} onClick={() => void handleResetPassword(e)}>
          {t.resetPasswordHr}
        </Button>
      ),
    });
  }

  return (
    <>
      <Card title={t.employees}>
        {error && <div className={styles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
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
          {canWrite && (
            <Button onClick={() => setModalOpen(true)}>{t.addEmployee}</Button>
          )}
        </div>

        <Table
          columns={columns}
          rows={employees}
          rowKey={(e) => e.id}
          emptyText={t.emptyState}
          loading={loading}
          loadingText={t.loading}
        />
      </Card>

      <Modal open={modalOpen} title={t.addEmployee} onClose={() => setModalOpen(false)}>
        <form className={styles.modalForm} onSubmit={handleCreate}>
          {error && <div className={styles.errorBox}>{error}</div>}
          <TextField id="emp-name" label={t.fullName} value={fullName} onChange={(e) => setFullName(e.target.value)} required />
          <div className={styles.twoCol}>
            <TextField id="emp-email" type="email" label={t.email} value={email} onChange={(e) => setEmail(e.target.value)} required />
            <SelectField id="emp-role" label={t.role} value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="Employee">Employee</option>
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
    </>
  );
}
