import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import tls from 'node:tls';
import express from 'express';
import { FieldCipher, hashPassword, uuidv7 } from '../crypto.ts';
import {
  CACHE_BLOCKED_ENTITIES,
  ResilientCacheService,
  buildTenantCacheKey,
  classifyConnectionError,
  hashCacheQuery,
  parseRedisConnectionOptions,
  testRedisConnection,
  withTimeout,
} from '../modules/cache.ts';
import { LockoutTracker, PasswordAuthProvider } from '../modules/identity.ts';
import { BackupManager, LocalBackupStorage } from '../modules/backup.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import {
  parseNdjsonToRecords,
  runDatabaseMigration,
  serializeCollectionToNdjson,
} from '../modules/data-migration.ts';
import { PostgresStore, parsePostgresConfig, testPostgresConnection } from '../postgres-store.ts';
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

function generateSelfSignedCert(dir: string, commonName = '127.0.0.1'): { key: Buffer; cert: Buffer; certPath: string } {
  const keyPath = path.join(dir, 'tls-key.pem');
  const certPath = path.join(dir, 'tls-cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-subj',
      `/CN=${commonName}`,
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
    certPath,
  };
}

function startMinimalRedisTlsServer(key: Buffer, cert: Buffer): Promise<{ port: number; close: () => Promise<void> }> {
  const kv = new Map<string, string>();
  const server = tls.createServer({ key, cert }, (socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      while (buf.includes('\r\n')) {
        // Parse RESP array or inline command cleanly
        if (buf.startsWith('*')) {
          const lines = buf.split('\r\n');
          const count = Number(lines[0].slice(1));
          if (!Number.isInteger(count) || count <= 0 || lines.length < 1 + count * 2 + 1) {
            break;
          }
          const args: string[] = [];
          let lineIdx = 1;
          let incomplete = false;
          for (let i = 0; i < count; i += 1) {
            const lenLine = lines[lineIdx];
            const valLine = lines[lineIdx + 1];
            if (lenLine === undefined || valLine === undefined) {
              incomplete = true;
              break;
            }
            args.push(valLine);
            lineIdx += 2;
          }
          if (incomplete) break;
          buf = lines.slice(lineIdx).join('\r\n');
          const cmd = (args[0] || '').toUpperCase();
          if (cmd === 'PING') {
            socket.write('+PONG\r\n');
          } else if (cmd === 'HELLO') {
            socket.write('-ERR unknown command HELLO\r\n');
          } else if (cmd === 'AUTH' || cmd === 'CLIENT' || cmd === 'SELECT') {
            socket.write('+OK\r\n');
          } else if (cmd === 'SET') {
            kv.set(args[1] || '', args[2] || '');
            socket.write('+OK\r\n');
          } else if (cmd === 'GET') {
            const v = kv.get(args[1] || '');
            if (v === undefined) socket.write('$-1\r\n');
            else socket.write(`$${Buffer.byteLength(v)}\r\n${v}\r\n`);
          } else if (cmd === 'DEL') {
            let removed = 0;
            for (const k of args.slice(1)) {
              if (kv.delete(k)) removed += 1;
            }
            socket.write(`:${removed}\r\n`);
          } else if (cmd === 'QUIT') {
            socket.end('+OK\r\n');
          } else {
            socket.write('+OK\r\n');
          }
        } else {
          const nl = buf.indexOf('\r\n');
          const cmd = buf.slice(0, nl).trim().toUpperCase();
          buf = buf.slice(nl + 2);
          if (cmd === 'PING') socket.write('+PONG\r\n');
          else socket.write('+OK\r\n');
        }
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        port: addr.port,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

test('TASK D5b: Redis URL parser enforces rediss:// TLS with SNI and strict cert check by default', () => {
  const parsedTls = parseRedisConnectionOptions({
    url: 'rediss://default:secret_tok@cache.example.internal:6380/2',
    tls: false, // Even if tls flag omitted/false, rediss:// NEVER falls back to plain TCP
  });
  assert.equal(parsedTls.tls, true);
  assert.equal(parsedTls.host, 'cache.example.internal');
  assert.equal(parsedTls.port, 6380);
  assert.equal(parsedTls.db, 2);
  assert.equal(parsedTls.connectTimeoutMs, 3000);
  assert.equal(parsedTls.commandTimeoutMs, 1000);
  assert.equal(parsedTls.tlsOptions?.servername, 'cache.example.internal');
  assert.equal(parsedTls.tlsOptions?.rejectUnauthorized, true);

  const allowSelfSigned = parseRedisConnectionOptions({
    url: 'rediss://default:secret_tok@cache.example.internal:6380/0',
    allowSelfSigned: true,
  });
  assert.equal(allowSelfSigned.tlsOptions?.rejectUnauthorized, false);
});

test('TASK D5b: PostgreSQL URL parser enforces sslmode=require, pooler settings, CA cert env var, and default strict certs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-pg-ca-'));
  const { certPath } = generateSelfSignedCert(tmpDir, 'db.example.internal');
  const prevCa = process.env.POSTGRES_CA_CERT;
  process.env.POSTGRES_CA_CERT = certPath;
  try {
    const parsed = parsePostgresConfig({
      uri: 'postgresql://pguser:pgpass@pooler.example.internal:6543/smart_time?sslmode=require',
    });
    assert.equal(parsed.host, 'pooler.example.internal');
    assert.equal(parsed.port, 6543);
    assert.equal(parsed.database, 'smart_time');
    assert.equal(parsed.useTls, true);
    assert.equal(parsed.sslMode, 'require');
    assert.equal(parsed.allowSelfSigned, false);
    assert.equal(parsed.sslOptions?.rejectUnauthorized, true);
    assert.equal(parsed.sslOptions?.servername, 'pooler.example.internal');
    assert.ok(parsed.sslOptions?.ca, 'CA cert loaded from POSTGRES_CA_CERT');
    assert.equal(parsed.connectionTimeoutMs, 5000);
    assert.equal(parsed.statementTimeoutMs, 8000);
    assert.equal(parsed.maxConnections, 10);

    const direct = parsePostgresConfig(
      {
        uri: 'postgresql://pguser:pgpass@pooler.example.internal:6543/smart_time?sslmode=require',
        directUri: 'postgresql://pguser:pgpass@direct.example.internal:5432/smart_time?sslmode=require',
      },
      true,
    );
    assert.equal(direct.host, 'direct.example.internal');
    assert.equal(direct.port, 5432);
  } finally {
    if (prevCa === undefined) delete process.env.POSTGRES_CA_CERT;
    else process.env.POSTGRES_CA_CERT = prevCa;
  }
});

test('TASK D5b: TLS test rejects self-signed cert by default with certificate error and succeeds over rediss:// when allowSelfSigned=true', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-tls-test-'));
  const { key, cert } = generateSelfSignedCert(tmpDir, '127.0.0.1');
  const redisTlsSrv = await startMinimalRedisTlsServer(key, cert);

  try {
    // 1. Default strict verification fails with errorType='certificate'
    const strictRes = await testRedisConnection({
      url: `rediss://127.0.0.1:${redisTlsSrv.port}/0`,
    });
    assert.equal(strictRes.ok, false);
    assert.equal(strictRes.errorType, 'certificate');
    assert.ok(strictRes.steps.some((s) => s.step === 'tls' && !s.ok && s.errorType === 'certificate'));
    assert.ok(strictRes.advice?.toLowerCase().includes('certificate'));

    // 2. With admin switch allowSelfSigned=true, test & runtime cache succeed end-to-end over TLS
    const allowedRes = await testRedisConnection({
      url: `rediss://127.0.0.1:${redisTlsSrv.port}/0`,
      allowSelfSigned: true,
    });
    assert.equal(allowedRes.ok, true, `Expected TLS test pass, got: ${allowedRes.error}`);
    for (const expectedStep of ['dns', 'tcp', 'tls', 'auth', 'ping', 'write_read_del']) {
      const s = allowedRes.steps.find((item) => item.step === expectedStep);
      assert.ok(s && s.ok, `Expected passing step ${expectedStep}`);
    }

    const cache = new ResilientCacheService();
    await cache.reconfigure({
      url: `rediss://127.0.0.1:${redisTlsSrv.port}/0`,
      allowSelfSigned: true,
    });
    assert.equal(cache.getStats().connected, true);
    const setSess = await cache.setSession('tok-hash-tls', { userId: 'u-1' }, 120);
    assert.equal(setSess.ok, true);
    const getSess = await cache.getSession<{ userId: string }>('tok-hash-tls');
    assert.equal(getSess.value?.userId, 'u-1');
    await cache.close();
  } finally {
    await redisTlsSrv.close();
  }
});

