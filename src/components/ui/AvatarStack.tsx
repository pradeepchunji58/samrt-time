import styles from './SharedPrimitives.module.css';

export interface AvatarStackPerson {
  id: string;
  name: string;
  photoUrl?: string | null;
}

export interface AvatarStackProps {
  people: AvatarStackPerson[];
  max?: number;
  size?: number;
  className?: string;
}

function getInitials(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
}

export function AvatarStack({ people, max = 4, size = 30, className = '' }: AvatarStackProps) {
  const visible = people.slice(0, max);
  const overflow = Math.max(0, people.length - visible.length);

  return (
    <div className={`${styles.avatarStack} ${className}`}>
      {visible.map((p) => (
        <span
          key={p.id}
          className={styles.avatarStackItem}
          style={{ width: size, height: size }}
          title={p.name}
        >
          {p.photoUrl ? (
            <img src={p.photoUrl} alt={p.name} className={styles.avatarStackImg} />
          ) : (
            <span aria-hidden="true">{getInitials(p.name)}</span>
          )}
        </span>
      ))}
      {overflow > 0 && (
        <span
          className={`${styles.avatarStackItem} ${styles.avatarStackOverflow}`}
          style={{ width: size, height: size }}
          title={`+${overflow}`}
        >
          +{overflow}
        </span>
      )}
    </div>
  );
}
