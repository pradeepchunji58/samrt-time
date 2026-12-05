import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import express from 'express';
import { FieldCipher, uuidv7 } from '../crypto.ts';
import { createAppContext } from '../app-context.ts';
import { GeofenceStore } from '../modules/geofence.ts';
import { createModulesRouter, type RequestWithAuth } from '../routes/modules-router.ts';
import { createMobileRouter } from '../routes/mobile-router.ts';
import { createWorkSiteRouter } from '../routes/worksite-router.ts';
import { defaultCompanyPolicies, MemoryStore, rolePermissions, type Role } from '../store.ts';

function makeTestApp(params: { store: MemoryStore; geofenceStoragePath: string }) {
  const cipher = new FieldCipher(Buffer.alloc(32, 5), Buffer.alloc(32, 8));
  const ctx = createAppContext(() => params.store, cipher);
  ctx.geofence = new GeofenceStore(params.geofenceStoragePath);

  const app = express();
  app.use(express.json({ limit: '4mb' }));

  const authMiddleware: express.RequestHandler = (req, res, next) => {
    const roleHeader = String(req.headers['x-test-role'] || '') as Role;
    const companyHeader = String(req.headers['x-test-company'] || '');
    const requestedCompany = String(req.headers['x-company-id'] || '');
    const userIdHeader = String(req.headers['x-test-user'] || 'test-user');
    if (!roleHeader || !companyHeader) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    if (requestedCompany && requestedCompany !== companyHeader && roleHeader !== 'SuperAdmin') {
      res.status(403).json({ error: 'Cross-company access denied', code: 'TENANT_FORBIDDEN' });
      return;
    }
    const activeCompanyId = roleHeader === 'SuperAdmin' && requestedCompany ? requestedCompany : companyHeader;
    (req as RequestWithAuth).principal = {
      sessionId: 'ws-test-sess',
      scope: 'workspace',
      userId: userIdHeader,
      companyId: companyHeader,
      activeCompanyId,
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

  const requireModule =
    (moduleId: string): express.RequestHandler =>
    async (req, res, next) => {
      const cid = (req as RequestWithAuth).principal?.activeCompanyId || '';
      const company = await params.store.getCompanyById(cid);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'COMPANY_NOT_FOUND' });
        return;
      }
      if (!company.enabledModules.includes(moduleId)) {
        res.status(404).json({ error: `Module '${moduleId}' is disabled`, code: 'MODULE_DISABLED' });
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
    createWorkSiteRouter({
      ctx,
      authMiddleware,
      requireModule,
      requirePermission,
      asyncHandler,
      getStore: () => params.store,
    }),
  );

  app.use(
    '/api/v1/mobile',
    createMobileRouter(ctx, {
      asyncHandler,
      checkCompositeLoginLimit: () => true,
      getClientMeta: () => ({ userAgent: 'worksites-test', ipAddress: '127.0.0.1' }),
    }),
  );

  app.use(
    '/api/v1',
    createModulesRouter(ctx, {
      authMiddleware,
      onboardingMiddleware: (_req, _res, next) => next(),
      optionalSessionMiddleware: (_req, _res, next) => next(),
      requirePermission,
      requireModule,
      asyncHandler,
      setSessionCookie: () => undefined,
      setCsrfCookie: () => undefined,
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

async function setupTenants(tmpDir: string) {
  const companiesFile = path.join(tmpDir, 'companies.json');
  const geofenceFile = path.join(tmpDir, 'geofence-zones.json');
  const store = new MemoryStore(companiesFile);
  const nowIso = new Date().toISOString();

  const companyA = {
    id: uuidv7(),
    name: 'Alpha Desert Co',
    slug: 'alpha-desert',
    defaultTimezone: 'Asia/Riyadh',
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    ...defaultCompanyPolicies(),
    enabledModules: ['companies', 'worksites', 'employees', 'attendance', 'scheduling', 'geofence', 'monitoring', 'audit'],
    createdAtUtc: nowIso,
    updatedAtUtc: nowIso,
  };
  const companyB = {
    id: uuidv7(),
    name: 'Beta Logistics Co',
    slug: 'beta-logistics',
    defaultTimezone: 'Asia/Riyadh',
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    ...defaultCompanyPolicies(),
    enabledModules: ['companies', 'worksites', 'employees', 'attendance', 'scheduling', 'geofence', 'monitoring', 'audit'],
    createdAtUtc: nowIso,
    updatedAtUtc: nowIso,
  };
  await store.createCompany(companyA);
  await store.createCompany(companyB);
  return { store, companyA, companyB, companiesFile, geofenceFile };
}

test('Work sites: validation, duplicate codes, permissions, and tenant isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-worksites-val-'));
  try {
    const { store, companyA, companyB, geofenceFile } = await setupTenants(tmpDir);
    const { app } = makeTestApp({ store, geofenceStoragePath: geofenceFile });

    await withServer(app, async (baseUrl) => {
      // 1. Radius < 20 m rejected
      const badRadiusRes = await fetch(`${baseUrl}/api/v1/worksites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-role': 'CompanyAdmin',
          'x-test-company': companyA.id,
        },
        body: JSON.stringify({
          code: 'RUH-SMALL',
          name: 'Tiny Gate',
          siteType: 'office',
          timezone: 'Asia/Riyadh',
          shiftStartLocal: '08:00',
          shiftEndLocal: '17:00',
          zones: [
            {
              name: 'Small Circle',
              shape: 'circle',
              centerLat: 24.7136,
              centerLng: 46.6753,
              radiusMeters: 15,
              vertices: [],
              outsidePolicy: 'block',
              maxAccuracyMeters: 100,
            },
          ],
        }),
      });
      assert.equal(badRadiusRes.status, 400);
      const badRadiusJson = (await badRadiusRes.json()) as { code: string };
      assert.equal(badRadiusJson.code, 'INVALID_RADIUS');

      // 2. Invalid latitude / longitude rejected
      const badCoordsRes = await fetch(`${baseUrl}/api/v1/worksites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-role': 'HR',
          'x-test-company': companyA.id,
        },
        body: JSON.stringify({
          code: 'RUH-COORDS',
          name: 'Invalid Coords Site',
          siteType: 'office',
          timezone: 'Asia/Riyadh',
          shiftStartLocal: '08:00',
          shiftEndLocal: '17:00',
          zones: [
            {
              name: 'Zone 1',
              shape: 'circle',
              centerLat: 95.1,
              centerLng: 46.6753,
              radiusMeters: 50,
              vertices: [],
              outsidePolicy: 'allow_and_flag',
              maxAccuracyMeters: 150,
            },
          ],
        }),
      });
      assert.equal(badCoordsRes.status, 400);
      const badCoordsJson = (await badCoordsRes.json()) as { code: string };
      assert.equal(badCoordsJson.code, 'INVALID_COORDINATES');

      // 3. Employee and Manager get 403 on write
      for (const role of ['Employee', 'Manager'] as const) {
        const deniedRes = await fetch(`${baseUrl}/api/v1/worksites`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-test-role': role,
            'x-test-company': companyA.id,
          },
          body: JSON.stringify({
            code: 'DENIED-01',
            name: 'Unauthorized Site',
            siteType: 'office',
            timezone: 'Asia/Riyadh',
            shiftStartLocal: '08:00',
            shiftEndLocal: '17:00',
            zones: [
              {
                name: 'Zone 1',
                shape: 'circle',
                centerLat: 24.7136,
                centerLng: 46.6753,
                radiusMeters: 30,
                vertices: [],
                outsidePolicy: 'block',
                maxAccuracyMeters: 100,
              },
            ],
          }),
        });
        assert.equal(deniedRes.status, 403);
      }

      // 4. HR creates valid site with minimum 20m radius and polygon second zone
      const createRes = await fetch(`${baseUrl}/api/v1/worksites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-role': 'HR',
          'x-test-company': companyA.id,
          'x-test-user': 'hr-user-1',
        },
        body: JSON.stringify({
          code: 'ruh-hq',
          name: 'Riyadh HQ',
          nameAr: 'المقر الرئيسي بالرياض',
          address: 'Olaya St, Riyadh',
          department: 'Operations',
          siteType: 'office',
          timezone: 'Asia/Riyadh',
          shiftStartLocal: '08:30',
          shiftEndLocal: '17:00',
          contactPhone: '+966 11 400 1234',
          zones: [
            {
              name: 'Main Gate',
              shape: 'circle',
              centerLat: 24.7136,
              centerLng: 46.6753,
              radiusMeters: 20,
              vertices: [],
              outsidePolicy: 'block',
              maxAccuracyMeters: 100,
            },
            {
              name: 'Annex Yard',
              shape: 'polygon',
              centerLat: 24.715,
              centerLng: 46.677,
              radiusMeters: 50,
              vertices: [
                { lat: 24.7145, lng: 46.6765 },
                { lat: 24.7155, lng: 46.6765 },
                { lat: 24.7155, lng: 46.6775 },
                { lat: 24.7145, lng: 46.6775 },
              ],
              outsidePolicy: 'allow_and_flag',
              maxAccuracyMeters: 150,
            },
          ],
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as { id: string; code: string; zones: unknown[] };
      assert.equal(created.code, 'RUH-HQ');
      assert.equal(created.zones.length, 2);

      // 5. Duplicate site code in same company rejected (case-insensitive)
      const dupRes = await fetch(`${baseUrl}/api/v1/worksites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-role': 'CompanyAdmin',
          'x-test-company': companyA.id,
        },
        body: JSON.stringify({
          code: 'RUH-HQ',
          name: 'Duplicate Code Site',
          siteType: 'office',
          timezone: 'Asia/Riyadh',
          shiftStartLocal: '08:00',
          shiftEndLocal: '17:00',
          zones: [
            {
              name: 'Zone 1',
              shape: 'circle',
              centerLat: 24.72,
              centerLng: 46.68,
              radiusMeters: 50,
              vertices: [],
              outsidePolicy: 'allow_and_flag',
              maxAccuracyMeters: 150,
            },
          ],
        }),
      });
      assert.equal(dupRes.status, 409);
      const dupJson = (await dupRes.json()) as { code: string };
      assert.equal(dupJson.code, 'DUPLICATE_SITE_CODE');

      // 6. Another company can use the same code
      const compBRes = await fetch(`${baseUrl}/api/v1/worksites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-role': 'CompanyAdmin',
          'x-test-company': companyB.id,
        },
        body: JSON.stringify({
          code: 'RUH-HQ',
          name: 'Beta Riyadh Hub',
          siteType: 'office',
          timezone: 'Asia/Riyadh',
          shiftStartLocal: '08:00',
          shiftEndLocal: '17:00',
          zones: [
            {
              name: 'Beta Gate',
              shape: 'circle',
              centerLat: 24.75,
              centerLng: 46.7,
              radiusMeters: 100,
              vertices: [],
              outsidePolicy: 'allow_and_flag',
              maxAccuracyMeters: 150,
            },
          ],
        }),
      });
      assert.equal(compBRes.status, 201);

      // 7. Tenant isolation: Company B admin cannot edit or delete Company A's site
      const crossCompanyPatch = await fetch(`${baseUrl}/api/v1/worksites/${created.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-test-role': 'CompanyAdmin',
          'x-test-company': companyB.id,
        },
        body: JSON.stringify({ name: 'Hijacked Name' }),
      });
      assert.equal(crossCompanyPatch.status, 404);

      const crossCompanyHeader = await fetch(`${baseUrl}/api/v1/worksites/${created.id}`, {
        method: 'DELETE',
        headers: {
          'x-test-role': 'CompanyAdmin',
          'x-test-company': companyB.id,
          'x-company-id': companyA.id,
        },
      });
      assert.equal(crossCompanyHeader.status, 403);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Work sites: area update applies to next punch while old punches keep zone snapshot, plus deactivate/delete & disk persistence', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-worksites-snap-'));
  try {
    const { store, companyA, companiesFile, geofenceFile } = await setupTenants(tmpDir);
    const { app, ctx } = makeTestApp({ store, geofenceStoragePath: geofenceFile });

    const empUserId = uuidv7();

    await withServer(app, async (baseUrl) => {
      // Create site with tight 40m radius named "Gate Alpha v1"
      const createRes = await fetch(`${baseUrl}/api/v1/worksites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-role': 'SuperAdmin',
          'x-test-company': companyA.id,
          'x-test-user': 'admin-1',
        },
        body: JSON.stringify({
          code: 'JED-PORT',
          name: 'Jeddah Terminal',
          address: 'Port Gate 1',
          siteType: 'office',
          timezone: 'Asia/Riyadh',
          shiftStartLocal: '08:00',
          shiftEndLocal: '17:00',
          zones: [
            {
              name: 'Gate Alpha v1',
              shape: 'circle',
              centerLat: 21.4858,
              centerLng: 39.1925,
              radiusMeters: 40,
              vertices: [],
              outsidePolicy: 'allow_and_flag',
              maxAccuracyMeters: 150,
            },
          ],
        }),
      });
      assert.equal(createRes.status, 201);
      const site = (await createRes.json()) as { id: string; zones: Array<{ id: string; name: string }> };

      // Unused site CAN be deleted? First let's test an unused temporary site
      const tempCreate = await fetch(`${baseUrl}/api/v1/worksites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-role': 'CompanyAdmin',
          'x-test-company': companyA.id,
        },
        body: JSON.stringify({
          code: 'TEMP-01',
          name: 'Temp Yard',
          siteType: 'office',
          timezone: 'Asia/Riyadh',
          shiftStartLocal: '08:00',
          shiftEndLocal: '17:00',
          zones: [
            {
              name: 'Temp Zone',
              shape: 'circle',
              centerLat: 21.5,
              centerLng: 39.2,
              radiusMeters: 60,
              vertices: [],
              outsidePolicy: 'allow_and_flag',
              maxAccuracyMeters: 150,
            },
          ],
        }),
      });
      assert.equal(tempCreate.status, 201);
      const tempSite = (await tempCreate.json()) as { id: string };
      const delTempRes = await fetch(`${baseUrl}/api/v1/worksites/${tempSite.id}`, {
        method: 'DELETE',
        headers: {
          'x-test-role': 'CompanyAdmin',
          'x-test-company': companyA.id,
        },
      });
      assert.equal(delTempRes.status, 204);

      // Assign employee to Jeddah Terminal
      await store.createEmployee({
        id: uuidv7(),
        companyId: companyA.id,
        userId: empUserId,
        employeeCode: 'EMP-101',
        fullName: 'Tariq Al-Harbi',
        email: 'tariq@alpha.sa',
        role: 'Employee',
        department: 'Logistics',
        workSiteId: site.id,
        nationalIdEncrypted: 'enc',
        nationalIdHash: 'hash',
        nationalIdMasked: '***1234',
        mobileEncrypted: 'enc',
        mobileHash: 'hash',
        mobileMasked: '***5678',
        consentRecordedAtUtc: new Date().toISOString(),
        consentVersion: 'v1.0',
        retentionUntilUtc: new Date(Date.now() + 86400_000).toISOString(),
        active: true,
        createdAtUtc: new Date().toISOString(),
      });

      const mobileSess = ctx.sessions.createMobileSession({
        user: {
          id: empUserId,
          companyId: companyA.id,
          email: 'tariq@alpha.sa',
          fullName: 'Tariq Al-Harbi',
          passwordHash: 'unused',
          role: 'Employee',
          active: true,
          createdAtUtc: new Date().toISOString(),
        },
        deviceId: 'dev-1',
        platform: 'android',
        userAgent: 'worksites-test',
        ipAddress: '127.0.0.1',
      });

      // Punch #1 (~150m away from v1 40m zone -> outside Gate Alpha v1)
      const punch1Res = await fetch(`${baseUrl}/api/v1/mobile/punch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mobileSess.rawToken}`,
        },
        body: JSON.stringify({
          workSiteId: site.id,
          type: 'check-in',
          latitude: 21.48715,
          longitude: 39.1925,
          accuracy: 12,
          deviceId: 'dev-1',
          deviceTime: new Date().toISOString(),
          idempotencyKey: 'punch-v1-1',
        }),
      });
      assert.equal(punch1Res.status, 201);
      const punch1Json = (await punch1Res.json()) as {
        geofence: { inside: boolean; matchedZoneName: string; matchedZone: { radiusMeters: number } };
      };
      assert.equal(punch1Json.geofence.inside, false);
      assert.equal(punch1Json.geofence.matchedZoneName, 'Gate Alpha v1');
      assert.equal(punch1Json.geofence.matchedZone.radiusMeters, 40);

      // Check out employee so next check-in opens a fresh AttendanceRecord
      const punchOutRes = await fetch(`${baseUrl}/api/v1/mobile/punch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mobileSess.rawToken}`,
        },
        body: JSON.stringify({
          workSiteId: site.id,
          type: 'check-out',
          latitude: 21.4858,
          longitude: 39.1925,
          accuracy: 12,
          deviceId: 'dev-1',
          deviceTime: new Date().toISOString(),
          idempotencyKey: 'punch-v1-out',
        }),
      });
      assert.equal(punchOutRes.status, 201);

      // Admin updates site name and expands zone to 300m ("Gate Alpha Expanded")
      const editRes = await fetch(`${baseUrl}/api/v1/worksites/${site.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-test-role': 'CompanyAdmin',
          'x-test-company': companyA.id,
          'x-test-user': 'admin-1',
        },
        body: JSON.stringify({
          name: 'Jeddah South Terminal',
          zones: [
            {
              id: site.zones[0].id,
              name: 'Gate Alpha Expanded',
              shape: 'circle',
              centerLat: 21.4858,
              centerLng: 39.1925,
              radiusMeters: 300,
              vertices: [],
              outsidePolicy: 'block',
              maxAccuracyMeters: 100,
            },
          ],
        }),
      });
      assert.equal(editRes.status, 200);
      const editedSite = (await editRes.json()) as { name: string; radiusMeters: number };
      assert.equal(editedSite.name, 'Jeddah South Terminal');
      assert.equal(editedSite.radiusMeters, 300);

      // Verify historical AttendanceRecord STILL preserves Gate Alpha v1 (40 m) snapshot!
      const attendanceBeforeSecondPunch = await store.listAttendance(companyA.id);
      assert.equal(attendanceBeforeSecondPunch.length, 1);
      assert.equal(attendanceBeforeSecondPunch[0].checkedZoneName, 'Gate Alpha v1');
      assert.equal(attendanceBeforeSecondPunch[0].checkedZoneSnapshot?.radiusMeters, 40);

      // Punch #2 at same ~150m coordinate NOW lands INSIDE the updated 300m area
      const punch2Res = await fetch(`${baseUrl}/api/v1/mobile/punch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mobileSess.rawToken}`,
        },
        body: JSON.stringify({
          workSiteId: site.id,
          type: 'check-in',
          latitude: 21.48715,
          longitude: 39.1925,
          accuracy: 12,
          deviceId: 'dev-1',
          deviceTime: new Date().toISOString(),
          idempotencyKey: 'punch-v2-2',
        }),
      });
      assert.equal(punch2Res.status, 201);
      const punch2Json = (await punch2Res.json()) as {
        geofence: { inside: boolean; matchedZoneName: string; matchedZone: { radiusMeters: number } };
      };
      assert.equal(punch2Json.geofence.inside, true);
      assert.equal(punch2Json.geofence.matchedZoneName, 'Gate Alpha Expanded');
      assert.equal(punch2Json.geofence.matchedZone.radiusMeters, 300);

      const allAtt = await store.listAttendance(companyA.id);
      assert.equal(allAtt.length, 2);
      const firstRec = allAtt.find((r) => r.checkedZoneName === 'Gate Alpha v1');
      const secondRec = allAtt.find((r) => r.checkedZoneName === 'Gate Alpha Expanded');
      assert.ok(firstRec && secondRec);
      assert.equal(firstRec.checkedZoneSnapshot?.radiusMeters, 40);
      assert.equal(secondRec.checkedZoneSnapshot?.radiusMeters, 300);

      // Deleting a site with assigned employees / attendance records returns 409 WORKSITE_IN_USE
      const delInUseRes = await fetch(`${baseUrl}/api/v1/worksites/${site.id}`, {
        method: 'DELETE',
        headers: {
          'x-test-role': 'CompanyAdmin',
          'x-test-company': companyA.id,
        },
      });
      assert.equal(delInUseRes.status, 409);
      const delInUseJson = (await delInUseRes.json()) as { code: string };
      assert.equal(delInUseJson.code, 'WORKSITE_IN_USE');

      // Deactivating succeeds and blocks new check-ins
      const deactRes = await fetch(`${baseUrl}/api/v1/worksites/${site.id}/deactivate`, {
        method: 'POST',
        headers: {
          'x-test-role': 'CompanyAdmin',
          'x-test-company': companyA.id,
          'x-test-user': 'admin-1',
        },
      });
      assert.equal(deactRes.status, 200);
      const deactJson = (await deactRes.json()) as { active: boolean };
      assert.equal(deactJson.active, false);

      const blockedPunchRes = await fetch(`${baseUrl}/api/v1/mobile/punch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mobileSess.rawToken}`,
        },
        body: JSON.stringify({
          workSiteId: site.id,
          type: 'check-in',
          latitude: 21.4858,
          longitude: 39.1925,
          accuracy: 10,
          deviceId: 'dev-1',
          deviceTime: new Date().toISOString(),
          idempotencyKey: 'punch-inactive-blocked',
        }),
      });
      assert.equal(blockedPunchRes.status, 400);
      const blockedJson = (await blockedPunchRes.json()) as { code: string };
      assert.equal(blockedJson.code, 'WORKSITE_INACTIVE');

      // Audit logs captured create, update, deactivate, delete
      const auditPage = await store.queryAudit({ companyId: companyA.id, limit: 50 });
      const actions = new Set(auditPage.items.map((a) => a.action));
      assert.ok(actions.has('worksites.created'));
      assert.ok(actions.has('worksites.updated'));
      assert.ok(actions.has('worksites.deactivated'));
      assert.ok(actions.has('worksites.deleted'));
    });

    // Reload MemoryStore & GeofenceStore from disk and verify edits persist
    const reloadedStore = new MemoryStore(companiesFile);
    const reloadedGeo = new GeofenceStore(geofenceFile);
    const persistedSites = await reloadedStore.listWorkSites(companyA.id);
    assert.equal(persistedSites.length, 1);
    assert.equal(persistedSites[0].name, 'Jeddah South Terminal');
    assert.equal(persistedSites[0].code, 'JED-PORT');
    assert.equal(persistedSites[0].active, false);
    assert.equal(persistedSites[0].radiusMeters, 300);

    const persistedZones = reloadedGeo.listZones(companyA.id, persistedSites[0].id);
    assert.equal(persistedZones.length, 1);
    assert.equal(persistedZones[0].name, 'Gate Alpha Expanded');
    assert.equal(persistedZones[0].radiusMeters, 300);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
