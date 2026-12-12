import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import styles from './Table.module.css';
import {
  buildDerivedFilterOptions,
  buildPageNumbers,
  DEFAULT_PAGE_SIZE,
  filterTableRows,
  getCurrentTableUserKey,
  getStoredPageSize,
  isNonDataColumn,
  normalizePageSize,
  PAGE_SIZE_OPTIONS,
  resolveColumnFilterType,
  resolveColumnSortable,
  saveStoredPageSize,
  sortTableRows,
  type ColumnFilterValue,
  type FilterOption,
  type PageSizeOption,
  type SortDirection,
  type TableColumnMeta,
} from './tableUtils';

export type {
  ColumnFilterType,
  ColumnFilterValue,
  ColumnSortType,
  FilterOption,
  PageSizeOption,
  SortDirection,
} from './tableUtils';
export { PAGE_SIZE_OPTIONS, DEFAULT_PAGE_SIZE, getStoredPageSize, saveStoredPageSize } from './tableUtils';

export type Column<T> = TableColumnMeta<T>;

export interface TableServerStateChange {
  page: number;
  pageSize: number;
  sortBy: string | null;
  sortDir: SortDirection | null;
  search: string;
  columnFilters: Record<string, ColumnFilterValue>;
}

export interface TableServerMode {
  total: number;
  page: number;
  pageSize: number;
  sortBy?: string | null;
  sortDir?: SortDirection | null;
  search?: string;
  columnFilters?: Record<string, ColumnFilterValue>;
  selectOptionsByCol?: Record<string, Array<FilterOption | string>>;
  onStateChange: (next: TableServerStateChange) => void;
}

export interface TableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  emptyText: string;
  loading?: boolean;
  loadingText?: string;
  tableId?: string;
  userId?: string;
  searchPlaceholder?: string;
  defaultPageSize?: PageSizeOption;
  defaultSort?: { key: string; dir: SortDirection } | null;
  hideToolbar?: boolean;
  hidePagination?: boolean;
  serverMode?: TableServerMode;
}

interface SearchableFilterSelectProps {
  value: string;
  options: FilterOption[];
  placeholder: string;
  allLabel: string;
  searchPlaceholder: string;
  noMatchesLabel: string;
  onChange: (next: string) => void;
}

