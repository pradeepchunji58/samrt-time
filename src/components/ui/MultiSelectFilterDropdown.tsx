import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { Button } from './Button';
import styles from './MultiSelectFilterDropdown.module.css';

export interface MultiSelectOption {
  value: string;
  label: string;
}

interface MultiSelectFilterDropdownProps {
  id: string;
  label: string;
  options: MultiSelectOption[];
  selected: string[];
  onApply: (nextSelected: string[]) => void;
  allSummaryText?: string;
  selectedWord?: string;
  searchPlaceholder?: string;
  selectAllLabel?: string;
  clearLabel?: string;
  doneLabel?: string;
  emptyText?: string;
}

export function MultiSelectFilterDropdown({
  id,
  label,
  options,
  selected,
  onApply,
  allSummaryText = 'All',
  selectedWord = 'selected',
  searchPlaceholder = 'Search...',
  selectAllLabel = 'Select All',
  clearLabel = 'Clear',
  doneLabel = 'Done',
  emptyText = 'No matching options',
}: MultiSelectFilterDropdownProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<string[]>(selected);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setDraft(selected);
    }
  }, [selected, open]);

  useEffect(() => {
    if (!open) return;
    setDraft(selected);
    setSearch('');
    const t = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(t);
  }, [open, selected]);

  useEffect(() => {
    if (!open) return;
    function handleOutsideClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setDraft(selected);
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setOpen(false);
        setDraft(selected);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open, selected]);

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => opt.label.toLowerCase().includes(q));
  }, [options, search]);

  const draftSet = useMemo(() => new Set(draft), [draft]);

  function toggleItem(value: string) {
    setDraft((prev) => (prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value]));
  }

  function handleSelectAll() {
    if (search.trim()) {
      const merged = new Set(draft);
      for (const opt of filteredOptions) merged.add(opt.value);
      setDraft(Array.from(merged));
    } else {
      setDraft(options.map((o) => o.value));
    }
  }

  function handleClear() {
    if (search.trim()) {
      const visibleValues = new Set(filteredOptions.map((o) => o.value));
      setDraft((prev) => prev.filter((v) => !visibleValues.has(v)));
    } else {
      setDraft([]);
    }
  }

  function handleDone() {
    onApply(draft);
    setOpen(false);
  }

  const closedSummary = useMemo(() => {
    if (selected.length === 0) return allSummaryText;
    if (selected.length === 1) {
      const match = options.find((o) => o.value === selected[0]);
      return match ? `1 ${selectedWord} (${match.label})` : `1 ${selectedWord}`;
    }
    return `${selected.length} ${selectedWord}`;
  }, [selected, options, allSummaryText, selectedWord]);

  return (
    <div ref={containerRef} className={styles.wrapper}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <button
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`${styles.trigger} ${open ? styles.triggerOpen : ''}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={styles.summaryText}>{closedSummary}</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {selected.length > 0 && <span className={styles.summaryBadge}>{selected.length}</span>}
          <ChevronDown size={15} aria-hidden="true" />
        </span>
      </button>

      {open && (
        <div className={styles.popover} role="dialog" aria-label={label}>
          <div className={styles.stickyTop}>
            <div className={styles.searchWrap}>
              <Search size={14} className={styles.searchIcon} aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="text"
                className={styles.searchInput}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={searchPlaceholder}
                aria-label={`Search ${label}`}
              />
            </div>
            <div className={styles.bulkActions}>
              <div className={styles.linkBtnGroup}>
                <button
                  type="button"
                  className={styles.linkBtn}
                  onClick={handleSelectAll}
                  disabled={filteredOptions.length === 0}
                >
                  {selectAllLabel}
                </button>
                <button
                  type="button"
                  className={styles.linkBtn}
                  onClick={handleClear}
                  disabled={draft.length === 0}
                >
                  {clearLabel}
                </button>
              </div>
              <span className={styles.draftCount}>
                {draft.length > 0 ? `${draft.length} ${selectedWord}` : allSummaryText}
              </span>
            </div>
          </div>

          <div className={styles.scrollList} role="listbox" aria-multiselectable="true">
            {filteredOptions.length === 0 ? (
              <div className={styles.emptyRow}>{emptyText}</div>
            ) : (
              filteredOptions.map((opt) => (
                <label key={opt.value} className={styles.optionRow} title={opt.label}>
                  <input
                    type="checkbox"
                    checked={draftSet.has(opt.value)}
                    onChange={() => toggleItem(opt.value)}
                  />
                  <span className={styles.optionText}>{opt.label}</span>
                </label>
              ))
            )}
          </div>

          <div className={styles.stickyBottom}>
            <span className={styles.footerHint}>
              {draft.length === 0 ? allSummaryText : `${draft.length} ${selectedWord}`}
            </span>
            <Button type="button" size="sm" onClick={handleDone}>
              {doneLabel}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
