import { useCallback, useEffect, useState } from 'react';
import { api, clearAuthMemory, setActiveCompanyHeader, tryRefresh } from './api/client';
import { Layout } from './components/Layout';
import { RouteGuard } from './components/RouteGuard';
import type { Lang } from './i18n/translations';
import { AttendancePage } from './pages/AttendancePage';
import { AuditLogPage } from './pages/AuditLogPage';
import { CompanySettingsPage } from './pages/CompanySettingsPage';
import { DashboardPage } from './pages/DashboardPage';
import { EmployeesPage } from './pages/EmployeesPage';
import { HelloPage } from './pages/HelloPage';
import { SetupOrLoginPage } from './pages/SetupOrLoginPage';
import { WorkSitesPage } from './pages/WorkSitesPage';
import type {
  AttendanceRecord,
  AuditEntry,
  Company,
  EmployeeDTO,
  MenuEntry,
  ModuleDescriptor,
  Principal,
  WorkSite,
} from './types/api';

export default function App() {
  const [lang, setLang] = useState<Lang>('en');
  const [booting, setBooting] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [user, setUser] = useState<Principal | null>(null);
  const [menu, setMenu] = useState<MenuEntry[]>([]);
  const [modules, setModules] = useState<ModuleDescriptor[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [activeCompanyId, setActiveCompanyId] = useState<string>('');
  const [activePath, setActivePath] = useState<string>('/');

  const [workSites, setWorkSites] = useState<WorkSite[]>([]);
  const [employees, setEmployees] = useState<EmployeeDTO[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [auditNextCursor, setAuditNextCursor] = useState<string | undefined>(undefined);
  const [loadingData, setLoadingData] = useState(false);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  const loadWorkspaceData = useCallback(async (companyIdOverride?: string) => {
    setLoadingData(true);
    try {
      if (companyIdOverride) {
        setActiveCompanyHeader(companyIdOverride);
      }
      const [meRes, modRes, compRes] = await Promise.all([api.me(), api.modules(), api.companies()]);
      setUser(meRes.user);
      setMenu(meRes.menu);
      setModules(modRes.items);
      setCompanies(compRes.items);
      const effectiveCid = companyIdOverride || meRes.user.companyId;
      setActiveCompanyId(effectiveCid);

      const enabled = new Set(compRes.items.find((c) => c.id === effectiveCid)?.enabledModules ?? []);
      const [wsRes, empRes, attRes, auRes] = await Promise.all([
        enabled.has('worksites') ? api.workSites().catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
        enabled.has('employees') ? api.employees().catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
        enabled.has('attendance') ? api.attendance().catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
        enabled.has('audit')
          ? api.auditLogs({ limit: 50 }).catch(() => ({ items: [], hasMore: false, nextCursor: undefined }))
          : Promise.resolve({ items: [], hasMore: false, nextCursor: undefined }),
      ]);
      setWorkSites(wsRes.items);
      setEmployees(empRes.items);
      setAttendance(attRes.items);
      setAuditLogs(auRes.items);
      setAuditNextCursor(auRes.hasMore ? auRes.nextCursor : undefined);
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    async function init() {
      try {
        const status = await api.setupStatus().catch(() => null);
        if (status) {
          setNeedsBootstrap(status.needsSetup);
          if (!status.needsSetup) {
            const ok = await tryRefresh();
            if (ok) {
              await loadWorkspaceData();
            }
          }
        } else {
          const fallback = await api.bootstrapStatus();
          setNeedsBootstrap(fallback.needsBootstrap);
          if (!fallback.needsBootstrap) {
            const ok = await tryRefresh();
            if (ok) {
              await loadWorkspaceData();
            }
          }
        }
      } finally {
        setBooting(false);
      }
    }
    void init();
  }, [loadWorkspaceData]);

  async function handleAuthenticated(authenticatedUser: Principal) {
    setNeedsBootstrap(false);
    setActiveCompanyHeader(authenticatedUser.companyId);
    await loadWorkspaceData(authenticatedUser.companyId);
  }

  async function handleSelectCompany(companyId: string) {
    setActiveCompanyId(companyId);
    setActiveCompanyHeader(companyId);
    await loadWorkspaceData(companyId);
  }

  async function handleSearchEmployees(q: string) {
    const res = await api.employees(q).catch(() => ({ items: [] }));
    setEmployees(res.items);
  }

  async function handleLoadMoreAudit() {
    if (!auditNextCursor) return;
    const res = await api.auditLogs({ cursor: auditNextCursor, limit: 50 }).catch(() => ({
      items: [],
      hasMore: false,
      nextCursor: undefined,
    }));
    setAuditLogs((prev) => [...prev, ...res.items]);
    setAuditNextCursor(res.hasMore ? res.nextCursor : undefined);
  }

  async function handleLogout() {
    await api.logout();
    clearAuthMemory();
    setActiveCompanyHeader(null);
    setUser(null);
    setActivePath('/');
  }

  if (booting) {
    return <div style={{ padding: 32, color: 'var(--color-text-muted)' }}>Loading Smart Attendance...</div>;
  }

  if (!user) {
    return (
      <SetupOrLoginPage
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
        needsBootstrap={needsBootstrap}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const activeCompany = companies.find((c) => c.id === activeCompanyId) || companies[0];

  return (
    <Layout
      lang={lang}
      onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
      user={user}
      menu={menu}
      activePath={activePath}
      onNavigate={setActivePath}
      companies={companies}
      activeCompanyId={activeCompanyId}
      onSelectCompany={handleSelectCompany}
      onLogout={handleLogout}
    >
      {activePath === '/' && (
        <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="attendance" permission="attendance:read">
          <DashboardPage
            lang={lang}
            user={user}
            workSites={workSites}
            employees={employees}
            attendance={attendance}
            loading={loadingData}
            onRefresh={() => loadWorkspaceData(activeCompanyId)}
          />
        </RouteGuard>
      )}
      {activePath === '/hello' && (
        <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="hello" permission="hello:read">
          <HelloPage lang={lang} />
        </RouteGuard>
      )}
      {activePath === '/attendance' && (
        <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="attendance" permission="attendance:read">
          <AttendancePage
            lang={lang}
            user={user}
            records={attendance}
            loading={loadingData}
            onRefresh={() => loadWorkspaceData(activeCompanyId)}
          />
        </RouteGuard>
      )}
      {activePath === '/employees' && (
        <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="employees" permission="employees:read">
          <EmployeesPage
            lang={lang}
            user={user}
            employees={employees}
            workSites={workSites}
            loading={loadingData}
            onSearch={handleSearchEmployees}
            onRefresh={() => loadWorkspaceData(activeCompanyId)}
          />
        </RouteGuard>
      )}
      {activePath === '/worksites' && (
        <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="worksites" permission="worksites:read">
          <WorkSitesPage
            lang={lang}
            user={user}
            workSites={workSites}
            loading={loadingData}
            onRefresh={() => loadWorkspaceData(activeCompanyId)}
          />
        </RouteGuard>
      )}
      {activePath === '/settings' && activeCompany && (
        <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="companies" permission="companies:settings">
          <CompanySettingsPage
            lang={lang}
            user={user}
            company={activeCompany}
            modules={modules}
            onUpdated={(switchCompanyId) => loadWorkspaceData(switchCompanyId || activeCompanyId)}
          />
        </RouteGuard>
      )}
      {activePath === '/audit' && (
        <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="audit" permission="audit:read">
          <AuditLogPage
            lang={lang}
            entries={auditLogs}
            loading={loadingData}
            hasMore={Boolean(auditNextCursor)}
            onLoadMore={handleLoadMoreAudit}
          />
        </RouteGuard>
      )}
    </Layout>
  );
}
