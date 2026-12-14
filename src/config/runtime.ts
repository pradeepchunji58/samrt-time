import {
  getBasePrefix,
  normalizeBasePath,
  normalizeOriginOrUrl,
  sharesSameMainDomain,
  type MainDomainComparison,
} from '../../shared/base-path';

export type AppBuildMode = 'full' | 'static';

export interface RuntimeAppConfig {
  mode: AppBuildMode;
  basePath: string;
  basePrefix: string;
  apiBaseUrl: string;
  defaultCompanyCode: string;
  publicAppUrl: string;
  configLoadedFromFile: boolean;
  configLoadError?: string;
}

const initialViteBase =
  typeof import.meta !== 'undefined' && import.meta.env && typeof import.meta.env.BASE_URL === 'string'
    ? normalizeBasePath(import.meta.env.BASE_URL)
    : '/';

function readMetaBasePath(): string | null {
  if (typeof document === 'undefined') return null;
  const el = document.querySelector('meta[name="app-base-path"]');
  const content = el?.getAttribute('content');
  return content ? normalizeBasePath(content) : null;
}

let activeConfig: RuntimeAppConfig = {
  mode: 'full',
  basePath: readMetaBasePath() || initialViteBase,
  basePrefix: getBasePrefix(readMetaBasePath() || initialViteBase),
  apiBaseUrl: '',
  defaultCompanyCode: '',
  publicAppUrl: '',
  configLoadedFromFile: false,
};

interface RawConfigJson {
  mode?: unknown;
  basePath?: unknown;
  BASE_PATH?: unknown;
  apiBaseUrl?: unknown;
  API_BASE_URL?: unknown;
  companyCode?: unknown;
  defaultCompanyCode?: unknown;
  DEFAULT_COMPANY_CODE?: unknown;
  publicAppUrl?: unknown;
  PUBLIC_APP_URL?: unknown;
}

export async function initRuntimeConfig(): Promise<RuntimeAppConfig> {
  const detectedBase = readMetaBasePath() || initialViteBase;
  const configUrl = `${detectedBase}config.json`;

  try {
    const res = await fetch(configUrl, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      activeConfig = {
        ...activeConfig,
        basePath: detectedBase,
        basePrefix: getBasePrefix(detectedBase),
        configLoadedFromFile: false,
      };
      return activeConfig;
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('json')) {
      const text = await res.text();
      if (text.trim().startsWith('<')) {
        // HTML fallback returned when config.json is absent in dev server
        activeConfig = {
          ...activeConfig,
          basePath: detectedBase,
          basePrefix: getBasePrefix(detectedBase),
          configLoadedFromFile: false,
        };
        return activeConfig;
      }
      const parsed = JSON.parse(text) as RawConfigJson;
      return applyParsedConfig(parsed, detectedBase);
    }
    const parsed = (await res.json()) as RawConfigJson;
    return applyParsedConfig(parsed, detectedBase);
  } catch (err) {
    activeConfig = {
      ...activeConfig,
      basePath: detectedBase,
      basePrefix: getBasePrefix(detectedBase),
      configLoadedFromFile: false,
      configLoadError: err instanceof Error ? err.message : 'Unable to load config.json',
    };
    return activeConfig;
  }
}

function applyParsedConfig(parsed: RawConfigJson, detectedBase: string): RuntimeAppConfig {
  const rawMode = String(parsed.mode || '').trim().toLowerCase();
  const mode: AppBuildMode = rawMode === 'static' ? 'static' : 'full';
  const rawBase =
    typeof parsed.basePath === 'string'
      ? parsed.basePath
      : typeof parsed.BASE_PATH === 'string'
        ? parsed.BASE_PATH
        : detectedBase;
  const basePath = normalizeBasePath(rawBase || detectedBase);
  const rawApiBase =
    typeof parsed.apiBaseUrl === 'string'
      ? parsed.apiBaseUrl
      : typeof parsed.API_BASE_URL === 'string'
        ? parsed.API_BASE_URL
        : '';
  const apiBaseUrl = normalizeOriginOrUrl(rawApiBase);
  const rawCompany =
    typeof parsed.defaultCompanyCode === 'string'
      ? parsed.defaultCompanyCode
      : typeof parsed.DEFAULT_COMPANY_CODE === 'string'
        ? parsed.DEFAULT_COMPANY_CODE
        : typeof parsed.companyCode === 'string'
          ? parsed.companyCode
          : '';
  const defaultCompanyCode = rawCompany.trim().toUpperCase();
  const rawPublic =
    typeof parsed.publicAppUrl === 'string'
      ? parsed.publicAppUrl
      : typeof parsed.PUBLIC_APP_URL === 'string'
        ? parsed.PUBLIC_APP_URL
        : '';

  activeConfig = {
    mode,
    basePath,
    basePrefix: getBasePrefix(basePath),
    apiBaseUrl,
    defaultCompanyCode,
    publicAppUrl: normalizeOriginOrUrl(rawPublic),
    configLoadedFromFile: true,
  };
  return activeConfig;
}

export function getRuntimeConfig(): RuntimeAppConfig {
  return activeConfig;
}

export function getBasePath(): string {
  return activeConfig.basePath;
}

export function getBasePrefixValue(): string {
  return activeConfig.basePrefix;
}

export function getApiBaseUrl(): string {
  return activeConfig.apiBaseUrl;
}

export function getBuildMode(): AppBuildMode {
  return activeConfig.mode;
}

