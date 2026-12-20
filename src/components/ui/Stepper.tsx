import { Check } from 'lucide-react';
import styles from './SharedPrimitives.module.css';

export interface StepItem {
  id: string;
  label: string;
  completed?: boolean;
  disabled?: boolean;
}

export interface StepperProps {
  steps: StepItem[];
  activeId: string;
  onSelect?: (id: string) => void;
  className?: string;
}

export function Stepper({ steps, activeId, onSelect, className = '' }: StepperProps) {
  return (
    <nav className={`${styles.stepper} ${className}`} aria-label="Steps">
      {steps.map((step, idx) => {
        const isActive = step.id === activeId;
        const isComplete = Boolean(step.completed) && !isActive;
        const cls = [
          styles.stepBtn,
          isActive ? styles.stepActive : '',
          isComplete ? styles.stepComplete : '',
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <button
            key={step.id}
            type="button"
            className={cls}
            aria-current={isActive ? 'step' : undefined}
            disabled={step.disabled || !onSelect}
            onClick={() => onSelect?.(step.id)}
          >
            <span className={styles.stepNum} aria-hidden="true">
              {isComplete ? <Check size={12} strokeWidth={2.5} /> : idx + 1}
            </span>
            <span>{step.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
