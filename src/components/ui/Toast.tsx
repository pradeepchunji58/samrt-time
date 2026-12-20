import { useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { X } from 'lucide-react';
import { SA_EASE, SA_FAST } from './motionPrimitives';
import styles from './SharedPrimitives.module.css';

export interface ToastProps {
  open: boolean;
  message: string;
  undoLabel?: string;
  onUndo?: () => void;
  onClose: () => void;
  durationMs?: number;
}

export function Toast({
  open,
  message,
  undoLabel = 'Undo',
  onUndo,
  onClose,
  durationMs = 4500,
}: ToastProps) {
  const reduced = useReducedMotion();

  useEffect(() => {
    if (!open || durationMs <= 0) return;
    const t = window.setTimeout(onClose, durationMs);
    return () => window.clearTimeout(t);
  }, [open, durationMs, onClose]);

  return (
    <div className={styles.toastHost} role="status" aria-live="polite">
      <AnimatePresence>
        {open && (
          <motion.div
            className={styles.toastPill}
            initial={reduced ? false : { opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduced ? undefined : { opacity: 0, y: 8, scale: 0.96 }}
            transition={{ duration: reduced ? 0 : SA_FAST + 0.04, ease: SA_EASE }}
          >
            <span>{message}</span>
            {onUndo && (
              <button type="button" className={styles.toastUndoBtn} onClick={onUndo}>
                {undoLabel}
              </button>
            )}
            <button type="button" className={styles.toastCloseBtn} onClick={onClose} aria-label="Dismiss">
              <X size={14} aria-hidden="true" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
