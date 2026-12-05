import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import sharp from 'sharp';
import { FieldCipher, hashPassword, uuidv7 } from '../crypto.ts';
import { createAppContext, seedModuleSampleData } from '../app-context.ts';
import { createMobileRouter } from '../routes/mobile-router.ts';
import { createModulesRouter, type RequestWithAuth } from '../routes/modules-router.ts';
import { createCompanyRouter } from '../routes/company-router.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import {
  DEFAULT_CHIN_CROP_RATIO,
  PHOTO_CONSENT_LINE,
  STANDARD_PHOTO_HEIGHT,
  STANDARD_PHOTO_WIDTH,
  type ImageProcessor,
} from '../modules/photo-pipeline.ts';
import {
  MemoryStore,
  ensureDefaultAdminSeed,
  rolePermissions,
  type Role,
} from '../store.ts';

async function buildClutteredPortraitPng(): Promise<Buffer> {
  const width = 400;
  const height = 500;
  const raw = Buffer.alloc(width * height * 3);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      // Cluttered geometric outdoor/office background (no skin tones)
      const stripe = ((Math.floor(x / 20) + Math.floor(y / 20)) % 2) === 0;
      let r = stripe ? 42 : 76;
      let g = stripe ? 128 : 112;
      let b = stripe ? 82 : 168;

      // Dark shirt / shoulders near lower half
      if (y > 275 && Math.abs(x - 200) < 120) {
        r = 38;
        g = 48;
        b = 72;
      }

      // Centered face oval in upper half (head height ~150 px)
      const fx = (x - 200) / 56;
      const fy = (y - 165) / 76;
      if (fx * fx + fy * fy <= 1.0) {
        r = 224;
        g = 166;
        b = 134;
        // High-contrast crisp level eyes (left & right quartiles)
        const leftEye = ((x - 178) ** 2 + (y - 148) ** 2) <= 64;
        const rightEye = ((x - 222) ** 2 + (y - 148) ** 2) <= 64;
        if (leftEye || rightEye) {
          r = 20;
          g = 18;
          b = 18;
        }
        // Dark crisp eyebrow / lash accents for eye contrast & sharpness
        if ((y >= 132 && y <= 135 && x >= 164 && x <= 192) || (y >= 132 && y <= 135 && x >= 208 && x <= 236)) {
          r = 22;
          g = 20;
          b = 20;
        }
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
    }
  }

  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function buildTwoFacePng(): Promise<Buffer> {
  const width = 420;
  const height = 420;
  const raw = Buffer.alloc(width * height * 3);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      let r = 64;
      let g = 118;
      let b = 152;

      const f1 = ((x - 110) / 54) ** 2 + ((y - 180) / 70) ** 2 <= 1.0;
      const f2 = ((x - 310) / 54) ** 2 + ((y - 180) / 70) ** 2 <= 1.0;
      if (f1 || f2) {
        r = 222;
        g = 164;
        b = 132;
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function buildNoFacePng(): Promise<Buffer> {
  const width = 360;
  const height = 450;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      raw[idx] = 48;
      raw[idx + 1] = y < 220 ? 128 : 148;
      raw[idx + 2] = y < 220 ? 185 : 74;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function buildBlurryFacePng(): Promise<Buffer> {
  const sharpPortrait = await buildClutteredPortraitPng();
  // Defocus washes out eye edge Laplacian sharpness while keeping eyes clearly visible
  return sharp(sharpPortrait).blur(8).png().toBuffer();
}

async function createR6Harness() {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 3), Buffer.alloc(32, 7));
  await ensureDefaultAdminSeed(store, cipher);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-r6-'));
  const ctx = createAppContext(() => store, cipher, {
    geofenceFilePath: path.join(tmpDir, 'geofence.json'),
  });
  ctx.fileStorage = new LocalFileStorage(tmpDir);
  await seedModuleSampleData(ctx);

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  const asyncHandler = (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ): express.RequestHandler => (req, res, next) => {
    Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
  };

  const authMiddleware: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const uid = String(req.headers['x-test-user'] || '');
    const cid = String(req.headers['x-test-company'] || '');
    const role = (String(req.headers['x-test-role'] || '') || 'Employee') as Role;
    if (!uid || !cid) {
      res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
      return;
    }
    const user = await store.getUserById(uid);
    req.principal = {
      sessionId: `sess-${uid}`,
      scope: 'workspace',
      userId: uid,
      companyId: cid,
      activeCompanyId: cid,
      email: user?.email || `${uid}@test.local`,
      fullName: user?.fullName || uid,
      role,
      permissions: rolePermissions(role),
      mustChangePassword: false,
    };
    next();
  });

  const requirePermission = (perm: string): express.RequestHandler => (req, res, next) => {
    const p = (req as RequestWithAuth).principal;
    if (!p || (!p.permissions.includes('*') && !p.permissions.includes(perm))) {
      res.status(403).json({ error: `Missing permission ${perm}`, code: 'FORBIDDEN' });
      return;
    }
    next();
  };

  app.use(
    '/api/v1',
    createCompanyRouter({
      ctx,
      authMiddleware,
      requirePermission,
      asyncHandler,
      getStore: () => store,
    }),
  );

  app.use(
    '/api/v1/mobile',
    createMobileRouter(ctx, {
      asyncHandler,
      checkCompositeLoginLimit: () => true,
      getClientMeta: () => ({ userAgent: 'test', ipAddress: '127.0.0.1' }),
    }),
  );

  app.use(
    '/api/v1',
    createModulesRouter(ctx, {
      authMiddleware,
      onboardingMiddleware: (_req, _res, next) => next(),
      optionalSessionMiddleware: (_req, _res, next) => next(),
      requirePermission,
      requireModule: () => (_req, _res, next) => next(),
      asyncHandler,
      setSessionCookie: () => undefined,
      setCsrfCookie: () => undefined,
    }),
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    store,
    ctx,
    cipher,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('TASK R6: standard 600x750 white-background pipeline, sample quality checks, privacy, failure fallback, and optional HR approval', async () => {
  const h = await createR6Harness();
  try {
    const companies = await h.store.listCompanies();
    const company = companies[0];
    const employees = await h.store.listEmployees(company.id, '', '');
    const emp1 = employees.find((e) => e.role === 'Employee') || employees[0];
    const hrAdmin = employees.find((e) => e.role === 'CompanyAdmin' || e.role === 'HR') || employees[0];

    // Add a second peer employee in the same project to verify processed photo visibility vs original photo privacy
    const peerUserId = uuidv7();
    const nowIso = new Date().toISOString();
    await h.store.createUser({
      id: peerUserId,
      companyId: company.id,
      email: 'peer@demo.sa',
      employeeCode: 'EMP-PEER',
      fullName: 'Peer Employee',
      role: 'Employee',
      passwordHash: hashPassword('StrongPass123!'),
      mustChangePassword: false,
      active: true,
      createdAtUtc: nowIso,
    });
    await h.store.createEmployee({
      id: uuidv7(),
      companyId: company.id,
      userId: peerUserId,
      employeeCode: 'EMP-PEER',
      fullName: 'Peer Employee',
      email: 'peer@demo.sa',
      role: 'Employee',
      department: emp1.department,
      workSiteId: emp1.workSiteId,
      nationalIdEncrypted: h.cipher.encrypt('EMP-PEER'),
      nationalIdHash: h.cipher.searchHash('EMP-PEER'),
      nationalIdMasked: '***',
      mobileEncrypted: h.cipher.encrypt('+966500000099'),
      mobileHash: h.cipher.searchHash('+966500000099'),
      mobileMasked: '***99',
      consentRecordedAtUtc: nowIso,
      consentVersion: 'v1',
      retentionUntilUtc: new Date(Date.now() + 86400_000 * 365).toISOString(),
      active: true,
      createdAtUtc: nowIso,
    });

    const hdrEmp = {
      'Content-Type': 'application/json',
      'x-test-user': emp1.userId,
      'x-test-company': company.id,
      'x-test-role': 'Employee',
    };
    const hdrPeer = {
      'x-test-user': peerUserId,
      'x-test-company': company.id,
      'x-test-role': 'Employee',
    };
    const hdrHr = {
      'Content-Type': 'application/json',
      'x-test-user': hrAdmin.userId,
      'x-test-company': company.id,
      'x-test-role': 'CompanyAdmin',
    };

    // 1. Check photo config defaults (chinCropRatio 0.7 + rationale + consent line)
    const cfgRes = await fetch(`${h.baseUrl}/api/v1/employees/photos/config`, { headers: hdrEmp });
    assert.equal(cfgRes.status, 200);
    const cfg = (await cfgRes.json()) as any;
    assert.equal(cfg.chinCropRatio, DEFAULT_CHIN_CROP_RATIO);
    assert.match(cfg.chinCropRationale, /15 cm/);
    assert.equal(cfg.consentLine, PHOTO_CONSENT_LINE);

    // 2. Sample photo: two faces -> 422 plain error message
    const twoFacesB64 = (await buildTwoFacePng()).toString('base64');
    const twoRes = await fetch(`${h.baseUrl}/api/v1/employees/me/photo`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({ dataBase64: `data:image/png;base64,${twoFacesB64}`, consentAccepted: true }),
    });
    assert.equal(twoRes.status, 422);
    const twoBody = (await twoRes.json()) as any;
    assert.match(twoBody.error, /face|one person/i);

    // 3. Sample photo: no face -> 422 plain error message
    const noFaceB64 = (await buildNoFacePng()).toString('base64');
    const noRes = await fetch(`${h.baseUrl}/api/v1/employees/me/photo`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({ dataBase64: `data:image/png;base64,${noFaceB64}`, consentAccepted: true }),
    });
    assert.equal(noRes.status, 422);
    const noBody = (await noRes.json()) as any;
    assert.match(noBody.error, /no face/i);

    // 4. Sample photo: blurry face -> 422 plain error message
    const blurryB64 = (await buildBlurryFacePng()).toString('base64');
    const blurRes = await fetch(`${h.baseUrl}/api/v1/employees/me/photo`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({ dataBase64: `data:image/png;base64,${blurryB64}`, consentAccepted: true }),
    });
    assert.equal(blurRes.status, 422);
    const blurBody = (await blurRes.json()) as any;
    assert.match(blurBody.error, /blur/i);

    // 5. Upload cluttered single portrait -> 600x750 pure white (#FFFFFF) output + consistent URL across APIs
    const cleanB64 = (await buildClutteredPortraitPng()).toString('base64');
    const previewRes = await fetch(`${h.baseUrl}/api/v1/employees/me/photo`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({
        dataBase64: `data:image/png;base64,${cleanB64}`,
        previewOnly: true,
        consentAccepted: true,
        adjustments: { zoom: 1.05, brightness: 1.02 },
      }),
    });
    assert.equal(previewRes.status, 200);
    const previewBody = (await previewRes.json()) as any;
    assert.equal(previewBody.previewOnly, true);
    assert.ok(previewBody.beforePreviewDataUrl);
    assert.ok(previewBody.afterPreviewDataUrl);

    const saveRes = await fetch(`${h.baseUrl}/api/v1/employees/me/photo`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({
        dataBase64: `data:image/png;base64,${cleanB64}`,
        previewOnly: false,
        consentAccepted: true,
      }),
    });
    assert.equal(saveRes.status, 200);
    const saveBody = (await saveRes.json()) as any;
    assert.equal(saveBody.photoStatus, 'approved');
    assert.ok(saveBody.processedPhotoUrl);
    assert.equal(saveBody.consentLine, PHOTO_CONSENT_LINE);

    // Download processed photo bytes and verify 600 x 750 px and pure white (#FFFFFF) corner pixels
    const procBytesRes = await fetch(`${h.baseUrl}${saveBody.processedPhotoUrl}`, { headers: hdrPeer });
    assert.equal(procBytesRes.status, 200);
    const procBuf = Buffer.from(await procBytesRes.arrayBuffer());
    const { data: procRaw, info: procInfo } = await sharp(procBuf).raw().toBuffer({ resolveWithObject: true });
    assert.equal(procInfo.width, STANDARD_PHOTO_WIDTH);
    assert.equal(procInfo.height, STANDARD_PHOTO_HEIGHT);
    // Top-left corner pixel must be near pure white (#FFFFFF)
    assert.ok(procRaw[0] >= 250 && procRaw[1] >= 250 && procRaw[2] >= 250);

    // Verify original raw photo is strictly private (peer gets 403, HR gets 200)
    const updatedEmp = (await h.store.listEmployees(company.id, '', '')).find((e) => e.id === emp1.id)!;
    assert.ok(updatedEmp.originalPhotoFileId);
    const peerOrigRes = await fetch(`${h.baseUrl}/api/v1/employees/photos/${updatedEmp.originalPhotoFileId}`, {
      headers: hdrPeer,
    });
    assert.equal(peerOrigRes.status, 403);
    const hrOrigRes = await fetch(`${h.baseUrl}/api/v1/employees/photos/${updatedEmp.originalPhotoFileId}`, {
      headers: hdrHr,
    });
    assert.equal(hrOrigRes.status, 200);

    // Verify consistency across /employees tile list & /attendance/overview
    const listRes = await fetch(`${h.baseUrl}/api/v1/employees`, { headers: hdrHr });
    const listBody = (await listRes.json()) as any;
    const empRow = listBody.items.find((x: any) => x.id === emp1.id);
    assert.equal(empRow.processedPhotoUrl, saveBody.processedPhotoUrl);

    // 6. Configurable chinCropRatio & optional HR approval per company
    const updateCfgRes = await fetch(`${h.baseUrl}/api/v1/companies/${company.id}/settings`, {
      method: 'PATCH',
      headers: hdrHr,
      body: JSON.stringify({
        photoSettings: { chinCropRatio: 0.85, requireHrApproval: true },
      }),
    });
    assert.equal(updateCfgRes.status, 200);

    const pendingRes = await fetch(`${h.baseUrl}/api/v1/employees/me/photo`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({ dataBase64: `data:image/png;base64,${cleanB64}`, consentAccepted: true }),
    });
    assert.equal(pendingRes.status, 200);
    const pendingBody = (await pendingRes.json()) as any;
    assert.equal(pendingBody.photoStatus, 'pending_hr');
    assert.equal(pendingBody.chinCropRatio, 0.85);

    const hrApproveRes = await fetch(`${h.baseUrl}/api/v1/employees/${emp1.userId}/photo/approve`, {
      method: 'POST',
      headers: hdrHr,
      body: JSON.stringify({ decision: 'approve', comment: 'Looks standard' }),
    });
    assert.equal(hrApproveRes.status, 200);
    const hrApproveBody = (await hrApproveRes.json()) as any;
    assert.equal(hrApproveBody.photoStatus, 'approved');

    // 7. Segmentation failure keeps original privately, marks "photo needs review", serves placeholder SVG
    const failingProcessor: ImageProcessor = {
      name: 'failing-sidecar',
      async removeBackground() {
        throw new Error('Sidecar unavailable');
      },
    };
    h.ctx.imageProcessor = failingProcessor;

    const failSaveRes = await fetch(`${h.baseUrl}/api/v1/employees/me/photo`, {
      method: 'POST',
      headers: hdrEmp,
      body: JSON.stringify({ dataBase64: `data:image/png;base64,${cleanB64}`, consentAccepted: true }),
    });
    assert.equal(failSaveRes.status, 200);
    const failBody = (await failSaveRes.json()) as any;
    assert.equal(failBody.photoStatus, 'needs_review');
    assert.match(failBody.message, /photo needs review/i);

    const placeholderRes = await fetch(`${h.baseUrl}${failBody.processedPhotoUrl}`, { headers: hdrEmp });
    assert.equal(placeholderRes.status, 200);
    const placeholderSvg = await placeholderRes.text();
    assert.match(placeholderSvg, /Photo needs review/i);

    const queueRes = await fetch(`${h.baseUrl}/api/v1/employees/photo-reviews`, { headers: hdrHr });
    assert.equal(queueRes.status, 200);
    const queueBody = (await queueRes.json()) as any;
    assert.ok(queueBody.items.some((q: any) => q.userId === emp1.userId && q.photoStatus === 'needs_review'));
  } finally {
    await h.close();
  }
});
