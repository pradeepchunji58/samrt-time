import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createAppContext } from '../app-context.ts';
import { FieldCipher, hashPassword, uuidv7 } from '../crypto.ts';
import {
  buildVaultObjectKey,
  detectMagicMime,
  DocumentVaultService,
  GoogleDriveFileStore,
  OneDriveFileStore,
  R2FileStore,
  validateVaultUpload,
  VaultProviderError,
  VaultSecretCipher,
  type FetchLike,
} from '../modules/document-vault.ts';
import { buildBuiltinMigrations, DOCUMENT_VAULT_MIGRATION_1_5_0, MigrationRunner } from '../modules/migrations.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import { createCompanyRouter } from '../routes/company-router.ts';
import { createModulesRouter, type RequestWithAuth } from '../routes/modules-router.ts';
import {
  ALL_DEFAULT_MODULES,
  defaultCompanyPolicies,
  ensureDefaultAdminSeed,
  filterMenuForPrincipal,
  MemoryStore,
  rolePermissions,
  type Company,
  type EmployeeRecord,
  type Role,
} from '../store.ts';
import { defaultFeatureFlagsMap } from '../version.ts';

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8');
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

interface MockCloudState {
  r2Objects: Map<string, Buffer>;
  r2Requests: Array<{ method: string; url: string; auth: string }>;
  driveFiles: Map<string, { name: string; parents: string[]; mimeType: string; bytes: Buffer }>;
  driveFolders: Map<string, string>;
  driveRequests: Array<{ method: string; url: string }>;
  onedriveItems: Map<string, { path: string; bytes: Buffer }>;
  onedriveRequests: Array<{ method: string; url: string }>;
  failR2Put?: { status: number; times: number; body?: string };
  failR2Get?: { status: number; times: number; body?: string };
  failDrivePingStatus?: number;
}

