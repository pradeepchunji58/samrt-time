import type { ReactNode } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { translations, type Lang } from '../i18n/translations';
import type { ThemeMode } from '../types/api';
import styles from './ThemeSwitcher.module.css';

interface ThemeSwitcherProps {
  lang: Lang;
  value: ThemeMode;
  onChange: (mode: ThemeMode) => void;
}

export function ThemeSwitcher({ lang, value, onChange }: ThemeSwitcherProps) {
  const t = translations[lang];
  const options: Array<{ mode: ThemeMode; label: string; icon: ReactNode }> = [
    { mode: 'light', label: t.themeLight, icon: <Sun size={13} aria-hidden="true" /> },
    { mode: 'dark', label: t.themeDark, icon: <Moon size={13} aria-hidden="true" /> },
    { mode: 'system', label: t.themeSystem, icon: <Monitor size={13} aria-hidden="true" /> },
  ];

  return (
    <div className={styles.group} role="radiogroup" aria-label={t.themeGroupLabel}>
      {options.map((opt) => {
        const active = value === opt.mode;
        return (
          <button
            key={opt.mode}
            type="button"
            role="radio"
            aria-checked={active}
            className={`${styles.option} ${active ? styles.active : ''}`}
            onClick={() => onChange(opt.mode)}
          >
            {opt.icon}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
