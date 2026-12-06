import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { diffSchemaSnapshots } from '../../scripts/schema-diff.ts';
import { buildSignedReleasePackage } from '../../scripts/release.ts';
import { FieldCipher } from '../crypto.ts';
import { BackupManager, LocalBackupStorage } from '../modules/backup.ts';
import {
  BASELINE_MIGRATION_1_0_0,
  BULK_ATTENDANCE_MIGRATION_1_2_0,
  MENU_PERMISSIONS_MIGRATION_1_1_0,
  MigrationRunner,
} from '../modules/migrations.ts';
import { UpdateManager } from '../modules/updates.ts';
import { MemoryStore, ensureDefaultAdminSeed } from '../store.ts';

test('U4: schema-diff generates numbered up/down skeletons + expand-contract warnings, and release packager builds signed v1.6.0 applied cleanly on v1.5.0 without data loss', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-u4-release-'));
  try {
    // 1. Run schema-diff between 1.5.0 and 1.6.0 snapshots
    const diff = diffSchemaSnapshots(
      {
        version: '1.5.0',
        collections: {
          employees: { fields: { id: { type: 'string' }, fullName: { type: 'string' }, legacyCode: { type: 'string' } } },
        },
      },
      {
        version: '1.6.0',
        collections: {
          employees: { fields: { id: { type: 'string' }, fullName: { type: 'string' }, emergencyPhone: { type: 'string', default: '' } } },
        },
      },
      { startingSeq: 7, targetVersion: '1.6.0' },
    );

    assert.equal(diff.serializedMigrations.length, 2);
    assert.equal(diff.serializedMigrations[0].id, '0007_add_employees_emergencyphone');
    assert.equal(diff.serializedMigrations[0].kind, 'additive_field');
    assert.ok(diff.warnings.some((w) => /legacyCode/.test(w)), 'Expected expand-contract warning when field removed');
    assert.match(diff.typeScriptSkeleton, /createAdditiveFieldMigration/);

    // 2. Build signed v1.6.0 release package using offline ephemeral Ed25519 key
    const keys = crypto.generateKeyPairSync('ed25519', {
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    const additiveOnly = diff.serializedMigrations.filter((m) => m.kind === 'additive_field');
    const built = buildSignedReleasePackage({
      version: '1.6.0',
      outDir: path.join(tmpDir, 'releases'),
      privateKeyPem: keys.privateKey,
      publicKeyPem: keys.publicKey,
      migrations: additiveOnly,
      newFeatureFlags: [
        {
          key: 'emergency_contacts_v2',
          labelEn: 'Emergency Contacts v2',
          labelAr: 'جهات الطوارئ ٢',
          description: 'Enables employee emergency phone cards',
          introducedIn: '1.6.0',
          defaultEnabled: false,
        },
      ],
      skipTests: true,
    });

    assert.ok(fs.existsSync(built.manifestPath));
    assert.ok(fs.existsSync(built.appBundlePath));
    assert.ok(fs.existsSync(built.migrationPackPath));
    assert.ok(fs.existsSync(built.checklistPath));
    const checklist = fs.readFileSync(built.checklistPath, 'utf8');
    assert.match(checklist, /Release v1\.6\.0 Operator Checklist/);
    assert.match(checklist, /0007_add_employees_emergencyphone/);

    // 3. Apply v1.6.0 package onto seeded v1.5.0 store and confirm existing data stays intact
    const store = new MemoryStore();
    const cipher = new FieldCipher(Buffer.alloc(32, 7), Buffer.alloc(32, 3));
    await ensureDefaultAdminSeed(store, cipher);
    const beforeCounts = await store.countCollections();

    const runner = new MigrationRunner(store, [
      BASELINE_MIGRATION_1_0_0,
      MENU_PERMISSIONS_MIGRATION_1_1_0,
      BULK_ATTENDANCE_MIGRATION_1_2_0,
    ]);
    await runner.runUp({ executedBy: 'baseline@example.com', targetVersion: '1.5.0' });

    const backups = new BackupManager({
      getStore: () => store,
      storage: new LocalBackupStorage(path.join(tmpDir, 'backups')),
      encryptionKey: 'u4-backup-key',
    });
    const updates = new UpdateManager({
      getStore: () => store,
      runner,
      backupManager: backups,
      publicKeyPem: keys.publicKey,
      stagingDir: path.join(tmpDir, 'staging'),
    });

    const verified = await updates.verifyAndStageUpload({
      pkg: built.pkg,
      uploadedBy: 'superadmin@example.com',
    });
    assert.equal(verified.preflight.compatible, true);
    assert.equal(verified.preflight.signatureVerified, true);

    const job = await updates.applyVerifiedRelease({
      releaseId: verified.releaseId,
      executedBy: 'superadmin@example.com',
      enableMaintenanceMode: false,
      rolloutMode: 'all_companies',
    });
    assert.equal(job.status, 'completed');
    assert.equal(updates.getActiveCodeVersion(), '1.6.0');

    const afterCounts = await store.countCollections();
    assert.equal(afterCounts.companies, beforeCounts.companies);
    assert.equal(afterCounts.employees, beforeCounts.employees);
    assert.equal(afterCounts.attendance, beforeCounts.attendance);

    const employees = (await store.exportAllCollections()).employees;
    assert.ok(employees.every((e) => e.emergencyPhone === ''));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
