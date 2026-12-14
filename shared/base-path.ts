const COMMON_SECOND_LEVEL_TLDS = new Set([
  'co.uk',
  'org.uk',
  'gov.uk',
  'ac.uk',
  'com.sa',
  'net.sa',
  'org.sa',
  'edu.sa',
  'gov.sa',
  'com.ae',
  'net.ae',
  'org.ae',
  'com.au',
  'net.au',
  'org.au',
  'co.in',
  'net.in',
  'org.in',
  'com.br',
  'com.sg',
  'co.jp',
  'ne.jp',
  'com.tr',
  'com.eg',
  'com.pk',
]);

export function normalizeBasePath(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed === '/') return '/';
  const collapsed = trimmed.replace(/\/+/g, '/');
  const withLead = collapsed.startsWith('/') ? collapsed : `/${collapsed}`;
  const withTrail = withLead.endsWith('/') ? withLead : `${withLead}/`;
  return withTrail === '//' ? '/' : withTrail;
}

export function getBasePrefix(raw?: string | null): string {
  const norm = normalizeBasePath(raw);
  return norm === '/' ? '' : norm.slice(0, -1);
}

export function normalizeOriginOrUrl(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname) return '';
    const cleanPath =
      parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '';
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return '';
  }
}

export function joinBasePath(basePath: string, targetPath: string): string {
  const normBase = normalizeBasePath(basePath);
  const prefix = getBasePrefix(normBase);
  const cleanTargetRaw = String(targetPath || '/').trim();

  if (/^https?:\/\//i.test(cleanTargetRaw)) {
    return cleanTargetRaw;
  }

  const normalizedTarget = cleanTargetRaw.startsWith('/') ? cleanTargetRaw : `/${cleanTargetRaw}`;
  if (!prefix) {
    return normalizedTarget;
  }
  if (normalizedTarget === '/' || normalizedTarget === '') {
    return normBase;
  }
  if (normalizedTarget === prefix || normalizedTarget.startsWith(`${prefix}/`)) {
    return normalizedTarget;
  }
  return `${prefix}${normalizedTarget}`;
}

export function stripBasePathFromPathname(pathname: string, basePath: string): string {
  const raw = String(pathname || '/').trim() || '/';
  const prefix = getBasePrefix(basePath);
  if (!prefix) {
    return raw.startsWith('/') ? raw : `/${raw}`;
  }
  if (raw === prefix || raw === `${prefix}/`) {
    return '/';
  }
  if (raw.startsWith(`${prefix}/`)) {
    const stripped = raw.slice(prefix.length);
    return stripped.startsWith('/') ? stripped : `/${stripped}`;
  }
  return raw.startsWith('/') ? raw : `/${raw}`;
}

export function composePublicAppUrl(rawPublicAppUrl: string | undefined | null, basePath?: string | null): string {
  const normUrl = normalizeOriginOrUrl(rawPublicAppUrl);
  if (!normUrl) return '';
  const prefix = getBasePrefix(basePath);
  if (!prefix) return normUrl;
  try {
    const parsed = new URL(normUrl);
    if (!parsed.pathname || parsed.pathname === '/') {
      return `${parsed.origin}${prefix}`;
    }
    return normUrl;
  } catch {
    return normUrl;
  }
}

function isIpLiteral(hostname: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true;
  if (hostname.includes(':')) return true;
  return false;
}

export function getMainDomain(urlOrHost?: string | null): string {
  const raw = String(urlOrHost || '').trim();
  if (!raw) return '';
  let hostname = '';
  try {
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    hostname = new URL(candidate).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return '';
  }
  if (!hostname) return '';
  if (hostname === 'localhost' || isIpLiteral(hostname)) {
    return hostname;
  }
  const labels = hostname.split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const lastTwo = labels.slice(-2).join('.');
  if (COMMON_SECOND_LEVEL_TLDS.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  return lastTwo;
}

export interface MainDomainComparison {
  comparable: boolean;
  sameMainDomain: boolean;
  domainA: string;
  domainB: string;
}

export function sharesSameMainDomain(urlA?: string | null, urlB?: string | null): MainDomainComparison {
  const domainA = getMainDomain(urlA);
  const domainB = getMainDomain(urlB);
  if (!domainA || !domainB) {
    return { comparable: false, sameMainDomain: true, domainA, domainB };
  }
  return {
    comparable: true,
    sameMainDomain: domainA === domainB,
    domainA,
    domainB,
  };
}
