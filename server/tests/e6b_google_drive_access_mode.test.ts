import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import test from 'node:test';
import express from 'express';
import { createAppContext } from '../app-context.ts';
import { FieldCipher, hashPassword, uuidv7 } from '../crypto.ts';
import {
  DEFAULT_DRIVE_SYNC_INTERVAL_MINUTES,
  DocumentVaultService,
  GOOGLE_DRIVE_SCOPES,
  PersonalGoogleDriveFileStore,
  VaultProviderError,
  VaultSecretCipher,
  type FetchLike,
} from '../modules/document-vault.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import { createCompanyRouter } from '../routes/company-router.ts';
import { createModulesRouter, type RequestWithAuth } from '../routes/modules-router.ts';
import {
  ALL_DEFAULT_MODULES,
  defaultCompanyPolicies,
  MemoryStore,
  rolePermissions,
  type Company,
  type EmployeeRecord,
  type Role,
} from '../store.ts';
import { defaultFeatureFlagsMap } from '../version.ts';

interface MockDriveItem {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  bytes: Buffer;
  modifiedTime: string;
  trashed?: boolean;
  webViewLink?: string;
}

interface MockPersonalDriveState {
  accountEmail: string;
  rootFolderId: string;
  items: Map<string, MockDriveItem>;
  permissions: Array<{ id: string; type: string; role: string; emailAddress?: string; displayName?: string }>;
  permissionsForbidden?: boolean;
  requests: Array<{ method: string; url: string; auth: string }>;
  metaFetchCountById: Map<string, number>;
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';

function createMockPersonalDriveFetch(state: MockPersonalDriveState): FetchLike {
  let seq = 100;
  return async (rawUrl: string, init?: RequestInit): Promise<Response> => {
    const method = (init?.method || 'GET').toUpperCase();
    const u = new URL(rawUrl);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const auth = String(headers.Authorization || headers.authorization || '');

    if (u.hostname !== 'www.googleapis.com') {
      return new Response('Not found', { status: 404 });
    }
    state.requests.push({ method, url: rawUrl, auth });
    if (!auth.startsWith('Bearer ')) {
      return new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 401 });
    }

