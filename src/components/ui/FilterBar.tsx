import type { ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import styles from './SharedPrimitives.module.css';

export interface FilterSelectOption {
  value: string;
  label: string;
}

export interface FilterSelectConfig {
  id: string;
  label: string;
  value: string;
  options: FilterSelectOption[];
  onChange: (value: string) => void;
}

export interface ActiveFilterChip {
  key: string;
  label: string;
  onRemove: () => void;
}

export interface FilterBarProps {
  searchValue?: string;
  searchPlaceholder?: string;
  onSearchChange?: (value: string) => void;
  selects?: FilterSelectConfig[];
  chips?: ActiveFilterChip[];
  actions?: ReactNode;
  className?: string;
}

export function FilterBar({
  searchValue,
  searchPlaceholder = 'Search...',
  onSearchChange,
  selects = [],
  chips = [],
  actions,
  className = '',
}: FilterBarProps) {
  return (
    <div className={`${styles.filterBar} ${className}`}>
      <div className={styles.filterRow}>
        {onSearchChange && (
          <div className={styles.filterSearchWrap}>
            <Search size={15} className={styles.filterSearchIcon} aria-hidden="true" />
            <input
              type="search"
              value={searchValue ?? ''}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className={styles.filterSearchInput}
            />
          </div>
        )}
        {selects.length > 0 && (
          <div className={styles.filterSelects}>
            {selects.map((sel) => (
              <select
                key={sel.id}
                aria-label={sel.label}
                className={styles.filterSelect}
                value={sel.value}
                onChange={(e) => sel.onChange(e.target.value)}
              >
                {sel.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            ))}
          </div>
        )}
        {actions}
      </div>
      {chips.length > 0 && (
        <div className={styles.filterChipsRow}>
          {chips.map((chip) => (
            <span key={chip.key} className={styles.filterChip}>
              <span>{chip.label}</span>
              <button
                type="button"
                className={styles.filterChipRemove}
                onClick={chip.onRemove}
                aria-label={`Remove ${chip.label}`}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
