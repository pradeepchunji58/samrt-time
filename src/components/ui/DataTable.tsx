import { Table, type Column, type TableProps, type TableServerMode, type TableServerStateChange } from './Table';
import styles from './SharedPrimitives.module.css';

export type { Column, TableProps, TableServerMode, TableServerStateChange };

export interface DataTableProps<T> extends TableProps<T> {}

export function DataTable<T>(props: DataTableProps<T>) {
  return <Table {...props} />;
}

export interface IdentityCellProps {
  name: string;
  subtitle?: string;
  photoUrl?: string | null;
  initials?: string;
}

function getInitials(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
}

export function IdentityCell({ name, subtitle, photoUrl, initials }: IdentityCellProps) {
  return (
    <div className={styles.identityCell}>
      <span className={styles.identityAvatar} aria-hidden="true">
        {photoUrl ? <img src={photoUrl} alt="" /> : initials || getInitials(name)}
      </span>
      <span className={styles.identityText}>
        <span className={styles.identityName}>{name}</span>
        {subtitle && <span className={styles.identitySub}>{subtitle}</span>}
      </span>
    </div>
  );
}
