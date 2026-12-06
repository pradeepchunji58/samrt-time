import { Layers } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { translations, type Lang } from '../i18n/translations';
import type { MenuEntry } from '../types/api';
import pagesStyles from './Pages.module.css';

interface Props {
  lang: Lang;
  entry?: MenuEntry;
  fallbackTitle?: string;
  onNavigate?: (path: string) => void;
}

export function PlaceholderPage({ lang, entry, fallbackTitle, onNavigate }: Props) {
  const t = translations[lang];
  const groupTitle = entry ? (lang === 'ar' ? entry.groupLabelAr : entry.groupLabelEn) : '';
  const pageTitle = entry ? (lang === 'ar' ? entry.labelAr : entry.labelEn) : fallbackTitle || t.navReadyToBuildTitle;

  const relatedLinks: Array<{ label: string; path: string }> =
    entry?.groupId === 'leave'
      ? [{ label: lang === 'ar' ? 'العطلات الرسمية' : 'Public Holidays', path: '/leave/public-holidays' }]
      : entry?.groupId === 'payroll'
        ? [{ label: lang === 'ar' ? 'التقارير' : 'Payroll Reports', path: '/payroll/reports' }]
        : entry?.groupId === 'projects'
          ? [
              { label: lang === 'ar' ? 'لوحة المشاريع' : 'Project Dashboard', path: '/projects/dashboard' },
              { label: lang === 'ar' ? 'جداول الدوام' : 'Timesheets', path: '/projects/timesheets' },
            ]
          : [];

  return (
    <Card
      title={pageTitle}
      action={
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--color-border-strong)',
            backgroundColor: 'var(--color-surface-subtle)',
            color: 'var(--color-text-secondary)',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          <Layers size={14} aria-hidden="true" />
          <span>{t.navSoonBadge}</span>
        </span>
      }
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          padding: '20px 18px',
          border: '1px dashed var(--color-border-strong)',
          borderRadius: 'var(--radius-md)',
          backgroundColor: 'var(--color-surface-subtle)',
        }}
      >
        {groupTitle && (
          <div className={pagesStyles.moduleMeta}>
            {groupTitle} / {pageTitle}
          </div>
        )}
        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--color-text)' }}>
          {t.navReadyToBuildTitle}
        </div>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-secondary)', maxWidth: 640 }}>
          {t.navReadyToBuildDesc}
        </p>
        {entry && (
          <div className={pagesStyles.moduleMeta}>
            Route: <span className={pagesStyles.monoCell}>{entry.path}</span> · Permission:{' '}
            <span className={pagesStyles.monoCell}>{entry.permission}</span>
          </div>
        )}
        {relatedLinks.length > 0 && onNavigate && (
          <div className={pagesStyles.actionRow} style={{ marginTop: 4 }}>
            {relatedLinks.map((lnk) => (
              <Button key={lnk.path} size="sm" variant="secondary" onClick={() => onNavigate(lnk.path)}>
                {lnk.label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}
