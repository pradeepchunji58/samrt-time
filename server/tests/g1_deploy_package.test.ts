import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import express from 'express';
import {
  detectDatabaseScheme,
  parseMysqlConnectionUrl,
  ServerConfigStore,
} from '../server-config.ts';
import {
  composePublicAppUrl,
  joinBasePath,
  normalizeBasePath,
  sharesSameMainDomain,
  stripBasePathFromPathname,
} from '../../shared/base-path.ts';
import { FieldCipher } from '../crypto.ts';
import { createAppContext } from '../app-context.ts';
import { MemoryStore, ensureDefaultAdminSeed } from '../store.ts';
import { createSystemRouter } from '../routes/system-router.ts';
import { processEmployeePhotoUpload } from '../modules/photo-pipeline.ts';
import { getOptionalSharp } from '../modules/sharp-loader.ts';
import {
  inspectBuildEnvironment,
  resolveWebPackageDownloadPath,
  WebPackageBuilder,
} from '../modules/web-packager.ts';

function readZipEntries(zipPath: string): Array<{ name: string; content: Buffer }> {
  const buf = fs.readFileSync(zipPath);
  const eocdSig = 0x06054b50;
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i -= 1) {
    if (buf.readUInt32LE(i) === eocdSig) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, 'Invalid zip archive: missing EOCD');
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  const out: Array<{ name: string; content: Buffer }> = [];
  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries; idx += 1) {
    assert.equal(buf.readUInt32LE(ptr), 0x02014b50, 'Invalid central directory signature');
    const method = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');

    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, `Invalid local header for ${name}`);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compressedSize);
    const content = method === 8 ? zlib.inflateRawSync(rawSlice) : rawSlice;
    out.push({ name, content });

    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function extractEntriesToDir(entries: Array<{ name: string; content: Buffer }>, dir: string): void {
  for (const entry of entries) {
    const dest = path.join(dir, entry.name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.content);
  }
}

async function waitForHttpOk(url: string, attempts = 60): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // waiting for server bind
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

