import { useCallback, useEffect, useState } from 'react';
import { api, clearAuthMemory, isDirectWorkspace, setActiveCompanyHeader, tryRestoreSession, type ApiError } from './api/client';
import { ForcePasswordChangeModal } from './components/ForcePasswordChangeModal';
import { Layout } from './components/Layout';
import { SessionDevicesModal } from './components/SessionDevicesModal';
import { PhotoPipelineModal } from './components/PhotoPipelineModal';
import { Button } from './components/ui/Button';
import { Card } from './components/ui/Card';
import { translations, type Lang } from './i18n/translations';
import { SetupOrLoginPage } from './pages/SetupOrLoginPage';
import { PublicAssetQrPage } from './pages/assets/PublicAssetQrPage';
import { EmployeeInformationPage } from './pages/EmployeeInformationPage';
import { renderRegisteredPage, resolveClientLegacyRoute } from './routes/pageRegistry';
import type {
  AttendanceRecord,
  AuditEntry,
  Company,
  EmployeeDTO,
  MenuEntry,
  MenuGroupDTO,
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

function readBrowserPathname(): string {
  if (typeof window === 'undefined') return '/';
  return window.location.pathname || '/';
}

export default function App() {
  const [lang, setLang] = useState<Lang>('en');
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getStoredThemeMode());
  const [booting, setBooting] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [user, setUser] = useState<Principal | null>(null);
  const [menu, setMenu] = useState<MenuEntry[]>([]);
  const [menuGroups, setMenuGroups] = useState<MenuGroupDTO[]>([]);
  const [hideSoonBadges, setHideSoonBadges] = useState(false);
  const [modules, setModules] = useState<ModuleDescriptor[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [activeCompanyId, setActiveCompanyId] = useState<string>('');
  const [activePath, setActivePath] = useState<string>(() => readBrowserPathname());
  const [initialWorkSitesTab, setInitialWorkSitesTab] = useState<'sites' | 'geofences'>(() =>
    readBrowserPathname().startsWith('/geofence') ? 'geofences' : 'sites',
  );
  const [authorizedEntry, setAuthorizedEntry] = useState<MenuEntry | undefined>(undefined);
  const [routeError, setRouteError] = useState<{ status: number; code?: string; message: string } | null>(null);

  const [workSites, setWorkSites] = useState<WorkSite[]>([]);
  const [employees, setEmployees] = useState<EmployeeDTO[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [auditNextCursor, setAuditNextCursor] = useState<string | undefined>(undefined);
  const [loadingData, setLoadingData] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [activeEmployeeInfo, setActiveEmployeeInfo] = useState<EmployeeDTO | null>(null);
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

  const verifyAndCommitPath = useCallback(
    async (targetRawPath: string, currentRole?: Principal['role'], replaceHistory = false) => {
      const cleanRaw = (targetRawPath || '/').split('?')[0].replace(/\/+$/, '') || '/';
      if (cleanRaw === '/geofence') {
        setInitialWorkSitesTab('geofences');
      } else if (cleanRaw === '/worksites' || cleanRaw === '/settings/work-sites-geofences') {
        setInitialWorkSitesTab('sites');
      }

      const fallbackCanonical = resolveClientLegacyRoute(cleanRaw, currentRole);
      try {
        const res = await api.authorizeMenuPath(cleanRaw);
        setRouteError(null);
        setAuthorizedEntry(res.entry);
        setActivePath(res.canonicalPath);
        if (typeof window !== 'undefined' && window.location.pathname !== res.canonicalPath) {
          if (replaceHistory || cleanRaw === '/' || res.redirectedFrom) {
            window.history.replaceState(null, '', res.canonicalPath);
          } else {
            window.history.pushState(null, '', res.canonicalPath);
          }
        }
      } catch (err) {
        const apiErr = err as ApiError;
        setAuthorizedEntry(undefined);
        setActivePath(fallbackCanonical);
        setRouteError({
          status: apiErr.status || 403,
          code: apiErr.code,
          message: apiErr.message || 'Access denied',
        });
        if (typeof window !== 'undefined' && window.location.pathname !== fallbackCanonical && !replaceHistory) {
          window.history.pushState(null, '', fallbackCanonical);
        }
      }
    },
    [],
  );

  const navigate = useCallback(
    (nextPath: string) => {
      void verifyAndCommitPath(nextPath, user?.role, false);
    },
    [user?.role, verifyAndCommitPath],
  );

  useEffect(() => {
    if (!user) return;
    const onPopState = () => {
      void verifyAndCommitPath(readBrowserPathname(), user.role, true);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [user, verifyAndCommitPath]);

  const loadWorkspaceData = useCallback(
    async (companyIdOverride?: string, requestedPathOverride?: string) => {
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
        setMenuGroups(meRes.menuGroups ?? []);
        setHideSoonBadges(Boolean(meRes.hideSoonBadges));
        setModules(modRes.items);
        setCompanies(compRes.items);

        const validOverride =
          companyIdOverride && compRes.items.some((c) => c.id === companyIdOverride) ? companyIdOverride : '';
        const validMeCid = compRes.items.some((c) => c.id === meRes.user.companyId) ? meRes.user.companyId : '';
        const effectiveCid = validOverride || validMeCid || compRes.items[0]?.id || meRes.user.companyId;
        setActiveCompanyId(effectiveCid);
        setActiveCompanyHeader(effectiveCid || null);

        const targetPath = requestedPathOverride ?? readBrowserPathname();
        await verifyAndCommitPath(targetPath, meRes.user.role, true);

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
    },
    [verifyAndCommitPath],
  );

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

  async function handleEnterDirectWorkspace(
    role: 'SuperAdmin' | 'Manager' | 'ProjectAdmin' | 'ProjectManager' | 'Employee' = 'SuperAdmin',
  ) {
    const directUser = await api.enterDirectWorkspace(role);
    setActiveCompanyHeader(directUser.companyId);
    const defaultHome = directUser.role === 'Employee' ? '/attendance/my' : '/attendance/dashboard';
    await loadWorkspaceData(directUser.companyId, defaultHome);
  }

  async function handleSelectCompany(companyId: string) {
    setActiveCompanyId(companyId);
    setActiveCompanyHeader(companyId);
    await loadWorkspaceData(companyId, activePath);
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
    setRouteError(null);
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
      window.history.replaceState(null, '', '/');
    }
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

  const browserPath = readBrowserPathname();
  if (browserPath.startsWith('/qr/asset/')) {
    const qrToken = decodeURIComponent(browserPath.slice('/qr/asset/'.length).split('/')[0] || '');
    return (
      <PublicAssetQrPage
        token={qrToken}
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
        isAuthenticated={Boolean(user)}
        onGoSignIn={() => {
          window.history.pushState(null, '', '/');
          setActivePath('/');
        }}
      />
    );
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

  const t = translations[lang];
  const fallbackHome = user.role === 'Employee' ? '/attendance/my' : '/attendance/dashboard';

  return (
    <>
      <Layout
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
        themeMode={themeMode}
        onChangeTheme={handleChangeTheme}
        user={user}
        menu={menu}
        menuGroups={menuGroups}
        hideSoonBadges={hideSoonBadges}
        activePath={activePath}
        onNavigate={navigate}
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
        {routeError ? (
          <Card title={routeError.status === 404 ? t.moduleUnavailableTitle : t.accessDeniedTitle}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, color: 'var(--color-text-secondary)', fontSize: 13 }}>
                {routeError.message || (routeError.status === 404 ? t.moduleUnavailableBody : t.accessDeniedBody)}
              </p>
              <div>
                <Button size="sm" variant="secondary" onClick={() => navigate(fallbackHome)}>
                  {user.role === 'Employee'
                    ? lang === 'ar'
                      ? 'الانتقال إلى حضوري'
                      : 'Go to My Attendance'
                    : lang === 'ar'
                      ? 'العودة إلى لوحة الحضور'
                      : 'Go to Attendance Dashboard'}
                </Button>
              </div>
            </div>
          </Card>
        ) : (
          renderRegisteredPage(
            activePath,
            {
              lang,
              user,
              company: activeCompany,
              companies,
              activeCompanyId,
              modules,
              menu,
              workSites,
              employees,
              attendance,
              auditLogs,
              auditHasMore: Boolean(auditNextCursor),
              loadingData,
              initialWorkSitesTab,
              onNavigate: navigate,
              onRefresh: (cid) => void loadWorkspaceData(cid || activeCompanyId, activePath),
              onSearchEmployees: (q) => void handleSearchEmployees(q),
              onLoadMoreAudit: () => void handleLoadMoreAudit(),
              onOpenEmployeeInfo: (emp) => setActiveEmployeeInfo(emp),
              onOpenPhoto: () =>
                setPhotoModalTarget({
                  userId: 'me',
                  name: user.fullName,
                  currentPhotoUrl: user.processedPhotoUrl,
                }),
              onOpenSecurity: () => setSecurityOpen(true),
            },
            authorizedEntry,
          )
        )}
      </Layout>

      {activeEmployeeInfo && (
        <EmployeeInformationPage
          employee={activeEmployeeInfo}
          user={user}
          lang={lang}
          onClose={() => setActiveEmployeeInfo(null)}
          onApprove={async (id, comment) => {
            await api.approveEmployeePhoto(id, 'approve', comment);
            setActiveEmployeeInfo(null);
            void loadWorkspaceData(activeCompanyId, activePath);
          }}
          onReject={async (id, comment) => {
            await api.approveEmployeePhoto(id, 'reject', comment);
            setActiveEmployeeInfo(null);
            void loadWorkspaceData(activeCompanyId, activePath);
          }}
          onUpdateEmployee={async (id, patch) => {
            await api.updateEmployee(id, patch);
            void loadWorkspaceData(activeCompanyId, activePath);
          }}
        />
      )}

      <ForcePasswordChangeModal
        lang={lang}
        open={Boolean(user.mustChangePassword)}
        onChanged={() => void loadWorkspaceData(activeCompanyId, activePath)}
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
        onCompleted={() => void loadWorkspaceData(activeCompanyId, activePath)}
      />
    </>
  );
}
