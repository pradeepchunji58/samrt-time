import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { getApiServerDisplayOrigin } from '../../config/runtime';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField, TextField } from '../../components/ui/Input';
import { Tabs } from '../../components/ui/Tabs';
import type { Lang } from '../../i18n/translations';
import {
  MobileApiClient,
  MobileAppReplica,
  resolveMobileDeepLink,
  type MobileApiCallLog,
  type MobileEmulatorLocation,
  type MobileLang,
  type MobilePlatform,
  type MobileRouteName,
  type MobileSessionState,
  type MobileTextScale,
  type MobileTheme,
} from '../../mobile-ui';
import type { Company, MobileEmulatorContextDTO, Principal } from '../../types/api';
import styles from './MobileEmulatorPage.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
}

export function MobileEmulatorPage({ lang, user, company }: Props) {
  const isAr = lang === 'ar';
  const hasPermission =
    user.permissions.includes('*') || user.permissions.includes('mobile_emulator:use');

  const [platform, setPlatform] = useState<MobilePlatform>('android');
  const [androidNavMode, setAndroidNavMode] = useState<'three-button' | 'gesture'>('three-button');

  // Server & Auth Panel
  const [baseUrl, setBaseUrl] = useState(() => getApiServerDisplayOrigin() || 'http://localhost:3000');
  const [companyCode, setCompanyCode] = useState(() => company?.code || company?.slug || 'DEMO');
  const [context, setContext] = useState<MobileEmulatorContextDTO | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [empIdInput, setEmpIdInput] = useState('');
  const [empPasswordInput, setEmpPasswordInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [session, setSession] = useState<MobileSessionState | null>(null);

  // Navigation & Deep Link
  const [route, setRoute] = useState<MobileRouteName>('login');
  const [deepLinkInput, setDeepLinkInput] = useState('smarttime://punch');

  // Device Settings
  const [mobileLang, setMobileLang] = useState<MobileLang>(lang === 'ar' ? 'ar' : 'en');
  const [mobileTheme, setMobileTheme] = useState<MobileTheme>('light');
  const [textScale, setTextScale] = useState<MobileTextScale>('normal');
  const [online, setOnline] = useState(true);
  const [locationPermissionGranted, setLocationPermissionGranted] = useState(true);

  // Test Location (never reads navigator.geolocation)
  const [selectedSiteId, setSelectedSiteId] = useState('');
  const [latInput, setLatInput] = useState('24.7136');
  const [lngInput, setLngInput] = useState('46.6753');
  const [accuracyInput, setAccuracyInput] = useState('12');
  const [mockedLocation, setMockedLocation] = useState(false);

  // API Inspector
  const [apiLogs, setApiLogs] = useState<MobileApiCallLog[]>([]);
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const [copiedCurl, setCopiedCurl] = useState(false);

  const appendApiLog = useCallback((entry: MobileApiCallLog) => {
    setApiLogs((prev) => [entry, ...prev].slice(0, 60));
    setSelectedLogId(entry.id);
  }, []);

  const loadContext = useCallback(
    async (codeOverride?: string) => {
      const targetCode = (codeOverride ?? companyCode).trim();
      setContextError(null);
      try {
        const res = await api.getMobileEmulatorContext(targetCode || undefined);
        setContext(res);
        if (res.sites.length > 0) {
          const first = res.sites[0];
          setSelectedSiteId(first.id);
          setLatInput(String(first.latitude));
          setLngInput(String(first.longitude));
        }
      } catch (err) {
        setContextError(err instanceof Error ? err.message : 'Unable to load emulator context');
      }
    },
    [companyCode],
  );

  useEffect(() => {
    if (!hasPermission) return;
    void loadContext(company?.code || company?.slug || 'DEMO');
  }, [hasPermission, company?.id, company?.code, company?.slug]);

  if (!hasPermission) {
    return (
      <Card title={isAr ? 'محاكي تطبيق الجوال' : 'Mobile Emulator'}>
        <div className={styles.feedbackErr}>
          {isAr
            ? 'ليس لديك صلاحية استخدام محاكي تطبيق الجوال (Use mobile emulator).'
            : 'Access denied: your role lacks the "Use mobile emulator" permission.'}
        </div>
      </Card>
    );
  }

  const selectedSite = context?.sites.find((s) => s.id === selectedSiteId) ?? context?.sites[0] ?? null;

  const testLocation: MobileEmulatorLocation = {
    latitude: Number(latInput) || 0,
    longitude: Number(lngInput) || 0,
    accuracy: Math.max(1, Number(accuracyInput) || 12),
    mockedLocation,
  };

  async function handleCredentialLogin() {
    setAuthError(null);
    if (!empIdInput.trim() || !empPasswordInput) {
      setAuthError(isAr ? 'أدخل الرقم الوظيفي وكلمة المرور.' : 'Enter employee ID and password.');
      return;
    }
    setAuthBusy(true);
    try {
      const client = new MobileApiClient({
        baseUrl,
        online,
        onLog: appendApiLog,
      });
      await client.getConfig(companyCode.trim()).catch(() => undefined);
      const res = await client.login({
        companyCode: companyCode.trim() || 'DEMO',
        employeeId: empIdInput.trim(),
        password: empPasswordInput,
        platform,
      });
      setSession(res);
      setRoute('home');
      setEmpPasswordInput('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleDemoLogin(userId: string) {
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res = await api.mobileEmulatorDemoLogin({
        companyCode: context?.company.code || companyCode.trim() || 'DEMO',
        userId,
        platform,
      });
      setSession({
        token: res.token,
        sessionId: res.sessionId,
        deviceId: res.deviceId,
        mustChangePassword: res.mustChangePassword,
        user: res.user,
        company: res.company,
      });
      setRoute('home');
      appendApiLog({
        id: `${Date.now()}-demo`,
        timestamp: new Date().toISOString(),
        method: 'POST',
        path: '/api/v1/mobile/emulator/demo-login',
        url: `${baseUrl.replace(/\/+$/, '')}/api/v1/mobile/emulator/demo-login`,
        status: 200,
        durationMs: 12,
        requestHeaders: { 'Content-Type': 'application/json' },
        requestBody: { companyCode: context?.company.code || 'DEMO', userId, platform },
        responseBody: { sessionId: res.sessionId, user: res.user, company: res.company },
        curl: `curl -X POST '${baseUrl.replace(/\/+$/, '')}/api/v1/mobile/emulator/demo-login' -H 'Content-Type: application/json' -d '${JSON.stringify({ companyCode: context?.company.code || 'DEMO', userId, platform })}'`,
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Demo login failed');
    } finally {
      setAuthBusy(false);
    }
  }

  function handleMoveInsideZone() {
    if (!selectedSite) return;
    setLatInput(String(selectedSite.latitude));
    setLngInput(String(selectedSite.longitude));
  }

  function handleMoveOutsideZone() {
    if (!selectedSite) return;
    const offsetMeters = Math.max(selectedSite.radiusMeters || 200, 200) + 600;
    const deltaLat = offsetMeters / 111320;
    setLatInput((selectedSite.latitude + deltaLat).toFixed(6));
    setLngInput((selectedSite.longitude + deltaLat).toFixed(6));
  }

  function handleApplyDeepLink() {
    const target = resolveMobileDeepLink(deepLinkInput);
    if (!target) {
      setAuthError(isAr ? 'رابط التطبيق غير معروف.' : `Unrecognized app link "${deepLinkInput}"`);
      return;
    }
    setAuthError(null);
    setRoute(target);
  }

  function handleResetSession() {
    setSession(null);
    setRoute('login');
    setApiLogs([]);
    setSelectedLogId(null);
    setAuthError(null);
  }

  const selectedLog = apiLogs.find((l) => l.id === selectedLogId) ?? apiLogs[0] ?? null;

  async function handleCopyCurl() {
    if (!selectedLog) return;
    try {
      await navigator.clipboard.writeText(selectedLog.curl);
      setCopiedCurl(true);
      setTimeout(() => setCopiedCurl(false), 1800);
    } catch {
      // Fallback ignored if clipboard unavailable
    }
  }

  const screenButtons: Array<{ route: MobileRouteName; label: string }> = [
    { route: 'home', label: isAr ? 'الرئيسية' : 'Home' },
    { route: 'attendance', label: isAr ? 'حضوري' : 'My Attendance' },
    { route: 'punch', label: isAr ? 'حضور / انصراف' : 'Check-in / Check-out' },
    { route: 'history', label: isAr ? 'سجل الحضور' : 'My Attendance History' },
    { route: 'documents', label: isAr ? 'مستنداتي' : 'My Documents' },
    { route: 'profile', label: isAr ? 'تحديث الملف' : 'Profile Update' },
    { route: 'appeals', label: isAr ? 'الاستئنافات' : 'Appeals' },
    { route: 'notifications', label: isAr ? 'التنبيهات' : 'Notifications' },
  ];

  return (
    <div className={styles.pageStack}>
      <div className={styles.noticeBanner}>
        {isAr
          ? 'هذا المحاكي عبارة عن نسخة React من شاشات تطبيق الموظف (Tasks M2 و C4 و C5 و C6) لاختبار المنطق وواجهات API مباشرة مع الخادم الفعلي — وهو لا يشغّل شيفرة Flutter.'
          : 'This Mobile Emulator is a React replica of the employee mobile app screens (Tasks M2, C4, C5, and C6) wired to the real mobile API for logic and integration testing. It cannot run Flutter code.'}
      </div>

      <div className={styles.topBar}>
        <Tabs<MobilePlatform>
          value={platform}
          onChange={setPlatform}
          options={[
            { value: 'android', label: 'Android' },
            { value: 'ios', label: 'iOS' },
          ]}
        />
        <div className={styles.stageCaption}>
          {session
            ? `${isAr ? 'مسجل الدخول:' : 'Signed in as'} ${session.user.fullName} (${session.user.employeeCode || session.user.role})`
            : isAr
              ? 'غير مسجل الدخول في المحاكي'
              : 'Not signed in on emulator'}
          {' · '}
          {context?.company.allowEmulatorPunches
            ? isAr
              ? 'بصمات المحاكي مشمولة في التقارير (allowEmulatorPunches=true)'
              : 'Emulator punches included in reports (allowEmulatorPunches=true)'
            : isAr
              ? 'بصمات المحاكي مستبعدة من التقارير والرواتب (اختبار فقط)'
              : 'Emulator punches tagged "Emulator (test)" & excluded from reports/payroll'}
        </div>
      </div>

      <div className={styles.workspaceGrid}>
        {/* Generic Phone Frame Stage */}
        <div className={styles.phoneStage}>
          <MobileAppReplica
            platform={platform}
            baseUrl={baseUrl}
            companyCode={companyCode}
            route={route}
            onRouteChange={setRoute}
            session={session}
            onSessionChange={setSession}
            lang={mobileLang}
            theme={mobileTheme}
            textScale={textScale}
            online={online}
            locationPermissionGranted={locationPermissionGranted}
            testLocation={testLocation}
            androidNavMode={androidNavMode}
            onApiCall={appendApiLog}
          />
          <div className={styles.stageCaption}>
            {platform === 'android'
              ? 'Generic Android frame · Material 3 · Roboto · Back button active'
              : 'Generic iOS frame · Cupertino · System font · Swipe-back edge active'}
          </div>
        </div>

        {/* Test Panel */}
        <div className={styles.testPanel}>
          {/* 1. Server & Login */}
          <div className={styles.panelSection}>
            <h3 className={styles.panelHeading}>{isAr ? '١. الخادم وتسجيل الدخول' : '1. Server & Authentication'}</h3>
            <div className={styles.twoCol}>
              <TextField
                id="emu-base-url"
                label={isAr ? 'رابط الخادم (API Base URL)' : 'API Base URL'}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
              />
              <div className={styles.deepLinkRow}>
                <div className={styles.deepLinkField}>
                  <TextField
                    id="emu-company-code"
                    label={isAr ? 'رمز الشركة' : 'Company Code'}
                    value={companyCode}
                    onChange={(e) => setCompanyCode(e.target.value.toUpperCase())}
                  />
                </div>
                <Button type="button" variant="secondary" onClick={() => void loadContext()}>
                  {isAr ? 'تحديث' : 'Load'}
                </Button>
              </div>
            </div>

            {contextError && <div className={styles.feedbackErr}>{contextError}</div>}

            <div className={styles.twoCol}>
              <TextField
                id="emu-emp-id"
                label={isAr ? 'الرقم الوظيفي' : 'Employee ID / Email'}
                value={empIdInput}
                onChange={(e) => setEmpIdInput(e.target.value)}
                placeholder="EMP-002"
              />
              <TextField
                id="emu-emp-pwd"
                type="password"
                label={isAr ? 'كلمة المرور' : 'Password'}
                value={empPasswordInput}
                onChange={(e) => setEmpPasswordInput(e.target.value)}
              />
            </div>

            <div className={styles.btnRow}>
              <Button type="button" disabled={authBusy} onClick={() => void handleCredentialLogin()}>
                {isAr ? 'تسجيل الدخول عبر Mobile API' : 'Log in via Mobile API'}
              </Button>
              {session && (
                <Button type="button" variant="secondary" onClick={handleResetSession}>
                  {isAr ? 'تسجيل الخروج من المحاكي' : 'Sign out emulator'}
                </Button>
              )}
            </div>

            {context?.company.isDemo && context.demoAccounts.length > 0 && (
              <div>
                <div className={styles.demoMeta} style={{ marginBottom: 6 }}>
                  {isAr ? 'تسجيل سريع بحسابات شركة DEMO:' : 'Log in as (DEMO accounts):'}
                </div>
                <div className={styles.demoList}>
                  {context.demoAccounts.map((acc) => (
                    <button
                      key={acc.userId}
                      type="button"
                      className={styles.demoBtn}
                      disabled={authBusy}
                      onClick={() => void handleDemoLogin(acc.userId)}
                    >
                      <span className={styles.demoName}>{acc.fullName}</span>
                      <span className={styles.demoMeta}>
                        {acc.employeeCode} · {acc.role}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {authError && <div className={styles.feedbackErr}>{authError}</div>}
          </div>

          {/* 2. Screen Menu & Deep Links */}
          <div className={styles.panelSection}>
            <h3 className={styles.panelHeading}>{isAr ? '٢. قائمة الشاشات والروابط العميقة' : '2. Screen Menu & App Links'}</h3>
            <div className={styles.screenGrid}>
              {screenButtons.map((btn) => (
                <Button
                  key={btn.route}
                  type="button"
                  size="sm"
                  variant={route === btn.route ? 'primary' : 'secondary'}
                  disabled={!session}
                  onClick={() => setRoute(btn.route)}
                >
                  {btn.label}
                </Button>
              ))}
            </div>
            <div className={styles.deepLinkRow}>
              <div className={styles.deepLinkField}>
                <TextField
                  id="emu-deep-link"
                  label={isAr ? 'رابط مباشر (App Link)' : 'Open App Link Directly'}
                  value={deepLinkInput}
                  onChange={(e) => setDeepLinkInput(e.target.value)}
                  placeholder="smarttime://appeals"
                />
              </div>
              <Button type="button" variant="secondary" onClick={handleApplyDeepLink}>
                {isAr ? 'فتح' : 'Open'}
              </Button>
            </div>
          </div>

          {/* 3. Device Settings */}
          <div className={styles.panelSection}>
            <h3 className={styles.panelHeading}>{isAr ? '٣. إعدادات الجهاز' : '3. Device Settings'}</h3>
            <div className={styles.threeCol}>
              <SelectField
                id="emu-lang"
                label={isAr ? 'اللغة والاتجاه' : 'Language / RTL'}
                value={mobileLang}
                onChange={(e) => setMobileLang(e.target.value as MobileLang)}
              >
                <option value="en">English (LTR)</option>
                <option value="ar">العربية (RTL)</option>
              </SelectField>
              <SelectField
                id="emu-theme"
                label={isAr ? 'المظهر' : 'Appearance'}
                value={mobileTheme}
                onChange={(e) => setMobileTheme(e.target.value as MobileTheme)}
              >
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </SelectField>
              <SelectField
                id="emu-text-scale"
                label={isAr ? 'حجم النص' : 'Text Size'}
                value={textScale}
                onChange={(e) => setTextScale(e.target.value as MobileTextScale)}
              >
                <option value="small">Small</option>
                <option value="normal">Normal</option>
                <option value="large">Large</option>
              </SelectField>
            </div>
            <div className={styles.btnRow}>
              <label className={styles.checkboxRow}>
                <input
                  id="emu-online"
                  type="checkbox"
                  checked={online}
                  onChange={(e) => setOnline(e.target.checked)}
                />
                <span>{isAr ? 'متصل بالإنترنت (Online)' : 'Online'}</span>
              </label>
              <label className={styles.checkboxRow}>
                <input
                  id="emu-loc-perm"
                  type="checkbox"
                  checked={locationPermissionGranted}
                  onChange={(e) => setLocationPermissionGranted(e.target.checked)}
                />
                <span>{isAr ? 'إذن الموقع ممنوح' : 'Location permission granted'}</span>
              </label>
              {platform === 'android' && (
                <label className={styles.checkboxRow}>
                  <input
                    id="emu-android-gesture"
                    type="checkbox"
                    checked={androidNavMode === 'gesture'}
                    onChange={(e) => setAndroidNavMode(e.target.checked ? 'gesture' : 'three-button')}
                  />
                  <span>{isAr ? 'شريط إيماءات Android' : 'Android gesture nav'}</span>
                </label>
              )}
            </div>
          </div>

          {/* 4. Test Location (no browser GPS) */}
          <div className={styles.panelSection}>
            <h3 className={styles.panelHeading}>
              {isAr ? '٤. موقع الاختبار (لا يقرأ GPS المتصفح)' : '4. Test Location (Emulator Coordinates Only)'}
            </h3>
            {context && context.sites.length > 0 && (
              <SelectField
                id="emu-site-select"
                label={isAr ? 'مشروع / موقع النطاق الجغرافي' : 'Project Geofence Zone'}
                value={selectedSite?.id || ''}
                onChange={(e) => {
                  const nextSite = context.sites.find((s) => s.id === e.target.value);
                  setSelectedSiteId(e.target.value);
                  if (nextSite) {
                    setLatInput(String(nextSite.latitude));
                    setLngInput(String(nextSite.longitude));
                  }
                }}
              >
                {context.sites.map((site) => (
                  <option key={site.id} value={site.id}>
                    {isAr ? site.nameAr : site.name} ({site.radiusMeters}m)
                  </option>
                ))}
              </SelectField>
            )}
            <div className={styles.threeCol}>
              <TextField
                id="emu-lat"
                label={isAr ? 'خط العرض (Lat)' : 'Latitude'}
                value={latInput}
                onChange={(e) => setLatInput(e.target.value)}
              />
              <TextField
                id="emu-lng"
                label={isAr ? 'خط الطول (Lng)' : 'Longitude'}
                value={lngInput}
                onChange={(e) => setLngInput(e.target.value)}
              />
              <TextField
                id="emu-acc"
                type="number"
                label={isAr ? 'الدقة (متر)' : 'Accuracy (m)'}
                value={accuracyInput}
                onChange={(e) => setAccuracyInput(e.target.value)}
              />
            </div>
            <div className={styles.btnRow}>
              <Button type="button" size="sm" variant="secondary" disabled={!selectedSite} onClick={handleMoveInsideZone}>
                {isAr ? 'الانتقال داخل النطاق' : 'Move inside zone'}
              </Button>
              <Button type="button" size="sm" variant="secondary" disabled={!selectedSite} onClick={handleMoveOutsideZone}>
                {isAr ? 'الانتقال خارج النطاق' : 'Move outside zone'}
              </Button>
              <label className={styles.checkboxRow}>
                <input
                  id="emu-mocked"
                  type="checkbox"
                  checked={mockedLocation}
                  onChange={(e) => setMockedLocation(e.target.checked)}
                />
                <span>{isAr ? 'موقع مزيّف (Mocked location)' : 'Mocked location'}</span>
              </label>
            </div>
          </div>

          {/* 5. API Inspector */}
          <div className={styles.panelSection}>
            <div className={styles.topBar}>
              <h3 className={styles.panelHeading}>
                {isAr ? '٥. مفتش واجهات API' : '5. API Inspector'} ({apiLogs.length})
              </h3>
              <div className={styles.btnRow}>
                {selectedLog && (
                  <Button type="button" size="sm" variant="secondary" onClick={() => void handleCopyCurl()}>
                    {copiedCurl ? (isAr ? 'تم النسخ' : 'Copied!') : (isAr ? 'نسخ كـ cURL' : 'Copy as cURL')}
                  </Button>
                )}
                <Button type="button" size="sm" variant="secondary" onClick={handleResetSession}>
                  {isAr ? 'مسح وإعادة ضبط الجلسة' : 'Clear & Reset session'}
                </Button>
              </div>
            </div>

            {apiLogs.length === 0 ? (
              <div className={styles.demoMeta}>
                {isAr
                  ? 'ستظهر هنا طلبات HTTP الفورية التي يرسلها المحاكي.'
                  : 'Live HTTP calls issued by the emulator will appear here.'}
              </div>
            ) : (
              <>
                <div className={styles.inspectorList}>
                  {apiLogs.map((log) => (
                    <button
                      key={log.id}
                      type="button"
                      onClick={() => setSelectedLogId(log.id)}
                      className={`${styles.inspectorItem} ${selectedLog?.id === log.id ? styles.inspectorActive : ''}`}
                    >
                      <span>
                        <strong>{log.method}</strong> {log.path}
                      </span>
                      <span>
                        <span className={log.status >= 200 && log.status < 300 ? styles.statusOk : styles.statusErr}>
                          {log.status || 'OFFLINE'}
                        </span>{' '}
                        · {log.durationMs}ms
                      </span>
                    </button>
                  ))}
                </div>

                {selectedLog && (
                  <div className={styles.twoCol}>
                    <div>
                      <div className={styles.demoMeta}>Request Body</div>
                      <pre className={styles.jsonPre}>{JSON.stringify(selectedLog.requestBody, null, 2)}</pre>
                    </div>
                    <div>
                      <div className={styles.demoMeta}>Response Body</div>
                      <pre className={styles.jsonPre}>{JSON.stringify(selectedLog.responseBody, null, 2)}</pre>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
