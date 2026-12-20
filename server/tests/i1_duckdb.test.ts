import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildSafeDuckDbOptions,
  createDefaultLocalStore,
  DuckDbStore,
  execDuckDbQuery,
} from '../duckdb-store.ts';
import { setDuckDbLoaderOverrideForTests } from '../modules/duckdb-loader.ts';
import {
  BASELINE_MIGRATION_1_0_0,
  MENU_PERMISSIONS_MIGRATION_1_1_0,
  MigrationRunner,
} from '../modules/migrations.ts';
import { ReportingStore, runReportingBenchmark } from '../modules/reporting-store.ts';
import {
  createDuckDbVaultBackup,
  listDuckDbBackups,
  restoreDuckDbVaultBackup,
} from '../modules/duckdb-backup.ts';
import { DocumentVaultService } from '../modules/document-vault.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import { MemoryStore, type AttendanceRecord, type Company, type EmployeeRecord, type User, type WorkSite } from '../store.ts';

function makeCompany(id: string, slug: string, code: string): Company {
  const now = new Date().toISOString();
  return {
    id,
    slug,
    code,
    name: `Company ${code}`,
    defaultTimezone: 'Asia/Riyadh',
    enabledModules: ['attendance', 'onboarding'],
    createdAtUtc: now,
    updatedAtUtc: now,
  } as Company;
}

function makeUser(id: string, companyId: string, email: string, code: string): User {
  return {
    id,
    companyId,
    email,
    employeeCode: code,
    fullName: `User ${code}`,
    passwordHash: 'hash:test',
    role: 'Employee',
    active: true,
    mustChangePassword: false,
    createdAtUtc: new Date().toISOString(),
  } as User;
}

function makeWorkSite(id: string, companyId: string, name: string): WorkSite {
  return {
    id,
    companyId,
    name,
    latitude: 24.7136,
    longitude: 46.6753,
    radiusMeters: 200,
    active: true,
    siteType: 'office',
    createdAtUtc: new Date().toISOString(),
  } as WorkSite;
}

function makeEmployee(id: string, companyId: string, userId: string, workSiteId: string, dept: string, code: string): EmployeeRecord {
  return {
    id,
    companyId,
    userId,
    employeeCode: code,
    email: `${code.toLowerCase()}@example.com`,
    fullName: `Employee ${code}`,
    workSiteId,
    department: dept,
    nationalIdHash: `nid_${id}`,
    mobileHash: `mob_${id}`,
    active: true,
    createdAtUtc: new Date().toISOString(),
  } as EmployeeRecord;
}

function makeAttendance(
  id: string,
  companyId: string,
  employeeId: string,
  workSiteId: string,
  checkInUtc: string,
  checkOutUtc?: string,
  flagCode?: string,
  updatedAtUtc?: string,
): AttendanceRecord {
  return {
    id,
    companyId,
    employeeId,
    workSiteId,
    checkInUtc,
    checkOutUtc,
    flagCode,
    updatedAtUtc: updatedAtUtc || checkOutUtc || checkInUtc,
  } as unknown as AttendanceRecord;
}

test('DuckDB security flags are enforced and external file access is blocked', async () => {
  const safe = buildSafeDuckDbOptions({ memoryLimit: '128MB', threads: 2 });
  assert.equal(safe.options.allow_unsigned_extensions, 'false');
  assert.equal(safe.options.autoinstall_known_extensions, 'false');
  assert.equal(safe.options.autoload_known_extensions, 'false');
  assert.equal(safe.options.enable_external_access, 'false');

  const store = await DuckDbStore.create({ mode: 'memory', memoryLimit: '128MB', threads: 2 });
  try {
    await assert.rejects(
      async () => {
        await store.runReadQuery("SELECT * FROM read_csv('/etc/passwd')");
      },
      /Permission Error|external|Cannot access/i,
    );
  } finally {
    await store.close();
  }
});

