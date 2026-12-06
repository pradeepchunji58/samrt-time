import type { ReactNode } from 'react';
import { Card } from './ui/Card';
import { translations, type Lang } from '../i18n/translations';
import type { Company, Principal } from '../types/api';

interface RouteGuardProps {
  lang: Lang;
  user: Principal;
  company?: Company;
  moduleId: string;
  permission: string;
  children: ReactNode;
}

export function RouteGuard({ lang, user, company, moduleId, permission, children }: RouteGuardProps) {
  const t = translations[lang];
  const moduleEnabled = moduleId === 'system' || !company || company.enabledModules.includes(moduleId);
  const hasPermission = user.permissions.includes('*') || user.permissions.includes(permission);

  if (!moduleEnabled) {
    return (
      <Card title={t.moduleUnavailableTitle}>
        <p style={{ color: 'var(--color-text-secondary)' }}>{t.moduleUnavailableBody}</p>
      </Card>
    );
  }
  if (!hasPermission) {
    return (
      <Card title={t.accessDeniedTitle}>
        <p style={{ color: 'var(--color-text-secondary)' }}>{t.accessDeniedBody}</p>
      </Card>
    );
  }
  return <>{children}</>;
}
