import { useEffect, useState } from 'react';
import { Building2 } from 'lucide-react';
import { resolveServerUrl } from '../config/runtime';
import styles from './CompanyLogo.module.css';

interface CompanyLogoBrand {
  name?: string;
  nameAr?: string;
  logoUrl?: string;
  logoDataUrl?: string;
}

interface CompanyLogoProps {
  company?: CompanyLogoBrand | null;
  previewSrc?: string | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

function getInitials(name?: string): string {
  if (!name || !name.trim()) return 'SA';
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] || ''}${words[1][0] || ''}`.toUpperCase();
}

export function CompanyLogo({ company, previewSrc, size = 'md', className }: CompanyLogoProps) {
  const rawSrc = previewSrc || company?.logoUrl || company?.logoDataUrl || '';
  const src = rawSrc ? resolveServerUrl(rawSrc) : '';
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    setFailedSrc(null);
  }, [src]);

  const showImg = Boolean(src) && failedSrc !== src;
  const label = company?.name ? `${company.name} logo` : 'Company logo placeholder';
  const sizeClass = size === 'sm' ? styles.sm : size === 'lg' ? styles.lg : styles.md;
  const iconSize = size === 'sm' ? 14 : size === 'lg' ? 28 : 18;

  return (
    <span className={`${styles.frame} ${sizeClass} ${className || ''}`} aria-label={label}>
      {showImg ? (
        <img
          src={src}
          alt={label}
          className={styles.img}
          onError={() => setFailedSrc(src)}
        />
      ) : company?.name ? (
        <span className={styles.initials} aria-hidden="true">
          {getInitials(company.name)}
        </span>
      ) : (
        <Building2 size={iconSize} aria-hidden="true" />
      )}
    </span>
  );
}
