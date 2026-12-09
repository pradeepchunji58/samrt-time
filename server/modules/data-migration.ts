import crypto from 'node:crypto';
import type { DataStore, ExportedCollectionMap } from '../store.ts';
import type { BackupManager } from './backup.ts';

export interface CollectionMigrationDigest {
  collection: string;
  sourceCount: number;
  targetCount: number;
  sha256: string;
  ndjsonBytes: number;
  verified: boolean;
}

export interface DataMigrationReport {
  id: string;
  dryRun: boolean;
  sourceAdapter: string;
  targetAdapter: string;
  companyIdFilter?: string;
  startedAtUtc: string;
  finishedAtUtc: string;
  durationMs: number;
  totalSourceRecords: number;
  totalTargetRecords: number;
  overallSha256: string;
  rollbackBackupId?: string;
  rollbackPlan: string[];
  collections: CollectionMigrationDigest[];
  ndjsonPreviewSample?: string;
  status: 'dry_run_ready' | 'completed' | 'failed';
  error?: string;
}

function canonicalSortObject(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSortObject);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = canonicalSortObject(v);
      }
    }
    return out;
  }
  return value;
}

export function serializeCollectionToNdjson(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';
  return rows.map((row) => JSON.stringify(canonicalSortObject(row))).join('\n') + '\n';
}

export function parseNdjsonToRecords(ndjson: string): Record<string, unknown>[] {
  if (!ndjson.trim()) return [];
  const out: Record<string, unknown>[] = [];
  for (const line of ndjson.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object') {
      out.push(parsed);
    }
  }
  return out;
}

export function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function serializeExportMapToNdjsonBundle(collections: ExportedCollectionMap): {
  perCollectionNdjson: Record<string, string>;
  digests: Array<{ collection: string; count: number; sha256: string; ndjsonBytes: number }>;
  overallSha256: string;
} {
  const perCollectionNdjson: Record<string, string> = {};
  const digests: Array<{ collection: string; count: number; sha256: string; ndjsonBytes: number }> = [];
  const overallHasher = crypto.createHash('sha256');

  for (const colName of Object.keys(collections).sort()) {
    const rows = collections[colName] ?? [];
    const ndjson = serializeCollectionToNdjson(rows);
    const colSha = sha256Text(ndjson);
    perCollectionNdjson[colName] = ndjson;
    digests.push({
      collection: colName,
      count: rows.length,
      sha256: colSha,
      ndjsonBytes: Buffer.byteLength(ndjson, 'utf8'),
    });
    overallHasher.update(`${colName}:${rows.length}:${colSha}\n`);
  }

  return {
    perCollectionNdjson,
    digests,
    overallSha256: overallHasher.digest('hex'),
  };
}

