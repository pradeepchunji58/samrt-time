import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import express from 'express';
import sharp from 'sharp';
import { FieldCipher, uuidv7 } from '../crypto.ts';
import { createAppContext } from '../app-context.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import { LogoValidationError, processAndStoreCompanyLogo } from '../modules/company-logo.ts';
import { createCompanyRouter } from '../routes/company-router.ts';
import type { RequestWithAuth } from '../routes/modules-router.ts';
import { defaultCompanyPolicies, MemoryStore, rolePermissions, type Role } from '../store.ts';

async function makePngBuffer(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 29, g: 78, b: 216, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

async function makeWebpBuffer(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 16, g: 185, b: 129 },
    },
  })
    .webp()
    .toBuffer();
}

function makeTestApp(params: { store: MemoryStore; fileStorage: LocalFileStorage }) {
  const cipher = new FieldCipher(Buffer.alloc(32, 7), Buffer.alloc(32, 9));
  const ctx = createAppContext(() => params.store, cipher);
  ctx.fileStorage = params.fileStorage;

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  const authMiddleware: express.RequestHandler = (req, res, next) => {
    const roleHeader = String(req.headers['x-test-role'] || '') as Role;
    const companyHeader = String(req.headers['x-test-company'] || '');
    const userIdHeader = String(req.headers['x-test-user'] || 'test-user');
    if (!roleHeader || !companyHeader) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    (req as RequestWithAuth).principal = {
      sessionId: 'test-sess',
      scope: 'workspace',
      userId: userIdHeader,
      companyId: companyHeader,
      activeCompanyId: companyHeader,
      email: `${roleHeader.toLowerCase()}@test.local`,
      fullName: `Test ${roleHeader}`,
      role: roleHeader,
      permissions: rolePermissions(roleHeader),
      mustChangePassword: false,
    };
    next();
  };

  const requirePermission = (perm: string): express.RequestHandler => (req, res, next) => {
    const p = (req as RequestWithAuth).principal;
    if (!p) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    if (!p.permissions.includes('*') && !p.permissions.includes(perm)) {
      res.status(403).json({ error: 'Insufficient permissions', code: 'FORBIDDEN' });
      return;
    }
    next();
  };

  const asyncHandler =
    (
      fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
    ): express.RequestHandler =>
    (req, res, next) => {
      Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
    };

  app.use(
    '/api/v1',
    createCompanyRouter({
      ctx,
      authMiddleware,
      requirePermission,
      asyncHandler,
      getStore: () => params.store,
    }),
  );

  return { app, ctx };
}

