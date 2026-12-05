import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { uuidv7 } from '../crypto.ts';
import type { DataStore } from '../store.ts';
import { BASELINE_SCHEMA_VERSION, compareSemver, getCodeVersion } from '../version.ts';
import type { FileStorage, StoredFileMeta } from './onboarding.ts';

const execFileAsync = promisify(execFile);

export interface BackupUploadedFileRecord {
  meta: StoredFileMeta;
  sha256: string;
  sizeBytes: number;
  contentBase64?: string;
}

export interface BackupMetadata {
  id: string;
  createdAtUtc: string;
  createdBy: string;
  reason: 'manual' | 'pre_migration' | 'pre_update' | 'cli' | 'scheduled';
  appVersion: string;
  schemaVersion: string;
  adapter: string;
  databaseName: string;
  companyIdFilter?: string;
  collectionCounts: Record<string, number>;
  uploadedFilesCount: number;
  uploadedFilesSha256List: Array<{ id: string; storageKey: string; companyId: string; sha256: string; sizeBytes: number }>;
  archiveFormat: 'jsonl-gzip-aes256gcm-v1';
  nativeDumpIncluded: boolean;
  nativeDumpFile?: string;
  encryptedBytes: number;
  archiveSha256: string;
  fileName: string;
}

export interface EncryptedBackupEnvelope {
  magic: 'SA-BACKUP-V1';
  cipher: 'aes-256-gcm';
  ivBase64: string;
  authTagBase64: string;
  ciphertextBase64: string;
  payloadSha256: string;
}

export interface BackupStorage {
  put(fileName: string, buffer: Buffer, meta: BackupMetadata): Promise<void>;
  get(backupId: string): Promise<{ meta: BackupMetadata; buffer: Buffer } | null>;
  list(): Promise<BackupMetadata[]>;
  delete(backupId: string): Promise<boolean>;
}

export class LocalBackupStorage implements BackupStorage {
  private readonly dir: string;
  private readonly indexPath: string;
  private records: Map<string, BackupMetadata> = new Map();

  constructor(dir = path.resolve(process.cwd(), '.smart-attendance-backups')) {
    this.dir = path.resolve(dir);
    this.indexPath = path.join(this.dir, 'index.json');
    fs.mkdirSync(this.dir, { recursive: true });
    this.loadIndex();
  }

  private loadIndex(): void {
    try {
      if (!fs.existsSync(this.indexPath)) return;
      const raw = fs.readFileSync(this.indexPath, 'utf8');
      if (!raw.trim()) return;
      const arr = JSON.parse(raw) as BackupMetadata[];
      if (Array.isArray(arr)) {
        for (const m of arr) {
          if (m && typeof m.id === 'string') {
            this.records.set(m.id, m);
          }
        }
      }
    } catch {
      // Ignore corrupt cache index
    }
  }

  private persistIndex(): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = `${this.indexPath}.tmp`;
      const sorted = Array.from(this.records.values()).sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
      fs.writeFileSync(tmp, JSON.stringify(sorted, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.indexPath);
    } catch {
      // Non-fatal in read-only test containers
    }
  }

  getDirectory(): string {
    return this.dir;
  }

  private resolveSafe(fileName: string): string {
    const clean = path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '_');
    const resolved = path.resolve(this.dir, clean);
    if (!resolved.startsWith(this.dir + path.sep)) {
      throw new Error('Invalid backup archive path');
    }
    return resolved;
  }

  async put(fileName: string, buffer: Buffer, meta: BackupMetadata): Promise<void> {
    const target = this.resolveSafe(fileName);
    await fs.promises.writeFile(target, buffer, { mode: 0o600 });
    this.records.set(meta.id, { ...meta, fileName: path.basename(target) });
    this.persistIndex();
  }

  async get(backupId: string): Promise<{ meta: BackupMetadata; buffer: Buffer } | null> {
    const meta = this.records.get(backupId);
    if (!meta) return null;
    const target = this.resolveSafe(meta.fileName);
    if (!fs.existsSync(target)) return null;
    const buffer = await fs.promises.readFile(target);
    return { meta, buffer };
  }

  async list(): Promise<BackupMetadata[]> {
    return Array.from(this.records.values()).sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
  }

  async delete(backupId: string): Promise<boolean> {
    const meta = this.records.get(backupId);
    if (!meta) return false;
    const target = this.resolveSafe(meta.fileName);
    await fs.promises.unlink(target).catch(() => undefined);
    this.records.delete(backupId);
    this.persistIndex();
    return true;
  }
}

