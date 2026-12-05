import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  computeMigrationChecksum,
  createAdditiveFieldMigration,
  type SerializedMigrationDef,
} from '../server/modules/migrations.ts';
import { isValidSemver } from '../server/version.ts';

export interface SchemaFieldSpec {
  type: string;
  default?: unknown;
  required?: boolean;
}

export interface SchemaCollectionSpec {
  fields: Record<string, SchemaFieldSpec>;
  indexes?: string[];
}

export interface SchemaSnapshot {
  version: string;
  collections: Record<string, SchemaCollectionSpec>;
}

export interface SchemaDiffItem {
  kind: 'added_collection' | 'added_field' | 'removed_field' | 'changed_field_type';
  collection: string;
  fieldName?: string;
  spec?: SchemaFieldSpec;
  previousSpec?: SchemaFieldSpec;
  warning?: string;
}

export interface SchemaDiffOutput {
  fromVersion: string;
  toVersion: string;
  changes: SchemaDiffItem[];
  warnings: string[];
  serializedMigrations: SerializedMigrationDef[];
  typeScriptSkeleton: string;
}

export function diffSchemaSnapshots(
  fromSnap: SchemaSnapshot,
  toSnap: SchemaSnapshot,
  options?: { startingSeq?: number; targetVersion?: string },
): SchemaDiffOutput {
  const changes: SchemaDiffItem[] = [];
  const warnings: string[] = [];
  const targetVersion = options?.targetVersion || toSnap.version;
  let seq = options?.startingSeq ?? 2;

  for (const [colName, colSpec] of Object.entries(toSnap.collections)) {
    const prevCol = fromSnap.collections[colName];
    if (!prevCol) {
      changes.push({ kind: 'added_collection', collection: colName });
      continue;
    }
    for (const [fieldName, fieldSpec] of Object.entries(colSpec.fields)) {
      const prevField = prevCol.fields[fieldName];
      if (!prevField) {
        let warning: string | undefined;
        if (fieldSpec.required && fieldSpec.default === undefined) {
          warning = `Field "${colName}.${fieldName}" is marked required without a default — expand-then-contract rule requires making new fields optional with a default first.`;
          warnings.push(warning);
        }
        changes.push({
          kind: 'added_field',
          collection: colName,
          fieldName,
          spec: fieldSpec,
          warning,
        });
      } else if (prevField.type !== fieldSpec.type) {
        const warning = `Field "${colName}.${fieldName}" changed type (${prevField.type} -> ${fieldSpec.type}); prefer adding a new field for 1 release instead of mutating in place.`;
        warnings.push(warning);
        changes.push({
          kind: 'changed_field_type',
          collection: colName,
          fieldName,
          spec: fieldSpec,
          previousSpec: prevField,
          warning,
        });
      }
    }
    for (const oldField of Object.keys(prevCol.fields)) {
      if (!colSpec.fields[oldField]) {
        const warning = `Field "${colName}.${oldField}" was removed in "${toSnap.version}". Rule 19/20 requires keeping old fields working for N-1 compatibility before dropping in a later release.`;
        warnings.push(warning);
        changes.push({
          kind: 'removed_field',
          collection: colName,
          fieldName: oldField,
          previousSpec: prevCol.fields[oldField],
          warning,
        });
      }
    }
  }

  const serializedMigrations: SerializedMigrationDef[] = [];
  const tsBlocks: string[] = [
    `import { createAdditiveFieldMigration, type MigrationDefinition } from '../server/modules/migrations.ts';`,
    '',
  ];

  const supportedAdditiveCols = new Set(['companies', 'employees', 'worksites', 'attendance']);

  for (const ch of changes) {
    const seqStr = String(seq++).padStart(4, '0');
    const cleanCol = ch.collection.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const cleanField = (ch.fieldName || 'schema').toLowerCase().replace(/[^a-z0-9_]/g, '_');

    if (ch.kind === 'added_field' && ch.fieldName && supportedAdditiveCols.has(ch.collection)) {
      const id = `${seqStr}_add_${cleanCol}_${cleanField}`;
      const name = `add_${cleanCol}_${cleanField}`;
      const defaultValue = ch.spec?.default ?? null;
      const def = createAdditiveFieldMigration({
        id,
        version: targetVersion,
        name,
        description: `Expand schema with optional ${ch.collection}.${ch.fieldName} (default=${JSON.stringify(defaultValue)})`,
        collection: ch.collection as 'companies' | 'employees' | 'worksites' | 'attendance',
        fieldName: ch.fieldName,
        defaultValue,
        batchSize: 100,
      });
      serializedMigrations.push({
        id,
        version: targetVersion,
        name,
        description: def.description,
        checksum: computeMigrationChecksum(def),
        kind: 'additive_field',
        collection: ch.collection as 'companies' | 'employees' | 'worksites' | 'attendance',
        fieldName: ch.fieldName,
        defaultValue,
        batchSize: 100,
      });
      tsBlocks.push(
        `export const migration_${seqStr}: MigrationDefinition = createAdditiveFieldMigration({`,
        `  id: '${id}',`,
        `  version: '${targetVersion}',`,
        `  name: '${name}',`,
        `  description: ${JSON.stringify(def.description)},`,
        `  collection: '${ch.collection}',`,
        `  fieldName: '${ch.fieldName}',`,
        `  defaultValue: ${JSON.stringify(defaultValue)},`,
        `  batchSize: 100,`,
        `});`,
        '',
      );
    } else {
      const id = `${seqStr}_${ch.kind}_${cleanCol}_${cleanField}`;
      const name = `${ch.kind}_${cleanCol}_${cleanField}`;
      const seed = `noop:${id}:${targetVersion}:${name}`;
      const checksum = computeMigrationChecksum({
        id,
        version: targetVersion,
        name,
        sourceDigestSeed: seed,
        up: async () => ({ processedCount: 0, totalCount: 0, done: true, log: [] }),
        down: async () => ({ processedCount: 0, totalCount: 0, done: true, log: [] }),
      });
      serializedMigrations.push({
        id,
        version: targetVersion,
        name,
        description: `Schema update (${ch.kind}) on ${ch.collection}${ch.fieldName ? `.${ch.fieldName}` : ''}`,
        checksum,
        kind: 'noop_verified',
      });
      tsBlocks.push(
        `export const migration_${seqStr}: MigrationDefinition = {`,
        `  id: '${id}',`,
        `  version: '${targetVersion}',`,
        `  name: '${name}',`,
        `  description: 'Review and customize expand-then-contract logic for ${ch.collection}${ch.fieldName ? `.${ch.fieldName}` : ''}',`,
        `  async dryRun({ store }) {`,
        `    const counts = await store.countCollections();`,
        `    return { affectedCount: counts['${ch.collection}'] ?? 0, summary: '${ch.kind} on ${ch.collection}', details: [], sampleIds: [] };`,
        `  },`,
        `  async up() {`,
        `    return { processedCount: 0, totalCount: 0, done: true, log: ['Applied ${id}'] };`,
        `  },`,
        `  async down() {`,
        `    return { processedCount: 0, totalCount: 0, done: true, log: ['Reverted ${id}'] };`,
        `  },`,
        `};`,
        '',
      );
    }
  }

  return {
    fromVersion: fromSnap.version,
    toVersion: targetVersion,
    changes,
    warnings,
    serializedMigrations,
    typeScriptSkeleton: tsBlocks.join('\n'),
  };
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur.startsWith('--')) {
      const k = cur.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        out[k] = next;
        i++;
      } else {
        out[k] = 'true';
      }
    }
  }
  return out;
}

