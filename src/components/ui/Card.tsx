import type { ReactNode } from 'react';
import styles from './Card.module.css';

export interface CardProps {
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  variant?: 'default' | 'subtle' | 'accent';
  flush?: boolean;
  children: ReactNode;
  className?: string;
}

export function Card({
  title,
  subtitle,
  action,
  variant = 'default',
  flush = false,
  children,
  className = '',
}: CardProps) {
  const cls = [
    styles.card,
    variant === 'subtle' ? styles.subtle : variant === 'accent' ? styles.accent : '',
    flush ? styles.flush : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <section className={cls}>
      {(title || action) && (
        <div className={styles.header}>
          <div>
            {title && <h2 className={styles.title}>{title}</h2>}
            {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