export function deriveBackupAesKey(rawKey?: string): Buffer {
  const source = (rawKey || process.env.BACKUP_ENCRYPTION_KEY || '').trim();
  if (!source) {
    throw new Error('BACKUP_ENCRYPTION_KEY is required to encrypt or decrypt backups');
  }
  return crypto.createHash('sha256').update(`backup-aes256gcm:${source}`, 'utf8').digest();
}

export function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export interface DecodedBackupArchive {
  header: {
    id: string;
    createdAtUtc: string;
    createdBy: string;
    reason: BackupMetadata['reason'];
    appVersion: string;
    schemaVersion: string;
    adapter: string;
    databaseName: string;
    companyIdFilter?: string;
    collectionCounts: Record<string, number>;
    uploadedFilesCount: number;
    uploadedFilesSha256List: Array<{ id: string; storageKey: string; companyId: string; sha256: string; sizeBytes: number }>;
  };
  collections: Record<string, Record<string, unknown>[]>;
  uploadedFiles: BackupUploadedFileRecord[];
}

export interface RestoreValidationReport {
  valid: boolean;
  dryRun: boolean;
  backupId?: string;
  archiveAppVersion: string;
  archiveSchemaVersion: string;
  currentCodeVersion: string;
  companyIdFilter?: string;
  collectionCounts: Record<string, number>;
  actualRecordCounts: Record<string, number>;
  uploadedFilesCount: number;
  checksumVerified: boolean;
  restoredCollections?: Record<string, number>;
  restoredFilesCount?: number;
  warnings: string[];
  errors: string[];
}

export class BackupManager {
  private readonly getStore: () => DataStore;
  private readonly storage: BackupStorage;
  private readonly fileStorage?: FileStorage;
  private readonly encryptionKey?: string;
  private readonly retentionKeepCount: number;

  constructor(options: {
    getStore: () => DataStore;
    storage?: BackupStorage;
    fileStorage?: FileStorage;
    encryptionKey?: string;
    retentionKeepCount?: number;
  }) {
    this.getStore = options.getStore;
    this.storage = options.storage ?? new LocalBackupStorage();
    this.fileStorage = options.fileStorage;
    this.encryptionKey = options.encryptionKey;
    this.retentionKeepCount = Math.max(1, options.retentionKeepCount ?? Number(process.env.BACKUP_RETENTION_COUNT || 15));
  }

  getStorage(): BackupStorage {
    return this.storage;
  }

  async listBackups(): Promise<BackupMetadata[]> {
    return this.storage.list();
  }

  async pruneOldBackups(keepCount = this.retentionKeepCount): Promise<string[]> {
    const all = await this.storage.list();
    if (all.length <= keepCount) return [];
    const removed: string[] = [];
    for (const old of all.slice(keepCount)) {
      if (await this.storage.delete(old.id)) {
        removed.push(old.id);
      }
    }
    return removed;
  }

  async estimateBackupSizeBytes(): Promise<number> {
    const store = this.getStore();
    const counts = await store.countCollections();
    const totalDocs = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const files = this.fileStorage?.listAll ? this.fileStorage.listAll() : [];
    const fileBytes = files.reduce((sum, f) => sum + (f.sizeBytes || 0), 0);
    return Math.max(4096, totalDocs * 512 + fileBytes);
  }

