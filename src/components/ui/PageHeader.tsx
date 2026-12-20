import type { ReactNode } from 'react';
import { PageReveal } from './motionPrimitives';
import styles from './SharedPrimitives.module.css';

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  eyebrow?: string;
  actions?: ReactNode;
  tabs?: ReactNode;
  className?: string;
}

export function PageHeader({ title, subtitle, eyebrow, actions, tabs, className = '' }: PageHeaderProps) {
  return (
    <PageReveal className={className}>
      <div className={styles.pageHeader}>
        <div className={styles.pageHeaderText}>
          {eyebrow && <span className={styles.pageHeaderEyebrow}>{eyebrow}</span>}
          <h1 className={styles.pageHeaderTitle}>{title}</h1>
          {subtitle && <p className={styles.pageHeaderSubtitle}>{subtitle}</p>}
        </div>
        {actions && <div className={styles.pageHeaderActions}>{actions}</div>}
      </div>
      {tabs}
    </PageReveal>
  );
}
