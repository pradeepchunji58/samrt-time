#!/usr/bin/env node
/**
 * Cross-platform GoDaddy Node.js 22 & cPanel Static Deployment Packager (Task G1c)
 * Produces TWO zip archives directly inside web-app/:
 *   - web-app/hrms-full-v{version}.zip   (Node.js 22 server + built frontend)
 *   - web-app/hrms-static-v{version}.zip (Static-only cPanel / Apache bundle)
 * Usage: npm run package:web
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const JSON_EVENTS = process.argv.includes('--json-events');
const MAX_RETAINED_PER_KIND = 3;

function readCliFlag(prefix) {
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

function normalizeBasePath(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed === '/') return '/';
  const collapsed = trimmed.replace(/\/+/g, '/');
  const withLead = collapsed.startsWith('/') ? collapsed : `/${collapsed}`;
  const withTrail = withLead.endsWith('/') ? withLead : `${withLead}/`;
  return withTrail === '//' ? '/' : withTrail;
}

function normalizeOriginOrUrl(raw) {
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

function composePublicUrl(rawPublicUrl, basePath) {
  const norm = normalizeOriginOrUrl(rawPublicUrl);
  if (!norm) return '';
  const prefix = basePath === '/' ? '' : basePath.slice(0, -1);
  if (!prefix) return norm;
  try {
    const parsed = new URL(norm);
    if (!parsed.pathname || parsed.pathname === '/') {
      return `${parsed.origin}${prefix}`;
    }
    return norm;
  } catch {
    return norm;
  }
}

const FORBIDDEN_PATH_PATTERNS = [
  /(^|[\\/])node_modules([\\/]|$)/i,
  /(^|[\\/])web-app-setup([\\/]|$)/i,
  /(^|[\\/])web-app([\\/]|$)/i,
  /(^|[\\/])\.git([\\/]|$)/i,
  /(^|[\\/])\.aistudio([\\/]|$)/i,
  /(^|[\\/])openspec([\\/]|$)/i,
  /(^|[\\/])mobile([\\/]|$)/i,
  /(^|[\\/])cmd([\\/]|$)/i,
  /(^|[\\/])internal([\\/]|$)/i,
  /(^|[\\/])data([\\/]|$)/i,
  /(^|[\\/])backups([\\/]|$)/i,
  /(^|[\\/])uploads([\\/]|$)/i,
  /(^|[\\/])server[\\/]tests([\\/]|$)/i,
  /(^|[\\/])\.smart-attendance/i,
  /(^|[\\/])\.env(\..+)?$/i,
  /(^|[\\/])Dockerfile(\..*)?$/i,
  /(^|[\\/])docker-compose(\..+)?\.ya?ml$/i,
  /(^|[\\/])nginx\.conf$/i,
  /\.go$/i,
  /(^|[\\/])go\.(mod|sum)$/i,
  /\.map$/i,
  /\.zip$/i,
  /\.(test|spec)\.[jt]sx?$/i,
  /\.(key|pem|jks|keystore|p12|pfx|sqlite|sqlite3|db)$/i,
];

const FORBIDDEN_STATIC_PATHS = [
  /(^|[\\/])package(-lock)?\.json$/i,
  /(^|[\\/])dist-server([\\/]|$)/i,
  /(^|[\\/])migrations([\\/]|$)/i,
  /(^|[\\/])server([\\/]|$)/i,
  /\.mjs$/i,
  /\.ts$/i,
];

const EXCLUDED_SUMMARY_LIST = [
  'node_modules/',
  '.env and .env.* files',
  'web-app/ and web-app-setup/ (nested archives)',
  'local databases (data/, backups/, uploads/, *.sqlite, *.db, .smart-attendance*)',
  'mobile/ folder (Android/Capacitor sources & APKs)',
  'openspec/ folder (spec-driven workflow documents)',
  'server/tests/ and *.test.* / *.spec.* files',
  'source maps (*.map)',
  'Go sources (cmd/, internal/, *.go, go.mod)',
  'Docker configs (Dockerfile*, docker-compose*.yml, nginx.conf)',
  'secrets & keys (*.key, *.pem, *.jks, *.keystore, *.p12, *.pfx)',
  'server code & migrations omitted from hrms-static zip',
];

const DEV_OR_FRONTEND_ONLY_DEPS = new Set([
  '@google/genai',
  '@tailwindcss/vite',
  '@types/leaflet',
  '@types/pdfkit',
  '@types/pg',
  '@types/qrcode',
  '@vitejs/plugin-react',
  'leaflet',
  'lucide-react',
  'motion',
  'react',
  'react-dom',
  'vite',
]);

// --- Pure Node ZIP Writer (cross-platform: Windows, macOS, Linux, AI Studio) ---
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
  const year = Math.max(1980, date.getUTCFullYear());
  const dosTime =
    ((date.getUTCHours() & 0x1f) << 11) |
    ((date.getUTCMinutes() & 0x3f) << 5) |
    ((Math.floor(date.getUTCSeconds() / 2)) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getUTCMonth() + 1) & 0x0f) << 5) |
    (date.getUTCDate() & 0x1f);
  return { dosTime, dosDate };
}

function collectFilesRecursive(dir, baseDir = dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const rel = path.relative(baseDir, abs).split(path.sep).join('/');
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(abs, baseDir));
    } else if (entry.isFile()) {
      out.push({ abs, rel, stat: fs.statSync(abs) });
    }
  }
  return out;
}

function writeZipFromDirectory(sourceDir, outZipPath) {
  const files = collectFilesRecursive(sourceDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const f of files) {
    const raw = fs.readFileSync(f.abs);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(raw);
    const nameBuf = Buffer.from(f.rel, 'utf8');
    const { dosTime, dosDate } = toDosTimeDate(f.stat.mtime);

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0x0800, 6);
    localHdr.writeUInt16LE(method, 8);
    localHdr.writeUInt16LE(dosTime, 10);
    localHdr.writeUInt16LE(dosDate, 12);
    localHdr.writeUInt32LE(checksum, 14);
    localHdr.writeUInt32LE(payload.length, 18);
    localHdr.writeUInt32LE(raw.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    localParts.push(localHdr, nameBuf, payload);

    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE(0x0314, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(0x0800, 8);
    centralHdr.writeUInt16LE(method, 10);
    centralHdr.writeUInt16LE(dosTime, 12);
    centralHdr.writeUInt16LE(dosDate, 14);
    centralHdr.writeUInt32LE(checksum, 16);
    centralHdr.writeUInt32LE(payload.length, 20);
    centralHdr.writeUInt32LE(raw.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHdr.writeUInt32LE(offset, 42);

    centralParts.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.mkdirSync(path.dirname(outZipPath), { recursive: true });
  const zipBuffer = Buffer.concat([...localParts, ...centralParts, eocd]);
  fs.writeFileSync(outZipPath, zipBuffer);
  return { fileCount: files.length, zipBytes: zipBuffer.length };
}

function shouldExcludeCopy(srcPath) {
  const rel = path.relative(ROOT_DIR, srcPath);
  for (const pat of FORBIDDEN_PATH_PATTERNS) {
    if (pat.test(rel)) return true;
  }
  return false;
}

function copyFilteredDir(srcDir, dstDir) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (shouldExcludeCopy(src)) continue;
    if (entry.isDirectory()) {
      copyFilteredDir(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

function assertCleanStagingDirectory(stagingDir, isStatic = false) {
  const files = collectFilesRecursive(stagingDir);
  for (const f of files) {
    for (const pat of FORBIDDEN_PATH_PATTERNS) {
      if (pat.test(f.rel)) {
        throw new Error(
          `[SECURITY ABORT] Refusing to package forbidden/secret-looking file "${f.rel}" (matched ${pat}).`,
        );
      }
    }
    if (isStatic) {
      for (const pat of FORBIDDEN_STATIC_PATHS) {
        if (pat.test(f.rel)) {
          throw new Error(
            `[SECURITY ABORT] Refusing to include server/build file "${f.rel}" inside static bundle.`,
          );
        }
      }
    }
    if (f.rel.endsWith('.json') || f.rel.endsWith('.txt') || f.rel.endsWith('.yml')) {
      const content = fs.readFileSync(f.abs, 'utf8');
      if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(content)) {
        throw new Error(
          `[SECURITY ABORT] Refusing to package private key material detected in "${f.rel}".`,
        );
      }
    }
  }
}

function buildStaticHtaccess(basePath) {
  const normBase = normalizeBasePath(basePath);
  return `# Apache / cPanel SPA Rewrite, HTTPS Enforcement, Compression & Caching (BASE_PATH=${normBase})
Options -Indexes

<IfModule mod_rewrite.c>
  RewriteEngine On
  RewriteBase ${normBase}

  # Force HTTPS when running on a public domain (skip localhost loopback)
  RewriteCond %{HTTP_HOST} !^(localhost|127\\.0\\.0\\.1)(:\\d+)?$ [NC]
  RewriteCond %{HTTPS} !=on
  RewriteCond %{HTTP:X-Forwarded-Proto} !https [NC]
  RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]

  # Serve existing files and directories directly
  RewriteCond %{REQUEST_FILENAME} -f [OR]
  RewriteCond %{REQUEST_FILENAME} -d
  RewriteRule ^ - [L]

  # Route all client-side SPA routes to index.html under ${normBase}
  RewriteRule . ${normBase}index.html [L]
</IfModule>

<IfModule mod_headers.c>
  <FilesMatch "^(index\\.html|config\\.json|sw\\.js)$">
    Header set Cache-Control "no-store, no-cache, must-revalidate, max-age=0"
    Header set Pragma "no-cache"
  </FilesMatch>

  <FilesMatch "\\.(js|css|png|jpg|jpeg|webp|svg|woff2|ico)$">
    Header set Cache-Control "public, max-age=31536000, immutable"
  </FilesMatch>
</IfModule>

<IfModule mod_deflate.c>
  AddOutputFilterByType DEFLATE text/html text/plain text/css text/javascript application/javascript application/json image/svg+xml application/manifest+json
</IfModule>
`;
}

function emitEvent(type, payload) {
  if (JSON_EVENTS) {
    process.stdout.write(`::G1B_EVENT::${JSON.stringify({ type, ...payload })}\n`);
  }
}

function resolveBuildTools() {
  const req = createRequire(path.join(ROOT_DIR, 'package.json'));
  const missingTools = [];
  let viteBinPath = '';

  try {
    const vitePkgJson = req.resolve('vite/package.json');
    const vitePkg = JSON.parse(fs.readFileSync(vitePkgJson, 'utf8'));
    const binRel = typeof vitePkg.bin === 'string' ? vitePkg.bin : vitePkg.bin?.vite || 'bin/vite.js';
    const candidate = path.resolve(path.dirname(vitePkgJson), binRel);
    if (fs.existsSync(candidate)) {
      viteBinPath = candidate;
    } else {
      missingTools.push('vite');
    }
  } catch {
    missingTools.push('vite');
  }

  let hasEsbuild = false;
  try {
    req.resolve('esbuild');
    hasEsbuild = true;
  } catch {
    missingTools.push('esbuild');
  }

  if (!fs.existsSync(path.join(ROOT_DIR, 'server.ts'))) {
    missingTools.push('server.ts (source tree)');
  }
  if (!fs.existsSync(path.join(ROOT_DIR, 'index.html'))) {
    missingTools.push('index.html (frontend source)');
  }

  if (missingTools.length > 0 || !hasEsbuild) {
    throw new Error(
      `Cannot build web package: missing build tool(s) or source files (${missingTools.join(', ')}). ` +
        `Run "npm install" and "npm run package:web" in a full development checkout using deploy/build-package.mjs, ` +
        `or follow the upload instructions in web-app/README.txt.`,
    );
  }

  return { viteBinPath };
}

function pruneOldZipsByKind(outputDir, pattern, newestZipName, keepCount = MAX_RETAINED_PER_KIND) {
  if (!fs.existsSync(outputDir)) return [];
  const entries = fs
    .readdirSync(outputDir, { withFileTypes: true })
    .filter((d) => d.isFile() && pattern.test(d.name))
    .map((d) => {
      const abs = path.join(outputDir, d.name);
      return { name: d.name, abs, mtimeMs: fs.statSync(abs).mtimeMs };
    });

  entries.sort((a, b) => {
    if (a.name === newestZipName) return -1;
    if (b.name === newestZipName) return 1;
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return b.name.localeCompare(a.name);
  });

  const removed = [];
  for (const stale of entries.slice(keepCount)) {
    fs.unlinkSync(stale.abs);
    removed.push(stale.name);
  }
  return removed;
}

async function main() {
  const pkgPath = path.join(ROOT_DIR, 'package.json');
  const rootPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const version = String(rootPkg.version || '').trim();
  if (!version || version === '0.0.0') {
    throw new Error(`Invalid package.json version "${version}". Set a release semver (e.g. 1.5.0) before packaging.`);
  }

  const basePath = normalizeBasePath(readCliFlag('--base-path=') ?? process.env.BASE_PATH ?? '/');
  const apiBaseUrl = normalizeOriginOrUrl(readCliFlag('--api-base-url=') ?? process.env.API_BASE_URL ?? '');
  const defaultCompanyCode = String(
    readCliFlag('--company-code=') ?? process.env.DEFAULT_COMPANY_CODE ?? '',
  )
    .trim()
    .toUpperCase();
  const publicAppUrl = composePublicUrl(
    readCliFlag('--public-app-url=') ?? process.env.PUBLIC_APP_URL ?? '',
    basePath,
  );
  const buildDateUtc = new Date().toISOString();

  console.log(
    `[1/5] Packaging HRMS Full + Static v${version} (BASE_PATH=${basePath}, API_BASE_URL=${apiBaseUrl || '(same-origin)'}, ${buildDateUtc})...`,
  );
  emitEvent('progress', {
    stepNumber: 1,
    totalSteps: 5,
    key: 'preflight',
    label: 'Verify build tools & version',
    status: 'running',
    percent: 10,
    message: `Checking vite, esbuild, and package version v${version} (BASE_PATH=${basePath})...`,
  });
  const { viteBinPath } = resolveBuildTools();
  emitEvent('progress', {
    stepNumber: 1,
    totalSteps: 5,
    key: 'preflight',
    label: 'Verify build tools & version',
    status: 'completed',
    percent: 20,
    message: `Verified vite & esbuild for HRMS v${version} (${basePath}).`,
  });

  // Step 2: Build frontend cleanly with BASE_PATH
  console.log(`[2/5] Running production Vite frontend build (BASE_PATH=${basePath})...`);
  emitEvent('progress', {
    stepNumber: 2,
    totalSteps: 5,
    key: 'frontend_build',
    label: 'Build production frontend (Vite)',
    status: 'running',
    percent: 25,
    message: `Bundling React frontend into dist/ with BASE_PATH=${basePath}...`,
  });
  execFileSync(process.execPath, [viteBinPath, 'build'], {
    cwd: ROOT_DIR,
    stdio: JSON_EVENTS ? 'pipe' : 'inherit',
    env: { ...process.env, NODE_ENV: 'production', BASE_PATH: basePath },
  });
  emitEvent('progress', {
    stepNumber: 2,
    totalSteps: 5,
    key: 'frontend_build',
    label: 'Build production frontend (Vite)',
    status: 'completed',
    percent: 45,
    message: `Production frontend built cleanly into dist/ for BASE_PATH=${basePath}.`,
  });

  // Step 3: Compile & bundle server + migrate CLI via esbuild into dist-server/
  console.log('[3/5] Bundling production Node 22 server and migration CLI into dist-server/...');
  emitEvent('progress', {
    stepNumber: 3,
    totalSteps: 5,
    key: 'server_bundle',
    label: 'Compile Node 22 server (esbuild)',
    status: 'running',
    percent: 50,
    message: 'Compiling dist-server/server.mjs and dist-server/migrate.mjs...',
  });
  const distServerDir = path.join(ROOT_DIR, 'dist-server');
  fs.rmSync(distServerDir, { recursive: true, force: true });
  fs.mkdirSync(distServerDir, { recursive: true });

  const esbuildMod = await import('esbuild');
  const esmBanner = {
    js: "import { createRequire as __saCreateRequire } from 'node:module'; const require = __saCreateRequire(import.meta.url);",
  };

  await esbuildMod.build({
    entryPoints: [path.join(ROOT_DIR, 'server.ts')],
    outfile: path.join(distServerDir, 'server.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    packages: 'external',
    sourcemap: false,
    minify: false,
    banner: esmBanner,
  });

  await esbuildMod.build({
    entryPoints: [path.join(ROOT_DIR, 'server', 'cli', 'migrate.ts')],
    outfile: path.join(distServerDir, 'migrate.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    packages: 'external',
    sourcemap: false,
    minify: false,
    banner: esmBanner,
  });

  fs.writeFileSync(
    path.join(distServerDir, 'build-meta.json'),
    JSON.stringify(
      {
        version,
        basePath,
        buildDateUtc,
        nodeVersion: process.version,
        target: 'godaddy-nodejs-22',
      },
      null,
      2,
    ),
    'utf8',
  );
  emitEvent('progress', {
    stepNumber: 3,
    totalSteps: 5,
    key: 'server_bundle',
    label: 'Compile Node 22 server (esbuild)',
    status: 'completed',
    percent: 65,
    message: 'Compiled server.mjs, migrate.mjs, and build-meta.json cleanly.',
  });

  // Step 4: Populate clean staging directories for BOTH hrms-full and hrms-static & audit secrets
  console.log('[4/5] Staging hrms-full and hrms-static bundles & running security audit...');
  emitEvent('progress', {
    stepNumber: 4,
    totalSteps: 5,
    key: 'stage_audit',
    label: 'Stage Full & Static bundles & run secret audit',
    status: 'running',
    percent: 72,
    message: 'Staging hrms-full + hrms-static bundles and scanning for secrets or leaks...',
  });

  const stagingBase = path.join(ROOT_DIR, 'deploy', 'staging');
  fs.rmSync(stagingBase, { recursive: true, force: true });

  // --- 4A: Stage hrms-full ---
  const stagingFullDir = path.join(stagingBase, `hrms-full-v${version}`);
  fs.mkdirSync(stagingFullDir, { recursive: true });

  copyFilteredDir(path.join(ROOT_DIR, 'dist'), path.join(stagingFullDir, 'dist'));
  copyFilteredDir(distServerDir, path.join(stagingFullDir, 'dist-server'));
  copyFilteredDir(path.join(ROOT_DIR, 'public'), path.join(stagingFullDir, 'public'));

  if (fs.existsSync(path.join(ROOT_DIR, 'VERSION'))) {
    fs.copyFileSync(path.join(ROOT_DIR, 'VERSION'), path.join(stagingFullDir, 'VERSION'));
  }

  const migrationsStageDir = path.join(stagingFullDir, 'migrations');
  fs.mkdirSync(migrationsStageDir, { recursive: true });
  const migrationSources = [
    path.join(ROOT_DIR, 'server', 'modules', 'migrations.ts'),
    path.join(ROOT_DIR, 'server', 'modules', 'db-lifecycle.ts'),
    path.join(ROOT_DIR, 'server', 'modules', 'tdc_rak_seed.ts'),
    path.join(ROOT_DIR, 'server', 'modules', 'rbac.ts'),
  ];
  for (const src of migrationSources) {
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(migrationsStageDir, path.basename(src)));
    }
  }

  const prodDeps = {};
  for (const [dep, spec] of Object.entries(rootPkg.dependencies || {})) {
    if (!DEV_OR_FRONTEND_ONLY_DEPS.has(dep) && dep !== 'sharp') {
      prodDeps[dep] = spec;
    }
  }
  const prodOptionalDeps = { ...(rootPkg.optionalDependencies || {}) };
  if (rootPkg.dependencies?.sharp && !prodOptionalDeps.sharp) {
    prodOptionalDeps.sharp = rootPkg.dependencies.sharp;
  }

  const prodPkg = {
    name: rootPkg.name || 'hrms-workspace',
    private: true,
    version,
    type: 'module',
    engines: {
      node: '>=22 <23',
    },
    scripts: {
      build: 'node -e "console.log(\'Prebuilt dist and dist-server bundle ready\')"',
      start: 'node dist-server/server.mjs',
      migrate: 'node dist-server/migrate.mjs',
    },
    dependencies: prodDeps,
    optionalDependencies: prodOptionalDeps,
  };
  fs.writeFileSync(path.join(stagingFullDir, 'package.json'), JSON.stringify(prodPkg, null, 2) + '\n', 'utf8');

  fs.writeFileSync(
    path.join(stagingFullDir, 'config.json'),
    JSON.stringify(
      {
        mode: 'full',
        version,
        basePath,
        apiBaseUrl: '',
        defaultCompanyCode: defaultCompanyCode || '',
        publicAppUrl: publicAppUrl || '',
        generatedAtUtc: buildDateUtc,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  if (fs.existsSync(path.join(ROOT_DIR, 'package-lock.json'))) {
    fs.copyFileSync(path.join(ROOT_DIR, 'package-lock.json'), path.join(stagingFullDir, 'package-lock.json'));
  } else if (fs.existsSync(path.join(ROOT_DIR, 'npm-shrinkwrap.json'))) {
    fs.copyFileSync(path.join(ROOT_DIR, 'npm-shrinkwrap.json'), path.join(stagingFullDir, 'npm-shrinkwrap.json'));
  } else if (fs.existsSync(path.join(ROOT_DIR, 'bun.lock'))) {
    fs.copyFileSync(path.join(ROOT_DIR, 'bun.lock'), path.join(stagingFullDir, 'bun.lock'));
  }

  // --- 4B: Stage hrms-static ---
  const stagingStaticDir = path.join(stagingBase, `hrms-static-v${version}`);
  fs.mkdirSync(stagingStaticDir, { recursive: true });
  copyFilteredDir(path.join(ROOT_DIR, 'dist'), stagingStaticDir);

  if (!fs.existsSync(path.join(stagingStaticDir, 'favicon.ico')) && fs.existsSync(path.join(ROOT_DIR, 'favicon.ico'))) {
    fs.copyFileSync(path.join(ROOT_DIR, 'favicon.ico'), path.join(stagingStaticDir, 'favicon.ico'));
  }

  fs.writeFileSync(
    path.join(stagingStaticDir, 'config.json'),
    JSON.stringify(
      {
        mode: 'static',
        version,
        basePath,
        apiBaseUrl: apiBaseUrl || '',
        defaultCompanyCode: defaultCompanyCode || '',
        publicAppUrl: publicAppUrl || '',
        generatedAtUtc: buildDateUtc,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  fs.writeFileSync(path.join(stagingStaticDir, '.htaccess'), buildStaticHtaccess(basePath), 'utf8');

  assertCleanStagingDirectory(stagingFullDir, false);
  assertCleanStagingDirectory(stagingStaticDir, true);

  emitEvent('progress', {
    stepNumber: 4,
    totalSteps: 5,
    key: 'stage_audit',
    label: 'Stage Full & Static bundles & run secret audit',
    status: 'completed',
    percent: 84,
    message: 'Secret & static-isolation audits passed for both hrms-full and hrms-static.',
  });

  // Step 5: Write both zip archives directly inside top-level web-app/
  emitEvent('progress', {
    stepNumber: 5,
    totalSteps: 5,
    key: 'write_zip',
    label: 'Create dual zips in web-app/',
    status: 'running',
    percent: 90,
    message: 'Writing hrms-full and hrms-static zip archives and computing SHA-256...',
  });

  const zipOutDir = path.join(ROOT_DIR, 'web-app');
  fs.mkdirSync(zipOutDir, { recursive: true });

  const fullZipName = `hrms-full-v${version}.zip`;
  const staticZipName = `hrms-static-v${version}.zip`;
  const fullZipPath = path.join(zipOutDir, fullZipName);
  const staticZipPath = path.join(zipOutDir, staticZipName);

  const fullPack = writeZipFromDirectory(stagingFullDir, fullZipPath);
  const staticPack = writeZipFromDirectory(stagingStaticDir, staticZipPath);

  const fullSha256 = crypto.createHash('sha256').update(fs.readFileSync(fullZipPath)).digest('hex');
  const staticSha256 = crypto.createHash('sha256').update(fs.readFileSync(staticZipPath)).digest('hex');

  const fullTopLevelItems = fs
    .readdirSync(stagingFullDir, { withFileTypes: true })
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
    .sort();
  const staticTopLevelItems = fs
    .readdirSync(stagingStaticDir, { withFileTypes: true })
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
    .sort();

  const prunedFull = pruneOldZipsByKind(zipOutDir, /^hrms-full-v.*\.zip$/i, fullZipName, MAX_RETAINED_PER_KIND);
  const prunedStatic = pruneOldZipsByKind(zipOutDir, /^hrms-static-v.*\.zip$/i, staticZipName, MAX_RETAINED_PER_KIND);
  const prunedOldZips = [...prunedFull, ...prunedStatic];

  fs.rmSync(stagingBase, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT_DIR, 'deploy', 'dist'), { recursive: true, force: true });

  const fullRelPath = path.relative(ROOT_DIR, fullZipPath).split(path.sep).join('/');
  const staticRelPath = path.relative(ROOT_DIR, staticZipPath).split(path.sep).join('/');

  const fullPackageMeta = {
    kind: 'full',
    fileName: fullZipName,
    relativePath: fullRelPath,
    version,
    sizeBytes: fullPack.zipBytes,
    sha256: fullSha256,
    fileCount: fullPack.fileCount,
    buildDateUtc,
    basePath,
    apiBaseUrl: '',
    defaultCompanyCode,
    publicAppUrl,
    includedTopLevelItems: fullTopLevelItems,
    excludedItems: EXCLUDED_SUMMARY_LIST,
    prunedOldZips: prunedFull,
  };

  const staticPackageMeta = {
    kind: 'static',
    fileName: staticZipName,
    relativePath: staticRelPath,
    version,
    sizeBytes: staticPack.zipBytes,
    sha256: staticSha256,
    fileCount: staticPack.fileCount,
    buildDateUtc,
    basePath,
    apiBaseUrl,
    defaultCompanyCode,
    publicAppUrl,
    includedTopLevelItems: staticTopLevelItems,
    excludedItems: EXCLUDED_SUMMARY_LIST,
    prunedOldZips: prunedStatic,
  };

  emitEvent('progress', {
    stepNumber: 5,
    totalSteps: 5,
    key: 'write_zip',
    label: 'Create dual zips in web-app/',
    status: 'completed',
    percent: 100,
    message: `Created ${fullRelPath} (${(fullPack.zipBytes / (1024 * 1024)).toFixed(2)} MB) and ${staticRelPath} (${(staticPack.zipBytes / (1024 * 1024)).toFixed(2)} MB).`,
  });

  emitEvent('result', {
    ...fullPackageMeta,
    fullPackage: fullPackageMeta,
    staticPackage: staticPackageMeta,
    prunedOldZips,
  });

  console.log('[5/5] Both packages ready in web-app/.');
  console.log(`Full Zip:        ${fullRelPath} (${fullPack.zipBytes} bytes, ${(fullPack.zipBytes / (1024 * 1024)).toFixed(2)} MB, ${fullPack.fileCount} files)`);
  console.log(`Full SHA-256:    ${fullSha256}`);
  console.log(`Full Root Items: ${fullTopLevelItems.join(', ')}`);
  console.log(`Static Zip:      ${staticRelPath} (${staticPack.zipBytes} bytes, ${(staticPack.zipBytes / (1024 * 1024)).toFixed(2)} MB, ${staticPack.fileCount} files)`);
  console.log(`Static SHA-256:  ${staticSha256}`);
  console.log(`Static Root:     ${staticTopLevelItems.join(', ')}`);
  console.log(`Config:          BASE_PATH=${basePath}, API_BASE_URL=${apiBaseUrl || '(same-origin)'}, DEFAULT_COMPANY_CODE=${defaultCompanyCode || '(none)'}`);
  console.log(`Excluded Items:  ${EXCLUDED_SUMMARY_LIST.join('; ')}`);
  if (prunedOldZips.length > 0) {
    console.log(`Pruned Old Zips: ${prunedOldZips.join(', ')}`);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  emitEvent('error', { message: msg });
  console.error('Packaging failed:', msg);
  process.exit(1);
});
