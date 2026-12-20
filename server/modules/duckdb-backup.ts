import type { DataStore, StoredDocumentRecord } from '../store.ts';
import type { DuckDbStore } from '../duckdb-store.ts';
import type { DocumentVaultService } from './document-vault.ts';
import type { ServerConfigStore } from '../server-config.ts';

export const DUCKDB_BACKUP_DOC_TYPE = 'duckdb_backup';
export const DUCKDB_BACKUP_EMPLOYEE_ID = '_system_duckdb_';
export const DUCKDB_BACKUP_RETENTION_COUNT = 7;

export interface DuckDbBackupItemDTO {
  id: string;
  fileName: string;
  provider: string;
  sizeBytes: number;
  checksumSha256: string;
  uploadedAtUtc: string;
  companyId: string;
}

function isActiveBackupRecord(rec: StoredDocumentRecord): boolean {
  return (
    rec.docType === DUCKDB_BACKUP_DOC_TYPE &&
    rec.employeeId === DUCKDB_BACKUP_EMPLOYEE_ID &&
    !rec.reviewComment?.startsWith('[PRUNED]')
  );
}

export async function listDuckDbBackups(store: DataStore, companyId: string): Promise<DuckDbBackupItemDTO[]> {
  const docs = await store.listStoredDocuments(companyId, {
    employeeId: DUCKDB_BACKUP_EMPLOYEE_ID,
    docType: DUCKDB_BACKUP_DOC_TYPE,
  });
  return docs
    .filter(isActiveBackupRecord)
    .sort((a, b) => (b.uploadedAtUtc || '').localeCompare(a.uploadedAtUtc || ''))
    .map((d) => ({
      id: d.id,
      fileName: d.originalName,
      provider: d.provider,
      sizeBytes: d.sizeBytes,
      checksumSha256: d.checksumSha256,
      uploadedAtUtc: d.uploadedAtUtc,
      companyId: d.companyId,
    }));
}

/**
 * Exports a compressed gzipped DuckDB backup to the Document Vault and enforces
 * retention (keeping only the latest 7 backups).
 */
export async function createDuckDbVaultBackup(params: {
  store: DuckDbStore;
  dataStore: DataStore;
  documentVault: DocumentVaultService;
  companyId: string;
  uploaderUserId: string;
  serverConfig?: ServerConfigStore;
  retentionCount?: number;
}): Promise<{ backup: DuckDbBackupItemDTO; prunedCount: number; rowCounts: Record<string, number> }> {
  const company = await params.dataStore.getCompanyById(params.companyId);
  if (!company) {
    throw new Error('Company context not found for DuckDB backup');
  }
  const { buffer, envelope } = await params.store.exportCompressedBackup();
  const stamp = envelope.exportedAtUtc.replace(/[:.]/g, '-');
  const fileName = `duckdb-backup-${stamp}.json.gz`;

  const stored = await params.documentVault.storeUploadedDocument({
    company,
    employeeId: DUCKDB_BACKUP_EMPLOYEE_ID,
    docType: DUCKDB_BACKUP_DOC_TYPE,
    originalName: fileName,
    mimeType: 'application/gzip',
    buffer,
    uploaderUserId: params.uploaderUserId,
    skipValidationForSystemProcessed: true,
  });

  params.serverConfig?.recordDuckDbBackup(fileName, envelope.exportedAtUtc);

  // Enforce retention: keep the latest N (default 7) backups
  const keepCount = Math.max(1, params.retentionCount ?? DUCKDB_BACKUP_RETENTION_COUNT);
  const allDocs = (
    await params.dataStore.listStoredDocuments(params.companyId, {
      employeeId: DUCKDB_BACKUP_EMPLOYEE_ID,
      docType: DUCKDB_BACKUP_DOC_TYPE,
    })
  )
    .filter(isActiveBackupRecord)
    .sort((a, b) => (b.uploadedAtUtc || '').localeCompare(a.uploadedAtUtc || ''));

  const toPrune = allDocs.slice(keepCount);
  let prunedCount = 0;
  for (const old of toPrune) {
    try {
      await params.documentVault.deleteDocumentBlob(params.companyId, old.provider, old.providerRef).catch(() => undefined);
    } catch {
      // Ignore provider delete failure; still mark record pruned
    }
    await params.dataStore.updateStoredDocument({
      ...old,
      reviewComment: `[PRUNED] Exceeded retention limit (${keepCount}) at ${new Date().toISOString()}`,
    });
    prunedCount += 1;
  }

  return {
    backup: {
      id: stored.id,
      fileName: stored.originalName,
      provider: stored.provider,
      sizeBytes: stored.sizeBytes,
      checksumSha256: stored.checksumSha256,
      uploadedAtUtc: stored.uploadedAtUtc,
      companyId: stored.companyId,
    },
    prunedCount,
    rowCounts: envelope.rowCounts,
  };
}

/**
 * Downloads a compressed DuckDB backup from the Document Vault and restores it into
 * the active DuckDB store inside an atomic write transaction + CHECKPOINT.
 */
export async function restoreDuckDbVaultBackup(params: {
  store: DuckDbStore;
  dataStore: DataStore;
  documentVault: DocumentVaultService;
  companyId: string;
  backupId: string;
}): Promise<{ restoredTables: number; restoredRows: number; exportedAtUtc: string; fileName: string }> {
  const downloaded = await params.documentVault.readDocumentBytesByFileId(params.companyId, params.backupId);
  if (!downloaded) {
    throw new Error('DuckDB backup file not found in Document Vault');
  }
  const result = await params.store.restoreFromCompressedBackup(downloaded.buffer);
  return {
    ...result,
    fileName: downloaded.originalName,
  };
}
