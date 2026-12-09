import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  BatteryFull,
  Calendar,
  ChevronLeft,
  Circle,
  Clock,
  FileText,
  Home,
  MapPin,
  Square,
  Triangle,
  User,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { MobileApiClient } from './client';
import { AppealsScreen } from './screens/AppealsScreen';
import { AttendanceScreen } from './screens/AttendanceScreen';
import { DocumentsScreen } from './screens/DocumentsScreen';
import { HistoryScreen } from './screens/HistoryScreen';
import { HomeScreen } from './screens/HomeScreen';
import { LoginScreen } from './screens/LoginScreen';
import { NotificationsScreen } from './screens/NotificationsScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { getRouteTitle, MOBILE_STRINGS } from './strings';
import { resolveMobileTokens } from './tokens';
import type {
  MobileApiCallLog,
  MobileEmulatorLocation,
  MobileLang,
  MobilePlatform,
  MobileRouteName,
  MobileSessionState,
  MobileTextScale,
  MobileTheme,
} from './types';

export interface MobileAppReplicaProps {
  platform: MobilePlatform;
  baseUrl: string;
  companyCode: string;
  route: MobileRouteName;
  onRouteChange: (route: MobileRouteName) => void;
  session: MobileSessionState | null;
  onSessionChange: (session: MobileSessionState | null) => void;
  lang: MobileLang;
  theme: MobileTheme;
  textScale: MobileTextScale;
  online: boolean;
  locationPermissionGranted: boolean;
  testLocation: MobileEmulatorLocation;
  androidNavMode?: 'gesture' | 'three-button';
  onApiCall?: (entry: MobileApiCallLog) => void;
}

