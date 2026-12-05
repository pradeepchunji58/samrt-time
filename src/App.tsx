import { useCallback, useEffect, useState } from 'react';
import { api, clearAuthMemory, isDirectWorkspace, setActiveCompanyHeader, tryRestoreSession } from './api/client';
import { ForcePasswordChangeModal } from './components/ForcePasswordChangeModal';
import { Layout } from './components/Layout';
import { PhotoPipelineModal } from './components/PhotoPipelineModal';
import { RouteGuard } from './components/RouteGuard';
import { SessionDevicesModal } from './components/SessionDevicesModal';
import type { Lang } from './i18n/translations';
import { AttendancePage } from './pages/AttendancePage';
import { AuditLogPage } from './pages/AuditLogPage';
import { CompanySettingsPage } from './pages/CompanySettingsPage';
import { DashboardPage } from './pages/DashboardPage';
import { EmployeesPage } from './pages/EmployeesPage';
import { GeofencePage } from './pages/GeofencePage';
import { HelloPage } from './pages/HelloPage';
import { InvitationsOnboardingPage } from './pages/InvitationsOnboardingPage';
import { MonitoringPage } from './pages/MonitoringPage';
import { SchedulingPage } from './pages/SchedulingPage';
import { SetupOrLoginPage } from './pages/SetupOrLoginPage';
import { SystemUpdatesPage } from './pages/SystemUpdatesPage';
import { WorkSitesPage } from './pages/WorkSitesPage';
import type {
  AttendanceRecord,
  AuditEntry,
  Company,
  EmployeeDTO,
  MenuEntry,
  ModuleDescriptor,
  Principal,
  ThemeMode,
  WorkSite,
} from './types/api';
import {
  applyThemeMode,
  getStoredThemeMode,
  isValidThemeMode,
  setStoredThemeMode,
  subscribeSystemTheme,
} from './utils/theme';

