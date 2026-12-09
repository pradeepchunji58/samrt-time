import { useState, type FormEvent } from 'react';
import { Lock, Building2, User } from 'lucide-react';
import { MobileApiClient, MobileClientError } from '../client';
import { MOBILE_STRINGS } from '../strings';
import type { MobileThemeTokens } from '../tokens';
import type { MobileLang, MobilePlatform, MobileSessionState } from '../types';

interface Props {
  client: MobileApiClient;
  platform: MobilePlatform;
  tokens: MobileThemeTokens;
  lang: MobileLang;
  initialCompanyCode: string;
  onLoggedIn: (session: MobileSessionState) => void;
}

export function LoginScreen({ client, platform, tokens, lang, initialCompanyCode, onLoggedIn }: Props) {
  const s = MOBILE_STRINGS[lang];
  const [companyCode, setCompanyCode] = useState(initialCompanyCode || 'DEMO');
  const [employeeId, setEmployeeId] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!companyCode.trim() || !employeeId.trim() || !password) {
      setError(lang === 'ar' ? 'أدخل رمز الشركة والرقم الوظيفي وكلمة المرور.' : 'Enter company code, employee ID, and password.');
      return;
    }
    setBusy(true);
    try {
      await client.getConfig(companyCode.trim()).catch(() => undefined);
      const session = await client.login({
        companyCode: companyCode.trim(),
        employeeId: employeeId.trim(),
        password,
        platform,
      });
      onLoggedIn(session);
    } catch (err) {
      setError(err instanceof MobileClientError ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 16 }}>
      <div
        style={{
          background: tokens.surface,
          border: `1px solid ${tokens.border}`,
          borderRadius: tokens.radiusCard,
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ fontSize: tokens.fontSizeBase + 3, fontWeight: 700, color: tokens.text }}>{s.appTitle}</div>
        <div style={{ fontSize: tokens.fontSizeBase - 2, color: tokens.textMuted }}>
          {lang === 'ar' ? 'بوابة الموظف المتنقلة' : 'Employee Mobile Workspace'}
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, color: tokens.textMuted }}>{s.companyCode}</span>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              border: `1px solid ${tokens.border}`,
              borderRadius: tokens.radiusButton,
              padding: '0 10px',
              minHeight: tokens.controlHeight,
              background: tokens.bg,
            }}
          >
            <Building2 size={16} color={tokens.textMuted} />
            <input
              value={companyCode}
              onChange={(e) => setCompanyCode(e.target.value.toUpperCase())}
              placeholder="DEMO"
              style={{
                flex: 1,
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: tokens.text,
                fontSize: tokens.fontSizeBase,
              }}
            />
          </div>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, color: tokens.textMuted }}>{s.employeeId}</span>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              border: `1px solid ${tokens.border}`,
              borderRadius: tokens.radiusButton,
              padding: '0 10px',
              minHeight: tokens.controlHeight,
              background: tokens.bg,
            }}
          >
            <User size={16} color={tokens.textMuted} />
            <input
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              placeholder="EMP-002"
              style={{
                flex: 1,
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: tokens.text,
                fontSize: tokens.fontSizeBase,
              }}
            />
          </div>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, color: tokens.textMuted }}>{s.password}</span>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              border: `1px solid ${tokens.border}`,
              borderRadius: tokens.radiusButton,
              padding: '0 10px',
              minHeight: tokens.controlHeight,
              background: tokens.bg,
            }}
          >
            <Lock size={16} color={tokens.textMuted} />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={{
                flex: 1,
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: tokens.text,
                fontSize: tokens.fontSizeBase,
              }}
            />
          </div>
        </label>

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
            fontSize: tokens.fontSizeBase,
            cursor: busy ? 'not-allowed' : 'pointer',
            opacity: busy ? 0.7 : 1,
          }}
        >
          {busy ? s.signingIn : s.signIn}
        </button>
      </div>
    </form>
  );
}
