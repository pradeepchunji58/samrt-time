import { getConfiguredCompanyCode } from '../config/runtime';

export type ThemeMode = 'light' | 'dark' | 'system';

export const THEME_STORAGE_KEY = 'sa_theme';
export const LAST_REAL_COMPANY_KEY = 'sa_last_real_company_code';
export const DEMO_CODE = 'DEMO';

export function isValidThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function getStoredThemeMode(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isValidThemeMode(raw)) return raw;
  } catch {
    // Ignore storage access failures in restricted frames
  }
  return 'system';
}

export function setStoredThemeMode(mode: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore storage access failures
  }
}

export function resolveEffectiveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode;
  try {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // Default to light if matchMedia unavailable
  }
  return 'light';
}

export function applyThemeMode(mode: ThemeMode): 'light' | 'dark' {
  const effective = resolveEffectiveTheme(mode);
  const root = document.documentElement;
  root.setAttribute('data-theme', effective);
  root.setAttribute('data-theme-mode', mode);
  root.classList.toggle('dark', effective === 'dark');
  root.style.colorScheme = effective;
  return effective;
}

export function subscribeSystemTheme(onChange: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }
  mq.addListener(onChange);
  return () => mq.removeListener(onChange);
}

export function getInitialLoginCompanyCode(): string {
  try {
    const saved = window.localStorage.getItem(LAST_REAL_COMPANY_KEY);
    if (saved && saved.trim()) {
      return saved.trim().toUpperCase();
    }
  } catch {
    // Ignore storage errors
  }
  const configured = getConfiguredCompanyCode();
  if (configured && configured.trim()) {
    return configured.trim().toUpperCase();
  }
  return DEMO_CODE;
}

export function saveLastRealCompanyCode(rawCode: string): void {
  const normalized = rawCode.trim().toUpperCase();
  if (!normalized || normalized === DEMO_CODE) return;
  try {
    window.localStorage.setItem(LAST_REAL_COMPANY_KEY, normalized);
  } catch {
    // Ignore storage errors
  }
}