function createMockCloudFetch(state: MockCloudState): FetchLike {
  let seq = 1;
  return async (rawUrl: string, init?: RequestInit): Promise<Response> => {
    const method = (init?.method || 'GET').toUpperCase();
    const u = new URL(rawUrl);

    // Cloudflare R2 mock
    if (u.hostname.endsWith('.r2.cloudflarestorage.com') || u.hostname === 'r2-mock.local') {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const auth = String(headers.authorization || headers.Authorization || '');
      state.r2Requests.push({ method, url: rawUrl, auth });

      if (!auth.startsWith('AWS4-HMAC-SHA256 ')) {
        return new Response('<Error><Code>InvalidAccessKeyId</Code></Error>', { status: 401 });
      }
      if (state.failR2Put && method === 'PUT' && state.failR2Put.times > 0) {
        state.failR2Put.times -= 1;
        return new Response(state.failR2Put.body || 'Simulated R2 PUT failure', { status: state.failR2Put.status });
      }
      if (state.failR2Get && method === 'GET' && !u.searchParams.has('list-type') && state.failR2Get.times > 0) {
        state.failR2Get.times -= 1;
        return new Response(state.failR2Get.body || 'Simulated R2 GET failure', { status: state.failR2Get.status });
      }

      if (u.searchParams.get('list-type') === '2') {
        return new Response('<ListBucketResult><Name>vault-bucket</Name></ListBucketResult>', { status: 200 });
      }
      const key = decodeURIComponent(u.pathname.replace(/^\/[^/]+\//, ''));
      if (method === 'PUT') {
        const bodyBuf = init?.body ? Buffer.from(init.body as Uint8Array) : Buffer.alloc(0);
        state.r2Objects.set(key, bodyBuf);
        return new Response('', { status: 200 });
      }
      if (method === 'GET') {
        const found = state.r2Objects.get(key);
        if (!found) return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
        return new Response(new Uint8Array(found), { status: 200 });
      }
      if (method === 'DELETE') {
        state.r2Objects.delete(key);
        return new Response(null, { status: 204 });
      }
    }

    // Google OAuth token mock
    if (rawUrl === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'mock-gdrive-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Google Drive v3 API & upload mock
    if (u.hostname === 'www.googleapis.com') {
      state.driveRequests.push({ method, url: rawUrl });
      if (u.pathname.startsWith('/drive/v3/drives/')) {
        if (state.failDrivePingStatus) {
          return new Response(JSON.stringify({ error: { message: 'Forbidden' } }), { status: state.failDrivePingStatus });
        }
        const driveId = decodeURIComponent(u.pathname.split('/').pop() || '');
        return new Response(JSON.stringify({ id: driveId, name: 'Shared HR Vault' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (u.pathname === '/drive/v3/files' && method === 'GET') {
        const q = u.searchParams.get('q') || '';
        const nameMatch = /name='([^']+)'/.exec(q);
        const parentMatch = /'([^']+)' in parents/.exec(q);
        const cacheKey = `${parentMatch?.[1] || ''}:${nameMatch?.[1] || ''}`;
        const existingId = state.driveFolders.get(cacheKey);
        return new Response(JSON.stringify({ files: existingId ? [{ id: existingId, name: nameMatch?.[1] }] : [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (u.pathname === '/drive/v3/files' && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as { name: string; parents?: string[]; mimeType: string };
        const id = `gdf_${seq++}`;
        state.driveFolders.set(`${body.parents?.[0] || ''}:${body.name}`, id);
        return new Response(JSON.stringify({ id }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u.pathname === '/upload/drive/v3/files' && method === 'POST') {
        const rawBuf = Buffer.from(init?.body as Uint8Array);
        const contentType = String(((init?.headers ?? {}) as Record<string, string>)['Content-Type'] || '');
        const boundary = contentType.split('boundary=')[1] || '';
        const rawStr = rawBuf.toString('latin1');
        const firstSep = rawStr.indexOf(`--${boundary}`);
        const jsonPartStart = rawStr.indexOf('\r\n\r\n', firstSep) + 4;
        const secondSep = rawStr.indexOf(`\r\n--${boundary}`, jsonPartStart);
        const meta = JSON.parse(rawBuf.subarray(jsonPartStart, secondSep).toString('utf8')) as { name: string; parents: string[] };
        const binHeadersEnd = rawStr.indexOf('\r\n\r\n', secondSep) + 4;
        const closingSep = rawStr.lastIndexOf(`\r\n--${boundary}--`);
        const fileBytes = Buffer.from(rawBuf.subarray(binHeadersEnd, closingSep));
        const id = `gdfile_${seq++}`;
        state.driveFiles.set(id, { name: meta.name, parents: meta.parents, mimeType: 'application/octet-stream', bytes: fileBytes });
        return new Response(JSON.stringify({ id, size: fileBytes.length }), { status: 200 });
      }
      if (u.pathname.startsWith('/drive/v3/files/')) {
        const fileId = decodeURIComponent(u.pathname.split('/').pop() || '');
        if (method === 'GET' && u.searchParams.get('alt') === 'media') {
          const item = state.driveFiles.get(fileId);
          if (!item) return new Response('Not found', { status: 404 });
          return new Response(new Uint8Array(item.bytes), { status: 200 });
        }
        if (method === 'DELETE') {
          state.driveFiles.delete(fileId);
          return new Response(null, { status: 204 });
        }
      }
    }

    // Microsoft Entra ID token mock
    if (u.hostname === 'login.microsoftonline.com') {
      return new Response(JSON.stringify({ access_token: 'mock-ms-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Microsoft Graph API mock
    if (u.hostname === 'graph.microsoft.com') {
      state.onedriveRequests.push({ method, url: rawUrl });
      if ((u.pathname === '/v1.0/drives/drive-corp-01' || u.pathname === '/v1.0/drives/drive-site-lib') && method === 'GET') {
        const driveId = decodeURIComponent(u.pathname.split('/').pop() || '');
        return new Response(JSON.stringify({ id: driveId, name: 'HR Docs' }), { status: 200 });
      }
      if (u.pathname === '/v1.0/sites/site-99/drives' && method === 'GET') {
        return new Response(
          JSON.stringify({ value: [{ id: 'drive-site-lib', name: 'HR Docs' }] }),
          { status: 200 },
        );
      }
      if (u.pathname.includes('/root:/') && u.pathname.endsWith(':/content') && method === 'PUT') {
        const bytes = Buffer.from(init?.body as Uint8Array);
        const itemId = `oditem_${seq++}`;
        state.onedriveItems.set(itemId, { path: u.pathname, bytes });
        return new Response(JSON.stringify({ id: itemId }), { status: 200 });
      }
      if (u.pathname.includes('/items/') && u.pathname.endsWith('/content') && method === 'GET') {
        const segs = u.pathname.split('/');
        const itemId = decodeURIComponent(segs[segs.length - 2]);
        const found = state.onedriveItems.get(itemId);
        if (!found) return new Response('Not found', { status: 404 });
        return new Response(new Uint8Array(found.bytes), { status: 200 });
      }
      if (u.pathname.includes('/items/') && method === 'DELETE') {
        const itemId = decodeURIComponent(u.pathname.split('/').pop() || '');
        state.onedriveItems.delete(itemId);
        return new Response(null, { status: 204 });
      }
    }

    return new Response(`Unhandled mock URL ${method} ${rawUrl}`, { status: 500 });
  };
}

function makeTestServiceAccountJson(): string {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return JSON.stringify({
    type: 'service_account',
    project_id: 'sa-vault-test',
    private_key_id: 'key-1',
    private_key: privateKey,
    client_email: 'vault-sa@sa-vault-test.iam.gserviceaccount.com',
    token_uri: 'https://oauth2.googleapis.com/token',
  });
}

test('R10 Unit: VaultSecretCipher encrypts/decrypts, rejects tampered blobs, and rotates v1 -> v2 keys', () => {
  const k1 = crypto.randomBytes(32).toString('hex');
  const k2 = crypto.randomBytes(32).toString('hex');

  const cipherV1 = new VaultSecretCipher({
    keyRing: { v1: k1 },
    activeKeyVersion: 'v1',
  });
  const secretPayload = { accessKeyId: 'AKIA_TEST_1234', secretAccessKey: 'super-secret-r2-value' };
  const blobV1 = cipherV1.encryptJson(secretPayload);
  assert.equal(blobV1.keyVersion, 'v1');
  assert.notEqual(blobV1.ciphertext, '');
  assert.deepEqual(cipherV1.decryptJson(blobV1), secretPayload);

  // Tampering fails authentication tag verification
  const tampered = { ...blobV1, ciphertext: Buffer.from('corrupted').toString('base64') };
  assert.throws(() => cipherV1.decryptJson(tampered));

  // Wrong key fails
  const wrongCipher = new VaultSecretCipher({ masterKey: crypto.randomBytes(32).toString('hex') });
  assert.throws(() => wrongCipher.decryptJson(blobV1));

  // Multi-version rotation v1 -> v2
  const cipherRing = new VaultSecretCipher({
    keyRing: { v1: k1, v2: k2 },
    activeKeyVersion: 'v2',
  });
  assert.deepEqual(cipherRing.decryptJson(blobV1), secretPayload);
  const blobV2 = cipherRing.rotateBlob(blobV1);
  assert.equal(blobV2.keyVersion, 'v2');
  assert.deepEqual(cipherRing.decryptJson(blobV2), secretPayload);
});

test('R10 Unit: Upload validation enforces 2 MB limit, MIME allowlist, magic bytes, executables, and key sanitization', () => {
  const valid = validateVaultUpload({
    buffer: PDF_BYTES,
    mimeType: 'application/pdf',
    originalName: '../../../etc/../../Iqama Copy (2026)!.pdf',
  });
  assert.equal(valid.mimeType, 'application/pdf');
  assert.ok(!valid.sanitizedName.includes('..'));
  assert.ok(!valid.sanitizedName.includes('/'));

  const objKey = buildVaultObjectKey({
    companyCode: 'ACME',
    employeeId: 'emp-01',
    docType: 'iqama',
    fileId: 'file-123',
    originalName: '../Iqama Scan.pdf',
    mimeType: 'application/pdf',
  });
  assert.equal(objKey, 'ACME/emp-01/iqama/file-123-Iqama_Scan.pdf');

  // > 2 MB rejected with 413
  const bigBuf = Buffer.concat([PDF_BYTES, Buffer.alloc(2 * 1024 * 1024)]);
  assert.throws(
    () => validateVaultUpload({ buffer: bigBuf, mimeType: 'application/pdf', originalName: 'big.pdf' }),
    (err: unknown) => err instanceof VaultProviderError && err.statusCode === 413,
  );

  // imagesOnly rejects PDF
  assert.throws(
    () => validateVaultUpload({ buffer: PDF_BYTES, mimeType: 'application/pdf', originalName: 'doc.pdf', imagesOnly: true }),
    (err: unknown) => err instanceof VaultProviderError && err.statusCode === 415,
  );

  // Magic byte spoofing (PNG bytes claimed as PDF) rejected
  assert.throws(
    () => validateVaultUpload({ buffer: PNG_BYTES, mimeType: 'application/pdf', originalName: 'spoof.pdf' }),
    (err: unknown) => err instanceof VaultProviderError && err.statusCode === 415,
  );

  // Executable MZ / ELF / shell / .exe extension rejected
  assert.equal(detectMagicMime(Buffer.from('MZ\x90\x00\x03\x00')), 'application/x-executable');
  assert.equal(detectMagicMime(Buffer.from('#!/bin/bash\nrm -rf /')), 'application/x-shellscript');
  assert.throws(
    () => validateVaultUpload({ buffer: PDF_BYTES, mimeType: 'application/pdf', originalName: 'payload.exe' }),
    (err: unknown) => err instanceof VaultProviderError && err.statusCode === 415,
  );
  assert.throws(
    () => validateVaultUpload({ buffer: Buffer.from('#!/bin/sh\necho pwn'), mimeType: 'image/png', originalName: 'x.png' }),
    (err: unknown) => err instanceof VaultProviderError && err.statusCode === 415,
  );
});

test('R10 Unit: FileStore providers (R2, Google Drive, OneDrive) handle put/get/delete/ping, retries, and error mapping', async () => {
  const cloudState: MockCloudState = {
    r2Objects: new Map(),
    r2Requests: [],
    driveFiles: new Map(),
    driveFolders: new Map(),
    driveRequests: [],
    onedriveItems: new Map(),
    onedriveRequests: [],
    failR2Put: { status: 429, times: 1, body: 'slow down' },
  };
  const fetchFn = createMockCloudFetch(cloudState);

  // R2 test with 1 transient 429 retry
  const r2 = new R2FileStore(
    { accountId: 'acc123', bucketName: 'vault-bucket', keyPrefix: 'tenant-root' },
    { accessKeyId: 'AKIA1234', secretAccessKey: 'SECRET5678' },
    { fetchFn, retryBaseMs: 2 },
  );
  const r2Ping = await r2.ping();
  assert.equal(r2Ping.ok, true);
  const r2Put = await r2.put({
    key: 'ACME/emp1/iqama/doc1.pdf',
    companyCode: 'ACME',
    employeeId: 'emp1',
    docType: 'iqama',
    originalName: 'doc1.pdf',
    mimeType: 'application/pdf',
    buffer: PDF_BYTES,
  });
  assert.equal(r2Put.providerRef, 'tenant-root/ACME/emp1/iqama/doc1.pdf');
  assert.equal(cloudState.r2Requests.filter((r) => r.method === 'PUT').length, 2); // retried once after 429
  assert.deepEqual(await r2.get(r2Put.providerRef), PDF_BYTES);
  await r2.delete(r2Put.providerRef);

  // Google Drive test (RS256 JWT + supportsAllDrives=true + folder tree)
  const gdrive = new GoogleDriveFileStore(
    { authMode: 'service_account', sharedDriveId: '0ADriveShared123' },
    { serviceAccountJson: makeTestServiceAccountJson() },
    { fetchFn, retryBaseMs: 2 },
  );
  const gdPing = await gdrive.ping();
  assert.equal(gdPing.ok, true);
  const gdPut = await gdrive.put({
    key: 'ACME/emp1/passport/pass.png',
    companyCode: 'ACME',
    employeeId: 'emp1',
    docType: 'passport',
    originalName: 'pass.png',
    mimeType: 'image/png',
    buffer: PNG_BYTES,
  });
  assert.deepEqual(await gdrive.get(gdPut.providerRef), PNG_BYTES);
  assert.ok(cloudState.driveRequests.some((r) => r.url.includes('supportsAllDrives=true')));
  await gdrive.delete(gdPut.providerRef);

  // Error mapping test on Drive 403
  cloudState.failDrivePingStatus = 403;
  await assert.rejects(
    () => gdrive.ping(),
    (err: unknown) => err instanceof VaultProviderError && err.code === 'PERMISSION_DENIED' && err.statusCode === 403,
  );
  cloudState.failDrivePingStatus = undefined;

  // OneDrive test (Entra client_credentials + Graph site drive lookup + file upload/download)
  const onedrive = new OneDriveFileStore(
    { tenantId: 'tenant-1', clientId: 'client-1', siteId: 'site-99', libraryName: 'HR Docs', rootFolderPath: 'Vault' },
    { clientSecret: 'ms-secret-xyz' },
    { fetchFn, retryBaseMs: 2 },
  );
  const odPing = await onedrive.ping();
  assert.equal(odPing.ok, true);
  const odPut = await onedrive.put({
    key: 'ACME/emp1/photo/face.jpg',
    companyCode: 'ACME',
    employeeId: 'emp1',
    docType: 'photo',
    originalName: 'face.jpg',
    mimeType: 'image/jpeg',
    buffer: JPEG_BYTES,
  });
  assert.deepEqual(await onedrive.get(odPut.providerRef), JPEG_BYTES);
  await onedrive.delete(odPut.providerRef);
});

async function createR10Harness(cloudState: MockCloudState) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-r10-vault-'));
  const store = new MemoryStore();
  const fieldCipher = new FieldCipher(Buffer.alloc(32, 7), Buffer.alloc(32, 3));
  await ensureDefaultAdminSeed(store, fieldCipher);

  const companies = await store.listCompanies();
  const companyA = companies[0];
  companyA.featureFlags = { ...companyA.featureFlags, documentVault: true };
  await store.updateCompany(companyA);

  const now = new Date().toISOString();
  const companyB: Company = {
    id: `comp-${uuidv7()}`,
    name: 'Beta Logistics',
    slug: 'beta-logistics',
    code: 'BETA',
    defaultTimezone: 'Asia/Riyadh',
    ...defaultCompanyPolicies(),
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    enabledModules: [...ALL_DEFAULT_MODULES],
    featureFlags: { ...defaultFeatureFlagsMap(), documentVault: true },
    createdAtUtc: now,
    updatedAtUtc: now,
  };
  await store.createCompany(companyB);

  const seededUsers = (await store.exportAllCollections()).users ?? [];
  const superAdmin = seededUsers.find((u) => u.role === 'SuperAdmin')!;

  const companyAdminA = {
    id: 'user-admin-a',
    companyId: companyA.id,
    email: 'admin-a@example.com',
    fullName: 'Company A Admin',
    role: 'CompanyAdmin' as Role,
    passwordHash: hashPassword('AdminASecret#2026'),
    active: true,
    mustChangePassword: false,
    createdAtUtc: now,
  };
  const hrUserA = {
    id: 'user-hr-a',
    companyId: companyA.id,
    email: 'hr-a@example.com',
    fullName: 'HR User A',
    role: 'HR' as Role,
    passwordHash: hashPassword('HrSecret#2026'),
    active: true,
    mustChangePassword: false,
    createdAtUtc: now,
  };
  const empUserA = {
    id: 'user-emp-a',
    companyId: companyA.id,
    email: 'emp-a@example.com',
    fullName: 'Employee One A',
    role: 'Employee' as Role,
    passwordHash: hashPassword('EmpSecret#2026'),
    active: true,
    mustChangePassword: false,
    createdAtUtc: now,
  };
  const companyAdminB = {
    id: 'user-admin-b',
    companyId: companyB.id,
    email: 'admin-b@example.com',
    fullName: 'Company B Admin',
    role: 'CompanyAdmin' as Role,
    passwordHash: hashPassword('AdminBSecret#2026'),
    active: true,
    mustChangePassword: false,
    createdAtUtc: now,
  };
  for (const u of [companyAdminA, hrUserA, empUserA, companyAdminB]) {
    await store.createUser(u);
  }

  const empA: EmployeeRecord = {
    id: 'emp-rec-a1',
    companyId: companyA.id,
    userId: empUserA.id,
    employeeCode: 'EMP001',
    fullName: 'Employee One A',
    email: empUserA.email,
    role: 'Employee',
    department: 'Operations',
    workSiteId: 'site-1',
    nationalIdEncrypted: fieldCipher.encrypt('1023456789'),
    nationalIdHash: fieldCipher.searchHash('1023456789'),
    nationalIdMasked: '10******89',
    mobileEncrypted: fieldCipher.encrypt('+966501112233'),
    mobileHash: fieldCipher.searchHash('+966501112233'),
    mobileMasked: '+9665****33',
    consentRecordedAtUtc: now,
    consentVersion: '1.0',
    retentionUntilUtc: now,
    active: true,
    createdAtUtc: now,
  };
  await store.createEmployee(empA);

  const ctx = createAppContext(() => store, fieldCipher, {
    backupDir: path.join(tmpDir, 'backups'),
    stagingDir: path.join(tmpDir, 'staging'),
  });
  const localFileStorage = new LocalFileStorage(path.join(tmpDir, 'vault-local'));
  const vaultCipher = new VaultSecretCipher({
    keyRing: { v1: crypto.randomBytes(32).toString('hex') },
    activeKeyVersion: 'v1',
  });
  ctx.documentVault = new DocumentVaultService({
    getStore: () => store,
    localFileStorage,
    cipher: vaultCipher,
    fetchFn: createMockCloudFetch(cloudState),
    retryBaseMs: 2,
  });

  const app = express();
  app.use(express.json({ limit: '5mb' }));

  const asyncHandler = (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ): express.RequestHandler => (req, res, next) => {
    Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
  };

  const authMiddleware: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const userId = String(req.headers['x-test-user'] || '');
    const role = String(req.headers['x-test-role'] || '') as Role;
    const activeCompanyId = String(req.headers['x-test-company'] || companyA.id);
    if (!userId || !role) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const u = await store.getUserById(userId);
    req.principal = {
      sessionId: `sess-${userId}`,
      scope: 'workspace',
      userId,
      companyId: u?.companyId || activeCompanyId,
      activeCompanyId,
      email: u?.email || `${userId}@example.com`,
      fullName: u?.fullName || userId,
      role,
      permissions: rolePermissions(role),
      mustChangePassword: false,
    };
    next();
  });

  const requirePermission = (perm: string): express.RequestHandler => (req, res, next) => {
    const p = (req as RequestWithAuth).principal!;
    if (p.permissions.includes('*') || p.permissions.includes(perm)) {
      next();
      return;
    }
    res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
  };

  const requireModule = (): express.RequestHandler => (_req, _res, next) => next();

  const companyRouter = createCompanyRouter({
    ctx,
    authMiddleware,
    requirePermission,
    asyncHandler,
    getStore: () => store,
  });
  app.use('/api/v1', companyRouter);
  app.use('/api', companyRouter); // verify dual URL support just like server.ts
  app.use(
    '/api/v1',
    createModulesRouter(ctx, {
      authMiddleware,
      onboardingMiddleware: (_req, _res, next) => next(),
      optionalSessionMiddleware: (_req, _res, next) => next(),
      requirePermission,
      requireModule,
      asyncHandler,
      setSessionCookie: () => {},
      setCsrfCookie: () => {},
    }),
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const origin = `http://127.0.0.1:${addr.port}`;

  return {
    tmpDir,
    store,
    ctx,
    origin,
    companyA,
    companyB,
    superAdminId: String(superAdmin.id),
    companyAdminAId: companyAdminA.id,
    companyAdminBId: companyAdminB.id,
    hrUserAId: hrUserA.id,
    empA,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('R10 Integration: RBAC, feature flag gating, secret redaction, provider switching, fail-closed uploads, and Phase 2 migration', async () => {
  const cloudState: MockCloudState = {
    r2Objects: new Map(),
    r2Requests: [],
    driveFiles: new Map(),
    driveFolders: new Map(),
    driveRequests: [],
    onedriveItems: new Map(),
    onedriveRequests: [],
  };
  const h = await createR10Harness(cloudState);
  try {
    // 1. Menu gating: off by default -> omitted from N1 menu; on -> appears only for SuperAdmin / CompanyAdmin
    const menuOff = filterMenuForPrincipal({
      role: 'CompanyAdmin',
      permissions: rolePermissions('CompanyAdmin'),
      company: { ...h.companyA, featureFlags: { ...h.companyA.featureFlags, documentVault: false } },
    });
    assert.equal(menuOff.menu.some((m) => m.path === '/settings/document-vault'), false);

    const menuAdminOn = filterMenuForPrincipal({
      role: 'CompanyAdmin',
      permissions: rolePermissions('CompanyAdmin'),
      company: h.companyA,
    });
    assert.equal(menuAdminOn.menu.some((m) => m.path === '/settings/document-vault'), true);

    const menuHrOn = filterMenuForPrincipal({
      role: 'HR',
      permissions: rolePermissions('HR'),
      company: h.companyA,
    });
    assert.equal(menuHrOn.menu.some((m) => m.path === '/settings/document-vault'), false);

    // 2. HTTP RBAC & tenant isolation
    const hrRes = await fetch(`${h.origin}/api/v1/companies/${h.companyA.id}/document-vault`, {
      headers: { 'x-test-user': h.hrUserAId, 'x-test-role': 'HR', 'x-test-company': h.companyA.id },
    });
    assert.equal(hrRes.status, 403);

    const crossTenantRes = await fetch(`${h.origin}/api/v1/companies/${h.companyB.id}/document-vault`, {
      headers: { 'x-test-user': h.companyAdminAId, 'x-test-role': 'CompanyAdmin', 'x-test-company': h.companyA.id },
    });
    assert.equal(crossTenantRes.status, 403);

    // Dual route path /api/companies/:companyId/document-vault works for own CompanyAdmin
    const ownGet = await fetch(`${h.origin}/api/companies/${h.companyA.id}/document-vault`, {
      headers: { 'x-test-user': h.companyAdminAId, 'x-test-role': 'CompanyAdmin', 'x-test-company': h.companyA.id },
    });
    assert.equal(ownGet.status, 200);
    const ownBody = (await ownGet.json()) as { activeProvider: string; companyCode: string };
    assert.equal(ownBody.activeProvider, 'builtin');

    // Feature flag disabled returns 403 FEATURE_FLAG_DISABLED
    await h.store.updateCompany({
      ...h.companyB,
      featureFlags: { ...h.companyB.featureFlags, documentVault: false },
    });
    const disabledRes = await fetch(`${h.origin}/api/v1/companies/${h.companyB.id}/document-vault`, {
      headers: { 'x-test-user': h.superAdminId, 'x-test-role': 'SuperAdmin', 'x-test-company': h.companyB.id },
    });
    assert.equal(disabledRes.status, 403);
    assert.equal(((await disabledRes.json()) as { code: string }).code, 'FEATURE_FLAG_DISABLED');
    await h.store.updateCompany({
      ...h.companyB,
      featureFlags: { ...h.companyB.featureFlags, documentVault: true },
    });

    // 3. Upload Doc 1 while Company A is on builtin
    const up1Res = await fetch(`${h.origin}/api/v1/employees/${h.empA.id}/documents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': h.companyAdminAId,
        'x-test-role': 'CompanyAdmin',
        'x-test-company': h.companyA.id,
      },
      body: JSON.stringify({
        docType: 'iqama',
        originalName: 'iqama-doc1.pdf',
        mimeType: 'application/pdf',
        dataBase64: PDF_BYTES.toString('base64'),
      }),
    });
    assert.equal(up1Res.status, 201);
    const doc1 = ((await up1Res.json()) as { document: { id: string; provider: string } }).document;
    assert.equal(doc1.provider, 'builtin');

    // 4. Configure R2 for Company A -> test required before activation -> save secrets never leaked
    const r2SecretKey = 'TOP_SECRET_R2_KEY_SHOULD_NEVER_LEAK';
    const r2KeyId = 'AKIA_R2_SECRET_KEY_ID_1234';
    const saveR2 = await fetch(`${h.origin}/api/v1/companies/${h.companyA.id}/document-vault/r2`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': h.companyAdminAId,
        'x-test-role': 'CompanyAdmin',
        'x-test-company': h.companyA.id,
      },
      body: JSON.stringify({
        accountId: 'r2acc1',
        bucketName: 'vault-bucket',
        keyPrefix: 'comp-a',
        accessKeyId: r2KeyId,
        secretAccessKey: r2SecretKey,
      }),
    });
    assert.equal(saveR2.status, 200);
    const savedText = await saveR2.text();
    assert.equal(savedText.includes(r2SecretKey), false);
    assert.equal(savedText.includes(r2KeyId), false);
    assert.ok(savedText.includes('••••1234'));

    // Cache populated on resolve, verify resolver caching & invalidation
    await h.ctx.documentVault.resolver.resolveActiveStore(h.companyA.id);
    assert.ok(h.ctx.documentVault.resolver.getCachedKeysForCompany(h.companyA.id).length >= 1);

    // Activating without testing returns 400 TEST_REQUIRED
    const unTestedActivate = await fetch(`${h.origin}/api/v1/companies/${h.companyA.id}/document-vault/r2/activate`, {
      method: 'POST',
      headers: { 'x-test-user': h.companyAdminAId, 'x-test-role': 'CompanyAdmin', 'x-test-company': h.companyA.id },
    });
    assert.equal(unTestedActivate.status, 400);
    assert.equal(((await unTestedActivate.json()) as { code: string }).code, 'TEST_REQUIRED');

    // Test connection & activate R2
    const testR2 = await fetch(`${h.origin}/api/v1/companies/${h.companyA.id}/document-vault/r2/test`, {
      method: 'POST',
      headers: { 'x-test-user': h.companyAdminAId, 'x-test-role': 'CompanyAdmin', 'x-test-company': h.companyA.id },
    });
    assert.equal(testR2.status, 200);
    assert.equal(((await testR2.json()) as { ok: boolean }).ok, true);

    const activateR2 = await fetch(`${h.origin}/api/v1/companies/${h.companyA.id}/document-vault/r2/activate`, {
      method: 'POST',
      headers: { 'x-test-user': h.companyAdminAId, 'x-test-role': 'CompanyAdmin', 'x-test-company': h.companyA.id },
    });
    assert.equal(activateR2.status, 200);
    assert.equal(((await activateR2.json()) as { activeProvider: string }).activeProvider, 'r2');

    // Per-company isolation: Company B is still on builtin
    const compBOverview = await fetch(`${h.origin}/api/v1/companies/${h.companyB.id}/document-vault`, {
      headers: { 'x-test-user': h.companyAdminBId, 'x-test-role': 'CompanyAdmin', 'x-test-company': h.companyB.id },
    });
    assert.equal(compBOverview.status, 200);
    assert.equal(((await compBOverview.json()) as { activeProvider: string }).activeProvider, 'builtin');

    // Clearing active R2 provider is blocked (409 ACTIVE_PROVIDER)
    const clearActiveRes = await fetch(`${h.origin}/api/v1/companies/${h.companyA.id}/document-vault/r2`, {
      method: 'DELETE',
      headers: { 'x-test-user': h.companyAdminAId, 'x-test-role': 'CompanyAdmin', 'x-test-company': h.companyA.id },
    });
    assert.equal(clearActiveRes.status, 409);

    // 5. Upload Doc 2 -> lands in R2
    const up2Res = await fetch(`${h.origin}/api/v1/employees/${h.empA.id}/documents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': h.companyAdminAId,
        'x-test-role': 'CompanyAdmin',
        'x-test-company': h.companyA.id,
      },
      body: JSON.stringify({
        docType: 'passport',
        originalName: 'passport-doc2.png',
        mimeType: 'image/png',
        dataBase64: PNG_BYTES.toString('base64'),
      }),
    });
    assert.equal(up2Res.status, 201);
    const doc2 = ((await up2Res.json()) as { document: { id: string; provider: string } }).document;
    assert.equal(doc2.provider, 'r2');

    // 6. Fail-closed verification: when active R2 fails with 403, upload fails loudly and does NOT fall back to builtin
    cloudState.failR2Put = { status: 403, times: 1, body: 'AccessDenied' };
    const beforeDocsCount = (await h.store.listStoredDocuments(h.companyA.id)).length;
    const failedUp = await fetch(`${h.origin}/api/v1/employees/${h.empA.id}/documents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': h.companyAdminAId,
        'x-test-role': 'CompanyAdmin',
        'x-test-company': h.companyA.id,
      },
      body: JSON.stringify({
        docType: 'contract',
        originalName: 'fail.pdf',
        mimeType: 'application/pdf',
        dataBase64: PDF_BYTES.toString('base64'),
      }),
    });
    assert.equal(failedUp.status, 403);
    assert.equal(((await failedUp.json()) as { code: string }).code, 'PERMISSION_DENIED');
    assert.equal((await h.store.listStoredDocuments(h.companyA.id)).length, beforeDocsCount);

    // 7. Configure, test, activate Google Drive -> Upload Doc 3
    const saJson = makeTestServiceAccountJson();
    const saveGd = await fetch(`${h.origin}/api/v1/companies/${h.companyA.id}/document-vault/google_drive`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': h.companyAdminAId,
        'x-test-role': 'CompanyAdmin',
        'x-test-company': h.companyA.id,
      },
      body: JSON.stringify({
        sharedDriveId: '0ADriveShared999',
        serviceAccountJson: saJson,
      }),
    });
    assert.equal(saveGd.status, 200);
    const gdBodyText = await saveGd.text();
    assert.equal(gdBodyText.includes('BEGIN PRIVATE KEY'), false);

    const testGd = await fetch(`${h.origin}/api/v1/companies/${h.companyA.id}/document-vault/google_drive/test`, {
      method: 'POST',
      headers: { 'x-test-user': h.companyAdminAId, 'x-test-role': 'CompanyAdmin', 'x-test-company': h.companyA.id },
    });
    assert.equal(testGd.status, 200);

    const actGd = await fetch(`${h.origin}/api/v1/companies/${h.companyA.id}/document-vault/google_drive/activate`, {
      method: 'POST',
      headers: { 'x-test-user': h.companyAdminAId, 'x-test-role': 'CompanyAdmin', 'x-test-company': h.companyA.id },
    });
    assert.equal(actGd.status, 200);
    assert.equal(((await actGd.json()) as { activeProvider: string }).activeProvider, 'google_drive');

    const up3Res = await fetch(`${h.origin}/api/v1/employees/${h.empA.id}/documents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': h.companyAdminAId,
        'x-test-role': 'CompanyAdmin',
        'x-test-company': h.companyA.id,
      },
      body: JSON.stringify({
        docType: 'visa',
        originalName: 'visa-doc3.jpg',
        mimeType: 'image/jpeg',
        dataBase64: JPEG_BYTES.toString('base64'),
      }),
    });
    assert.equal(up3Res.status, 201);
    const doc3 = ((await up3Res.json()) as { document: { id: string; provider: string } }).document;
    assert.equal(doc3.provider, 'google_drive');

    // 8. All 3 documents (builtin, r2, google_drive) remain downloadable after switching!
    const dlHeaders = { 'x-test-user': h.companyAdminAId, 'x-test-role': 'CompanyAdmin', 'x-test-company': h.companyA.id };
    const dl1 = await fetch(`${h.origin}/api/v1/employees/${h.empA.id}/documents/${doc1.id}`, { headers: dlHeaders });
    const dl2 = await fetch(`${h.origin}/api/v1/employees/${h.empA.id}/documents/${doc2.id}`, { headers: dlHeaders });
    const dl3 = await fetch(`${h.origin}/api/v1/employees/${h.empA.id}/documents/${doc3.id}`, { headers: dlHeaders });
    assert.equal(dl1.status, 200);
    assert.equal(dl1.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await dl1.arrayBuffer()), PDF_BYTES);
    assert.equal(dl2.status, 200);
    assert.deepEqual(Buffer.from(await dl2.arrayBuffer()), PNG_BYTES);
    assert.equal(dl3.status, 200);
    assert.deepEqual(Buffer.from(await dl3.arrayBuffer()), JPEG_BYTES);

    // 9. Phase 2 migration copies doc1 (builtin) + doc2 (r2) -> google_drive while preserving sources
    const migRes = await fetch(`${h.origin}/api/v1/companies/${h.companyA.id}/document-vault/migration/start`, {
      method: 'POST',
      headers: dlHeaders,
    });
    assert.equal(migRes.status, 202);
    const migJob = (await migRes.json()) as {
      status: string;
      totalFiles: number;
      copiedFiles: number;
      verifiedFiles: number;
      skippedFiles: number;
      failedFiles: number;
    };
    assert.equal(migJob.status, 'completed');
    assert.equal(migJob.totalFiles, 2);
    assert.equal(migJob.copiedFiles, 2);
    assert.equal(migJob.verifiedFiles, 2);
    assert.equal(migJob.skippedFiles, 1);
    assert.equal(migJob.failedFiles, 0);

    // Clear now-inactive R2 credentials works cleanly
    const clearR2 = await fetch(`${h.origin}/api/v1/companies/${h.companyA.id}/document-vault/r2`, {
      method: 'DELETE',
      headers: dlHeaders,
    });
    assert.equal(clearR2.status, 200);

    // Verify audit logs contain zero plaintext secrets
    const audits = await h.store.queryAudit({ companyId: h.companyA.id, limit: 100 });
    const auditBlob = JSON.stringify(audits.items);
    assert.equal(auditBlob.includes(r2SecretKey), false);
    assert.equal(auditBlob.includes(r2KeyId), false);
    assert.equal(auditBlob.includes('BEGIN PRIVATE KEY'), false);
  } finally {
    await h.close();
  }
});

test('R10 Migration: 0006_document_vault_1_5_0 runs dry-run, up, idempotently, and down cleanly', async () => {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 1), Buffer.alloc(32, 2));
  await ensureDefaultAdminSeed(store, cipher);

  const runner = new MigrationRunner(store, buildBuiltinMigrations());
  const pendingDry = await runner.dryRunPending();
  const mig0006Dry = pendingDry.find((d) => d.id === '0006_document_vault_1_5_0');
  assert.ok(mig0006Dry);

  const up1 = await runner.runUp({ executedBy: 'test-migrator', targetVersion: '1.5.0' });
  assert.equal(up1.appliedCount, buildBuiltinMigrations().length);
  const status = await runner.getStatus();
  assert.equal(status.dbSchemaVersion, '1.5.0');

  const [comp] = await store.listCompanies();
  assert.equal(comp.featureFlags?.documentVault, false);

  // Idempotent re-run applies 0 migrations
  const up2 = await runner.runUp({ executedBy: 'test-migrator', targetVersion: '1.5.0' });
  assert.equal(up2.appliedCount, 0);

  // Also verify raw pre-1.5.0 records without documentVault key through dryRun -> up -> down
  let rawCompanies: Array<Record<string, unknown>> = [{ id: comp.id, name: comp.name, featureFlags: { bulk_attendance: true } }];
  const rawStoreShim = {
    async exportAllCollections() {
      return { companies: rawCompanies };
    },
    async importCollectionRecords(_name: string, rows: Array<Record<string, unknown>>) {
      const byId = new Map(rawCompanies.map((r) => [String(r.id), r]));
      for (const r of rows) byId.set(String(r.id), r);
      rawCompanies = Array.from(byId.values());
      return rows.length;
    },
  } as unknown as MemoryStore;

  const dry = await DOCUMENT_VAULT_MIGRATION_1_5_0.dryRun({ store: rawStoreShim });
  assert.equal(dry.affectedCount, 1);

  const migUp = await DOCUMENT_VAULT_MIGRATION_1_5_0.up({ store: rawStoreShim, batchSize: 100 });
  assert.equal(migUp.done, true);
  assert.equal((rawCompanies[0].featureFlags as Record<string, unknown>).documentVault, false);

  const dryAfter = await DOCUMENT_VAULT_MIGRATION_1_5_0.dryRun({ store: rawStoreShim });
  assert.equal(dryAfter.affectedCount, 0);

  const downRes = await DOCUMENT_VAULT_MIGRATION_1_5_0.down({ store: rawStoreShim, batchSize: 100 });
  assert.equal(downRes.done, true);
  assert.equal('documentVault' in (rawCompanies[0].featureFlags as Record<string, unknown>), false);
});