export default function App() {
  const [lang, setLang] = useState<Lang>('en');
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getStoredThemeMode());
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
  const [securityOpen, setSecurityOpen] = useState(false);
  const [photoModalTarget, setPhotoModalTarget] = useState<{
    userId: string | 'me';
    name: string;
    currentPhotoUrl?: string | null;
  } | null>(null);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  useEffect(() => {
    applyThemeMode(themeMode);
    if (themeMode !== 'system') return;
    return subscribeSystemTheme(() => {
      applyThemeMode('system');
    });
  }, [themeMode]);

  const handleChangeTheme = useCallback(
    (nextMode: ThemeMode) => {
      setThemeMode(nextMode);
      setStoredThemeMode(nextMode);
      applyThemeMode(nextMode);
      if (user && !isDirectWorkspace()) {
        void api.updatePreferences(nextMode).catch(() => undefined);
      }
    },
    [user],
  );

  const loadWorkspaceData = useCallback(async (companyIdOverride?: string) => {
    setLoadingData(true);
    try {
      setActiveCompanyHeader(companyIdOverride || null);
      const [meRes, modRes, compRes] = await Promise.all([api.me(), api.modules(), api.companies()]);
      setUser(meRes.user);
      if (isValidThemeMode(meRes.user.themePreference)) {
        setThemeMode(meRes.user.themePreference);
        setStoredThemeMode(meRes.user.themePreference);
        applyThemeMode(meRes.user.themePreference);
      }
      setMenu(meRes.menu);
      setModules(modRes.items);
      setCompanies(compRes.items);

      const validOverride =
        companyIdOverride && compRes.items.some((c) => c.id === companyIdOverride) ? companyIdOverride : '';
      const validMeCid = compRes.items.some((c) => c.id === meRes.user.companyId) ? meRes.user.companyId : '';
      const effectiveCid = validOverride || validMeCid || compRes.items[0]?.id || meRes.user.companyId;
      setActiveCompanyId(effectiveCid);
      setActiveCompanyHeader(effectiveCid || null);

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
    async function restoreSession() {
      const ok = await tryRestoreSession();
      if (ok) {
        try {
          await loadWorkspaceData();
          return;
        } catch {
          clearAuthMemory();
        }
      }
    }

    async function init() {
      try {
        const status = await api.setupStatus().catch(() => null);
        if (status) {
          setNeedsBootstrap(status.needsSetup);
          if (!status.needsSetup) {
            await restoreSession();
          }
        } else {
          const fallback = await api.bootstrapStatus();
          setNeedsBootstrap(fallback.needsBootstrap);
          if (!fallback.needsBootstrap) {
            await restoreSession();
          }
        }
      } catch {
        clearAuthMemory();
        setActiveCompanyHeader(null);
      } finally {
        setBooting(false);
      }
    }
    void init();
  }, [loadWorkspaceData]);

  async function handleAuthenticated(authenticatedUser: Principal) {
    setNeedsBootstrap(false);
    setActiveCompanyHeader(authenticatedUser.companyId);
    try {
      await loadWorkspaceData(authenticatedUser.companyId);
    } catch (err) {
      setActiveCompanyHeader(null);
      clearAuthMemory();
      const message = err instanceof Error ? err.message : 'Authentication required';
      const code = (err as { code?: string } | undefined)?.code;
      if (code === 'UNAUTHORIZED' || /authentication required/i.test(message)) {
        throw new Error(
          'Session cookie was not accepted by the browser in this embedded frame. Enable third-party/partitioned cookies for this preview or open the app in a standalone tab.',
        );
      }
      throw err;
    }
  }

  async function handleEnterDirectWorkspace(role: 'SuperAdmin' | 'Manager' | 'Employee' = 'SuperAdmin') {
    const directUser = await api.enterDirectWorkspace(role);
    setActiveCompanyHeader(directUser.companyId);
    await loadWorkspaceData(directUser.companyId);
    setActivePath('/');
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
    setSecurityOpen(false);
    setPhotoModalTarget(null);
    setActivePath('/');
  }

  const activeCompany = companies.find((c) => c.id === activeCompanyId) || companies[0];

  useEffect(() => {
    if (user && activeCompany) {
      document.title = activeCompany.appName || 'Workspace';
    }
  }, [user, activeCompany]);

  if (booting) {
    return <div style={{ padding: 32, color: 'var(--color-text-muted)' }}>Loading Workspace...</div>;
  }

  if (!user) {
    return (
      <SetupOrLoginPage
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
        themeMode={themeMode}
        onChangeTheme={handleChangeTheme}
        needsBootstrap={needsBootstrap}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  return (
    <>
      <Layout
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
        themeMode={themeMode}
        onChangeTheme={handleChangeTheme}
        user={user}
        menu={menu}
        activePath={activePath}
        onNavigate={setActivePath}
        companies={companies}
        activeCompanyId={activeCompanyId}
        onSelectCompany={handleSelectCompany}
        directMode={isDirectWorkspace()}
        onSwitchDirectRole={(role) => void handleEnterDirectWorkspace(role)}
        onOpenSecurity={() => setSecurityOpen(true)}
        onOpenPhoto={() =>
          setPhotoModalTarget({
            userId: 'me',
            name: user.fullName,
            currentPhotoUrl: user.processedPhotoUrl,
          })
        }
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
        {activePath === '/monitoring' && (
          <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="monitoring" permission="monitoring:read">
            <MonitoringPage lang={lang} user={user} company={activeCompany} workSites={workSites} />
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
              company={activeCompany}
              workSites={workSites}
              records={attendance}
              loading={loadingData}
              onRefresh={() => loadWorkspaceData(activeCompanyId)}
            />
          </RouteGuard>
        )}
        {activePath === '/scheduling' && (
          <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="scheduling" permission="scheduling:read">
            <SchedulingPage lang={lang} user={user} employees={employees} workSites={workSites} />
          </RouteGuard>
        )}
        {activePath === '/geofence' && (
          <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="geofence" permission="geofence:read">
            <GeofencePage lang={lang} user={user} workSites={workSites} employees={employees} />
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
        {activePath === '/invitations' && (
          <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="invitations" permission="invitations:read">
            <InvitationsOnboardingPage
              lang={lang}
              user={user}
              workSites={workSites}
              employees={employees}
              onRefreshWorkspace={() => void loadWorkspaceData(activeCompanyId)}
            />
          </RouteGuard>
        )}
        {activePath === '/worksites' && (
          <RouteGuard lang={lang} user={user} company={activeCompany} moduleId="worksites" permission="worksites:read">
            <WorkSitesPage
              lang={lang}
              user={user}
              company={activeCompany}
              workSites={workSites}
              employees={employees}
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
        {activePath === '/system/updates' && (
          <SystemUpdatesPage
            lang={lang}
            user={user}
            companies={companies}
            onRefreshWorkspace={() => loadWorkspaceData(activeCompanyId)}
          />
        )}
      </Layout>

      <ForcePasswordChangeModal
        lang={lang}
        open={Boolean(user.mustChangePassword)}
        onChanged={() => void loadWorkspaceData(activeCompanyId)}
        onLogout={() => void handleLogout()}
      />

      <SessionDevicesModal
        lang={lang}
        open={securityOpen}
        onClose={() => setSecurityOpen(false)}
      />

      <PhotoPipelineModal
        open={Boolean(photoModalTarget)}
        targetUserId={photoModalTarget?.userId || 'me'}
        targetName={photoModalTarget?.name || user.fullName}
        currentPhotoUrl={photoModalTarget?.currentPhotoUrl}
        canHrManage={['SuperAdmin', 'CompanyAdmin', 'HR'].includes(user.role)}
        onClose={() => setPhotoModalTarget(null)}
        onCompleted={() => void loadWorkspaceData(activeCompanyId)}
      />
    </>
  );
}
