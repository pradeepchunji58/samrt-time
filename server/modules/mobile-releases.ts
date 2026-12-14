import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../app-context.ts';
import { uuidv7 } from '../crypto.ts';
import {
  composeRoutePublicUrl,
  DEFAULT_PUBLIC_APP_URL,
  getConfiguredBasePath,
  normalizePublicAppUrlInput,
  type MobilePackageInfo,
} from '../server-config.ts';
import { composePublicAppUrl, joinBasePath } from '../../shared/base-path.ts';
import type { Company, WizardDraftPayload } from '../store.ts';
import { providerLabel, type FileStore, type VaultProvider } from './document-vault.ts';
import { sha256HexBuffer, validateSingleApkZip } from './zip-builder.ts';

export const MOBILE_RELEASES_DRAFT_KEY = 'mobile:releases:v1';
export const MOBILE_RELEASE_MAX_BYTES = 200 * 1024 * 1024; // 200 MB
export const MOBILE_RELEASE_RETENTION_LIMIT = 4; // current + previous 3 releases
export const MINIMUM_MOBILE_APP_VERSION = '1.0.0';
export const MINIMUM_ANDROID_VERSION = '6.0 (API 23)';

export interface MobileReleaseRecord {
  id: string;
  version: string;
  buildNumber: number;
  apkFileName: string;
  zipFileName: string;
  sizeBytes: number;
  sha256: string;
  releasedAtUtc: string;
  isCurrent: boolean;
  downloadCount: number;
  storageProvider: VaultProvider;
  storageKey: string;
  providerRef: string;
  vaultCompanyId: string;
  uploadedBy?: string;
  uploadedByName?: string;
}

export interface MobileFallbackRelease {
  version: string;
  apkFileName: string;
  zipFileName: string;
  filePath: string;
  sizeBytes: number;
  sha256: string;
  releasedAtUtc: string;
  downloadCount: number;
}

export interface MobileReleaseCatalogState {
  releases: MobileReleaseRecord[];
  fallbackDownloadCounts: Record<string, number>;
  updatedAtUtc: string;
}

export interface ResolvedVaultStorageTarget {
  companyId: string;
  companyCode: string;
  activeProvider: VaultProvider;
  providerLabel: string;
  externalProviderConfigured: boolean;
  fileStore: FileStore;
}

export class MobileReleaseError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, code: string, statusCode = 400) {
    super(message);
    this.name = 'MobileReleaseError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function getPublicDownloadsDir(): string {
  return path.resolve(process.cwd(), 'public/downloads');
}

export function readPubspecVersion(): { version: string; buildNumber: number } {
  try {
    const pubspecPath = path.resolve(process.cwd(), 'mobile/pubspec.yaml');
    if (fs.existsSync(pubspecPath)) {
      const content = fs.readFileSync(pubspecPath, 'utf8');
      const m = content.match(/^version:\s*([0-9]+\.[0-9]+\.[0-9]+)(?:\+([0-9]+))?/m);
      if (m) {
        return {
          version: m[1],
          buildNumber: Number(m[2] || 1) || 1,
        };
      }
    }
  } catch {
    // fallback defaults
  }
  return { version: '1.0.0', buildNumber: 1 };
}

export function writeMobileAppEnv(resolvedPublicUrl: string, version: string, buildNumber: number): void {
  try {
    const mobileDir = path.resolve(process.cwd(), 'mobile');
    if (fs.existsSync(mobileDir)) {
      fs.writeFileSync(
        path.join(mobileDir, 'app.env'),
        `# Auto-generated from Web UI / Server settings\nPUBLIC_APP_URL=${resolvedPublicUrl}\nAPI_BASE_URL=${resolvedPublicUrl}\nAPP_VERSION=${version}\nAPP_BUILD_NUMBER=${buildNumber}\n`,
        'utf8',
      );
    }
  } catch {
    // Non-fatal in read-only containers
  }
}

export function parseVersionCandidate(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  const withoutLeadingV = clean.replace(/^v(?=\d)/i, '');
  if (/^\d+\.\d+(?:\.\d+)?(?:[+-][a-zA-Z0-9._-]+)?$/.test(withoutLeadingV)) {
    return withoutLeadingV;
  }
  const match = clean.match(/(?:^|[-_v/\\])(\d+\.\d+(?:\.\d+)?(?:\+\d+)?)(?=\.apk$|\.zip$|[-_+]|$)/i);
  if (match?.[1]) {
    return match[1];
  }
  return '';
}