  async createBackup(params: {
    createdBy: string;
    reason?: BackupMetadata['reason'];
    companyIdFilter?: string;
    includeFileContents?: boolean;
    auditCompanyId?: string;
  }): Promise<BackupMetadata> {
    const store = this.getStore();
    const id = uuidv7();
    const createdAtUtc = new Date().toISOString();
    const reason = params.reason ?? 'manual';
    const appVersion = getCodeVersion();
    const schemaState = await store.getSystemSchemaState();
    const schemaVersion = schemaState?.schemaVersion || BASELINE_SCHEMA_VERSION;
    const collections = await store.exportAllCollections(params.companyIdFilter);

    const collectionCounts: Record<string, number> = {};
    for (const [col, rows] of Object.entries(collections)) {
      collectionCounts[col] = rows.length;
    }

    const allFiles = this.fileStorage?.listAll ? this.fileStorage.listAll() : [];
    const filteredFiles = params.companyIdFilter
      ? allFiles.filter((f) => f.companyId === params.companyIdFilter)
      : allFiles;
    const uploadedFiles: BackupUploadedFileRecord[] = [];
    const uploadedFilesSha256List: BackupMetadata['uploadedFilesSha256List'] = [];

    for (const meta of filteredFiles) {
      let buf: Buffer = Buffer.alloc(0);
      try {
        if (this.fileStorage) {
          buf = Buffer.from(await this.fileStorage.get(meta));
        }
      } catch {
        buf = Buffer.alloc(0);
      }
      const sha = sha256Buffer(buf);
      uploadedFilesSha256List.push({
        id: meta.id,
        storageKey: meta.storageKey,
        companyId: meta.companyId,
        sha256: sha,
        sizeBytes: buf.length,
      });
      uploadedFiles.push({
        meta,
        sha256: sha,
        sizeBytes: buf.length,
        ...(params.includeFileContents !== false && buf.length > 0 ? { contentBase64: buf.toString('base64') } : {}),
      });
    }

    const header = {
      id,
      createdAtUtc,
      createdBy: params.createdBy,
      reason,
      appVersion,
      schemaVersion,
      adapter: store.adapterName,
      databaseName: store.databaseName,
      ...(params.companyIdFilter ? { companyIdFilter: params.companyIdFilter } : {}),
      collectionCounts,
      uploadedFilesCount: uploadedFiles.length,
      uploadedFilesSha256List,
    };

    const lines: string[] = [JSON.stringify({ type: 'header', data: header })];
    for (const [col, rows] of Object.entries(collections)) {
      for (const row of rows) {
        lines.push(JSON.stringify({ type: 'record', collection: col, data: row }));
      }
    }
    for (const f of uploadedFiles) {
      lines.push(JSON.stringify({ type: 'file', data: f }));
    }

    const jsonlBuffer = Buffer.from(lines.join('\n') + '\n', 'utf8');
    const gzBuffer = zlib.gzipSync(jsonlBuffer);
    const key = deriveBackupAesKey(this.encryptionKey);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(gzBuffer), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const payloadSha256 = sha256Buffer(gzBuffer);

    const envelope: EncryptedBackupEnvelope = {
      magic: 'SA-BACKUP-V1',
      cipher: 'aes-256-gcm',
      ivBase64: iv.toString('base64'),
      authTagBase64: authTag.toString('base64'),
      ciphertextBase64: ciphertext.toString('base64'),
      payloadSha256,
    };
    const envelopeBuffer = Buffer.from(JSON.stringify(envelope), 'utf8');
    const archiveSha256 = sha256Buffer(envelopeBuffer);
    const stamp = createdAtUtc.replace(/[:.]/g, '-');
    const scopeTag = params.companyIdFilter ? `company-${params.companyIdFilter.slice(0, 8)}` : 'full';
    const fileName = `backup-${stamp}-${scopeTag}-${id.slice(0, 8)}.jsonl.gz.enc`;

    // Optional second native mongodump archive if mongodump is installed & adapter=mongo
    let nativeDumpIncluded = false;
    let nativeDumpFile: string | undefined;
    if (store.adapterName === 'mongo' && process.env.MONGO_URI && !params.companyIdFilter) {
      try {
        await execFileAsync('which', ['mongodump']);
        const localDir = this.storage instanceof LocalBackupStorage ? this.storage.getDirectory() : undefined;
        if (localDir) {
          const dumpName = `mongodump-${stamp}-${id.slice(0, 8)}.archive.gz`;
          const dumpPath = path.join(localDir, dumpName);
          await execFileAsync('mongodump', [
            `--uri=${process.env.MONGO_URI}`,
            `--db=${store.databaseName}`,
            `--archive=${dumpPath}`,
            '--gzip',
          ]);
          nativeDumpIncluded = true;
          nativeDumpFile = dumpName;
        }
      } catch {
        // mongodump optional when not installed in container
      }
    }

    const meta: BackupMetadata = {
      id,
      createdAtUtc,
      createdBy: params.createdBy,
      reason,
      appVersion,
      schemaVersion,
      adapter: store.adapterName,
      databaseName: store.databaseName,
      ...(params.companyIdFilter ? { companyIdFilter: params.companyIdFilter } : {}),
      collectionCounts,
      uploadedFilesCount: uploadedFiles.length,
      uploadedFilesSha256List,
      archiveFormat: 'jsonl-gzip-aes256gcm-v1',
      nativeDumpIncluded,
      ...(nativeDumpFile ? { nativeDumpFile } : {}),
      encryptedBytes: envelopeBuffer.length,
      archiveSha256,
      fileName,
    };

    await this.storage.put(fileName, envelopeBuffer, meta);
    await this.pruneOldBackups();

    const auditCid = params.auditCompanyId || params.companyIdFilter || 'system';
    try {
      await store.appendAudit({
        companyId: auditCid,
        actorUserId: params.createdBy,
        actorRole: 'SuperAdmin',
        action: 'system.backup_created',
        targetType: 'backup',
        targetId: meta.id,
        summary: `Created encrypted ${params.companyIdFilter ? 'single-company' : 'full'} backup (${reason})`,
        after: {
          backupId: meta.id,
          schemaVersion: meta.schemaVersion,
          appVersion: meta.appVersion,
          collectionCounts: meta.collectionCounts,
          uploadedFilesCount: meta.uploadedFilesCount,
          archiveSha256: meta.archiveSha256,
        },
      });
    } catch {
      // Audit optional if store empty
    }

    return meta;
  }

