import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';
import styles from './StatusText.module.css';

interface StatusTextProps {
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  label: string;
}

export function StatusText({ tone, label }: StatusTextProps) {
  return (
    <span className={`${styles.status} ${styles[tone]}`}>
      {tone === 'success' && <CheckCircle2 size={14} aria-hidden="true" />}
      {tone === 'warning' && <Clock size={14} aria-hidden="true" />}
      {tone === 'danger' && <AlertCircle size={14} aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}