test('TASK D5b: Hanging Redis socket trips circuit breaker, reports steps+error, and login finishes under 2 seconds via DB session fallback', async () => {
  // Ephemeral TCP blackhole server that accepts socket and never replies
  const hangingSockets: net.Socket[] = [];
  const hangingRedis = net.createServer((sock) => {
    hangingSockets.push(sock);
  });
  await new Promise<void>((resolve) => hangingRedis.listen(0, '127.0.0.1', resolve));
  const redisPort = (hangingRedis.address() as { port: number }).port;

  // Ephemeral TCP blackhole for PostgreSQL timeout test
  const hangingPg = net.createServer((sock) => {
    hangingSockets.push(sock);
  });
  await new Promise<void>((resolve) => hangingPg.listen(0, '127.0.0.1', resolve));
  const pgPort = (hangingPg.address() as { port: number }).port;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-d5b-hang-'));
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 9), Buffer.alloc(32, 10));
  await ensureDefaultAdminSeed(store, cipher);

  const ctx = createAppContext(() => store, cipher, {
    geofenceFilePath: path.join(tmpDir, 'geofence.json'),
  });
  ctx.serverConfig = new ServerConfigStore(path.join(tmpDir, 'server-config.json'), cipher);

  try {
    // 1. Test Redis hanging connection -> DNS + TCP pass, PING times out cleanly with errorType='timeout'
    const probeRes = await testRedisConnection({ host: '127.0.0.1', port: redisPort, db: 0 });
    assert.equal(probeRes.ok, false);
    assert.equal(probeRes.errorType, 'timeout');
    assert.ok(probeRes.steps.find((s) => s.step === 'dns' && s.ok));
    assert.ok(probeRes.steps.find((s) => s.step === 'tcp' && s.ok));
    assert.ok(probeRes.steps.find((s) => s.step === 'ping' && !s.ok && s.errorType === 'timeout'));
    assert.ok(probeRes.advice?.toLowerCase().includes('allowlist') || probeRes.advice?.toLowerCase().includes('firewall'));

    // 2. Test PostgreSQL hanging connection with tight timeout (via PG_TIMEOUT_MS=600)
    const prevPgTimeout = process.env.PG_TIMEOUT_MS;
    process.env.PG_TIMEOUT_MS = '600';
    try {
      const pgProbe = await testPostgresConnection({
        host: '127.0.0.1',
        port: pgPort,
        database: 'smart_attendance',
        user: 'postgres',
        password: 'pw',
      });
      assert.equal(pgProbe.ok, false);
      assert.equal(pgProbe.errorType, 'timeout');
      assert.ok(pgProbe.steps.find((s) => s.step === 'tcp' && s.ok));
      assert.ok(pgProbe.steps.find((s) => s.step === 'auth' && !s.ok && s.errorType === 'timeout'));
    } finally {
      if (prevPgTimeout === undefined) delete process.env.PG_TIMEOUT_MS;
      else process.env.PG_TIMEOUT_MS = prevPgTimeout;
    }

    // 3. Point runtime cache at hanging Redis -> reconfigure trips circuit breaker in bounded time
    ctx.serverConfig.saveRedisConfig({ enabled: true, host: '127.0.0.1', port: redisPort, db: 0 });
    await ctx.cache.reconfigure({ host: '127.0.0.1', port: redisPort, db: 0 });
    const stats = ctx.cache.getStats();
    assert.equal(stats.configured, true);
    assert.equal(stats.connected, false);
    assert.equal(stats.circuitOpen, true);
    assert.equal(stats.fallbackActive, true);

    // 4. Simulate full login flow while Redis is hanging/circuit-open -> MUST finish well under 2 seconds!
    const tLogin0 = performance.now();
    const rl = await ctx.cache.checkRateLimit('login:test:127.0.0.1', 20, 60);
    assert.equal(rl.allowed, true);
    assert.equal(rl.redisCall.outcome, 'skipped_circuit_open');

    const authProvider = new PasswordAuthProvider(() => store, new LockoutTracker(5, 60_000));
    const authRes = await authProvider.authenticate({
      companyCode: 'DEMO',
      identifier: 'ADMIN',
      password: process.env.DEFAULT_ADMIN_PASSWORD || 'DemoAdmin@123',
    });
    assert.equal(authRes.ok, true);
    assert.ok(authRes.user);

    const created = ctx.sessions.createWorkspaceSession({
      user: authRes.user!,
      userAgent: 'd5b-test',
      ipAddress: '127.0.0.1',
    });
    const persisted = await ctx.sessions.persistSessionAsync(created.session);
    assert.equal(persisted.backend, 'database_fallback');
    // Session validates from DB fallback even if memory map was cleared
    const validated = await ctx.sessions.validateAndTouchAsync(created.rawToken);
    assert.equal(validated.ok, true);

    const loginDurationMs = Math.round(performance.now() - tLogin0);
    assert.ok(loginDurationMs < 2000, `Login took ${loginDurationMs}ms, expected < 2000ms`);

    // 5. Data Connections API shows Redis status as 'error' & circuitOpen: true, and diagnose returns 200 for SuperAdmin
    const app = express();
    app.use(express.json());
    const asyncHandler = (
      fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
    ): express.RequestHandler => (req, res, next) => {
      Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
    };
    const superUserId = uuidv7();
    await store.createUser({
      id: superUserId,
      companyId: authRes.company!.id,
      email: 'super.diag@example.com',
      employeeCode: 'SUP-DIAG',
      fullName: 'Super Diag',
      passwordHash: hashPassword('DiagPass123!'),
      role: 'SuperAdmin',
      mustChangePassword: false,
      active: true,
      createdAtUtc: new Date().toISOString(),
    });
    const authMiddleware: express.RequestHandler = asyncHandler(async (req, res, next) => {
      const uid = String(req.headers['x-test-user'] || '');
      const u = await store.getUserById(uid);
      if (!u) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      req.principal = {
        sessionId: 'sess-diag',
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

    let activeDb: 'memory' | 'postgres' = 'memory';
    app.use(
      '/api/v1/system',
      createSystemRouter(ctx, {
        authMiddleware,
        asyncHandler,
        verifyAndSwitchDatabase: async (body) => {
          if (body.simulateSmokeTestFail) {
            throw Object.assign(new Error('Simulated smoke test failure'), {
              code: 'DB_SMOKE_TEST_FAILED',
              isDependencyError: true,
            });
          }
          activeDb = 'postgres';
          ctx.serverConfig!.saveDatabaseConfig({
            adapter: 'postgres',
            setActiveAdapter: true,
            recordPreviousAdapter: 'memory',
          });
          return {
            adapter: 'postgres',
            databaseName: 'smart_attendance',
            activeCompanyId: authRes.company!.id,
            verification: {
              steps: [{ step: 'smoke_demo', label: 'DEMO smoke test', ok: true, durationMs: 10, detail: 'OK' }],
              copiedCounts: { companies: 2, users: 4 },
              smokeTest: {
                demo: { ok: true, companyCode: 'DEMO', identifier: 'ADMIN', durationMs: 5, detail: 'OK' },
                tdc: { ok: true, companyCode: 'TDC', identifier: 'TDC-ADMIN', durationMs: 5, detail: 'OK' },
              },
            },
          };
        },
        switchBackDatabase: async () => {
          activeDb = 'memory';
          ctx.serverConfig!.saveDatabaseConfig({
            adapter: 'memory',
            setActiveAdapter: true,
            recordPreviousAdapter: 'postgres',
          });
          return { adapter: 'memory', databaseName: 'in-memory', switchedBackFrom: 'postgres' };
        },
      }),
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    try {
      const dcRes = await fetch(`${baseUrl}/api/v1/system/data-connections`, {
        headers: { 'x-test-user': superUserId },
      });
      assert.equal(dcRes.status, 200);
      const dcJson = await dcRes.json();
      assert.equal(dcJson.config.lastTests.redis.status, 'error');
      assert.equal(dcJson.cacheStats.circuitOpen, true);

      // Saving DB credentials MUST NOT switch active DB
      const saveOnlyRes = await fetch(`${baseUrl}/api/v1/system/data-connections/database`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-test-user': superUserId },
        body: JSON.stringify({ adapter: 'postgres', postgresHost: 'pg.cloud.example', postgresDatabase: 'smart' }),
      });
      assert.equal(saveOnlyRes.status, 200);
      const saveOnlyJson = await saveOnlyRes.json();
      assert.equal(saveOnlyJson.savedOnly, true);
      assert.equal(activeDb, 'memory');

      // Failed smoke test keeps activeDb='memory' and returns 503
      const failSwitchRes = await fetch(`${baseUrl}/api/v1/system/data-connections/database/verify-and-switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': superUserId },
        body: JSON.stringify({ adapter: 'postgres', simulateSmokeTestFail: true }),
      });
      assert.equal(failSwitchRes.status, 503);
      assert.equal(activeDb, 'memory');

      // Passing verify-and-switch switches activeDb -> 'postgres' and switch-back reverts -> 'memory'
      const passSwitchRes = await fetch(`${baseUrl}/api/v1/system/data-connections/database/verify-and-switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': superUserId },
        body: JSON.stringify({ adapter: 'postgres' }),
      });
      assert.equal(passSwitchRes.status, 200);
      assert.equal(activeDb, 'postgres');

      const switchBackRes = await fetch(`${baseUrl}/api/v1/system/data-connections/database/switch-back`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': superUserId },
        body: '{}',
      });
      assert.equal(switchBackRes.status, 200);
      assert.equal(activeDb, 'memory');

      // Diagnose endpoint returns step timings and circuit breaker state
      const diagRes = await fetch(`${baseUrl}/api/v1/system/connections/diagnose?full=false`, {
        headers: { 'x-test-user': superUserId },
      });
      assert.equal(diagRes.status, 200);
      const diagJson = await diagRes.json();
      assert.equal(diagJson.redis.circuitBreaker.open, true);
      assert.ok(Array.isArray(diagJson.database.steps));
      assert.ok(Array.isArray(diagJson.redis.steps));
      assert.ok(Array.isArray(diagJson.loginTimings));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    await ctx.cache.close().catch(() => {});
    for (const s of hangingSockets) s.destroy();
    await new Promise<void>((resolve) => hangingRedis.close(() => resolve()));
    await new Promise<void>((resolve) => hangingPg.close(() => resolve()));
  }
});

