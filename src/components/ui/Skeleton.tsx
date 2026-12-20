import styles from './SharedPrimitives.module.css';

export interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  round?: boolean;
  className?: string;
}

export function Skeleton({ width = '100%', height = 18, round = false, className = '' }: SkeletonProps) {
  return (
    <span
      className={`${styles.skeleton} ${round ? styles.skeletonRound : ''} ${className}`}
      style={{ width, height }}
      aria-hidden="true"
    />
  );
}
