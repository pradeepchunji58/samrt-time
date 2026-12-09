import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  FieldCipher,
  hashPassword,
  sha256Hex,
  uuidv7,
} from '../crypto.ts';
import { createAppContext, seedModuleSampleData } from '../app-context.ts';
import { createMobileRouter } from '../routes/mobile-router.ts';
import { createModulesRouter, type RequestWithAuth } from '../routes/modules-router.ts';
import { LocalFileStorage } from '../modules/onboarding.ts';
import {
  DEMO_COMPANY_CODE,
  MemoryStore,
  ensureDefaultAdminSeed,
  rolePermissions,
} from '../store.ts';

interface TestHarness {
  baseUrl: string;
  store: MemoryStore;
  ctx: ReturnType<typeof createAppContext>;
  close: () => Promise<void>;
}

async function createMobileHarness(): Promise<TestHarness> {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 11), Buffer.alloc(32, 22));
  await ensureDefaultAdminSeed(store, cipher);

  // Isolate file uploads & geofence state in temp dirs so tests never touch repo artifacts
  const tmpUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-time-mobile-uploads-'));
  const ctx = createAppContext(() => store, cipher, {
    geofenceFilePath: path.join(tmpUploadDir, 'geofence-zones.json'),
  });
  ctx.fileStorage = new LocalFileStorage(tmpUploadDir);
  await seedModuleSampleData(ctx);

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  const asyncHandler = (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ): express.RequestHandler => {
    return (req, res, next) => {
      Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
    };
  };

  const authMiddleware: express.RequestHandler = asyncHandler(async (req, res, next) => {
    const rawCookie = req.headers.cookie || '';
    const m = rawCookie.match(/sa_session_id=([^;]+)/);
    const sid = m ? decodeURIComponent(m[1]) : '';
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const token = bearer || sid;
    if (!token) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    const validation = ctx.sessions.validateAndTouch(token);
    if (!validation.ok) {
      res.status(401).json({ error: 'Session invalid', code: validation.reason });
      return;
    }
    const sess = validation.session;
    req.principal = {
      sessionId: sess.id,
      scope: sess.scope,
      userId: sess.userId,
      companyId: sess.companyId,
      activeCompanyId: sess.companyId,
      email: sess.email,
      fullName: sess.fullName,
      role: sess.role,
      permissions: sess.permissions,
      mustChangePassword: sess.mustChangePassword,
    };
    next();
  });

  app.use(
    '/api/v1/mobile',
    createMobileRouter(ctx, {
      asyncHandler,
      checkCompositeLoginLimit: () => true,
      getClientMeta: (req) => ({
        userAgent: String(req.headers['user-agent'] || 'node-test'),
        ipAddress: '127.0.0.1',
      }),
    }),
  );

  const noOpMiddleware: express.RequestHandler = (_req, _res, next) => next();
  const requirePermission = (perm: string): express.RequestHandler => (req, res, next) => {
    const p = (req as RequestWithAuth).principal;
    if (!p || !p.permissions.includes(perm)) {
      res.status(403).json({ error: `Missing permission: ${perm}`, code: 'FORBIDDEN' });
      return;
    }
    next();
  };
  const requireModule = (_moduleId: string): express.RequestHandler => (_req, _res, next) => next();

  app.use(
    '/api/v1',
    createModulesRouter(ctx, {
      authMiddleware,
      onboardingMiddleware: noOpMiddleware,
      optionalSessionMiddleware: noOpMiddleware,
      requirePermission,
      requireModule,
      asyncHandler,
      setSessionCookie: () => undefined,
      setCsrfCookie: () => undefined,
    }),
  );

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    store,
    ctx,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      fs.rmSync(tmpUploadDir, { recursive: true, force: true });
    },
  };
}