export function resolveReleaseVersion(opts: {
  explicitVersion?: string;
  zipFileName?: string;
  apkEntryName?: string;
}): string {
  const explicitRaw = (opts.explicitVersion || '').trim();
  if (explicitRaw) {
    const cleaned = explicitRaw.replace(/^v(?=\d)/i, '');
    if (!/^\d+\.\d+(?:\.\d+)?(?:[+-][a-zA-Z0-9._-]+)?$/.test(cleaned)) {
      throw new MobileReleaseError(
        'Version must look like 1.0.0 (major.minor.patch).',
        'INVALID_VERSION',
        400,
      );
    }
    return cleaned;
  }

  const fromZip = parseVersionCandidate(opts.zipFileName || '');
  if (fromZip) return fromZip;

  const fromApk = parseVersionCandidate(opts.apkEntryName || '');
  if (fromApk) return fromApk;

  throw new MobileReleaseError(
    'Could not read the app version from the filename. Include it in the filename (for example smart-attendance-android-v1.0.0.zip) or enter the Version field.',
    'VERSION_REQUIRED',
    400,
  );
}

export function parseBuildNumberFromVersion(version: string, fallback = 1): number {
  const plusMatch = version.match(/\+(\d+)$/);
  if (plusMatch?.[1]) {
    const n = Number(plusMatch[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return fallback;
}

export async function loadMobileReleaseCatalog(ctx: AppContext): Promise<MobileReleaseCatalogState> {
  const store = ctx.getStore();
  const raw = (await store.getWizardDraft(MOBILE_RELEASES_DRAFT_KEY)) as unknown;
  if (raw && typeof raw === 'object') {
    const obj = raw as Partial<MobileReleaseCatalogState>;
    const releases = Array.isArray(obj.releases)
      ? obj.releases
          .filter((r): r is MobileReleaseRecord => Boolean(r && typeof r.id === 'string' && typeof r.version === 'string'))
          .slice(0, MOBILE_RELEASE_RETENTION_LIMIT)
      : [];
    const fallbackDownloadCounts: Record<string, number> = {};
    if (obj.fallbackDownloadCounts && typeof obj.fallbackDownloadCounts === 'object') {
      for (const [k, v] of Object.entries(obj.fallbackDownloadCounts)) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
          fallbackDownloadCounts[k] = Math.floor(v);
        }
      }
    }
    return {
      releases,
      fallbackDownloadCounts,
      updatedAtUtc: typeof obj.updatedAtUtc === 'string' ? obj.updatedAtUtc : new Date().toISOString(),
    };
  }
  return {
    releases: [],
    fallbackDownloadCounts: {},
    updatedAtUtc: new Date().toISOString(),
  };
}

export async function saveMobileReleaseCatalog(
  ctx: AppContext,
  catalog: MobileReleaseCatalogState,
): Promise<void> {
  const store = ctx.getStore();
  const normalized: MobileReleaseCatalogState = {
    releases: catalog.releases.slice(0, MOBILE_RELEASE_RETENTION_LIMIT),
    fallbackDownloadCounts: { ...catalog.fallbackDownloadCounts },
    updatedAtUtc: new Date().toISOString(),
  };
  await store.saveWizardDraft(MOBILE_RELEASES_DRAFT_KEY, normalized as unknown as WizardDraftPayload);
}

export async function resolveMobileVaultTarget(
  ctx: AppContext,
  preferredCompanyId?: string,
): Promise<ResolvedVaultStorageTarget> {
  const store = ctx.getStore();
  const companies: Company[] = await store.listCompanies();

  const orderedCompanies: Company[] = [];
  if (preferredCompanyId) {
    const pref = companies.find((c) => c.id === preferredCompanyId);
    if (pref) orderedCompanies.push(pref);
  }
  for (const c of companies) {
    if (!orderedCompanies.some((o) => o.id === c.id)) {
      orderedCompanies.push(c);
    }
  }

  let chosenCompany: Company | null = orderedCompanies[0] ?? null;
  let chosenProvider: VaultProvider = 'builtin';

  // Prefer preferred company's active external vault provider, otherwise any company's active external provider
  for (const comp of orderedCompanies) {
    const configs = await store.listDocumentVaultConfigs(comp.id);
    const activeExternal = configs.find(
      (c) => c.isActive && c.provider !== 'builtin',
    );
    if (activeExternal) {
      chosenCompany = comp;
      chosenProvider = activeExternal.provider;
      break;
    }
  }

  const targetCompanyId = chosenCompany?.id || preferredCompanyId || 'system';
  const targetCompanyCode = chosenCompany?.code || chosenCompany?.slug?.toUpperCase() || 'SYS';
  const resolved = await ctx.documentVault.resolver.resolveActiveStore(targetCompanyId);

  return {
    companyId: targetCompanyId,
    companyCode: targetCompanyCode,
    activeProvider: resolved.provider || chosenProvider,
    providerLabel: providerLabel(resolved.provider || chosenProvider),
    externalProviderConfigured: (resolved.provider || chosenProvider) !== 'builtin',
    fileStore: resolved.store,
  };
}

function compareSemverDesc(a: string, b: string): number {
  const partsA = a.split('+')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const partsB = b.split('+')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    const diff = (partsB[i] || 0) - (partsA[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function scanPublicDownloadsFallback(
  counts: Record<string, number> = {},
): MobileFallbackRelease | null {
  const dir = getPublicDownloadsDir();
  if (!fs.existsSync(dir)) return null;
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }

  const candidates: MobileFallbackRelease[] = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.zip')) continue;
    const fullPath = path.resolve(dir, ent.name);
    if (!fullPath.startsWith(dir + path.sep)) continue;
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile() || stat.size === 0 || stat.size > MOBILE_RELEASE_MAX_BYTES) continue;
      const buf = fs.readFileSync(fullPath);
      const check = validateSingleApkZip(buf);
      if (!check.ok || !check.apkEntryName) continue;
      const version =
        parseVersionCandidate(ent.name) ||
        parseVersionCandidate(check.apkEntryName) ||
        readPubspecVersion().version;
      const sha256 = sha256HexBuffer(buf);
      const countKey = `${ent.name}:${sha256}`;
      candidates.push({
        version,
        apkFileName: check.apkEntryName,
        zipFileName: ent.name,
        filePath: fullPath,
        sizeBytes: stat.size,
        sha256,
        releasedAtUtc: stat.mtime.toISOString(),
        downloadCount: counts[countKey] ?? 0,
      });
    } catch {
      // Skip invalid zip candidate in public/downloads
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const timeDiff = Date.parse(b.releasedAtUtc) - Date.parse(a.releasedAtUtc);
    if (timeDiff !== 0) return timeDiff;
    return compareSemverDesc(a.version, b.version);
  });
  return candidates[0];
}

