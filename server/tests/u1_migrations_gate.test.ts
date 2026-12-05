import test from 'node:test';
import assert from 'node:assert/strict';
import { FieldCipher as RealFieldCipher } from '../crypto.ts';
import { MemoryStore, ensureDefaultAdminSeed as seedAdmin } from '../store.ts';
import {
  BASELINE_MIGRATION_1_0_0,
  MigrationRunner,
  createAdditiveFieldMigration,
  evaluateStartupGate,
} from '../modules/migrations.ts';

test('U1: baseline 0001_baseline_1_0_0 records schema 1.0.0 without altering or dropping existing live data', async () => {
  const store = new MemoryStore();
  const cipher = new RealFieldCipher(Buffer.alloc(32, 3), Buffer.alloc(32, 4));
  await seedAdmin(store, cipher);

  const beforeSnap = await store.exportAllCollections();
  const runner = new MigrationRunner(store, [BASELINE_MIGRATION_1_0_0]);

  const dry = await runner.runUp({ dryRun: true, executedBy: 'test' });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.dryRunReports.length, 1);
  assert.equal(dry.dryRunReports[0].result.affectedCount, 0);

  const applied = await runner.runUp({ executedBy: 'superadmin@example.com' });
  assert.equal(applied.appliedCount, 1);
  assert.equal(applied.schemaVersion, '1.0.0');

  const afterSnap = await store.exportAllCollections();
  assert.deepEqual(afterSnap.companies, beforeSnap.companies);
  assert.deepEqual(afterSnap.employees, beforeSnap.employees);
  assert.deepEqual(afterSnap.worksites, beforeSnap.worksites);
  assert.deepEqual(afterSnap.attendance, beforeSnap.attendance);

  // Idempotent re-run applies 0 migrations
  const reRun = await runner.runUp({ executedBy: 'superadmin@example.com' });
  assert.equal(reRun.appliedCount, 0);
});

test('U1: batched migration resumes cleanly after crash, rejects tampered checksums, enforces distributed lock, and supports down rollback', async () => {
  const store = new MemoryStore();
  const cipher = new RealFieldCipher(Buffer.alloc(32, 5), Buffer.alloc(32, 6));
  await seedAdmin(store, cipher);

  const addBadgeMig = createAdditiveFieldMigration({
    id: '0002_add_employee_badge_tier',
    version: '1.1.0',
    name: 'add_employee_badge_tier',
    description: 'Expand employees with optional badgeTier default=standard',
    collection: 'employees',
    fieldName: 'badgeTier',
    defaultValue: 'standard',
    batchSize: 1,
  });

  const runner = new MigrationRunner(store, [BASELINE_MIGRATION_1_0_0, addBadgeMig]);
  await runner.runUp({ executedBy: 'superadmin@example.com', targetVersion: '1.0.0' });

  // Dry run reports exact count of employees missing badgeTier
  const employeesBefore = (await store.exportAllCollections()).employees ?? [];
  assert.ok(employeesBefore.length >= 2);
  const dry = await runner.dryRunPending();
  assert.equal(dry.length, 1);
  assert.equal(dry[0].result.affectedCount, employeesBefore.length);

  // Distributed lock prevents concurrent second runner
  const locked = await store.acquireMigrationLock('schema_migrations_lock', 'instance-A', 60_000);
  assert.equal(locked, true);
  await assert.rejects(
    () => runner.runUp({ executedBy: 'instance-B', ownerId: 'instance-B' }),
    /holds the schema migration lock/i,
  );
  await store.releaseMigrationLock('schema_migrations_lock', 'instance-A');

  // Simulate crash after 1 batch of size 1
  await assert.rejects(
    () => runner.runUp({ executedBy: 'superadmin@example.com', batchSize: 1, maxBatchesPerMigration: 1 }),
    /interruption/i,
  );
  const partialRec = (await store.listSchemaMigrations()).find((r) => r.id === '0002_add_employee_badge_tier');
  assert.equal(partialRec?.status, 'failed');
  assert.equal(partialRec?.cursorState, '1');

  // Resume from saved checkpoint finishes cleanly
  const resumed = await runner.runUp({ executedBy: 'superadmin@example.com', batchSize: 1 });
  assert.equal(resumed.appliedCount, 1);
  assert.equal(resumed.schemaVersion, '1.1.0');
  const employeesAfter = (await store.exportAllCollections()).employees ?? [];
  assert.ok(employeesAfter.every((e) => e.badgeTier === 'standard'));

  // Edited old migration checksum is rejected
  const editedMig = createAdditiveFieldMigration({
    id: '0002_add_employee_badge_tier',
    version: '1.1.0',
    name: 'add_employee_badge_tier',
    description: 'Tampered default value',
    collection: 'employees',
    fieldName: 'badgeTier',
    defaultValue: 'vip',
    batchSize: 1,
  });
  const tamperedRunner = new MigrationRunner(store, [BASELINE_MIGRATION_1_0_0, editedMig]);
  await assert.rejects(
    () => tamperedRunner.runUp({ executedBy: 'superadmin@example.com' }),
    /checksum mismatch/i,
  );

  // Down rollback reverts field without losing employees
  const downRes = await runner.runDown({ targetVersion: '1.0.0', executedBy: 'superadmin@example.com', batchSize: 2 });
  assert.equal(downRes.rolledBackCount, 1);
  assert.equal(downRes.schemaVersion, '1.0.0');
  const employeesRolledBack = (await store.exportAllCollections()).employees ?? [];
  assert.equal(employeesRolledBack.length, employeesBefore.length);
  assert.ok(employeesRolledBack.every((e) => !('badgeTier' in e)));
});

