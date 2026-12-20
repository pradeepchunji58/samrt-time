import { useId } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { SA_EASE, SA_FAST } from './motionPrimitives';
import styles from './Tabs.module.css';

export interface TabOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

export interface TabsProps<T extends string> {
  options: TabOption<T>[];
  value: T;
  onChange: (value: T) => void;
  layoutGroupId?: string;
}

export function Tabs<T extends string>({ options, value, onChange, layoutGroupId }: TabsProps<T>) {
  const autoId = useId();
  const groupId = layoutGroupId || `sa-tabs-${autoId}`;
  const reduced = useReducedMotion();

  return (
    <div className={styles.tabs} role="tablist">
      {options.map((opt) => {
        const isActive = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={isActive}
            className={`${styles.tab} ${isActive ? styles.active : ''}`}
            onClick={() => onChange(opt.value)}
          >
            {isActive && (
              <motion.span
                layoutId={groupId}
                className={styles.activePill}
                transition={{ duration: reduced ? 0 : SA_FAST + 0.04, ease: SA_EASE }}
                aria-hidden="true"
              />
            )}
            <span className={styles.label}>{opt.label}</span>
            {typeof opt.count === 'number' && <span className={styles.count}>{opt.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