function syncServerConfigWithRelease(
  ctx: AppContext,
  release: {
    id?: string;
    version: string;
    buildNumber: number;
    zipFileName: string;
    apkFileName: string;
    sha256: string;
    sizeBytes: number;
    releasedAtUtc: string;
    downloadCount: number;
    storageProvider?: VaultProvider;
    storageKey?: string;
    source: 'vault' | 'public_downloads';
  },
  publicAppUrl: string,
): MobilePackageInfo {
  const pkgInfo: MobilePackageInfo = {
    ...(release.id ? { releaseId: release.id } : {}),
    version: release.version,
    buildNumber: release.buildNumber,
    zipFileName: release.zipFileName,
    apkFileName: release.apkFileName,
    apkIncluded: true,
    sha256: release.sha256,
    sizeBytes: release.sizeBytes,
    publicAppUrl,
    minimumAndroidVersion: MINIMUM_ANDROID_VERSION,
    minimumAppVersion: MINIMUM_MOBILE_APP_VERSION,
    builtAtUtc: release.releasedAtUtc,
    releaseDateUtc: release.releasedAtUtc,
    downloadCount: release.downloadCount,
    ...(release.storageProvider ? { storageProvider: release.storageProvider } : {}),
    ...(release.storageKey ? { storageKey: release.storageKey } : {}),
    source: release.source,
  };
  ctx.serverConfig?.saveMobilePackageInfo(pkgInfo);
  return pkgInfo;
}

