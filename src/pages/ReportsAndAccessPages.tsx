import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { ReportHeader } from '../components/ReportHeader';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type { Company, EmployeeDTO, Principal, WorkSite } from '../types/api';
import pagesStyles from './Pages.module.css';

interface PayrollReportsProps {
  lang: Lang;
  company?: Company;
  workSites: WorkSite[];
  employees: EmployeeDTO[];
}

export function PayrollReportsPage({ lang, company, workSites, employees }: PayrollReportsProps) {
  const t = translations[lang];
  const [workSiteId, setWorkSiteId] = useState('');
  const [period, setPeriod] = useState<'daily' | 'weekly' | 'monthly'>('monthly');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function exportDailyApprovals() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const csv = await api.exportDailyApprovalsCsv({
        workSiteId: workSiteId || undefined,
        period,
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `payroll-approvals-${period}-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice('Payroll attendance approvals CSV downloaded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setBusy(false);
    }
  }

  async function exportRoster() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const csv = await api.exportEmployeesCsv('');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `payroll-employees-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice('Employee roster CSV downloaded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t.payrollReportsTitle}>
      {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
      {notice && <div className={pagesStyles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}
      <ReportHeader
        company={company}
        lang={lang}
        reportTitle={t.payrollReportsTitle}
        subtitle={`${employees.length} employees · ${workSites.length} work sites`}
      />

      <div className={pagesStyles.toolbar}>
        <div className={pagesStyles.toolbarGroup}>
          <SelectField id="pr-site" label={t.site} value={workSiteId} onChange={(e) => setWorkSiteId(e.target.value)}>
            <option value="">{t.filterAll}</option>
            {workSites.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            id="pr-period"
            label="Period"
            value={period}
            onChange={(e) => setPeriod(e.target.value as 'daily' | 'weekly' | 'monthly')}
          >
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </SelectField>
        </div>
      </div>

      <div className={pagesStyles.moduleList}>
        <div className={pagesStyles.moduleRow}>
          <div>
            <div className={pagesStyles.moduleName}>Approved Attendance & Payroll Lock Export (CSV)</div>
            <div className={pagesStyles.moduleMeta}>
              Exports stage-approved daily attendance records, worked minutes, and payroll lock status.
            </div>
          </div>
          <Button size="sm" disabled={busy} onClick={() => void exportDailyApprovals()}>
            {t.exportCsv}
          </Button>
        </div>
        <div className={pagesStyles.moduleRow}>
          <div>
            <div className={pagesStyles.moduleName}>Active Employee Roster Export (CSV)</div>
            <div className={pagesStyles.moduleMeta}>
              Exports masked IDs, department, work site assignments, and roles for payroll reconciliation.
            </div>
          </div>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void exportRoster()}>
            {t.exportCsv}
          </Button>
        </div>
      </div>
    </Card>
  );
}

interface RolesAccessProps {
  lang: Lang;
  user: Principal;
  company?: Company;
  onNavigate: (path: string) => void;
}

export function RolesAccessPage({ lang, user, company, onNavigate }: RolesAccessProps) {
  const t = translations[lang];
  const [catalog, setCatalog] = useState<Array<{ code: string; moduleId: string; description: string }>>([]);
  const [rolePerms, setRolePerms] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoading(true);
    api
      .permissionsCatalog()
      .then((res) => {
        setCatalog(res.allPermissions);
        setRolePerms(res.rolePermissions);
      })
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, [user.role]);

  const filtered = catalog.filter((p) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      p.code.toLowerCase().includes(q) ||
      p.moduleId.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q)
    );
  });

  const columns: Column<{ code: string; moduleId: string; description: string }>[] = [
    { key: 'code', header: 'Permission', render: (p) => <span className={pagesStyles.monoCell}>{p.code}</span> },
    { key: 'mod', header: 'Module', render: (p) => p.moduleId },
    { key: 'desc', header: 'Description', render: (p) => p.description },
    {
      key: 'granted',
      header: `Your Role (${user.role})`,
      render: (p) => {
        const granted = rolePerms.includes('*') || rolePerms.includes(p.code);
        return <StatusText tone={granted ? 'success' : 'neutral'} label={granted ? 'Granted' : 'Not granted'} />;
      },
    },
  ];

  const hasHello = !company || company.enabledModules.includes('hello');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title={t.rolesAccessTitle}
        action={
          <div className={pagesStyles.actionRow}>
            <Button size="sm" variant="secondary" onClick={() => onNavigate('/audit')}>
              {t.auditLog}
            </Button>
            {hasHello && (
              <Button size="sm" variant="secondary" onClick={() => onNavigate('/hello')}>
                {t.helloTitle}
              </Button>
            )}
          </div>
        }
      >
        <div className={pagesStyles.toolbar}>
          <TextField
            id="roles-perm-search"
            label="Filter permissions"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="attendance, payroll, leave, settings..."
          />
          <div className={pagesStyles.policyMetaEnd}>
            Active role: <strong>{user.role}</strong> · Menu navigation & direct routes are filtered and enforced server-side.
          </div>
        </div>
        <Table
          columns={columns}
          rows={filtered}
          rowKey={(p) => p.code}
          loading={loading}
          loadingText={t.loading}
          emptyText={t.emptyState}
        />
      </Card>
    </div>
  );
}
