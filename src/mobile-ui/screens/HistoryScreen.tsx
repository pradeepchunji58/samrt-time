import { useCallback, useEffect, useState } from 'react';
import { MobileApiClient, MobileClientError } from '../client';
import { MOBILE_STRINGS } from '../strings';
import type { MobileThemeTokens } from '../tokens';
import type { MobileCalendarDTO, MobileLang } from '../types';

interface Props {
  client: MobileApiClient;
  tokens: MobileThemeTokens;
  lang: MobileLang;
}

export function HistoryScreen({ client, tokens, lang }: Props) {
  const s = MOBILE_STRINGS[lang];
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [data, setData] = useState<MobileCalendarDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await client.calendar(month);
      setData(res);
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Unable to load attendance history');
    }
  }, [client, month]);

  useEffect(() => {
    void load();
  }, [load]);

  const pastOrCurrent = (data?.days ?? []).filter((d) => !d.isFuture).slice().reverse();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14 }}>
      <input
        type="month"
        value={month}
        onChange={(e) => setMonth(e.target.value)}
        style={{
          minHeight: tokens.controlHeight,
          borderRadius: tokens.radiusButton,
          border: `1px solid ${tokens.border}`,
          background: tokens.surface,
          color: tokens.text,
          padding: '0 10px',
          fontSize: tokens.fontSizeBase,
        }}
      />

      {error && (
        <div
          style={{
            fontSize: 12,
            color: tokens.danger,
            border: `1px solid ${tokens.danger}`,
            borderRadius: 10,
            padding: '8px 10px',
          }}
        >
          {error}
        </div>
      )}

      {data && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
            gap: 6,
            background: tokens.surface,
            border: `1px solid ${tokens.border}`,
            borderRadius: tokens.radiusCard,
            padding: 10,
            textAlign: 'center',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <div>
            <div style={{ fontSize: 11, color: tokens.textMuted }}>{lang === 'ar' ? 'حضور' : 'Present'}</div>
            <div style={{ fontWeight: 700, color: tokens.success }}>{data.totals.present}</div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: tokens.textMuted }}>{lang === 'ar' ? 'تأخير' : 'Late'}</div>
            <div style={{ fontWeight: 700, color: tokens.warning }}>{data.totals.late}</div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: tokens.textMuted }}>{lang === 'ar' ? 'غياب' : 'Absent'}</div>
            <div style={{ fontWeight: 700, color: tokens.danger }}>{data.totals.absent}</div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: tokens.textMuted }}>{lang === 'ar' ? 'إجازة' : 'Leave'}</div>
            <div style={{ fontWeight: 700, color: tokens.primary }}>{data.totals.leave}</div>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {pastOrCurrent.length === 0 ? (
          <div style={{ fontSize: 12, color: tokens.textMuted }}>{s.noRecords}</div>
        ) : (
          pastOrCurrent.slice(0, 20).map((d) => (
            <div
              key={d.date}
              style={{
                background: tokens.surface,
                border: `1px solid ${tokens.border}`,
                borderRadius: 12,
                padding: '10px 12px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: 13, color: tokens.text }}>{d.date}</div>
                <div style={{ fontSize: 11, color: tokens.textMuted }}>
                  {d.firstIn || '--:--'} → {d.lastOut || '--:--'} ({d.workedMinutes}m)
                </div>
              </div>
              <span style={{ fontSize: 12, fontWeight: 600, color: tokens.primary }}>{d.status}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