export async function publishUploadedMobileZip(
  ctx: AppContext,
  params: {
    buffer: Buffer;
    originalFileName?: string;
    explicitVersion?: string;
    preferredCompanyId?: string;
    actorUserId?: string;
    actorName?: string;
  },
): Promise<{
  release: MobileReleaseRecord;
  releases: MobileReleaseRecord[];
  vaultTarget: ResolvedVaultStorageTarget;
}> {
  const { buffer } = params;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new MobileReleaseError('Uploaded file is empty.', 'EMPTY_FILE', 400);
  }
  if (buffer.length > MOBILE_RELEASE_MAX_BYTES) {
    throw new MobileReleaseError(
      'Uploaded ZIP exceeds the maximum allowed size of 200 MB.',
      'FILE_TOO_LARGE',
      413,
    );
  }

  const validation = validateSingleApkZip(buffer);
  if (!validation.ok || !validation.apkEntryName) {
    throw new MobileReleaseError(
      validation.error || 'ZIP must contain exactly one .apk file.',
      'INVALID_APK_ZIP',
      400,
    );
  }

  const version = resolveReleaseVersion({
    explicitVersion: params.explicitVersion,
    zipFileName: params.originalFileName,
    apkEntryName: validation.apkEntryName,
  });

  const pubspec = readPubspecVersion();
  const buildNumber = parseBuildNumberFromVersion(version, pubspec.buildNumber);
  const sha256 = sha256HexBuffer(buffer);
  const releaseId = uuidv7();
  const cleanVersionSlug = version.replace(/[^a-zA-Z0-9._+-]/g, '_');
  const canonicalApkName = `smart-attendance-v${cleanVersionSlug}.apk`;
  const canonicalZipName = `smart-attendance-android-v${cleanVersionSlug}.zip`;

  const vaultTarget = await resolveMobileVaultTarget(ctx, params.preferredCompanyId);
  const storageKey = `mobile-releases/v${cleanVersionSlug}/${releaseId}-${canonicalZipName}`;

  const putResult = await vaultTarget.fileStore.put({
    key: storageKey,
    companyCode: vaultTarget.companyCode,
    employeeId: 'mobile-app',
    docType: 'mobile_release',
    originalName: canonicalZipName,
    mimeType: 'application/zip',
    buffer,
  });

  const nowIso = new Date().toISOString();
  const newRecord: MobileReleaseRecord = {
    id: releaseId,
    version,
    buildNumber,
    apkFileName: canonicalApkName,
    zipFileName: canonicalZipName,
    sizeBytes: buffer.length,
    sha256,
    releasedAtUtc: nowIso,
    isCurrent: true,
    downloadCount: 0,
    storageProvider: vaultTarget.activeProvider,
    storageKey,
    providerRef: putResult.providerRef,
    vaultCompanyId: vaultTarget.companyId,
    uploadedBy: params.actorUserId,
    uploadedByName: params.actorName,
  };

  const catalog = await loadMobileReleaseCatalog(ctx);
  const updatedList = [
    newRecord,
    ...catalog.releases.map((r) => ({ ...r, isCurrent: false })),
  ];

  const retained = updatedList.slice(0, MOBILE_RELEASE_RETENTION_LIMIT);
  const pruned = updatedList.slice(MOBILE_RELEASE_RETENTION_LIMIT);

  await saveMobileReleaseCatalog(ctx, {
    ...catalog,
    releases: retained,
  });

  // Best-effort cleanup of pruned older releases (> current + 3 previous)
  for (const oldRel of pruned) {
    try {
      const oldStore = await ctx.documentVault.resolver.resolveStoreForProvider(
        oldRel.vaultCompanyId || vaultTarget.companyId,
        oldRel.storageProvider,
      );
      await oldStore.delete(oldRel.providerRef);
    } catch {
      // Non-fatal cleanup error
    }
  }

  const publicAppUrl = ctx.serverConfig?.getPublicAppUrl() || DEFAULT_PUBLIC_APP_URL;
  syncServerConfigWithRelease(
    ctx,
    { ...newRecord, source: 'vault' },
    publicAppUrl,
  );
  writeMobileAppEnv(publicAppUrl, version, buildNumber);

  return {
    release: newRecord,
    releases: retained,
    vaultTarget,
  };
}

