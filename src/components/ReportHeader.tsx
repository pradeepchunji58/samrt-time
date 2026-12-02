import type { Lang } from '../i18n/translations';
import type { Company } from '../types/api';
import { CompanyLogo } from './CompanyLogo';

interface ReportHeaderProps {
  company?: Company | null;
  lang: Lang;
  reportTitle: string;
  subtitle?: string;
}

export function ReportHeader({ company, lang, reportTitle, subtitle }: ReportHeaderProps) {
  if (!company) return null;
  const primaryName = lang === 'ar' && company.nameAr ? company.nameAr : company.name;
  const secondaryName = lang === 'ar' && company.nameAr ? company.name : company.nameAr;

  return (
    <div
      data-testid="company-report-header"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        padding: '10px 14px',
        marginBottom: 14,
        border: '1px solid var(--color-border)',
        borderRadius: 'var(--radius-md)',
        backgroundColor: 'var(--color-surface-subtle)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
        <CompanyLogo company={company} size="md" />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--color-text)' }}>
            {primaryName}
            {secondaryName ? ` · ${secondaryName}` : ''}
          </div>
          <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
            {[
              company.registrationNumber ? `Reg: ${company.registrationNumber}` : null,
              company.address || null,
              company.contactEmail || null,
              company.contactPhone || null,
            ]
              .filter(Boolean)
              .join(' · ') || `${company.defaultTimezone}`}
          </div>
        </div>
      </div>
      <div style={{ textAlign: 'end', fontSize: 12 }}>
        <div style={{ fontWeight: 600, color: 'var(--color-text)' }}>{reportTitle}</div>
        {subtitle && <div style={{ color: 'var(--color-text-muted)' }}>{subtitle}</div>}
      </div>
    </div>
  );
}
