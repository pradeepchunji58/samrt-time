import { useCallback, useEffect, useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { MobileApiClient, MobileClientError } from '../client';
import { MOBILE_STRINGS } from '../strings';
import type { MobileThemeTokens } from '../tokens';
import type { MobileLang, MobileNotificationsDTO } from '../types';

interface Props {
  client: MobileApiClient;
  tokens: MobileThemeTokens;
  lang: MobileLang;
}

export function NotificationsScreen({ client, tokens, lang }: Props) {
  const s = MOBILE_STRINGS[lang];
  const [data, setData] = useState<MobileNotificationsDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await client.notifications();
      setData(res);
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Unable to load notifications');
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  async function markAll() {
    setError(null);
    try {
      await client.markNotificationsRead(true);
      await load();
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Failed to mark notifications read');
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: 12, color: tokens.textMuted }}>
          {lang === 'ar' ? `غير مقروء: ${data?.unreadCount ?? 0}` : `Unread: ${data?.unreadCount ?? 0}`}
        </span>
        <button
          type="button"
          onClick={() => void markAll()}
          style={{
            minHeight: 34,
            padding: '0 10px',
            borderRadius: 8,
            border: `1px solid ${tokens.border}`,
            background: tokens.surface,
            color: tokens.primary,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <CheckCheck size={14} />
          {s.markAllRead}
        </button>
      </div>

      {error && (
        <div style={{ fontSize: 12, color: tokens.danger, border: `1px solid ${tokens.danger}`, borderRadius: 10, padding: '8px 10px' }}>
          {error}
        </div>
      )}

      {(data?.items ?? []).length === 0 ? (
        <div style={{ fontSize: 12, color: tokens.textMuted }}>{s.noRecords}</div>
      ) : (
        (data?.items ?? []).map((item) => (
          <div
            key={item.id}
            style={{
              background: tokens.surface,
              border: `1px solid ${item.read ? tokens.border : tokens.primary}`,
              borderRadius: 12,
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13, color: tokens.text }}>
                <Bell size={13} color={item.read ? tokens.textMuted : tokens.primary} />
                {lang === 'ar' ? item.titleAr : item.title}
              </span>
              {!item.read && (
                <span style={{ width: 8, height: 8, borderRadius: 999, background: tokens.primary }} />
              )}
            </div>
            <div style={{ fontSize: 12, color: tokens.textMuted }}>
              {lang === 'ar' ? item.bodyAr : item.body}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