async function reqJson(
  url: string,
  options: RequestInit & { token?: string; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = {
    ...(options.headers || {}),
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, json, rawText: text };
}

test('Mobile API: public /config discovery and company lookup', async () => {
  const h = await createMobileHarness();
  try {
    const def = await reqJson(`${h.baseUrl}/api/v1/mobile/config`);
    assert.equal(def.status, 200);
    assert.equal(def.json.companyCode, DEMO_COMPANY_CODE);
    assert.deepEqual(def.json.supportedLanguages, ['en', 'ar']);
    assert.ok(def.json.minimumAppVersion);
    assert.ok(def.json.companyName);

    const tdc = await reqJson(`${h.baseUrl}/api/v1/mobile/config?companyCode=TDC`);
    assert.equal(tdc.status, 200);
    assert.equal(tdc.json.companyCode, 'TDC');

    const unknown = await reqJson(`${h.baseUrl}/api/v1/mobile/config?companyCode=NOPE999`);
    assert.equal(unknown.status, 404);
  } finally {
    await h.close();
  }
});

test('Mobile API: opaque token login (no JWT), SHA-256 hash storage, 90d sliding expiry, forced password change, and lockout', async () => {
  const h = await createMobileHarness();
  try {
    // Login with web account EMP-001 (seeded employee in Demo company)
    const login = await reqJson(`${h.baseUrl}/api/v1/mobile/auth/login`, {
      method: 'POST',
      body: JSON.stringify({
        companyCode: DEMO_COMPANY_CODE,
        employeeId: 'EMP-001',
        password: 'DemoEmp@123',
        deviceId: 'iphone-15-omar',
        deviceName: 'Omar iPhone',
        platform: 'ios',
        appVersion: '1.0.0',
      }),
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.tokenType, 'Bearer');
    assert.equal(login.json.idleDays, 90);
    assert.equal(login.json.mustChangePassword, false);
    const token: string = login.json.token;
    assert.ok(token.length >= 32);
    // Strict: opaque random token, never a 3-part JWT
    assert.equal(token.split('.').length, 1);

    // Token validation works cleanly and touches sliding idle expiry; SHA-256 matches session record
    const me = await reqJson(`${h.baseUrl}/api/v1/mobile/me`, { token });
    assert.equal(me.status, 200);
    assert.equal(me.json.employeeId, 'EMP-001');
    assert.ok(me.json.nameEn);
    assert.ok(me.json.nameAr);

    const validated = h.ctx.sessions.validateAndTouch(token);
    assert.equal(validated.ok, true);
    if (validated.ok) {
      assert.equal(validated.session.tokenHash, sha256Hex(token));
      assert.equal(validated.session.sessionKind, 'mobile');
      assert.equal(validated.session.deviceId, 'iphone-15-omar');
      const idleDays = Math.round((validated.session.idleExpiresAtMs - validated.session.lastSeenAtMs) / 86400_000);
      assert.equal(idleDays, 90);
    }

    // Raw token must NEVER appear in audit logs
    const demoCompany = await h.store.findCompanyByCode(DEMO_COMPANY_CODE);
    assert.ok(demoCompany);
    const auditPage = await h.store.queryAudit({ companyId: demoCompany.id, limit: 100 });
    assert.equal(JSON.stringify(auditPage.items).includes(token), false);

    // Language switch en <-> ar
    const langAr = await reqJson(`${h.baseUrl}/api/v1/mobile/me/language`, {
      method: 'PUT',
      token,
      body: JSON.stringify({ language: 'ar' }),
    });
    assert.equal(langAr.status, 200);
    assert.equal(langAr.json.languagePreference, 'ar');

    const meAr = await reqJson(`${h.baseUrl}/api/v1/mobile/me`, { token });
    assert.equal(meAr.json.languagePreference, 'ar');

    // Create a user requiring forced password change
    const nowIso = new Date().toISOString();
    const tempUserId = uuidv7();
    await h.store.createUser({
      id: tempUserId,
      companyId: demoCompany.id,
      email: 'temp.emp@demo.sa',
      employeeCode: 'EMP-TEMP',
      fullName: 'Temp Employee',
      passwordHash: hashPassword('TempPass@123'),
      mustChangePassword: true,
      role: 'Employee',
      active: true,
      createdAtUtc: nowIso,
    });

    const tempLogin = await reqJson(`${h.baseUrl}/api/v1/mobile/auth/login`, {
      method: 'POST',
      body: JSON.stringify({
        employeeId: 'EMP-TEMP',
        password: 'TempPass@123',
        deviceId: 'android-temp-1',
        platform: 'android',
      }),
    });
    assert.equal(tempLogin.status, 200);
    assert.equal(tempLogin.json.mustChangePassword, true);
    const tempTok: string = tempLogin.json.token;

    // Restricted endpoints return 403 PASSWORD_CHANGE_REQUIRED until password updated
    const blockedHome = await reqJson(`${h.baseUrl}/api/v1/mobile/home`, { token: tempTok });
    assert.equal(blockedHome.status, 403);
    assert.equal(blockedHome.json.code, 'PASSWORD_CHANGE_REQUIRED');

    // Weak password rejected by signInPolicy
    const weakChange = await reqJson(`${h.baseUrl}/api/v1/mobile/auth/change-password`, {
      method: 'POST',
      token: tempTok,
      body: JSON.stringify({ currentPassword: 'TempPass@123', newPassword: 'short' }),
    });
    assert.equal(weakChange.status, 400);
    assert.equal(weakChange.json.code, 'WEAK_PASSWORD');

    // Strong password clears lock
    const strongChange = await reqJson(`${h.baseUrl}/api/v1/mobile/auth/change-password`, {
      method: 'POST',
      token: tempTok,
      body: JSON.stringify({ currentPassword: 'TempPass@123', newPassword: 'NewStrong@2026' }),
    });
    assert.equal(strongChange.status, 200);
    assert.equal(strongChange.json.mustChangePassword, false);

    const unlockedHome = await reqJson(`${h.baseUrl}/api/v1/mobile/home`, { token: tempTok });
    assert.equal(unlockedHome.status, 200);

    // 5 bad password attempts trigger lockout
    for (let i = 0; i < 4; i++) {
      const fail = await reqJson(`${h.baseUrl}/api/v1/mobile/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ employeeId: 'EMP-TEMP', password: 'WrongPassword!' }),
      });
      assert.equal(fail.status, 401);
    }
    const locked = await reqJson(`${h.baseUrl}/api/v1/mobile/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ employeeId: 'EMP-TEMP', password: 'WrongPassword!' }),
    });
    assert.equal(locked.status, 423);
    assert.equal(locked.json.code, 'LOCKED');
  } finally {
    await h.close();
  }
});