async function runCli() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.from || !args.to) {
    console.log(
      [
        'Usage: npx tsx scripts/schema-diff.ts --from <old.json> --to <new.json> [--version <x.y.z>] [--seq <number>] [--out-dir <dir>]',
        'Compares two schema snapshots and emits numbered idempotent up/down/dryRun migration skeletons.',
      ].join('\n'),
    );
    process.exit(args.help ? 0 : 1);
  }

  const fromSnap = JSON.parse(fs.readFileSync(path.resolve(args.from), 'utf8')) as SchemaSnapshot;
  const toSnap = JSON.parse(fs.readFileSync(path.resolve(args.to), 'utf8')) as SchemaSnapshot;
  const targetVersion = args.version || toSnap.version;
  if (!isValidSemver(targetVersion)) {
    throw new Error(`Invalid target version "${targetVersion}"`);
  }
  const startingSeq = args.seq ? Math.max(2, Number.parseInt(args.seq, 10) || 2) : 2;
  const diff = diffSchemaSnapshots(fromSnap, toSnap, { startingSeq, targetVersion });

  if (args['out-dir']) {
    const outDir = path.resolve(args['out-dir']);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(
      path.join(outDir, `migrations-v${targetVersion}.json`),
      JSON.stringify(diff.serializedMigrations, null, 2),
      'utf8',
    );
    fs.writeFileSync(
      path.join(outDir, `migrations-v${targetVersion}.ts`),
      diff.typeScriptSkeleton,
      'utf8',
    );
    console.log(`Generated ${diff.serializedMigrations.length} migration(s) in ${outDir}`);
  } else {
    console.log(JSON.stringify(diff, null, 2));
  }
  if (diff.warnings.length > 0) {
    console.warn('Warnings:');
    for (const w of diff.warnings) console.warn(`  - ${w}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
