export function formatUtcInTimezone(utcIso: string | null | undefined, timeZone: string, lang: 'en' | 'ar'): string {
  if (!utcIso) return '—';
  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-SA' : 'en-GB', {
      timeZone: timeZone || 'Asia/Riyadh',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(utcIso));
  } catch {
    return utcIso;
  }
}

export function formatUtcTimestamp(utcIso: string): string {
  return new Date(utcIso).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}