export async function makeMobileReleaseCurrent(
  ctx: AppContext,
  releaseId: string,
): Promise<{ current: MobileReleaseRecord; releases: MobileReleaseRecord[] }> {
  const catalog = await loadMobileReleaseCatalog(ctx);
  const target = catalog.releases.find((r) => r.id === releaseId);
  if (!target) {
    throw new MobileReleaseError('Mobile release not found in retained history.', 'NOT_FOUND', 404);
  }

  // Verify the blob can still be retrieved from its storage provider
  try {
    const storeForRelease = await ctx.documentVault.resolver.resolveStoreForProvider(
      target.vaultCompanyId,
      target.storageProvider,
    );
    await storeForRelease.get(target.providerRef);
  } catch {
    throw new MobileReleaseError(
      'Release package file is no longer accessible in storage. Upload the ZIP again or place it in public/downloads.',
      'STORAGE_OBJECT_MISSING',
      409,
    );
  }

  const updated = catalog.releases.map((r) => ({
    ...r,
    isCurrent: r.id === releaseId,
  }));

  await saveMobileReleaseCatalog(ctx, {
    ...catalog,
    releases: updated,
  });

  const current = updated.find((r) => r.id === releaseId)!;
  const publicAppUrl = ctx.serverConfig?.getPublicAppUrl() || DEFAULT_PUBLIC_APP_URL;
  syncServerConfigWithRelease(
    ctx,
    { ...current, source: 'vault' },
    publicAppUrl,
  );
  writeMobileAppEnv(publicAppUrl, current.version, current.buildNumber);

  return { current, releases: updated };
}

export async function resolvePublicMobileState(
  ctx: AppContext,
  requestOrigin?: string,
  preferredCompanyId?: string,
) {
  const catalog = await loadMobileReleaseCatalog(ctx);
  const pubspec = readPubspecVersion();
  const publicAppUrl =
    ctx.serverConfig?.getPublicAppUrl(requestOrigin) ||
    normalizePublicAppUrlInput(requestOrigin || '') ||
    DEFAULT_PUBLIC_APP_URL;

  const vaultTarget = await resolveMobileVaultTarget(ctx, preferredCompanyId).catch(() => null);
  const dbCurrent = catalog.releases.find((r) => r.isCurrent) ?? catalog.releases[0] ?? null;

  let activeVaultRelease: MobileReleaseRecord | null = null;
  if (dbCurrent) {
    // For built-in local storage, verify the local file still exists (host redeploys wipe local disk).
    if (dbCurrent.storageProvider === 'builtin') {
      const localMeta = ctx.fileStorage.getMeta(dbCurrent.providerRef);
      if (localMeta) {
        try {
          await ctx.fileStorage.get(localMeta);
          activeVaultRelease = dbCurrent;
        } catch {
          activeVaultRelease = null;
        }
      }
    } else {
      activeVaultRelease = dbCurrent;
    }
  }

  const fallbackRelease = scanPublicDownloadsFallback(catalog.fallbackDownloadCounts);

  const effectiveSource: 'vault' | 'public_downloads' | 'none' = activeVaultRelease
    ? 'vault'
    : fallbackRelease
      ? 'public_downloads'
      : 'none';

  const packageInfo: MobilePackageInfo | null = activeVaultRelease
    ? {
        releaseId: activeVaultRelease.id,
        version: activeVaultRelease.version,
        buildNumber: activeVaultRelease.buildNumber,
        zipFileName: activeVaultRelease.zipFileName,
        apkFileName: activeVaultRelease.apkFileName,
        apkIncluded: true,
        sha256: activeVaultRelease.sha256,
        sizeBytes: activeVaultRelease.sizeBytes,
        publicAppUrl,
        minimumAndroidVersion: MINIMUM_ANDROID_VERSION,
        minimumAppVersion: MINIMUM_MOBILE_APP_VERSION,
        builtAtUtc: activeVaultRelease.releasedAtUtc,
        releaseDateUtc: activeVaultRelease.releasedAtUtc,
        downloadCount: activeVaultRelease.downloadCount,
        storageProvider: activeVaultRelease.storageProvider,
        storageKey: activeVaultRelease.storageKey,
        source: 'vault',
      }
    : fallbackRelease
      ? {
          version: fallbackRelease.version,
          buildNumber: parseBuildNumberFromVersion(fallbackRelease.version, pubspec.buildNumber),
          zipFileName: fallbackRelease.zipFileName,
          apkFileName: fallbackRelease.apkFileName,
          apkIncluded: true,
          sha256: fallbackRelease.sha256,
          sizeBytes: fallbackRelease.sizeBytes,
          publicAppUrl,
          minimumAndroidVersion: MINIMUM_ANDROID_VERSION,
          minimumAppVersion: MINIMUM_MOBILE_APP_VERSION,
          builtAtUtc: fallbackRelease.releasedAtUtc,
          releaseDateUtc: fallbackRelease.releasedAtUtc,
          downloadCount: fallbackRelease.downloadCount,
          source: 'public_downloads',
        }
      : null;

  const basePath = getConfiguredBasePath();
  const effectivePublicAppUrl = composePublicAppUrl(publicAppUrl, basePath) || publicAppUrl;

  return {
    appName: 'Smart Attendance',
    version: packageInfo?.version || pubspec.version,
    buildNumber: packageInfo?.buildNumber || pubspec.buildNumber,
    minimumAppVersion: MINIMUM_MOBILE_APP_VERSION,
    minimumAndroidVersion: MINIMUM_ANDROID_VERSION,
    publicAppUrl: effectivePublicAppUrl,
    downloadUrl: joinBasePath(basePath, '/api/v1/mobile/download'),
    fullDownloadUrl: composeRoutePublicUrl(publicAppUrl, '/api/v1/mobile/download', basePath),
    publicPageUrl: joinBasePath(basePath, '/download'),
    fullPublicPageUrl: composeRoutePublicUrl(publicAppUrl, '/download', basePath),
    packageReady: Boolean(packageInfo),
    downloadCount: packageInfo?.downloadCount ?? 0,
    source: effectiveSource,
    packageInfo,
    currentRelease: activeVaultRelease,
    releases: catalog.releases,
    fallbackRelease,
    storage: {
      activeProvider: vaultTarget?.activeProvider ?? 'builtin',
      providerLabel: vaultTarget?.providerLabel ?? 'Built-in storage',
      externalProviderConfigured: Boolean(vaultTarget?.externalProviderConfigured),
      fallbackFolder: 'public/downloads',
      fallbackDetected: Boolean(fallbackRelease),
    },
  };
}