export function resolveMobileDeepLink(rawLink: string): MobileRouteName | null {
  const clean = rawLink.trim().toLowerCase().replace(/^smarttime:\/\//, '').replace(/^\/+/, '');
  if (!clean) return null;
  if (clean.includes('login') || clean.includes('auth')) return 'login';
  if (clean.includes('home') || clean === '') return 'home';
  if (clean.includes('punch') || clean.includes('checkin') || clean.includes('check-in')) return 'punch';
  if (clean.includes('history') || clean.includes('calendar')) return 'history';
  if (clean.includes('attendance')) return 'attendance';
  if (clean.includes('document')) return 'documents';
  if (clean.includes('profile')) return 'profile';
  if (clean.includes('appeal')) return 'appeals';
  if (clean.includes('notification') || clean.includes('alert')) return 'notifications';
  return null;
}

export function MobileAppReplica({
  platform,
  baseUrl,
  companyCode,
  route,
  onRouteChange,
  session,
  onSessionChange,
  lang,
  theme,
  textScale,
  online,
  locationPermissionGranted,
  testLocation,
  androidNavMode = 'three-button',
  onApiCall,
}: MobileAppReplicaProps) {
  const [backStack, setBackStack] = useState<MobileRouteName[]>([]);
  const tokens = useMemo(() => resolveMobileTokens(platform, theme, textScale), [platform, theme, textScale]);
  const s = MOBILE_STRINGS[lang];
  const isIos = platform === 'ios';

  const client = useMemo(
    () =>
      new MobileApiClient({
        baseUrl,
        token: session?.token,
        online,
        onLog: onApiCall,
      }),
    [baseUrl, session?.token, online, onApiCall],
  );

  const activeRoute: MobileRouteName = !session ? 'login' : route === 'login' ? 'home' : route;
  const canGoBack = Boolean(session && activeRoute !== 'home' && backStack.length > 0);

  function navigateTo(next: MobileRouteName) {
    if (next === activeRoute) return;
    setBackStack((prev) => [...prev.slice(-8), activeRoute]);
    onRouteChange(next);
  }

  function handleBack() {
    if (!session) return;
    if (backStack.length > 0) {
      const prev = backStack[backStack.length - 1];
      setBackStack((stack) => stack.slice(0, -1));
      onRouteChange(prev === 'login' ? 'home' : prev);
      return;
    }
    if (activeRoute !== 'home') {
      onRouteChange('home');
    }
  }

  async function handleLogout() {
    await client.logout().catch(() => undefined);
    setBackStack([]);
    onSessionChange(null);
    onRouteChange('login');
  }

  const nowTime = new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());

  const bottomTabs: Array<{ route: MobileRouteName; label: string; icon: typeof Home }> = [
    { route: 'home', label: s.home, icon: Home },
    { route: 'punch', label: s.checkIn, icon: MapPin },
    { route: 'history', label: s.history, icon: Calendar },
    { route: 'documents', label: s.documents, icon: FileText },
    { route: 'profile', label: s.profile, icon: User },
  ];

  return (
    <div
      style={{
        width: 356,
        maxWidth: '100%',
        borderRadius: isIos ? 46 : 36,
        padding: 12,
        background: tokens.frameBezel,
        border: `2px solid ${theme === 'dark' ? '#3E4658' : '#1F2937'}`,
        fontFamily: tokens.fontFamily,
        fontSize: tokens.fontSizeBase,
        margin: '0 auto',
        userSelect: 'none',
      }}
    >
      <div
        dir={lang === 'ar' ? 'rtl' : 'ltr'}
        style={{
          background: tokens.bg,
          color: tokens.text,
          borderRadius: isIos ? 36 : 26,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          height: 670,
          position: 'relative',
          border: `1px solid ${tokens.border}`,
        }}
      >
        {/* Generic Device Status Bar (No Manufacturer Artwork / Logos) */}
        <div
          style={{
            height: isIos ? 38 : 32,
            padding: '0 16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 12,
            fontWeight: 600,
            background: tokens.surface,
            color: tokens.text,
            position: 'relative',
          }}
        >
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{nowTime}</span>

          {isIos ? (
            <div
              aria-hidden="true"
              style={{
                width: 96,
                height: 22,
                borderRadius: 999,
                background: '#090D16',
                position: 'absolute',
                left: '50%',
                transform: 'translateX(-50%)',
              }}
            />
          ) : (
            <div
              aria-hidden="true"
              style={{
                width: 14,
                height: 14,
                borderRadius: 999,
                background: '#090D16',
                border: '1px solid #334155',
              }}
            />
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {online ? <Wifi size={13} /> : <WifiOff size={13} color={tokens.danger} />}
            <BatteryFull size={15} />
          </div>
        </div>

        {/* Platform App Bar */}
        <div
          style={{
            minHeight: 46,
            padding: '0 12px',
            background: tokens.surface,
            borderBottom: `1px solid ${tokens.border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <div style={{ width: 64, display: 'flex', alignItems: 'center' }}>
            {session && activeRoute !== 'home' ? (
              <button
                type="button"
                onClick={handleBack}
                aria-label={s.back}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: tokens.primary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 2,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                  padding: '6px 2px',
                }}
              >
                {isIos ? <ChevronLeft size={18} /> : <ArrowLeft size={18} />}
                {isIos && <span>{s.back}</span>}
              </button>
            ) : null}
          </div>

          <div style={{ fontWeight: 700, fontSize: 14, color: tokens.text, textAlign: 'center' }}>
            {getRouteTitle(activeRoute, lang)}
          </div>

          <div style={{ width: 64, display: 'flex', justifyContent: 'flex-end' }}>
            {session ? (
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 600,
                  color: tokens.warning,
                  border: `1px solid ${tokens.warning}`,
                  borderRadius: 999,
                  padding: '2px 6px',
                }}
              >
                TEST
              </span>
            ) : (
              <Clock size={14} color={tokens.textMuted} />
            )}
          </div>
        </div>

        {!online && (
          <div
            style={{
              background: tokens.danger,
              color: '#fff',
              fontSize: 11,
              fontWeight: 600,
              padding: '5px 12px',
              textAlign: 'center',
            }}
          >
            {s.offlineBanner}
          </div>
        )}

        {/* Screen Content */}
        <div
          style={{ flex: 1, overflowY: 'auto', position: 'relative' }}
          onDoubleClick={isIos && canGoBack ? handleBack : undefined}
        >
          {isIos && session && activeRoute !== 'home' && (
            <button
              type="button"
              onClick={handleBack}
              title="Swipe back (tap edge)"
              aria-label="iOS swipe back"
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                insetInlineStart: 0,
                width: 12,
                background: 'transparent',
                border: 'none',
                cursor: 'w-resize',
                zIndex: 5,
              }}
            />
          )}

          {activeRoute === 'login' && (
            <LoginScreen
              client={client}
              platform={platform}
              tokens={tokens}
              lang={lang}
              initialCompanyCode={companyCode}
              onLoggedIn={(sess) => {
                setBackStack([]);
                onSessionChange(sess);
                onRouteChange('home');
              }}
            />
          )}
          {activeRoute === 'home' && session && (
            <HomeScreen
              client={client}
              session={session}
              tokens={tokens}
              lang={lang}
              onNavigate={navigateTo}
              onLogout={() => void handleLogout()}
            />
          )}
          {(activeRoute === 'attendance' || activeRoute === 'punch') && session && (
            <AttendanceScreen
              client={client}
              session={session}
              tokens={tokens}
              lang={lang}
              testLocation={testLocation}
              locationPermissionGranted={locationPermissionGranted}
              mode={activeRoute}
            />
          )}
          {activeRoute === 'history' && session && (
            <HistoryScreen client={client} tokens={tokens} lang={lang} />
          )}
          {activeRoute === 'documents' && session && (
            <DocumentsScreen
              client={client}
              baseUrl={baseUrl}
              token={session.token}
              tokens={tokens}
              lang={lang}
            />
          )}
          {activeRoute === 'profile' && session && (
            <ProfileScreen client={client} tokens={tokens} lang={lang} />
          )}
          {activeRoute === 'appeals' && session && (
            <AppealsScreen client={client} tokens={tokens} lang={lang} />
          )}
          {activeRoute === 'notifications' && session && (
            <NotificationsScreen client={client} tokens={tokens} lang={lang} />
          )}
        </div>

        {/* In-app Bottom Tab Bar */}
        {session && (
          <div
            style={{
              height: 54,
              background: tokens.surface,
              borderTop: `1px solid ${tokens.border}`,
              display: 'grid',
              gridTemplateColumns: `repeat(${bottomTabs.length}, minmax(0, 1fr))`,
            }}
          >
            {bottomTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeRoute === tab.route || (tab.route === 'punch' && activeRoute === 'attendance');
              return (
                <button
                  key={tab.route}
                  type="button"
                  onClick={() => navigateTo(tab.route)}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: isActive ? tokens.primary : tokens.textMuted,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 2,
                    fontSize: 10,
                    fontWeight: isActive ? 700 : 500,
                    cursor: 'pointer',
                  }}
                >
                  <Icon size={16} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
                    {tab.label}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Generic OS Navigation Bar (Android 3-button / Gesture vs iOS Home Indicator) */}
        {isIos ? (
          <div
            style={{
              height: 22,
              background: tokens.surface,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <button
              type="button"
              onClick={() => session && onRouteChange('home')}
              aria-label="Home indicator"
              style={{
                width: 112,
                height: 4,
                borderRadius: 999,
                border: 'none',
                background: tokens.textMuted,
                opacity: 0.6,
                cursor: 'pointer',
              }}
            />
          </div>
        ) : androidNavMode === 'three-button' ? (
          <div
            style={{
              height: 36,
              background: tokens.surface,
              borderTop: `1px solid ${tokens.border}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-around',
              color: tokens.textMuted,
            }}
          >
            <button
              type="button"
              onClick={handleBack}
              aria-label="Android Back"
              style={{
                border: 'none',
                background: 'transparent',
                color: tokens.textMuted,
                padding: '4px 12px',
                cursor: 'pointer',
              }}
            >
              <Triangle size={14} style={{ transform: 'rotate(-90deg)' }} />
            </button>
            <button
              type="button"
              onClick={() => session && onRouteChange('home')}
              aria-label="Android Home"
              style={{
                border: 'none',
                background: 'transparent',
                color: tokens.textMuted,
                padding: '4px 12px',
                cursor: 'pointer',
              }}
            >
              <Circle size={13} />
            </button>
            <button
              type="button"
              onClick={() => session && navigateTo('notifications')}
              aria-label="Android Overview"
              style={{
                border: 'none',
                background: 'transparent',
                color: tokens.textMuted,
                padding: '4px 12px',
                cursor: 'pointer',
              }}
            >
              <Square size={12} />
            </button>
          </div>
        ) : (
          <div
            style={{
              height: 22,
              background: tokens.surface,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <button
              type="button"
              onClick={handleBack}
              aria-label="Android gesture bar"
              style={{
                width: 96,
                height: 4,
                borderRadius: 999,
                border: 'none',
                background: tokens.textMuted,
                opacity: 0.55,
                cursor: 'pointer',
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