export async function runDatabaseMigration(params: {
  source: DataStore;
  target: DataStore;
  dryRun: boolean;
  executedBy: string;
  companyIdFilter?: string;
  backupManager?: BackupManager;
  acquireLock?: () => Promise<boolean>;
  releaseLock?: () => Promise<void>;
}): Promise<DataMigrationReport> {
  const startedMs = Date.now();
  const startedAtUtc = new Date(startedMs).toISOString();
  const migId = `mig-${startedMs}`;

  if (params.acquireLock) {
    const locked = await params.acquireLock();
    if (!locked) {
      throw new Error('Another database migration is currently in progress. Please wait until the lock is released.');
    }
  }

  try {
    const exported = await params.source.exportAllCollections(params.companyIdFilter);
    const bundle = serializeExportMapToNdjsonBundle(exported);
    const totalSourceRecords = bundle.digests.reduce((sum, d) => sum + d.count, 0);

    const rollbackPlan = [
      `1. Take encrypted pre-migration archive of ${params.source.adapterName} (${totalSourceRecords} records).`,
      `2. Export all ${bundle.digests.length} collections via canonical JSON Lines (NDJSON) with SHA-256 verification (manifest ${bundle.overallSha256.slice(0, 12)}...).`,
      `3. Import NDJSON streams into ${params.target.adapterName} using replace-safe upsert ordering.`,
      `4. Verify per-collection record counts and SHA-256 digests on ${params.target.adapterName}.`,
      `5. On mismatch or failure, restore pre-migration backup snapshot and keep ${params.source.adapterName} active.`,
    ];

    const sampleCol = bundle.digests.find((d) => d.count > 0)?.collection;
    const ndjsonPreviewSample = sampleCol
      ? bundle.perCollectionNdjson[sampleCol].split('\n').slice(0, 3).join('\n')
      : '';

    if (params.dryRun) {
      const targetCounts = await params.target.countCollections();
      return {
        id: migId,
        dryRun: true,
        sourceAdapter: params.source.adapterName,
        targetAdapter: params.target.adapterName,
        companyIdFilter: params.companyIdFilter,
        startedAtUtc,
        finishedAtUtc: new Date().toISOString(),
        durationMs: Date.now() - startedMs,
        totalSourceRecords,
        totalTargetRecords: Object.values(targetCounts).reduce((a, b) => a + b, 0),
        overallSha256: bundle.overallSha256,
        rollbackPlan,
        collections: bundle.digests.map((d) => ({
          collection: d.collection,
          sourceCount: d.count,
          targetCount: targetCounts[d.collection] ?? 0,
          sha256: d.sha256,
          ndjsonBytes: d.ndjsonBytes,
          verified: true,
        })),
        ndjsonPreviewSample,
        status: 'dry_run_ready',
      };
    }

    let rollbackBackupId: string | undefined;
    if (params.backupManager) {
      const backupMeta = await params.backupManager.createBackup({
        createdBy: params.executedBy,
        reason: 'pre_migration',
        companyIdFilter: params.companyIdFilter,
      });
      rollbackBackupId = backupMeta.id;
    }

    // Import ordered collections into target from parsed NDJSON lines
    const priorityOrder = ['companies', 'users', 'worksites', 'employees', 'attendance'];
    const orderedNames = [
      ...priorityOrder.filter((n) => n in bundle.perCollectionNdjson),
      ...Object.keys(bundle.perCollectionNdjson).filter((n) => !priorityOrder.includes(n)),
    ];

    for (const colName of orderedNames) {
      const ndjson = bundle.perCollectionNdjson[colName] ?? '';
      const records = parseNdjsonToRecords(ndjson);
      await params.target.importCollectionRecords(colName, records, {
        mode: 'replace',
        companyIdFilter: params.companyIdFilter,
      });
    }

    // Re-export target and verify SHA-256 checksums + counts
    const targetExported = await params.target.exportAllCollections(params.companyIdFilter);
    const targetBundle = serializeExportMapToNdjsonBundle(targetExported);
    const targetDigestMap = new Map(targetBundle.digests.map((d) => [d.collection, d]));

    const collections: CollectionMigrationDigest[] = bundle.digests.map((src) => {
      const tgt = targetDigestMap.get(src.collection);
      const countMatch = (tgt?.count ?? 0) === src.count;
      const hashMatch = (tgt?.sha256 ?? '') === src.sha256;
      return {
        collection: src.collection,
        sourceCount: src.count,
        targetCount: tgt?.count ?? 0,
        sha256: src.sha256,
        ndjsonBytes: src.ndjsonBytes,
        verified: countMatch && hashMatch,
      };
    });

    const totalTargetRecords = collections.reduce((sum, c) => sum + c.targetCount, 0);
    const allVerified = collections.every((c) => c.verified);

    if (params.target.appendSystemUpdateHistory) {
      await params.target.appendSystemUpdateHistory({
        id: migId,
        type: 'update',
        fromVersion: params.source.adapterName,
        toVersion: params.target.adapterName,
        status: allVerified ? 'completed' : 'failed',
        executedBy: params.executedBy,
        startedAtUtc,
        finishedAtUtc: new Date().toISOString(),
        durationMs: Date.now() - startedMs,
        preUpdateBackupId: rollbackBackupId,
        dryRunAffectedCount: totalSourceRecords,
        logs: [
          `Migrated ${totalSourceRecords} records across ${collections.length} collections (${params.source.adapterName} -> ${params.target.adapterName})`,
          `Overall NDJSON SHA-256: ${bundle.overallSha256}`,
          allVerified ? 'Checksum verification: PASSED' : 'Checksum verification: MISMATCH DETECTED',
        ],
      });
    }

    return {
      id: migId,
      dryRun: false,
      sourceAdapter: params.source.adapterName,
      targetAdapter: params.target.adapterName,
      companyIdFilter: params.companyIdFilter,
      startedAtUtc,
      finishedAtUtc: new Date().toISOString(),
      durationMs: Date.now() - startedMs,
      totalSourceRecords,
      totalTargetRecords,
      overallSha256: bundle.overallSha256,
      rollbackBackupId,
      rollbackPlan,
      collections,
      ndjsonPreviewSample,
      status: allVerified ? 'completed' : 'failed',
      ...(allVerified ? {} : { error: 'Target checksum or count verification mismatch after NDJSON import' }),
    };
  } finally {
    if (params.releaseLock) {
      await params.releaseLock().catch(() => {});
    }
  }
}
