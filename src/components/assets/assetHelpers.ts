import type { CSSProperties } from 'react';
import type { AssetColorToken, WarrantyStatusKind } from '../../types/api';

export function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8;') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function formatMoney(val: number | undefined | null, currency = 'SAR'): string {
  if (val === undefined || val === null || Number.isNaN(Number(val))) return '—';
  return `${Number(val).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

export function formatDateShort(iso?: string | null): string {
  if (!iso) return '—';
  return String(iso).slice(0, 10);
}

export function assetBadgeStyle(token: AssetColorToken | string | undefined): CSSProperties {
  const valid: AssetColorToken[] = ['red', 'orange', 'yellow', 'emerald', 'blue', 'indigo', 'amber', 'slate', 'rose', 'teal'];
  const key = valid.includes(token as AssetColorToken) ? (token as AssetColorToken) : 'slate';
  return {
    color: `var(--color-asset-${key})`,
    backgroundColor: `var(--color-asset-${key}-soft)`,
    borderColor: `var(--color-asset-${key}-border)`,
  };
}

export function statusColorToken(status: string): AssetColorToken {
  switch (status) {
    case 'In store':
      return 'blue';
    case 'Deployed':
      return 'emerald';
    case 'Under repair':
      return 'amber';
    case 'Damaged':
      return 'orange';
    case 'Lost':
      return 'red';
    case 'Disposed':
      return 'slate';
    default:
      return 'indigo';
  }
}

export function warrantyLabel(status: WarrantyStatusKind, days: number | null, lang: 'en' | 'ar'): string {
  if (status === 'none' || days === null) return lang === 'ar' ? 'لا يوجد ضمان' : 'No warranty';
  if (status === 'expired') return lang === 'ar' ? `منتهي منذ ${Math.abs(days)} يوم` : `Expired ${Math.abs(days)}d ago`;
  if (days === 0) return lang === 'ar' ? 'ينتهي اليوم' : 'Expires today';
  return lang === 'ar' ? `متبقي ${days} يوم` : `${days}d left`;
}

export function assetQrUrl(qrToken: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/qr/asset/${encodeURIComponent(qrToken)}`;
}

export function interpolateTemplateVars(text: string, vars: Record<string, string>): string {
  let out = text || '';
  for (const [k, v] of Object.entries(vars)) {
    out = out.replaceAll(`{{${k}}}`, v ?? '');
  }
  return out;
}

export function printDocumentNodeWithPortal(cleanupAfterMs = 1500): () => void {
  document.body.setAttribute('data-asset-printing', '1');
  const onAfterPrint = () => {
    document.body.removeAttribute('data-asset-printing');
    window.removeEventListener('afterprint', onAfterPrint);
  };
  window.addEventListener('afterprint', onAfterPrint);
  const timer = window.setTimeout(() => {
    window.print();
  }, 80);
  const fallback = window.setTimeout(() => {
    document.body.removeAttribute('data-asset-printing');
  }, cleanupAfterMs);
  return () => {
    window.clearTimeout(timer);
    window.clearTimeout(fallback);
    window.removeEventListener('afterprint', onAfterPrint);
    document.body.removeAttribute('data-asset-printing');
  };
}
