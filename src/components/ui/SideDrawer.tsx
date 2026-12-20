import { useEffect, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { X } from 'lucide-react';
import { SA_BASE, SA_EASE } from './motionPrimitives';
import styles from './SharedPrimitives.module.css';

export interface SideDrawerProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  wide?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}

export function SideDrawer({
  open,
  title,
  subtitle,
  onClose,
  wide = false,
  footer,
  children,
}: SideDrawerProps) {
  const reduced = useReducedMotion();
  const isRtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  const closedOffset = isRtl ? '-100%' : '100%';

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            className={styles.drawerBackdrop}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : SA_BASE, ease: SA_EASE }}
            onClick={onClose}
            aria-hidden="true"
          />
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className={`${styles.drawerPanel} ${wide ? styles.drawerWide : ''}`}
            initial={reduced ? false : { x: closedOffset, opacity: 0.9 }}
            animate={{ x: 0, opacity: 1 }}
            exit={reduced ? undefined : { x: closedOffset, opacity: 0.9 }}
            transition={{ duration: reduced ? 0 : SA_BASE, ease: SA_EASE }}
          >
            <div className={styles.drawerHeader}>
              <div>
                <h2 className={styles.drawerTitle}>{title}</h2>
                {subtitle && <p className={styles.drawerSubtitle}>{subtitle}</p>}
              </div>
              <button type="button" className={styles.drawerClose} onClick={onClose} aria-label="Close">
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className={styles.drawerBody}>{children}</div>
            {footer && <div className={styles.drawerFooter}>{footer}</div>}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