test('Mobile API: zones, side-effect-free precheck, authoritative punch (accept/flag/reason-required/block+audit), idempotency, calendar, and headcount', async () => {
  const h = await createMobileHarness();
  try {
    const login = await reqJson(`${h.baseUrl}/api/v1/mobile/auth/login`, {
      method: 'POST',
      body: JSON.stringify({
        companyCode: DEMO_COMPANY_CODE,
        employeeId: 'MGR-001',
        password: 'DemoMgr@123',
        deviceId: 'pixel-omar-1',
        platform: 'android',
      }),
    });
    const token: string = login.json.token;
    const company = (await h.store.findCompanyByCode(DEMO_COMPANY_CODE))!;
    const emps = await h.store.listEmployees(company.id, '', '');
    const emp = emps.find((e) => e.employeeCode === 'MGR-001')!;

    // Inspect assigned zones
    const zonesRes = await reqJson(`${h.baseUrl}/api/v1/mobile/zones`, { token });
    assert.equal(zonesRes.status, 200);
    assert.ok(zonesRes.json.workSite);
    assert.ok(Array.isArray(zonesRes.json.zones) && zonesRes.json.zones.length >= 1);
    const siteLat: number = zonesRes.json.workSite.latitude;
    const siteLng: number = zonesRes.json.workSite.longitude;

    // Precheck inside and outside must not save punches or write audit rows
    const auditsBeforePrecheck = (await h.store.queryAudit({ companyId: company.id, limit: 200 })).items.length;
    const punchesBeforePrecheck = h.ctx.attendanceEngine.listPunches(company.id, emp.userId).length;

    const preInside = await reqJson(`${h.baseUrl}/api/v1/mobile/punch/precheck`, {
      method: 'POST',
      token,
      body: JSON.stringify({ latitude: siteLat, longitude: siteLng, accuracy: 12 }),
    });
    assert.equal(preInside.status, 200);
    assert.equal(preInside.json.inside, true);
    assert.equal(preInside.json.allowed, true);

    const preOutside = await reqJson(`${h.baseUrl}/api/v1/mobile/punch/precheck`, {
      method: 'POST',
      token,
      body: JSON.stringify({ latitude: siteLat + 0.05, longitude: siteLng + 0.05, accuracy: 12 }),
    });
    assert.equal(preOutside.status, 200);
    assert.equal(preOutside.json.outside, true);
    assert.ok(preOutside.json.distanceToNearestEdgeMeters > 0);

    assert.equal(h.ctx.attendanceEngine.listPunches(company.id, emp.userId).length, punchesBeforePrecheck);
    assert.equal((await h.store.queryAudit({ companyId: company.id, limit: 200 })).items.length, auditsBeforePrecheck);

    // 1. Inside check-in -> accepted (201) + live headcount incremented
    const idemIn = `in-${Date.now()}`;
    const checkIn = await reqJson(`${h.baseUrl}/api/v1/mobile/punch`, {
      method: 'POST',
      token,
      body: JSON.stringify({
        type: 'check-in',
        latitude: siteLat,
        longitude: siteLng,
        accuracy: 10,
        deviceTime: new Date().toISOString(),
        deviceId: 'pixel-omar-1',
        mockedLocation: false,
        idempotencyKey: idemIn,
      }),
    });
    assert.equal(checkIn.status, 201);
    assert.equal(checkIn.json.status, 'accepted');
    assert.equal(checkIn.json.dayRecord.checkedIn, true);
    assert.ok(checkIn.json.dayRecord.actualPunches.length >= 1);

    assert.ok(
      h.ctx.monitoring.events.some(
        (ev) => ev.companyId === company.id && ev.employeeId === emp.userId && ev.type === 'check_in',
      ),
    );
    const { rebuildSnapshotFromEvents } = await import('../modules/monitoring.ts');
    const snap = rebuildSnapshotFromEvents({
      companyId: company.id,
      expectedEmployees: emps.map((e) => ({
        employeeId: e.userId,
        employeeName: e.fullName,
        department: e.department,
        workSiteId: e.workSiteId,
        workSiteName: zonesRes.json.workSite.name,
        consentAccepted: true,
      })),
      events: h.ctx.monitoring.events,
    });
    assert.ok(snap.counts.checkedIn >= 1);

    // Idempotency replay returns 200 deduplicated without adding a second punch
    const punchCountAfterIn = h.ctx.attendanceEngine.listPunches(company.id, emp.userId).length;
    const replay = await reqJson(`${h.baseUrl}/api/v1/mobile/punch`, {
      method: 'POST',
      token,
      body: JSON.stringify({
        type: 'check-in',
        latitude: siteLat,
        longitude: siteLng,
        accuracy: 10,
        deviceId: 'pixel-omar-1',
        idempotencyKey: idemIn,
      }),
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.deduplicated, true);
    assert.equal(h.ctx.attendanceEngine.listPunches(company.id, emp.userId).length, punchCountAfterIn);

    // 2a. Real mobile punch with mockedLocation=true MUST be rejected (TASK D4 safety)
    const skewedDeviceTime = new Date(Date.now() + 25 * 60_000).toISOString();
    const rejectedMockOut = await reqJson(`${h.baseUrl}/api/v1/mobile/punch`, {
      method: 'POST',
      token,
      body: JSON.stringify({
        type: 'check-out',
        latitude: siteLat,
        longitude: siteLng,
        accuracy: 15,
        deviceId: 'pixel-omar-1',
        mockedLocation: true,
        idempotencyKey: `out-real-mock-${Date.now()}`,
      }),
    });
    assert.equal(rejectedMockOut.status, 403);
    assert.equal(rejectedMockOut.json.code, 'MOCKED_LOCATION_REJECTED');

    // 2b. Emulator-tagged check-out with mockedLocation + new device + impossible travel + clock skew
    const flaggedOut = await reqJson(`${h.baseUrl}/api/v1/mobile/punch`, {
      method: 'POST',
      token,
      headers: { 'x-mobile-emulator': '1' },
      body: JSON.stringify({
        type: 'check-out',
        latitude: siteLat + 0.25, // ~27 km jump from just seconds ago
        longitude: siteLng + 0.25,
        accuracy: 15,
        deviceTime: skewedDeviceTime,
        deviceId: 'unknown-second-phone',
        mockedLocation: true,
        isEmulator: true,
        idempotencyKey: `out-flag-${Date.now()}`,
      }),
    });
    assert.equal(flaggedOut.status, 201);
    assert.equal(flaggedOut.json.status, 'flagged');
    assert.equal(flaggedOut.json.source, 'emulator');
    assert.equal(flaggedOut.json.sourceLabel, 'Emulator (test)');
    assert.ok(flaggedOut.json.riskFlags.includes('mocked_location_signal'));
    assert.ok(flaggedOut.json.riskFlags.includes('new_device'));
    assert.ok(flaggedOut.json.riskFlags.includes('clock_difference'));
    assert.ok(flaggedOut.json.riskFlags.includes('impossible_travel_speed'));

    // 3. Dedicated employee assigned to a require_reason zone -> 422 without reason, 201 with reason
    //    and a block zone -> 403 rejected + audit record logged
    const strictSiteId = uuidv7();
    await h.store.createWorkSite({
      id: strictSiteId,
      companyId: company.id,
      name: 'Restricted Vault',
      nameAr: 'الخزنة المقيدة',
      siteType: 'office',
      timezone: 'Asia/Riyadh',
      latitude: 24.75,
      longitude: 46.72,
      radiusMeters: 100,
      verificationMode: 'geofence',
      shiftStartLocal: '08:30',
      shiftEndLocal: '17:00',
      active: true,
      createdAtUtc: new Date().toISOString(),
    });
    h.ctx.geofence.createZone({
      companyId: company.id,
      workSiteId: strictSiteId,
      name: 'Vault Block Circle',
      shape: 'circle',
      centerLat: 24.75,
      centerLng: 46.72,
      radiusMeters: 100,
      vertices: [],
      outsidePolicy: 'block',
      maxAccuracyMeters: 100,
      rejectOnLowAccuracy: true,
      temporary: false,
      assignedEmployeeIds: [],
      assignedDepartments: [],
      assignedShiftIds: [],
      active: true,
    });

    // Punch targeting strict workSiteId from far outside -> 403 rejected + audited!
    const blockedPunch = await reqJson(`${h.baseUrl}/api/v1/mobile/punch`, {
      method: 'POST',
      token,
      body: JSON.stringify({
        type: 'check-in',
        workSiteId: strictSiteId,
        latitude: 24.80,
        longitude: 46.80,
        accuracy: 10,
        deviceId: 'pixel-omar-1',
        idempotencyKey: `blk-${Date.now()}`,
      }),
    });
    assert.equal(blockedPunch.status, 403);
    assert.equal(blockedPunch.json.status, 'rejected');

    const rejectedAudits = await h.store.queryAudit({
      companyId: company.id,
      action: 'attendance.mobile_punch_rejected',
      limit: 20,
    });
    assert.ok(rejectedAudits.items.length >= 1);

    // Require-reason site test
    const reqReasonSiteId = uuidv7();
    await h.store.createWorkSite({
      id: reqReasonSiteId,
      companyId: company.id,
      name: 'Client Field Site',
      siteType: 'remote_area',
      timezone: 'Asia/Riyadh',
      latitude: 24.77,
      longitude: 46.74,
      radiusMeters: 120,
      verificationMode: 'remote_reason',
      shiftStartLocal: '08:30',
      shiftEndLocal: '17:00',
      active: true,
      createdAtUtc: new Date().toISOString(),
    });
    h.ctx.geofence.createZone({
      companyId: company.id,
      workSiteId: reqReasonSiteId,
      name: 'Field Perimeter',
      shape: 'circle',
      centerLat: siteLat,
      centerLng: siteLng,
      radiusMeters: 50,
      vertices: [],
      outsidePolicy: 'require_reason_and_approval',
      maxAccuracyMeters: 150,
      temporary: false,
      assignedEmployeeIds: [],
      assignedDepartments: [],
      assignedShiftIds: [],
      active: true,
    });

    const missingReason = await reqJson(`${h.baseUrl}/api/v1/mobile/punch`, {
      method: 'POST',
      token,
      body: JSON.stringify({
        type: 'check-in',
        workSiteId: reqReasonSiteId,
        latitude: siteLat + 0.20,
        longitude: siteLng + 0.20,
        accuracy: 15,
        deviceId: 'pixel-omar-1',
        idempotencyKey: `req-miss-${Date.now()}`,
      }),
    });
    assert.equal(missingReason.status, 422);
    assert.equal(missingReason.json.status, 'reason-required');

    const withReason = await reqJson(`${h.baseUrl}/api/v1/mobile/punch`, {
      method: 'POST',
      token,
      body: JSON.stringify({
        type: 'check-in',
        workSiteId: reqReasonSiteId,
        latitude: siteLat + 0.20,
        longitude: siteLng + 0.20,
        accuracy: 15,
        deviceId: 'pixel-omar-1',
        reason: 'Emergency generator repair at substation',
        idempotencyKey: `req-ok-${Date.now()}`,
      }),
    });
    assert.equal(withReason.status, 201);
    assert.equal(withReason.json.status, 'flagged');

    // Home and monthly calendar check
    const home = await reqJson(`${h.baseUrl}/api/v1/mobile/home`, { token });
    assert.equal(home.status, 200);
    assert.ok(home.json.assignedShift);
    assert.ok(home.json.scheduledCheckIn);
    assert.ok(home.json.scheduledCheckOut);

    const month = String(home.json.date).slice(0, 7);
    const cal = await reqJson(`${h.baseUrl}/api/v1/mobile/calendar?month=${month}`, { token });
    assert.equal(cal.status, 200);
    assert.equal(cal.json.month, month);
    assert.ok(Array.isArray(cal.json.days) && cal.json.days.length >= 28);
    assert.ok(typeof cal.json.totals.present === 'number');
    assert.ok(typeof cal.json.totals.holiday === 'number');
    assert.ok(typeof cal.json.totals.leave === 'number');
  } finally {
    await h.close();
  }
});

test('Mobile API: notifications, push tokens, configurable profile + documents upload + HR review, and per-device logout/HR revocation', async () => {
  const h = await createMobileHarness();
  try {
    // Employee logs in on two separate devices
    const devA = await reqJson(`${h.baseUrl}/api/v1/mobile/auth/login`, {
      method: 'POST',
      body: JSON.stringify({
        companyCode: DEMO_COMPANY_CODE,
        employeeId: 'EMP-001',
        password: 'DemoEmp@123',
        deviceId: 'device-A',
        platform: 'ios',
      }),
    });
    const devB = await reqJson(`${h.baseUrl}/api/v1/mobile/auth/login`, {
      method: 'POST',
      body: JSON.stringify({
        companyCode: DEMO_COMPANY_CODE,
        employeeId: 'EMP-001',
        password: 'DemoEmp@123',
        deviceId: 'device-B',
        platform: 'android',
      }),
    });
    assert.equal(devA.status, 200);
    assert.equal(devB.status, 200);
    const tokA: string = devA.json.token;
    const tokB: string = devB.json.token;
    const empUserId: string = devA.json.user.userId;

    // Notifications + read + push token
    const notif1 = await reqJson(`${h.baseUrl}/api/v1/mobile/notifications`, { token: tokA });
    assert.equal(notif1.status, 200);
    assert.ok(notif1.json.items.length >= 1);
    assert.ok(notif1.json.unreadCount >= 1);

    const markAll = await reqJson(`${h.baseUrl}/api/v1/mobile/notifications/read`, {
      method: 'POST',
      token: tokA,
      body: JSON.stringify({ all: true }),
    });
    assert.equal(markAll.status, 200);
    assert.equal(markAll.json.unreadCount, 0);

    const pushReg = await reqJson(`${h.baseUrl}/api/v1/mobile/notifications/push-token`, {
      method: 'POST',
      token: tokA,
      body: JSON.stringify({ pushToken: 'fcm-device-token-1234567890', platform: 'ios' }),
    });
    assert.equal(pushReg.status, 200);
    assert.equal(pushReg.json.registered, true);

    // Profile schema + document limits + submission + HR review
    const profGet = await reqJson(`${h.baseUrl}/api/v1/mobile/profile`, { token: tokA });
    assert.equal(profGet.status, 200);
    assert.ok(Array.isArray(profGet.json.requiredFields));
    assert.ok(Array.isArray(profGet.json.requiredDocuments));

    // Reject disallowed MIME (415) and oversized (>5MB -> 413)
    const badMime = await reqJson(`${h.baseUrl}/api/v1/mobile/profile/documents`, {
      method: 'POST',
      token: tokA,
      body: JSON.stringify({
        kind: 'id_document',
        originalName: 'malware.exe',
        mimeType: 'application/x-msdownload',
        dataBase64: Buffer.from('MZ').toString('base64'),
      }),
    });
    assert.equal(badMime.status, 415);

    const bigPayload = Buffer.alloc(5 * 1024 * 1024 + 10, 65).toString('base64');
    const tooBig = await reqJson(`${h.baseUrl}/api/v1/mobile/profile/documents`, {
      method: 'POST',
      token: tokA,
      body: JSON.stringify({
        kind: 'photo',
        originalName: 'huge.png',
        mimeType: 'image/png',
        dataBase64: bigPayload,
      }),
    });
    assert.equal(tooBig.status, 413);

    // Upload valid photo
    const validPng = await reqJson(`${h.baseUrl}/api/v1/mobile/profile/documents`, {
      method: 'POST',
      token: tokA,
      body: JSON.stringify({
        kind: 'photo',
        originalName: 'avatar.png',
        mimeType: 'image/png',
        dataBase64: Buffer.from('fake-png-bytes').toString('base64'),
      }),
    });
    assert.equal(validPng.status, 201);
    const fileId: string = validPng.json.document.fileId;

    // Owner can stream private file
    const fileRes = await fetch(`${h.baseUrl}/api/v1/mobile/files/${encodeURIComponent(fileId)}`, {
      headers: { Authorization: `Bearer ${tokA}` },
    });
    assert.equal(fileRes.status, 200);

    // Cross-tenant TDC user cannot access Demo file
    const companyTdc = (await h.store.findCompanyByCode('TDC'))!;
    const tdcEmpId = uuidv7();
    await h.store.createUser({
      id: tdcEmpId,
      companyId: companyTdc.id,
      email: 'tdc.emp@tdc.sa',
      employeeCode: 'TDC-99',
      fullName: 'TDC Emp',
      passwordHash: hashPassword('TdcPass@123'),
      role: 'Employee',
      active: true,
      createdAtUtc: new Date().toISOString(),
    });
    const tdcLogin = await reqJson(`${h.baseUrl}/api/v1/mobile/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ companyCode: 'TDC', employeeId: 'TDC-99', password: 'TdcPass@123' }),
    });
    const crossFile = await fetch(`${h.baseUrl}/api/v1/mobile/files/${encodeURIComponent(fileId)}`, {
      headers: { Authorization: `Bearer ${tdcLogin.json.token}` },
    });
    assert.equal(crossFile.status, 404);

    // Missing required fields rejected when submitting
    const missingPut = await reqJson(`${h.baseUrl}/api/v1/mobile/profile`, {
      method: 'PUT',
      token: tokA,
      body: JSON.stringify({
        fullNameEn: 'Omar Al-Qahtani Updated',
        submit: true,
      }),
    });
    assert.equal(missingPut.status, 400);
    assert.equal(missingPut.json.code, 'MISSING_REQUIRED_FIELDS');

    // Valid submission -> Submitted
    const submitPut = await reqJson(`${h.baseUrl}/api/v1/mobile/profile`, {
      method: 'PUT',
      token: tokA,
      body: JSON.stringify({
        fullNameEn: 'Omar Al-Qahtani',
        fullNameAr: 'عمر القحطاني',
        designation: 'Senior Field Specialist',
        dateOfBirth: '1993-05-12',
        nationality: 'Saudi',
        address: 'Riyadh Al-Olaya St',
        emergencyContactName: 'Khalid Al-Qahtani',
        emergencyContactPhone: '+966501112233',
        submit: true,
      }),
    });
    assert.equal(submitPut.status, 200);
    assert.equal(submitPut.json.submissionStatus, 'Submitted');

    // Web HR session reviews and approves profile submission
    const demoCompany = (await h.store.findCompanyByCode(DEMO_COMPANY_CODE))!;
    const hrUser = await h.store.findUserByCompanyIdentifier(demoCompany.id, 'ADMIN');
    assert.ok(hrUser);
    const webSess = h.ctx.sessions.createWorkspaceSession({
      user: hrUser,
      userAgent: 'web-browser',
      ipAddress: '127.0.0.1',
    });

    const reviewQueue = await reqJson(`${h.baseUrl}/api/v1/employees/profile-reviews`, {
      headers: { Cookie: `sa_session_id=${webSess.rawToken}` },
    });
    assert.equal(reviewQueue.status, 200);
    assert.ok(reviewQueue.json.items.some((p: any) => p.userId === empUserId && p.submissionStatus === 'Submitted'));

    // HR web session can preview uploaded private document; employee web session gets 403
    const hrDocView = await fetch(
      `${h.baseUrl}/api/v1/employees/profile-reviews/files/${encodeURIComponent(fileId)}`,
      { headers: { Cookie: `sa_session_id=${webSess.rawToken}` } },
    );
    assert.equal(hrDocView.status, 200);
    assert.equal(hrDocView.headers.get('x-content-type-options'), 'nosniff');

    const empUser = await h.store.findUserByCompanyIdentifier(demoCompany.id, 'EMP-001');
    assert.ok(empUser);
    const empWebSess = h.ctx.sessions.createWorkspaceSession({
      user: empUser,
      userAgent: 'emp-web',
      ipAddress: '127.0.0.1',
    });
    const empDocForbidden = await fetch(
      `${h.baseUrl}/api/v1/employees/profile-reviews/files/${encodeURIComponent(fileId)}`,
      { headers: { Cookie: `sa_session_id=${empWebSess.rawToken}` } },
    );
    assert.equal(empDocForbidden.status, 403);

    const approveRes = await reqJson(`${h.baseUrl}/api/v1/employees/profile-reviews/${empUserId}`, {
      method: 'POST',
      headers: { Cookie: `sa_session_id=${webSess.rawToken}` },
      body: JSON.stringify({ decision: 'approved', comment: 'Verified against national ID' }),
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.json.submissionStatus, 'Approved');

    const meAfterApprove = await reqJson(`${h.baseUrl}/api/v1/mobile/me`, { token: tokA });
    assert.equal(meAfterApprove.json.designation, 'Senior Field Specialist');

    // Device A logout revokes ONLY Device A; Device B and web HR session keep working
    const logoutA = await reqJson(`${h.baseUrl}/api/v1/mobile/auth/logout`, {
      method: 'POST',
      token: tokA,
    });
    assert.equal(logoutA.status, 204);

    const meA = await reqJson(`${h.baseUrl}/api/v1/mobile/me`, { token: tokA });
    assert.equal(meA.status, 401);

    const meB = await reqJson(`${h.baseUrl}/api/v1/mobile/me`, { token: tokB });
    assert.equal(meB.status, 200);

    // HR lists employee device sessions and revokes Device B
    const sessList = await reqJson(`${h.baseUrl}/api/v1/employees/EMP-001/sessions`, {
      headers: { Cookie: `sa_session_id=${webSess.rawToken}` },
    });
    assert.equal(sessList.status, 200);
    const activeDevB = sessList.json.devices.find((d: any) => d.deviceId === 'device-B' && !d.revoked);
    assert.ok(activeDevB);

    const hrRevokeB = await reqJson(
      `${h.baseUrl}/api/v1/employees/EMP-001/sessions/${encodeURIComponent(activeDevB.id)}`,
      {
        method: 'DELETE',
        headers: { Cookie: `sa_session_id=${webSess.rawToken}` },
      },
    );
    assert.equal(hrRevokeB.status, 200);
    assert.equal(hrRevokeB.json.revoked, true);

    const meBAfterHrRevoke = await reqJson(`${h.baseUrl}/api/v1/mobile/me`, { token: tokB });
    assert.equal(meBAfterHrRevoke.status, 401);
  } finally {
    await h.close();
  }
});