  decryptArchive(envelopeBuffer: Buffer, expectedArchiveSha256?: string): DecodedBackupArchive {
    if (expectedArchiveSha256) {
      const actualOuter = sha256Buffer(envelopeBuffer);
      if (actualOuter !== expectedArchiveSha256) {
        throw new Error(`Backup outer SHA-256 checksum mismatch (expected=${expectedArchiveSha256}, actual=${actualOuter})`);
      }
    }

    let envelope: EncryptedBackupEnvelope;
    try {
      envelope = JSON.parse(envelopeBuffer.toString('utf8')) as EncryptedBackupEnvelope;
    } catch {
      throw new Error('Backup archive is corrupted or unreadable (invalid envelope JSON)');
    }
    if (envelope.magic !== 'SA-BACKUP-V1' || envelope.cipher !== 'aes-256-gcm') {
      throw new Error('Unsupported or tampered backup archive header');
    }

    const key = deriveBackupAesKey(this.encryptionKey);
    const iv = Buffer.from(envelope.ivBase64, 'base64');
    const authTag = Buffer.from(envelope.authTagBase64, 'base64');
    const ciphertext = Buffer.from(envelope.ciphertextBase64, 'base64');

    let gzBuffer: Buffer;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(authTag);
      gzBuffer = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new Error('Backup decryption or authentication failed (tampered archive or wrong BACKUP_ENCRYPTION_KEY)');
    }

