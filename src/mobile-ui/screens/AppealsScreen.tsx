import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { MobileApiClient, MobileClientError } from '../client';
import { MOBILE_STRINGS } from '../strings';
import type { MobileThemeTokens } from '../tokens';
import type { MobileAppealsDTO, MobileLang } from '../types';

interface Props {
  client: MobileApiClient;
  tokens: MobileThemeTokens;
  lang: MobileLang;
}

function yesterdayIso(): string {
  const d = new Date(Date.now() - 86400_000);
  return d.toISOString().slice(0, 10);
}

export function AppealsScreen({ client, tokens, lang }: Props) {
  const s = MOBILE_STRINGS[lang];
  const [data, setData] = useState<MobileAppealsDTO | null>(null);
  const [workDateLocal, setWorkDateLocal] = useState(yesterdayIso);
  const [claimedCheckInLocal, setClaimedCheckInLocal] = useState('08:30');
  const [claimedCheckOutLocal, setClaimedCheckOutLocal] = useState('17:00');
  const [reasonCode, setReasonCode] = useState('forgot_punch');
  const [reasonNote, setReasonNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await client.appeals();
      setData(res);
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Unable to load appeals');
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await client.submitAppeal({
        workDateLocal,
        claimedCheckInLocal,
        claimedCheckOutLocal,
        reasonCode,
        reasonNote: reasonNote.trim() || undefined,
      });
      setReasonNote('');
      setNotice(lang === 'ar' ? 'تم تقديم الاستئناف بنجاح.' : 'Appeal submitted.');
      await load();
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Appeal submission failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14 }}>
      <form
        onSubmit={handleSubmit}
        style={{
          background: tokens.surface,
          border: `1px solid ${tokens.border}`,
          borderRadius: tokens.radiusCard,
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 13, color: tokens.text }}>{s.newAppeal}</div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, color: tokens.textMuted }}>{s.workDate}</span>
          <input
            type="date"
            value={workDateLocal}
            onChange={(e) => setWorkDateLocal(e.target.value)}
            style={{
              minHeight: tokens.controlHeight,
              borderRadius: tokens.radiusButton,
              border: `1px solid ${tokens.border}`,
              background: tokens.bg,
              color: tokens.text,
              padding: '0 10px',
            }}
          />
        </label>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, color: tokens.textMuted }}>{s.claimedIn}</span>
            <input
              type="time"
              value={claimedCheckInLocal}
              onChange={(e) => setClaimedCheckInLocal(e.target.value)}
              style={{
                minHeight: tokens.controlHeight,
                borderRadius: tokens.radiusButton,
                border: `1px solid ${tokens.border}`,
                background: tokens.bg,
                color: tokens.text,
                padding: '0 8px',
              }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, color: tokens.textMuted }}>{s.claimedOut}</span>
            <input
              type="time"
              value={claimedCheckOutLocal}
              onChange={(e) => setClaimedCheckOutLocal(e.target.value)}
              style={{
                minHeight: tokens.controlHeight,
                borderRadius: tokens.radiusButton,
                border: `1px solid ${tokens.border}`,
                background: tokens.bg,
                color: tokens.text,
                padding: '0 8px',
              }}
            />
          </label>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, color: tokens.textMuted }}>{s.appealReason}</span>
          <select
            value={reasonCode}
            onChange={(e) => setReasonCode(e.target.value)}
            style={{
              minHeight: tokens.controlHeight,
              borderRadius: tokens.radiusButton,
              border: `1px solid ${tokens.border}`,
              background: tokens.bg,
              color: tokens.text,
              padding: '0 10px',
            }}
          >
            <option value="forgot_punch">Forgot to punch</option>
            <option value="gps_signal_issue">GPS signal issue</option>
            <option value="device_issue">Device issue</option>
            <option value="field_visit">Field visit</option>
            <option value="shift_exception">Shift exception</option>
            <option value="other">Other</option>
          </select>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, color: tokens.textMuted }}>{s.appealNote}</span>
          <textarea
            rows={2}
            value={reasonNote}
            onChange={(e) => setReasonNote(e.target.value)}
            style={{
              borderRadius: tokens.radiusButton,
              border: `1px solid ${tokens.border}`,
              background: tokens.bg,
              color: tokens.text,
              padding: 8,
            }}
          />
        </label>

        {error && (
          <div style={{ fontSize: 12, color: tokens.danger, border: `1px solid ${tokens.danger}`, borderRadius: 10, padding: '8px 10px' }}>
            {error}
          </div>
        )}
        {notice && (
          <div style={{ fontSize: 12, color: tokens.success, border: `1px solid ${tokens.success}`, borderRadius: 10, padding: '8px 10px' }}>
            {notice}
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          style={{
            minHeight: tokens.controlHeight,
            borderRadius: tokens.radiusButton,
            border: 'none',
            background: tokens.primary,
            color: tokens.primaryText,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {s.newAppeal}
        </button>
      </form>

      {(data?.items ?? []).map((item) => (
        <div
          key={item.id}
          style={{
            background: tokens.surface,
            border: `1px solid ${tokens.border}`,
            borderRadius: 12,
            padding: 10,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <div>
            <div style={{ fontWeight: 600, fontSize: 13, color: tokens.text }}>{item.workDateLocal}</div>
            <div style={{ fontSize: 11, color: tokens.textMuted }}>
              {item.claimedCheckInLocal} → {item.claimedCheckOutLocal} · {item.reasonCode}
            </div>
          </div>
          <span style={{ fontSize: 12, fontWeight: 600, color: tokens.primary }}>{item.status}</span>
        </div>
      ))}
    </div>
  );
}
