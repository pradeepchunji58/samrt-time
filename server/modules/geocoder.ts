export interface GeocodeResult {
  displayName: string;
  lat: number;
  lng: number;
  source: 'coordinates' | 'nominatim';
  type?: string;
}

export interface GeocodeResponse {
  query: string;
  provider: string;
  attribution: string;
  cached: boolean;
  results: GeocodeResult[];
}

export interface Geocoder {
  readonly providerName: string;
  readonly attribution: string;
  geocode(query: string): Promise<GeocodeResponse>;
}

export class GeocoderError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = 'GEOCODE_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const COORD_PATTERN = /^\s*(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)\s*$/;
const SPACE_COORD_PATTERN = /^\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*$/;

export function parseCoordinateQuery(raw: string): { lat: number; lng: number } | null {
  const m = raw.match(COORD_PATTERN) || raw.match(SPACE_COORD_PATTERN);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
  };
}

export function looksLikeInvalidCoordinatePair(raw: string): boolean {
  const m = raw.match(COORD_PATTERN) || raw.match(SPACE_COORD_PATTERN);
  if (!m) return false;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return !Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180;
}

interface CacheEntry {
  expiresAtMs: number;
  results: GeocodeResult[];
}

export interface NominatimGeocoderOptions {
  baseUrl?: string;
  userAgent?: string;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
  minIntervalMs?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
}

/**
 * OpenStreetMap Nominatim Geocoder behind the Geocoder interface.
 * Complies with Nominatim Usage Policy:
 * - explicit identifying User-Agent
 * - submit-only search (no autocomplete)
 * - TTL caching
 * - serialized >= 1100ms interval between upstream requests (<= 1 req/s)
 */
export class NominatimGeocoder implements Geocoder {
  readonly providerName = 'nominatim';
  readonly attribution = 'Search data © OpenStreetMap contributors';

  private readonly baseUrl: string;
  private readonly userAgent: string;
  private readonly cacheTtlMs: number;
  private readonly maxCacheEntries: number;
  private readonly minIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  private readonly cache = new Map<string, CacheEntry>();
  private lastRequestMs = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: NominatimGeocoderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'https://nominatim.openstreetmap.org/search').replace(/\/+$/, '');
    this.userAgent =
      options.userAgent ??
      'SmartAttendance/1.0 (+https://github.com/pradeepchunji58/samrt-time; ops@smartattendance.local)';
    this.cacheTtlMs = options.cacheTtlMs ?? 24 * 60 * 60 * 1000;
    this.maxCacheEntries = options.maxCacheEntries ?? 500;
    this.minIntervalMs = options.minIntervalMs ?? 1100;
    this.timeoutMs = options.timeoutMs ?? 6000;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.sleepFn =
      options.sleepFn ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  }

  async geocode(rawQuery: string): Promise<GeocodeResponse> {
    const query = rawQuery.trim().replace(/\s+/g, ' ');
    if (query.length < 2) {
      throw new GeocoderError('Enter at least 2 characters or "lat, lng"', 400, 'INVALID_QUERY');
    }
    if (query.length > 200) {
      throw new GeocoderError('Search query is too long', 400, 'QUERY_TOO_LONG');
    }

    const parsedCoords = parseCoordinateQuery(query);
    if (parsedCoords) {
      return {
        query,
        provider: this.providerName,
        attribution: this.attribution,
        cached: false,
        results: [
          {
            displayName: `${parsedCoords.lat.toFixed(6)}, ${parsedCoords.lng.toFixed(6)}`,
            lat: parsedCoords.lat,
            lng: parsedCoords.lng,
            source: 'coordinates',
            type: 'coordinate',
          },
        ],
      };
    }

    if (looksLikeInvalidCoordinatePair(query)) {
      throw new GeocoderError('Coordinates out of range (latitude -90..90, longitude -180..180)', 400, 'INVALID_COORDS');
    }

    const cacheKey = query.toLowerCase();
    const now = this.nowFn();
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAtMs > now) {
      return {
        query,
        provider: this.providerName,
        attribution: this.attribution,
        cached: true,
        results: cached.results,
      };
    }

    const results = await this.enqueueUpstream(async () => {
      // Double-check cache once inside queue in case a concurrent duplicate query filled it
      const innerNow = this.nowFn();
      const innerCached = this.cache.get(cacheKey);
      if (innerCached && innerCached.expiresAtMs > innerNow) {
        return { results: innerCached.results, fromCache: true };
      }

      const elapsed = innerNow - this.lastRequestMs;
      if (this.lastRequestMs > 0 && elapsed < this.minIntervalMs) {
        await this.sleepFn(this.minIntervalMs - elapsed);
      }

      this.lastRequestMs = this.nowFn();
      const url = `${this.baseUrl}?format=jsonv2&limit=5&addressdetails=0&q=${encodeURIComponent(query)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      let resp: Response;
      try {
        resp = await this.fetchFn(url, {
          method: 'GET',
          headers: {
            'User-Agent': this.userAgent,
            Accept: 'application/json',
            'Accept-Language': 'en,ar',
          },
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        const msg = err instanceof Error && err.name === 'AbortError'
          ? 'Geocoding service timed out'
          : 'Geocoding service is currently unreachable';
        throw new GeocoderError(msg, 502, 'GEOCODER_UPSTREAM_ERROR');
      }
      clearTimeout(timer);

      if (resp.status === 429) {
        throw new GeocoderError('Geocoding provider rate limit reached; please wait a few seconds', 429, 'GEOCODER_RATE_LIMITED');
      }
      if (!resp.ok) {
        throw new GeocoderError(`Geocoding provider returned HTTP ${resp.status}`, 502, 'GEOCODER_UPSTREAM_ERROR');
      }

      const payload = (await resp.json()) as Array<{
        display_name?: string;
        lat?: string | number;
        lon?: string | number;
        type?: string;
      }>;

      const normalized: GeocodeResult[] = Array.isArray(payload)
        ? payload
            .map((item): GeocodeResult | null => {
              const lat = Number(item.lat);
              const lng = Number(item.lon);
              if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
              return {
                displayName: typeof item.display_name === 'string' && item.display_name.trim()
                  ? item.display_name.trim()
                  : `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
                lat: Number(lat.toFixed(6)),
                lng: Number(lng.toFixed(6)),
                source: 'nominatim',
                type: typeof item.type === 'string' ? item.type : undefined,
              };
            })
            .filter((x): x is GeocodeResult => x !== null)
        : [];

      if (this.cache.size >= this.maxCacheEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey !== undefined) {
          this.cache.delete(oldestKey);
        }
      }
      this.cache.set(cacheKey, {
        expiresAtMs: this.nowFn() + this.cacheTtlMs,
        results: normalized,
      });

      return { results: normalized, fromCache: false };
    });

    return {
      query,
      provider: this.providerName,
      attribution: this.attribution,
      cached: results.fromCache,
      results: results.results,
    };
  }

  private enqueueUpstream<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

export class GeocodeRateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly nowFn: () => number;
  private readonly hits = new Map<string, number[]>();

  constructor(maxRequests = 15, windowMs = 60_000, nowFn: () => number = () => Date.now()) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.nowFn = nowFn;
  }

  allow(actorKey: string): { allowed: boolean; retryAfterSec: number } {
    const now = this.nowFn();
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(actorKey) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.maxRequests) {
      const oldest = recent[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(actorKey, recent);
      return { allowed: false, retryAfterSec };
    }
    recent.push(now);
    this.hits.set(actorKey, recent);
    return { allowed: true, retryAfterSec: 0 };
  }
}