    const actualPayloadSha = sha256Buffer(gzBuffer);
    if (actualPayloadSha !== envelope.payloadSha256) {
      throw new Error('Backup compressed payload SHA-256 checksum mismatch');
    }

    const jsonl = zlib.gunzipSync(gzBuffer).toString('utf8');
    const lines = jsonl.split('\n').filter((l) => l.trim().length > 0);
    let header: DecodedBackupArchive['header'] | null = null;
    const collections: Record<string, Record<string, unknown>[]> = {};
    const uploadedFiles: BackupUploadedFileRecord[] = [];

    for (const line of lines) {
      const parsed = JSON.parse(line) as { type: string; collection?: string; data: unknown };
      if (parsed.type === 'header') {
        header = parsed.data as DecodedBackupArchive['header'];
      } else if (parsed.type === 'record' && parsed.collection) {
        if (!collections[parsed.collection]) collections[parsed.collection] = [];
        collections[parsed.collection].push(parsed.data as Record<string, unknown>);
      } else if (parsed.type === 'file') {
        uploadedFiles.push(parsed.data as BackupUploadedFileRecord);
      }
    }

    if (!header) {
      throw new Error('Backup archive missing header line');
    }
    return { header, collections, uploadedFiles };
  }

  async verifyBackup(backupId: string): Promise<RestoreValidationReport> {
    const item = await this.storage.get(backupId);
    if (!item) {
      throw new Error(`Backup ${backupId} not found`);
    }
    return this.restoreFromBuffer({
      buffer: item.buffer,
      expectedArchiveSha256: item.meta.archiveSha256,
      backupId,
      dryRun: true,
      executedBy: 'system:verify',
    });
  }

  async restoreBackup(params: {
    backupId: string;
    dryRun?: boolean;
    companyIdFilter?: string;
    executedBy: string;
  }): Promise<RestoreValidationReport> {
    const item = await this.storage.get(params.backupId);
    if (!item) {
      throw new Error(`Backup ${params.backupId} not found`);
    }
    return this.restoreFromBuffer({
      buffer: item.buffer,
      expectedArchiveSha256: item.meta.archiveSha256,
      backupId: params.backupId,
      dryRun: params.dryRun ?? true,
      companyIdFilter: params.companyIdFilter,
      executedBy: params.executedBy,
    });
  }

  async restoreFromBuffer(params: {
    buffer: Buffer;
    expectedArchiveSha256?: string;
    backupId?: string;
    dryRun: boolean;
    companyIdFilter?: string;
    executedBy: string;
  }): Promise<RestoreValidationReport> {
    const currentCodeVersion = getCodeVersion();
    const errors: string[] = [];
    const warnings: string[] = [];

    let decoded: DecodedBackupArchive;
    try {
      decoded = this.decryptArchive(params.buffer, params.expectedArchiveSha256);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        valid: false,
        dryRun: params.dryRun,
        backupId: params.backupId,
        archiveAppVersion: 'unknown',
        archiveSchemaVersion: 'unknown',
        currentCodeVersion,
        companyIdFilter: params.companyIdFilter,
        collectionCounts: {},
        actualRecordCounts: {},
        uploadedFilesCount: 0,
        checksumVerified: false,
        warnings,
        errors: [msg],
      };
    }

    const actualRecordCounts: Record<string, number> = {};
    for (const [col, rows] of Object.entries(decoded.collections)) {
      actualRecordCounts[col] = rows.length;
    }

    for (const [col, expectedCnt] of Object.entries(decoded.header.collectionCounts)) {
      const actualCnt = actualRecordCounts[col] ?? 0;
      if (actualCnt !== expectedCnt) {
        errors.push(`Collection "${col}" count mismatch: expected ${expectedCnt}, found ${actualCnt}`);
      }
    }

    for (const fileEntry of decoded.uploadedFiles) {
      if (fileEntry.contentBase64) {
        const rawBuf = Buffer.from(fileEntry.contentBase64, 'base64');
        if (sha256Buffer(rawBuf) !== fileEntry.sha256) {
          errors.push(`Uploaded file ${fileEntry.meta.storageKey} checksum mismatch`);
        }
      }
    }

    // Refuse restoring a backup whose schemaVersion is newer than running codeVersion
    if (compareSemver(decoded.header.schemaVersion, currentCodeVersion) > 0) {
      errors.push(
        `Archive schemaVersion (${decoded.header.schemaVersion}) is newer than current code version (${currentCodeVersion}). Upgrade code before restoring.`,
      );
    }

    if (params.companyIdFilter) {
      const hasCompany = (decoded.collections.companies ?? []).some((c) => c.id === params.companyIdFilter);
      if (!hasCompany) {
        errors.push(`Company "${params.companyIdFilter}" was not found inside backup archive.`);
      }
    }

    if (params.dryRun || errors.length > 0) {
      if (errors.length > 0 && !params.dryRun) {
        throw new Error(`Restore aborted during mandatory dry-run validation: ${errors.join('; ')}`);
      }
      return {
        valid: errors.length === 0,
        dryRun: true,
        backupId: params.backupId,
        archiveAppVersion: decoded.header.appVersion,
        archiveSchemaVersion: decoded.header.schemaVersion,
        currentCodeVersion,
        companyIdFilter: params.companyIdFilter,
        collectionCounts: decoded.header.collectionCounts,
        actualRecordCounts,
        uploadedFilesCount: decoded.uploadedFiles.length,
        checksumVerified: errors.length === 0,
        warnings,
        errors,
      };
    }

    const store = this.getStore();
    await store.clearCollections({ companyIdFilter: params.companyIdFilter });

    const importOrder = [
      'companies',
      'users',
      'worksites',
      'employees',
      'attendance',
      'audit_logs',
      'hello_greetings',
      'schema_migrations',
      'schema_state',
      'update_history',
    ];
    const restoredCollections: Record<string, number> = {};
    for (const col of importOrder) {
      if (params.companyIdFilter && (col === 'schema_migrations' || col === 'schema_state' || col === 'update_history')) {
        continue;
      }
      const rows = decoded.collections[col] ?? [];
      restoredCollections[col] = await store.importCollectionRecords(col, rows, {
        mode: 'replace',
        companyIdFilter: params.companyIdFilter,
      });
    }

    let restoredFilesCount = 0;
    if (this.fileStorage?.restoreEntry) {
      for (const f of decoded.uploadedFiles) {
        if (params.companyIdFilter && f.meta.companyId !== params.companyIdFilter) continue;
        if (f.contentBase64) {
          await this.fileStorage.restoreEntry(f.meta, Buffer.from(f.contentBase64, 'base64'));
          restoredFilesCount++;
        }
      }
    }

    try {
      await store.appendAudit({
        companyId: params.companyIdFilter || 'system',
        actorUserId: params.executedBy,
        actorRole: 'SuperAdmin',
        action: 'system.backup_restored',
        targetType: 'backup',
        targetId: params.backupId || decoded.header.id,
        summary: `Restored ${params.companyIdFilter ? `company ${params.companyIdFilter}` : 'full database'} from backup schema v${decoded.header.schemaVersion}`,
        after: { restoredCollections, restoredFilesCount },
      });
    } catch {
      // Optional audit if system company absent
    }

    return {
      valid: true,
      dryRun: false,
      backupId: params.backupId || decoded.header.id,
      archiveAppVersion: decoded.header.appVersion,
      archiveSchemaVersion: decoded.header.schemaVersion,
      currentCodeVersion,
      companyIdFilter: params.companyIdFilter,
      collectionCounts: decoded.header.collectionCounts,
      actualRecordCounts,
      uploadedFilesCount: decoded.uploadedFiles.length,
      checksumVerified: true,
      restoredCollections,
      restoredFilesCount,
      warnings,
      errors: [],
    };
  }
}
