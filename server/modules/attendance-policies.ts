import crypto from 'node:crypto';
import QRCode from 'qrcode';
import type {
  Company,
  CompanyShift,
  EarlyCheckoutReasonMode,
  PunchChannel,
  WorkSite,
} from '../store.ts';
import { getLocalMinutesOfDay } from './attendance_engine.ts';
import { parseTimeToMinutes } from './scheduling.ts';

export const VALID_PUNCH_CHANNELS: PunchChannel[] = ['web', 'mobile', 'qr'];
export const DEFAULT_PUNCH_CHANNELS: PunchChannel[] = ['web', 'mobile', 'qr'];

export function parseAllowedPunchSources(
  raw: unknown,
  fallback?: PunchChannel[],
): PunchChannel[] | undefined {
  if (raw === undefined) return fallback;
  if (!Array.isArray(raw)) {
    throw new Error('allowedPunchSources must be an array of web, mobile, or qr');
  }
  const normalized = Array.from(
    new Set(
      raw
        .map((v) => String(v).trim().toLowerCase())
        .filter((v): v is PunchChannel => v === 'web' || v === 'mobile' || v === 'qr'),
    ),
  );
  if (normalized.length === 0) {
    throw new Error('At least one punch channel (web, mobile, or qr) must remain allowed');
  }
  return normalized;
}

export function resolveEffectivePunchSources(params: {
  site?: WorkSite | null;
  shift?: CompanyShift | null;
  company?: Company | null;
}): PunchChannel[] {
  const { site, shift, company } = params;
  if (site?.allowedPunchSources && site.allowedPunchSources.length > 0) {
    return [...site.allowedPunchSources];
  }
  if (shift?.allowedPunchSources && shift.allowedPunchSources.length > 0) {
    return [...shift.allowedPunchSources];
  }
  if (company?.allowedPunchSources && company.allowedPunchSources.length > 0) {
    return [...company.allowedPunchSources];
  }
  return [...DEFAULT_PUNCH_CHANNELS];
}

export function resolveEarlyCheckoutMode(company?: Company | null): EarlyCheckoutReasonMode {
  const mode = company?.earlyCheckoutReasonMode;
  if (mode === 'always' || mode === 'never' || mode === 'early_only') return mode;
  return 'never';
}

export function isCheckOutBeforeShiftEnd(params: {
  checkOutTimeUtc: string;
  timeZone: string;
  shiftStartLocal: string;
  shiftEndLocal: string;
  crossMidnight?: boolean;
}): boolean {
  const { checkOutTimeUtc, timeZone, shiftStartLocal, shiftEndLocal, crossMidnight } = params;
  const startMin = parseTimeToMinutes(shiftStartLocal || '08:30');
  let endMin = parseTimeToMinutes(shiftEndLocal || '17:00');
  const { minutes: rawNowMin } = getLocalMinutesOfDay(checkOutTimeUtc, timeZone || 'Asia/Riyadh');
  let nowMin = rawNowMin;
  if (crossMidnight || endMin < startMin) {
    endMin += 1440;
    if (nowMin < startMin) {
      nowMin += 1440;
    }
  }
  return nowMin < endMin;
}

export function generateQrSecretToken(): string {
  return crypto.randomBytes(18).toString('base64url');
}

export function buildWorkSiteQrPayload(site: WorkSite): string {
  const secret = site.qrSecret || '';
  return `sa-qr://${site.id}:${secret}`;
}

export function verifyWorkSiteQrToken(site: WorkSite, rawToken: string): boolean {
  if (!site.qrSecret || !rawToken || typeof rawToken !== 'string') return false;
  const trimmed = rawToken.trim();
  if (!trimmed) return false;

  let candidateSecret = trimmed;
  if (trimmed.startsWith('sa-qr://')) {
    const body = trimmed.slice('sa-qr://'.length);
    const sep = body.indexOf(':');
    if (sep <= 0) return false;
    const sitePart = body.slice(0, sep);
    const secPart = body.slice(sep + 1);
    if (sitePart !== site.id) return false;
    candidateSecret = secPart;
  } else if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const u = new URL(trimmed);
      const siteParam = u.searchParams.get('workSiteId') || u.searchParams.get('siteId');
      if (siteParam && siteParam !== site.id) return false;
      candidateSecret = u.searchParams.get('qrToken') || u.searchParams.get('token') || u.searchParams.get('t') || '';
    } catch {
      return false;
    }
  }

  const a = Buffer.from(site.qrSecret, 'utf8');
  const b = Buffer.from(candidateSecret, 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function renderWorkSiteQrAssets(site: WorkSite): Promise<{
  qrPayload: string;
  svg: string;
  pngDataUrl: string;
}> {
  const qrPayload = buildWorkSiteQrPayload(site);
  const [svg, pngDataUrl] = await Promise.all([
    QRCode.toString(qrPayload, {
      type: 'svg',
      margin: 2,
      width: 240,
      color: { dark: '#000000', light: '#ffffff' },
    }),
    QRCode.toDataURL(qrPayload, {
      margin: 2,
      width: 320,
      color: { dark: '#000000', light: '#ffffff' },
    }),
  ]);
  return { qrPayload, svg, pngDataUrl };
}

export function parseFlexibleTimeToHHMM(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toUpperCase();
  const match24 = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(trimmed);
  if (match24) {
    return `${match24[1].padStart(2, '0')}:${match24[2]}`;
  }
  const match12 = /^(0?[1-9]|1[0-2]):([0-5]\d)\s*(AM|PM)$/.exec(trimmed);
  if (match12) {
    let h = Number(match12[1]);
    const m = match12[2];
    const period = match12[3];
    if (period === 'AM' && h === 12) h = 0;
    else if (period === 'PM' && h < 12) h += 12;
    return `${String(h).padStart(2, '0')}:${m}`;
  }
  return null;
}

export function formatUtcTime12h(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'Asia/Riyadh',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 19);
  }
}

export function getTimezoneOffsetLabel(date: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'Asia/Riyadh',
      timeZoneName: 'shortOffset',
    }).formatToParts(date);
    return parts.find((p) => p.type === 'timeZoneName')?.value || timeZone;
  } catch {
    return timeZone;
  }
}

export function resolveGreetingPeriod(minutesOfDay: number): 'morning' | 'afternoon' | 'evening' {
  if (minutesOfDay < 12 * 60) return 'morning';
  if (minutesOfDay < 18 * 60) return 'afternoon';
  return 'evening';
}
