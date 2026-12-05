import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { FieldCipher } from '../crypto.ts';
import { BackupManager, LocalBackupStorage, sha256Buffer } from '../modules/backup.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import { MemoryStore, ensureDefaultAdminSeed } from '../store.ts';
import { defaultFeatureFlagsMap } from '../version.ts';

const execFileAsync = promisify(execFile);

test('U2: AES-256-GCM encrypted backup restores DB collections and private uploaded files into empty DB, blocks tampering & newer schema, and supports single-company restore', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-u2-backup-'));
  const backupDir = path.join(tmpRoot, 'backups');
  const fileDir = path.join(tmpRoot, 'files');
  const restoreFileDir = path.join(tmpRoot, 'restore-files');

  const sourceStore = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 1), Buffer.alloc(32, 2));
  await ensureDefaultAdminSeed(sourceStore, cipher);

  // Add second company to test single-company scoped restore
  const now = new Date().toISOString();
  const baseCompany = (await sourceStore.listCompanies())[0];
  await sourceStore.createCompany({
    ...baseCompany,
    id: 'comp-second',
    name: 'Beta Contracting Ltd',
    slug: 'beta-contracting',
    code: 'BETA',
    featureFlags: defaultFeatureFlagsMap(),
    createdAtUtc: now,
    updatedAtUtc: now,
  });

  const srcFiles = new LocalFileStorage(fileDir);
  const sampleBytes = Buffer.from('PRIVATE-PORTRAIT-BYTES-123456', 'utf8');
  const storedFile = await srcFiles.put({
    companyId: 'comp-second',
    ownerInvitationId: 'inv-u2',
    originalName: 'portrait.png',
    mimeType: 'image/png',
    buffer: sampleBytes,
  });

  const encKey = 'test-backup-encryption-secret-u2';
  const storage = new LocalBackupStorage(backupDir);
  const mgr = new BackupManager({
    getStore: () => sourceStore,
    storage,
    fileStorage: srcFiles,
    encryptionKey: encKey,
    retentionKeepCount: 3,
  });

  const meta = await mgr.createBackup({ createdBy: 'superadmin@example.com', reason: 'manual' });
  assert.equal(meta.archiveFormat, 'jsonl-gzip-aes256gcm-v1');
  assert.equal(meta.uploadedFilesCount, 1);

  const verifyReport = await mgr.verifyBackup(meta.id);
  assert.equal(verifyReport.valid, true);
  assert.equal(verifyReport.dryRun, true);
  assert.equal(verifyReport.checksumVerified, true);
  assert.equal(verifyReport.uploadedFilesCount, 1);

  // Restore into a completely empty destination DB & file storage
  const destStore = new MemoryStore();
  const destFiles = new LocalFileStorage(restoreFileDir);
  const destMgr = new BackupManager({
    getStore: () => destStore,
    storage,
    fileStorage: destFiles,
    encryptionKey: encKey,
  });

  const dryRestore = await destMgr.restoreBackup({
    backupId: meta.id,
    dryRun: true,
    executedBy: 'superadmin@example.com',
  });
  assert.equal(dryRestore.valid, true);
  assert.equal((await destStore.listCompanies()).length, 0);

  const fullRestore = await destMgr.restoreBackup({
    backupId: meta.id,
    dryRun: false,
    executedBy: 'superadmin@example.com',
  });
  assert.equal(fullRestore.valid, true);
  assert.equal(fullRestore.dryRun, false);
  assert.equal(fullRestore.restoredFilesCount, 1);
  assert.deepEqual(await destStore.countCollections(), await sourceStore.countCollections());

  const restoredBytes = await destFiles.get(storedFile);
  assert.equal(sha256Buffer(restoredBytes), sha256Buffer(sampleBytes));

  // Single-company restore modifies ONLY comp-second and preserves demo company changes
  const demoBefore = (await destStore.listCompanies()).find((c) => c.id !== 'comp-second')!;
  await destStore.updateCompany({ ...demoBefore, name: 'Modified Demo Name After Backup' });
  const betaBefore = (await destStore.getCompanyById('comp-second'))!;
  await destStore.updateCompany({ ...betaBefore, name: 'Corrupted Beta Name' });

  const scopedRestore = await destMgr.restoreBackup({
    backupId: meta.id,
    dryRun: false,
    companyIdFilter: 'comp-second',
    executedBy: 'superadmin@example.com',
  });
  assert.equal(scopedRestore.valid, true);
  assert.equal((await destStore.getCompanyById('comp-second'))?.name, 'Beta Contracting Ltd');
  assert.equal((await destStore.getCompanyById(demoBefore.id))?.name, 'Modified Demo Name After Backup');

  // Corrupting a byte in encrypted archive fails verification
  const storedRaw = await storage.get(meta.id);
  assert.ok(storedRaw);
  const parsedEnv = JSON.parse(storedRaw.buffer.toString('utf8'));
  parsedEnv.ciphertextBase64 = 'AAAA' + parsedEnv.ciphertextBase64.slice(4);
  const corruptedReport = await destMgr.restoreFromBuffer({
    buffer: Buffer.from(JSON.stringify(parsedEnv), 'utf8'),
    dryRun: true,
    executedBy: 'test',
  });
  assert.equal(corruptedReport.valid, false);
  assert.ok(corruptedReport.errors.some((e) => /decryption|tampered/i.test(e)));

  // Future schemaVersion backup refused when older code attempts restore
  await sourceStore.saveSystemSchemaState({
    id: 'global',
    schemaVersion: '9.9.0',
    codeVersionAtUpdate: '9.9.0',
    lastUpdateAtUtc: new Date().toISOString(),
    maintenanceMode: false,
  });
  const futureBackup = await mgr.createBackup({ createdBy: 'future@example.com', reason: 'pre_update' });
  const futureCheck = await destMgr.verifyBackup(futureBackup.id);
  assert.equal(futureCheck.valid, false);
  assert.ok(futureCheck.errors.some((e) => /newer than current code version/i.test(e)));

  // Retention pruning keeps newest 3 backups
  await mgr.createBackup({ createdBy: 'superadmin@example.com', reason: 'manual' });
  await mgr.createBackup({ createdBy: 'superadmin@example.com', reason: 'manual' });
  const remaining = await mgr.listBackups();
  assert.ok(remaining.length <= 3);

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('U2: standalone backup CLI lists backups cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-u2-cli-'));
  const { stdout } = await execFileAsync('node', ['--experimental-strip-types', 'server/cli/backup-cli.ts', 'list', '--dir', tmpDir], {
    cwd: process.cwd(),
    env: { ...process.env, BACKUP_ENCRYPTION_KEY: 'cli-test-key' },
  });
  const parsed = JSON.parse(stdout);
  assert.ok(Array.isArray(parsed.backups));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
