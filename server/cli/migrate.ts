#!/usr/bin/env node
/**
 * Standalone Database Migration CLI (runs without starting the web server).
 * Usage:
 *   npx tsx server/cli/migrate.ts status
 *   npx tsx server/cli/migrate.ts dry-run
 *   npx tsx server/cli/migrate.ts baseline
 *   npx tsx server/cli/migrate.ts up [--target 1.1.0] [--batch 100] [--by ops@company.com]
 *   npx tsx server/cli/migrate.ts down 1.0.0 [--by ops@company.com]
 */
import 'dotenv/config';
import { MigrationRunner, buildBuiltinMigrations, evaluateStartupGate } from '../modules/migrations.ts';
import { MongoStore } from '../mongo-store.ts';
import { MysqlStore } from '../mysql-store.ts';
import { MemoryStore, type DataStore } from '../store.ts';
import { BASELINE_SCHEMA_VERSION, getCodeVersion } from '../version.ts';

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

async function openConfiguredStore(): Promise<DataStore> {
  const adapter = (process.env.DB_ADAPTER || 'memory').trim().toLowerCase();
  if (adapter === 'mongo') {
    const uri = process.env.MONGO_URI || 'mongodb://localhost:27017';
    const dbName = process.env.MONGO_DB_NAME || 'time_db';
    return MongoStore.connect(uri, dbName);
  }
  if (adapter === 'mysql') {
    return MysqlStore.connect({
      host: process.env.MYSQL_HOST || '127.0.0.1',
      port: Number(process.env.MYSQL_PORT || 3306),
      database: process.env.MYSQL_DATABASE || 'time_db',
      user: process.env.MYSQL_USER || 'root',
      password: process.env.MYSQL_PASSWORD || '',
    });
  }
  return new MemoryStore();
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = (args[0] || 'status').toLowerCase();
  const executedBy = parseFlag(args, '--by') || process.env.USER || 'cli:operator';
  const batchSize = Number(parseFlag(args, '--batch') || 100) || 100;
  const targetVersion = parseFlag(args, '--target');

  const store = await openConfiguredStore();
  try {
    const runner = new MigrationRunner(store, buildBuiltinMigrations());
    const codeVersion = getCodeVersion();

    if (cmd === 'status') {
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
            codeVersion,
            schemaVersion: st.dbSchemaVersion,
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

    if (cmd === 'baseline') {
      const res = await runner.runUp({
        executedBy,
        targetVersion: BASELINE_SCHEMA_VERSION,
        batchSize,
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    if (cmd === 'up') {
      const res = await runner.runUp({
        executedBy,
        targetVersion,
        batchSize,
        onProgress(ev) {
          console.error(`[migrate:up] ${ev.migrationId} (${ev.version}) ${ev.percent}% - ${ev.message}`);
        },
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    if (cmd === 'down') {
      const rollbackTo = args[1] && !args[1].startsWith('--') ? args[1] : BASELINE_SCHEMA_VERSION;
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

    console.error(`Unknown migrate command: ${cmd}. Use status | dry-run | baseline | up | down <version>.`);
    process.exitCode = 1;
  } finally {
    await store.close();
  }
}

main().catch((err) => {
  console.error('Migration CLI error:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
