import { useCallback, useEffect, useState } from 'react';
import { Bell, Calendar, CheckCircle2, Clock, FileCheck2, FileText, LogOut, MapPin, User } from 'lucide-react';
import { MobileApiClient, MobileClientError } from '../client';
import { MOBILE_STRINGS } from '../strings';
import type { MobileThemeTokens } from '../tokens';
import type { MobileHomeDTO, MobileLang, MobileMeDTO, MobileRouteName, MobileSessionState } from '../types';

interface Props {
  client: MobileApiClient;
  session: MobileSessionState;
  tokens: MobileThemeTokens;
  lang: MobileLang;
  onNavigate: (route: MobileRouteName) => void;
  onLogout: () => void;
}

export function HomeScreen({ client, session, tokens, lang, onNavigate, onLogout }: Props) {
  const s = MOBILE_STRINGS[lang];
  const [me, setMe] = useState<MobileMeDTO | null>(null);
  const [home, setHome] = useState<MobileHomeDTO | null>(null);
  const [unread, setUnread] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [meRes, homeRes, notifRes] = await Promise.all([
        client.me(),
        client.home(),
        client.notifications().catch(() => ({ items: [], unreadCount: 0 })),
      ]);
      setMe(meRes);
      setHome(homeRes);
      setUnread(notifRes.unreadCount || 0);
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Unable to load mobile home');
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const quickTiles: Array<{ route: MobileRouteName; label: string; icon: typeof Clock }> = [
    { route: 'punch', label: s.punch, icon: MapPin },
    { route: 'attendance', label: s.attendance, icon: Clock },
    { route: 'history', label: s.history, icon: Calendar },
    { route: 'documents', label: s.documents, icon: FileText },
    { route: 'profile', label: s.profile, icon: User },
    { route: 'appeals', label: s.appeals, icon: FileCheck2 },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14 }}>
      <div
        style={{
          background: tokens.surface,
          border: `1px solid ${tokens.border}`,
          borderRadius: tokens.radiusCard,
          padding: 14,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: tokens.fontSizeBase + 1, fontWeight: 700, color: tokens.text }}>
            {lang === 'ar' && me?.nameAr ? me.nameAr : me?.nameEn || session.user.fullName}
          </div>
          <div style={{ fontSize: 12, color: tokens.textMuted, marginTop: 2 }}>
            {(me?.employeeCode || session.user.employeeCode || 'EMP')} · {me?.designation || session.user.role}
            {me?.site ? ` · ${lang === 'ar' && me.site.nameAr ? me.site.nameAr : me.site.name}` : ''}
          </div>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('notifications')}
          aria-label={s.notifications}
          style={{
            position: 'relative',
            minWidth: 40,
            minHeight: 40,
            borderRadius: 999,
            border: `1px solid ${tokens.border}`,
            background: tokens.bg,
            color: tokens.text,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <Bell size={18} />
          {unread > 0 && (
            <span
              style={{
                position: 'absolute',
                top: -4,
                right: -4,
                minWidth: 18,
                height: 18,
                borderRadius: 999,
                background: tokens.danger,
                color: '#fff',
                fontSize: 11,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '0 4px',
              }}
            >
              {unread}
            </span>
          )}
        </button>
      </div>

      {error && (
        <div
          style={{
            fontSize: 12,
            color: tokens.danger,
            border: `1px solid ${tokens.danger}`,
            borderRadius: 10,
            padding: '8px 10px',
            background: tokens.surface,
          }}
        >
          {error}
        </div>
      )}

      {home && (
        <div
          style={{
            background: tokens.surface,
            border: `1px solid ${tokens.border}`,
            borderRadius: tokens.radiusCard,
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <div style={{ fontSize: 12, color: tokens.textMuted }}>{s.shift}</div>
              <div style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: tokens.text }}>
                {home.scheduledCheckIn12h} — {home.scheduledCheckOut12h}
              </div>
            </div>
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: home.checkedIn ? tokens.success : tokens.warning,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <CheckCircle2 size={14} />
              {home.status}
            </span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: tokens.textMuted }}>
            <span>
              {s.workedToday}: <strong style={{ color: tokens.text }}>{home.workedMinutes} {s.minutesUnit}</strong>
            </span>
            {home.lateMinutes > 0 && (
              <span style={{ color: tokens.warning }}>
                {s.lateBy}: {home.lateMinutes} {s.minutesUnit}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => onNavigate('punch')}
            style={{
              minHeight: tokens.controlHeight,
              borderRadius: tokens.radiusButton,
              border: 'none',
              background: tokens.primary,
              color: tokens.primaryText,
              fontWeight: 600,
              fontSize: tokens.fontSizeBase,
              cursor: 'pointer',
            }}
          >
            {home.checkedIn ? s.checkOut : s.checkIn}
          </button>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
        {quickTiles.map((tile) => {
          const Icon = tile.icon;
          return (
            <button
              key={tile.route}
              type="button"
              onClick={() => onNavigate(tile.route)}
              style={{
                minHeight: 68,
                padding: 12,
                borderRadius: tokens.radiusCard,
                border: `1px solid ${tokens.border}`,
                background: tokens.surface,
                color: tokens.text,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 6,
                cursor: 'pointer',
                textAlign: 'start',
              }}
            >
              <Icon size={18} color={tokens.primary} />
              <span style={{ fontSize: 13, fontWeight: 600 }}>{tile.label}</span>
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={onLogout}
        style={{
          minHeight: tokens.controlHeight,
          borderRadius: tokens.radiusButton,
          border: `1px solid ${tokens.border}`,
          background: tokens.surface,
          color: tokens.danger,
          fontWeight: 600,
          fontSize: 13,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          cursor: 'pointer',
        }}
      >
        <LogOut size={15} />
        {s.signOut}
      </button>
    </div>
  );
}
