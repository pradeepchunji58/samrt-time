import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, MapPin, RefreshCw } from 'lucide-react';
import { MobileApiClient, MobileClientError } from '../client';
import { MOBILE_STRINGS } from '../strings';
import type { MobileThemeTokens } from '../tokens';
import type {
  MobileEmulatorLocation,
  MobileHomeDTO,
  MobileLang,
  MobilePunchPrecheckDTO,
  MobileSessionState,
} from '../types';

interface Props {
  client: MobileApiClient;
  session: MobileSessionState;
  tokens: MobileThemeTokens;
  lang: MobileLang;
  testLocation: MobileEmulatorLocation;
  locationPermissionGranted: boolean;
  mode: 'attendance' | 'punch';
}

export function AttendanceScreen({
  client,
  session,
  tokens,
  lang,
  testLocation,
  locationPermissionGranted,
  mode,
}: Props) {
  const s = MOBILE_STRINGS[lang];
  const [home, setHome] = useState<MobileHomeDTO | null>(null);
  const [precheck, setPrecheck] = useState<MobilePunchPrecheckDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [reasonText, setReasonText] = useState('');
  const [fieldCategory, setFieldCategory] = useState('client_visit');
  const [needsReason, setNeedsReason] = useState(false);
  const [needsEarlyReason, setNeedsEarlyReason] = useState(false);

  const loadState = useCallback(async () => {
    setError(null);
    try {
      const homeData = await client.home();
      setHome(homeData);
      if (locationPermissionGranted) {
        const pre = await client.precheckPunch({
          latitude: testLocation.latitude,
          longitude: testLocation.longitude,
          accuracy: testLocation.accuracy,
        });
        setPrecheck(pre);
        setNeedsReason(Boolean(pre.outside && pre.reasonRequired));
      } else {
        setPrecheck(null);
      }
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Unable to fetch attendance state');
    }
  }, [client, locationPermissionGranted, testLocation.latitude, testLocation.longitude, testLocation.accuracy]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  async function handlePunch(type: 'check-in' | 'check-out') {
    setError(null);
    setFeedback(null);
    if (!locationPermissionGranted) {
      setError(s.locationDenied);
      return;
    }
    setBusy(true);
    try {
      const res = await client.submitPunch({
        type,
        latitude: testLocation.latitude,
        longitude: testLocation.longitude,
        accuracy: testLocation.accuracy,
        mockedLocation: testLocation.mockedLocation,
        deviceId: session.deviceId,
        reason: reasonText.trim() || undefined,
        earlyCheckoutReason: needsEarlyReason && reasonText.trim() ? reasonText.trim() : undefined,
        fieldActivityCategory: precheck?.outside ? fieldCategory : undefined,
        fieldActivityComment: precheck?.outside && reasonText.trim() ? reasonText.trim() : undefined,
      });
      setFeedback(`${res.message} · ${res.sourceLabel || s.emulatorTag}`);
      setReasonText('');
      setNeedsEarlyReason(false);
      await loadState();
    } catch (err) {
      if (err instanceof MobileClientError) {
        if (err.code === 'REASON_REQUIRED') {
          setNeedsReason(true);
        } else if (err.code === 'EARLY_CHECKOUT_REASON_REQUIRED') {
          setNeedsEarlyReason(true);
        }
        setError(err.message);
      } else {
        setError('Punch failed');
      }
    } finally {
      setBusy(false);
    }
  }

  const nextAction: 'check-in' | 'check-out' = home?.checkedIn ? 'check-out' : 'check-in';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14 }}>
      <div
        style={{
          background: tokens.surface,
          border: `1px solid ${tokens.border}`,
          borderRadius: tokens.radiusCard,
          padding: 14,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: tokens.text }}>
            {mode === 'punch' ? s.punch : s.attendance}
          </span>
          <button
            type="button"
            onClick={() => void loadState()}
            style={{
              border: `1px solid ${tokens.border}`,
              background: tokens.bg,
              color: tokens.text,
              borderRadius: 8,
              padding: '4px 8px',
              fontSize: 12,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              cursor: 'pointer',
            }}
          >
            <RefreshCw size={12} />
            {s.recheckGps}
          </button>
        </div>

        <div style={{ fontSize: 12, color: tokens.textMuted, fontVariantNumeric: 'tabular-nums' }}>
          GPS: {testLocation.latitude.toFixed(5)}, {testLocation.longitude.toFixed(5)} (±{testLocation.accuracy}m)
          {testLocation.mockedLocation ? ' · MOCKED' : ''}
        </div>

        {!locationPermissionGranted ? (
          <div style={{ fontSize: 12, color: tokens.danger, display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={14} />
            <span>{s.locationDenied}</span>
          </div>
        ) : precheck ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: precheck.inside ? tokens.success : tokens.warning,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <MapPin size={14} />
              <span>
                {precheck.inside ? s.insideZone : s.outsideZone} ({Math.round(precheck.distanceMeters)}m)
              </span>
            </div>
            <div style={{ fontSize: 12, color: tokens.textMuted }}>{precheck.message}</div>
          </div>
        ) : null}
      </div>

      {(needsReason || needsEarlyReason || precheck?.outside) && (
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
          {precheck?.outside && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, color: tokens.textMuted }}>{s.fieldCategory}</span>
              <select
                value={fieldCategory}
                onChange={(e) => setFieldCategory(e.target.value)}
                style={{
                  minHeight: tokens.controlHeight,
                  borderRadius: tokens.radiusButton,
                  border: `1px solid ${tokens.border}`,
                  background: tokens.bg,
                  color: tokens.text,
                  padding: '0 10px',
                  fontSize: tokens.fontSizeBase,
                }}
              >
                {(precheck.fieldActivityCategories?.length
                  ? precheck.fieldActivityCategories
                  : [
                      { code: 'client_visit', label: 'Client / Field Visit' },
                      { code: 'site_inspection', label: 'Site Inspection' },
                      { code: 'delivery_pickup', label: 'Logistics / Delivery' },
                      { code: 'other', label: 'Other Field Task' },
                    ]
                ).map((cat) => (
                  <option key={cat.code} value={cat.code}>
                    {lang === 'ar' && cat.labelAr ? cat.labelAr : cat.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, color: tokens.textMuted }}>
              {needsEarlyReason ? s.earlyReason : s.reasonRequired}
            </span>
            <textarea
              rows={2}
              value={reasonText}
              onChange={(e) => setReasonText(e.target.value)}
              style={{
                borderRadius: tokens.radiusButton,
                border: `1px solid ${tokens.border}`,
                background: tokens.bg,
                color: tokens.text,
                padding: 10,
                fontSize: tokens.fontSizeBase,
              }}
            />
          </label>
        </div>
      )}

      {feedback && (
        <div
          style={{
            fontSize: 12,
            color: tokens.success,
            border: `1px solid ${tokens.success}`,
            borderRadius: 10,
            padding: '8px 10px',
            background: tokens.surface,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <CheckCircle2 size={14} />
          <span>{feedback}</span>
        </div>
      )}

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

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handlePunch('check-in')}
          style={{
            minHeight: tokens.controlHeight,
            borderRadius: tokens.radiusButton,
            border: nextAction === 'check-in' ? 'none' : `1px solid ${tokens.border}`,
            background: nextAction === 'check-in' ? tokens.primary : tokens.surface,
            color: nextAction === 'check-in' ? tokens.primaryText : tokens.text,
            fontWeight: 600,
            fontSize: tokens.fontSizeBase,
            cursor: busy ? 'not-allowed' : 'pointer',
          }}
        >
          {s.checkIn}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handlePunch('check-out')}
          style={{
            minHeight: tokens.controlHeight,
            borderRadius: tokens.radiusButton,
            border: nextAction === 'check-out' ? 'none' : `1px solid ${tokens.border}`,
            background: nextAction === 'check-out' ? tokens.primary : tokens.surface,
            color: nextAction === 'check-out' ? tokens.primaryText : tokens.text,
            fontWeight: 600,
            fontSize: tokens.fontSizeBase,
            cursor: busy ? 'not-allowed' : 'pointer',
          }}
        >
          {s.checkOut}
        </button>
      </div>

      {home && home.actualPunches.length > 0 && (
        <div
          style={{
            background: tokens.surface,
            border: `1px solid ${tokens.border}`,
            borderRadius: tokens.radiusCard,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 600, color: tokens.textMuted }}>
            {lang === 'ar' ? 'بصمات اليوم' : "Today's Punches"}
          </div>
          {home.actualPunches.map((p) => (
            <div
              key={p.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: 12,
                paddingTop: 6,
                borderTop: `1px solid ${tokens.border}`,
              }}
            >
              <span style={{ fontWeight: 600, color: tokens.text }}>
                {p.punchType === 'check_in' ? s.checkIn : s.checkOut} · {p.time12h}
              </span>
              <span style={{ color: p.isEmulator ? tokens.warning : tokens.textMuted }}>
                {p.sourceLabel || p.source || 'mobile'}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