export function getConfiguredCompanyCode(): string {
  return activeConfig.defaultCompanyCode;
}

/**
 * Converts an app-internal route path (e.g. "/attendance/dashboard" or "/")
 * into the browser pathname including BASE_PATH (e.g. "/hrms/attendance/dashboard" or "/hrms/").
 */
export function appPath(internalPath: string): string {
  const clean = String(internalPath || '/').trim() || '/';
  if (/^https?:\/\//i.test(clean)) return clean;

  const prefix = activeConfig.basePrefix;
  const normalized = clean.startsWith('/') ? clean : `/${clean}`;
  if (!prefix) return normalized;
  if (normalized === '/') return activeConfig.basePath;
  if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
    return normalized;
  }
  return `${prefix}${normalized}`;
}

/**
 * Converts a browser pathname (e.g. "/hrms/attendance/dashboard") into
 * the app-internal route path ("/attendance/dashboard").
 */
export function stripAppBasePath(browserPathname: string): string {
  const raw = String(browserPathname || '/').trim() || '/';
  const prefix = activeConfig.basePrefix;
  if (!prefix) return raw.startsWith('/') ? raw : `/${raw}`;
  if (raw === prefix || raw === `${prefix}/`) return '/';
  if (raw.startsWith(`${prefix}/`)) {
    const rest = raw.slice(prefix.length);
    return rest.startsWith('/') ? rest : `/${rest}`;
  }
  return raw.startsWith('/') ? raw : `/${raw}`;
}

/**
 * Full public URL for an app route (includes origin + BASE_PATH + internal route),
 * respecting configured publicAppUrl when available.
 */
export function appPublicUrl(internalPath: string, overridePublicUrl?: string | null): string {
  const cleanOverride = normalizeOriginOrUrl(overridePublicUrl);
  if (cleanOverride) {
    const cleanRoute = String(internalPath || '/').trim();
    const suffix = cleanRoute === '/' ? '/' : cleanRoute.startsWith('/') ? cleanRoute : `/${cleanRoute}`;
    try {
      const parsed = new URL(cleanOverride);
      const hasSubpath = Boolean(parsed.pathname && parsed.pathname !== '/');
      if (suffix === '/') {
        if (!hasSubpath && activeConfig.basePrefix) {
          return `${parsed.origin}${activeConfig.basePath}`;
        }
        return `${cleanOverride}/`;
      }
      if (!hasSubpath && activeConfig.basePrefix) {
        return `${parsed.origin}${activeConfig.basePrefix}${suffix}`;
      }
    } catch {
      // fall through
    }
    return suffix === '/' ? `${cleanOverride}/` : `${cleanOverride}${suffix}`;
  }
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}${appPath(internalPath)}`;
}

/**
 * Builds an API URL for fetch/EventSource/anchor downloads.
 * - Accepts paths like "/auth/me" -> "/api/v1/auth/me" (prefixed by apiBaseUrl in static mode or basePrefix in subpath full mode)
 * - Or "/api/v1/..." paths directly.
 */
export function apiUrl(pathOrEndpoint: string): string {
  const raw = String(pathOrEndpoint || '').trim();
  if (/^https?:\/\//i.test(raw)) return raw;

  const normalizedApiPath = raw.startsWith('/api/')
    ? raw
    : `/api/v1${raw.startsWith('/') ? raw : `/${raw}`}`;

  if (activeConfig.apiBaseUrl) {
    return `${activeConfig.apiBaseUrl}${normalizedApiPath}`;
  }
  if (activeConfig.basePrefix) {
    return `${activeConfig.basePrefix}${normalizedApiPath}`;
  }
  return normalizedApiPath;
}

/**
 * Resolves a server-returned media/file URL (e.g. "/api/v1/employees/123/photo?...",
 * "/api/v1/companies/1/logo", or static "/src/assets/..." / "/assets/...")
 * so it points to the right origin/subpath in both static and BASE_PATH deployments.
 */
export function resolveServerUrl(urlOrPath?: string | null): string {
  const raw = String(urlOrPath || '').trim();
  if (!raw) return '';
  if (/^(https?:|data:|blob:)/i.test(raw)) return raw;

  if (raw.startsWith('/api/') || raw.startsWith('/uploads/')) {
    if (activeConfig.apiBaseUrl) {
      return `${activeConfig.apiBaseUrl}${raw}`;
    }
    if (activeConfig.basePrefix && !raw.startsWith(`${activeConfig.basePrefix}/`)) {
      return `${activeConfig.basePrefix}${raw}`;
    }
    return raw;
  }

  // Frontend static public/asset paths resolve against the web UI's BASE_PATH
  if (raw.startsWith('/')) {
    return appPath(raw);
  }
  return `${activeConfig.basePath}${raw}`;
}

export function getApiServerDisplayOrigin(): string {
  if (activeConfig.apiBaseUrl) return activeConfig.apiBaseUrl;
  if (typeof window !== 'undefined') {
    return `${window.location.origin}${activeConfig.basePrefix}`;
  }
  return activeConfig.basePrefix || '/';
}

export function getStaticDomainMismatchWarning(): MainDomainComparison {
  if (activeConfig.mode !== 'static' || !activeConfig.apiBaseUrl) {
    return { comparable: false, sameMainDomain: true, domainA: '', domainB: '' };
  }
  const siteOrigin = typeof window !== 'undefined' ? window.location.origin : activeConfig.publicAppUrl;
  return sharesSameMainDomain(siteOrigin, activeConfig.apiBaseUrl);
}
