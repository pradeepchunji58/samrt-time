import { getBasePrefix, joinBasePath, normalizeBasePath } from './base-path.ts';

export function buildWebManifest(rawBasePath?: string | null): string {
  const normBase = normalizeBasePath(rawBasePath);
  return JSON.stringify(
    {
      id: normBase,
      name: 'Workspace — Smart Attendance',
      short_name: 'Workspace',
      description:
        'Multi-tenant attendance, scheduling, and asset management workspace.',
      start_url: normBase,
      scope: normBase,
      display: 'standalone',
      background_color: '#f8fafc',
      theme_color: '#0f172a',
      icons: [
        {
          src: `${normBase}favicon.ico`,
          sizes: '48x48 64x64',
          type: 'image/x-icon',
        },
      ],
    },
    null,
    2,
  );
}

export function buildServiceWorkerScript(rawBasePath?: string | null): string {
  const normBase = normalizeBasePath(rawBasePath);
  const prefix = getBasePrefix(normBase);
  const cacheName = `workspace-shell-v1-${prefix ? prefix.replace(/[^a-z0-9]/gi, '_') : 'root'}`;
  return `/* Service Worker generated for BASE_PATH=${normBase} */
const BASE_PATH = ${JSON.stringify(normBase)};
const CACHE_NAME = ${JSON.stringify(cacheName)};
const SHELL_URLS = [BASE_PATH, BASE_PATH + 'index.html', BASE_PATH + 'manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_URLS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(BASE_PATH)) return;
  if (
    url.pathname.includes('/api/') ||
    url.pathname.endsWith('/config.json') ||
    url.pathname.endsWith('/sw.js')
  ) {
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match(BASE_PATH + 'index.html').then((r) => r || fetch(req))),
    );
    return;
  }

  if (url.pathname.startsWith(BASE_PATH + 'assets/')) {
    event.respondWith(
      caches.match(req).then(
        (cached) =>
          cached ||
          fetch(req).then((res) => {
            if (res && res.status === 200) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => undefined);
            }
            return res;
          }),
      ),
    );
  }
});
`;
}

export function applyBasePathToIndexHtml(html: string, rawBasePath?: string | null): string {
  const basePath = normalizeBasePath(rawBasePath);
  const prefix = getBasePrefix(basePath);
  let out = html
    .replace(/href="([^"]*\/)?manifest\.webmanifest"/g, `href="${joinBasePath(basePath, '/manifest.webmanifest')}"`)
    .replace(/href="([^"]*\/)?favicon\.ico"/g, `href="${joinBasePath(basePath, '/favicon.ico')}"`);

  if (/<meta\s+name=["']app-base-path["'][^>]*>/i.test(out)) {
    out = out.replace(
      /<meta\s+name=["']app-base-path["'][^>]*>/i,
      `<meta name="app-base-path" content="${basePath}" />`,
    );
  } else {
    out = out.replace(/<head>/i, `<head>\n    <meta name="app-base-path" content="${basePath}" />`);
  }

  if (prefix) {
    out = out.replace(
      /(src|href)=["']\/(assets\/[^"']+)["']/gi,
      (_match, attr, assetRel) => `${attr}="${prefix}/${assetRel}"`,
    );
  }
  return out;
}