test('U1: startup gate serves maintenance when schema older than code and refuses start when schema newer than code', async () => {
  const store = new MemoryStore();
  const cipher = new RealFieldCipher(Buffer.alloc(32, 7), Buffer.alloc(32, 8));
  await seedAdmin(store, cipher);

  const futureMig = createAdditiveFieldMigration({
    id: '0002_future_v1_2_0',
    version: '1.2.0',
    name: 'future_v1_2_0',
    description: 'Additive field for 1.2.0',
    collection: 'companies',
    fieldName: 'futureTag',
    defaultValue: 'v1.2',
  });
  const runner = new MigrationRunner(store, [BASELINE_MIGRATION_1_0_0, futureMig]);

  // Production with no schema_state yet -> maintenance (does not silently run migrations)
  const uninitializedGate = await evaluateStartupGate({
    store,
    runner: new MigrationRunner(store, [BASELINE_MIGRATION_1_0_0]),
    codeVersion: '1.0.0',
    isProduction: true,
    strictGate: true,
    autoBaselineInNonProd: false,
  });
  assert.equal(uninitializedGate.status, 'maintenance');
  assert.equal(uninitializedGate.reason, 'SCHEMA_NOT_INITIALIZED');

  // DB at 1.0.0, code at 1.2.0 -> maintenance
  await runner.runUp({ executedBy: 'ops@example.com', targetVersion: '1.0.0' });
  const olderSchemaGate = await evaluateStartupGate({
    store,
    runner,
    codeVersion: '1.2.0',
    isProduction: true,
    strictGate: true,
  });
  assert.equal(olderSchemaGate.status, 'maintenance');
  assert.equal(olderSchemaGate.reason, 'SCHEMA_OLDER_THAN_CODE');

  // DB at 1.2.0, older code 1.0.0 -> refuse_start
  await runner.runUp({ executedBy: 'ops@example.com' });
  const newerSchemaGate = await evaluateStartupGate({
    store,
    runner: new MigrationRunner(store, [BASELINE_MIGRATION_1_0_0]),
    codeVersion: '1.0.0',
    isProduction: true,
    strictGate: true,
  });
  assert.equal(newerSchemaGate.status, 'refuse_start');
  assert.equal(newerSchemaGate.reason, 'SCHEMA_NEWER_THAN_CODE');
});
