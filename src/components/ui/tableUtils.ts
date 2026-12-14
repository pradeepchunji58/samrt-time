import type { ReactNode } from 'react';

export type ColumnFilterType = 'text' | 'select' | 'date' | 'none';
export type ColumnSortType = 'text' | 'number' | 'date';
export type SortDirection = 'asc' | 'desc';
export type PageSizeOption = 50 | 100 | 150 | 300 | 350;

export interface FilterOption {
  value: string;
  label: string;
}

export type ColumnFilterValue =
  | { kind: 'text'; value: string }
  | { kind: 'select'; value: string }
  | { kind: 'date'; from?: string; to?: string };

export interface TableColumnMeta<T> {
  key: string;
  header: ReactNode;
  render: (row: T, rowIndex?: number) => ReactNode;
  sortable?: boolean;
  sortType?: ColumnSortType;
  sortValue?: (row: T) => string | number | Date | null | undefined;
  filterType?: ColumnFilterType;
  filterValue?: (row: T) => string | string[] | number | boolean | null | undefined;
  filterOptions?: Array<FilterOption | string>;
  filterPlaceholder?: string;
  searchValue?: (row: T) => string | string[] | number | null | undefined;
  numeric?: boolean;
  align?: 'left' | 'center' | 'right';
  width?: string | number;
  minWidth?: string | number;
}

export const PAGE_SIZE_OPTIONS: readonly PageSizeOption[] = [50, 100, 150, 300, 350] as const;
export const DEFAULT_PAGE_SIZE: PageSizeOption = 50;

let currentTableUserKey = 'anon';

export function setCurrentTableUserKey(userKey: string | null | undefined): void {
  const clean = typeof userKey === 'string' ? userKey.trim() : '';
  currentTableUserKey = clean || 'anon';
}

export function getCurrentTableUserKey(): string {
  return currentTableUserKey;
}

export function normalizePageSize(raw: unknown): PageSizeOption {
  const n = Number(raw);
  if ((PAGE_SIZE_OPTIONS as readonly number[]).includes(n)) {
    return n as PageSizeOption;
  }
  return DEFAULT_PAGE_SIZE;
}

function getStorageKey(tableId: string, userId?: string | null): string {
  const uid = (typeof userId === 'string' && userId.trim()) || currentTableUserKey || 'anon';
  return `sa_table_page_size:${uid}:${tableId}`;
}

function resolveStorage(customStorage?: Pick<Storage, 'getItem' | 'setItem'> | null): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (customStorage) return customStorage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

export function getStoredPageSize(
  tableId: string,
  userId?: string | null,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
): PageSizeOption {
  const store = resolveStorage(storage);
  if (!store) return DEFAULT_PAGE_SIZE;
  try {
    const raw = store.getItem(getStorageKey(tableId, userId));
    return raw ? normalizePageSize(raw) : DEFAULT_PAGE_SIZE;
  } catch {
    return DEFAULT_PAGE_SIZE;
  }
}

export function saveStoredPageSize(
  tableId: string,
  pageSize: number,
  userId?: string | null,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
): PageSizeOption {
  const normalized = normalizePageSize(pageSize);
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(getStorageKey(tableId, userId), String(normalized));
    } catch {
      // ignore quota/private mode errors
    }
  }
  return normalized;
}

export function isNonDataColumn<T>(col: TableColumnMeta<T>): boolean {
  const key = (col.key || '').toLowerCase();
  if (key === 'actions' || key === 'action' || key === 'select' || key === 'sno' || key === 'index') {
    return true;
  }
  return col.sortable === false && col.filterType === 'none';
}

export function resolveColumnSortable<T>(col: TableColumnMeta<T>): boolean {
  if (col.sortable !== undefined) return col.sortable;
  if (isNonDataColumn(col)) return false;
  return true;
}

export function resolveColumnFilterType<T>(col: TableColumnMeta<T>): ColumnFilterType {
  if (col.filterType) return col.filterType;
  if (isNonDataColumn(col)) return 'none';
  return 'text';
}