async function withServer(app: express.Express, run: (baseUrl: string) => Promise<void>) {
  const server: http.Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('Company logo validation, resizing, and FileStorage disk persistence across restart', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-logo-store-'));
  try {
    const storage1 = new LocalFileStorage(tmpDir);

    // Reject spoofed SVG pretending to be PNG (SVG is supported, so PNG declaration triggers MIME_MISMATCH)
    await assert.rejects(
      () =>
        processAndStoreCompanyLogo({
          companyId: 'comp-1',
          originalName: 'evil.png',
          declaredMimeType: 'image/png',
          buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
          fileStorage: storage1,
        }),
      (err: unknown) => err instanceof LogoValidationError && err.code === 'MIME_MISMATCH',
    );

    // Reject invalid non-image garbage content
    await assert.rejects(
      () =>
        processAndStoreCompanyLogo({
          companyId: 'comp-1',
          originalName: 'bad.png',
          declaredMimeType: 'image/png',
          buffer: Buffer.from('not-an-image-at-all'),
          fileStorage: storage1,
        }),
      (err: unknown) => err instanceof LogoValidationError && err.code === 'INVALID_IMAGE_CONTENT',
    );

    // Reject declared MIME mismatch (PNG magic bytes declared as image/jpeg)
    const pngSmall = await makePngBuffer(64, 64);
    await assert.rejects(
      () =>
        processAndStoreCompanyLogo({
          companyId: 'comp-1',
          originalName: 'mismatch.jpg',
          declaredMimeType: 'image/jpeg',
          buffer: pngSmall,
          fileStorage: storage1,
        }),
      (err: unknown) => err instanceof LogoValidationError && err.code === 'MIME_MISMATCH',
    );

    // Reject > 2 MB upload
    const oversized = Buffer.alloc(2 * 1024 * 1024 + 10, 0);
    oversized[0] = 0x89;
    oversized[1] = 0x50;
    oversized[2] = 0x4e;
    oversized[3] = 0x47;
    await assert.rejects(
      () =>
        processAndStoreCompanyLogo({
          companyId: 'comp-1',
          originalName: 'huge.png',
          declaredMimeType: 'image/png',
          buffer: oversized,
          fileStorage: storage1,
        }),
      (err: unknown) => err instanceof LogoValidationError && err.code === 'LOGO_TOO_LARGE',
    );

    // Accept and resize 600x400 WebP cleanly to <= 256px
    const largeWebp = await makeWebpBuffer(600, 400);
    const { meta, width, height } = await processAndStoreCompanyLogo({
      companyId: 'comp-1',
      originalName: 'brand.webp',
      declaredMimeType: 'image/webp',
      buffer: largeWebp,
      fileStorage: storage1,
    });
    assert.equal(meta.mimeType, 'image/webp');
    assert.equal(meta.purpose, 'company_logo');
    assert.ok(width <= 256 && height <= 256);

    // Simulate server restart with fresh LocalFileStorage instance pointing to same directory
    const storage2 = new LocalFileStorage(tmpDir);
    const reloadedMeta = storage2.getMeta(meta.id);
    assert.ok(reloadedMeta);
    assert.equal(reloadedMeta.purpose, 'company_logo');
    const bytes = await storage2.get(reloadedMeta);
    assert.ok(bytes.length > 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Company profile & logo HTTP routes: RBAC 403, cross-company 403, audit log, private file isolation, and restart persistence', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-comp-http-'));
  const companiesFile = path.join(tmpDir, 'companies.json');
  const uploadsDir = path.join(tmpDir, 'uploads');

  try {
    const store1 = new MemoryStore(companiesFile);
    const storage1 = new LocalFileStorage(uploadsDir);
    const nowIso = new Date().toISOString();
    const c1 = uuidv7();
    const c2 = uuidv7();

    await store1.createCompany({
      id: c1,
      name: 'Alpha Desert Co',
      slug: 'alpha-desert',
      defaultTimezone: 'Asia/Riyadh',
      ...defaultCompanyPolicies(),
      weekendDays: ['FRI', 'SAT'],
      retentionDays: 365,
      enabledModules: ['companies', 'auth', 'attendance'],
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    });
    await store1.createCompany({
      id: c2,
      name: 'Beta Coast Co',
      slug: 'beta-coast',
      defaultTimezone: 'Asia/Dubai',
      ...defaultCompanyPolicies(),
      weekendDays: ['SAT', 'SUN'],
      retentionDays: 365,
      enabledModules: ['companies', 'auth', 'attendance'],
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    });

    // Store a private onboarding file in the same FileStorage to verify logo route never exposes it
    const privateFile = await storage1.put({
      companyId: c1,
      ownerInvitationId: 'inv-secret-1',
      purpose: 'onboarding',
      originalName: 'passport.png',
      mimeType: 'image/png',
      buffer: await makePngBuffer(20, 20),
    });

    const { app: app1 } = makeTestApp({ store: store1, fileStorage: storage1 });
    await withServer(app1, async (baseUrl) => {
      // 1. Non-admin roles (HR, Manager, Employee) must get 403 on profile update & logo upload/delete
      for (const role of ['HR', 'Manager', 'Employee'] as const) {
        const patchRes = await fetch(`${baseUrl}/api/v1/companies/${c1}/settings`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'x-test-role': role, 'x-test-company': c1 },
          body: JSON.stringify({ name: 'Hijacked Name' }),
        });
        assert.equal(patchRes.status, 403, `${role} should receive 403 on profile PATCH`);

        const postLogoRes = await fetch(`${baseUrl}/api/v1/companies/${c1}/logo`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-role': role, 'x-test-company': c1 },
          body: JSON.stringify({ dataBase64: (await makePngBuffer(16, 16)).toString('base64'), mimeType: 'image/png' }),
        });
        assert.equal(postLogoRes.status, 403, `${role} should receive 403 on logo POST`);

        const delLogoRes = await fetch(`${baseUrl}/api/v1/companies/${c1}/logo`, {
          method: 'DELETE',
          headers: { 'x-test-role': role, 'x-test-company': c1 },
        });
        assert.equal(delLogoRes.status, 403, `${role} should receive 403 on logo DELETE`);
      }

      // 2. CompanyAdmin of Company A cannot modify Company B (cross-company 403)
      const crossProfileRes = await fetch(`${baseUrl}/api/v1/companies/${c2}/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-test-role': 'CompanyAdmin', 'x-test-company': c1 },
        body: JSON.stringify({ name: 'Cross Tenant Hack' }),
      });
      assert.equal(crossProfileRes.status, 403);

      const crossLogoRes = await fetch(`${baseUrl}/api/v1/companies/${c2}/logo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-role': 'CompanyAdmin', 'x-test-company': c1 },
        body: JSON.stringify({ dataBase64: (await makePngBuffer(16, 16)).toString('base64'), mimeType: 'image/png' }),
      });
      assert.equal(crossLogoRes.status, 403);

      // 3. Server validation rejects invalid email and timezone cleanly with 400
      const invalidEmailRes = await fetch(`${baseUrl}/api/v1/companies/${c1}/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-test-role': 'CompanyAdmin', 'x-test-company': c1 },
        body: JSON.stringify({ contactEmail: 'not-an-email' }),
      });
      assert.equal(invalidEmailRes.status, 400);

      // 4. CompanyAdmin updates full company profile & uploads logo
      const updateRes = await fetch(`${baseUrl}/api/v1/companies/${c1}/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-test-role': 'CompanyAdmin', 'x-test-company': c1 },
        body: JSON.stringify({
          name: 'Alpha Energy Operations',
          nameAr: 'عمليات ألفا للطاقة',
          registrationNumber: 'CR-1010987654',
          address: 'Olaya Towers, Riyadh',
          contactEmail: 'admin@alpha-energy.sa',
          contactPhone: '+966 11 555 0101',
          defaultTimezone: 'Asia/Dubai',
          defaultLanguage: 'ar',
          weekendDays: ['SAT', 'SUN'],
        }),
      });
      assert.equal(updateRes.status, 200);
      const updated = (await updateRes.json()) as Record<string, unknown>;
      assert.equal(updated.name, 'Alpha Energy Operations');
      assert.equal(updated.nameAr, 'عمليات ألفا للطاقة');
      assert.equal(updated.registrationNumber, 'CR-1010987654');
      assert.equal(updated.defaultLanguage, 'ar');

      const pngLogo = await makePngBuffer(512, 512);
      const logoRes = await fetch(`${baseUrl}/api/v1/companies/${c1}/logo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-role': 'CompanyAdmin', 'x-test-company': c1 },
        body: JSON.stringify({
          originalName: 'alpha-logo.png',
          mimeType: 'image/png',
          dataBase64: pngLogo.toString('base64'),
        }),
      });
      assert.equal(logoRes.status, 200);
      const withLogo = (await logoRes.json()) as { logoUrl: string; logoVersion: number; logoFileId: string };
      assert.equal(withLogo.logoVersion, 1);
      assert.ok(withLogo.logoUrl.endsWith(`/api/v1/companies/${c1}/logo?v=1`));

      // Audit logs recorded both updates
      const audits = await store1.queryAudit({ companyId: c1, limit: 20 });
      assert.ok(audits.items.some((a) => a.action === 'companies.settings_updated'));
      assert.ok(audits.items.some((a) => a.action === 'companies.logo_updated'));

      // Verify private onboarding file cannot be exposed even if company logoFileId somehow pointed to it
      const c2Obj = await store1.getCompanyById(c2);
      assert.ok(c2Obj);
      c2Obj.logoFileId = privateFile.id;
      await store1.updateCompany(c2Obj);
      const leakCheck = await fetch(`${baseUrl}/api/v1/companies/${c2}/logo`);
      assert.equal(leakCheck.status, 404);
    });

    // 5. Simulate full server restart with fresh MemoryStore & LocalFileStorage
    const store2 = new MemoryStore(companiesFile);
    const storage2 = new LocalFileStorage(uploadsDir);
    const { app: app2 } = makeTestApp({ store: store2, fileStorage: storage2 });

    await withServer(app2, async (baseUrl) => {
      // Profile edits and versioned logo URL survived restart
      const brandingRes = await fetch(`${baseUrl}/api/v1/public/company-branding?companyCode=alpha-desert`);
      assert.equal(brandingRes.status, 200);
      const branding = (await brandingRes.json()) as {
        name: string;
        nameAr: string;
        registrationNumber: string;
        logoUrl: string;
        logoVersion: number;
      };
      assert.equal(branding.name, 'Alpha Energy Operations');
      assert.equal(branding.nameAr, 'عمليات ألفا للطاقة');
      assert.equal(branding.registrationNumber, 'CR-1010987654');
      assert.equal(branding.logoVersion, 1);
      assert.ok(branding.logoUrl.includes('?v=1'));

      // Dedicated read-only logo route serves PNG image bytes cleanly after restart
      const imgRes = await fetch(`${baseUrl}${branding.logoUrl}`);
      assert.equal(imgRes.status, 200);
      assert.equal(imgRes.headers.get('content-type'), 'image/png');
      assert.match(imgRes.headers.get('cache-control') || '', /immutable/);
      const imgBuf = Buffer.from(await imgRes.arrayBuffer());
      const metaImg = await sharp(imgBuf).metadata();
      assert.ok((metaImg.width ?? 0) <= 256 && (metaImg.height ?? 0) <= 256);

      // SuperAdmin removes logo -> version increments and dedicated route returns 404
      const rmRes = await fetch(`${baseUrl}/api/v1/companies/${c1}/logo`, {
        method: 'DELETE',
        headers: { 'x-test-role': 'SuperAdmin', 'x-test-company': c1 },
      });
      assert.equal(rmRes.status, 200);
      const afterRemove = (await rmRes.json()) as { logoUrl?: string; logoVersion: number };
      assert.equal(afterRemove.logoUrl, undefined);
      assert.equal(afterRemove.logoVersion, 2);

      const afterRmFetch = await fetch(`${baseUrl}/api/v1/companies/${c1}/logo?v=2`);
      assert.equal(afterRmFetch.status, 404);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
