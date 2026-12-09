import { useCallback, useEffect, useState } from 'react';
import { MobileApiClient, MobileClientError } from '../client';
import { MOBILE_STRINGS } from '../strings';
import type { MobileThemeTokens } from '../tokens';
import type { MobileLang, MobileProfileDTO } from '../types';

interface Props {
  client: MobileApiClient;
  tokens: MobileThemeTokens;
  lang: MobileLang;
}

export function ProfileScreen({ client, tokens, lang }: Props) {
  const s = MOBILE_STRINGS[lang];
  const [data, setData] = useState<MobileProfileDTO | null>(null);
  const [fullNameEn, setFullNameEn] = useState('');
  const [fullNameAr, setFullNameAr] = useState('');
  const [nationality, setNationality] = useState('');
  const [address, setAddress] = useState('');
  const [emergencyContactName, setEmergencyContactName] = useState('');
  const [emergencyContactPhone, setEmergencyContactPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await client.profile();
      setData(res);
      setFullNameEn(res.profile.fullNameEn || '');
      setFullNameAr(res.profile.fullNameAr || '');
      setNationality(res.profile.nationality || '');
      setAddress(res.profile.address || '');
      setEmergencyContactName(res.profile.emergencyContactName || '');
      setEmergencyContactPhone(res.profile.emergencyContactPhone || '');
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Unable to load profile');
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(submitForReview: boolean) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await client.updateProfile({
        fullNameEn,
        fullNameAr,
        nationality,
        address,
        emergencyContactName,
        emergencyContactPhone,
        submit: submitForReview,
      });
      setData(res);
      setNotice(
        submitForReview
          ? lang === 'ar'
            ? 'تم إرسال الملف للمراجعة.'
            : 'Profile submitted for HR review.'
          : lang === 'ar'
            ? 'تم حفظ المسودة.'
            : 'Draft saved.',
      );
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Profile update failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 14 }}>
      {data && (
        <div
          style={{
            background: tokens.surface,
            border: `1px solid ${tokens.border}`,
            borderRadius: tokens.radiusCard,
            padding: 12,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 12,
          }}
        >
          <span style={{ color: tokens.textMuted }}>
            {s.completeness}: <strong style={{ color: tokens.text }}>{data.completenessPercent}%</strong>
          </span>
          <span style={{ fontWeight: 600, color: tokens.primary }}>{data.submissionStatus}</span>
        </div>
      )}

      {data?.latestHrComment && (
        <div
          style={{
            background: tokens.surface,
            border: `1px solid ${tokens.warning}`,
            borderRadius: 10,
            padding: 10,
            fontSize: 12,
            color: tokens.text,
          }}
        >
          <strong>{s.hrFeedback}:</strong> {data.latestHrComment}
        </div>
      )}

      <div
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
        {[
          { label: lang === 'ar' ? 'الاسم الكامل (EN)' : 'Full Name (EN)', val: fullNameEn, set: setFullNameEn },
          { label: lang === 'ar' ? 'الاسم الكامل (AR)' : 'Full Name (AR)', val: fullNameAr, set: setFullNameAr },
          { label: lang === 'ar' ? 'الجنسية' : 'Nationality', val: nationality, set: setNationality },
          { label: lang === 'ar' ? 'العنوان' : 'Residential Address', val: address, set: setAddress },
          { label: lang === 'ar' ? 'جهة اتصال الطوارئ' : 'Emergency Contact Name', val: emergencyContactName, set: setEmergencyContactName },
          { label: lang === 'ar' ? 'هاتف الطوارئ' : 'Emergency Phone', val: emergencyContactPhone, set: setEmergencyContactPhone },
        ].map((f) => (
          <label key={f.label} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, color: tokens.textMuted }}>{f.label}</span>
            <input
              value={f.val}
              onChange={(e) => f.set(e.target.value)}
              style={{
                minHeight: tokens.controlHeight,
                borderRadius: tokens.radiusButton,
                border: `1px solid ${tokens.border}`,
                background: tokens.bg,
                color: tokens.text,
                padding: '0 10px',
                fontSize: tokens.fontSizeBase,
              }}
            />
          </label>
        ))}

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

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <button
            type="button"
            disabled={busy}
            onClick={() => void save(false)}
            style={{
              minHeight: tokens.controlHeight,
              borderRadius: tokens.radiusButton,
              border: `1px solid ${tokens.border}`,
              background: tokens.bg,
              color: tokens.text,
              fontWeight: 600,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            {s.saveDraft}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void save(true)}
            style={{
              minHeight: tokens.controlHeight,
              borderRadius: tokens.radiusButton,
              border: 'none',
              background: tokens.primary,
              color: tokens.primaryText,
              fontWeight: 600,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            {s.submitProfile}
          </button>
        </div>
      </div>
    </div>
  );
}