export function parseNumericValue(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(trimmed)) return null;
  const withoutCurrency = trimmed
    .replace(/^(?:SAR|USD|AED|EUR|GBP|OMR|BHD|QAR|KWD|EGP|JOD|INR)\b\s*/i, '')
    .replace(/\s*(?:SAR|USD|AED|EUR|GBP|OMR|BHD|QAR|KWD|EGP|JOD|INR|%)\s*$/i, '')
    .replace(/^[$€£¥﷼]\s*/, '')
    .replace(/,/g, '')
    .trim();
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(withoutCurrency)) {
    return null;
  }
  const num = Number(withoutCurrency);
  return Number.isFinite(num) ? num : null;
}

export function parseDateTimestamp(raw: unknown): number | null {
  if (raw instanceof Date) {
    const t = raw.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/[-/T:]/.test(trimmed)) return null;
  const ts = Date.parse(trimmed);
  return Number.isNaN(ts) ? null : ts;
}

function extractRawField<T>(row: T, key: string): unknown {
  if (row && typeof row === 'object' && key in (row as Record<string, unknown>)) {
    return (row as Record<string, unknown>)[key];
  }
  return undefined;
}

function getColumnFilterValues<T>(col: TableColumnMeta<T>, row: T): string[] {
  const raw = col.filterValue
    ? col.filterValue(row)
    : col.searchValue
      ? col.searchValue(row)
      : col.sortValue
        ? col.sortValue(row)
        : extractRawField(row, col.key);
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (raw instanceof Date) return [raw.toISOString()];
  const s = String(raw);
  return s ? [s] : [];
}

function getColumnFilterText<T>(col: TableColumnMeta<T>, row: T): string {
  return getColumnFilterValues(col, row).join(' ');
}

function getColumnSearchText<T>(col: TableColumnMeta<T>, row: T): string {
  const parts: string[] = [];
  if (col.searchValue) {
    const v = col.searchValue(row);
    if (Array.isArray(v)) parts.push(...v.map(String));
    else if (v !== null && v !== undefined) parts.push(String(v));
  }
  if (col.filterValue) {
    const v = col.filterValue(row);
    if (Array.isArray(v)) parts.push(...v.map(String));
    else if (v !== null && v !== undefined) parts.push(String(v));
  }
  if (col.sortValue) {
    const v = col.sortValue(row);
    if (v !== null && v !== undefined) parts.push(v instanceof Date ? v.toISOString() : String(v));
  }
  if (parts.length === 0) {
    const fallback = extractRawField(row, col.key);
    if (fallback !== null && fallback !== undefined) {
      parts.push(String(fallback));
    } else {
      const rendered = col.render(row);
      if (typeof rendered === 'string' || typeof rendered === 'number') {
        parts.push(String(rendered));
      }
    }
  }
  return parts.join(' ');
}

export function buildDerivedFilterOptions<T>(col: TableColumnMeta<T>, rows: T[]): FilterOption[] {
  if (Array.isArray(col.filterOptions) && col.filterOptions.length > 0) {
    return col.filterOptions.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
  }
  const seen = new Map<string, FilterOption>();
  for (const row of rows) {
    const vals = getColumnFilterValues(col, row);
    for (const rawVal of vals) {
      const val = rawVal.trim();
      if (!val) continue;
      const norm = val.toLowerCase();
      if (!seen.has(norm)) {
        seen.set(norm, { value: val, label: val });
      }
    }
  }
  return Array.from(seen.values()).sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }),
  );
}

function toIsoDateOnly(raw: string): string {
  const trimmed = raw.trim();
  const isoMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const ts = parseDateTimestamp(trimmed);
  if (ts === null) return '';
  return new Date(ts).toISOString().slice(0, 10);
}

