import { useCallback, useEffect, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { api, clearAuthMemory, isDirectWorkspace, setActiveCompanyHeader, tryRestoreSession, type ApiError } from './api/client';
import { ForcePasswordChangeModal } from './components/ForcePasswordChangeModal';
import { Layout } from './components/Layout';
import { SessionDevicesModal } from './components/SessionDevicesModal';
import { PhotoPipelineModal } from './components/PhotoPipelineModal';
import { Button } from './components/ui/Button';
import { Card } from './components/ui/Card';
import { setCurrentTableUserKey } from './components/ui/tableUtils';
import { translations, type Lang } from './i18n/translations';
import { SetupOrLoginPage } from './pages/SetupOrLoginPage';
import { MobileDownloadPage } from './pages/MobileDownloadPage';
import { PublicAssetQrPage } from './pages/assets/PublicAssetQrPage';
import { renderRegisteredPage, resolveClientLegacyRoute } from './routes/pageRegistry';
import type {
  AttendanceRecord,
  AuditEntry,
  Company,
  EmployeeDTO,
  MaintenanceStatusDTO,
  MenuEntry,
  MenuGroupDTO,
  ModuleDescriptor,
  Principal,
  ThemeMode,
  WorkSite,
} from './types/api';
import {
  apiUrl,
  appPath,
  getApiServerDisplayOrigin,
  getBasePath,
  getBuildMode,
  getStaticDomainMismatchWarning,
  stripAppBasePath,
} from './config/runtime';
import {
  applyThemeMode,
  getStoredThemeMode,
  isValidThemeMode,
  setStoredThemeMode,
  subscribeSystemTheme,
} from './utils/theme';

function readBrowserPathname(): string {
  if (typeof window === 'undefined') return '/';
  return stripAppBasePath(window.location.pathname || '/');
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
  const [maintenance, setMaintenance] = useState<MaintenanceStatusDTO | null>(null);
  const [serverUnreachable, setServerUnreachable] = useState<{ attemptedUrl: string; message: string } | null>(null);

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
        const browserTarget = appPath(res.canonicalPath);
        if (typeof window !== 'undefined' && window.location.pathname !== browserTarget) {
          if (replaceHistory || cleanRaw === '/' || res.redirectedFrom) {
            window.history.replaceState(null, '', browserTarget);
          } else {
            window.history.pushState(null, '', browserTarget);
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
        const fallbackBrowserTarget = appPath(fallbackCanonical);
        if (typeof window !== 'undefined' && window.location.pathname !== fallbackBrowserTarget && !replaceHistory) {
          window.history.pushState(null, '', fallbackBrowserTarget);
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
        const meRes = await api.me();
        const isMaintActive = Boolean(meRes.maintenance?.active);
        setMaintenance(meRes.maintenance ?? null);

        const [modRes, compRes] = isMaintActive
          ? [await api.modules().catch(() => ({ items: [] as ModuleDescriptor[] })), { items: [] as Company[] }]
          : await Promise.all([
              api.modules().catch(() => ({ items: [] as ModuleDescriptor[] })),
              api.companies().catch(() => ({ items: [] as Company[] })),
            ]);

        setCurrentTableUserKey(meRes.user.userId);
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

        if (isMaintActive) {
          setWorkSites([]);
          setEmployees([]);
          setAttendance([]);
          setAuditLogs([]);
          setAuditNextCursor(undefined);
          if (meRes.user.role === 'SuperAdmin') {
            const rawTarget = (requestedPathOverride ?? readBrowserPathname()).split('?')[0].replace(/\/+$/, '') || '/';
            const maintTarget =
              rawTarget === '/system/updates' || rawTarget === '/settings/data-connections'
                ? rawTarget
                : '/system/updates';
            await verifyAndCommitPath(maintTarget, meRes.user.role, true);
          } else {
            setRouteError(null);
            setAuthorizedEntry(undefined);
          }
          return;
        }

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

  const runInit = useCallback(async () => {
    setBooting(true);
    setServerUnreachable(null);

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

    try {
      let status: Awaited<ReturnType<typeof api.setupStatus>> | null = null;
      try {
        status = await api.setupStatus();
      } catch (err) {
        const apiErr = err as ApiError;
        if (apiErr?.isNetworkError) {
          setServerUnreachable({
            attemptedUrl: apiErr.attemptedUrl || apiUrl('/setup/status'),
            message: apiErr.message || 'Server could not be reached.',
          });
          return;
        }
      }

      if (status) {
        setNeedsBootstrap(status.needsSetup);
        setMaintenance(status.maintenance ?? null);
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
    } catch (err) {
      const apiErr = err as ApiError;
      clearAuthMemory();
      setActiveCompanyHeader(null);
      if (apiErr?.isNetworkError) {
        setServerUnreachable({
          attemptedUrl: apiErr.attemptedUrl || apiUrl('/auth/bootstrap-status'),
          message: apiErr.message || 'Server could not be reached.',
        });
      }
    } finally {
      setBooting(false);
    }
  }, [loadWorkspaceData]);

  useEffect(() => {
    void runInit();
  }, [runInit]);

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
    setCurrentTableUserKey(null);
    setActiveCompanyHeader(null);
    setUser(null);
    setSecurityOpen(false);
    setPhotoModalTarget(null);
    setRouteError(null);
    const rootBrowserPath = appPath('/');
    if (typeof window !== 'undefined' && window.location.pathname !== rootBrowserPath) {
      window.history.replaceState(null, '', rootBrowserPath);
    }
    setActivePath('/');
    const status = await api.setupStatus().catch(() => null);
    if (status) {
      setNeedsBootstrap(status.needsSetup);
      setMaintenance(status.maintenance ?? null);
    }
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

  if (serverUnreachable) {
    const isAr = lang === 'ar';
    const domainCmp = getStaticDomainMismatchWarning();
    const buildMode = getBuildMode();
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          backgroundColor: 'var(--color-canvas)',
        }}
        data-testid="server-unreachable-screen"
      >
        <div style={{ width: '100%', maxWidth: 540 }}>
          <Card
            title={isAr ? 'تعذر الاتصال بالخادم' : 'Cannot Reach Backend Server'}
            subtitle={
              isAr
                ? 'لم يستجب خادم واجهة برمجة التطبيقات على العنوان المُعد.'
                : 'The application API server could not be reached at the configured address.'
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13 }}>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--color-danger-border)',
                  backgroundColor: 'var(--color-danger-soft)',
                  color: 'var(--color-danger)',
                }}
              >
                <div>
                  <strong>{isAr ? 'العنوان الذي تمت محاولة الاتصال به:' : 'Address attempted:'}</strong>
                </div>
                <div
                  style={{ fontFamily: 'var(--font-mono)', wordBreak: 'break-all', marginTop: 4 }}
                  data-testid="unreachable-attempted-url"
                >
                  {serverUnreachable.attemptedUrl}
                </div>
              </div>

              <div style={{ color: 'var(--color-text-secondary)' }}>
                <div>
                  <strong>{isAr ? 'وضع التشغيل:' : 'Mode:'}</strong>{' '}
                  <span style={{ fontFamily: 'var(--font-mono)' }}>{buildMode}</span> ·{' '}
                  <strong>BASE_PATH:</strong>{' '}
                  <span style={{ fontFamily: 'var(--font-mono)' }}>{getBasePath()}</span> ·{' '}
                  <strong>API:</strong>{' '}
                  <span style={{ fontFamily: 'var(--font-mono)' }}>{getApiServerDisplayOrigin()}</span>
                </div>
                {buildMode === 'static' && (
                  <p style={{ margin: '8px 0 0' }}>
                    {isAr
                      ? 'في الحزمة الثابتة يمكنك تغيير عنوان الخادم بتعديل API_BASE_URL داخل ملف config.json في مجلد الموقع دون إعادة البناء.'
                      : 'In static hosting, update API_BASE_URL inside config.json in your web folder (no rebuild needed) and verify CORS ALLOWED_ORIGINS on the API server.'}
                  </p>
                )}
              </div>

              {domainCmp.comparable && !domainCmp.sameMainDomain && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--color-warning-border)',
                    backgroundColor: 'var(--color-warning-soft)',
                    color: 'var(--color-warning)',
                  }}
                >
                  <strong>{isAr ? 'تنبيه اختلاف النطاق الرئيسي:' : 'Domain mismatch notice:'}</strong>{' '}
                  {isAr
                    ? `نطاق الموقع (${domainCmp.domainA}) ونطاق الخادم (${domainCmp.domainB}) لا يشتركان في نفس النطاق الرئيسي.`
                    : `This site (${domainCmp.domainA}) and API_BASE_URL (${domainCmp.domainB}) do not share the same main domain, which can block cookies or CORS.`}
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button size="sm" onClick={() => void runInit()}>
                  {isAr ? 'إعادة المحاولة' : 'Retry Connection'}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}>
                  {translations[lang].languageLabel}
                </Button>
              </div>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  const browserPath = readBrowserPathname();
  const normalizedBrowserPath = browserPath.replace(/\/+$/, '') || '/';
  if (normalizedBrowserPath === '/download') {
    return (
      <MobileDownloadPage
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
        themeMode={themeMode}
        onChangeTheme={handleChangeTheme}
        isAuthenticated={Boolean(user)}
        onGoSignIn={() => {
          const target = user ? (user.role === 'Employee' ? '/attendance/my' : '/attendance/dashboard') : '/';
          window.history.pushState(null, '', appPath(target));
          setActivePath(target);
        }}
      />
    );
  }
  if (browserPath.startsWith('/qr/asset/') || browserPath.startsWith('/a/')) {
    const prefixUsed = browserPath.startsWith('/qr/asset/') ? '/qr/asset/' : '/a/';
    const qrToken = decodeURIComponent(browserPath.slice(prefixUsed.length).split('/')[0] || '');
    return (
      <PublicAssetQrPage
        token={qrToken}
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
        isAuthenticated={Boolean(user)}
        onGoSignIn={() => {
          window.history.pushState(null, '', appPath('/'));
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
        maintenance={maintenance}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  if (maintenance?.active && user.role !== 'SuperAdmin') {
    const isAr = lang === 'ar';
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: 'var(--color-canvas)' }}>
        <div style={{ width: '100%', maxWidth: 480 }}>
          <Card
            title={isAr ? 'النظام في وضع الصيانة' : 'System Maintenance Mode'}
            subtitle={isAr ? 'تحديث قاعدة البيانات جارٍ حالياً.' : 'Database maintenance is currently in progress.'}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <p style={{ margin: 0, color: 'var(--color-text-secondary)', fontSize: 13 }}>
                {maintenance.message ||
                  (isAr
                    ? 'مساحة العمل متوقفة مؤقتاً بينما يكمل المسؤول ترحيل قاعدة البيانات. يرجى المحاولة بعد قليل أو تسجيل الدخول بحساب SuperAdmin.'
                    : 'The workspace is temporarily paused while an administrator completes database schema setup or migrations. Please check back shortly or sign in with a SuperAdmin account.')}
              </p>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button variant="secondary" size="sm" onClick={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}>
                  {translations[lang].languageLabel}
                </Button>
                <Button size="sm" onClick={() => void handleLogout()}>
                  {isAr ? 'تسجيل الخروج' : 'Sign out'}
                </Button>
              </div>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  const t = translations[lang];
  const fallbackHome = user.role === 'Employee' ? '/attendance/my' : '/attendance/dashboard';

  return (
    <MotionConfig reducedMotion="user">
      <Layout
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
        themeMode={themeMode}
        onChangeTheme={handleChangeTheme}
        user={user}
        menu={menu}
        menuGroups={menuGroups}
        hideSoonBadges={hideSoonBadges}
        maintenance={maintenance}
        activePath={activePath}
        onNavigate={navigate}
        companies={companies}
        activeCompanyId={activeCompanyId}
        onSelectCompany={handleSelectCompany}
        workSites={workSites}
        employees={employees}
        attendance={attendance}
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
              maintenance,
              onNavigate: navigate,
              onRefresh: (cid) => void loadWorkspaceData(cid || activeCompanyId, activePath),
              onSearchEmployees: (q) => void handleSearchEmployees(q),
              onLoadMoreAudit: () => void handleLoadMoreAudit(),
              onOpenEmployeeInfo: (emp) => navigate(`/teams/employees/${encodeURIComponent(emp.id)}`),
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
    </MotionConfig>
  );
}
