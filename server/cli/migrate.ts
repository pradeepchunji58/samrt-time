#!/usr/bin/env node
/**
 * Standalone Database Migration CLI (runs without starting the web server).
 * Usage:
 *   npm run migrate -- status
 *   npm run migrate -- dry-run
 *   npm run migrate -- --baseline [--adopt] [--adapter postgres|mysql|mongo|memory]
 *   npm run migrate -- baseline [--target 1.2.0] [--by ops@company.com]
 *   npm run migrate -- adopt [--by ops@company.com]
 *   npm run migrate -- up [--target 1.2.0] [--batch 100] [--by ops@company.com]
 *   npm run migrate -- down 1.0.0 [--by ops@company.com]
 */
import 'dotenv/config';
import { FieldCipher } from '../crypto.ts';
import {
  executeUnifiedMigrationLifecycle,
  inspectNonSqlStoreSchema,
  seedSafeBaseData,
} from '../modules/db-lifecycle.ts';
import { MigrationRunner, buildBuiltinMigrations, evaluateStartupGate } from '../modules/migrations.ts';
import { MongoStore } from '../mongo-store.ts';
import { MysqlStore } from '../mysql-store.ts';
import { PostgresStore } from '../postgres-store.ts';
import { loadOrCreateServerKey, ServerConfigStore, type DbAdapterKind } from '../server-config.ts';
import { MemoryStore, type DataStore } from '../store.ts';
import { BASELINE_SCHEMA_VERSION, getCodeVersion } from '../version.ts';

function parseFlag(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const cur = args[i];
    if (cur === flag && i + 1 < args.length) return args[i + 1];
    if (cur.startsWith(`${flag}=`)) return cur.slice(flag.length + 1);
  }
  return undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