export async function fetchAndCountCurrentReleaseZip(ctx: AppContext): Promise<{
  buffer: Buffer;
  zipFileName: string;
  sha256: string;
  version: string;
  downloadCount: number;
  source: 'vault' | 'public_downloads';
} | null> {
  const catalog = await loadMobileReleaseCatalog(ctx);
  const dbCurrent = catalog.releases.find((r) => r.isCurrent) ?? catalog.releases[0] ?? null;

  if (dbCurrent) {
    try {
      const storeForRelease = await ctx.documentVault.resolver.resolveStoreForProvider(
        dbCurrent.vaultCompanyId,
        dbCurrent.storageProvider,
      );
      const buffer = await storeForRelease.get(dbCurrent.providerRef);
      dbCurrent.downloadCount = (dbCurrent.downloadCount || 0) + 1;
      await saveMobileReleaseCatalog(ctx, catalog);
      const publicAppUrl = ctx.serverConfig?.getPublicAppUrl() || DEFAULT_PUBLIC_APP_URL;
      syncServerConfigWithRelease(
        ctx,
        { ...dbCurrent, source: 'vault' },
        publicAppUrl,
      );
      return {
        buffer,
        zipFileName: dbCurrent.zipFileName,
        sha256: dbCurrent.sha256,
        version: dbCurrent.version,
        downloadCount: dbCurrent.downloadCount,
        source: 'vault',
      };
    } catch {
      // Fall through to public/downloads fallback if the vault object is missing after restart/redeploy
    }
  }

  const fallback = scanPublicDownloadsFallback(catalog.fallbackDownloadCounts);
  if (!fallback) {
    return null;
  }

  const buffer = fs.readFileSync(fallback.filePath);
  const countKey = `${fallback.zipFileName}:${fallback.sha256}`;
  const nextCount = (catalog.fallbackDownloadCounts[countKey] || 0) + 1;
  catalog.fallbackDownloadCounts[countKey] = nextCount;
  await saveMobileReleaseCatalog(ctx, catalog);

  return {
    buffer,
    zipFileName: fallback.zipFileName,
    sha256: fallback.sha256,
    version: fallback.version,
    downloadCount: nextCount,
    source: 'public_downloads',
  };
}
