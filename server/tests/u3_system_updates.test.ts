import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { FieldCipher, hashPassword } from '../crypto.ts';
import { createAppContext } from '../app-context.ts';
import { buildBuiltinMigrations, computeMigrationChecksum, createAdditiveFieldMigration, type SerializedMigrationDef } from '../modules/migrations.ts';
import { canonicalReleasePayload, sha256Json, type UploadedReleasePackage } from '../modules/updates.ts';
import { createSystemRouter } from '../routes/system-router.ts';
import { MemoryStore, ensureDefaultAdminSeed, rolePermissions, type Role } from '../store.ts';
import type { RequestWithAuth } from '../routes/modules-router.ts';
import { getCodeVersion } from '../version.ts';

async function createU3Harness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-u3-updates-'));
  const keyPair = crypto.generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 9), Buffer.alloc(32, 4));
  await ensureDefaultAdminSeed(store, cipher);

  // Set deterministic SuperAdmin password & seed HR user
  const users = await store.listCompanies().then(async (cs) => {
    const cid = cs[0].id;
    const all = (await store.exportAllCollections()).users ?? [];
    for (const u of all) {
      if (u.role === 'SuperAdmin') {
        await store.updateUserPassword(String(u.id), hashPassword('SuperSecret#2026'), false);
      }
    }
    await store.createUser({
      id: 'hr-user-u3',
      companyId: cid,
      email: 'hr-u3@example.com',
      fullName: 'HR Reviewer',
      role: 'HR',
      passwordHash: hashPassword('HrSecret#2026'),
      active: true,
      mustChangePassword: false,
      createdAtUtc: new Date().toISOString(),
    });
    return { cid };
  });

  const ctx = createAppContext(() => store, cipher, {
    backupDir: path.join(tmpDir, 'backups'),
    backupEncryptionKey: 'u3-test-backup-key',
    releasePublicKeyPem: keyPair.publicKey,
    stagingDir: path.join(tmpDir, 'staging'),
  });
  await ctx.migrations.runUp({ executedBy: 'test-init', targetVersion: getCodeVersion() });

  const app = express();
  app.use(express.json({ limit: '5mb' }));

  const asyncHandler = (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ): express.RequestHandler => (req, res, next) => {
    Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
  };

  const authMiddleware: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const role = (String(req.headers['x-test-role'] || '') || '') as Role;
    const userId = String(req.headers['x-test-user'] || '');
    if (!role || !userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const u = await store.getUserById(userId);
    req.principal = {
      sessionId: `sess-${userId}`,
      scope: 'workspace',
      userId,
      companyId: users.cid,
      activeCompanyId: users.cid,
      email: u?.email || `${userId}@example.com`,
      fullName: u?.fullName || userId,
      role,
      permissions: rolePermissions(role),
      mustChangePassword: false,
    };
    next();
  });

  app.use('/api/v1/system', createSystemRouter(ctx, { authMiddleware, asyncHandler }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  const superUser = (await store.exportAllCollections()).users.find((u) => u.role === 'SuperAdmin')!;
  const superId = String(superUser.id);

  return {
    tmpDir,
    keyPair,
    store,
    ctx,
    server,
    baseUrl,
    companyId: users.cid,
    superId,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function buildSignedTestRelease(privateKeyPem: string, baseVersion: string): UploadedReleasePackage {
  const nextVersion = '1.6.0';
  const migDef = createAdditiveFieldMigration({
    id: '0007_add_companies_rollout_tier',
    version: nextVersion,
    name: 'add_companies_rollout_tier',
    description: 'Add optional rolloutTier field to companies',
    collection: 'companies',
    fieldName: 'rolloutTier',
    defaultValue: 'standard',
  });
  const migSpec: SerializedMigrationDef = {
    id: migDef.id,
    version: migDef.version,
    name: migDef.name,
    description: migDef.description,
    checksum: computeMigrationChecksum(migDef),
    kind: 'additive_field',
    collection: 'companies',
    fieldName: 'rolloutTier',
    defaultValue: 'standard',
  };

  const appBundle = {
    version: nextVersion,
    builtAtUtc: new Date().toISOString(),
    serverEntrySha256: 'abc123',
    webBundleSha256: 'def456',
    translationsIncluded: ['en', 'ar'],
    featureFlagsCatalog: [],
  };
  const migrationPack = {
    targetSchemaVersion: nextVersion,
    migrations: [migSpec],
    schemaSnapshot: { version: nextVersion },
  };
  const unsigned = {
    releaseId: `rel-v${nextVersion}-u3test`,
    version: nextVersion,
    minBaseVersion: baseVersion,
    maxBaseVersion: baseVersion,
    createdAtUtc: new Date().toISOString(),
    appBundleSha256: sha256Json(appBundle),
    migrationPackSha256: sha256Json(migrationPack),
    extraFiles: [],
    releaseNotes: `Test v${nextVersion} update with rolloutTier field and new feature flag`,
    newFeatureFlags: [
      {
        key: 'smart_overtime_alerts',
        labelEn: 'Smart Overtime Alerts',
        labelAr: 'تنبيهات العمل الإضافي الذكية',
        description: 'Notify managers before daily OT cap',
        introducedIn: nextVersion,
        defaultEnabled: false,
      },
    ],
    deployStrategy: 'hybrid' as const,
  };
  const sig = crypto
    .sign(null, Buffer.from(canonicalReleasePayload(unsigned), 'utf8'), crypto.createPrivateKey(privateKeyPem))
    .toString('base64');

  return {
    manifest: { ...unsigned, signatureBase64: sig },
    appBundle,
    migrationPack,
  };
}

test('U3: System Updates endpoints strictly enforce SuperAdmin-only access, fresh password re-entry, signed upload, 7-step apply, rollout, rollback, and CSV/PDF export', async () => {
  const h = await createU3Harness();
  try {
    // Non-SuperAdmin roles get 403 SUPERADMIN_ONLY
    for (const deniedRole of ['CompanyAdmin', 'HR', 'Manager', 'Employee']) {
      const res = await fetch(`${h.baseUrl}/system/version`, {
        headers: { 'x-test-role': deniedRole, 'x-test-user': 'hr-user-u3' },
      });
      assert.equal(res.status, 403);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'SUPERADMIN_ONLY');
    }

    // SuperAdmin gets 200 on /version
    const verRes = await fetch(`${h.baseUrl}/system/version`, {
      headers: { 'x-test-role': 'SuperAdmin', 'x-test-user': h.superId },
    });
    assert.equal(verRes.status, 200);
    const verBody = (await verRes.json()) as { codeVersion: string; schemaVersion: string };
    assert.equal(verBody.codeVersion, getCodeVersion());
    assert.ok(verBody.schemaVersion.startsWith('1.5'));

    // Unsigned / tampered release package is rejected cleanly
    const validPkg = buildSignedTestRelease(h.keyPair.privateKey, getCodeVersion());
    const tamperedPkg: UploadedReleasePackage = {
      ...validPkg,
      manifest: { ...validPkg.manifest, signatureBase64: Buffer.from('bad-sig').toString('base64') },
    };
    const badUpload = await fetch(`${h.baseUrl}/system/updates/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'SuperAdmin',
        'x-test-user': h.superId,
      },
      body: JSON.stringify(tamperedPkg),
    });
    assert.equal(badUpload.status, 400);

    // Valid signed release package verifies signature & returns PreflightReport
    const uploadRes = await fetch(`${h.baseUrl}/system/updates/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'SuperAdmin',
        'x-test-user': h.superId,
      },
      body: JSON.stringify(validPkg),
    });
    assert.equal(uploadRes.status, 201);
    const uploaded = (await uploadRes.json()) as {
      releaseId: string;
      preflight: { compatible: boolean; signatureVerified: boolean; totalAffectedRecords: number };
    };
    assert.equal(uploaded.preflight.compatible, true);
    assert.equal(uploaded.preflight.signatureVerified, true);
    assert.ok(uploaded.preflight.totalAffectedRecords >= 1);

    // Apply without fresh password re-entry returns 403 REAUTH_REQUIRED
    const blockedApply = await fetch(`${h.baseUrl}/system/updates/apply`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'SuperAdmin',
        'x-test-user': h.superId,
      },
      body: JSON.stringify({
        releaseId: uploaded.releaseId,
        enableMaintenanceMode: true,
        rolloutMode: 'demo_first',
      }),
    });
    assert.equal(blockedApply.status, 403);

    // Wrong password rejected; correct password issues reauthToken
    const badPwd = await fetch(`${h.baseUrl}/system/verify-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'SuperAdmin',
        'x-test-user': h.superId,
      },
      body: JSON.stringify({ password: 'WrongPassword!' }),
    });
    assert.equal(badPwd.status, 403);

    const goodPwd = await fetch(`${h.baseUrl}/system/verify-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'SuperAdmin',
        'x-test-user': h.superId,
      },
      body: JSON.stringify({ password: 'SuperSecret#2026' }),
    });
    assert.equal(goodPwd.status, 200);
    const { reauthToken } = (await goodPwd.json()) as { reauthToken: string };

    // Execute 7-step apply wizard with demo_first feature rollout
    const applyRes = await fetch(`${h.baseUrl}/system/updates/apply`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'SuperAdmin',
        'x-test-user': h.superId,
        'x-reauth-token': reauthToken,
      },
      body: JSON.stringify({
        releaseId: uploaded.releaseId,
        enableMaintenanceMode: true,
        rolloutMode: 'demo_first',
      }),
    });
    assert.equal(applyRes.status, 200);
    const job = (await applyRes.json()) as {
      status: string;
      toVersion: string;
      steps: Array<{ status: string }>;
      preUpdateBackup?: { id: string };
    };
    assert.equal(job.status, 'completed');
    assert.equal(job.toVersion, '1.6.0');
    assert.equal(job.steps.length, 7);
    assert.ok(job.preUpdateBackup?.id);

    const compAfterApply = await h.store.getCompanyById(h.companyId);
    assert.equal(compAfterApply?.featureFlags?.smart_overtime_alerts, true);

    // Export CSV and PDF history
    const csvRes = await fetch(`${h.baseUrl}/system/updates/history/export?format=csv`, {
      headers: { 'x-test-role': 'SuperAdmin', 'x-test-user': h.superId },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /1\.6\.0/);

    const pdfRes = await fetch(`${h.baseUrl}/system/updates/history/export?format=pdf`, {
      headers: { 'x-test-role': 'SuperAdmin', 'x-test-user': h.superId },
    });
    assert.equal(pdfRes.status, 200);
    const pdfText = await pdfRes.text();
    assert.ok(pdfText.startsWith('%PDF-1.4'));

    // Rollback to baseVersion runs down migration cleanly
    const rollbackRes = await fetch(`${h.baseUrl}/system/updates/rollback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': 'SuperAdmin',
        'x-test-user': h.superId,
        'x-reauth-token': reauthToken,
      },
      body: JSON.stringify({ targetVersion: getCodeVersion(), reason: 'Verify safe rollback' }),
    });
    assert.equal(rollbackRes.status, 200);
    const rb = (await rollbackRes.json()) as { rolledBackMigrations: number; schemaVersion: string; dataLossWindowExplanation: string };
    assert.equal(rb.rolledBackMigrations, 1);
    assert.ok(rb.schemaVersion.startsWith('1.5'));
    assert.ok(rb.dataLossWindowExplanation.length > 10);
  } finally {
    await h.close();
  }
});
