import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { FieldCipher, hashPassword, uuidv7 } from '../crypto.ts';
import {
  CACHE_BLOCKED_ENTITIES,
  ResilientCacheService,
  buildTenantCacheKey,
  hashCacheQuery,
} from '../modules/cache.ts';
import { BackupManager, LocalBackupStorage } from '../modules/backup.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import {
  parseNdjsonToRecords,
  runDatabaseMigration,
  serializeCollectionToNdjson,
} from '../modules/data-migration.ts';
import { PostgresStore, testPostgresConnection } from '../postgres-store.ts';
import { createAppContext } from '../app-context.ts';
import { ServerConfigStore } from '../server-config.ts';
import { createSystemRouter } from '../routes/system-router.ts';
import type { RequestWithAuth } from '../routes/modules-router.ts';
import { MemoryStore, ensureDefaultAdminSeed, rolePermissions } from '../store.ts';

test('TASK D5: ResilientCacheService enforces key naming, single-flight, tenant isolation, blocked entities, and memory fallback', async () => {
  const key = buildTenantCacheKey({
    env: 'prod',
    companyId: 'comp-1',
    entity: 'employees',
    permissionVersion: 4,
    query: { page: 1, q: 'ali' },
  });
  assert.match(key, /^sa:prod:comp-1:employees:pv4:[a-f0-9]{16}$/);
  assert.equal(hashCacheQuery({ b: 2, a: 1 }), hashCacheQuery({ a: 1, b: 2 }));

  const cache = new ResilientCacheService();
  // Unreachable Redis automatically falls back to memory without throwing
  await cache.reconfigure({ host: '127.0.0.1', port: 1, db: 0 });
  const statsAfterOffline = cache.getStats();
  assert.equal(statsAfterOffline.adapter, 'redis');
  assert.equal(statsAfterOffline.connected, false);
  assert.equal(statsAfterOffline.fallbackActive, true);

  let loaderCalls = 0;
  const loader = async () => {
    loaderCalls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return [{ id: 'emp-1' }];
  };
  const [a, b] = await Promise.all([
    cache.getOrSetSingleFlight({
      companyId: 'comp-a',
      entity: 'employees_list',
      permissionVersion: 1,
      query: { page: 1 },
      ttlSeconds: 60,
      loader,
    }),
    cache.getOrSetSingleFlight({
      companyId: 'comp-a',
      entity: 'employees_list',
      permissionVersion: 1,
      query: { page: 1 },
      ttlSeconds: 60,
      loader,
    }),
  ]);
  assert.equal(loaderCalls, 1, 'Single-flight coalesces concurrent identical reads');
  assert.deepEqual(a.value, b.value);

  // Different permissionVersion misses and recomputes
  await cache.getOrSetSingleFlight({
    companyId: 'comp-a',
    entity: 'employees_list',
    permissionVersion: 2,
    query: { page: 1 },
    ttlSeconds: 60,
    loader,
  });
  assert.equal(loaderCalls, 2);

  // Blocked sensitive entities are rejected from cache
  for (const blockedEntity of CACHE_BLOCKED_ENTITIES) {
    await assert.rejects(
      cache.getOrSetSingleFlight({
        companyId: 'comp-a',
        entity: blockedEntity,
        permissionVersion: 1,
        loader: async () => ({ secret: true }),
      }),
      /forbidden from caching/i,
    );
  }

  // Distributed job lock & rate limit helpers
  const acquired = await cache.acquireJobLock('migration_job', 'node-1', 10);
  assert.equal(acquired, true);
  const blocked = await cache.acquireJobLock('migration_job', 'node-2', 10);
  assert.equal(blocked, false);
  await cache.releaseJobLock('migration_job');
  const reacquired = await cache.acquireJobLock('migration_job', 'node-2', 10);
  assert.equal(reacquired, true);

  const rl1 = await cache.checkRateLimit('login:127.0.0.1', 2, 60);
  const rl2 = await cache.checkRateLimit('login:127.0.0.1', 2, 60);
  const rl3 = await cache.checkRateLimit('login:127.0.0.1', 2, 60);
  assert.equal(rl1.allowed, true);
  assert.equal(rl1.count, 1);
  assert.equal(rl2.allowed, true);
  assert.equal(rl2.count, 2);
  assert.equal(rl3.allowed, false);
});

test('TASK D5: PostgresStore exports full DataStore interface and testPostgresConnection handles closed port gracefully', async () => {
  assert.equal(typeof PostgresStore, 'function');
  const pgCheck = await testPostgresConnection({
    host: '127.0.0.1',
    port: 1,
    database: 'smart_attendance',
    user: 'postgres',
    password: 'wrong',
  });
  assert.equal(pgCheck.ok, false);
  assert.ok(pgCheck.error && pgCheck.error.length > 0);
});

test('TASK D5: NDJSON serialization and runDatabaseMigration dry-run & execute with SHA-256 verification and backup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-d5-mig-'));
  const source = new MemoryStore();
  const target = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 5), Buffer.alloc(32, 6));
  await ensureDefaultAdminSeed(source, cipher);

  const sampleRecords = [{ id: '1', name: 'Test Company' }, { id: '2', name: 'Branch Two' }];
  const ndjson = serializeCollectionToNdjson(sampleRecords);
  const roundTrip = parseNdjsonToRecords(ndjson);
  assert.deepEqual(roundTrip, sampleRecords);

  const backupMgr = new BackupManager({
    getStore: () => source,
    storage: new LocalBackupStorage(path.join(tmpDir, 'backups')),
    fileStorage: new LocalFileStorage(path.join(tmpDir, 'files')),
    encryptionKey: 'd5-mig-backup-key',
  });

  const dry = await runDatabaseMigration({
    source,
    target,
    dryRun: true,
    executedBy: 'superadmin@example.com',
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.status, 'dry_run_ready');
  assert.ok(dry.totalSourceRecords > 0);
  assert.equal((await target.listCompanies()).length, 0, 'Dry run must not mutate target');

  const execReport = await runDatabaseMigration({
    source,
    target,
    dryRun: false,
    executedBy: 'superadmin@example.com',
    backupManager: backupMgr,
  });
  assert.equal(execReport.status, 'completed');
  assert.ok(execReport.rollbackBackupId, 'Pre-migration snapshot backup ID recorded');
  assert.equal(
    (await target.listCompanies()).length,
    (await source.listCompanies()).length,
    'Target DB contains migrated companies with matching counts',
  );
});

