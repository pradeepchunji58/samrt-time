import type { ReactNode } from 'react';
import { Inbox } from 'lucide-react';
import styles from './SharedPrimitives.module.css';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  summary?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, summary, action, className = '' }: EmptyStateProps) {
  return (
    <div className={`${styles.emptyState} ${className}`}>
      <div className={styles.emptyIconWrap} aria-hidden="true">
        {icon ?? <Inbox size={22} />}
      </div>
      <div className={styles.emptyTitle}>{title}</div>
      {summary && <div className={styles.emptySummary}>{summary}</div>}
      {action && <div>{action}</div>}
    </div>
  );
}
