import { useState } from 'react';
import type { PhotoStatus } from '../types/api';
import styles from './EmployeeAvatar.module.css';

interface EmployeeAvatarProps {
  name: string;
  photoUrl?: string | null;
  photoStatus?: PhotoStatus;
  size?: 'sm' | 'md' | 'lg';
}

export function EmployeeAvatar({ name, photoUrl, photoStatus = 'none', size = 'md' }: EmployeeAvatarProps) {
  const [broken, setBroken] = useState(false);
  const needsReview = photoStatus === 'needs_review' || photoStatus === 'rejected';
  const effectiveSrc = !broken && photoUrl && !needsReview ? photoUrl : null;

  return (
    <span
      className={`${styles.avatarFrame} ${styles[size]}`}
      title={needsReview ? `${name} (Photo needs review)` : name}
      aria-label={name}
    >
      {effectiveSrc ? (
        <img
          src={effectiveSrc}
          alt={name}
          className={styles.img}
          onError={() => setBroken(true)}
        />
      ) : (
        <svg viewBox="0 0 80 100" className={styles.placeholderSvg} aria-hidden="true">
          <circle cx="40" cy="34" r="16" fill="currentColor" opacity="0.28" />
          <path
            d="M14 90 C14 66 26 56 40 56 C54 56 66 66 66 90 Z"
            fill="currentColor"
            opacity="0.22"
          />
        </svg>
      )}
      {needsReview && <span className={styles.reviewDot} title="Photo needs review" />}
    </span>
  );
}