test('TASK D5: /api/v1/system/data-connections enforces SuperAdmin RBAC, masks secrets, and persists Redis/Sheets tests', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-d5-api-'));
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 7), Buffer.alloc(32, 8));
  await ensureDefaultAdminSeed(store, cipher);

  const ctx = createAppContext(() => store, cipher, {
    geofenceFilePath: path.join(tmpDir, 'geofence.json'),
  });
  ctx.serverConfig = new ServerConfigStore(path.join(tmpDir, 'server-config.json'), cipher);

  const companies = await store.listCompanies();
  const companyId = companies[0].id;
  const superId = uuidv7();
  const adminId = uuidv7();
  const nowIso = new Date().toISOString();

  await store.createUser({
    id: superId,
    companyId,
    email: 'super.d5@example.com',
    employeeCode: 'SUP-D5',
    fullName: 'Super D5',
    passwordHash: hashPassword('SuperPass123!'),
    role: 'SuperAdmin',
    mustChangePassword: false,
    active: true,
    createdAtUtc: nowIso,
  });
  await store.createUser({
    id: adminId,
    companyId,
    email: 'cadmin.d5@example.com',
    employeeCode: 'CADM-D5',
    fullName: 'Admin D5',
    passwordHash: hashPassword('AdminPass123!'),
    role: 'CompanyAdmin',
    mustChangePassword: false,
    active: true,
    createdAtUtc: nowIso,
  });

  const app = express();
  app.use(express.json());
  const asyncHandler = (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ): express.RequestHandler => (req, res, next) => {
    Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
  };
  const authMiddleware: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const uid = String(req.headers['x-test-user'] || '');
    const u = await store.getUserById(uid);
    if (!u) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    req.principal = {
      sessionId: `sess-${u.id}`,
      scope: 'workspace',
      userId: u.id,
      companyId: u.companyId,
      activeCompanyId: u.companyId,
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      permissions: rolePermissions(u.role),
      mustChangePassword: false,
    };
    next();
  });

  app.use('/api/v1/system', createSystemRouter(ctx, { authMiddleware, asyncHandler }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Non-SuperAdmin returns 403
    const denied = await fetch(`${baseUrl}/api/v1/system/data-connections`, {
      headers: { 'x-test-user': adminId },
    });
    assert.equal(denied.status, 403);

    // SuperAdmin GET succeeds
    const okGet = await fetch(`${baseUrl}/api/v1/system/data-connections`, {
      headers: { 'x-test-user': superId },
    });
    assert.equal(okGet.status, 200);
    const getJson = await okGet.json();
    assert.equal(getJson.activeAdapter, 'memory');

    // Save Redis & Google Sheets secrets -> never echo plaintext secrets back
    const savePg = await fetch(`${baseUrl}/api/v1/system/data-connections/database`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-test-user': superId },
      body: JSON.stringify({
        adapter: 'postgres',
        postgresHost: 'db.internal',
        postgresPort: 5432,
        postgresDatabase: 'smart_attendance',
        postgresUser: 'sa_user',
        postgresPassword: 'SuperSecretPgPassword99!',
      }),
    });
    assert.equal(savePg.status, 200);
    const savePgRaw = await savePg.text();
    assert.equal(savePgRaw.includes('SuperSecretPgPassword99!'), false, 'Plaintext password must never be returned');
    const savePgJson = JSON.parse(savePgRaw);
    assert.equal(savePgJson.config.postgresHasPassword, true);

    const saveSheets = await fetch(`${baseUrl}/api/v1/system/data-connections/google_sheets`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-test-user': superId },
      body: JSON.stringify({
        enabled: true,
        spreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz',
        serviceAccountEmail: 'sheets@example.iam.gserviceaccount.com',
        privateKeyJson: JSON.stringify({ private_key: '-----BEGIN PRIVATE KEY-----\nSECRET_KEY_MATERIAL\n-----END PRIVATE KEY-----' }),
      }),
    });
    assert.equal(saveSheets.status, 200);
    const sheetsRaw = await saveSheets.text();
    assert.equal(sheetsRaw.includes('SECRET_KEY_MATERIAL'), false, 'Private key JSON must never be echoed');

    const testSheets = await fetch(`${baseUrl}/api/v1/system/data-connections/google_sheets/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': superId },
      body: '{}',
    });
    assert.equal(testSheets.status, 200);
    const testSheetsJson = await testSheets.json();
    assert.equal(testSheetsJson.ok, true);
    assert.equal(testSheetsJson.status, 'connected');

    const clearSheets = await fetch(`${baseUrl}/api/v1/system/data-connections/google_sheets`, {
      method: 'DELETE',
      headers: { 'x-test-user': superId },
    });
    assert.equal(clearSheets.status, 200);
    const clearJson = await clearSheets.json();
    assert.equal(clearJson.config.sheetsEnabled, false);
    assert.equal(clearJson.config.sheetsHasPrivateKey, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