function SearchableFilterSelect({
  value,
  options,
  placeholder,
  allLabel,
  searchPlaceholder,
  noMatchesLabel,
  onChange,
}: SearchableFilterSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({ top: 0, left: 0, width: 220 });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selectedLabel = useMemo(() => {
    if (!value) return '';
    return options.find((o) => o.value.toLowerCase() === value.toLowerCase())?.label || value;
  }, [options, value]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) => opt.label.toLowerCase().includes(q) || opt.value.toLowerCase().includes(q),
    );
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const btn = triggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const width = Math.max(210, Math.min(280, rect.width + 40));
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left));
      const spaceBelow = window.innerHeight - rect.bottom;
      const top = spaceBelow >= 230 ? rect.bottom + 4 : Math.max(8, rect.top - 230);
      setPos({ top, left, width });
    };
    updatePosition();
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 0);

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`${styles.selectTrigger} ${value ? styles.selectTriggerActive : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={selectedLabel || placeholder}
        onClick={() => {
          setQuery('');
          setOpen((prev) => !prev);
        }}
      >
        <span className={styles.selectTriggerLabel}>{selectedLabel || placeholder}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={popoverRef}
          className={styles.selectPopover}
          style={{ top: pos.top, left: pos.left, width: pos.width }}
          role="listbox"
        >
          <input
            ref={searchInputRef}
            type="text"
            className={styles.selectSearchInput}
            placeholder={searchPlaceholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className={styles.selectOptionsList}>
            <button
              type="button"
              className={`${styles.selectOptionBtn} ${!value ? styles.selectOptionBtnActive : ''}`}
              onClick={() => {
                onChange('');
                setOpen(false);
              }}
            >
              <span>{allLabel}</span>
              {!value && <Check size={13} aria-hidden="true" />}
            </button>
            {filteredOptions.length === 0 ? (
              <div className={styles.selectEmpty}>{noMatchesLabel}</div>
            ) : (
              filteredOptions.map((opt) => {
                const active = value.toLowerCase() === opt.value.toLowerCase();
                return (
                  <button
                    key={opt.value}
                    type="button"
                    className={`${styles.selectOptionBtn} ${active ? styles.selectOptionBtnActive : ''}`}
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                  >
                    <span>{opt.label}</span>
                    {active && <Check size={13} aria-hidden="true" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </>
  );
}

export function Table<T>({
  columns,
  rows,
  rowKey,
  emptyText,
  loading,
  loadingText,
  tableId,
  userId,
  searchPlaceholder,
  defaultPageSize,
  defaultSort = null,
  hideToolbar = false,
  hidePagination = false,
  serverMode,
}: TableProps<T>) {
  const reactId = useId();
  const isAr = typeof document !== 'undefined' && document.documentElement.lang === 'ar';
  const effectiveUserId = userId || getCurrentTableUserKey();
  const derivedTableId = useMemo(
    () => tableId || `tbl:${columns.map((c) => c.key).join('|')}` || reactId,
    [tableId, columns, reactId],
  );

  // Client-mode local states
  const [localSearch, setLocalSearch] = useState('');
  const [localFilters, setLocalFilters] = useState<Record<string, ColumnFilterValue>>({});
  const [localSortBy, setLocalSortBy] = useState<string | null>(defaultSort?.key ?? null);
  const [localSortDir, setLocalSortDir] = useState<SortDirection | null>(defaultSort?.dir ?? null);
  const [localPage, setLocalPage] = useState(1);
  const [localPageSize, setLocalPageSize] = useState<PageSizeOption>(() => {
    if (defaultPageSize) return normalizePageSize(defaultPageSize);
    return getStoredPageSize(derivedTableId, effectiveUserId);
  });

  // Sync per-user stored pageSize when user or tableId changes
  useEffect(() => {
    if (defaultPageSize) return;
    const stored = getStoredPageSize(derivedTableId, effectiveUserId);
    setLocalPageSize(stored);
    if (serverMode && stored !== serverMode.pageSize) {
      serverMode.onStateChange({
        page: 1,
        pageSize: stored,
        sortBy: serverMode.sortBy ?? null,
        sortDir: serverMode.sortDir ?? null,
        search: serverMode.search ?? '',
        columnFilters: serverMode.columnFilters ?? {},
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derivedTableId, effectiveUserId]);

  const activeSearch = serverMode ? (serverMode.search ?? '') : localSearch;
  const activeFilters = serverMode ? (serverMode.columnFilters ?? {}) : localFilters;
  const activeSortBy = serverMode ? (serverMode.sortBy ?? null) : localSortBy;
  const activeSortDir = serverMode ? (serverMode.sortDir ?? null) : localSortDir;
  const activePageSize = serverMode ? normalizePageSize(serverMode.pageSize) : localPageSize;

  const hasFilterableColumn = useMemo(
    () => columns.some((c) => resolveColumnFilterType(c) !== 'none'),
    [columns],
  );

  const selectOptionsMap = useMemo(() => {
    const out: Record<string, FilterOption[]> = {};
    for (const col of columns) {
      if (resolveColumnFilterType(col) !== 'select') continue;
      const serverOpts = serverMode?.selectOptionsByCol?.[col.key];
      if (Array.isArray(serverOpts) && serverOpts.length > 0) {
        out[col.key] = serverOpts.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
      } else {
        out[col.key] = buildDerivedFilterOptions(col, rows);
      }
    }
    return out;
  }, [columns, rows, serverMode?.selectOptionsByCol]);

  const hasActiveFilters = useMemo(() => {
    if (activeSearch.trim()) return true;
    return Object.values(activeFilters).some((fv) => {
      if (!fv) return false;
      if (fv.kind === 'date') return Boolean(fv.from || fv.to);
      return Boolean(fv.value && fv.value.trim());
    });
  }, [activeSearch, activeFilters]);

  // Process ALL rows before pagination in client mode
  const filteredRows = useMemo(() => {
    if (serverMode) return rows;
    return filterTableRows(rows, columns, localSearch, localFilters);
  }, [serverMode, rows, columns, localSearch, localFilters]);

  const sortedRows = useMemo(() => {
    if (serverMode) return filteredRows;
    return sortTableRows(filteredRows, columns, localSortBy, localSortDir);
  }, [serverMode, filteredRows, columns, localSortBy, localSortDir]);

  const totalRecords = serverMode ? serverMode.total : sortedRows.length;
  const totalPages = Math.max(1, Math.ceil(totalRecords / activePageSize));
  const rawPage = serverMode ? serverMode.page : localPage;
  const safePage = hidePagination ? 1 : Math.min(Math.max(1, rawPage), totalPages);

  const visibleRows = useMemo(() => {
    if (serverMode || hidePagination) return sortedRows;
    const start = (safePage - 1) * activePageSize;
    return sortedRows.slice(start, start + activePageSize);
  }, [serverMode, hidePagination, sortedRows, safePage, activePageSize]);

  const startIndex = totalRecords === 0 ? 0 : (safePage - 1) * activePageSize + 1;
  const endIndex = totalRecords === 0 ? 0 : Math.min(totalRecords, (safePage - 1) * activePageSize + visibleRows.length);

  function emitServerUpdate(patch: Partial<TableServerStateChange>) {
    if (!serverMode) return;
    serverMode.onStateChange({
      page: patch.page ?? serverMode.page,
      pageSize: patch.pageSize ?? serverMode.pageSize,
      sortBy: patch.sortBy !== undefined ? patch.sortBy : (serverMode.sortBy ?? null),
      sortDir: patch.sortDir !== undefined ? patch.sortDir : (serverMode.sortDir ?? null),
      search: patch.search !== undefined ? patch.search : (serverMode.search ?? ''),
      columnFilters: patch.columnFilters !== undefined ? patch.columnFilters : (serverMode.columnFilters ?? {}),
    });
  }

  function handleSortCycle(colKey: string) {
    let nextSortBy: string | null = colKey;
    let nextSortDir: SortDirection | null = 'asc';
    if (activeSortBy === colKey && activeSortDir === 'asc') {
      nextSortDir = 'desc';
    } else if (activeSortBy === colKey && activeSortDir === 'desc') {
      nextSortBy = null;
      nextSortDir = null;
    }
    if (serverMode) {
      emitServerUpdate({ sortBy: nextSortBy, sortDir: nextSortDir });
    } else {
      setLocalSortBy(nextSortBy);
      setLocalSortDir(nextSortDir);
    }
  }

  function handleGlobalSearchChange(nextSearch: string) {
    if (serverMode) {
      emitServerUpdate({ search: nextSearch, page: 1 });
    } else {
      setLocalSearch(nextSearch);
      setLocalPage(1);
    }
  }

  function handleColumnFilterChange(colKey: string, nextVal: ColumnFilterValue | null) {
    const nextMap = { ...activeFilters };
    const shouldDelete =
      !nextVal ||
      (nextVal.kind === 'date' ? !nextVal.from && !nextVal.to : !nextVal.value.trim());
    if (shouldDelete) {
      delete nextMap[colKey];
    } else {
      nextMap[colKey] = nextVal;
    }

    if (serverMode) {
      emitServerUpdate({ columnFilters: nextMap, page: 1 });
    } else {
      setLocalFilters(nextMap);
      setLocalPage(1);
    }
  }

  function handleClearFilters() {
    if (serverMode) {
      emitServerUpdate({ search: '', columnFilters: {}, page: 1 });
    } else {
      setLocalSearch('');
      setLocalFilters({});
      setLocalPage(1);
    }
  }

  function handlePageChange(nextPage: number) {
    const clamped = Math.min(Math.max(1, nextPage), totalPages);
    if (serverMode) {
      emitServerUpdate({ page: clamped });
    } else {
      setLocalPage(clamped);
    }
  }

  function handlePageSizeChange(rawSize: number) {
    const saved = saveStoredPageSize(derivedTableId, rawSize, effectiveUserId);
    if (serverMode) {
      emitServerUpdate({ pageSize: saved, page: 1 });
    } else {
      setLocalPageSize(saved);
      setLocalPage(1);
    }
  }

  const pageNumbers = useMemo(() => buildPageNumbers(safePage, totalPages), [safePage, totalPages]);

  return (
    <div className={styles.container}>
      {!hideToolbar && (
        <div className={styles.toolbar}>
          <div className={styles.searchWrap}>
            <Search size={14} className={styles.searchIcon} aria-hidden="true" />
            <input
              type="text"
              className={styles.globalSearch}
              value={activeSearch}
              onChange={(e) => handleGlobalSearchChange(e.target.value)}
              placeholder={
                searchPlaceholder ||
                (isAr ? 'بحث في جميع الأعمدة...' : 'Search all columns...')
              }
              aria-label={isAr ? 'بحث في جميع الأعمدة' : 'Search all columns'}
            />
            {activeSearch && (
              <button
                type="button"
                className={styles.searchClearBtn}
                onClick={() => handleGlobalSearchChange('')}
                title={isAr ? 'مسح البحث' : 'Clear search'}
                aria-label={isAr ? 'مسح البحث' : 'Clear search'}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>

          <div className={styles.toolbarRight}>
            <button
              type="button"
              className={styles.clearBtn}
              disabled={!hasActiveFilters}
              onClick={handleClearFilters}
            >
              <X size={13} aria-hidden="true" />
              {isAr ? 'مسح الفلاتر' : 'Clear Filters'}
            </button>
          </div>
        </div>
      )}

      <div className={styles.wrapper}>
        <table className={styles.table}>
          <thead>
            <tr className={styles.headerRow}>
              {columns.map((col) => {
                const canSort = resolveColumnSortable(col);
                const isAsc = activeSortBy === col.key && activeSortDir === 'asc';
                const isDesc = activeSortBy === col.key && activeSortDir === 'desc';
                const thClass = col.numeric ? styles.numeric : col.align === 'center' ? styles.center : '';
                const thStyle =
                  col.width || col.minWidth
                    ? { width: col.width, minWidth: col.minWidth }
                    : undefined;

                return (
                  <th
                    key={col.key}
                    className={thClass}
                    style={thStyle}
                    aria-sort={isAsc ? 'ascending' : isDesc ? 'descending' : 'none'}
                  >
                    {canSort ? (
                      <button
                        type="button"
                        className={`${styles.sortBtn} ${col.numeric ? styles.sortBtnNumeric : ''}`}
                        onClick={() => handleSortCycle(col.key)}
                        title={
                          isAsc
                            ? isAr ? 'مرتب تصاعدياً — انقر للتنازلي' : 'Sorted ascending — click for descending'
                            : isDesc
                              ? isAr ? 'مرتب تنازلياً — انقر لإلغاء الترتيب' : 'Sorted descending — click for original order'
                              : isAr ? 'انقر للترتيب تصاعدياً' : 'Click to sort ascending'
                        }
                      >
                        <span>{col.header}</span>
                        <span className={styles.sortArrows} aria-hidden="true">
                          <ChevronUp
                            size={11}
                            strokeWidth={2.5}
                            className={`${styles.sortArrow} ${isAsc ? styles.sortArrowActive : ''}`}
                          />
                          <ChevronDown
                            size={11}
                            strokeWidth={2.5}
                            className={`${styles.sortArrow} ${isDesc ? styles.sortArrowActive : ''}`}
                          />
                        </span>
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                );
              })}
            </tr>

            {hasFilterableColumn && (
              <tr className={styles.filterRow}>
                {columns.map((col) => {
                  const fType = resolveColumnFilterType(col);
                  const currentFilter = activeFilters[col.key];
                  const isData = !isNonDataColumn(col);

                  if (!isData || fType === 'none') {
                    return <th key={`${col.key}-filter`} />;
                  }

                  if (fType === 'date') {
                    const fromVal = currentFilter?.kind === 'date' ? currentFilter.from || '' : '';
                    const toVal = currentFilter?.kind === 'date' ? currentFilter.to || '' : '';
                    return (
                      <th key={`${col.key}-filter`}>
                        <div className={styles.filterDateRange}>
                          <input
                            type="date"
                            className={styles.filterDateInput}
                            value={fromVal}
                            aria-label={`${typeof col.header === 'string' ? col.header : col.key} from`}
                            title={isAr ? 'من تاريخ' : 'From date'}
                            onChange={(e) =>
                              handleColumnFilterChange(col.key, {
                                kind: 'date',
                                from: e.target.value,
                                to: toVal,
                              })
                            }
                          />
                          <input
                            type="date"
                            className={styles.filterDateInput}
                            value={toVal}
                            aria-label={`${typeof col.header === 'string' ? col.header : col.key} to`}
                            title={isAr ? 'إلى تاريخ' : 'To date'}
                            onChange={(e) =>
                              handleColumnFilterChange(col.key, {
                                kind: 'date',
                                from: fromVal,
                                to: e.target.value,
                              })
                            }
                          />
                        </div>
                      </th>
                    );
                  }

                  if (fType === 'select') {
                    const selectedVal = currentFilter?.kind === 'select' ? currentFilter.value : '';
                    const opts = selectOptionsMap[col.key] || [];
                    return (
                      <th key={`${col.key}-filter`}>
                        <SearchableFilterSelect
                          value={selectedVal}
                          options={opts}
                          placeholder={col.filterPlaceholder || (isAr ? 'الكل' : 'All...')}
                          allLabel={isAr ? 'الكل (إلغاء)' : 'All (Clear)'}
                          searchPlaceholder={isAr ? 'ابحث في القائمة...' : 'Type to search...'}
                          noMatchesLabel={isAr ? 'لا توجد نتائج' : 'No matches'}
                          onChange={(next) =>
                            handleColumnFilterChange(
                              col.key,
                              next ? { kind: 'select', value: next } : null,
                            )
                          }
                        />
                      </th>
                    );
                  }

                  const textVal = currentFilter?.kind === 'text' ? currentFilter.value : '';
                  return (
                    <th key={`${col.key}-filter`}>
                      <input
                        type="text"
                        className={styles.filterInput}
                        value={textVal}
                        placeholder={col.filterPlaceholder || (isAr ? 'تصفية...' : 'Filter...')}
                        aria-label={`Filter ${typeof col.header === 'string' ? col.header : col.key}`}
                        onChange={(e) =>
                          handleColumnFilterChange(col.key, {
                            kind: 'text',
                            value: e.target.value,
                          })
                        }
                      />
                    </th>
                  );
                })}
              </tr>
            )}
          </thead>

          <tbody>
            {loading && visibleRows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className={styles.empty}>
                  {loadingText || (isAr ? 'جارٍ التحميل...' : 'Loading...')}
                </td>
              </tr>
            ) : visibleRows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className={styles.empty}>
                  {emptyText}
                </td>
              </tr>
            ) : (
              visibleRows.map((row, idx) => (
                <tr key={rowKey(row)}>
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={
                        col.numeric
                          ? styles.numeric
                          : col.align === 'center'
                            ? styles.center
                            : ''
                      }
                    >
                      {col.render(row, (safePage - 1) * activePageSize + idx)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {!hidePagination && (
        <div className={styles.paginationBar}>
          <div className={styles.showingText}>
            {isAr
              ? `عرض ${startIndex} إلى ${endIndex} من ${totalRecords}`
              : `Showing ${startIndex} to ${endIndex} of ${totalRecords}`}
          </div>

          <div className={styles.paginationRight}>
            <label className={styles.pageSizeLabel}>
              <span>{isAr ? 'سجلات لكل صفحة:' : 'Records per page:'}</span>
              <select
                className={styles.pageSizeSelect}
                value={activePageSize}
                onChange={(e) => handlePageSizeChange(Number(e.target.value))}
                aria-label={isAr ? 'سجلات لكل صفحة' : 'Records per page'}
              >
                {PAGE_SIZE_OPTIONS.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz}
                  </option>
                ))}
              </select>
            </label>

            <div className={styles.pageButtons}>
              <button
                type="button"
                className={styles.pageBtn}
                disabled={safePage <= 1 || loading}
                onClick={() => handlePageChange(1)}
              >
                {isAr ? 'الأولى' : 'First'}
              </button>
              <button
                type="button"
                className={styles.pageBtn}
                disabled={safePage <= 1 || loading}
                onClick={() => handlePageChange(safePage - 1)}
              >
                {isAr ? 'السابق' : 'Previous'}
              </button>

              {pageNumbers.map((item, i) =>
                item === 'ellipsis' ? (
                  <span key={`el-${i}`} className={styles.ellipsis}>
                    ...
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    className={`${styles.pageBtn} ${item === safePage ? styles.pageBtnActive : ''}`}
                    disabled={loading}
                    onClick={() => handlePageChange(item)}
                  >
                    {item}
                  </button>
                ),
              )}

              <button
                type="button"
                className={styles.pageBtn}
                disabled={safePage >= totalPages || loading}
                onClick={() => handlePageChange(safePage + 1)}
              >
                {isAr ? 'التالي' : 'Next'}
              </button>
              <button
                type="button"
                className={styles.pageBtn}
                disabled={safePage >= totalPages || loading}
                onClick={() => handlePageChange(totalPages)}
              >
                {isAr ? 'الأخيرة' : 'Last'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
