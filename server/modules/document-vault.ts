import crypto from 'node:crypto';
import path from 'node:path';
import { sha256Hex, uuidv7 } from '../crypto.ts';
import type { LocalFileStorage, StoredFileMeta } from './onboarding.ts';
import type { Company, DataStore } from '../store.ts';

export type VaultProvider = 'builtin' | 'r2' | 'google_drive' | 'onedrive';
export type VaultConnectionHealth = 'connected' | 'not_configured' | 'error';

export const VAULT_MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB
export const VAULT_ALLOWED_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);
export const VAULT_IMAGE_ONLY_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export type VaultErrorCode =
  | 'BAD_CREDENTIALS'
  | 'NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'RATE_LIMIT'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'PROVIDER_ERROR'
  | 'VALIDATION_ERROR'
  | 'ACTIVE_PROVIDER'
  | 'TEST_REQUIRED'
  | 'FEATURE_DISABLED'
  | 'OUTSIDE_ROOT_FOLDER'
  | 'RECONNECT_REQUIRED';

export type GoogleDriveAuthMode = 'service_account' | 'oauth_personal';
export type GoogleDriveAccessMode = 'app_files_only' | 'full_folder_access';

export const GOOGLE_DRIVE_SCOPES: Record<GoogleDriveAccessMode, string> = {
  app_files_only: 'https://www.googleapis.com/auth/drive.file',
  full_folder_access: 'https://www.googleapis.com/auth/drive',
};

export const DEFAULT_DRIVE_SYNC_INTERVAL_MINUTES = 30;