test('DuckDB adapter fulfills DataStore contract, transactions, and tenant isolation', async () => {
  const store = await DuckDbStore.create({ mode: 'memory' });
  try {
    assert.equal(store.adapterName, 'duckdb');
    assert.equal(await store.ping(), true);

    const c1 = makeCompany('c1', 'alpha', 'ALP');
    const c2 = makeCompany('c2', 'beta', 'BET');
    await store.createCompany(c1);
    await store.createCompany(c2);
    assert.equal((await store.listCompanies()).length, 2);
    assert.equal((await store.findCompanyByCode('alp'))?.id, 'c1');

    const u1 = makeUser('u1', 'c1', 'alice@alpha.test', 'E001');
    await store.createUser(u1);
    assert.equal((await store.findUserByCompanyIdentifier('c1', 'E001'))?.id, 'u1');
    assert.equal(await store.findUserByCompanyIdentifier('c2', 'E001'), null);

    await store.updateUserLanguagePreference('u1', 'ar');
    assert.equal((await store.getUserById('u1'))?.languagePreference, 'ar');

    const ws1 = makeWorkSite('ws1', 'c1', 'HQ Site');
    await store.createWorkSite(ws1);
    assert.equal((await store.listWorkSites('c1')).length, 1);
    assert.equal((await store.listWorkSites('c2')).length, 0);

    const e1 = makeEmployee('e1', 'c1', 'u1', 'ws1', 'Engineering', 'E001');
    await store.createEmployee(e1);
    assert.equal(await store.hasDuplicateEmployee('c1', 'nid_e1', 'other@x.com'), true);
    assert.equal(await store.hasDuplicateEmployee('c2', 'nid_e1', 'other@x.com'), false);

    const a1 = makeAttendance('a1', 'c1', 'e1', 'ws1', '2026-01-10T08:00:00.000Z');
    await store.createAttendance(a1);
    assert.equal((await store.findOpenAttendance('c1', 'e1'))?.id, 'a1');
    await store.updateAttendance({ ...a1, checkOutUtc: '2026-01-10T17:00:00.000Z' });
    assert.equal(await store.findOpenAttendance('c1', 'e1'), null);

    // Transaction rollback check
    await assert.rejects(async () => {
      await store.withTransaction!(async () => {
        await store.createWorkSite(makeWorkSite('ws_rb', 'c1', 'Rollback Site'));
        throw new Error('force rollback');
      });
    }, /force rollback/);
    assert.equal(await store.getWorkSiteById('c1', 'ws_rb'), null);

    // Audit log check
    await store.appendAudit({
      companyId: 'c1',
      actorUserId: 'u1',
      actorRole: 'SuperAdmin',
      action: 'test.action',
      targetType: 'company',
      targetId: 'c1',
      summary: 'Contract audit test',
    });
    const page = await store.queryAudit({ companyId: 'c1', limit: 10 });
    assert.equal(page.items.length, 1);
    assert.equal((await store.queryAudit({ companyId: 'c2', limit: 10 })).items.length, 0);

    // Location ping & purge
    await store.saveLocationPing({
      id: 'lp1',
      companyId: 'c1',
      employeeId: 'e1',
      userId: 'u1',
      workSiteId: 'ws1',
      latitude: 24.71,
      longitude: 46.67,
      capturedAtUtc: '2025-01-01T00:00:00.000Z',
      receivedAtUtc: '2025-01-01T00:00:01.000Z',
    });
    assert.equal((await store.listLocationPings('c1')).length, 1);
    assert.equal(await store.purgeLocationPingsBefore('c1', '2026-01-01T00:00:00.000Z'), 1);

    // Raw schema inspection reports compatible baselined/app tables
    const raw = await store.inspectRawSchema();
    assert.equal(raw.hasAppTables, true);
  } finally {
    await store.close();
  }
});

test('DuckDB write queue serializes parallel writes and reads run concurrently', async () => {
  const store = await DuckDbStore.create({ mode: 'memory' });
  try {
    const c1 = makeCompany('c1', 'par', 'PAR');
    await store.createCompany(c1);

    const writeCount = 30;
    await Promise.all(
      Array.from({ length: writeCount }, (_, i) =>
        store.createWorkSite(makeWorkSite(`ws_${i}`, 'c1', `Site ${i}`)),
      ),
    );

    const parallelReads = await Promise.all(
      Array.from({ length: 12 }, () => store.listWorkSites('c1')),
    );
    for (const sites of parallelReads) {
      assert.equal(sites.length, writeCount);
    }
  } finally {
    await store.close();
  }
});

