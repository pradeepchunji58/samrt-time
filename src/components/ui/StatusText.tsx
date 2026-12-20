import { AlertCircle, CheckCircle2, Clock, Info } from 'lucide-react';
import styles from './StatusText.module.css';

interface StatusTextProps {
  tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral';
  label: string;
}

export function StatusText({ tone, label }: StatusTextProps) {
  return (
    <span className={`${styles.status} ${styles[tone]}`}>
      {tone === 'success' && <CheckCircle2 size={13} aria-hidden="true" />}
      {tone === 'warning' && <Clock size={13} aria-hidden="true" />}
      {tone === 'danger' && <AlertCircle size={13} aria-hidden="true" />}
      {(tone === 'info' || tone === 'neutral') && <Info size={13} aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}