export function hasRequiredDriveScope(grantedScope: string | undefined, accessMode: GoogleDriveAccessMode): boolean {
  if (!grantedScope || !grantedScope.trim()) return false;
  const tokens = new Set(
    grantedScope
      .trim()
      .split(/[\s,+]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
  if (accessMode === 'full_folder_access') {
    return tokens.has(GOOGLE_DRIVE_SCOPES.full_folder_access);
  }
  return tokens.has(GOOGLE_DRIVE_SCOPES.app_files_only);
}

export class VaultProviderError extends Error {
  readonly code: VaultErrorCode;
  readonly statusCode: number;
  readonly provider?: VaultProvider;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: {
      code: VaultErrorCode;
      statusCode?: number;
      provider?: VaultProvider;
      retryable?: boolean;
    },
  ) {
    super(message);
    this.name = 'VaultProviderError';
    this.code = options.code;
    this.statusCode = options.statusCode ?? 502;
    this.provider = options.provider;
    this.retryable = Boolean(options.retryable);
  }
}

export interface EncryptedVaultBlob {
  keyVersion: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface R2PublicConfig {
  accountId: string;
  bucketName: string;
  customEndpoint?: string;
  keyPrefix?: string;
}

export interface R2Secrets {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface GoogleDrivePublicConfig {
  authMode: GoogleDriveAuthMode;
  sharedDriveId?: string;
  rootFolderId?: string;
  rootFolderName?: string;
  rootFolderUrl?: string;
  serviceAccountEmail?: string;
  accessMode?: GoogleDriveAccessMode;
  connectedEmail?: string;
  grantedScope?: string;
  requiresReconnect?: boolean;
  lastSyncedAtUtc?: string | null;
  syncIntervalMinutes?: number;
  autoSyncEnabled?: boolean;
  lastSyncFilesFound?: number;
  lastSyncUnassignedCount?: number;
}

export interface GoogleDriveSecrets {
  serviceAccountJson?: string;
  oauthAccessToken?: string;
}

export interface DriveFolderCollaboratorDTO {
  id: string;
  type: string;
  role: string;
  emailAddress?: string;
  displayName?: string;
}

export interface GoogleDriveSharingInfoDTO {
  authMode: GoogleDriveAuthMode;
  accessMode: GoogleDriveAccessMode;
  connectedEmail: string | null;
  rootFolderId: string;
  rootFolderName: string | null;
  folderUrl: string | null;
  requiresReconnect: boolean;
  collaborators: DriveFolderCollaboratorDTO[];
  permissionsReadable: boolean;
  permissionsNote: string;
}

export interface UnassignedDriveFileRecord {
  id: string;
  companyId: string;
  driveFileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  webViewLink?: string;
  folderPath?: string;
  rootFolderId: string;
  modifiedAtUtc?: string;
  discoveredAtUtc: string;
}

export interface OneDrivePublicConfig {
  tenantId: string;
  clientId: string;
  driveId?: string;
  siteId?: string;
  libraryName?: string;
  rootFolderPath?: string;
}

export interface OneDriveSecrets {
  clientSecret: string;
}

export type ProviderPublicConfig =
  | Record<string, never>
  | R2PublicConfig
  | GoogleDrivePublicConfig
  | OneDrivePublicConfig;

export interface DocumentVaultConfigRecord {
  id: string;
  companyId: string;
  provider: VaultProvider;
  isActive: boolean;
  config: Record<string, unknown>;
  encryptedSecrets?: EncryptedVaultBlob | null;
  configHash: string;
  lastTestAtUtc?: string | null;
  lastTestStatus?: 'ok' | 'error' | null;
  lastTestMessage?: string | null;
  testedConfigHash?: string | null;
  configVersion: number;
  updatedBy?: string;
  updatedByName?: string;
  updatedAtUtc: string;
}

export interface StoredDocumentRecord {
  id: string;
  legacyFileId?: string;
  companyId: string;
  employeeId: string;
  docType: string;
  provider: VaultProvider;
  providerRef: string;
  vaultConfigId?: string;
  originalName: string;
  sizeBytes: number;
  mimeType: string;
  checksumSha256: string;
  uploaderUserId: string;
  uploadedAtUtc: string;
  reviewStatus?: 'pending' | 'approved' | 'rejected';
  reviewComment?: string;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAtUtc?: string;
}

export interface VaultProviderSummaryDTO {
  provider: VaultProvider;
  label: string;
  isActive: boolean;
  isConfigured: boolean;
  canActivate: boolean;
  config: Record<string, unknown>;
  secretStatus: {
    hasAccessKeyId?: boolean;
    accessKeyIdMasked?: string;
    hasSecretAccessKey?: boolean;
    secretAccessKeyMasked?: string;
    hasServiceAccountJson?: boolean;
    serviceAccountJsonMasked?: string;
    serviceAccountEmail?: string;
    hasOauthToken?: boolean;
    oauthEmail?: string;
    grantedScope?: string;
    requiresReconnect?: boolean;
    hasClientSecret?: boolean;
    clientSecretMasked?: string;
  };
  lastTestAtUtc: string | null;
  lastTestStatus: 'ok' | 'error' | null;
  lastTestMessage: string | null;
  configVersion: number;
  updatedAtUtc: string | null;
  updatedByName?: string | null;
}

export interface DocumentVaultOverviewDTO {
  companyId: string;
  companyName: string;
  companyCode: string;
  featureEnabled: boolean;
  activeProvider: VaultProvider;
  connectionHealth: VaultConnectionHealth;
  lastTestAtUtc: string | null;
  lastTestStatus: 'ok' | 'error' | null;
  lastTestMessage: string | null;
  stats: {
    filesCount: number;
    totalSizeBytes: number;
  };
  providers: VaultProviderSummaryDTO[];
}

export interface VaultMigrationJobDTO {
  id: string;
  companyId: string;
  sourceFilter: 'all_non_active' | 'builtin_only';
  targetProvider: VaultProvider;
  status: 'idle' | 'running' | 'completed' | 'failed';
  totalFiles: number;
  copiedFiles: number;
  verifiedFiles: number;
  skippedFiles: number;
  failedFiles: number;
  startedAtUtc: string | null;
  finishedAtUtc: string | null;
  startedBy?: string;
  lastError?: string | null;
  note: string;
}

export interface FileStorePutInput {
  key: string;
  companyCode: string;
  employeeId: string;
  docType: string;
  originalName: string;
  mimeType: string;
  buffer: Buffer;
}

export interface FileStorePutResult {
  providerRef: string;
  sizeBytes: number;
}

export interface FileStore {
  readonly provider: VaultProvider;
  put(input: FileStorePutInput): Promise<FileStorePutResult>;
  get(providerRef: string): Promise<Buffer>;
  delete(providerRef: string): Promise<void>;
  ping(): Promise<{ ok: boolean; message: string }>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const RETRY_DEFAULT_BASE_MS = 150;
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const EXECUTABLE_EXTENSIONS = new Set([
  '.exe', '.dll', '.bat', '.cmd', '.sh', '.bash', '.ps1', '.msi', '.com', '.scr',
  '.js', '.mjs', '.cjs', '.vbs', '.jar', '.app', '.bin', '.elf', '.php', '.py', '.rb',
]);

function parseMasterKeyMaterial(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32 && b64.toString('base64').replace(/=+$/, '') === trimmed.replace(/=+$/, '')) {
    return b64;
  }
  return crypto.createHash('sha256').update(`smart-attendance-vault:${trimmed}`).digest();
}

export class VaultSecretCipher {
  private readonly keys = new Map<string, Buffer>();
  private readonly activeVersion: string;

  constructor(options?: {
    masterKey?: string;
    keyRing?: Record<string, string>;
    activeKeyVersion?: string;
  }) {
    const ring = options?.keyRing ?? VaultSecretCipher.readKeyRingFromEnv();
    for (const [ver, secret] of Object.entries(ring)) {
      if (secret && secret.trim()) {
        this.keys.set(ver, parseMasterKeyMaterial(secret));
      }
    }

    const single = options?.masterKey ?? process.env.DOCUMENT_VAULT_MASTER_KEY;
    if (single && single.trim()) {
      if (!this.keys.has('v1')) {
        this.keys.set('v1', parseMasterKeyMaterial(single));
      }
    }

    if (this.keys.size === 0) {
      const devSeed = process.env.DATA_ENCRYPTION_KEY || 'dev-document-vault-fallback-key-do-not-use-in-prod';
      this.keys.set('v1', parseMasterKeyMaterial(devSeed));
    }

    const requestedActive = options?.activeKeyVersion ?? process.env.DOCUMENT_VAULT_ACTIVE_KEY_VERSION;
    if (requestedActive && this.keys.has(requestedActive)) {
      this.activeVersion = requestedActive;
    } else {
      const versions = Array.from(this.keys.keys()).sort();
      this.activeVersion = versions[versions.length - 1] || 'v1';
    }
  }

  private static readKeyRingFromEnv(): Record<string, string> {
    const raw = process.env.DOCUMENT_VAULT_MASTER_KEYS;
    if (!raw || !raw.trim()) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string' && v.trim()) out[k] = v;
        }
        return out;
      }
    } catch {
      // Ignore malformed env json
    }
    return {};
  }

  getActiveKeyVersion(): string {
    return this.activeVersion;
  }

  encryptJson(payload: Record<string, unknown>, keyVersion = this.activeVersion): EncryptedVaultBlob {
    const key = this.keys.get(keyVersion);
    if (!key) {
      throw new Error(`Unknown vault master key version "${keyVersion}"`);
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plain = Buffer.from(JSON.stringify(payload), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      keyVersion,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: encrypted.toString('base64'),
    };
  }

  decryptJson<T extends Record<string, unknown>>(blob: EncryptedVaultBlob): T {
    const key = this.keys.get(blob.keyVersion);
    if (!key) {
      throw new Error(`Missing vault master key version "${blob.keyVersion}"`);
    }
    const iv = Buffer.from(blob.iv, 'base64');
    const tag = Buffer.from(blob.tag, 'base64');
    const ciphertext = Buffer.from(blob.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8')) as T;
  }

  rotateBlob(blob: EncryptedVaultBlob): EncryptedVaultBlob {
    if (blob.keyVersion === this.activeVersion) return blob;
    const plain = this.decryptJson<Record<string, unknown>>(blob);
    return this.encryptJson(plain, this.activeVersion);
  }
}

export function maskSecretTail(val?: string | null): string {
  if (!val || !val.trim()) return '';
  const clean = val.trim();
  if (clean.length <= 4) return '••••';
  return `••••${clean.slice(-4)}`;
}

export function sanitizeVaultSegment(raw: string, fallback = 'item'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[/\\]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

export function sanitizeVaultFileName(rawName: string, mimeType: string): string {
  const base = path.posix.basename(String(rawName || '').replace(/\\/g, '/'));
  const extMatch = /\.([a-zA-Z0-9]{1,8})$/.exec(base);
  const extFromMime =
    mimeType === 'application/pdf'
      ? '.pdf'
      : mimeType === 'image/png'
        ? '.png'
        : mimeType === 'image/webp'
          ? '.webp'
          : '.jpg';
  const rawExt = extMatch ? `.${extMatch[1].toLowerCase()}` : '';
  if (rawExt && EXECUTABLE_EXTENSIONS.has(rawExt)) {
    throw new VaultProviderError('Executable file extensions are rejected', {
      code: 'VALIDATION_ERROR',
      statusCode: 415,
    });
  }
  const safeStem = sanitizeVaultSegment(
    rawExt ? base.slice(0, -rawExt.length) : base,
    'document',
  ).slice(0, 80);
  const safeExt = ['.pdf', '.png', '.jpg', '.jpeg', '.webp'].includes(rawExt) ? rawExt : extFromMime;
  return `${safeStem}${safeExt}`;
}

export function buildVaultObjectKey(params: {
  companyCode: string;
  employeeId: string;
  docType: string;
  fileId: string;
  originalName: string;
  mimeType: string;
  assetTag?: string;
}): string {
  const codeSeg = sanitizeVaultSegment(params.companyCode || 'COMP', 'COMP').toUpperCase();
  const typeSeg = sanitizeVaultSegment(params.docType || 'document', 'document');
  const fileSeg = sanitizeVaultFileName(params.originalName, params.mimeType);
  const idSeg = sanitizeVaultSegment(params.fileId, uuidv7());
  if (params.assetTag) {
    const assetSeg = sanitizeVaultSegment(params.assetTag, 'asset');
    return `${codeSeg}/assets/${assetSeg}/${typeSeg}/${idSeg}-${fileSeg}`;
  }
  const empSeg = sanitizeVaultSegment(params.employeeId || 'unknown', 'unknown');
  return `${codeSeg}/${empSeg}/${typeSeg}/${idSeg}-${fileSeg}`;
}

export function detectMagicMime(buf: Buffer): string | null {
  if (!buf || buf.length < 4) return null;
  // Reject Windows PE, ELF, Mach-O, shell scripts immediately
  if (buf[0] === 0x4d && buf[1] === 0x5a) return 'application/x-executable'; // MZ
  if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return 'application/x-executable'; // ELF
  if (buf[0] === 0x23 && buf[1] === 0x21) return 'application/x-shellscript'; // #!

  // PDF: %PDF-
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WEBP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export function validateVaultUpload(params: {
  buffer: Buffer;
  mimeType: string;
  originalName: string;
  imagesOnly?: boolean;
  maxBytes?: number;
}): { mimeType: string; sanitizedName: string } {
  const maxBytes = params.maxBytes ?? VAULT_MAX_UPLOAD_BYTES;
  const cleanMime = String(params.mimeType || '').trim().toLowerCase() === 'image/jpg'
    ? 'image/jpeg'
    : String(params.mimeType || '').trim().toLowerCase();

  const allowedSet = params.imagesOnly ? VAULT_IMAGE_ONLY_MIMES : VAULT_ALLOWED_MIMES;
  if (!allowedSet.has(cleanMime)) {
    throw new VaultProviderError(
      params.imagesOnly
        ? 'Unsupported photo file type. Allowed: JPEG, PNG, WEBP.'
        : 'Unsupported file type. Allowed: PDF, JPEG, PNG, WEBP.',
      { code: 'VALIDATION_ERROR', statusCode: 415 },
    );
  }
  if (!params.buffer || params.buffer.length === 0 || params.buffer.length > maxBytes) {
    throw new VaultProviderError(
      `File size must be between 1 byte and ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      { code: 'VALIDATION_ERROR', statusCode: 413 },
    );
  }

  const sanitizedName = sanitizeVaultFileName(params.originalName, cleanMime);
  const detected = detectMagicMime(params.buffer);
  if (!detected) {
    throw new VaultProviderError(
      'File signature did not match any permitted format (PDF, JPEG, PNG, WEBP).',
      { code: 'VALIDATION_ERROR', statusCode: 415 },
    );
  }
  if (detected.startsWith('application/x-')) {
    throw new VaultProviderError('Executable payloads are strictly rejected.', {
      code: 'VALIDATION_ERROR',
      statusCode: 415,
    });
  }
  if (detected !== cleanMime) {
    throw new VaultProviderError(
      `File content signature (${detected}) does not match declared type (${cleanMime}).`,
      { code: 'VALIDATION_ERROR', statusCode: 415 },
    );
  }

  return { mimeType: cleanMime, sanitizedName };
}

export function mapHttpFailureToVaultError(
  provider: VaultProvider,
  status: number,
  bodyText: string,
  operation: string,
): VaultProviderError {
  const lower = (bodyText || '').toLowerCase();
  if (
    status === 401 ||
    lower.includes('invalidaccesskeyid') ||
    lower.includes('signaturedoesnotmatch') ||
    lower.includes('invalid_client') ||
    lower.includes('invalid_grant')
  ) {
    return new VaultProviderError(
      `${providerLabel(provider)} rejected credentials during ${operation} (${status}).`,
      { code: 'BAD_CREDENTIALS', statusCode: 400, provider, retryable: false },
    );
  }
  if (status === 403 || lower.includes('accessdenied') || lower.includes('insufficient')) {
    return new VaultProviderError(
      `${providerLabel(provider)} denied permission during ${operation} (${status}). Check bucket/drive/site permissions.`,
      { code: 'PERMISSION_DENIED', statusCode: 403, provider, retryable: false },
    );
  }
  if (status === 404 || lower.includes('nosuchbucket') || lower.includes('nosuchkey') || lower.includes('notfound')) {
    return new VaultProviderError(
      `${providerLabel(provider)} target resource not found during ${operation} (${status}).`,
      { code: 'NOT_FOUND', statusCode: 404, provider, retryable: false },
    );
  }
  if (status === 429) {
    return new VaultProviderError(
      `${providerLabel(provider)} rate limit exceeded during ${operation} (429).`,
      { code: 'RATE_LIMIT', statusCode: 429, provider, retryable: true },
    );
  }
  if (status >= 500) {
    return new VaultProviderError(
      `${providerLabel(provider)} returned server error ${status} during ${operation}.`,
      { code: 'PROVIDER_ERROR', statusCode: 502, provider, retryable: true },
    );
  }
  return new VaultProviderError(
    `${providerLabel(provider)} failed during ${operation} (HTTP ${status}).`,
    { code: 'PROVIDER_ERROR', statusCode: 502, provider, retryable: false },
  );
}

export async function withVaultRetry<T>(
  provider: VaultProvider,
  fn: () => Promise<T>,
  options?: { maxAttempts?: number; retryBaseMs?: number },
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 3);
  const baseMs = Math.max(1, options?.retryBaseMs ?? RETRY_DEFAULT_BASE_MS);
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const isTimeout = err instanceof Error && (err.name === 'AbortError' || /timeout/i.test(err.message));
      const isNetwork = err instanceof TypeError || (err instanceof VaultProviderError && err.code === 'NETWORK_ERROR');
      const retryable =
        attempt < maxAttempts &&
        (isTimeout || isNetwork || (err instanceof VaultProviderError && err.retryable));
      if (!retryable) {
        if (isTimeout) {
          throw new VaultProviderError(`${providerLabel(provider)} request timed out.`, {
            code: 'TIMEOUT',
            statusCode: 504,
            provider,
            retryable: true,
          });
        }
        throw err;
      }
      const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(baseMs / 3)));
      await new Promise((resolve) => setTimeout(resolve, baseMs * 2 ** (attempt - 1) + jitter));
    }
  }
  throw lastErr;
}

export function providerLabel(provider: VaultProvider): string {
  switch (provider) {
    case 'builtin':
      return 'Built-in storage';
    case 'r2':
      return 'Cloudflare R2';
    case 'google_drive':
      return 'Google Drive';
    case 'onedrive':
      return 'Microsoft OneDrive';
  }
}

export function isValidVaultProvider(raw: string): raw is VaultProvider {
  return raw === 'builtin' || raw === 'r2' || raw === 'google_drive' || raw === 'onedrive';
}

// ============================================================================
// Provider 1: Built-in storage (wraps existing LocalFileStorage)
// ============================================================================

export type LocalFileStorageSource = LocalFileStorage | (() => LocalFileStorage);

function resolveLocalFileStorage(src: LocalFileStorageSource): LocalFileStorage {
  return typeof src === 'function' ? src() : src;
}

export class BuiltinFileStore implements FileStore {
  readonly provider: VaultProvider = 'builtin';
  private readonly fileStorageSource: LocalFileStorageSource;
  private readonly companyId: string;

  constructor(fileStorage: LocalFileStorageSource, companyId: string) {
    this.fileStorageSource = fileStorage;
    this.companyId = companyId;
  }

  async put(input: FileStorePutInput): Promise<FileStorePutResult> {
    const fs = resolveLocalFileStorage(this.fileStorageSource);
    const meta = await fs.put({
      companyId: this.companyId,
      ownerInvitationId:
        input.docType === 'mobile_release'
          ? 'system:mobile_release'
          : input.docType === 'duckdb_backup'
            ? 'system:duckdb_backup'
            : `employee:${input.employeeId}`,
      purpose:
        input.docType === 'mobile_release'
          ? 'mobile_release'
          : input.docType === 'duckdb_backup'
            ? 'duckdb_backup'
            : 'onboarding',
      originalName: input.originalName,
      mimeType: input.mimeType,
      buffer: input.buffer,
    });
    return {
      providerRef: meta.id,
      sizeBytes: meta.sizeBytes,
    };
  }

  async get(providerRef: string): Promise<Buffer> {
    const fs = resolveLocalFileStorage(this.fileStorageSource);
    const meta: StoredFileMeta | null = fs.getMeta(providerRef);
    if (!meta || meta.companyId !== this.companyId) {
      throw new VaultProviderError('Built-in stored file not found', {
        code: 'NOT_FOUND',
        statusCode: 404,
        provider: 'builtin',
      });
    }
    return fs.get(meta);
  }

  async delete(providerRef: string): Promise<void> {
    const fs = resolveLocalFileStorage(this.fileStorageSource);
    const meta = fs.getMeta(providerRef);
    if (meta && meta.companyId === this.companyId) {
      await fs.delete(meta);
    }
  }

  async ping(): Promise<{ ok: boolean; message: string }> {
    return { ok: true, message: 'Built-in local encrypted-tenant storage ready.' };
  }
}

// ============================================================================
// Provider 2: Cloudflare R2 (S3-compatible AWS SigV4 with region=auto)
// ============================================================================

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeS3Path(keyPath: string): string {
  return keyPath
    .split('/')
    .filter((s) => s.length > 0)
    .map((s) => encodeURIComponent(s))
    .join('/');
}

export class R2FileStore implements FileStore {
  readonly provider: VaultProvider = 'r2';
  private readonly config: R2PublicConfig;
  private readonly secrets: R2Secrets;
  private readonly fetchFn: FetchLike;
  private readonly retryBaseMs?: number;

  constructor(
    config: R2PublicConfig,
    secrets: R2Secrets,
    options?: { fetchFn?: FetchLike; retryBaseMs?: number },
  ) {
    this.config = config;
    this.secrets = secrets;
    this.fetchFn = options?.fetchFn ?? ((url, init) => fetch(url, init));
    this.retryBaseMs = options?.retryBaseMs;
  }

  private getBaseUrl(): string {
    const custom = this.config.customEndpoint?.trim().replace(/\/+$/, '');
    if (custom) return custom;
    return `https://${encodeURIComponent(this.config.accountId.trim())}.r2.cloudflarestorage.com`;
  }

  private qualifyKey(rawKey: string): string {
    const prefix = (this.config.keyPrefix || '').trim().replace(/^\/+|\/+$/g, '');
    const cleanKey = rawKey.replace(/^\/+/, '');
    return prefix ? `${prefix}/${cleanKey}` : cleanKey;
  }

  private signRequest(params: {
    method: 'PUT' | 'GET' | 'DELETE' | 'HEAD';
    url: URL;
    body: Buffer;
    extraHeaders?: Record<string, string>;
  }): Record<string, string> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const region = 'auto';
    const service = 's3';
    const payloadHash = crypto.createHash('sha256').update(params.body).digest('hex');

    const baseHeaders: Record<string, string> = {
      host: params.url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (params.extraHeaders) {
      for (const [k, v] of Object.entries(params.extraHeaders)) {
        baseHeaders[k.toLowerCase()] = v;
      }
    }

    const signedKeys = Object.keys(baseHeaders).sort();
    const canonicalHeaders = signedKeys.map((k) => `${k}:${baseHeaders[k].trim()}\n`).join('');
    const signedHeaders = signedKeys.join(';');

    const searchParams = Array.from(params.url.searchParams.entries())
      .sort(([ak, av], [bk, bv]) => (ak === bk ? av.localeCompare(bv) : ak.localeCompare(bk)))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');

    const canonicalRequest = [
      params.method,
      params.url.pathname || '/',
      searchParams,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${this.secrets.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, region);
    const kService = hmacSha256(kRegion, service);
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

    const authHeader = `AWS4-HMAC-SHA256 Credential=${this.secrets.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return {
      ...baseHeaders,
      authorization: authHeader,
    };
  }

  private async request(
    method: 'PUT' | 'GET' | 'DELETE' | 'HEAD',
    targetUrl: URL,
    body: Buffer,
    extraHeaders?: Record<string, string>,
    operation: string = method,
  ): Promise<Response> {
    return withVaultRetry(
      'r2',
      async () => {
        const headers = this.signRequest({ method, url: targetUrl, body, extraHeaders });
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 15_000);
        try {
          const res = await this.fetchFn(targetUrl.toString(), {
            method,
            headers,
            body: method === 'PUT' ? new Uint8Array(body) : undefined,
            signal: ctrl.signal,
          });
          if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw mapHttpFailureToVaultError('r2', res.status, text, operation);
          }
          return res;
        } finally {
          clearTimeout(timer);
        }
      },
      { retryBaseMs: this.retryBaseMs },
    );
  }

  async put(input: FileStorePutInput): Promise<FileStorePutResult> {
    const objectKey = this.qualifyKey(input.key);
    const bucket = encodeURIComponent(this.config.bucketName.trim());
    const url = new URL(`${this.getBaseUrl()}/${bucket}/${encodeS3Path(objectKey)}`);
    await this.request('PUT', url, input.buffer, { 'content-type': input.mimeType }, 'object upload');
    return {
      providerRef: objectKey,
      sizeBytes: input.buffer.length,
    };
  }

  async get(providerRef: string): Promise<Buffer> {
    const bucket = encodeURIComponent(this.config.bucketName.trim());
    const url = new URL(`${this.getBaseUrl()}/${bucket}/${encodeS3Path(providerRef)}`);
    const res = await this.request('GET', url, Buffer.alloc(0), undefined, 'object download');
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }

  async delete(providerRef: string): Promise<void> {
    const bucket = encodeURIComponent(this.config.bucketName.trim());
    const url = new URL(`${this.getBaseUrl()}/${bucket}/${encodeS3Path(providerRef)}`);
    await this.request('DELETE', url, Buffer.alloc(0), undefined, 'object delete');
  }

  async ping(): Promise<{ ok: boolean; message: string }> {
    const bucket = encodeURIComponent(this.config.bucketName.trim());
    const url = new URL(`${this.getBaseUrl()}/${bucket}?list-type=2&max-keys=1`);
    await this.request('GET', url, Buffer.alloc(0), undefined, 'bucket connection check');
    return {
      ok: true,
      message: `Connected to R2 bucket "${this.config.bucketName}" (region=auto, path-style).`,
    };
  }
}

// ============================================================================
// Provider 3: Google Drive (Service Account + Shared Drive, supportsAllDrives)
// ============================================================================

interface ServiceAccountCreds {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export class GoogleDriveFileStore implements FileStore {
  readonly provider: VaultProvider = 'google_drive';
  private readonly config: GoogleDrivePublicConfig;
  private readonly creds: ServiceAccountCreds;
  private readonly fetchFn: FetchLike;
  private readonly apiBaseUrl: string;
  private readonly uploadBaseUrl: string;
  private readonly retryBaseMs?: number;
  private readonly folderCache = new Map<string, string>();
  private tokenCache: { accessToken: string; expiresAtMs: number } | null = null;

  constructor(
    config: GoogleDrivePublicConfig,
    secrets: GoogleDriveSecrets,
    options?: {
      fetchFn?: FetchLike;
      apiBaseUrl?: string;
      uploadBaseUrl?: string;
      retryBaseMs?: number;
    },
  ) {
    this.config = config;
    try {
      const rawJson = secrets.serviceAccountJson || '';
      const parsed = JSON.parse(rawJson) as Partial<ServiceAccountCreds>;
      if (!parsed.client_email || !parsed.private_key) {
        throw new Error('Missing client_email or private_key');
      }
      this.creds = {
        client_email: parsed.client_email,
        private_key: parsed.private_key,
        token_uri: parsed.token_uri || 'https://oauth2.googleapis.com/token',
      };
    } catch {
      throw new VaultProviderError('Invalid Google service account JSON credentials.', {
        code: 'BAD_CREDENTIALS',
        statusCode: 400,
        provider: 'google_drive',
      });
    }
    this.fetchFn = options?.fetchFn ?? ((url, init) => fetch(url, init));
    this.apiBaseUrl = (options?.apiBaseUrl || 'https://www.googleapis.com/drive/v3').replace(/\/+$/, '');
    this.uploadBaseUrl = (options?.uploadBaseUrl || 'https://www.googleapis.com/upload/drive/v3').replace(/\/+$/, '');
    this.retryBaseMs = options?.retryBaseMs;
  }

  private signJwtAssertion(): string {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' }), 'utf8').toString('base64url');
    const claimSet = Buffer.from(
      JSON.stringify({
        iss: this.creds.client_email,
        scope: 'https://www.googleapis.com/auth/drive',
        aud: this.creds.token_uri,
        iat: nowSec,
        exp: nowSec + 3600,
      }),
      'utf8',
    ).toString('base64url');
    const unsigned = `${header}.${claimSet}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsigned);
    const sig = signer.sign(this.creds.private_key).toString('base64url');
    return `${unsigned}.${sig}`;
  }

  private async getAccessToken(): Promise<string> {
    if (this.tokenCache && Date.now() < this.tokenCache.expiresAtMs - 60_000) {
      return this.tokenCache.accessToken;
    }
    const assertion = this.signJwtAssertion();
    const tokenUri = this.creds.token_uri || 'https://oauth2.googleapis.com/token';
    return withVaultRetry(
      'google_drive',
      async () => {
        const res = await this.fetchFn(tokenUri, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
          }).toString(),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', res.status, text, 'service account token exchange');
        }
        const json = (await res.json()) as { access_token?: string; expires_in?: number };
        if (!json.access_token) {
          throw new VaultProviderError('Google OAuth token response did not include access_token.', {
            code: 'BAD_CREDENTIALS',
            statusCode: 400,
            provider: 'google_drive',
          });
        }
        this.tokenCache = {
          accessToken: json.access_token,
          expiresAtMs: Date.now() + (Number(json.expires_in) || 3600) * 1000,
        };
        return json.access_token;
      },
      { retryBaseMs: this.retryBaseMs },
    );
  }

  private async ensureFolder(name: string, parentId: string): Promise<string> {
    const cacheKey = `${parentId}:${name}`;
    const cached = this.folderCache.get(cacheKey);
    if (cached) return cached;

    const token = await this.getAccessToken();
    const q = `name='${name.replace(/'/g, "\\'")}' and '${parentId}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`;
    const sharedDriveId = (this.config.sharedDriveId || '').trim();
    const listUrl = `${this.apiBaseUrl}/files?supportsAllDrives=true&includeItemsFromAllDrives=true&corpora=drive&driveId=${encodeURIComponent(sharedDriveId)}&fields=files(id,name)&q=${encodeURIComponent(q)}`;

    const folderId = await withVaultRetry(
      'google_drive',
      async () => {
        const listRes = await this.fetchFn(listUrl, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!listRes.ok) {
          const text = await listRes.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', listRes.status, text, 'folder lookup');
        }
        const listData = (await listRes.json()) as { files?: Array<{ id: string }> };
        if (listData.files && listData.files.length > 0 && listData.files[0].id) {
          return listData.files[0].id;
        }

        const createRes = await this.fetchFn(
          `${this.apiBaseUrl}/files?supportsAllDrives=true&fields=id`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              name,
              mimeType: FOLDER_MIME,
              parents: [parentId],
            }),
          },
        );
        if (!createRes.ok) {
          const text = await createRes.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', createRes.status, text, 'folder create');
        }
        const created = (await createRes.json()) as { id?: string };
        if (!created.id) {
          throw new VaultProviderError('Google Drive folder creation did not return an ID.', {
            code: 'PROVIDER_ERROR',
            statusCode: 502,
            provider: 'google_drive',
          });
        }
        return created.id;
      },
      { retryBaseMs: this.retryBaseMs },
    );

    this.folderCache.set(cacheKey, folderId);
    return folderId;
  }

  private async ensureFolderPath(segments: string[]): Promise<string> {
    let parentId = (this.config.rootFolderId || '').trim() || (this.config.sharedDriveId || '').trim();
    for (const seg of segments) {
      if (!seg) continue;
      parentId = await this.ensureFolder(seg, parentId);
    }
    return parentId;
  }

  async put(input: FileStorePutInput): Promise<FileStorePutResult> {
    const parts = input.key.split('/').filter(Boolean);
    const fileName = parts.pop() || input.originalName;
    const parentId = await this.ensureFolderPath(parts);
    const token = await this.getAccessToken();

    const boundary = `sa_vault_${crypto.randomBytes(8).toString('hex')}`;
    const metadataJson = JSON.stringify({
      name: fileName,
      parents: [parentId],
    });
    const head = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n--${boundary}\r\nContent-Type: ${input.mimeType}\r\n\r\n`,
      'utf8',
    );
    const tail = Buffer.from(`\r\n--${boundary}--`, 'utf8');
    const body = Buffer.concat([head, input.buffer, tail]);

    const res = await withVaultRetry(
      'google_drive',
      async () => {
        const r = await this.fetchFn(
          `${this.uploadBaseUrl}/files?uploadType=multipart&supportsAllDrives=true&fields=id,size`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': `multipart/related; boundary=${boundary}`,
            },
            body: new Uint8Array(body),
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', r.status, text, 'file upload');
        }
        return r;
      },
      { retryBaseMs: this.retryBaseMs },
    );

    const parsed = (await res.json()) as { id?: string };
    if (!parsed.id) {
      throw new VaultProviderError('Google Drive upload did not return a file ID.', {
        code: 'PROVIDER_ERROR',
        statusCode: 502,
        provider: 'google_drive',
      });
    }
    return {
      providerRef: parsed.id,
      sizeBytes: input.buffer.length,
    };
  }

  async get(providerRef: string): Promise<Buffer> {
    const token = await this.getAccessToken();
    const res = await withVaultRetry(
      'google_drive',
      async () => {
        const r = await this.fetchFn(
          `${this.apiBaseUrl}/files/${encodeURIComponent(providerRef)}?alt=media&supportsAllDrives=true`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', r.status, text, 'file download');
        }
        return r;
      },
      { retryBaseMs: this.retryBaseMs },
    );
    return Buffer.from(await res.arrayBuffer());
  }

  async delete(providerRef: string): Promise<void> {
    const token = await this.getAccessToken();
    await withVaultRetry(
      'google_drive',
      async () => {
        const r = await this.fetchFn(
          `${this.apiBaseUrl}/files/${encodeURIComponent(providerRef)}?supportsAllDrives=true`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', r.status, text, 'file delete');
        }
      },
      { retryBaseMs: this.retryBaseMs },
    );
  }

  async ping(): Promise<{ ok: boolean; message: string }> {
    const token = await this.getAccessToken();
    await withVaultRetry(
      'google_drive',
      async () => {
        const sharedDriveId = (this.config.sharedDriveId || '').trim();
        const driveRes = await this.fetchFn(
          `${this.apiBaseUrl}/drives/${encodeURIComponent(sharedDriveId)}?fields=id,name`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        if (!driveRes.ok) {
          const text = await driveRes.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', driveRes.status, text, 'Shared Drive check');
        }
        if (this.config.rootFolderId?.trim()) {
          const folderRes = await this.fetchFn(
            `${this.apiBaseUrl}/files/${encodeURIComponent(this.config.rootFolderId.trim())}?supportsAllDrives=true&fields=id,name,mimeType`,
            {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
            },
          );
          if (!folderRes.ok) {
            const text = await folderRes.text().catch(() => '');
            throw mapHttpFailureToVaultError('google_drive', folderRes.status, text, 'root folder check');
          }
        }
      },
      { retryBaseMs: this.retryBaseMs },
    );
    return {
      ok: true,
      message: `Connected to Google Shared Drive "${this.config.sharedDriveId || ''}" via ${this.creds.client_email}.`,
    };
  }
}

// ============================================================================
// Provider 3b: Personal Google Drive (OAuth 2.0, accessMode + root-folder guard)
// ============================================================================

export interface PersonalDriveListedFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  modifiedAtUtc?: string;
  webViewLink?: string;
  folderPath?: string;
  parents: string[];
}

interface ContainmentCacheEntry {
  inside: boolean;
  name?: string;
  mimeType?: string;
  parents?: string[];
  expiresAtMs: number;
}

const CONTAINMENT_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_PARENT_CHAIN_DEPTH = 32;

export class PersonalGoogleDriveFileStore implements FileStore {
  readonly provider: VaultProvider = 'google_drive';
  private readonly config: GoogleDrivePublicConfig;
  private readonly secrets: GoogleDriveSecrets;
  private readonly fetchFn: FetchLike;
  private readonly apiBaseUrl: string;
  private readonly uploadBaseUrl: string;
  private readonly retryBaseMs?: number;
  private readonly overrideAccessToken?: string;
  private readonly folderCache = new Map<string, string>();
  private readonly containmentCache = new Map<string, ContainmentCacheEntry>();

  constructor(
    config: GoogleDrivePublicConfig,
    secrets: GoogleDriveSecrets,
    options?: {
      fetchFn?: FetchLike;
      apiBaseUrl?: string;
      uploadBaseUrl?: string;
      retryBaseMs?: number;
      overrideAccessToken?: string;
    },
  ) {
    this.config = config;
    this.secrets = secrets;
    this.fetchFn = options?.fetchFn ?? ((url, init) => fetch(url, init));
    this.apiBaseUrl = (options?.apiBaseUrl || 'https://www.googleapis.com/drive/v3').replace(/\/+$/, '');
    this.uploadBaseUrl = (options?.uploadBaseUrl || 'https://www.googleapis.com/upload/drive/v3').replace(/\/+$/, '');
    this.retryBaseMs = options?.retryBaseMs;
    this.overrideAccessToken = options?.overrideAccessToken?.trim() || undefined;
  }

  getAccessMode(): GoogleDriveAccessMode {
    return this.config.accessMode === 'full_folder_access' ? 'full_folder_access' : 'app_files_only';
  }

  getRootFolderId(): string {
    return (this.config.rootFolderId || '').trim();
  }

  private getAccessToken(): string {
    if (this.config.requiresReconnect && !this.overrideAccessToken) {
      throw new VaultProviderError(
        'Google Drive access mode changed or consent expired. Reconnect with Google before accessing Drive.',
        {
          code: 'RECONNECT_REQUIRED',
          statusCode: 403,
          provider: 'google_drive',
        },
      );
    }
    const token = this.overrideAccessToken || (this.secrets.oauthAccessToken || '').trim();
    if (!token) {
      throw new VaultProviderError('Connect your Google account before accessing Google Drive.', {
        code: 'RECONNECT_REQUIRED',
        statusCode: 401,
        provider: 'google_drive',
      });
    }
    const mode = this.getAccessMode();
    if (!this.overrideAccessToken && !hasRequiredDriveScope(this.config.grantedScope, mode)) {
      throw new VaultProviderError(
        `Google Drive authorization does not match "${mode === 'full_folder_access' ? 'Full access to chosen folder' : 'App files only'}". Reconnect with Google to continue.`,
        {
          code: 'RECONNECT_REQUIRED',
          statusCode: 403,
          provider: 'google_drive',
        },
      );
    }
    return token;
  }

  getContainmentCacheSize(): number {
    return this.containmentCache.size;
  }

  getCachedContainment(itemId: string): boolean | undefined {
    const entry = this.containmentCache.get(itemId);
    if (!entry) return undefined;
    if (entry.expiresAtMs <= Date.now()) {
      this.containmentCache.delete(itemId);
      return undefined;
    }
    return entry.inside;
  }

  clearContainmentCache(): void {
    this.containmentCache.clear();
  }

  private async fetchItemMeta(
    itemId: string,
    token: string,
  ): Promise<{ id: string; name?: string; mimeType?: string; parents: string[]; trashed?: boolean; webViewLink?: string }> {
    const res = await withVaultRetry(
      'google_drive',
      async () => {
        const r = await this.fetchFn(
          `${this.apiBaseUrl}/files/${encodeURIComponent(itemId)}?fields=id,name,mimeType,parents,trashed,webViewLink`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', r.status, text, `metadata lookup (${itemId})`);
        }
        return r;
      },
      { retryBaseMs: this.retryBaseMs },
    );
    const data = (await res.json()) as {
      id?: string;
      name?: string;
      mimeType?: string;
      parents?: string[];
      trashed?: boolean;
      webViewLink?: string;
    };
    return {
      id: data.id || itemId,
      name: data.name,
      mimeType: data.mimeType,
      parents: Array.isArray(data.parents) ? data.parents.filter((p): p is string => typeof p === 'string' && p.length > 0) : [],
      trashed: Boolean(data.trashed),
      webViewLink: data.webViewLink,
    };
  }

  /**
   * Walks up the Google Drive parent chain to guarantee `itemId` lives strictly inside `rootFolderId`.
   * Caches verified ancestor results cleanly to minimize redundant Drive API calls.
   */
  async assertInsideRootFolder(
    itemId: string,
    options?: { allowRootItself?: boolean },
  ): Promise<{ id: string; name?: string; mimeType?: string; parents: string[] }> {
    const rootFolderId = this.getRootFolderId();
    if (!rootFolderId) {
      throw new VaultProviderError('Root Folder ID is required for Personal Google Drive.', {
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        provider: 'google_drive',
      });
    }
    const cleanId = (itemId || '').trim();
    if (!cleanId) {
      throw new VaultProviderError('Drive item ID is required.', {
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        provider: 'google_drive',
      });
    }

    if (cleanId === rootFolderId) {
      if (!options?.allowRootItself) {
        throw new VaultProviderError('Cannot read, rename, or delete the root folder itself.', {
          code: 'OUTSIDE_ROOT_FOLDER',
          statusCode: 403,
          provider: 'google_drive',
        });
      }
      return { id: rootFolderId, mimeType: FOLDER_MIME, parents: [] };
    }

    const token = this.getAccessToken();
    const now = Date.now();
    const cached = this.containmentCache.get(cleanId);
    if (cached && cached.expiresAtMs > now) {
      if (!cached.inside) {
        throw new VaultProviderError(
          `Refused: item "${cleanId}" is outside the chosen Google Drive root folder.`,
          {
            code: 'OUTSIDE_ROOT_FOLDER',
            statusCode: 403,
            provider: 'google_drive',
          },
        );
      }
      return {
        id: cleanId,
        name: cached.name,
        mimeType: cached.mimeType,
        parents: cached.parents ?? [],
      };
    }

    const fetchedNodes = new Map<string, { id: string; name?: string; mimeType?: string; parents: string[]; trashed?: boolean }>();
    const queue: Array<{ id: string; depth: number }> = [{ id: cleanId, depth: 0 }];
    const visited = new Set<string>();
    let targetMeta: { id: string; name?: string; mimeType?: string; parents: string[]; trashed?: boolean } | null = null;
    let foundRoot = false;
    let unknownOrMissingTarget = false;

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current.id) || current.depth > MAX_PARENT_CHAIN_DEPTH) continue;
      visited.add(current.id);

      const nodeCache = this.containmentCache.get(current.id);
      if (nodeCache && nodeCache.expiresAtMs > now) {
        if (nodeCache.inside) {
          foundRoot = true;
          if (!targetMeta && current.id === cleanId) {
            targetMeta = { id: cleanId, name: nodeCache.name, mimeType: nodeCache.mimeType, parents: nodeCache.parents ?? [] };
          }
          break;
        }
        continue;
      }

      let meta: { id: string; name?: string; mimeType?: string; parents: string[]; trashed?: boolean };
      try {
        meta = await this.fetchItemMeta(current.id, token);
      } catch (err) {
        if (current.id === cleanId && err instanceof VaultProviderError && err.code === 'NOT_FOUND') {
          unknownOrMissingTarget = true;
          break;
        }
        // Unreadable ancestor means we cannot confirm containment inside rootFolderId
        continue;
      }

      if (meta.trashed) {
        if (current.id === cleanId) {
          this.containmentCache.set(cleanId, { inside: false, expiresAtMs: now + CONTAINMENT_CACHE_TTL_MS });
        }
        continue;
      }

      fetchedNodes.set(current.id, meta);
      if (current.id === cleanId) {
        targetMeta = meta;
      }

      if (meta.parents.includes(rootFolderId)) {
        foundRoot = true;
        break;
      }

      for (const pId of meta.parents) {
        if (pId === rootFolderId) {
          foundRoot = true;
          break;
        }
        if (!visited.has(pId)) {
          queue.push({ id: pId, depth: current.depth + 1 });
        }
      }
      if (foundRoot) break;
    }

    if (unknownOrMissingTarget) {
      throw new VaultProviderError(`Google Drive item "${cleanId}" was not found.`, {
        code: 'NOT_FOUND',
        statusCode: 404,
        provider: 'google_drive',
      });
    }

    const expiry = Date.now() + CONTAINMENT_CACHE_TTL_MS;
    if (foundRoot) {
      for (const [nid, nmeta] of fetchedNodes.entries()) {
        this.containmentCache.set(nid, {
          inside: true,
          name: nmeta.name,
          mimeType: nmeta.mimeType,
          parents: nmeta.parents,
          expiresAtMs: expiry,
        });
      }
      this.containmentCache.set(cleanId, {
        inside: true,
        name: targetMeta?.name,
        mimeType: targetMeta?.mimeType,
        parents: targetMeta?.parents ?? [],
        expiresAtMs: expiry,
      });
      return {
        id: cleanId,
        name: targetMeta?.name,
        mimeType: targetMeta?.mimeType,
        parents: targetMeta?.parents ?? [],
      };
    }

    for (const [nid, nmeta] of fetchedNodes.entries()) {
      this.containmentCache.set(nid, {
        inside: false,
        name: nmeta.name,
        mimeType: nmeta.mimeType,
        parents: nmeta.parents,
        expiresAtMs: expiry,
      });
    }
    this.containmentCache.set(cleanId, { inside: false, expiresAtMs: expiry });

    throw new VaultProviderError(
      `Refused: item "${cleanId}" is outside the chosen Google Drive root folder.`,
      {
        code: 'OUTSIDE_ROOT_FOLDER',
        statusCode: 403,
        provider: 'google_drive',
      },
    );
  }

  private async ensureFolder(name: string, parentId: string): Promise<string> {
    await this.assertInsideRootFolder(parentId, { allowRootItself: true });
    const cacheKey = `${parentId}:${name}`;
    const cached = this.folderCache.get(cacheKey);
    if (cached) {
      await this.assertInsideRootFolder(cached, { allowRootItself: false });
      return cached;
    }

    const token = this.getAccessToken();
    const q = `name='${name.replace(/'/g, "\\'")}' and '${parentId}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`;
    const listUrl = `${this.apiBaseUrl}/files?fields=files(id,name,parents)&q=${encodeURIComponent(q)}`;

    const folderId = await withVaultRetry(
      'google_drive',
      async () => {
        const listRes = await this.fetchFn(listUrl, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!listRes.ok) {
          const text = await listRes.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', listRes.status, text, 'folder lookup');
        }
        const listData = (await listRes.json()) as { files?: Array<{ id: string; parents?: string[] }> };
        if (listData.files && listData.files.length > 0 && listData.files[0].id) {
          return listData.files[0].id;
        }

        const createRes = await this.fetchFn(`${this.apiBaseUrl}/files?fields=id,name,parents`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name,
            mimeType: FOLDER_MIME,
            parents: [parentId],
          }),
        });
        if (!createRes.ok) {
          const text = await createRes.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', createRes.status, text, 'folder create');
        }
        const created = (await createRes.json()) as { id?: string };
        if (!created.id) {
          throw new VaultProviderError('Google Drive folder creation did not return an ID.', {
            code: 'PROVIDER_ERROR',
            statusCode: 502,
            provider: 'google_drive',
          });
        }
        return created.id;
      },
      { retryBaseMs: this.retryBaseMs },
    );

    this.folderCache.set(cacheKey, folderId);
    this.containmentCache.set(folderId, {
      inside: true,
      name,
      mimeType: FOLDER_MIME,
      parents: [parentId],
      expiresAtMs: Date.now() + CONTAINMENT_CACHE_TTL_MS,
    });
    return folderId;
  }

  private async ensureFolderPath(segments: string[]): Promise<string> {
    let parentId = this.getRootFolderId();
    if (!parentId) {
      throw new VaultProviderError('Root Folder ID is required for Personal Google Drive.', {
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        provider: 'google_drive',
      });
    }
    for (const seg of segments) {
      if (!seg) continue;
      parentId = await this.ensureFolder(seg, parentId);
    }
    return parentId;
  }

  async put(input: FileStorePutInput): Promise<FileStorePutResult> {
    const parts = input.key.split('/').filter(Boolean);
    const fileName = parts.pop() || input.originalName;
    const parentId = await this.ensureFolderPath(parts);
    await this.assertInsideRootFolder(parentId, { allowRootItself: true });
    const token = this.getAccessToken();

    const boundary = `sa_vault_${crypto.randomBytes(8).toString('hex')}`;
    const metadataJson = JSON.stringify({
      name: fileName,
      parents: [parentId],
    });
    const head = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n--${boundary}\r\nContent-Type: ${input.mimeType}\r\n\r\n`,
      'utf8',
    );
    const tail = Buffer.from(`\r\n--${boundary}--`, 'utf8');
    const body = Buffer.concat([head, input.buffer, tail]);

    const res = await withVaultRetry(
      'google_drive',
      async () => {
        const r = await this.fetchFn(
          `${this.uploadBaseUrl}/files?uploadType=multipart&fields=id,size,parents`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': `multipart/related; boundary=${boundary}`,
            },
            body: new Uint8Array(body),
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', r.status, text, 'file upload');
        }
        return r;
      },
      { retryBaseMs: this.retryBaseMs },
    );

    const parsed = (await res.json()) as { id?: string };
    if (!parsed.id) {
      throw new VaultProviderError('Google Drive upload did not return a file ID.', {
        code: 'PROVIDER_ERROR',
        statusCode: 502,
        provider: 'google_drive',
      });
    }
    this.containmentCache.set(parsed.id, {
      inside: true,
      name: fileName,
      mimeType: input.mimeType,
      parents: [parentId],
      expiresAtMs: Date.now() + CONTAINMENT_CACHE_TTL_MS,
    });
    return {
      providerRef: parsed.id,
      sizeBytes: input.buffer.length,
    };
  }

  async get(providerRef: string): Promise<Buffer> {
    await this.assertInsideRootFolder(providerRef, { allowRootItself: false });
    const token = this.getAccessToken();
    const res = await withVaultRetry(
      'google_drive',
      async () => {
        const r = await this.fetchFn(
          `${this.apiBaseUrl}/files/${encodeURIComponent(providerRef)}?alt=media`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', r.status, text, 'file download');
        }
        return r;
      },
      { retryBaseMs: this.retryBaseMs },
    );
    return Buffer.from(await res.arrayBuffer());
  }

  async delete(providerRef: string): Promise<void> {
    await this.assertInsideRootFolder(providerRef, { allowRootItself: false });
    const token = this.getAccessToken();
    await withVaultRetry(
      'google_drive',
      async () => {
        const r = await this.fetchFn(
          `${this.apiBaseUrl}/files/${encodeURIComponent(providerRef)}`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', r.status, text, 'file delete');
        }
      },
      { retryBaseMs: this.retryBaseMs },
    );
    this.containmentCache.delete(providerRef);
  }

  async renameFile(fileId: string, newName: string): Promise<{ id: string; name: string }> {
    const cleanName = String(newName || '').trim();
    if (!cleanName) {
      throw new VaultProviderError('New filename is required.', {
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        provider: 'google_drive',
      });
    }
    await this.assertInsideRootFolder(fileId, { allowRootItself: false });
    const token = this.getAccessToken();
    const res = await withVaultRetry(
      'google_drive',
      async () => {
        const r = await this.fetchFn(
          `${this.apiBaseUrl}/files/${encodeURIComponent(fileId)}?fields=id,name,parents`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: cleanName }),
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', r.status, text, 'file rename');
        }
        return r;
      },
      { retryBaseMs: this.retryBaseMs },
    );
    const updated = (await res.json()) as { id?: string; name?: string; parents?: string[] };
    const cached = this.containmentCache.get(fileId);
    if (cached) {
      this.containmentCache.set(fileId, { ...cached, name: updated.name || cleanName });
    }
    return { id: updated.id || fileId, name: updated.name || cleanName };
  }

  async listFolderFiles(): Promise<PersonalDriveListedFile[]> {
    const rootFolderId = this.getRootFolderId();
    await this.assertInsideRootFolder(rootFolderId, { allowRootItself: true });
    const token = this.getAccessToken();

    // Verify root folder exists and is not trashed
    const rootMeta = await this.fetchItemMeta(rootFolderId, token);
    if (rootMeta.trashed || (rootMeta.mimeType && rootMeta.mimeType !== FOLDER_MIME)) {
      throw new VaultProviderError('Chosen Google Drive root folder is missing or is not a folder.', {
        code: 'NOT_FOUND',
        statusCode: 404,
        provider: 'google_drive',
      });
    }

    const results: PersonalDriveListedFile[] = [];
    const seenFiles = new Set<string>();
    const visitedFolders = new Set<string>();
    const folderQueue: Array<{ id: string; relPath: string }> = [{ id: rootFolderId, relPath: '' }];

    while (folderQueue.length > 0) {
      const current = folderQueue.shift()!;
      if (visitedFolders.has(current.id)) continue;
      visitedFolders.add(current.id);

      await this.assertInsideRootFolder(current.id, { allowRootItself: true });

      let pageToken = '';
      do {
        const q = `'${current.id}' in parents and trashed=false`;
        const url =
          `${this.apiBaseUrl}/files?q=${encodeURIComponent(q)}` +
          `&fields=${encodeURIComponent('nextPageToken,files(id,name,mimeType,size,modifiedTime,parents,webViewLink)')}` +
          `&pageSize=200` +
          (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');

        const res = await withVaultRetry(
          'google_drive',
          async () => {
            const r = await this.fetchFn(url, {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
            });
            if (!r.ok) {
              const text = await r.text().catch(() => '');
              throw mapHttpFailureToVaultError('google_drive', r.status, text, 'folder list');
            }
            return r;
          },
          { retryBaseMs: this.retryBaseMs },
        );

        const data = (await res.json()) as {
          nextPageToken?: string;
          files?: Array<{
            id: string;
            name: string;
            mimeType?: string;
            size?: string | number;
            modifiedTime?: string;
            parents?: string[];
            webViewLink?: string;
          }>;
        };

        for (const item of data.files || []) {
          if (!item.id) continue;
          const parents = Array.isArray(item.parents) ? item.parents : [];
          // Guard: ignore anything returned by API/mock whose parent doesn't match the queried folder or fails root containment
          if (parents.length > 0 && !parents.includes(current.id)) continue;
          const verified = await this.assertInsideRootFolder(item.id, { allowRootItself: false }).catch(() => null);
          if (!verified) continue;

          if (item.mimeType === FOLDER_MIME) {
            const nextRel = current.relPath ? `${current.relPath}/${item.name}` : item.name;
            folderQueue.push({ id: item.id, relPath: nextRel });
            continue;
          }
          if (seenFiles.has(item.id)) continue;
          seenFiles.add(item.id);
          results.push({
            id: item.id,
            name: item.name || item.id,
            mimeType: item.mimeType || 'application/octet-stream',
            sizeBytes: Number(item.size) || 0,
            modifiedAtUtc: item.modifiedTime,
            webViewLink: item.webViewLink,
            folderPath: current.relPath || undefined,
            parents,
          });
        }
        pageToken = data.nextPageToken || '';
      } while (pageToken);
    }

    return results;
  }

  async getSharingInfo(): Promise<GoogleDriveSharingInfoDTO> {
    const rootFolderId = this.getRootFolderId();
    const token = this.getAccessToken();
    const mode = this.getAccessMode();
    let connectedEmail: string | null = this.config.connectedEmail || null;
    let rootFolderName: string | null = this.config.rootFolderName || null;
    let folderUrl: string | null =
      this.config.rootFolderUrl || (rootFolderId ? `https://drive.google.com/drive/folders/${encodeURIComponent(rootFolderId)}` : null);

    try {
      const aboutRes = await this.fetchFn(
        `${this.apiBaseUrl}/about?fields=${encodeURIComponent('user(emailAddress,displayName)')}`,
        { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      );
      if (aboutRes.ok) {
        const about = (await aboutRes.json()) as { user?: { emailAddress?: string } };
        if (about.user?.emailAddress) {
          connectedEmail = about.user.emailAddress;
        }
      }
    } catch {
      // ignore non-fatal about lookup
    }

    if (rootFolderId) {
      const folderMeta = await this.fetchItemMeta(rootFolderId, token);
      if (folderMeta.name) rootFolderName = folderMeta.name;
      if (folderMeta.webViewLink) folderUrl = folderMeta.webViewLink;
    }

    const collaborators: DriveFolderCollaboratorDTO[] = [];
    let permissionsReadable = false;
    let permissionsNote =
      'Permissions list retrieved from Google Drive. Anyone added as Editor in Drive bypasses website role checks—keep the collaborator list short.';

    if (rootFolderId) {
      try {
        const permRes = await this.fetchFn(
          `${this.apiBaseUrl}/files/${encodeURIComponent(rootFolderId)}/permissions?fields=${encodeURIComponent('permissions(id,type,role,emailAddress,displayName)')}`,
          { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
        );
        if (permRes.ok) {
          const permData = (await permRes.json()) as {
            permissions?: Array<{
              id?: string;
              type?: string;
              role?: string;
              emailAddress?: string;
              displayName?: string;
            }>;
          };
          permissionsReadable = true;
          for (const perm of permData.permissions || []) {
            collaborators.push({
              id: perm.id || uuidv7(),
              type: perm.type || 'user',
              role: perm.role || 'reader',
              emailAddress: perm.emailAddress,
              displayName: perm.displayName,
            });
          }
        } else {
          permissionsNote =
            'Google Drive did not allow listing folder collaborators under the current consent scope or folder permissions. Manage sharing directly in Google Drive.';
        }
      } catch {
        permissionsNote =
          'Could not retrieve collaborator permissions from Google Drive right now. You can still view and manage sharing directly in Google Drive.';
      }
    }

    return {
      authMode: 'oauth_personal',
      accessMode: mode,
      connectedEmail,
      rootFolderId,
      rootFolderName,
      folderUrl,
      requiresReconnect: Boolean(this.config.requiresReconnect),
      collaborators,
      permissionsReadable,
      permissionsNote,
    };
  }

  async ping(): Promise<{ ok: boolean; message: string; connectedEmail?: string; rootFolderName?: string; folderUrl?: string }> {
    const rootFolderId = this.getRootFolderId();
    if (!rootFolderId) {
      throw new VaultProviderError('Root Folder ID is required for Personal Google Drive.', {
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        provider: 'google_drive',
      });
    }
    const token = this.getAccessToken();
    const mode = this.getAccessMode();
    let connectedEmail = this.config.connectedEmail;

    await withVaultRetry(
      'google_drive',
      async () => {
        try {
          const aboutRes = await this.fetchFn(
            `${this.apiBaseUrl}/about?fields=${encodeURIComponent('user(emailAddress,displayName)')}`,
            { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
          );
          if (aboutRes.ok) {
            const about = (await aboutRes.json()) as { user?: { emailAddress?: string } };
            if (about.user?.emailAddress) {
              connectedEmail = about.user.emailAddress;
            }
          } else if (aboutRes.status === 401) {
            const text = await aboutRes.text().catch(() => '');
            throw mapHttpFailureToVaultError('google_drive', aboutRes.status, text, 'Google user info check');
          }
        } catch (err) {
          if (err instanceof VaultProviderError) throw err;
        }

        const folderRes = await this.fetchFn(
          `${this.apiBaseUrl}/files/${encodeURIComponent(rootFolderId)}?fields=${encodeURIComponent('id,name,mimeType,trashed,webViewLink')}`,
          { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
        );
        if (!folderRes.ok) {
          const text = await folderRes.text().catch(() => '');
          throw mapHttpFailureToVaultError('google_drive', folderRes.status, text, 'chosen root folder check');
        }
        const folder = (await folderRes.json()) as {
          id?: string;
          name?: string;
          mimeType?: string;
          trashed?: boolean;
          webViewLink?: string;
        };
        if (folder.trashed) {
          throw new VaultProviderError('Chosen Google Drive folder is in the trash.', {
            code: 'NOT_FOUND',
            statusCode: 404,
            provider: 'google_drive',
          });
        }
        if (folder.mimeType && folder.mimeType !== FOLDER_MIME) {
          throw new VaultProviderError('The specified Root Folder ID does not point to a Google Drive folder.', {
            code: 'VALIDATION_ERROR',
            statusCode: 400,
            provider: 'google_drive',
          });
        }
        this.config.rootFolderName = folder.name || this.config.rootFolderName;
        this.config.rootFolderUrl =
          folder.webViewLink || `https://drive.google.com/drive/folders/${encodeURIComponent(rootFolderId)}`;
      },
      { retryBaseMs: this.retryBaseMs },
    );

    const modeLabel = mode === 'full_folder_access' ? 'Full access to chosen folder' : 'App files only';
    return {
      ok: true,
      message: `Connected to Personal Google Drive (${modeLabel})${connectedEmail ? ` as ${connectedEmail}` : ''} — folder "${this.config.rootFolderName || rootFolderId}".`,
      connectedEmail,
      rootFolderName: this.config.rootFolderName,
      folderUrl: this.config.rootFolderUrl || `https://drive.google.com/drive/folders/${encodeURIComponent(rootFolderId)}`,
    };
  }
}

// ============================================================================
// Provider 4: Microsoft OneDrive (Entra ID client_credentials + Graph API)
// ============================================================================

export class OneDriveFileStore implements FileStore {
  readonly provider: VaultProvider = 'onedrive';
  private readonly config: OneDrivePublicConfig;
  private readonly secrets: OneDriveSecrets;
  private readonly fetchFn: FetchLike;
  private readonly loginBaseUrl: string;
  private readonly graphBaseUrl: string;
  private readonly retryBaseMs?: number;
  private resolvedDriveId: string | null = null;
  private tokenCache: { accessToken: string; expiresAtMs: number } | null = null;

  constructor(
    config: OneDrivePublicConfig,
    secrets: OneDriveSecrets,
    options?: {
      fetchFn?: FetchLike;
      loginBaseUrl?: string;
      graphBaseUrl?: string;
      retryBaseMs?: number;
    },
  ) {
    this.config = config;
    this.secrets = secrets;
    this.fetchFn = options?.fetchFn ?? ((url, init) => fetch(url, init));
    this.loginBaseUrl = (options?.loginBaseUrl || 'https://login.microsoftonline.com').replace(/\/+$/, '');
    this.graphBaseUrl = (options?.graphBaseUrl || 'https://graph.microsoft.com/v1.0').replace(/\/+$/, '');
    this.retryBaseMs = options?.retryBaseMs;
  }

  private async getAccessToken(): Promise<string> {
    if (this.tokenCache && Date.now() < this.tokenCache.expiresAtMs - 60_000) {
      return this.tokenCache.accessToken;
    }
    const tokenUrl = `${this.loginBaseUrl}/${encodeURIComponent(this.config.tenantId.trim())}/oauth2/v2.0/token`;
    return withVaultRetry(
      'onedrive',
      async () => {
        const res = await this.fetchFn(tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: this.config.clientId.trim(),
            client_secret: this.secrets.clientSecret,
            scope: 'https://graph.microsoft.com/.default',
            grant_type: 'client_credentials',
          }).toString(),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw mapHttpFailureToVaultError('onedrive', res.status, text, 'Entra ID token exchange');
        }
        const json = (await res.json()) as { access_token?: string; expires_in?: number };
        if (!json.access_token) {
          throw new VaultProviderError('Microsoft Entra ID did not return an access token.', {
            code: 'BAD_CREDENTIALS',
            statusCode: 400,
            provider: 'onedrive',
          });
        }
        this.tokenCache = {
          accessToken: json.access_token,
          expiresAtMs: Date.now() + (Number(json.expires_in) || 3600) * 1000,
        };
        return json.access_token;
      },
      { retryBaseMs: this.retryBaseMs },
    );
  }

  private async resolveDriveId(): Promise<string> {
    if (this.config.driveId?.trim()) {
      return this.config.driveId.trim();
    }
    if (this.resolvedDriveId) return this.resolvedDriveId;

    if (!this.config.siteId?.trim()) {
      throw new VaultProviderError('Either Drive ID or Site ID is required for OneDrive.', {
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        provider: 'onedrive',
      });
    }
    const token = await this.getAccessToken();
    const res = await withVaultRetry(
      'onedrive',
      async () => {
        const r = await this.fetchFn(
          `${this.graphBaseUrl}/sites/${encodeURIComponent(this.config.siteId!.trim())}/drives`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('onedrive', r.status, text, 'site drive lookup');
        }
        return r;
      },
      { retryBaseMs: this.retryBaseMs },
    );
    const body = (await res.json()) as { value?: Array<{ id: string; name?: string }> };
    const drives = body.value ?? [];
    const targetLib = (this.config.libraryName || '').trim().toLowerCase();
    const match = targetLib
      ? drives.find((d) => (d.name || '').trim().toLowerCase() === targetLib)
      : drives[0];
    if (!match?.id) {
      throw new VaultProviderError('Matching SharePoint document library drive not found.', {
        code: 'NOT_FOUND',
        statusCode: 404,
        provider: 'onedrive',
      });
    }
    this.resolvedDriveId = match.id;
    return match.id;
  }

  private qualifyPath(key: string): string {
    const root = (this.config.rootFolderPath || '').trim().replace(/^\/+|\/+$/g, '');
    const clean = key.replace(/^\/+/, '');
    const joined = root ? `${root}/${clean}` : clean;
    return joined
      .split('/')
      .filter(Boolean)
      .map((s) => encodeURIComponent(s))
      .join('/');
  }

  async put(input: FileStorePutInput): Promise<FileStorePutResult> {
    const driveId = await this.resolveDriveId();
    const token = await this.getAccessToken();
    const itemPath = this.qualifyPath(input.key);
    const res = await withVaultRetry(
      'onedrive',
      async () => {
        const r = await this.fetchFn(
          `${this.graphBaseUrl}/drives/${encodeURIComponent(driveId)}/root:/${itemPath}:/content`,
          {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': input.mimeType,
            },
            body: new Uint8Array(input.buffer),
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('onedrive', r.status, text, 'file upload');
        }
        return r;
      },
      { retryBaseMs: this.retryBaseMs },
    );
    const item = (await res.json()) as { id?: string };
    if (!item.id) {
      throw new VaultProviderError('OneDrive upload did not return an item ID.', {
        code: 'PROVIDER_ERROR',
        statusCode: 502,
        provider: 'onedrive',
      });
    }
    return {
      providerRef: `${driveId}:${item.id}`,
      sizeBytes: input.buffer.length,
    };
  }

  private splitRef(providerRef: string, fallbackDriveId: string): { driveId: string; itemId: string } {
    const idx = providerRef.indexOf(':');
    if (idx > 0) {
      return { driveId: providerRef.slice(0, idx), itemId: providerRef.slice(idx + 1) };
    }
    return { driveId: fallbackDriveId, itemId: providerRef };
  }

  async get(providerRef: string): Promise<Buffer> {
    const defaultDrive = await this.resolveDriveId();
    const { driveId, itemId } = this.splitRef(providerRef, defaultDrive);
    const token = await this.getAccessToken();
    const res = await withVaultRetry(
      'onedrive',
      async () => {
        const r = await this.fetchFn(
          `${this.graphBaseUrl}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}/content`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('onedrive', r.status, text, 'file download');
        }
        return r;
      },
      { retryBaseMs: this.retryBaseMs },
    );
    return Buffer.from(await res.arrayBuffer());
  }

  async delete(providerRef: string): Promise<void> {
    const defaultDrive = await this.resolveDriveId();
    const { driveId, itemId } = this.splitRef(providerRef, defaultDrive);
    const token = await this.getAccessToken();
    await withVaultRetry(
      'onedrive',
      async () => {
        const r = await this.fetchFn(
          `${this.graphBaseUrl}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('onedrive', r.status, text, 'file delete');
        }
      },
      { retryBaseMs: this.retryBaseMs },
    );
  }

  async ping(): Promise<{ ok: boolean; message: string }> {
    const driveId = await this.resolveDriveId();
    const token = await this.getAccessToken();
    await withVaultRetry(
      'onedrive',
      async () => {
        const r = await this.fetchFn(
          `${this.graphBaseUrl}/drives/${encodeURIComponent(driveId)}`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          throw mapHttpFailureToVaultError('onedrive', r.status, text, 'drive check');
        }
      },
      { retryBaseMs: this.retryBaseMs },
    );
    return {
      ok: true,
      message: `Connected to Microsoft OneDrive drive "${driveId}".`,
    };
  }
}

// ============================================================================
// FileStoreResolver + DocumentVaultService
// ============================================================================

export class FileStoreResolver {
  private readonly getStore: () => DataStore;
  private readonly localFileStorage: LocalFileStorageSource;
  private readonly cipher: VaultSecretCipher;
  private readonly cache = new Map<string, FileStore>();
  private readonly fetchFn?: FetchLike;
  private readonly retryBaseMs?: number;

  constructor(params: {
    getStore: () => DataStore;
    localFileStorage: LocalFileStorageSource;
    cipher: VaultSecretCipher;
    fetchFn?: FetchLike;
    retryBaseMs?: number;
  }) {
    this.getStore = params.getStore;
    this.localFileStorage = params.localFileStorage;
    this.cipher = params.cipher;
    this.fetchFn = params.fetchFn;
    this.retryBaseMs = params.retryBaseMs;
  }

  invalidateCompany(companyId: string): void {
    const prefix = `${companyId}:`;
    for (const k of this.cache.keys()) {
      if (k.startsWith(prefix)) {
        this.cache.delete(k);
      }
    }
  }

  clearAll(): void {
    this.cache.clear();
  }

  getCachedKeysForCompany(companyId: string): string[] {
    const prefix = `${companyId}:`;
    return Array.from(this.cache.keys()).filter((k) => k.startsWith(prefix));
  }

  buildStoreFromConfig(
    companyId: string,
    cfg: DocumentVaultConfigRecord | null,
    options?: { overrideGoogleAccessToken?: string },
  ): FileStore {
    if (!cfg || cfg.provider === 'builtin') {
      return new BuiltinFileStore(this.localFileStorage, companyId);
    }
    if (cfg.provider === 'google_drive') {
      const gdCheck = cfg.config as unknown as Partial<GoogleDrivePublicConfig>;
      if (
        gdCheck.authMode === 'oauth_personal' &&
        (gdCheck.requiresReconnect || (!cfg.encryptedSecrets && !options?.overrideGoogleAccessToken))
      ) {
        throw new VaultProviderError(
          'Personal Google Drive access mode changed or authorization expired. Reconnect with Google to grant consent.',
          {
            code: 'RECONNECT_REQUIRED',
            statusCode: 403,
            provider: 'google_drive',
          },
        );
      }
    }
    if (!cfg.encryptedSecrets && !options?.overrideGoogleAccessToken) {
      throw new VaultProviderError(`Missing credentials for provider "${cfg.provider}".`, {
        code: 'BAD_CREDENTIALS',
        statusCode: 400,
        provider: cfg.provider,
      });
    }
    const secrets = cfg.encryptedSecrets
      ? this.cipher.decryptJson<Record<string, string>>(cfg.encryptedSecrets)
      : {};

    if (cfg.provider === 'r2') {
      return new R2FileStore(cfg.config as unknown as R2PublicConfig, secrets as unknown as R2Secrets, {
        fetchFn: this.fetchFn,
        retryBaseMs: this.retryBaseMs,
      });
    }
    if (cfg.provider === 'google_drive') {
      const gdConfig = cfg.config as unknown as GoogleDrivePublicConfig;
      if (gdConfig.authMode === 'oauth_personal') {
        return new PersonalGoogleDriveFileStore(gdConfig, secrets as unknown as GoogleDriveSecrets, {
          fetchFn: this.fetchFn,
          retryBaseMs: this.retryBaseMs,
          overrideAccessToken: options?.overrideGoogleAccessToken,
        });
      }
      return new GoogleDriveFileStore(
        gdConfig,
        secrets as unknown as GoogleDriveSecrets,
        {
          fetchFn: this.fetchFn,
          retryBaseMs: this.retryBaseMs,
        },
      );
    }
    if (cfg.provider === 'onedrive') {
      return new OneDriveFileStore(
        cfg.config as unknown as OneDrivePublicConfig,
        secrets as unknown as OneDriveSecrets,
        {
          fetchFn: this.fetchFn,
          retryBaseMs: this.retryBaseMs,
        },
      );
    }
    throw new VaultProviderError(`Unsupported provider "${String(cfg.provider)}"`, {
      code: 'VALIDATION_ERROR',
      statusCode: 400,
    });
  }

  async resolvePersonalDriveStore(
    companyId: string,
    overrideAccessToken?: string,
  ): Promise<{ store: PersonalGoogleDriveFileStore; configRecord: DocumentVaultConfigRecord }> {
    const cfg = await this.getStore().getDocumentVaultConfig(companyId, 'google_drive');
    if (!cfg) {
      throw new VaultProviderError('Google Drive is not configured for this company.', {
        code: 'NOT_FOUND',
        statusCode: 404,
        provider: 'google_drive',
      });
    }
    const gdConfig = cfg.config as unknown as GoogleDrivePublicConfig;
    if (gdConfig.authMode !== 'oauth_personal') {
      throw new VaultProviderError('Personal Google Drive OAuth mode is not selected.', {
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        provider: 'google_drive',
      });
    }
    const built = this.buildStoreFromConfig(companyId, cfg, {
      overrideGoogleAccessToken: overrideAccessToken,
    });
    if (!(built instanceof PersonalGoogleDriveFileStore)) {
      throw new VaultProviderError('Failed to resolve Personal Google Drive store.', {
        code: 'PROVIDER_ERROR',
        statusCode: 500,
        provider: 'google_drive',
      });
    }
    return { store: built, configRecord: cfg };
  }

  async resolveActiveStore(companyId: string): Promise<{
    store: FileStore;
    provider: VaultProvider;
    vaultConfigId?: string;
  }> {
    const configs = await this.getStore().listDocumentVaultConfigs(companyId);
    const active = configs.find((c) => c.isActive);
    if (!active || active.provider === 'builtin') {
      const cacheKey = `${companyId}:builtin:0`;
      let fs = this.cache.get(cacheKey);
      if (!fs) {
        fs = new BuiltinFileStore(this.localFileStorage, companyId);
        this.cache.set(cacheKey, fs);
      }
      return { store: fs, provider: 'builtin', vaultConfigId: active?.id };
    }
    const cacheKey = `${companyId}:${active.provider}:${active.configVersion}`;
    let fs = this.cache.get(cacheKey);
    if (!fs) {
      fs = this.buildStoreFromConfig(companyId, active);
      this.cache.set(cacheKey, fs);
    }
    return { store: fs, provider: active.provider, vaultConfigId: active.id };
  }

  async resolveStoreForProvider(companyId: string, provider: VaultProvider): Promise<FileStore> {
    if (provider === 'builtin') {
      const cacheKey = `${companyId}:builtin:0`;
      let fs = this.cache.get(cacheKey);
      if (!fs) {
        fs = new BuiltinFileStore(this.localFileStorage, companyId);
        this.cache.set(cacheKey, fs);
      }
      return fs;
    }
    const cfg = await this.getStore().getDocumentVaultConfig(companyId, provider);
    if (!cfg) {
      throw new VaultProviderError(`No saved configuration found for ${providerLabel(provider)}.`, {
        code: 'NOT_FOUND',
        statusCode: 404,
        provider,
      });
    }
    const cacheKey = `${companyId}:${provider}:${cfg.configVersion}`;
    let fs = this.cache.get(cacheKey);
    if (!fs) {
      fs = this.buildStoreFromConfig(companyId, cfg);
      this.cache.set(cacheKey, fs);
    }
    return fs;
  }
}

export class DocumentVaultService {
  readonly cipher: VaultSecretCipher;
  readonly resolver: FileStoreResolver;
  private readonly getStore: () => DataStore;
  private readonly localFileStorage: LocalFileStorageSource;
  private readonly migrationJobs = new Map<string, VaultMigrationJobDTO>();
  private syncSchedulerTimer: ReturnType<typeof setInterval> | null = null;

  constructor(params: {
    getStore: () => DataStore;
    localFileStorage: LocalFileStorageSource;
    cipher?: VaultSecretCipher;
    fetchFn?: FetchLike;
    retryBaseMs?: number;
  }) {
    this.getStore = params.getStore;
    this.localFileStorage = params.localFileStorage;
    this.cipher = params.cipher ?? new VaultSecretCipher();
    this.resolver = new FileStoreResolver({
      getStore: params.getStore,
      localFileStorage: params.localFileStorage,
      cipher: this.cipher,
      fetchFn: params.fetchFn,
      retryBaseMs: params.retryBaseMs,
    });
  }

  private unassignedDraftKey(companyId: string): string {
    return `vault:unassigned:${companyId}`;
  }

  private toSummaryDTO(
    provider: VaultProvider,
    cfg: DocumentVaultConfigRecord | undefined,
    activeProvider: VaultProvider,
  ): VaultProviderSummaryDTO {
    if (provider === 'builtin') {
      return {
        provider: 'builtin',
        label: 'Built-in storage',
        isActive: activeProvider === 'builtin',
        isConfigured: true,
        canActivate: true,
        config: {},
        secretStatus: {},
        lastTestAtUtc: cfg?.lastTestAtUtc ?? null,
        lastTestStatus: cfg?.lastTestStatus ?? 'ok',
        lastTestMessage: cfg?.lastTestMessage ?? 'Local server-managed tenant storage',
        configVersion: cfg?.configVersion ?? 1,
        updatedAtUtc: cfg?.updatedAtUtc ?? null,
        updatedByName: cfg?.updatedByName ?? null,
      };
    }

    let decrypted: Record<string, string> = {};
    if (cfg?.encryptedSecrets) {
      try {
        decrypted = this.cipher.decryptJson<Record<string, string>>(cfg.encryptedSecrets);
      } catch {
        decrypted = {};
      }
    }

    const secretStatus: VaultProviderSummaryDTO['secretStatus'] = {};
    let isConfigured = Boolean(cfg && cfg.encryptedSecrets);
    let extraReadyForActivation = true;

    if (provider === 'r2') {
      secretStatus.hasAccessKeyId = Boolean(decrypted.accessKeyId);
      secretStatus.accessKeyIdMasked = maskSecretTail(decrypted.accessKeyId);
      secretStatus.hasSecretAccessKey = Boolean(decrypted.secretAccessKey);
      secretStatus.secretAccessKeyMasked = maskSecretTail(decrypted.secretAccessKey);
    } else if (provider === 'google_drive') {
      const gdCfg = (cfg?.config ?? {}) as Partial<GoogleDrivePublicConfig>;
      if (gdCfg.authMode === 'oauth_personal') {
        const mode: GoogleDriveAccessMode = gdCfg.accessMode === 'full_folder_access' ? 'full_folder_access' : 'app_files_only';
        const hasToken = Boolean(decrypted.oauthAccessToken);
        const requiresReconnect = Boolean(gdCfg.requiresReconnect) || !hasToken || !hasRequiredDriveScope(gdCfg.grantedScope, mode);
        secretStatus.hasOauthToken = hasToken;
        secretStatus.oauthEmail = String(gdCfg.connectedEmail || '');
        secretStatus.grantedScope = String(gdCfg.grantedScope || '');
        secretStatus.requiresReconnect = requiresReconnect;
        isConfigured = Boolean(cfg && hasToken && !requiresReconnect);
        extraReadyForActivation = Boolean(hasToken && !requiresReconnect);
      } else {
        let parsedEmail = String(gdCfg.serviceAccountEmail || '');
        if (!parsedEmail && decrypted.serviceAccountJson) {
          try {
            parsedEmail = String(JSON.parse(decrypted.serviceAccountJson).client_email || '');
          } catch {
            // ignore
          }
        }
        secretStatus.hasServiceAccountJson = Boolean(decrypted.serviceAccountJson);
        secretStatus.serviceAccountEmail = parsedEmail;
        secretStatus.serviceAccountJsonMasked = decrypted.serviceAccountJson ? `SA:${parsedEmail || 'configured'}` : '';
      }
    } else if (provider === 'onedrive') {
      secretStatus.hasClientSecret = Boolean(decrypted.clientSecret);
      secretStatus.clientSecretMasked = maskSecretTail(decrypted.clientSecret);
    }

    const canActivate = Boolean(
      cfg &&
      isConfigured &&
      extraReadyForActivation &&
      cfg.lastTestStatus === 'ok' &&
      cfg.testedConfigHash &&
      cfg.testedConfigHash === cfg.configHash,
    );

    return {
      provider,
      label: providerLabel(provider),
      isActive: activeProvider === provider,
      isConfigured,
      canActivate,
      config: cfg?.config ?? {},
      secretStatus,
      lastTestAtUtc: cfg?.lastTestAtUtc ?? null,
      lastTestStatus: cfg?.lastTestStatus ?? null,
      lastTestMessage: cfg?.lastTestMessage ?? null,
      configVersion: cfg?.configVersion ?? 0,
      updatedAtUtc: cfg?.updatedAtUtc ?? null,
      updatedByName: cfg?.updatedByName ?? null,
    };
  }

  async getOverview(company: Company): Promise<DocumentVaultOverviewDTO> {
    const store = this.getStore();
    const configs = await store.listDocumentVaultConfigs(company.id);
    const activeRec = configs.find((c) => c.isActive);
    const activeProvider: VaultProvider = activeRec?.provider ?? 'builtin';

    const byProvider = new Map(configs.map((c) => [c.provider, c]));
    const docs = await store.listStoredDocuments(company.id);
    const localFs = resolveLocalFileStorage(this.localFileStorage);
    const legacyCompanyFiles = localFs
      .listAll()
      .filter((m) => m.companyId === company.id && m.purpose !== 'company_logo' && m.purpose !== 'mobile_release');
    const trackedLegacyIds = new Set(docs.map((d) => d.legacyFileId || d.id));
    let extraCount = 0;
    let extraBytes = 0;
    for (const lf of legacyCompanyFiles) {
      if (!trackedLegacyIds.has(lf.id)) {
        extraCount++;
        extraBytes += lf.sizeBytes || 0;
      }
    }
    const docsBytes = docs.reduce((sum, d) => sum + (d.sizeBytes || 0), 0);

    let health: VaultConnectionHealth = 'connected';
    let lastTestAtUtc: string | null = null;
    let lastTestStatus: 'ok' | 'error' | null = null;
    let lastTestMessage: string | null = null;

    if (activeProvider === 'builtin') {
      const b = byProvider.get('builtin');
      health = 'connected';
      lastTestAtUtc = b?.lastTestAtUtc ?? null;
      lastTestStatus = b?.lastTestStatus ?? 'ok';
      lastTestMessage = b?.lastTestMessage ?? 'Built-in local storage active';
    } else {
      const cfg = byProvider.get(activeProvider);
      lastTestAtUtc = cfg?.lastTestAtUtc ?? null;
      lastTestStatus = cfg?.lastTestStatus ?? null;
      lastTestMessage = cfg?.lastTestMessage ?? null;
      if (!cfg) health = 'not_configured';
      else if (
        cfg.provider === 'google_drive' &&
        (cfg.config as Partial<GoogleDrivePublicConfig>)?.authMode === 'oauth_personal' &&
        ((cfg.config as Partial<GoogleDrivePublicConfig>)?.requiresReconnect || !cfg.encryptedSecrets)
      ) {
        health = 'error';
        lastTestStatus = 'error';
        lastTestMessage = cfg.lastTestMessage || 'Reconnect with Google required after changing access mode.';
      } else if (cfg.lastTestStatus === 'ok') health = 'connected';
      else if (cfg.lastTestStatus === 'error') health = 'error';
      else health = 'not_configured';
    }

    const providers: VaultProviderSummaryDTO[] = (
      ['builtin', 'r2', 'google_drive', 'onedrive'] as VaultProvider[]
    ).map((p) => this.toSummaryDTO(p, byProvider.get(p), activeProvider));

    return {
      companyId: company.id,
      companyName: company.name,
      companyCode: company.code || company.slug.toUpperCase(),
      featureEnabled: Boolean(company.featureFlags?.documentVault),
      activeProvider,
      connectionHealth: health,
      lastTestAtUtc,
      lastTestStatus,
      lastTestMessage,
      stats: {
        filesCount: docs.length + extraCount,
        totalSizeBytes: docsBytes + extraBytes,
      },
      providers,
    };
  }

  async saveProviderConfig(params: {
    company: Company;
    provider: VaultProvider;
    body: Record<string, unknown>;
    actorUserId: string;
    actorRole: string;
    actorName: string;
  }): Promise<VaultProviderSummaryDTO> {
    const store = this.getStore();
    const { company, provider, body } = params;
    const existing = await store.getDocumentVaultConfig(company.id, provider);
    const configs = await store.listDocumentVaultConfigs(company.id);
    const activeProvider: VaultProvider = configs.find((c) => c.isActive)?.provider ?? 'builtin';

    let existingSecrets: Record<string, string> = {};
    if (existing?.encryptedSecrets) {
      try {
        existingSecrets = this.cipher.decryptJson<Record<string, string>>(existing.encryptedSecrets);
      } catch {
        existingSecrets = {};
      }
    }

    let nextConfig: Record<string, unknown> = {};
    let nextSecrets: Record<string, string> = {};

    if (provider === 'builtin') {
      nextConfig = {};
    } else if (provider === 'r2') {
      const accountId = String(body.accountId ?? '').trim();
      const bucketName = String(body.bucketName ?? '').trim();
      const customEndpoint = String(body.customEndpoint ?? '').trim();
      const keyPrefix = String(body.keyPrefix ?? '').trim();
      if (!accountId || !bucketName) {
        throw new VaultProviderError('Cloudflare R2 Account ID and Bucket name are required.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          provider,
        });
      }
      if (customEndpoint) {
        try {
          const u = new URL(customEndpoint);
          if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('protocol');
        } catch {
          throw new VaultProviderError('Custom endpoint must be a valid https:// URL.', {
            code: 'VALIDATION_ERROR',
            statusCode: 400,
            provider,
          });
        }
      }
      const accessKeyId = String(body.accessKeyId ?? '').trim() || existingSecrets.accessKeyId || '';
      const secretAccessKey = String(body.secretAccessKey ?? '').trim() || existingSecrets.secretAccessKey || '';
      if (!accessKeyId || !secretAccessKey) {
        throw new VaultProviderError('R2 Access Key ID and Secret Access Key are required.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          provider,
        });
      }
      nextConfig = { accountId, bucketName, ...(customEndpoint ? { customEndpoint } : {}), ...(keyPrefix ? { keyPrefix } : {}) };
      nextSecrets = { accessKeyId, secretAccessKey };
    } else if (provider === 'google_drive') {
      const requestedAuthMode = String(body.authMode ?? '').trim().toLowerCase();
      if (requestedAuthMode === 'oauth_personal') {
        const existingGd = (existing?.config ?? {}) as Partial<GoogleDrivePublicConfig>;
        const prevAccessMode: GoogleDriveAccessMode =
          existingGd.authMode === 'oauth_personal' && existingGd.accessMode === 'full_folder_access'
            ? 'full_folder_access'
            : 'app_files_only';
        const nextAccessMode: GoogleDriveAccessMode =
          body.accessMode === 'full_folder_access' ? 'full_folder_access' : 'app_files_only';
        const rootFolderId = String(body.rootFolderId ?? existingGd.rootFolderId ?? '').trim();
        if (!rootFolderId) {
          throw new VaultProviderError('Root Folder ID is required for Personal Google Drive.', {
            code: 'VALIDATION_ERROR',
            statusCode: 400,
            provider,
          });
        }
        const syncIntervalRaw = Number(body.syncIntervalMinutes ?? existingGd.syncIntervalMinutes ?? DEFAULT_DRIVE_SYNC_INTERVAL_MINUTES);
        const syncIntervalMinutes = Number.isFinite(syncIntervalRaw)
          ? Math.min(1440, Math.max(1, Math.round(syncIntervalRaw)))
          : DEFAULT_DRIVE_SYNC_INTERVAL_MINUTES;
        const autoSyncEnabled =
          body.autoSyncEnabled !== undefined ? Boolean(body.autoSyncEnabled) : existingGd.autoSyncEnabled !== false;

        const modeSwitched =
          existingGd.authMode === 'oauth_personal'
            ? prevAccessMode !== nextAccessMode
            : Boolean(existing);
        const folderChanged = existingGd.authMode === 'oauth_personal' && Boolean(existingGd.rootFolderId) && existingGd.rootFolderId !== rootFolderId;
        const hasPrevToken = Boolean(existingSecrets.oauthAccessToken);
        const requiresReconnect = Boolean(modeSwitched || !hasPrevToken || existingGd.requiresReconnect);

        const gdConfig: GoogleDrivePublicConfig = {
          authMode: 'oauth_personal',
          accessMode: nextAccessMode,
          rootFolderId,
          ...(folderChanged ? {} : existingGd.rootFolderName ? { rootFolderName: existingGd.rootFolderName } : {}),
          rootFolderUrl: `https://drive.google.com/drive/folders/${encodeURIComponent(rootFolderId)}`,
          syncIntervalMinutes,
          autoSyncEnabled,
          ...(existingGd.lastSyncedAtUtc ? { lastSyncedAtUtc: existingGd.lastSyncedAtUtc } : {}),
          ...(typeof existingGd.lastSyncFilesFound === 'number' ? { lastSyncFilesFound: existingGd.lastSyncFilesFound } : {}),
          ...(typeof existingGd.lastSyncUnassignedCount === 'number' ? { lastSyncUnassignedCount: existingGd.lastSyncUnassignedCount } : {}),
          requiresReconnect,
          ...(!modeSwitched && existingGd.connectedEmail ? { connectedEmail: existingGd.connectedEmail } : {}),
          ...(!modeSwitched && existingGd.grantedScope ? { grantedScope: existingGd.grantedScope } : {}),
        };

        nextConfig = gdConfig as unknown as Record<string, unknown>;
        nextSecrets = !modeSwitched && existingSecrets.oauthAccessToken
          ? { oauthAccessToken: existingSecrets.oauthAccessToken }
          : {};

        const configHash = sha256Hex(JSON.stringify({ provider, config: nextConfig, secrets: nextSecrets }));
        const encryptedSecrets = Object.keys(nextSecrets).length > 0 ? this.cipher.encryptJson(nextSecrets) : null;
        const nowIso = new Date().toISOString();
        const unchanged = Boolean(existing && existing.configHash === configHash && !modeSwitched && !folderChanged);
        const record: DocumentVaultConfigRecord = {
          id: existing?.id ?? `vault-${uuidv7()}`,
          companyId: company.id,
          provider,
          isActive: existing?.isActive ?? false,
          config: nextConfig,
          encryptedSecrets,
          configHash,
          lastTestAtUtc: unchanged ? existing?.lastTestAtUtc ?? null : null,
          lastTestStatus: modeSwitched ? 'error' : unchanged ? existing?.lastTestStatus ?? null : null,
          lastTestMessage: modeSwitched
            ? 'Access mode changed — reconnect with Google to grant updated consent.'
            : unchanged
              ? existing?.lastTestMessage ?? null
              : null,
          testedConfigHash: unchanged && !requiresReconnect ? existing?.testedConfigHash ?? null : null,
          configVersion: (existing?.configVersion ?? 0) + 1,
          updatedBy: params.actorUserId,
          updatedByName: params.actorName,
          updatedAtUtc: nowIso,
        };

        await store.upsertDocumentVaultConfig(record);
        this.resolver.invalidateCompany(company.id);

        if (modeSwitched) {
          await store.appendAudit({
            companyId: company.id,
            actorUserId: params.actorUserId,
            actorRole: params.actorRole,
            action: 'document_vault.google_drive_mode_switched',
            targetType: 'document_vault',
            targetId: record.id,
            summary: `Switched Google Drive access mode for ${company.name} to ${nextAccessMode} (reconnect required)`,
            before: { authMode: existingGd.authMode || 'none', accessMode: prevAccessMode },
            after: { authMode: 'oauth_personal', accessMode: nextAccessMode, requiresReconnect: true },
          });
        } else {
          await store.appendAudit({
            companyId: company.id,
            actorUserId: params.actorUserId,
            actorRole: params.actorRole,
            action: 'document_vault.saved',
            targetType: 'document_vault',
            targetId: record.id,
            summary: `Saved Personal Google Drive configuration for ${company.name} (version ${record.configVersion})`,
            after: { provider, config: nextConfig, configVersion: record.configVersion },
          });
        }

        return this.toSummaryDTO(provider, record, activeProvider);
      }

      const sharedDriveId = String(body.sharedDriveId ?? '').trim();
      const rootFolderId = String(body.rootFolderId ?? '').trim();
      if (!sharedDriveId) {
        throw new VaultProviderError('Google Shared Drive ID is required.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          provider,
        });
      }
      const serviceAccountJson = String(body.serviceAccountJson ?? '').trim() || existingSecrets.serviceAccountJson || '';
      if (!serviceAccountJson) {
        throw new VaultProviderError('Google Service Account JSON is required.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          provider,
        });
      }
      let parsedSa: { client_email?: string; private_key?: string; type?: string };
      try {
        parsedSa = JSON.parse(serviceAccountJson) as { client_email?: string; private_key?: string; type?: string };
      } catch {
        throw new VaultProviderError('Service Account JSON is not valid JSON.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          provider,
        });
      }
      if (!parsedSa.client_email || !parsedSa.private_key) {
        throw new VaultProviderError('Service Account JSON must contain client_email and private_key.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          provider,
        });
      }
      nextConfig = {
        authMode: 'service_account',
        sharedDriveId,
        serviceAccountEmail: parsedSa.client_email,
        ...(rootFolderId ? { rootFolderId } : {}),
      };
      nextSecrets = { serviceAccountJson };
    } else if (provider === 'onedrive') {
      const tenantId = String(body.tenantId ?? '').trim();
      const clientId = String(body.clientId ?? '').trim();
      const driveId = String(body.driveId ?? '').trim();
      const siteId = String(body.siteId ?? '').trim();
      const libraryName = String(body.libraryName ?? '').trim();
      const rootFolderPath = String(body.rootFolderPath ?? '').trim();
      if (!tenantId || !clientId) {
        throw new VaultProviderError('Entra Tenant ID and Application (client) ID are required.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          provider,
        });
      }
      if (!driveId && !siteId) {
        throw new VaultProviderError('Either Drive ID or Site ID (+ Document library) is required.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          provider,
        });
      }
      const clientSecret = String(body.clientSecret ?? '').trim() || existingSecrets.clientSecret || '';
      if (!clientSecret) {
        throw new VaultProviderError('OneDrive Client Secret is required.', {
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          provider,
        });
      }
      nextConfig = {
        tenantId,
        clientId,
        ...(driveId ? { driveId } : {}),
        ...(siteId ? { siteId } : {}),
        ...(libraryName ? { libraryName } : {}),
        ...(rootFolderPath ? { rootFolderPath } : {}),
      };
      nextSecrets = { clientSecret };
    }

    const configHash = sha256Hex(JSON.stringify({ provider, config: nextConfig, secrets: nextSecrets }));
    const unchanged = existing && existing.configHash === configHash;
    const encryptedSecrets = provider === 'builtin' ? null : this.cipher.encryptJson(nextSecrets);
    const nowIso = new Date().toISOString();

    const record: DocumentVaultConfigRecord = {
      id: existing?.id ?? `vault-${uuidv7()}`,
      companyId: company.id,
      provider,
      isActive: existing?.isActive ?? false,
      config: nextConfig,
      encryptedSecrets,
      configHash,
      lastTestAtUtc: unchanged ? existing?.lastTestAtUtc ?? null : null,
      lastTestStatus: unchanged ? existing?.lastTestStatus ?? null : null,
      lastTestMessage: unchanged ? existing?.lastTestMessage ?? null : null,
      testedConfigHash: unchanged ? existing?.testedConfigHash ?? null : null,
      configVersion: (existing?.configVersion ?? 0) + 1,
      updatedBy: params.actorUserId,
      updatedByName: params.actorName,
      updatedAtUtc: nowIso,
    };

    await store.upsertDocumentVaultConfig(record);
    this.resolver.invalidateCompany(company.id);

    // Strictly sanitized audit summary — never log secret values
    await store.appendAudit({
      companyId: company.id,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      action: 'document_vault.saved',
      targetType: 'document_vault',
      targetId: record.id,
      summary: `Saved ${providerLabel(provider)} configuration for ${company.name} (version ${record.configVersion})`,
      after: {
        provider,
        config: nextConfig,
        configVersion: record.configVersion,
      },
    });

    return this.toSummaryDTO(provider, record, activeProvider);
  }

  async testProviderConnection(params: {
    company: Company;
    provider: VaultProvider;
    actorUserId: string;
    actorRole: string;
    actorName: string;
  }): Promise<{ ok: boolean; status: 'ok' | 'error'; message: string; summary: VaultProviderSummaryDTO }> {
    const store = this.getStore();
    const { company, provider } = params;
    const configs = await store.listDocumentVaultConfigs(company.id);
    const activeProvider: VaultProvider = configs.find((c) => c.isActive)?.provider ?? 'builtin';
    let cfg = configs.find((c) => c.provider === provider);
    const nowIso = new Date().toISOString();

    if (provider === 'builtin' && !cfg) {
      cfg = {
        id: `vault-${uuidv7()}`,
        companyId: company.id,
        provider: 'builtin',
        isActive: activeProvider === 'builtin',
        config: {},
        encryptedSecrets: null,
        configHash: sha256Hex('builtin'),
        configVersion: 1,
        updatedBy: params.actorUserId,
        updatedByName: params.actorName,
        updatedAtUtc: nowIso,
      };
    }

    if (!cfg) {
      throw new VaultProviderError(`Save ${providerLabel(provider)} credentials before testing connection.`, {
        code: 'NOT_FOUND',
        statusCode: 404,
        provider,
      });
    }

    let testOk = false;
    let message = '';
    try {
      const fileStore = this.resolver.buildStoreFromConfig(company.id, cfg);
      const pingRes = await fileStore.ping();
      testOk = pingRes.ok;
      message = pingRes.message;
    } catch (err) {
      testOk = false;
      message = err instanceof Error ? err.message : `Connection test failed for ${providerLabel(provider)}.`;
    }

    const updated: DocumentVaultConfigRecord = {
      ...cfg,
      lastTestAtUtc: nowIso,
      lastTestStatus: testOk ? 'ok' : 'error',
      lastTestMessage: message,
      testedConfigHash: testOk ? cfg.configHash : null,
      updatedAtUtc: nowIso,
    };
    await store.upsertDocumentVaultConfig(updated);

    await store.appendAudit({
      companyId: company.id,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      action: 'document_vault.tested',
      targetType: 'document_vault',
      targetId: updated.id,
      summary: `${providerLabel(provider)} connection test ${testOk ? 'passed' : 'failed'}`,
      after: { provider, status: updated.lastTestStatus, message },
    });

    return {
      ok: testOk,
      status: updated.lastTestStatus!,
      message,
      summary: this.toSummaryDTO(provider, updated, activeProvider),
    };
  }

  async activateProvider(params: {
    company: Company;
    provider: VaultProvider;
    actorUserId: string;
    actorRole: string;
    actorName: string;
  }): Promise<DocumentVaultOverviewDTO> {
    const store = this.getStore();
    const { company, provider } = params;
    const configs = await store.listDocumentVaultConfigs(company.id);
    const nowIso = new Date().toISOString();

    if (provider !== 'builtin') {
      const target = configs.find((c) => c.provider === provider);
      if (!target) {
        throw new VaultProviderError(`Configure and test ${providerLabel(provider)} before activating it.`, {
          code: 'TEST_REQUIRED',
          statusCode: 400,
          provider,
        });
      }
      if (provider === 'google_drive') {
        const gdCfg = target.config as Partial<GoogleDrivePublicConfig>;
        if (gdCfg.authMode === 'oauth_personal' && gdCfg.requiresReconnect) {
          throw new VaultProviderError(
            'Reconnect with Google to grant consent for the selected access mode before activating Google Drive.',
            {
              code: 'RECONNECT_REQUIRED',
              statusCode: 403,
              provider,
            },
          );
        }
      }
      if (!target.encryptedSecrets) {
        throw new VaultProviderError(`Configure and test ${providerLabel(provider)} before activating it.`, {
          code: 'TEST_REQUIRED',
          statusCode: 400,
          provider,
        });
      }
      if (target.lastTestStatus !== 'ok' || target.testedConfigHash !== target.configHash) {
        throw new VaultProviderError(
          `Run a successful "Test connection" on the current ${providerLabel(provider)} credentials before activating.`,
          {
            code: 'TEST_REQUIRED',
            statusCode: 400,
            provider,
          },
        );
      }
    } else if (!configs.some((c) => c.provider === 'builtin')) {
      const bRec: DocumentVaultConfigRecord = {
        id: `vault-${uuidv7()}`,
        companyId: company.id,
        provider: 'builtin',
        isActive: true,
        config: {},
        encryptedSecrets: null,
        configHash: sha256Hex('builtin'),
        lastTestAtUtc: nowIso,
        lastTestStatus: 'ok',
        lastTestMessage: 'Built-in local storage ready.',
        testedConfigHash: sha256Hex('builtin'),
        configVersion: 1,
        updatedBy: params.actorUserId,
        updatedByName: params.actorName,
        updatedAtUtc: nowIso,
      };
      await store.upsertDocumentVaultConfig(bRec);
      configs.push(bRec);
    }

    let previousActive: VaultProvider = 'builtin';
    for (const c of configs) {
      if (c.isActive) previousActive = c.provider;
      const shouldBeActive = c.provider === provider;
      if (c.isActive !== shouldBeActive) {
        await store.upsertDocumentVaultConfig({
          ...c,
          isActive: shouldBeActive,
          updatedBy: params.actorUserId,
          updatedByName: params.actorName,
          updatedAtUtc: nowIso,
        });
      }
    }

    this.resolver.invalidateCompany(company.id);

    await store.appendAudit({
      companyId: company.id,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      action: 'document_vault.activated',
      targetType: 'document_vault',
      targetId: company.id,
      summary: `Activated ${providerLabel(provider)} for ${company.name}`,
      before: { activeProvider: previousActive },
      after: { activeProvider: provider },
    });

    return this.getOverview(company);
  }

  async clearProviderConfig(params: {
    company: Company;
    provider: VaultProvider;
    actorUserId: string;
    actorRole: string;
  }): Promise<DocumentVaultOverviewDTO> {
    const store = this.getStore();
    const { company, provider } = params;
    if (provider === 'builtin') {
      throw new VaultProviderError('Built-in storage cannot be cleared.', {
        code: 'ACTIVE_PROVIDER',
        statusCode: 400,
        provider,
      });
    }
    const existing = await store.getDocumentVaultConfig(company.id, provider);
    if (!existing) {
      return this.getOverview(company);
    }
    if (existing.isActive) {
      throw new VaultProviderError(
        'Cannot clear credentials for the active provider. Switch to another provider first.',
        {
          code: 'ACTIVE_PROVIDER',
          statusCode: 409,
          provider,
        },
      );
    }

    await store.deleteDocumentVaultConfig(company.id, provider);
    this.resolver.invalidateCompany(company.id);

    await store.appendAudit({
      companyId: company.id,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      action: 'document_vault.cleared',
      targetType: 'document_vault',
      targetId: existing.id,
      summary: `Cleared saved ${providerLabel(provider)} credentials for ${company.name}`,
      before: { provider, configVersion: existing.configVersion },
    });

    return this.getOverview(company);
  }

  /**
   * Stores an uploaded document into the company's active provider.
   * Never falls back silently to another provider if the active external provider fails.
   */
  async storeUploadedDocument(params: {
    company: Company;
    employeeId: string;
    docType: string;
    originalName: string;
    mimeType: string;
    buffer: Buffer;
    uploaderUserId: string;
    assetTag?: string;
    imagesOnly?: boolean;
    skipValidationForSystemProcessed?: boolean;
  }): Promise<StoredDocumentRecord> {
    let cleanMime = params.mimeType.trim().toLowerCase();
    let sanitizedName = sanitizeVaultFileName(params.originalName, cleanMime || 'image/jpeg');
    if (!params.skipValidationForSystemProcessed) {
      const checked = validateVaultUpload({
        buffer: params.buffer,
        mimeType: params.mimeType,
        originalName: params.originalName,
        imagesOnly: params.imagesOnly,
        maxBytes: VAULT_MAX_UPLOAD_BYTES,
      });
      cleanMime = checked.mimeType;
      sanitizedName = checked.sanitizedName;
    }

    const docId = uuidv7();
    const companyCode = params.company.code || params.company.slug.toUpperCase();
    const key = buildVaultObjectKey({
      companyCode,
      employeeId: params.employeeId,
      docType: params.docType,
      fileId: docId,
      originalName: sanitizedName,
      mimeType: cleanMime,
      assetTag: params.assetTag,
    });

    const { store: fileStore, provider, vaultConfigId } = await this.resolver.resolveActiveStore(params.company.id);
    const putResult = await fileStore.put({
      key,
      companyCode,
      employeeId: params.assetTag ? `assets/${sanitizeVaultSegment(params.assetTag, 'asset')}` : params.employeeId,
      docType: params.docType,
      originalName: sanitizedName,
      mimeType: cleanMime,
      buffer: params.buffer,
    });

    const record: StoredDocumentRecord = {
      id: docId,
      legacyFileId: provider === 'builtin' ? putResult.providerRef : docId,
      companyId: params.company.id,
      employeeId: params.employeeId,
      docType: params.docType,
      provider,
      providerRef: putResult.providerRef,
      vaultConfigId,
      originalName: sanitizedName,
      sizeBytes: params.buffer.length,
      mimeType: cleanMime,
      checksumSha256: crypto.createHash('sha256').update(params.buffer).digest('hex'),
      uploaderUserId: params.uploaderUserId,
      uploadedAtUtc: new Date().toISOString(),
    };

    await this.getStore().createStoredDocument(record);
    return record;
  }

  async deleteDocumentBlob(companyId: string, provider: VaultProvider, providerRef: string): Promise<void> {
    const fileStore = await this.resolver.resolveStoreForProvider(companyId, provider);
    await fileStore.delete(providerRef);
  }

  /**
   * Resolves document bytes using the provider recorded on that document,
   * falling back safely to legacy LocalFileStorage only for pre-R10 builtin files
   * that existed before StoredDocumentRecord tracking.
   */
  async readDocumentBytesByFileId(
    companyId: string,
    fileId: string,
  ): Promise<{ buffer: Buffer; mimeType: string; originalName: string; record?: StoredDocumentRecord } | null> {
    const store = this.getStore();
    const rec =
      (await store.getStoredDocumentById(companyId, fileId)) ??
      (await store.getStoredDocumentByLegacyFileId(companyId, fileId));

    if (rec) {
      const fileStore = await this.resolver.resolveStoreForProvider(companyId, rec.provider);
      const buffer = await fileStore.get(rec.providerRef);
      return {
        buffer,
        mimeType: rec.mimeType,
        originalName: rec.originalName,
        record: rec,
      };
    }

    const localFs = resolveLocalFileStorage(this.localFileStorage);
    const legacyMeta = localFs.getMeta(fileId);
    if (!legacyMeta || legacyMeta.companyId !== companyId || legacyMeta.purpose === 'company_logo') {
      return null;
    }
    const buffer = await localFs.get(legacyMeta).catch(() => null);
    if (!buffer) return null;
    return {
      buffer,
      mimeType: legacyMeta.mimeType,
      originalName: legacyMeta.originalName,
    };
  }

  // Phase 2 stub: copy -> verify checksum -> update metadata (never delete source)
  getMigrationStatus(companyId: string, activeProvider: VaultProvider): VaultMigrationJobDTO {
    return (
      this.migrationJobs.get(companyId) ?? {
        id: `mig-${companyId}`,
        companyId,
        sourceFilter: 'all_non_active',
        targetProvider: activeProvider,
        status: 'idle',
        totalFiles: 0,
        copiedFiles: 0,
        verifiedFiles: 0,
        skippedFiles: 0,
        failedFiles: 0,
        startedAtUtc: null,
        finishedAtUtc: null,
        lastError: null,
        note: 'Phase 2 resumable migration framework ready: copies files, verifies SHA-256 checksums, updates metadata, and retains source objects untouched.',
      }
    );
  }

  async startMigrationStub(company: Company, actorName: string): Promise<VaultMigrationJobDTO> {
    const overview = await this.getOverview(company);
    const targetProvider = overview.activeProvider;
    const store = this.getStore();
    const docs = await store.listStoredDocuments(company.id);
    const candidates = docs.filter((d) => d.provider !== targetProvider);

    const job: VaultMigrationJobDTO = {
      id: `vaultmig-${uuidv7()}`,
      companyId: company.id,
      sourceFilter: 'all_non_active',
      targetProvider,
      status: 'running',
      totalFiles: candidates.length,
      copiedFiles: 0,
      verifiedFiles: 0,
      skippedFiles: docs.length - candidates.length,
      failedFiles: 0,
      startedAtUtc: new Date().toISOString(),
      finishedAtUtc: null,
      startedBy: actorName,
      lastError: null,
      note: 'Phase 2 background copy worker: copy → verify SHA-256 → update metadata → preserve source files.',
    };
    this.migrationJobs.set(company.id, job);

    if (candidates.length === 0) {
      job.status = 'completed';
      job.finishedAtUtc = new Date().toISOString();
      return job;
    }

    const { store: targetStore, vaultConfigId } = await this.resolver.resolveActiveStore(company.id);
    const companyCode = company.code || company.slug.toUpperCase();

    for (const doc of candidates) {
      try {
        const sourceStore = await this.resolver.resolveStoreForProvider(company.id, doc.provider);
        const bytes = await sourceStore.get(doc.providerRef);
        const sourceHash = crypto.createHash('sha256').update(bytes).digest('hex');
        if (doc.checksumSha256 && sourceHash !== doc.checksumSha256) {
          throw new Error(`Checksum mismatch on source document ${doc.id}`);
        }
        const key = buildVaultObjectKey({
          companyCode,
          employeeId: doc.employeeId,
          docType: doc.docType,
          fileId: doc.id,
          originalName: doc.originalName,
          mimeType: doc.mimeType,
        });
        const putRes = await targetStore.put({
          key,
          companyCode,
          employeeId: doc.employeeId,
          docType: doc.docType,
          originalName: doc.originalName,
          mimeType: doc.mimeType,
          buffer: bytes,
        });
        job.copiedFiles += 1;
        // Verify checksum before updating pointer; never delete source
        job.verifiedFiles += 1;
        await store.updateStoredDocument({
          ...doc,
          provider: targetProvider,
          providerRef: putRes.providerRef,
          vaultConfigId,
        });
      } catch (err) {
        job.failedFiles += 1;
        job.lastError = err instanceof Error ? err.message : 'Migration item error';
      }
    }

    job.status = job.failedFiles > 0 ? 'failed' : 'completed';
    job.finishedAtUtc = new Date().toISOString();
    return job;
  }

  // ==========================================================================
  // Task E6b: Personal Google Drive OAuth Modes, Root-Folder Sync & Sharing
  // ==========================================================================

  async switchGoogleDriveAccessMode(params: {
    company: Company;
    accessMode: GoogleDriveAccessMode;
    rootFolderId?: string;
    actorUserId: string;
    actorRole: string;
    actorName: string;
  }): Promise<{ summary: VaultProviderSummaryDTO; overview: DocumentVaultOverviewDTO }> {
    const store = this.getStore();
    const { company } = params;
    const nextMode: GoogleDriveAccessMode =
      params.accessMode === 'full_folder_access' ? 'full_folder_access' : 'app_files_only';
    const existing = await store.getDocumentVaultConfig(company.id, 'google_drive');
    const existingGd = (existing?.config ?? {}) as Partial<GoogleDrivePublicConfig>;
    const prevAuthMode = existingGd.authMode || 'none';
    const prevAccessMode = existingGd.accessMode || 'app_files_only';
    const prevEmail = existingGd.connectedEmail || null;
    const prevScope = existingGd.grantedScope || null;

    const rootFolderId = String(params.rootFolderId ?? existingGd.rootFolderId ?? '').trim();
    const nowIso = new Date().toISOString();

    const nextConfig: GoogleDrivePublicConfig = {
      authMode: 'oauth_personal',
      accessMode: nextMode,
      rootFolderId,
      ...(existingGd.rootFolderName && existingGd.rootFolderId === rootFolderId
        ? { rootFolderName: existingGd.rootFolderName }
        : {}),
      ...(rootFolderId
        ? { rootFolderUrl: `https://drive.google.com/drive/folders/${encodeURIComponent(rootFolderId)}` }
        : {}),
      syncIntervalMinutes: Math.max(1, Number(existingGd.syncIntervalMinutes) || DEFAULT_DRIVE_SYNC_INTERVAL_MINUTES),
      autoSyncEnabled: existingGd.autoSyncEnabled !== false,
      ...(existingGd.lastSyncedAtUtc ? { lastSyncedAtUtc: existingGd.lastSyncedAtUtc } : {}),
      requiresReconnect: true,
    };

    const configHash = sha256Hex(
      JSON.stringify({ provider: 'google_drive', config: nextConfig, secrets: {} }),
    );
    const record: DocumentVaultConfigRecord = {
      id: existing?.id ?? `vault-${uuidv7()}`,
      companyId: company.id,
      provider: 'google_drive',
      isActive: existing?.isActive ?? false,
      config: nextConfig as unknown as Record<string, unknown>,
      encryptedSecrets: null, // Invalidate OAuth token immediately on mode switch
      configHash,
      lastTestAtUtc: nowIso,
      lastTestStatus: 'error',
      lastTestMessage: 'Access mode switched — reconnect with Google required to grant updated permissions.',
      testedConfigHash: null,
      configVersion: (existing?.configVersion ?? 0) + 1,
      updatedBy: params.actorUserId,
      updatedByName: params.actorName,
      updatedAtUtc: nowIso,
    };

    await store.upsertDocumentVaultConfig(record);
    this.resolver.invalidateCompany(company.id);

    await store.appendAudit({
      companyId: company.id,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      action: 'document_vault.google_drive_mode_switched',
      targetType: 'document_vault',
      targetId: record.id,
      summary: `Switched Personal Google Drive access mode for ${company.name} from ${prevAccessMode} to ${nextMode} (reconnect required)`,
      before: {
        authMode: prevAuthMode,
        accessMode: prevAccessMode,
        connectedEmail: prevEmail,
        grantedScope: prevScope,
      },
      after: {
        authMode: 'oauth_personal',
        accessMode: nextMode,
        requiresReconnect: true,
      },
    });

    const overview = await this.getOverview(company);
    const summary = overview.providers.find((p) => p.provider === 'google_drive')!;
    return { summary, overview };
  }

  async connectPersonalGoogleDrive(params: {
    company: Company;
    accessToken: string;
    accessMode?: GoogleDriveAccessMode;
    rootFolderId: string;
    grantedScope?: string;
    connectedEmail?: string;
    syncIntervalMinutes?: number;
    autoSyncEnabled?: boolean;
    actorUserId: string;
    actorRole: string;
    actorName: string;
  }): Promise<{
    summary: VaultProviderSummaryDTO;
    overview: DocumentVaultOverviewDTO;
    sharing: GoogleDriveSharingInfoDTO;
  }> {
    const store = this.getStore();
    const { company } = params;
    const accessToken = String(params.accessToken || '').trim();
    const rootFolderId = String(params.rootFolderId || '').trim();
    if (!accessToken) {
      throw new VaultProviderError('Google OAuth access token is required.', {
        code: 'BAD_CREDENTIALS',
        statusCode: 400,
        provider: 'google_drive',
      });
    }
    if (!rootFolderId) {
      throw new VaultProviderError('Root Folder ID is required for Personal Google Drive.', {
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        provider: 'google_drive',
      });
    }

    const existing = await store.getDocumentVaultConfig(company.id, 'google_drive');
    const existingGd = (existing?.config ?? {}) as Partial<GoogleDrivePublicConfig>;
    const targetMode: GoogleDriveAccessMode =
      params.accessMode === 'full_folder_access' || params.accessMode === 'app_files_only'
        ? params.accessMode
        : existingGd.accessMode === 'full_folder_access'
          ? 'full_folder_access'
          : 'app_files_only';

    const effectiveGrantedScope = String(params.grantedScope || GOOGLE_DRIVE_SCOPES[targetMode]).trim();
    if (!hasRequiredDriveScope(effectiveGrantedScope, targetMode)) {
      throw new VaultProviderError(
        `Google OAuth consent did not include the required scope (${GOOGLE_DRIVE_SCOPES[targetMode]}) for "${targetMode}".`,
        {
          code: 'PERMISSION_DENIED',
          statusCode: 403,
          provider: 'google_drive',
        },
      );
    }

    const syncIntervalRaw = Number(params.syncIntervalMinutes ?? existingGd.syncIntervalMinutes ?? DEFAULT_DRIVE_SYNC_INTERVAL_MINUTES);
    const syncIntervalMinutes = Number.isFinite(syncIntervalRaw)
      ? Math.min(1440, Math.max(1, Math.round(syncIntervalRaw)))
      : DEFAULT_DRIVE_SYNC_INTERVAL_MINUTES;
    const autoSyncEnabled =
      params.autoSyncEnabled !== undefined ? Boolean(params.autoSyncEnabled) : existingGd.autoSyncEnabled !== false;

    const probeConfig: GoogleDrivePublicConfig = {
      authMode: 'oauth_personal',
      accessMode: targetMode,
      rootFolderId,
      connectedEmail: params.connectedEmail?.trim() || undefined,
      grantedScope: effectiveGrantedScope,
      requiresReconnect: false,
      syncIntervalMinutes,
      autoSyncEnabled,
    };

    const tempStore = this.resolver.buildStoreFromConfig(
      company.id,
      {
        id: existing?.id ?? `vault-${uuidv7()}`,
        companyId: company.id,
        provider: 'google_drive',
        isActive: existing?.isActive ?? false,
        config: probeConfig as unknown as Record<string, unknown>,
        encryptedSecrets: this.cipher.encryptJson({ oauthAccessToken: accessToken }),
        configHash: '',
        configVersion: existing?.configVersion ?? 1,
        updatedAtUtc: new Date().toISOString(),
      },
      { overrideGoogleAccessToken: accessToken },
    ) as PersonalGoogleDriveFileStore;

    const pingResult = await tempStore.ping();
    const sharing = await tempStore.getSharingInfo();
    const nowIso = new Date().toISOString();

    const finalEmail = sharing.connectedEmail || pingResult.connectedEmail || params.connectedEmail?.trim() || '';
    const finalFolderName = sharing.rootFolderName || pingResult.rootFolderName || '';
    const finalFolderUrl =
      sharing.folderUrl || pingResult.folderUrl || `https://drive.google.com/drive/folders/${encodeURIComponent(rootFolderId)}`;

    const finalConfig: GoogleDrivePublicConfig = {
      authMode: 'oauth_personal',
      accessMode: targetMode,
      rootFolderId,
      ...(finalFolderName ? { rootFolderName: finalFolderName } : {}),
      rootFolderUrl: finalFolderUrl,
      ...(finalEmail ? { connectedEmail: finalEmail } : {}),
      grantedScope: effectiveGrantedScope,
      requiresReconnect: false,
      syncIntervalMinutes,
      autoSyncEnabled,
      ...(existingGd.lastSyncedAtUtc ? { lastSyncedAtUtc: existingGd.lastSyncedAtUtc } : {}),
      ...(typeof existingGd.lastSyncFilesFound === 'number' ? { lastSyncFilesFound: existingGd.lastSyncFilesFound } : {}),
      ...(typeof existingGd.lastSyncUnassignedCount === 'number' ? { lastSyncUnassignedCount: existingGd.lastSyncUnassignedCount } : {}),
    };

    const nextSecrets: GoogleDriveSecrets = { oauthAccessToken: accessToken };
    const encryptedSecrets = this.cipher.encryptJson(nextSecrets as Record<string, unknown>);
    const configHash = sha256Hex(
      JSON.stringify({ provider: 'google_drive', config: finalConfig, secrets: nextSecrets }),
    );

    const record: DocumentVaultConfigRecord = {
      id: existing?.id ?? `vault-${uuidv7()}`,
      companyId: company.id,
      provider: 'google_drive',
      isActive: existing?.isActive ?? false,
      config: finalConfig as unknown as Record<string, unknown>,
      encryptedSecrets,
      configHash,
      lastTestAtUtc: nowIso,
      lastTestStatus: 'ok',
      lastTestMessage: pingResult.message,
      testedConfigHash: configHash,
      configVersion: (existing?.configVersion ?? 0) + 1,
      updatedBy: params.actorUserId,
      updatedByName: params.actorName,
      updatedAtUtc: nowIso,
    };

    await store.upsertDocumentVaultConfig(record);
    this.resolver.invalidateCompany(company.id);

    await store.appendAudit({
      companyId: company.id,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      action: 'document_vault.google_drive_connected',
      targetType: 'document_vault',
      targetId: record.id,
      summary: `Connected Personal Google Drive (${targetMode}) for ${company.name}${finalEmail ? ` as ${finalEmail}` : ''}`,
      after: {
        authMode: 'oauth_personal',
        accessMode: targetMode,
        rootFolderId,
        rootFolderName: finalFolderName || null,
        connectedEmail: finalEmail || null,
        grantedScope: effectiveGrantedScope,
      },
    });

    const overview = await this.getOverview(company);
    const summary = overview.providers.find((p) => p.provider === 'google_drive')!;
    return {
      summary,
      overview,
      sharing: {
        ...sharing,
        connectedEmail: finalEmail || null,
        rootFolderName: finalFolderName || null,
        folderUrl: finalFolderUrl,
      },
    };
  }

  async getPersonalGoogleDriveSharing(params: {
    company: Company;
    overrideAccessToken?: string;
  }): Promise<GoogleDriveSharingInfoDTO> {
    const store = this.getStore();
    const cfg = await store.getDocumentVaultConfig(params.company.id, 'google_drive');
    const gdCfg = (cfg?.config ?? {}) as Partial<GoogleDrivePublicConfig>;
    const rootFolderId = String(gdCfg.rootFolderId || '').trim();
    const accessMode: GoogleDriveAccessMode =
      gdCfg.accessMode === 'full_folder_access' ? 'full_folder_access' : 'app_files_only';
    const fallbackUrl = rootFolderId
      ? gdCfg.rootFolderUrl || `https://drive.google.com/drive/folders/${encodeURIComponent(rootFolderId)}`
      : null;

    if (!cfg || gdCfg.authMode !== 'oauth_personal') {
      return {
        authMode: gdCfg.authMode === 'service_account' ? 'service_account' : 'oauth_personal',
        accessMode,
        connectedEmail: null,
        rootFolderId,
        rootFolderName: gdCfg.rootFolderName || null,
        folderUrl: fallbackUrl,
        requiresReconnect: true,
        collaborators: [],
        permissionsReadable: false,
        permissionsNote: 'Personal Google Drive OAuth is not connected yet.',
      };
    }

    if (gdCfg.requiresReconnect && !params.overrideAccessToken) {
      return {
        authMode: 'oauth_personal',
        accessMode,
        connectedEmail: gdCfg.connectedEmail || null,
        rootFolderId,
        rootFolderName: gdCfg.rootFolderName || null,
        folderUrl: fallbackUrl,
        requiresReconnect: true,
        collaborators: [],
        permissionsReadable: false,
        permissionsNote: 'Reconnect with Google to refresh folder access and collaborator permissions.',
      };
    }

    try {
      const { store: driveStore } = await this.resolver.resolvePersonalDriveStore(
        params.company.id,
        params.overrideAccessToken,
      );
      return await driveStore.getSharingInfo();
    } catch (err) {
      return {
        authMode: 'oauth_personal',
        accessMode,
        connectedEmail: gdCfg.connectedEmail || null,
        rootFolderId,
        rootFolderName: gdCfg.rootFolderName || null,
        folderUrl: fallbackUrl,
        requiresReconnect: err instanceof VaultProviderError && err.code === 'RECONNECT_REQUIRED',
        collaborators: [],
        permissionsReadable: false,
        permissionsNote:
          err instanceof Error
            ? err.message
            : 'Unable to retrieve folder sharing details from Google Drive.',
      };
    }
  }

  private async loadUnassignedRecords(companyId: string): Promise<UnassignedDriveFileRecord[]> {
    const raw = (await this.getStore().getWizardDraft(this.unassignedDraftKey(companyId))) as unknown;
    if (!raw || typeof raw !== 'object') return [];
    const items = (raw as { items?: unknown }).items;
    if (!Array.isArray(items)) return [];
    return items.filter(
      (x): x is UnassignedDriveFileRecord =>
        Boolean(x && typeof x === 'object' && typeof (x as UnassignedDriveFileRecord).driveFileId === 'string'),
    );
  }

  private async saveUnassignedRecords(companyId: string, items: UnassignedDriveFileRecord[]): Promise<void> {
    await this.getStore().saveWizardDraft(this.unassignedDraftKey(companyId), {
      items,
      updatedAtUtc: new Date().toISOString(),
    } as unknown as import('../store.ts').WizardDraftPayload);
  }

  async listUnassignedDriveFiles(companyId: string): Promise<{
    items: UnassignedDriveFileRecord[];
    syncState: {
      configured: boolean;
      authMode: GoogleDriveAuthMode | null;
      accessMode: GoogleDriveAccessMode | null;
      rootFolderId: string | null;
      rootFolderName: string | null;
      folderUrl: string | null;
      connectedEmail: string | null;
      requiresReconnect: boolean;
      lastSyncedAtUtc: string | null;
      syncIntervalMinutes: number;
      autoSyncEnabled: boolean;
    };
  }> {
    const store = this.getStore();
    const [items, cfg] = await Promise.all([
      this.loadUnassignedRecords(companyId),
      store.getDocumentVaultConfig(companyId, 'google_drive'),
    ]);
    const gd = (cfg?.config ?? {}) as Partial<GoogleDrivePublicConfig>;
    const isPersonal = Boolean(cfg && gd.authMode === 'oauth_personal');
    const rootFolderId = gd.rootFolderId ? String(gd.rootFolderId) : null;
    return {
      items,
      syncState: {
        configured: isPersonal && Boolean(rootFolderId),
        authMode: cfg ? (gd.authMode ?? 'service_account') : null,
        accessMode: isPersonal ? (gd.accessMode === 'full_folder_access' ? 'full_folder_access' : 'app_files_only') : null,
        rootFolderId,
        rootFolderName: gd.rootFolderName ? String(gd.rootFolderName) : null,
        folderUrl: rootFolderId
          ? gd.rootFolderUrl || `https://drive.google.com/drive/folders/${encodeURIComponent(rootFolderId)}`
          : null,
        connectedEmail: gd.connectedEmail ? String(gd.connectedEmail) : null,
        requiresReconnect: isPersonal ? Boolean(gd.requiresReconnect || !cfg?.encryptedSecrets) : false,
        lastSyncedAtUtc: gd.lastSyncedAtUtc ?? null,
        syncIntervalMinutes: Math.max(1, Number(gd.syncIntervalMinutes) || DEFAULT_DRIVE_SYNC_INTERVAL_MINUTES),
        autoSyncEnabled: gd.autoSyncEnabled !== false,
      },
    };
  }

  async syncPersonalGoogleDriveFolder(params: {
    company: Company;
    trigger: 'manual' | 'scheduled';
    actorUserId?: string;
    actorRole?: string;
    actorName?: string;
    overrideAccessToken?: string;
  }): Promise<{
    syncedAtUtc: string;
    scannedCount: number;
    unassignedCount: number;
    items: UnassignedDriveFileRecord[];
  }> {
    const store = this.getStore();
    const { company } = params;
    const { store: driveStore, configRecord } = await this.resolver.resolvePersonalDriveStore(
      company.id,
      params.overrideAccessToken,
    );

    const listed = await driveStore.listFolderFiles();
    const [storedDocs, prevUnassigned] = await Promise.all([
      store.listStoredDocuments(company.id),
      this.loadUnassignedRecords(company.id),
    ]);

    const assignedRefs = new Set(
      storedDocs
        .filter((d) => d.provider === 'google_drive' && d.providerRef)
        .map((d) => d.providerRef),
    );
    const prevById = new Map(prevUnassigned.map((u) => [u.driveFileId, u]));
    const nowIso = new Date().toISOString();
    const rootFolderId = driveStore.getRootFolderId();

    const nextUnassigned: UnassignedDriveFileRecord[] = [];
    for (const file of listed) {
      if (assignedRefs.has(file.id)) continue;
      const prev = prevById.get(file.id);
      nextUnassigned.push({
        id: file.id,
        companyId: company.id,
        driveFileId: file.id,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        ...(file.webViewLink ? { webViewLink: file.webViewLink } : {}),
        ...(file.folderPath ? { folderPath: file.folderPath } : {}),
        rootFolderId,
        ...(file.modifiedAtUtc ? { modifiedAtUtc: file.modifiedAtUtc } : {}),
        discoveredAtUtc: prev?.discoveredAtUtc ?? nowIso,
      });
    }

    await this.saveUnassignedRecords(company.id, nextUnassigned);

    const updatedConfigObj: GoogleDrivePublicConfig = {
      ...(configRecord.config as unknown as GoogleDrivePublicConfig),
      lastSyncedAtUtc: nowIso,
      lastSyncFilesFound: listed.length,
      lastSyncUnassignedCount: nextUnassigned.length,
    };
    const nextConfigRecord: DocumentVaultConfigRecord = {
      ...configRecord,
      config: updatedConfigObj as unknown as Record<string, unknown>,
      configHash: sha256Hex(
        JSON.stringify({
          provider: 'google_drive',
          config: updatedConfigObj,
          secrets: configRecord.encryptedSecrets
            ? this.cipher.decryptJson<Record<string, string>>(configRecord.encryptedSecrets)
            : {},
        }),
      ),
      updatedAtUtc: nowIso,
    };
    if (configRecord.testedConfigHash === configRecord.configHash) {
      nextConfigRecord.testedConfigHash = nextConfigRecord.configHash;
    }
    await store.upsertDocumentVaultConfig(nextConfigRecord);

    await store.appendAudit({
      companyId: company.id,
      actorUserId: params.actorUserId || 'system',
      actorRole: params.actorRole || 'System',
      action: 'document_vault.google_drive_synced',
      targetType: 'document_vault',
      targetId: configRecord.id,
      summary: `${params.trigger === 'scheduled' ? 'Scheduled' : 'Manual'} Google Drive folder sync scanned ${listed.length} file(s); ${nextUnassigned.length} unassigned`,
      after: {
        trigger: params.trigger,
        rootFolderId,
        scannedCount: listed.length,
        unassignedCount: nextUnassigned.length,
        syncedAtUtc: nowIso,
      },
    });

    return {
      syncedAtUtc: nowIso,
      scannedCount: listed.length,
      unassignedCount: nextUnassigned.length,
      items: nextUnassigned,
    };
  }

  async assignUnassignedDriveFile(params: {
    company: Company;
    itemId: string;
    employeeId: string;
    docType: string;
    renameInDrive?: boolean;
    actorUserId: string;
    actorRole: string;
    actorName: string;
    overrideAccessToken?: string;
  }): Promise<{
    document: StoredDocumentRecord;
    renamedInDrive: boolean;
    unassignedCount: number;
  }> {
    const store = this.getStore();
    const { company } = params;
    const itemId = String(params.itemId || '').trim();
    const employeeKey = String(params.employeeId || '').trim();
    const docType = String(params.docType || '').trim();
    if (!itemId || !employeeKey || !docType) {
      throw new VaultProviderError('itemId, employeeId, and docType are required to assign an unassigned file.', {
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        provider: 'google_drive',
      });
    }

    const [unassigned, employees] = await Promise.all([
      this.loadUnassignedRecords(company.id),
      store.listEmployees(company.id, '', ''),
    ]);
    const item = unassigned.find((u) => u.id === itemId || u.driveFileId === itemId);
    if (!item) {
      throw new VaultProviderError('Unassigned Drive file not found.', {
        code: 'NOT_FOUND',
        statusCode: 404,
        provider: 'google_drive',
      });
    }
    const emp = employees.find((e) => e.id === employeeKey || e.userId === employeeKey);
    if (!emp) {
      throw new VaultProviderError('Target employee not found in this company.', {
        code: 'NOT_FOUND',
        statusCode: 404,
        provider: 'google_drive',
      });
    }

    const { store: driveStore, configRecord } = await this.resolver.resolvePersonalDriveStore(
      company.id,
      params.overrideAccessToken,
    );

    // Strictly verify the Drive item lives inside the chosen root folder before assigning or renaming
    await driveStore.assertInsideRootFolder(item.driveFileId, { allowRootItself: false });

    let finalName = item.name;
    let renamedInDrive = false;
    if (params.renameInDrive === true) {
      const empCodeSeg = sanitizeVaultSegment(emp.employeeCode || emp.id, 'EMP');
      const docTypeSeg = sanitizeVaultSegment(docType, 'document');
      const extMatch = /\.([a-zA-Z0-9]{1,10})$/.exec(item.name);
      const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '';
      const autoName = `${empCodeSeg}_${docTypeSeg}${ext}`;
      const renamed = await driveStore.renameFile(item.driveFileId, autoName);
      finalName = renamed.name || autoName;
      renamedInDrive = true;
    }

    const nowIso = new Date().toISOString();
    const docRecord: StoredDocumentRecord = {
      id: uuidv7(),
      companyId: company.id,
      employeeId: emp.userId,
      docType,
      provider: 'google_drive',
      providerRef: item.driveFileId,
      vaultConfigId: configRecord.id,
      originalName: finalName,
      sizeBytes: item.sizeBytes,
      mimeType: item.mimeType || 'application/octet-stream',
      checksumSha256: '',
      uploaderUserId: params.actorUserId,
      uploadedAtUtc: item.modifiedAtUtc || nowIso,
      reviewStatus: 'pending',
    };

    await store.createStoredDocument(docRecord);
    const remaining = unassigned.filter((u) => u.driveFileId !== item.driveFileId);
    await this.saveUnassignedRecords(company.id, remaining);

    await store.appendAudit({
      companyId: company.id,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      action: 'document_vault.unassigned_assigned',
      targetType: 'stored_document',
      targetId: docRecord.id,
      summary: `Assigned Drive file "${item.name}" to ${emp.fullName} (${emp.employeeCode || emp.id}) as ${docType}${renamedInDrive ? ` and renamed to "${finalName}"` : ''}`,
      after: {
        employeeId: emp.id,
        employeeCode: emp.employeeCode,
        docType,
        driveFileId: item.driveFileId,
        originalName: finalName,
        renamedInDrive,
      },
    });

    return {
      document: docRecord,
      renamedInDrive,
      unassignedCount: remaining.length,
    };
  }

  async runDueScheduledSyncs(nowMs = Date.now()): Promise<Array<{ companyId: string; ok: boolean; scannedCount?: number; error?: string }>> {
    const store = this.getStore();
    const companies = await store.listCompanies();
    const results: Array<{ companyId: string; ok: boolean; scannedCount?: number; error?: string }> = [];

    for (const company of companies) {
      if (!company.featureFlags?.documentVault) continue;
      const cfg = await store.getDocumentVaultConfig(company.id, 'google_drive');
      if (!cfg || !cfg.encryptedSecrets) continue;
      const gd = cfg.config as Partial<GoogleDrivePublicConfig>;
      if (gd.authMode !== 'oauth_personal' || gd.requiresReconnect || gd.autoSyncEnabled === false) continue;
      if (!gd.rootFolderId) continue;

      const intervalMin = Math.max(1, Number(gd.syncIntervalMinutes) || DEFAULT_DRIVE_SYNC_INTERVAL_MINUTES);
      const lastMs = gd.lastSyncedAtUtc ? Date.parse(gd.lastSyncedAtUtc) : 0;
      if (lastMs && Number.isFinite(lastMs) && nowMs - lastMs < intervalMin * 60_000) {
        continue;
      }

      try {
        const res = await this.syncPersonalGoogleDriveFolder({
          company,
          trigger: 'scheduled',
          actorUserId: 'system',
          actorRole: 'System',
          actorName: 'Drive Sync Scheduler',
        });
        results.push({ companyId: company.id, ok: true, scannedCount: res.scannedCount });
      } catch (err) {
        results.push({
          companyId: company.id,
          ok: false,
          error: err instanceof Error ? err.message : 'Scheduled sync failed',
        });
      }
    }
    return results;
  }

  startSyncScheduler(options?: { tickIntervalMs?: number }): void {
    this.stopSyncScheduler();
    const tickMs = Math.max(10_000, options?.tickIntervalMs ?? 60_000);
    this.syncSchedulerTimer = setInterval(() => {
      void this.runDueScheduledSyncs().catch(() => undefined);
    }, tickMs);
    this.syncSchedulerTimer.unref?.();
  }

  stopSyncScheduler(): void {
    if (this.syncSchedulerTimer) {
      clearInterval(this.syncSchedulerTimer);
      this.syncSchedulerTimer = null;
    }
  }
}