export function filterTableRows<T>(
  rows: T[],
  columns: TableColumnMeta<T>[],
  search: string,
  columnFilters: Record<string, ColumnFilterValue>,
): T[] {
  const q = (search || '').trim().toLowerCase();
  const activeFilters = Object.entries(columnFilters || {}).filter(([, fv]) => {
    if (!fv) return false;
    if (fv.kind === 'date') return Boolean(fv.from || fv.to);
    return Boolean(fv.value && fv.value.trim());
  });

  if (!q && activeFilters.length === 0) {
    return rows;
  }

  const colMap = new Map<string, TableColumnMeta<T>>();
  for (const col of columns) {
    colMap.set(col.key, col);
  }
  const dataCols = columns.filter((c) => !isNonDataColumn(c));

  return rows.filter((row) => {
    if (q) {
      const matchesGlobal = dataCols.some((col) => getColumnSearchText(col, row).toLowerCase().includes(q));
      if (!matchesGlobal) return false;
    }

    for (const [colKey, fv] of activeFilters) {
      const col = colMap.get(colKey);
      if (!col) continue;
      const cellValues = getColumnFilterValues(col, row);
      const cellText = cellValues.join(' ').trim();
      if (fv.kind === 'text') {
        const needle = fv.value.trim().toLowerCase();
        if (!cellText.toLowerCase().includes(needle)) return false;
      } else if (fv.kind === 'select') {
        const needle = fv.value.trim().toLowerCase();
        if (!cellValues.some((v) => v.trim().toLowerCase() === needle)) return false;
      } else if (fv.kind === 'date') {
        const dateOnly = toIsoDateOnly(cellText);
        if (!dateOnly) return false;
        if (fv.from && dateOnly < fv.from) return false;
        if (fv.to && dateOnly > fv.to) return false;
      }
    }

    return true;
  });
}

export function sortTableRows<T>(
  rows: T[],
  columns: TableColumnMeta<T>[],
  sortBy: string | null,
  sortDir: SortDirection | null,
): T[] {
  if (!sortBy || !sortDir) {
    return [...rows];
  }
  const col = columns.find((c) => c.key === sortBy);
  if (!col) return [...rows];

  const mult = sortDir === 'desc' ? -1 : 1;
  const sortType = col.sortType ?? (col.numeric ? 'number' : undefined);

  const getRaw = (row: T): unknown => {
    if (col.sortValue) return col.sortValue(row);
    if (col.filterValue) return col.filterValue(row);
    return extractRawField(row, col.key);
  };

  return [...rows].sort((a, b) => {
    const va = getRaw(a);
    const vb = getRaw(b);

    const aEmpty = va === null || va === undefined || va === '';
    const bEmpty = vb === null || vb === undefined || vb === '';
    if (aEmpty && bEmpty) return 0;
    if (aEmpty) return 1;
    if (bEmpty) return -1;

    if (sortType === 'number') {
      const na = parseNumericValue(va);
      const nb = parseNumericValue(vb);
      if (na !== null && nb !== null) {
        return (na - nb) * mult;
      }
    }

    if (sortType === 'date') {
      const ta = parseDateTimestamp(va);
      const tb = parseDateTimestamp(vb);
      if (ta !== null && tb !== null) {
        return (ta - tb) * mult;
      }
    }

    if (!sortType) {
      const na = parseNumericValue(va);
      const nb = parseNumericValue(vb);
      if (na !== null && nb !== null) {
        return (na - nb) * mult;
      }
    }

    return String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' }) * mult;
  });
}

export function buildPageNumbers(currentPage: number, totalPages: number): Array<number | 'ellipsis'> {
  if (totalPages <= 1) return [1];
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const page = Math.min(Math.max(1, currentPage), totalPages);
  const pages = new Set<number>([1, totalPages, page]);

  if (page <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  } else if (page >= totalPages - 2) {
    pages.add(totalPages - 3);
    pages.add(totalPages - 2);
    pages.add(totalPages - 1);
  } else {
    pages.add(page - 1);
    pages.add(page + 1);
  }

  const sorted = Array.from(pages)
    .filter((p) => p >= 1 && p <= totalPages)
    .sort((a, b) => a - b);

  const out: Array<number | 'ellipsis'> = [];
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    if (i > 0) {
      const prev = sorted[i - 1];
      if (p - prev === 2) {
        out.push(prev + 1);
      } else if (p - prev > 2) {
        out.push('ellipsis');
      }
    }
    out.push(p);
  }
  return out;
}
