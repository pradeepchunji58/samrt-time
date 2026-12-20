import { useEffect, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';

export const SA_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
export const SA_FAST = 0.16;
export const SA_BASE = 0.22;
export const SA_STAGGER = 0.04;

interface PageRevealProps {
  children: ReactNode;
  className?: string;
  delay?: number;
}

export function PageReveal({ children, className, delay = 0 }: PageRevealProps) {
  const reduced = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduced ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0 : SA_BASE, delay, ease: SA_EASE }}
    >
      {children}
    </motion.div>
  );
}

interface StaggerItemProps {
  index?: number;
  children: ReactNode;
  className?: string;
}

export function StaggerItem({ index = 0, children, className }: StaggerItemProps) {
  const reduced = useReducedMotion();
  const cappedDelay = Math.min(index * SA_STAGGER, 0.32);
  return (
    <motion.div
      className={className}
      initial={reduced ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0 : SA_BASE, delay: cappedDelay, ease: SA_EASE }}
    >
      {children}
    </motion.div>
  );
}

interface CountUpMetricProps {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}

export function CountUpMetric({
  value,
  decimals = 0,
  prefix = '',
  suffix = '',
  className,
}: CountUpMetricProps) {
  const reduced = useReducedMotion();
  const [display, setDisplay] = useState<number>(reduced ? value : 0);

  useEffect(() => {
    if (reduced || !Number.isFinite(value)) {
      setDisplay(value);
      return;
    }
    const start = performance.now();
    const duration = 240;
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(value * eased);
      if (t < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        setDisplay(value);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, reduced]);

  const formatted = Number.isFinite(display)
    ? display.toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      })
    : String(value);

  return (
    <span className={className} style={{ fontVariantNumeric: 'tabular-nums' }}>
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
}

interface GrowBarProps {
  percent: number;
  colorVar?: string;
  height?: number;
  className?: string;
}

export function GrowBar({ percent, colorVar = 'var(--chart-1)', height = 8, className }: GrowBarProps) {
  const reduced = useReducedMotion();
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div
      className={className}
      style={{
        width: '100%',
        height,
        borderRadius: 'var(--radius-pill)',
        background: 'var(--chart-hatch)',
        overflow: 'hidden',
      }}
      aria-hidden="true"
    >
      <motion.div
        initial={reduced ? { width: `${clamped}%` } : { width: '0%' }}
        animate={{ width: `${clamped}%` }}
        transition={{ duration: reduced ? 0 : SA_BASE, ease: SA_EASE }}
        style={{
          height: '100%',
          borderRadius: 'var(--radius-pill)',
          backgroundColor: colorVar,
        }}
      />
    </div>
  );
}