    // /drive/v3/about
    if (u.pathname === '/drive/v3/about' && method === 'GET') {
      return new Response(
        JSON.stringify({ user: { emailAddress: state.accountEmail, displayName: 'HR Drive Owner' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    // GET /drive/v3/files?q=...
    if (u.pathname === '/drive/v3/files' && method === 'GET') {
      const q = u.searchParams.get('q') || '';
      const parentMatch = /'([^']+)' in parents/.exec(q);
      const nameMatch = /name='([^']+)'/.exec(q);
      const mimeFolder = q.includes(`mimeType='${FOLDER_MIME}'`);
      const parentId = parentMatch?.[1];
      const files = Array.from(state.items.values())
        .filter((item) => {
          if (item.trashed) return false;
          if (parentId && !item.parents.includes(parentId)) return false;
          if (nameMatch && item.name !== nameMatch[1]) return false;
          if (mimeFolder && item.mimeType !== FOLDER_MIME) return false;
          return true;
        })
        .map((item) => ({
          id: item.id,
          name: item.name,
          mimeType: item.mimeType,
          size: String(item.bytes.length),
          modifiedTime: item.modifiedTime,
          parents: item.parents,
          webViewLink: item.webViewLink || `https://drive.google.com/file/d/${item.id}/view`,
        }));
      return new Response(JSON.stringify({ files }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // POST /drive/v3/files (create subfolder)
    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const body = JSON.parse(String(init?.body || '{}')) as {
        name: string;
        mimeType?: string;
        parents?: string[];
      };
      const id = `gd_sub_${seq++}`;
      state.items.set(id, {
        id,
        name: body.name,
        mimeType: body.mimeType || FOLDER_MIME,
        parents: body.parents || [],
        bytes: Buffer.alloc(0),
        modifiedTime: new Date().toISOString(),
        webViewLink: `https://drive.google.com/drive/folders/${id}`,
      });
      return new Response(JSON.stringify({ id, name: body.name, parents: body.parents }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // POST /upload/drive/v3/files (multipart upload)
    if (u.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const rawBuf = Buffer.from(init?.body as Uint8Array);
      const contentType = String(headers['Content-Type'] || '');
      const boundary = contentType.split('boundary=')[1] || '';
      const rawStr = rawBuf.toString('latin1');
      const firstSep = rawStr.indexOf(`--${boundary}`);
      const jsonStart = rawStr.indexOf('\r\n\r\n', firstSep) + 4;
      const secondSep = rawStr.indexOf(`\r\n--${boundary}`, jsonStart);
      const meta = JSON.parse(rawBuf.subarray(jsonStart, secondSep).toString('utf8')) as {
        name: string;
        parents: string[];
      };
      const binStart = rawStr.indexOf('\r\n\r\n', secondSep) + 4;
      const closingSep = rawStr.lastIndexOf(`\r\n--${boundary}--`);
      const bytes = Buffer.from(rawBuf.subarray(binStart, closingSep));
      const id = `gd_up_${seq++}`;
      state.items.set(id, {
        id,
        name: meta.name,
        mimeType: 'application/pdf',
        parents: meta.parents || [],
        bytes,
        modifiedTime: new Date().toISOString(),
        webViewLink: `https://drive.google.com/file/d/${id}/view`,
      });
      return new Response(JSON.stringify({ id, size: String(bytes.length), parents: meta.parents }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Permissions endpoint /drive/v3/files/:id/permissions
    const permMatch = /^\/drive\/v3\/files\/([^/]+)\/permissions$/.exec(u.pathname);
    if (permMatch && method === 'GET') {
      if (state.permissionsForbidden) {
        return new Response(JSON.stringify({ error: { message: 'Insufficient permission' } }), { status: 403 });
      }
      return new Response(JSON.stringify({ permissions: state.permissions }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // /drive/v3/files/:id
    const fileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (fileMatch) {
      const itemId = decodeURIComponent(fileMatch[1]);
      const item = state.items.get(itemId);
      if (!item) {
        return new Response(JSON.stringify({ error: { message: 'File not found' } }), { status: 404 });
      }
      if (method === 'GET') {
        if (u.searchParams.get('alt') === 'media') {
          return new Response(new Uint8Array(item.bytes), { status: 200 });
        }
        state.metaFetchCountById.set(itemId, (state.metaFetchCountById.get(itemId) || 0) + 1);
        return new Response(
          JSON.stringify({
            id: item.id,
            name: item.name,
            mimeType: item.mimeType,
            parents: item.parents,
            trashed: Boolean(item.trashed),
            webViewLink: item.webViewLink || `https://drive.google.com/drive/folders/${item.id}`,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'PATCH') {
        const body = JSON.parse(String(init?.body || '{}')) as { name?: string };
        if (body.name) item.name = body.name;
        return new Response(JSON.stringify({ id: item.id, name: item.name, parents: item.parents }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'DELETE') {
        state.items.delete(itemId);
        return new Response(null, { status: 204 });
      }
    }

    return new Response('Unhandled mock endpoint', { status: 404 });
  };
}

function buildSeededMockState(): MockPersonalDriveState {
  const rootFolderId = 'folder_company_vault';
  const subFolderId = 'folder_inside_hr';
  const outsideFolderId = 'folder_outside_personal';
  const items = new Map<string, MockDriveItem>();

  items.set(rootFolderId, {
    id: rootFolderId,
    name: 'Company HR Vault',
    mimeType: FOLDER_MIME,
    parents: ['my_drive_root'],
    bytes: Buffer.alloc(0),
    modifiedTime: '2026-12-01T10:00:00.000Z',
    webViewLink: `https://drive.google.com/drive/folders/${rootFolderId}`,
  });
  items.set(subFolderId, {
    id: subFolderId,
    name: 'Incoming Scans',
    mimeType: FOLDER_MIME,
    parents: [rootFolderId],
    bytes: Buffer.alloc(0),
    modifiedTime: '2026-12-01T10:05:00.000Z',
  });
  items.set('file_hand_added_direct', {
    id: 'file_hand_added_direct',
    name: 'Omar-Iqama-Scan.pdf',
    mimeType: 'application/pdf',
    parents: [rootFolderId],
    bytes: Buffer.from('%PDF-1.4\nhand-added-direct\n%%EOF', 'utf8'),
    modifiedTime: '2026-12-09T09:00:00.000Z',
    webViewLink: 'https://drive.google.com/file/d/file_hand_added_direct/view',
  });
  items.set('file_hand_added_nested', {
    id: 'file_hand_added_nested',
    name: 'Sara_Passport_2026.pdf',
    mimeType: 'application/pdf',
    parents: [subFolderId],
    bytes: Buffer.from('%PDF-1.4\nhand-added-nested\n%%EOF', 'utf8'),
    modifiedTime: '2026-12-09T09:15:00.000Z',
    webViewLink: 'https://drive.google.com/file/d/file_hand_added_nested/view',
  });

  // Items strictly OUTSIDE the chosen folder (must never be listed, read, renamed, or deleted!)
  items.set(outsideFolderId, {
    id: outsideFolderId,
    name: 'Personal Private Photos',
    mimeType: FOLDER_MIME,
    parents: ['my_drive_root'],
    bytes: Buffer.alloc(0),
    modifiedTime: '2026-12-01T08:00:00.000Z',
  });
  items.set('file_outside_secret', {
    id: 'file_outside_secret',
    name: 'Bank-Statement-Secret.pdf',
    mimeType: 'application/pdf',
    parents: [outsideFolderId],
    bytes: Buffer.from('%PDF-1.4\nOUTSIDE_SECRET\n%%EOF', 'utf8'),
    modifiedTime: '2026-12-09T08:30:00.000Z',
  });

  return {
    accountEmail: 'hr-vault@dedicated-company.example',
    rootFolderId,
    items,
    permissions: [
      { id: 'perm_owner', type: 'user', role: 'owner', emailAddress: 'hr-vault@dedicated-company.example', displayName: 'HR Vault' },
      { id: 'perm_editor', type: 'user', role: 'writer', emailAddress: 'colleague.hr@company.example', displayName: 'HR Colleague' },
    ],
    requests: [],
    metaFetchCountById: new Map(),
  };
}

async function setupHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e6b-vault-'));
  const store = new MemoryStore();
  const fieldCipher = new FieldCipher(Buffer.alloc(32, 7), Buffer.alloc(32, 3));
  const now = new Date().toISOString();
  const company: Company = {
    id: 'comp-e6b',
    slug: 'e6bcorp',
    code: 'E6BC',
    name: 'E6b Corp',
    appName: 'Smart Attendance',
    workSiteLabel: 'Project',
    registrationNumber: 'CR-E6B',
    isDemo: false,
    defaultTimezone: 'Asia/Riyadh',
    ...defaultCompanyPolicies(),
    defaultLanguage: 'en',
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    locationRetentionDays: 30,
    locationTrackingEnabled: false,
    enabledModules: [...ALL_DEFAULT_MODULES],
    departments: ['Operations', 'HR'],
    defaultShift: { startLocal: '08:00', endLocal: '17:00', graceMinutes: 15 },
    featureFlags: {
      ...defaultFeatureFlagsMap(),
      documentVault: true,
    },
    createdAtUtc: now,
    updatedAtUtc: now,
  };
  await store.createCompany(company);

  const adminId = 'usr-admin-e6b';
  await store.createUser({
    id: adminId,
    companyId: company.id,
    email: 'admin@e6b.example',
    fullName: 'E6b Admin',
    role: 'SuperAdmin',
    passwordHash: hashPassword('Pass123!'),
    mustChangePassword: false,
    active: true,
    createdAtUtc: now,
  });

  const emp1: EmployeeRecord = {
    id: 'emp-omar-1',
    companyId: company.id,
    userId: 'usr-omar-1',
    employeeCode: 'E6BC-0001',
    fullName: 'Omar Hassan',
    email: 'omar@e6b.example',
    department: 'Operations',
    role: 'Employee',
    workSiteId: 'site-1',
    nationalIdEncrypted: fieldCipher.encrypt('1020304050'),
    nationalIdHash: fieldCipher.searchHash('1020304050'),
    nationalIdMasked: '10******50',
    mobileEncrypted: fieldCipher.encrypt('+966500000001'),
    mobileHash: fieldCipher.searchHash('+966500000001'),
    mobileMasked: '+9665****01',
    consentRecordedAtUtc: now,
    consentVersion: '1.0',
    retentionUntilUtc: now,
    active: true,
    createdAtUtc: now,
  };
  const emp2: EmployeeRecord = {
    id: 'emp-sara-2',
    companyId: company.id,
    userId: 'usr-sara-2',
    employeeCode: 'E6BC-0002',
    fullName: 'Sara Ali',
    email: 'sara@e6b.example',
    department: 'HR',
    role: 'Employee',
    workSiteId: 'site-1',
    nationalIdEncrypted: fieldCipher.encrypt('2030405060'),
    nationalIdHash: fieldCipher.searchHash('2030405060'),
    nationalIdMasked: '20******60',
    mobileEncrypted: fieldCipher.encrypt('+966500000002'),
    mobileHash: fieldCipher.searchHash('+966500000002'),
    mobileMasked: '+9665****02',
    consentRecordedAtUtc: now,
    consentVersion: '1.0',
    retentionUntilUtc: now,
    active: true,
    createdAtUtc: now,
  };
  await store.createEmployee(emp1);
  await store.createEmployee(emp2);

  const localStorage = new LocalFileStorage(tmpDir);
  const mockState = buildSeededMockState();
  const mockFetch = createMockPersonalDriveFetch(mockState);
  const documentVault = new DocumentVaultService({
    getStore: () => store,
    localFileStorage: localStorage,
    cipher: new VaultSecretCipher({ masterKey: 'e6b-test-master-secret' }),
    fetchFn: mockFetch,
    retryBaseMs: 1,
  });

  const ctx = createAppContext(() => store, fieldCipher, {
    geofenceFilePath: path.join(tmpDir, 'geofence-zones.json'),
    backupDir: path.join(tmpDir, 'backups'),
    stagingDir: path.join(tmpDir, 'staging'),
  });
  ctx.fileStorage = localStorage;
  ctx.documentVault = documentVault;

  const app = express();
  app.use(express.json({ limit: '5mb' }));

  const principal = {
    sessionId: 'sess-e6b',
    scope: 'workspace' as const,
    userId: adminId,
    companyId: company.id,
    activeCompanyId: company.id,
    email: 'admin@e6b.example',
    fullName: 'E6b Admin',
    role: 'SuperAdmin' as Role,
    permissions: rolePermissions('SuperAdmin'),
    mustChangePassword: false,
  };

  const deps = {
    authMiddleware: ((req: RequestWithAuth, _res: express.Response, next: express.NextFunction) => {
      req.principal = principal;
      next();
    }) as express.RequestHandler,
    onboardingMiddleware: ((_req: express.Request, _res: express.Response, next: express.NextFunction) =>
      next()) as express.RequestHandler,
    optionalSessionMiddleware: ((req: RequestWithAuth, _res: express.Response, next: express.NextFunction) => {
      req.principal = principal;
      next();
    }) as express.RequestHandler,
    requirePermission: () => ((_req: express.Request, _res: express.Response, next: express.NextFunction) => next()),
    requireModule: () => ((_req: express.Request, _res: express.Response, next: express.NextFunction) => next()),
    asyncHandler:
      (fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void) =>
      (req: express.Request, res: express.Response, next: express.NextFunction) => {
        Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
      },
    setSessionCookie: () => undefined,
    setCsrfCookie: () => undefined,
  };

  app.use(
    '/api/v1',
    createCompanyRouter({
      ctx,
      authMiddleware: deps.authMiddleware,
      requirePermission: deps.requirePermission,
      asyncHandler: deps.asyncHandler,
      getStore: () => store,
    }),
  );
  app.use('/api/v1', createModulesRouter(ctx, deps));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api/v1`;

  async function apiJson(method: string, route: string, body?: unknown, headers?: Record<string, string>) {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(headers || {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: Record<string, any> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, any>) : {};
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json };
  }

  return {
    tmpDir,
    store,
    company,
    emp1,
    emp2,
    mockState,
    mockFetch,
    documentVault,
    apiJson,
    close: async () => {
      documentVault.stopSyncScheduler();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('Task E6b: Personal Google Drive default access mode is app_files_only and mode switch requires fresh Google OAuth consent + audit entry', async () => {
  const h = await setupHarness();
  try {
    // 1. Connect initially in default App files only mode (drive.file)
    const connectDefault = await h.apiJson('POST', `/companies/${h.company.id}/document-vault/google_drive/connect`, {
      accessToken: 'tok-app-files-1',
      accessMode: 'app_files_only',
      rootFolderId: h.mockState.rootFolderId,
      grantedScope: GOOGLE_DRIVE_SCOPES.app_files_only,
    });
    assert.equal(connectDefault.status, 200);
    assert.equal(connectDefault.json.provider.config.authMode, 'oauth_personal');
    assert.equal(connectDefault.json.provider.config.accessMode, 'app_files_only');
    assert.equal(connectDefault.json.provider.config.syncIntervalMinutes, DEFAULT_DRIVE_SYNC_INTERVAL_MINUTES);
    assert.equal(connectDefault.json.provider.secretStatus.requiresReconnect, false);
    assert.equal(connectDefault.json.provider.canActivate, true);
    assert.equal(connectDefault.json.sharing.connectedEmail, h.mockState.accountEmail);
    assert.ok(String(connectDefault.json.sharing.folderUrl).includes(h.mockState.rootFolderId));

    // 2. Switch to full_folder_access -> invalidates token, requires reconnect, logs audit entry
    const switched = await h.apiJson('POST', `/companies/${h.company.id}/document-vault/google_drive/access-mode`, {
      accessMode: 'full_folder_access',
      rootFolderId: h.mockState.rootFolderId,
    });
    assert.equal(switched.status, 200);
    assert.equal(switched.json.provider.config.accessMode, 'full_folder_access');
    assert.equal(switched.json.provider.secretStatus.requiresReconnect, true);
    assert.equal(switched.json.provider.secretStatus.hasOauthToken, false);
    assert.equal(switched.json.provider.canActivate, false);

    // Syncing or activating before reconnecting MUST fail with RECONNECT_REQUIRED
    const syncBlocked = await h.apiJson('POST', '/employees/documents/unassigned/sync', {});
    assert.equal(syncBlocked.status, 403);
    assert.equal(syncBlocked.json.code, 'RECONNECT_REQUIRED');

    const activateBlocked = await h.apiJson(
      'POST',
      `/companies/${h.company.id}/document-vault/google_drive/activate`,
      {},
    );
    assert.equal(activateBlocked.status, 403);
    assert.equal(activateBlocked.json.code, 'RECONNECT_REQUIRED');

    // Reconnecting with only drive.file scope for full_folder_access must be rejected
    const wrongScopeConnect = await h.apiJson(
      'POST',
      `/companies/${h.company.id}/document-vault/google_drive/connect`,
      {
        accessToken: 'tok-wrong-scope',
        accessMode: 'full_folder_access',
        rootFolderId: h.mockState.rootFolderId,
        grantedScope: GOOGLE_DRIVE_SCOPES.app_files_only,
      },
    );
    assert.equal(wrongScopeConnect.status, 403);
    assert.equal(wrongScopeConnect.json.code, 'PERMISSION_DENIED');

    // Reconnecting with full drive consent succeeds and enables activation
    const reconnectFull = await h.apiJson(
      'POST',
      `/companies/${h.company.id}/document-vault/google_drive/connect`,
      {
        accessToken: 'tok-full-access-1',
        accessMode: 'full_folder_access',
        rootFolderId: h.mockState.rootFolderId,
        grantedScope: GOOGLE_DRIVE_SCOPES.full_folder_access,
      },
    );
    assert.equal(reconnectFull.status, 200);
    assert.equal(reconnectFull.json.provider.config.accessMode, 'full_folder_access');
    assert.equal(reconnectFull.json.provider.secretStatus.requiresReconnect, false);
    assert.equal(reconnectFull.json.provider.canActivate, true);

    const activateOk = await h.apiJson(
      'POST',
      `/companies/${h.company.id}/document-vault/google_drive/activate`,
      {},
    );
    assert.equal(activateOk.status, 200);
    assert.equal(activateOk.json.activeProvider, 'google_drive');

    // 3. Switch back to app_files_only -> blocks again until fresh drive.file consent
    const switchBack = await h.apiJson('POST', `/companies/${h.company.id}/document-vault/google_drive/access-mode`, {
      accessMode: 'app_files_only',
    });
    assert.equal(switchBack.status, 200);
    assert.equal(switchBack.json.provider.secretStatus.requiresReconnect, true);
    assert.equal(switchBack.json.provider.config.accessMode, 'app_files_only');

    const syncAfterSwitchBack = await h.apiJson('POST', '/employees/documents/unassigned/sync', {});
    assert.equal(syncAfterSwitchBack.status, 403);
    assert.equal(syncAfterSwitchBack.json.code, 'RECONNECT_REQUIRED');

    const reconnectBack = await h.apiJson(
      'POST',
      `/companies/${h.company.id}/document-vault/google_drive/connect`,
      {
        accessToken: 'tok-app-files-2',
        accessMode: 'app_files_only',
        rootFolderId: h.mockState.rootFolderId,
        grantedScope: GOOGLE_DRIVE_SCOPES.app_files_only,
      },
    );
    assert.equal(reconnectBack.status, 200);
    assert.equal(reconnectBack.json.provider.config.accessMode, 'app_files_only');
    assert.equal(reconnectBack.json.provider.secretStatus.requiresReconnect, false);

    // Audit trail recorded both mode switches & reconnections
    const auditPage = await h.store.queryAudit({ companyId: h.company.id, limit: 100 });
    const modeSwitches = auditPage.items.filter((a) => a.action === 'document_vault.google_drive_mode_switched');
    assert.equal(modeSwitches.length, 2);
  } finally {
    await h.close();
  }
});

test('Task E6b: Full-access mode enforces strict root-folder containment (parent chain check + cache) and never lists or alters outside items', async () => {
  const h = await setupHarness();
  try {
    const driveStore = new PersonalGoogleDriveFileStore(
      {
        authMode: 'oauth_personal',
        accessMode: 'full_folder_access',
        rootFolderId: h.mockState.rootFolderId,
        grantedScope: GOOGLE_DRIVE_SCOPES.full_folder_access,
        requiresReconnect: false,
      },
      { oauthAccessToken: 'tok-containment' },
      { fetchFn: h.mockFetch, retryBaseMs: 1 },
    );

    // Nested file inside root -> subfolder succeeds & caches parent chain
    const nestedBytes = await driveStore.get('file_hand_added_nested');
    assert.equal(nestedBytes.toString('utf8'), '%PDF-1.4\nhand-added-nested\n%%EOF');
    const fetchesAfterFirst = h.mockState.metaFetchCountById.get('file_hand_added_nested') || 0;
    assert.equal(fetchesAfterFirst, 1);

    // Repeat access uses containmentCache (no extra metadata lookup for that file)
    await driveStore.get('file_hand_added_nested');
    assert.equal(h.mockState.metaFetchCountById.get('file_hand_added_nested') || 0, fetchesAfterFirst);

    // Attempting to read, rename, or delete a file OUTSIDE root folder is refused with 403 OUTSIDE_ROOT_FOLDER
    await assert.rejects(
      () => driveStore.get('file_outside_secret'),
      (err: unknown) => err instanceof VaultProviderError && err.code === 'OUTSIDE_ROOT_FOLDER' && err.statusCode === 403,
    );
    await assert.rejects(
      () => driveStore.renameFile('file_outside_secret', 'Hacked.pdf'),
      (err: unknown) => err instanceof VaultProviderError && err.code === 'OUTSIDE_ROOT_FOLDER',
    );
    await assert.rejects(
      () => driveStore.delete('file_outside_secret'),
      (err: unknown) => err instanceof VaultProviderError && err.code === 'OUTSIDE_ROOT_FOLDER',
    );
    // Attempting to delete the root folder itself is refused
    await assert.rejects(
      () => driveStore.delete(h.mockState.rootFolderId),
      (err: unknown) => err instanceof VaultProviderError && err.code === 'OUTSIDE_ROOT_FOLDER',
    );

    // Verify outside file remained untouched in mock Drive
    const outsideItem = h.mockState.items.get('file_outside_secret');
    assert.ok(outsideItem);
    assert.equal(outsideItem.name, 'Bank-Statement-Secret.pdf');

    // Listing folder files returns ONLY inside files (never outside file)
    const listed = await driveStore.listFolderFiles();
    const listedIds = listed.map((f) => f.id).sort();
    assert.deepEqual(listedIds, ['file_hand_added_direct', 'file_hand_added_nested']);
    assert.equal(listed.find((f) => f.id === 'file_hand_added_nested')?.folderPath, 'Incoming Scans');
  } finally {
    await h.close();
  }
});

test('Task E6b: Hand-added Drive files sync (manual & 30-min scheduled job) into Unassigned files and assign cleanly with optional rename + sharing info', async () => {
  const h = await setupHarness();
  try {
    // Connect in full_folder_access mode
    const connectRes = await h.apiJson(
      'POST',
      `/companies/${h.company.id}/document-vault/google_drive/connect`,
      {
        accessToken: 'tok-sync-1',
        accessMode: 'full_folder_access',
        rootFolderId: h.mockState.rootFolderId,
        grantedScope: GOOGLE_DRIVE_SCOPES.full_folder_access,
        syncIntervalMinutes: 30,
        autoSyncEnabled: true,
      },
    );
    assert.equal(connectRes.status, 200);

    // Sharing info shows connected account, Drive folder link, and collaborators
    const sharingRes = await h.apiJson(
      'GET',
      `/companies/${h.company.id}/document-vault/google_drive/sharing`,
    );
    assert.equal(sharingRes.status, 200);
    assert.equal(sharingRes.json.connectedEmail, h.mockState.accountEmail);
    assert.ok(String(sharingRes.json.folderUrl).includes(h.mockState.rootFolderId));
    assert.equal(sharingRes.json.permissionsReadable, true);
    assert.equal(sharingRes.json.collaborators.length, 2);

    // When permissions API fails with 403, sharing endpoint still succeeds cleanly with permissionsReadable: false
    h.mockState.permissionsForbidden = true;
    const sharingRestricted = await h.apiJson(
      'GET',
      `/companies/${h.company.id}/document-vault/google_drive/sharing`,
    );
    assert.equal(sharingRestricted.status, 200);
    assert.equal(sharingRestricted.json.permissionsReadable, false);
    assert.equal(sharingRestricted.json.connectedEmail, h.mockState.accountEmail);

    // Manual Sync now from Documents > Unassigned files
    const syncRes = await h.apiJson('POST', '/employees/documents/unassigned/sync', {});
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.json.scannedCount, 2);
    assert.equal(syncRes.json.unassignedCount, 2);

    const unassignedBefore = await h.apiJson('GET', '/employees/documents/unassigned');
    assert.equal(unassignedBefore.status, 200);
    const idsBefore = (unassignedBefore.json.items as Array<{ driveFileId: string }>).map((x) => x.driveFileId).sort();
    assert.deepEqual(idsBefore, ['file_hand_added_direct', 'file_hand_added_nested']);

    // Assign first file WITHOUT renaming in Drive
    const assignKeepName = await h.apiJson(
      'POST',
      '/employees/documents/unassigned/file_hand_added_direct/assign',
      {
        employeeId: h.emp1.id,
        docType: 'iqama',
        renameInDrive: false,
      },
    );
    assert.equal(assignKeepName.status, 201);
    assert.equal(assignKeepName.json.renamedInDrive, false);
    assert.equal(assignKeepName.json.document.originalName, 'Omar-Iqama-Scan.pdf');
    assert.equal(assignKeepName.json.unassignedCount, 1);
    assert.equal(h.mockState.items.get('file_hand_added_direct')?.name, 'Omar-Iqama-Scan.pdf');

    // Assign second file WITH optional automatic rename (employeeCode + _ + docType)
    const assignWithRename = await h.apiJson(
      'POST',
      '/employees/documents/unassigned/file_hand_added_nested/assign',
      {
        employeeId: h.emp2.id,
        docType: 'passport',
        renameInDrive: true,
      },
    );
    assert.equal(assignWithRename.status, 201);
    assert.equal(assignWithRename.json.renamedInDrive, true);
    assert.equal(assignWithRename.json.document.originalName, 'E6BC-0002_passport.pdf');
    assert.equal(assignWithRename.json.unassignedCount, 0);
    assert.equal(h.mockState.items.get('file_hand_added_nested')?.name, 'E6BC-0002_passport.pdf');

    // Drop a brand-new hand-added file and verify the 30-min scheduled job picks it up only once due
    h.mockState.items.set('file_hand_added_scheduled', {
      id: 'file_hand_added_scheduled',
      name: 'NewHireContract.pdf',
      mimeType: 'application/pdf',
      parents: [h.mockState.rootFolderId],
      bytes: Buffer.from('%PDF-1.4\nnew-contract\n%%EOF', 'utf8'),
      modifiedTime: new Date().toISOString(),
    });

    // Not due immediately (< 30 min since manual sync)
    const earlyRun = await h.documentVault.runDueScheduledSyncs(Date.now() + 5 * 60_000);
    assert.equal(earlyRun.length, 0);

    // Due after 31 minutes
    const dueRun = await h.documentVault.runDueScheduledSyncs(Date.now() + 31 * 60_000);
    assert.equal(dueRun.length, 1);
    assert.equal(dueRun[0].ok, true);
    assert.equal(dueRun[0].scannedCount, 3);

    // Previously assigned files do NOT return to unassigned; only the new file appears!
    const unassignedAfterSched = await h.apiJson('GET', '/employees/documents/unassigned');
    assert.equal(unassignedAfterSched.status, 200);
    assert.equal(unassignedAfterSched.json.items.length, 1);
    assert.equal(unassignedAfterSched.json.items[0].driveFileId, 'file_hand_added_scheduled');
  } finally {
    await h.close();
  }
});