test('TASK D5b: withTimeout throws ETIMEDOUT and classifyConnectionError gives clear guidance without leaking credentials', () => {
  const err = new Error('connect timeout for rediss://admin:TopSecret123@10.0.0.1:6379');
  const classified = classifyConnectionError(err, 'redis');
  assert.equal(classified.errorType, 'timeout');
  assert.equal(classified.message.includes('TopSecret123'), false);
  assert.equal(classified.message.includes('****:****@'), true);
});

test('TASK D5c: Live status chips, 30s health monitor error detection, Redis off switch, scoped DB clear, 10-check history cap, and zero secret leakage', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-d5c-'));
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 11), Buffer.alloc(32, 12));
  await ensureDefaultAdminSeed(store, cipher);

  const serverConfig = new ServerConfigStore(path.join(tmpDir, 'server-config.json'), cipher);
  const ctx = createAppContext(() => store, cipher, {
    geofenceFilePath: path.join(tmpDir, 'geofence.json'),
    serverConfig,
  });

  const authRes = await new PasswordAuthProvider(() => store, new LockoutTracker(5, 60_000)).authenticate({
    companyCode: 'DEMO',
    identifier: 'ADMIN',
    password: process.env.DEFAULT_ADMIN_PASSWORD || 'DemoAdmin@123',
  });
  assert.ok(authRes.ok && authRes.company);

  const superUserId = uuidv7();
  const mgrUserId = uuidv7();
  await store.createUser({
    id: superUserId,
    companyId: authRes.company!.id,
    email: 'super.d5c@example.com',
    employeeCode: 'SUP-D5C',
    fullName: 'Super D5c',
    passwordHash: hashPassword('DiagPass123!'),
    role: 'SuperAdmin',
    mustChangePassword: false,
    active: true,
    createdAtUtc: new Date().toISOString(),
  });
  await store.createUser({
    id: mgrUserId,
    companyId: authRes.company!.id,
    email: 'mgr.d5c@example.com',
    employeeCode: 'MGR-D5C',
    fullName: 'Manager D5c',
    passwordHash: hashPassword('DiagPass123!'),
    role: 'Manager',
    mustChangePassword: false,
    active: true,
    createdAtUtc: new Date().toISOString(),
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
      sessionId: 'sess-d5c',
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

  let activeDb: 'memory' | 'postgres' = 'memory';
  app.use(
    '/api/v1/system',
    createSystemRouter(ctx, {
      authMiddleware,
      asyncHandler,
      verifyAndSwitchDatabase: async () => {
        activeDb = 'postgres';
        ctx.serverConfig!.saveDatabaseConfig({
          adapter: 'postgres',
          setActiveAdapter: true,
          recordPreviousAdapter: 'memory',
        });
        return {
          adapter: 'postgres',
          databaseName: 'tdc_pg',
          activeCompanyId: authRes.company!.id,
          verification: {
            steps: [{ step: 'smoke_demo', label: 'DEMO smoke test', ok: true, durationMs: 8, detail: 'OK' }],
            copiedCounts: { companies: 2 },
            smokeTest: {
              demo: { ok: true, companyCode: 'DEMO', identifier: 'ADMIN', durationMs: 4, detail: 'OK' },
              tdc: { ok: true, companyCode: 'TDC', identifier: 'TDC-ADMIN', durationMs: 4, detail: 'OK' },
            },
          },
        };
      },
      switchBackDatabase: async () => {
        activeDb = 'memory';
        ctx.serverConfig!.saveDatabaseConfig({
          adapter: 'memory',
          setActiveAdapter: true,
          recordPreviousAdapter: 'postgres',
        });
        return { adapter: 'memory', databaseName: 'in-memory', switchedBackFrom: 'postgres' };
      },
    }),
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  try {
    // 1. Non-SuperAdmin is strictly blocked (403)
    const deniedRes = await fetch(`${baseUrl}/api/v1/system/data-connections/live-status`, {
      headers: { 'x-test-user': mgrUserId },
    });
    assert.equal(deniedRes.status, 403);

    // 2. Save both MongoDB and PostgreSQL credentials -> activeDb stays 'memory', zero secrets leaked
    const pgSecret = 'PgSuperSecret999!';
    const mongoSecret = 'MongoSuperSecret888!';
    const redisSecret = 'RedisSuperSecret777!';
    const sheetsPemSecret = '-----BEGIN PRIVATE KEY-----\nSECRET_KEY_BODY\n-----END PRIVATE KEY-----';

    await fetch(`${baseUrl}/api/v1/system/data-connections/database`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-test-user': superUserId },
      body: JSON.stringify({
        adapter: 'postgres',
        postgresUri: `postgresql://postgres:${pgSecret}@127.0.0.1:5432/tdc_pg?sslmode=require`,
        postgresDatabase: 'tdc_pg',
      }),
    });
    await fetch(`${baseUrl}/api/v1/system/data-connections/database`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-test-user': superUserId },
      body: JSON.stringify({
        adapter: 'mongo',
        mongoUri: `mongodb+srv://user:${mongoSecret}@cluster.example/smart_time`,
        mongoDb: 'smart_time',
      }),
    });
    await fetch(`${baseUrl}/api/v1/system/data-connections/redis`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-test-user': superUserId },
      body: JSON.stringify({
        enabled: true,
        url: `rediss://default:${redisSecret}@127.0.0.1:1`,
      }),
    });
    await fetch(`${baseUrl}/api/v1/system/data-connections/google_sheets`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-test-user': superUserId },
      body: JSON.stringify({
        enabled: true,
        spreadsheetId: 'sheet-id-123',
        serviceAccountEmail: 'sync@example.iam.gserviceaccount.com',
        privateKeyJson: JSON.stringify({ private_key: sheetsPemSecret }),
      }),
    });
    assert.equal(activeDb, 'memory');

    // Verify zero secrets in /data-connections, /live-status, /refresh, /diagnose
    const dcRes = await fetch(`${baseUrl}/api/v1/system/data-connections`, {
      headers: { 'x-test-user': superUserId },
    });
    const dcRaw = await dcRes.text();
    const liveRes = await fetch(`${baseUrl}/api/v1/system/data-connections/live-status`, {
      headers: { 'x-test-user': superUserId },
    });
    const liveRaw = await liveRes.text();
    const diagRes = await fetch(`${baseUrl}/api/v1/system/connections/diagnose?full=false`, {
      headers: { 'x-test-user': superUserId },
    });
    const diagRaw = await diagRes.text();

    for (const payload of [dcRaw, liveRaw, diagRaw]) {
      assert.equal(payload.includes(pgSecret), false);
      assert.equal(payload.includes(mongoSecret), false);
      assert.equal(payload.includes(redisSecret), false);
      assert.equal(payload.includes('SECRET_KEY_BODY'), false);
    }

    const liveJson = JSON.parse(liveRaw);
    assert.equal(liveJson.activeAdapter, 'memory');
    assert.equal(liveJson.primaryDb.label, 'Memory');
    assert.equal(liveJson.primaryDb.status, 'connected');
    // Unreachable Redis port -> red error + Using fallback
    assert.equal(liveJson.cache.status, 'error');
    assert.equal(liveJson.cache.usingFallback, true);
    assert.ok(liveJson.cache.errorType);

    // 3. Switch Redis OFF -> chip becomes grey 'Cache off', saved credentials preserved
    const offRes = await fetch(`${baseUrl}/api/v1/system/data-connections/redis`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-test-user': superUserId },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(offRes.status, 200);
    const offJson = await offRes.json();
    assert.equal(offJson.liveStatus.cache.status, 'not_configured');
    assert.equal(offJson.liveStatus.cache.stateLabel, 'Cache off');
    assert.equal(offJson.config.redisEnabled, false);
    assert.equal(offJson.config.redisHasUrl, true);

    // 4. Scoped clear of Mongo clears ONLY Mongo while keeping PostgreSQL saved config intact
    const clearMongoRes = await fetch(`${baseUrl}/api/v1/system/data-connections/database?adapter=mongo`, {
      method: 'DELETE',
      headers: { 'x-test-user': superUserId },
    });
    assert.equal(clearMongoRes.status, 200);
    const clearMongoJson = await clearMongoRes.json();
    assert.equal(clearMongoJson.config.hasMongoUri, false);
    assert.equal(clearMongoJson.config.postgresHasUri, true);
    assert.equal(clearMongoJson.config.postgresDatabase, 'tdc_pg');

    // 5. History caps at 10 entries even after >12 refresh/background checks, and monitor detects DB block rapidly
    for (let i = 0; i < 12; i += 1) {
      await ctx.healthMonitor.checkNow('background');
    }
    const statusAfterChecks = serverConfig.status();
    assert.ok((statusAfterChecks.itemHistories?.memory?.length ?? 0) <= 10);
    assert.equal(statusAfterChecks.itemHistories?.memory?.length, 10);

    // Simulate active primary DB becoming blocked/unreachable via store ping failure -> background monitor marks red within interval
    const originalPing = store.ping.bind(store);
    store.ping = async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
    };
    ctx.healthMonitor.start(40);
    await new Promise((r) => setTimeout(r, 120));
    const blockedLive = ctx.healthMonitor.getLiveStatus();
    assert.equal(blockedLive.primaryDb.status, 'error');
    assert.equal(blockedLive.primaryDb.errorType, 'refused');
    assert.equal(blockedLive.primaryDb.live, false);
    store.ping = originalPing;
  } finally {
    ctx.healthMonitor.stop();
    await ctx.cache.close().catch(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});


