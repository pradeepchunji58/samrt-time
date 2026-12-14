import { useState } from 'react';
import { resolveServerUrl } from '../config/runtime';
import type { PhotoStatus } from '../types/api';
import styles from './EmployeeAvatar.module.css';

interface EmployeeAvatarProps {
  name: string;
  photoUrl?: string | null;
  photoStatus?: PhotoStatus;
  size?: 'sm' | 'md' | 'lg';
}

function getInitials(name: string): string {
  if (!name || !name.trim()) return 'EMP';
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
  }
  return parts[0].slice(0, 2).toUpperCase();
}

export function EmployeeAvatar({ name, photoUrl, photoStatus = 'none', size = 'md' }: EmployeeAvatarProps) {
  const [broken, setBroken] = useState(false);
  const needsReview = photoStatus === 'needs_review' || photoStatus === 'rejected';
  const effectiveSrc = !broken && photoUrl && !needsReview ? resolveServerUrl(photoUrl) : null;
  const initials = getInitials(name);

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
        <span className={styles.initialsFallback} aria-hidden="true">
          {initials}
        </span>
      )}
      {needsReview && <span className={styles.reviewDot} title="Photo needs review" />}
    </span>
  );
}