test('G1/G1c: DATABASE_URL parsing, BASE_PATH URL helpers, and domain-mismatch detection', () => {
  assert.equal(detectDatabaseScheme('mysql://u:p@db.godaddy.net:3306/time_db?ssl=true'), 'mysql');
  assert.equal(detectDatabaseScheme('postgres://u:p@pg.cloud:5432/app'), 'postgres');
  assert.equal(detectDatabaseScheme('mongodb+srv://u:p@cluster.mongodb.net/app'), 'mongo');

  const parsedMysql = parseMysqlConnectionUrl('mysql://admin_u:sec%21ret@sql1.host:3307/prod_db?ssl=true');
  assert.ok(parsedMysql);
  assert.equal(parsedMysql.host, 'sql1.host');
  assert.equal(parsedMysql.port, 3307);
  assert.equal(parsedMysql.database, 'prod_db');
  assert.equal(parsedMysql.user, 'admin_u');
  assert.equal(parsedMysql.password, 'sec!ret');
  assert.equal(parsedMysql.tls, true);

  assert.equal(normalizeBasePath('hrms'), '/hrms/');
  assert.equal(normalizeBasePath('/hrms'), '/hrms/');
  assert.equal(normalizeBasePath('/'), '/');
  assert.equal(joinBasePath('/hrms/', '/api/v1/auth/login'), '/hrms/api/v1/auth/login');
  assert.equal(joinBasePath('/hrms/', '/hrms/attendance'), '/hrms/attendance');
  assert.equal(stripBasePathFromPathname('/hrms/attendance', '/hrms/'), '/attendance');
  assert.equal(composePublicAppUrl('https://portal.example.com/', '/hrms/'), 'https://portal.example.com/hrms');

  const sameDomain = sharesSameMainDomain('https://app.example.com', 'https://hrms-api.example.com');
  assert.equal(sameDomain.comparable, true);
  assert.equal(sameDomain.sameMainDomain, true);

  const diffDomain = sharesSameMainDomain('https://app.example.com', 'https://api.other-vendor.net');
  assert.equal(diffDomain.comparable, true);
  assert.equal(diffDomain.sameMainDomain, false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1-cfg-'));
  const prevUrl = process.env.PUBLIC_APP_URL;
  try {
    process.env.PUBLIC_APP_URL = 'https://attendance.example.com/';
    const cipher = new FieldCipher(Buffer.alloc(32, 1), Buffer.alloc(32, 2));
    const cfg = new ServerConfigStore(path.join(tmpDir, 'cfg.json'), cipher);
    assert.equal(cfg.getPublicAppUrl(), 'https://attendance.example.com');
  } finally {
    if (prevUrl === undefined) delete process.env.PUBLIC_APP_URL;
    else process.env.PUBLIC_APP_URL = prevUrl;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('G1c: npm run package:web produces clean hrms-full + hrms-static zips in web-app/ and full package boots at /', async (t) => {
  const sharpLoaded = await getOptionalSharp();
  assert.ok(sharpLoaded === null || typeof sharpLoaded === 'function');
  const tinyPng = sharpLoaded
    ? await sharpLoaded({
        create: { width: 64, height: 64, channels: 3, background: { r: 24, g: 120, b: 200 } },
      })
        .png()
        .toBuffer()
    : Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64',
      );
  const photoRes = await processEmployeePhotoUpload(tinyPng, 'image/png');
  assert.ok(photoRes.original.length > 0);

  execSync('npm run package:web', { cwd: process.cwd(), stdio: 'pipe' });

  const webAppDir = path.join(process.cwd(), 'web-app');
  assert.ok(fs.existsSync(path.join(webAppDir, 'README.txt')), 'web-app/README.txt must exist');
  const readmeText = fs.readFileSync(path.join(webAppDir, 'README.txt'), 'utf8');
  assert.match(readmeText, /hrms-full/);
  assert.match(readmeText, /hrms-static/);

  const gitignoreText = fs.readFileSync(path.join(process.cwd(), '.gitignore'), 'utf8');
  assert.match(gitignoreText, /web-app\/\*\.zip/);
  assert.match(gitignoreText, /!web-app\/README\.txt/);

  const allFiles = fs.readdirSync(webAppDir);
  const fullZips = allFiles.filter((f) => /^hrms-full-v.*\.zip$/i.test(f)).sort();
  const staticZips = allFiles.filter((f) => /^hrms-static-v.*\.zip$/i.test(f)).sort();
  assert.ok(fullZips.length >= 1 && fullZips.length <= 3, `Expected 1-3 full zips, got ${fullZips.length}`);
  assert.ok(staticZips.length >= 1 && staticZips.length <= 3, `Expected 1-3 static zips, got ${staticZips.length}`);

  const fullEntries = readZipEntries(path.join(webAppDir, fullZips[fullZips.length - 1]));
  const staticEntries = readZipEntries(path.join(webAppDir, staticZips[staticZips.length - 1]));

  const fullNames = fullEntries.map((e) => e.name);
  assert.ok(fullNames.includes('package.json'));
  assert.ok(fullNames.includes('VERSION'));
  assert.ok(fullNames.includes('config.json'));
  assert.ok(fullNames.includes('dist/index.html'));
  assert.ok(fullNames.includes('dist-server/server.mjs'));
  assert.ok(fullNames.includes('dist-server/migrate.mjs'));
  assert.ok(fullNames.includes('dist-server/build-meta.json'));
  assert.ok(fullNames.some((n) => n.startsWith('public/')));
  assert.ok(fullNames.some((n) => n.startsWith('migrations/')));

  const staticNames = staticEntries.map((e) => e.name);
  assert.ok(staticNames.includes('index.html'));
  assert.ok(staticNames.includes('config.json'));
  assert.ok(staticNames.includes('.htaccess'));
  assert.ok(staticNames.includes('manifest.webmanifest'));
  assert.ok(staticNames.includes('sw.js'));
  assert.ok(staticNames.some((n) => n.startsWith('assets/')));
  // Static zip must contain zero server code or package.json
  for (const n of staticNames) {
    assert.equal(n.includes('package.json'), false, `Static zip must not include package.json: ${n}`);
    assert.equal(n.startsWith('dist-server/'), false, `Static zip must not include dist-server: ${n}`);
    assert.equal(n.startsWith('migrations/'), false, `Static zip must not include migrations: ${n}`);
    assert.equal(/\.mjs$|\.ts$/i.test(n), false, `Static zip must not include server script: ${n}`);
  }

  for (const n of [...fullNames, ...staticNames]) {
    assert.equal(n.startsWith('node_modules/'), false);
    assert.equal(n.startsWith('web-app/'), false);
    assert.equal(n.startsWith('web-app-setup/'), false);
    assert.equal(n.startsWith('mobile/'), false);
    assert.equal(n.endsWith('.map'), false);
    assert.equal(n.endsWith('.go'), false);
    assert.equal(n.endsWith('.zip'), false);
    assert.equal(/^\.env/i.test(n), false);
    assert.equal(/Dockerfile|docker-compose/i.test(n), false);
    assert.equal(/\.test\.[jt]s$/i.test(n), false);
  }

  // Extract hrms-full and boot at BASE_PATH=/
  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1c-full-root-'));
  t.after(() => fs.rmSync(extractDir, { recursive: true, force: true }));
  extractEntriesToDir(fullEntries, extractDir);

  const stagedPkg = JSON.parse(fs.readFileSync(path.join(extractDir, 'package.json'), 'utf8'));
  assert.equal(stagedPkg.scripts.build?.length > 0, true, 'Full package.json must have build script');
  assert.equal(stagedPkg.scripts.start, 'node dist-server/server.mjs');
  assert.equal(stagedPkg.engines?.node, '>=22 <23');
  assert.equal(Boolean(stagedPkg.dependencies?.vite), false);
  assert.equal(Boolean(stagedPkg.devDependencies), false);
  assert.ok(stagedPkg.optionalDependencies?.sharp);

  fs.symlinkSync(path.join(process.cwd(), 'node_modules'), path.join(extractDir, 'node_modules'), 'dir');

  const port = 15200 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, ['dist-server/server.mjs'], {
    cwd: extractDir,
    env: {
      PORT: String(port),
      PATH: process.env.PATH || '',
      HOME: extractDir,
      NODE_ENV: 'production',
      PUBLIC_APP_URL: 'https://preview.example.com',
      SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
      SEARCH_HASH_KEY: crypto.randomBytes(32).toString('hex'),
      SERVER_CONFIG_FILE: path.join(extractDir, '.runtime-cfg.enc.json'),
      BACKUPS_DIR: path.join(extractDir, 'tmp-backups'),
      AUDIT_LOG_DIR: path.join(extractDir, 'tmp-audit'),
      DOCUMENT_VAULT_FALLBACK_DIR: path.join(extractDir, 'tmp-vault'),
      REQUIRE_AUTH: 'true',
      STRICT_SCHEMA_GATE: 'false',
      ALLOW_DEFAULT_SEED: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGKILL'));

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHttpOk(`${baseUrl}/healthz`);

  const healthJson = (await (await fetch(`${baseUrl}/healthz`)).json()) as {
    status: string;
    version: string;
    basePath: string;
    database: { adapter: string; connected: boolean };
  };
  assert.equal(healthJson.status, 'ok');
  assert.equal(healthJson.version, stagedPkg.version);
  assert.equal(healthJson.basePath, '/');
  assert.equal(healthJson.database.connected, true);

  assert.match(await (await fetch(`${baseUrl}/`)).text(), /<!doctype html/i);
  assert.match(await (await fetch(`${baseUrl}/system/updates`)).text(), /<!doctype html/i);

  const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ companyCode: 'TDC', identifier: 'SYSADMIN', password: 'SuperAdmin@123' }),
  });
  assert.equal(loginRes.status, 200);
  const cookieHeader = (loginRes.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
  const depJson = (await (
    await fetch(`${baseUrl}/api/v1/system/deploy/status`, { headers: { Cookie: cookieHeader } })
  ).json()) as { activeVersion: string; publicAppUrl: string; basePath: string; packageOutputDir: string };
  assert.equal(depJson.activeVersion, stagedPkg.version);
  assert.equal(depJson.publicAppUrl, 'https://preview.example.com');
  assert.equal(depJson.basePath, '/');
  assert.equal(depJson.packageOutputDir, 'web-app/');
});

test('G1c: Full bundle serves cleanly at BASE_PATH=/hrms/ AND Static cPanel bundle authenticates across subdomains (.localtest.me)', async (t) => {
  // 1. Build both zips configured for BASE_PATH=/hrms/ via API builder (same deploy/build-package.mjs)
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1c-api-stage-'));
  t.after(() => fs.rmSync(emptyDir, { recursive: true, force: true }));

  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 3), Buffer.alloc(32, 4));
  await ensureDefaultAdminSeed(store, cipher);
  const ctx = createAppContext(() => store, cipher, {
    serverConfig: new ServerConfigStore(path.join(emptyDir, 'cfg.json'), cipher),
  });

  const apiPortA = 15700 + Math.floor(Math.random() * 200); // static host port
  const apiPortB = 15950 + Math.floor(Math.random() * 200); // hrms-full / api host port
  const staticOrigin = `http://app.localtest.me:${apiPortA}`;
  const apiOrigin = `http://api.localtest.me:${apiPortB}`;

  const routerApp = express();
  routerApp.use(express.json());
  routerApp.use(
    '/api/v1/system',
    createSystemRouter(ctx, {
      authMiddleware: (req: any, _res, next) => {
        const role = String(req.headers['x-test-role'] || 'Employee');
        req.principal = {
          userId: 'usr-test',
          sessionId: 'sess-test',
          email: 'test@example.com',
          role,
          activeCompanyId: 'comp-tdc',
        };
        next();
      },
      asyncHandler: (fn) => (req, res, next) => Promise.resolve(fn(req as any, res, next)).catch(next),
      webPackager: new WebPackageBuilder(process.cwd()),
    }),
  );

  const builderSrv = await new Promise<http.Server>((resolve) => {
    const s = routerApp.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => builderSrv.close());
  const bAddr = builderSrv.address() as import('node:net').AddressInfo;
  const builderUrl = `http://127.0.0.1:${bAddr.port}/api/v1/system`;

  const empBlocked = await fetch(`${builderUrl}/deploy/web-package/status`, { headers: { 'x-test-role': 'Employee' } });
  assert.equal(empBlocked.status, 403);

  const buildRes = await fetch(`${builderUrl}/deploy/web-package/build`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'SuperAdmin' },
    body: JSON.stringify({
      async: false,
      basePath: '/hrms/',
      apiBaseUrl: apiOrigin,
      defaultCompanyCode: 'TDC',
      publicAppUrl: `${staticOrigin}/hrms`,
    }),
  });
  assert.equal(buildRes.status, 200);
  const buildJson = (await buildRes.json()) as {
    fullPackage: { fileName: string; relativePath: string; sizeBytes: number; sha256: string; basePath: string };
    staticPackage: { fileName: string; relativePath: string; sizeBytes: number; sha256: string; basePath: string };
  };
  assert.equal(buildJson.fullPackage.basePath, '/hrms/');
  assert.equal(buildJson.staticPackage.basePath, '/hrms/');
  assert.ok(buildJson.fullPackage.relativePath.startsWith('web-app/hrms-full-v'));
  assert.ok(buildJson.staticPackage.relativePath.startsWith('web-app/hrms-static-v'));

  // Download static zip via API and verify SHA-256
  const dlStaticRes = await fetch(
    `${builderUrl}/deploy/web-package/download?file=${encodeURIComponent(buildJson.staticPackage.fileName)}`,
    { headers: { 'x-test-role': 'SuperAdmin' } },
  );
  assert.equal(dlStaticRes.status, 200);
  const dlStaticBuf = Buffer.from(await dlStaticRes.arrayBuffer());
  assert.equal(crypto.createHash('sha256').update(dlStaticBuf).digest('hex'), buildJson.staticPackage.sha256);

  // 2. Extract hrms-full and boot with BASE_PATH=/hrms/ + cross-subdomain CORS & Cookie settings
  const fullExtractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'g1c-subpath-full-'));
  t.after(() => fs.rmSync(fullExtractDir, { recursive: true, force: true }));
  const fullEntries = readZipEntries(path.join(process.cwd(), buildJson.fullPackage.relativePath));
  extractEntriesToDir(fullEntries, fullExtractDir);
  fs.symlinkSync(path.join(process.cwd(), 'node_modules'), path.join(fullExtractDir, 'node_modules'), 'dir');

  const fullProc = spawn(process.execPath, ['dist-server/server.mjs'], {
    cwd: fullExtractDir,
    env: {
      PORT: String(apiPortB),
      PATH: process.env.PATH || '',
      HOME: fullExtractDir,
      NODE_ENV: 'production',
      BASE_PATH: '/hrms/',
      PUBLIC_APP_URL: `${staticOrigin}/hrms`,
      ALLOWED_ORIGINS: staticOrigin,
      COOKIE_DOMAIN: '.localtest.me',
      COOKIE_PATH: '/hrms/',
      COOKIE_SAMESITE: 'lax',
      COOKIE_SECURE: 'false',
      DEFAULT_COMPANY_CODE: 'TDC',
      SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
      SEARCH_HASH_KEY: crypto.randomBytes(32).toString('hex'),
      SERVER_CONFIG_FILE: path.join(fullExtractDir, '.runtime-cfg.enc.json'),
      BACKUPS_DIR: path.join(fullExtractDir, 'tmp-backups'),
      AUDIT_LOG_DIR: path.join(fullExtractDir, 'tmp-audit'),
      DOCUMENT_VAULT_FALLBACK_DIR: path.join(fullExtractDir, 'tmp-vault'),
      REQUIRE_AUTH: 'true',
      STRICT_SCHEMA_GATE: 'false',
      ALLOW_DEFAULT_SEED: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => fullProc.kill('SIGKILL'));

  const apiBaseAtSubpath = `${apiOrigin}/hrms`;
  await waitForHttpOk(`${apiOrigin}/healthz`);

  // Verify subpath routes on hrms-full (/hrms/manifest.webmanifest, /hrms/sw.js, /hrms/config.json, /hrms/attendance)
  const manifestRes = await fetch(`${apiBaseAtSubpath}/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  const manifestJson = (await manifestRes.json()) as { start_url: string; scope: string };
  assert.equal(manifestJson.start_url, '/hrms/');
  assert.equal(manifestJson.scope, '/hrms/');

  const swRes = await fetch(`${apiBaseAtSubpath}/sw.js`);
  assert.equal(swRes.status, 200);
  assert.equal(swRes.headers.get('service-worker-allowed'), '/hrms/');
  assert.match(await swRes.text(), /BASE_PATH = "\/hrms\/"/);

  const spaSubpathHtml = await (await fetch(`${apiBaseAtSubpath}/attendance`)).text();
  assert.match(spaSubpathHtml, /<meta name="app-base-path" content="\/hrms\/"/i);
  assert.match(spaSubpathHtml, /href="\/hrms\/manifest\.webmanifest"/i);

  // 3. Extract hrms-static into a subfolder named "hrms/" and serve from app.localtest.me:<apiPortA>/hrms/
  const staticSiteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'g1c-cpanel-root-'));
  const staticHrmsDir = path.join(staticSiteRoot, 'hrms');
  t.after(() => fs.rmSync(staticSiteRoot, { recursive: true, force: true }));
  const staticEntries = readZipEntries(path.join(process.cwd(), buildJson.staticPackage.relativePath));
  extractEntriesToDir(staticEntries, staticHrmsDir);

  // Check .htaccess contains RewriteBase /hrms/, HTTPS rule, cache headers
  const htaccess = fs.readFileSync(path.join(staticHrmsDir, '.htaccess'), 'utf8');
  assert.match(htaccess, /RewriteBase \/hrms\//);
  assert.match(htaccess, /RewriteRule \. \/hrms\/index\.html \[L\]/);
  assert.match(htaccess, /no-store, no-cache/);
  assert.match(htaccess, /immutable/);

  // Simulate editing config.json directly in cPanel WITHOUT rebuild! Point apiBaseUrl at ${apiOrigin}/hrms
  const editedConfig = JSON.parse(fs.readFileSync(path.join(staticHrmsDir, 'config.json'), 'utf8')) as {
    mode: string;
    basePath: string;
    apiBaseUrl: string;
    defaultCompanyCode: string;
  };
  assert.equal(editedConfig.mode, 'static');
  assert.equal(editedConfig.basePath, '/hrms/');
  assert.equal(editedConfig.defaultCompanyCode, 'TDC');
  editedConfig.apiBaseUrl = `${apiOrigin}/hrms`;
  fs.writeFileSync(path.join(staticHrmsDir, 'config.json'), JSON.stringify(editedConfig, null, 2), 'utf8');

  // Lightweight Apache-like static HTTP server on app.localtest.me:<apiPortA>
  const staticSrv = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    if (!reqPath.startsWith('/hrms')) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const rel = reqPath.replace(/^\/hrms\/?/, '');
    const candidate = rel ? path.join(staticHrmsDir, rel) : path.join(staticHrmsDir, 'index.html');
    const resolved = fs.existsSync(candidate) && fs.statSync(candidate).isFile()
      ? candidate
      : path.join(staticHrmsDir, 'index.html');
    const ext = path.extname(resolved).toLowerCase();
    const mime =
      ext === '.html'
        ? 'text/html'
        : ext === '.js'
          ? 'application/javascript'
          : ext === '.css'
            ? 'text/css'
            : ext === '.json' || ext === '.webmanifest'
              ? 'application/json'
              : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    fs.createReadStream(resolved).pipe(res);
  });
  await new Promise<void>((resolve) => staticSrv.listen(apiPortA, '127.0.0.1', resolve));
  t.after(() => staticSrv.close());

  // Verify static SPA opens at http://app.localtest.me:<apiPortA>/hrms/ and config.json serves edited apiBaseUrl
  const staticLoginPage = await fetch(`${staticOrigin}/hrms/login`);
  assert.equal(staticLoginPage.status, 200);
  const staticHtml = await staticLoginPage.text();
  assert.match(staticHtml, /<meta name="app-base-path" content="\/hrms\/"/i);
  assert.match(staticHtml, /\/hrms\/assets\//);

  const staticCfgJson = (await (await fetch(`${staticOrigin}/hrms/config.json`)).json()) as {
    mode: string;
    apiBaseUrl: string;
    defaultCompanyCode: string;
  };
  assert.equal(staticCfgJson.mode, 'static');
  assert.equal(staticCfgJson.apiBaseUrl, `${apiOrigin}/hrms`);
  assert.equal(staticCfgJson.defaultCompanyCode, 'TDC');

  // Verify CORS preflight from staticOrigin -> API server succeeds with exact origin, NEVER "*"
  const preflightRes = await fetch(`${staticCfgJson.apiBaseUrl}/api/v1/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: staticOrigin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type',
    },
  });
  assert.equal(preflightRes.status, 204);
  assert.equal(preflightRes.headers.get('access-control-allow-origin'), staticOrigin);
  assert.equal(preflightRes.headers.get('access-control-allow-credentials'), 'true');

  // Disallowed origin must NOT be echoed
  const evilPreflight = await fetch(`${staticCfgJson.apiBaseUrl}/api/v1/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://untrusted.example.com',
      'Access-Control-Request-Method': 'POST',
    },
  });
  assert.equal(evilPreflight.headers.get('access-control-allow-origin'), null);

  // Sign in across origins (app.localtest.me -> api.localtest.me/hrms) and verify Domain=.localtest.me + Path=/hrms/ + session restore
  const crossLoginRes = await fetch(`${staticCfgJson.apiBaseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: staticOrigin,
    },
    body: JSON.stringify({
      companyCode: staticCfgJson.defaultCompanyCode,
      identifier: 'SYSADMIN',
      password: 'SuperAdmin@123',
    }),
  });
  assert.equal(crossLoginRes.status, 200);
  assert.equal(crossLoginRes.headers.get('access-control-allow-origin'), staticOrigin);
  const rawSetCookies = crossLoginRes.headers.getSetCookie?.() || [];
  assert.ok(rawSetCookies.length > 0, 'Login must issue session cookie');
  assert.ok(rawSetCookies.some((c) => /Domain=\.localtest\.me/i.test(c)), `Cookie missing Domain=.localtest.me: ${rawSetCookies.join(' | ')}`);
  assert.ok(rawSetCookies.some((c) => /Path=\/hrms\//i.test(c)), `Cookie missing Path=/hrms/: ${rawSetCookies.join(' | ')}`);
  assert.ok(rawSetCookies.some((c) => /SameSite=Lax/i.test(c)), `Cookie missing SameSite=Lax: ${rawSetCookies.join(' | ')}`);

  const crossCookie = rawSetCookies.map((c) => c.split(';')[0]).join('; ');
  const meRes = await fetch(`${staticCfgJson.apiBaseUrl}/api/v1/auth/me`, {
    headers: {
      Origin: staticOrigin,
      Cookie: crossCookie,
    },
  });
  assert.equal(meRes.status, 200);
  const meJson = (await meRes.json()) as { user: { role: string } };
  assert.equal(meJson.user.role, 'SuperAdmin');

  // Verify activation URL & deploy metadata preserve /hrms/ subpath
  const depStatus = (await (
    await fetch(`${staticCfgJson.apiBaseUrl}/api/v1/system/deploy/status`, {
      headers: { Origin: staticOrigin, Cookie: crossCookie },
    })
  ).json()) as {
    basePath: string;
    cookiePath: string;
    cookieDomain: string;
    publicAppUrl: string;
    googleOAuthCallbackUrl: string;
  };
  assert.equal(depStatus.basePath, '/hrms/');
  assert.equal(depStatus.cookiePath, '/hrms/');
  assert.equal(depStatus.cookieDomain, '.localtest.me');
  assert.equal(depStatus.publicAppUrl, `${staticOrigin}/hrms`);
  assert.equal(depStatus.googleOAuthCallbackUrl, `${staticOrigin}/hrms/settings/document-vault`);

  // Missing-tools fallback test
  const missingEnv = inspectBuildEnvironment(emptyDir);
  assert.equal(missingEnv.canBuild, false);
  assert.ok(missingEnv.missingTools.includes('vite'));
  assert.throws(() => resolveWebPackageDownloadPath(process.cwd(), '../package.json'), /Invalid deployment package/);
});
