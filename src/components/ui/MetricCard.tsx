import type { ReactNode } from 'react';
import { CountUpMetric } from './motionPrimitives';
import styles from './SharedPrimitives.module.css';

export interface MetricCardProps {
  label: string;
  value: number | string;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  sublabel?: ReactNode;
  icon?: ReactNode;
  accent?: boolean;
  className?: string;
}

export function MetricCard({
  label,
  value,
  decimals = 0,
  prefix = '',
  suffix = '',
  sublabel,
  icon,
  accent = false,
  className = '',
}: MetricCardProps) {
  return (
    <div className={`${styles.metricCard} ${accent ? styles.metricCardAccent : ''} ${className}`}>
      <div className={styles.metricTop}>
        <span className={styles.metricLabel}>{label}</span>
        {icon && (
          <span className={styles.metricIcon} aria-hidden="true">
            {icon}
          </span>
        )}
      </div>
      <div className={styles.metricValue}>
        {typeof value === 'number' ? (
          <CountUpMetric value={value} decimals={decimals} prefix={prefix} suffix={suffix} />
        ) : (
          <span>
            {prefix}
            {value}
            {suffix}
          </span>
        )}
      </div>
      {sublabel && <div className={styles.metricBottom}>{sublabel}</div>}
    </div>
  );
}