test('DuckDB file mode persists data across restart with CHECKPOINT', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duckdb-persist-'));
  const filePath = path.join(tmpDir, 'test.duckdb');
  try {
    const s1 = await DuckDbStore.create({ mode: 'file', filePath, checkpointEveryWrites: 2 });
    await s1.createCompany(makeCompany('c_file', 'persist', 'PRS'));
    await s1.createWorkSite(makeWorkSite('ws_file', 'c_file', 'Persisted HQ'));
    await s1.checkpoint();
    await s1.close();

    assert.equal(fs.existsSync(filePath), true);

    const s2 = await DuckDbStore.create({ mode: 'file', filePath });
    try {
      const comp = await s2.getCompanyById('c_file');
      assert.equal(comp?.code, 'PRS');
      const sites = await s2.listWorkSites('c_file');
      assert.equal(sites.length, 1);
      assert.equal(sites[0].name, 'Persisted HQ');
    } finally {
      await s2.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Migrations baseline 1.0.0 and 1.1.0 menu permissions pass and are idempotent on DuckDB', async () => {
  const store = await DuckDbStore.create({ mode: 'memory' });
  try {
    await store.createCompany(makeCompany('c_mig', 'migco', 'MIG'));
    const runner = new MigrationRunner(store, [BASELINE_MIGRATION_1_0_0, MENU_PERMISSIONS_MIGRATION_1_1_0]);

    const first = await runner.runUp({ executedBy: 'test@example.com' });
    assert.equal(first.appliedCount, 2);

    const comp = await store.getCompanyById('c_mig');
    assert.equal(comp?.menuVersion, '1.1.0');
    assert.ok(comp?.enabledModules?.includes('assets'));

    const second = await runner.runUp({ executedBy: 'test@example.com' });
    assert.equal(second.appliedCount, 0);
  } finally {
    await store.close();
  }
});

test('Compressed DuckDB backups round-trip restore and enforce keep-last-7 retention', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duckdb-vault-'));
  const store = await DuckDbStore.create({ mode: 'memory' });
  try {
    const fileStorage = new LocalFileStorage(path.join(tmpDir, 'uploads'));
    const vault = new DocumentVaultService({
      getStore: () => store,
      localFileStorage: () => fileStorage,
    });
    const c1 = makeCompany('c_bk', 'backupco', 'BKP');
    await store.createCompany(c1);
    await store.createWorkSite(makeWorkSite('ws_orig', 'c_bk', 'Original Site'));

    // Create 9 backups — only the latest 7 should remain active
    let latestBackupId = '';
    for (let i = 0; i < 9; i++) {
      const res = await createDuckDbVaultBackup({
        store,
        dataStore: store,
        documentVault: vault,
        companyId: 'c_bk',
        uploaderUserId: 'u_admin',
      });
      latestBackupId = res.backup.id;
    }

    const activeBackups = await listDuckDbBackups(store, 'c_bk');
    assert.equal(activeBackups.length, 7);

    // Mutate live data after backup, then restore
    await store.createWorkSite(makeWorkSite('ws_extra', 'c_bk', 'Temporary Extra Site'));
    assert.equal((await store.listWorkSites('c_bk')).length, 2);

    const restoreRes = await restoreDuckDbVaultBackup({
      store,
      dataStore: store,
      documentVault: vault,
      companyId: 'c_bk',
      backupId: latestBackupId,
    });
    assert.ok(restoreRes.restoredRows > 0);
    assert.equal((await store.listWorkSites('c_bk')).length, 1);
    assert.equal((await store.listWorkSites('c_bk'))[0].id, 'ws_orig');
  } finally {
    await store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createDefaultLocalStore falls back to MemoryStore when @duckdb/node-api cannot load', async () => {
  setDuckDbLoaderOverrideForTests(() => {
    throw new Error('simulated missing native binary');
  });
  try {
    const res = await createDefaultLocalStore({ mode: 'memory' });
    assert.equal(res.usedFallback, true);
    assert.equal(res.store.adapterName, 'memory');
    assert.match(res.warning || '', /simulated missing native binary/i);
  } finally {
    setDuckDbLoaderOverrideForTests(null);
  }
});

test('ReportingStore handles incremental sync, edits, deletes, company isolation, and staleness fallback', async () => {
  const mainDb = new MemoryStore();
  const c1 = makeCompany('c1', 'r1', 'R1');
  const c2 = makeCompany('c2', 'r2', 'R2');
  await mainDb.createCompany(c1);
  await mainDb.createCompany(c2);

  const e1 = makeEmployee('e1', 'c1', 'u1', 'ws1', 'Ops', 'E1');
  const e2 = makeEmployee('e2', 'c2', 'u2', 'ws2', 'Fin', 'E2');
  await mainDb.createEmployee(e1);
  await mainDb.createEmployee(e2);

  await mainDb.createAttendance(
    makeAttendance('a1', 'c1', 'e1', 'ws1', '2026-02-01T08:00:00.000Z', '2026-02-01T18:00:00.000Z', 'LATE', '2026-02-01T18:05:00.000Z'),
  );
  await mainDb.createAttendance(
    makeAttendance('a2', 'c1', 'e1', 'ws1', '2026-02-02T08:00:00.000Z', '2026-02-02T16:00:00.000Z', undefined, '2026-02-02T16:05:00.000Z'),
  );
  await mainDb.createAttendance(
    makeAttendance('b1', 'c2', 'e2', 'ws2', '2026-02-01T08:00:00.000Z', '2026-02-01T16:00:00.000Z', undefined, '2026-02-01T16:05:00.000Z'),
  );

  const rpt = new ReportingStore({
    getStore: () => mainDb,
    getEnabled: () => true,
    getMaxStalenessSeconds: () => 300,
  });

  try {
    await rpt.syncAllCompanies();
    const s1 = await rpt.queryAttendanceSummary({ companyId: 'c1' });
    assert.equal(s1.meta.dataSource, 'duckdb');
    assert.match(s1.meta.dataAsOfLabel, /^\d{2}:\d{2}$/);
    assert.equal(s1.totals.records, 2);
    assert.equal(s1.totals.lateCount, 1);
    assert.equal(s1.totals.overtimeMinutes, 120);

    // Company isolation: c2 sees only its 1 row
    const s2 = await rpt.queryAttendanceSummary({ companyId: 'c2' });
    assert.equal(s2.totals.records, 1);

    // Edit an existing record (remove LATE, add more hours) and sync incrementally
    await mainDb.updateAttendance(
      makeAttendance('a1', 'c1', 'e1', 'ws1', '2026-02-01T08:00:00.000Z', '2026-02-01T19:00:00.000Z', undefined, '2026-02-03T10:00:00.000Z'),
    );
    await rpt.syncCompany('c1');
    const afterEdit = await rpt.queryAttendanceSummary({ companyId: 'c1' });
    assert.equal(afterEdit.totals.lateCount, 0);
    assert.equal(afterEdit.totals.overtimeMinutes, 180);

    // Delete a record via clearCollections/reimport and confirm reconciliation removes it
    const remaining = (await mainDb.listAttendance('c1')).filter((r) => r.id !== 'a2');
    await mainDb.importCollectionRecords('attendance', remaining as unknown as Record<string, unknown>[], {
      mode: 'replace',
      companyIdFilter: 'c1',
    });
    await rpt.syncCompany('c1');
    const afterDelete = await rpt.queryAttendanceSummary({ companyId: 'c1' });
    assert.equal(afterDelete.totals.records, 1);

    // Simulate stale watermark -> automatic fallback to main DB
    await rpt.setWatermarkTimestampForTests('c1', '2020-01-01T00:00:00.000Z');
    const staleRes = await rpt.queryAttendanceSummary({ companyId: 'c1' });
    assert.equal(staleRes.meta.dataSource, 'main_db');
    assert.equal(staleRes.meta.staleFallbackReason, 'stale');
  } finally {
    await rpt.close();
  }
});

test('runReportingBenchmark runs synthetic workload and cleans up temp files', async () => {
  const result = await runReportingBenchmark({ rowCount: 10_000 });
  assert.equal(result.syntheticOnly, true);
  assert.equal(result.rowCount, 10_000);
  assert.equal(result.cleanedUp, true);
  assert.equal(result.metrics.length, 4);
  for (const m of result.metrics) {
    assert.equal(m.rowCountMatched, true);
    assert.ok(m.mainDbMs > 0);
    assert.ok(m.duckDbMs > 0);
  }
});
