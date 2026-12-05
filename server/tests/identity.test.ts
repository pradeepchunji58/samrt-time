import test from 'node:test';
import assert from 'node:assert/strict';
import { FieldCipher, generateTemporaryPassword, hashPassword, uuidv7 } from '../crypto.ts';
import { createAppContext } from '../app-context.ts';
import { getVisibleTeamUserIds } from '../modules/identity.ts';
import {
  collectAllPermissions,
  defaultCompanyPolicies,
  MemoryStore,
  REGISTERED_MODULES,
  rolePermissions,
} from '../store.ts';

function makeEnv() {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 7), Buffer.alloc(32, 9));
  const ctx = createAppContext(() => store, cipher);
  return { store, cipher, ctx };
}

test('Identity: wrong password, 5-attempt lockout, and clear on success', async () => {
  const { store, ctx } = makeEnv();
  const nowIso = new Date().toISOString();
  const companyId = uuidv7();
  await store.createCompany({
    id: companyId,
    name: 'Acme Ops',
    slug: 'acme-ops',
    defaultTimezone: 'Asia/Riyadh',
    ...defaultCompanyPolicies(),
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    enabledModules: ['companies', 'auth'],
    createdAtUtc: nowIso,
    updatedAtUtc: nowIso,
  });
  await store.createUser({
    id: uuidv7(),
    companyId,
    email: 'emp@acme.test',
    employeeCode: 'AC-001',
    fullName: 'Ali',
    passwordHash: hashPassword('CorrectPass@123'),
    role: 'Employee',
    active: true,
    createdAtUtc: nowIso,
  });

  // 4 failures -> INVALID_CREDENTIALS
  for (let i = 0; i < 4; i++) {
    const res = await ctx.authProvider.authenticate({
      companyCode: 'acme-ops',
      identifier: 'AC-001',
      password: 'WrongPassword!',
      nowMs: 1_000_000,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'INVALID_CREDENTIALS');
  }

  // 5th failure triggers LOCKED
  const lockRes = await ctx.authProvider.authenticate({
    companyCode: 'acme-ops',
    identifier: 'AC-001',
    password: 'WrongPassword!',
    nowMs: 1_000_000,
  });
  assert.equal(lockRes.ok, false);
  assert.equal(lockRes.code, 'LOCKED');
  assert.ok((lockRes.retryAfterSeconds ?? 0) > 0);

  // Even correct password fails while locked
  const duringLock = await ctx.authProvider.authenticate({
    companyCode: 'acme-ops',
    identifier: 'AC-001',
    password: 'CorrectPass@123',
    nowMs: 1_005_000,
  });
  assert.equal(duringLock.ok, false);
  assert.equal(duringLock.code, 'LOCKED');

  // After lockout expiry, valid password succeeds
  const afterLock = await ctx.authProvider.authenticate({
    companyCode: 'acme-ops',
    identifier: 'AC-001',
    password: 'CorrectPass@123',
    nowMs: 1_000_000 + 16 * 60 * 1000,
  });
  assert.equal(afterLock.ok, true);
  assert.equal(afterLock.user?.employeeCode, 'AC-001');
});

test('Identity: cross-company login denied for non-SuperAdmin', async () => {
  const { store, ctx } = makeEnv();
  const nowIso = new Date().toISOString();
  const c1 = uuidv7();
  const c2 = uuidv7();
  for (const [id, slug] of [
    [c1, 'comp-a'],
    [c2, 'comp-b'],
  ] as const) {
    await store.createCompany({
      id,
      name: slug,
      slug,
      defaultTimezone: 'Asia/Riyadh',
      ...defaultCompanyPolicies(),
      weekendDays: ['FRI', 'SAT'],
      retentionDays: 365,
      enabledModules: ['companies', 'auth'],
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    });
  }
  await store.createUser({
    id: uuidv7(),
    companyId: c1,
    email: 'a@comp-a.test',
    employeeCode: 'A-100',
    fullName: 'Sara',
    passwordHash: hashPassword('SecretPass@123'),
    role: 'Employee',
    active: true,
    createdAtUtc: nowIso,
  });

  const cross = await ctx.authProvider.authenticate({
    companyCode: 'comp-b',
    identifier: 'A-100',
    password: 'SecretPass@123',
  });
  assert.equal(cross.ok, false);
  assert.equal(cross.code, 'INVALID_CREDENTIALS');
});

test('Identity: server-side opaque sessions idle expiry, absolute expiry, and device revocation', () => {
  const { ctx } = makeEnv();
  const user = {
    id: 'u-1',
    companyId: 'c-1',
    email: 'u1@test.sa',
    fullName: 'User One',
    passwordHash: 'hash',
    role: 'Manager' as const,
    active: true,
    mustChangePassword: true,
    createdAtUtc: new Date().toISOString(),
  };

  const t0 = 10_000_000;
  const s1 = ctx.sessions.createWorkspaceSession({
    user,
    companyIdleMinutes: 10,
    userAgent: 'Mozilla/5.0 Chrome/120.0 Linux',
    ipAddress: '10.0.0.1',
    nowMs: t0,
  });
  const s2 = ctx.sessions.createWorkspaceSession({
    user,
    companyIdleMinutes: 10,
    userAgent: 'Mozilla/5.0 Safari/17.0 iPhone',
    ipAddress: '10.0.0.2',
    nowMs: t0,
  });

  // Token hash stored, not plaintext token
  assert.notEqual(s1.session.tokenHash, s1.rawToken);

  // Idle timeout expires after >10m inactivity
  const expiredIdle = ctx.sessions.validateAndTouch(s1.rawToken, t0 + 11 * 60 * 1000, 10);
  assert.equal(expiredIdle.ok, false);
  if (!expiredIdle.ok) assert.equal(expiredIdle.reason, 'IDLE_EXPIRED');

  // Revoke s2 device and verify immediate denial
  assert.equal(ctx.sessions.listDevicesForUser('u-1', s1.session.id).length, 2);
  assert.equal(ctx.sessions.revokeSessionForUser(s2.session.id, 'u-1'), true);
  const revokedRes = ctx.sessions.validateAndTouch(s2.rawToken, t0 + 60_000, 10);
  assert.equal(revokedRes.ok, false);
  if (!revokedRes.ok) assert.equal(revokedRes.reason, 'REVOKED');

  // Absolute expiry after >12h even if kept active
  const s3 = ctx.sessions.createWorkspaceSession({
    user,
    companyIdleMinutes: 60,
    userAgent: 'Chrome',
    ipAddress: '127.0.0.1',
    nowMs: t0,
  });
  const absExpired = ctx.sessions.validateAndTouch(s3.rawToken, t0 + 13 * 3600 * 1000, 60);
  assert.equal(absExpired.ok, false);
  if (!absExpired.ok) assert.equal(absExpired.reason, 'ABSOLUTE_EXPIRED');
});

test('Identity: manager team scoping and permission collection across modules', () => {
  const allPerms = collectAllPermissions(REGISTERED_MODULES);
  assert.ok(allPerms.some((p) => p.code === 'invitations:write'));
  assert.ok(allPerms.some((p) => p.code === 'scheduling:write'));
  assert.ok(allPerms.some((p) => p.code === 'geofence:write'));
  assert.ok(allPerms.some((p) => p.code === 'monitoring:read'));
  assert.ok(rolePermissions('HR').includes('auth:reset_password'));

  const employees = [
    { userId: 'mgr-1', managerId: 'admin-1' },
    { userId: 'emp-1', managerId: 'mgr-1' },
    { userId: 'emp-2', managerId: 'admin-1' },
  ] as unknown as Parameters<typeof getVisibleTeamUserIds>[1];

  const mgrVisible = getVisibleTeamUserIds({ userId: 'mgr-1', role: 'Manager' }, employees)!;
  assert.equal(mgrVisible.has('mgr-1'), true);
  assert.equal(mgrVisible.has('emp-1'), true);
  assert.equal(mgrVisible.has('emp-2'), false);

  const empVisible = getVisibleTeamUserIds({ userId: 'emp-1', role: 'Employee' }, employees)!;
  assert.deepEqual(Array.from(empVisible), ['emp-1']);

  assert.equal(getVisibleTeamUserIds({ userId: 'hr-1', role: 'HR' }, employees), null);
  assert.ok(generateTemporaryPassword().length >= 12);
});

test('Identity: ServerSessionStore remaps SuperAdmin sessions and revokes stale tenant sessions on DB switch', () => {
  const { ctx } = makeEnv();
  const superAdmin = {
    id: 'sa-old',
    companyId: 'comp-old',
    email: 'admin@smartattendance.local',
    fullName: 'Super Admin',
    passwordHash: 'hash',
    role: 'SuperAdmin' as const,
    active: true,
    mustChangePassword: false,
    createdAtUtc: new Date().toISOString(),
  };
  const employee = {
    id: 'emp-old',
    companyId: 'comp-old',
    email: 'emp@comp-old.sa',
    fullName: 'Employee One',
    passwordHash: 'hash',
    role: 'Employee' as const,
    active: true,
    mustChangePassword: false,
    createdAtUtc: new Date().toISOString(),
  };

  const t0 = 50_000_000;
  const saSess = ctx.sessions.createWorkspaceSession({
    user: superAdmin,
    userAgent: 'Chrome/120',
    ipAddress: '127.0.0.1',
    nowMs: t0,
  });
  const empSess = ctx.sessions.createWorkspaceSession({
    user: employee,
    userAgent: 'Chrome/120',
    ipAddress: '127.0.0.1',
    nowMs: t0,
  });

  // SuperAdmin switching active company syncs companyId as well
  ctx.sessions.setActiveCompany(saSess.session.id, 'comp-secondary');
  assert.equal(saSess.session.activeCompanyId, 'comp-secondary');
  assert.equal(saSess.session.companyId, 'comp-secondary');

  // Direct remapSessionContext updates userId, companyId, and activeCompanyId
  ctx.sessions.remapSessionContext(saSess.session.id, {
    userId: 'sa-mid',
    companyId: 'comp-mid',
  });
  assert.equal(saSess.session.userId, 'sa-mid');
  assert.equal(saSess.session.companyId, 'comp-mid');
  assert.equal(saSess.session.activeCompanyId, 'comp-mid');

  // Bulk remap on DB switch preserves & remaps SuperAdmin while revoking stale tenant user sessions
  ctx.sessions.remapAllWorkspaceSessions((s) => {
    if (s.role === 'SuperAdmin') {
      return { userId: 'sa-new', companyId: 'comp-new', activeCompanyId: 'comp-new' };
    }
    return 'revoke';
  });

  const saCheck = ctx.sessions.validateAndTouch(saSess.rawToken, t0 + 1000);
  assert.equal(saCheck.ok, true);
  if (saCheck.ok) {
    assert.equal(saCheck.session.userId, 'sa-new');
    assert.equal(saCheck.session.companyId, 'comp-new');
    assert.equal(saCheck.session.activeCompanyId, 'comp-new');
  }

  const empCheck = ctx.sessions.validateAndTouch(empSess.rawToken, t0 + 1000);
  assert.equal(empCheck.ok, false);
  if (!empCheck.ok) {
    assert.equal(empCheck.reason, 'REVOKED');
  }
});