async function openConfiguredStore(explicitAdapter?: string): Promise<DataStore> {
  const encKey = loadOrCreateServerKey(process.env.ENCRYPTION_KEY || process.env.DATA_ENCRYPTION_KEY, '.smart-attendance.key');
  const hashKey = loadOrCreateServerKey(process.env.SEARCH_HASH_KEY, '.smart-attendance.hash.key');
  const cipher = new FieldCipher(encKey, hashKey);
  const cfgStore = new ServerConfigStore(
    process.env.SERVER_CONFIG_FILE || '.smart-attendance.config.enc.json',
    cipher,
  );

  const rawAdapter = (explicitAdapter || process.env.DB_ADAPTER || cfgStore.getActiveAdapter() || 'memory')
    .trim()
    .toLowerCase();
  const adapter: DbAdapterKind =
    rawAdapter === 'postgresql' || rawAdapter === 'postgres'
      ? 'postgres'
      : rawAdapter === 'mysql'
        ? 'mysql'
        : rawAdapter === 'mongo'
          ? 'mongo'
          : 'memory';

  if (adapter === 'postgres') {
    const pg = cfgStore.getDecryptedPostgresConfig();
    return PostgresStore.connect(
      {
        uri: pg.uri || undefined,
        directUri: pg.directUri || undefined,
        host: pg.host || '127.0.0.1',
        port: pg.port || 5432,
        database: pg.database || 'smart_attendance',
        user: pg.user || 'postgres',
        password: pg.password || '',
        tls: pg.tls,
        allowSelfSigned: pg.allowSelfSigned,
        maxConnections: pg.maxConnections,
      },
      { skipAutoSchema: true },
    );
  }

  if (adapter === 'mongo') {
    const m = cfgStore.getDecryptedMongoConfig();
    const uri = process.env.MONGODB_URI || process.env.MONGO_URI || m.mongoUri || 'mongodb://localhost:27017';
    const dbName = process.env.MONGODB_DB || process.env.MONGO_DB_NAME || m.mongoDb || 'smart_attendance';
    return MongoStore.connect(uri, dbName);
  }

  if (adapter === 'mysql') {
    const my = cfgStore.getDecryptedMysqlConfig();
    return MysqlStore.connect(
      {
        host: my.host || '127.0.0.1',
        port: my.port || 3306,
        database: my.database || 'time_db',
        user: my.user || 'root',
        password: my.password || '',
        tls: my.tls,
      },
      { skipAutoSchema: true },
    );
  }

  return new MemoryStore();
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const firstPositional = args.find((a) => !a.startsWith('-'))?.toLowerCase();
  const hasBaselineFlag = hasFlag(args, '--baseline');
  const hasAdoptFlag = hasFlag(args, '--adopt');
  const cmd = hasAdoptFlag && !firstPositional
    ? 'adopt'
    : hasBaselineFlag
      ? hasAdoptFlag
        ? 'adopt'
        : 'baseline'
      : firstPositional || 'status';

  const executedBy = parseFlag(args, '--by') || process.env.USER || 'cli:operator';
  const batchSize = Number(parseFlag(args, '--batch') || 100) || 100;
  const targetVersion = parseFlag(args, '--target');
  const explicitAdapter = parseFlag(args, '--adapter');

  const store = await openConfiguredStore(explicitAdapter);
  try {
    const runner = new MigrationRunner(store, buildBuiltinMigrations());
    const codeVersion = getCodeVersion();

    if (cmd === 'status') {
      const inspection = store.inspectRawSchema
        ? await store.inspectRawSchema()
        : await inspectNonSqlStoreSchema(store);
      const gate = await evaluateStartupGate({
        store,
        runner,
        codeVersion,
        isProduction: true,
        strictGate: true,
        autoBaselineInNonProd: false,
      });
      const st = await runner.getStatus();
      console.log(
        JSON.stringify(
          {
            adapter: store.adapterName,
            database: store.databaseName,
            inspectionKind: inspection.kind,
            diff: inspection.diff,
            codeVersion,
            schemaVersion: st.dbSchemaVersion,
            baselineVersion: st.state?.baselineVersion ?? null,
            baselineChecksum: st.state?.baselineChecksum ?? null,
            baselineRecordedAtUtc: st.state?.baselineRecordedAtUtc ?? null,
            targetSchemaVersion: st.targetSchemaVersion,
            startupGate: gate,
            pending: st.pending,
            appliedCount: st.applied.length,
          },
          null,
          2,
        ),
      );
      return;
    }

    if (cmd === 'dry-run') {
      const reports = await runner.dryRunPending();
      console.log(JSON.stringify({ codeVersion, pendingCount: reports.length, dryRunReports: reports }, null, 2));
      return;
    }

    if (cmd === 'baseline' || cmd === 'adopt' || cmd === 'up') {
      const inspection = store.inspectRawSchema
        ? await store.inspectRawSchema()
        : await inspectNonSqlStoreSchema(store);

      const mode: 'migrate' | 'baseline' | 'adopt' =
        cmd === 'adopt' || hasAdoptFlag
          ? 'adopt'
          : cmd === 'baseline'
            ? 'baseline'
            : 'migrate';

      if (inspection.kind === 'unbaselined') {
        if (inspection.diff && !inspection.diff.compatible) {
          console.error(
            JSON.stringify(
              {
                error: inspection.diff.summary,
                code: 'SCHEMA_DIFF_CONFLICT',
                diff: inspection.diff,
              },
              null,
              2,
            ),
          );
          process.exitCode = 1;
          return;
        }
        if (mode === 'migrate') {
          console.error(
            JSON.stringify(
              {
                error:
                  'Database contains existing tables without a schema baseline. Run with --baseline --adopt to adopt existing schema without altering data.',
                code: 'ADOPT_REQUIRED',
                diff: inspection.diff,
              },
              null,
              2,
            ),
          );
          process.exitCode = 1;
          return;
        }
      }

      const runWork = () =>
        executeUnifiedMigrationLifecycle({
          store,
          runner,
          mode,
          executedBy,
          codeVersion,
          targetVersion,
          batchSize,
          ensureBaseSchema: async () => {
            if (store.ensureSchema) {
              await store.ensureSchema();
            }
          },
          seedBaseData:
            inspection.kind === 'empty' || mode === 'adopt'
              ? async () => {
                  await seedSafeBaseData(store, { strictSafeSeed: true });
                }
              : undefined,
          onProgress(ev) {
            console.error(`[migrate:${mode}] ${ev.migrationId} (${ev.version}) ${ev.percent}% - ${ev.message}`);
          },
        });

      const res = store.withTransaction ? await store.withTransaction(runWork) : await runWork();
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    if (cmd === 'down') {
      const positionalAfterCmd = args.filter((a) => !a.startsWith('-'))[1];
      const rollbackTo = positionalAfterCmd || BASELINE_SCHEMA_VERSION;
      const res = await runner.runDown({
        targetVersion: rollbackTo,
        executedBy,
        batchSize,
        onProgress(ev) {
          console.error(`[migrate:down] ${ev.migrationId} (${ev.version}) - ${ev.message}`);
        },
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    console.error(`Unknown migrate command: ${cmd}. Use status | dry-run | --baseline | --adopt | up | down <version>.`);
    process.exitCode = 1;
  } finally {
    await store.close();
  }
}

main().catch((err) => {
  console.error('Migration CLI error:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
