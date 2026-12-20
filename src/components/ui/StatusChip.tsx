import { AlertCircle, CheckCircle2, Clock, Info, MinusCircle } from 'lucide-react';
import styles from './SharedPrimitives.module.css';

export type StatusChipTone = 'green' | 'peach' | 'red' | 'olive' | 'accent' | 'neutral';

export interface StatusChipProps {
  tone: StatusChipTone;
  label: string;
  icon?: 'auto' | 'check' | 'clock' | 'alert' | 'info' | 'none';
  className?: string;
}

export function StatusChip({ tone, label, icon = 'auto', className = '' }: StatusChipProps) {
  const toneClass =
    tone === 'green'
      ? styles.toneGreen
      : tone === 'peach'
        ? styles.tonePeach
        : tone === 'red'
          ? styles.toneRed
          : tone === 'olive'
            ? styles.toneOlive
            : tone === 'accent'
              ? styles.toneAccent
              : styles.toneNeutral;

  const renderIcon = () => {
    if (icon === 'none') return null;
    if (icon === 'check' || (icon === 'auto' && tone === 'green')) {
      return <CheckCircle2 size={13} aria-hidden="true" />;
    }
    if (icon === 'clock' || (icon === 'auto' && tone === 'peach')) {
      return <Clock size={13} aria-hidden="true" />;
    }
    if (icon === 'alert' || (icon === 'auto' && tone === 'red')) {
      return <AlertCircle size={13} aria-hidden="true" />;
    }
    if (icon === 'info' || (icon === 'auto' && (tone === 'olive' || tone === 'accent'))) {
      return <Info size={13} aria-hidden="true" />;
    }
    return <MinusCircle size={13} aria-hidden="true" />;
  };

  return (
    <span className={`${styles.statusChip} ${toneClass} ${className}`}>
      {renderIcon()}
      <span>{label}</span>
    </span>
  );
}
