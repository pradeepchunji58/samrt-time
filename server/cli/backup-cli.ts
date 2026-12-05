#!/usr/bin/env node
/**
 * Standalone Backup & Restore CLI (works even if the web server is stopped).
 * Usage:
 *   npx tsx server/cli/backup-cli.ts backup [--dir ./backups] [--company <id>] [--by ops]
 *   npx tsx server/cli/backup-cli.ts list [--dir ./backups]
 *   npx tsx server/cli/backup-cli.ts verify <backupId> [--dir ./backups]
 *   npx tsx server/cli/backup-cli.ts restore <backupId> [--dry-run | --apply] [--company <id>] [--dir ./backups]
 *   npx tsx server/cli/backup-cli.ts prune [--keep 15] [--dir ./backups]
 */
import 'dotenv/config';
import { BackupManager, LocalBackupStorage } from '../modules/backup.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import { MongoStore } from '../mongo-store.ts';
import { MysqlStore } from '../mysql-store.ts';
import { MemoryStore, type DataStore } from '../store.ts';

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
  const cmd = (args[0] || 'list').toLowerCase();
  const backupDir = parseFlag(args, '--dir');
  const companyId = parseFlag(args, '--company');
  const executedBy = parseFlag(args, '--by') || process.env.USER || 'cli:operator';

  const store = await openConfiguredStore();
  try {
    const storage = new LocalBackupStorage(backupDir);
    const fileStorage = new LocalFileStorage();
    const mgr = new BackupManager({
      getStore: () => store,
      storage,
      fileStorage,
      encryptionKey: process.env.BACKUP_ENCRYPTION_KEY,
    });

    if (cmd === 'backup') {
      const meta = await mgr.createBackup({
        createdBy: executedBy,
        reason: 'cli',
        companyIdFilter: companyId,
      });
      console.log(JSON.stringify(meta, null, 2));
      return;
    }

    if (cmd === 'list') {
      const list = await mgr.listBackups();
      console.log(JSON.stringify({ count: list.length, backups: list }, null, 2));
      return;
    }

    if (cmd === 'verify') {
      const backupId = args[1];
      if (!backupId || backupId.startsWith('--')) {
        throw new Error('Usage: verify <backupId>');
      }
      const res = await mgr.verifyBackup(backupId);
      console.log(JSON.stringify(res, null, 2));
      if (!res.valid) process.exitCode = 1;
      return;
    }

    if (cmd === 'restore') {
      const backupId = args[1];
      if (!backupId || backupId.startsWith('--')) {
        throw new Error('Usage: restore <backupId> [--dry-run | --apply] [--company <id>]');
      }
      const apply = args.includes('--apply') && !args.includes('--dry-run');
      const res = await mgr.restoreBackup({
        backupId,
        dryRun: !apply,
        companyIdFilter: companyId,
        executedBy,
      });
      console.log(JSON.stringify(res, null, 2));
      if (!res.valid) process.exitCode = 1;
      return;
    }

    if (cmd === 'prune') {
      const keep = Number(parseFlag(args, '--keep') || 15) || 15;
      const removed = await mgr.pruneOldBackups(keep);
      console.log(JSON.stringify({ kept: keep, removedCount: removed.length, removed }, null, 2));
      return;
    }

    console.error(`Unknown backup command "${cmd}". Use: backup | list | verify | restore | prune`);
    process.exitCode = 1;
  } finally {
    await store.close();
  }
}

main().catch((err) => {
  console.error('Backup CLI error:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
