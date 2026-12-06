import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../store.ts';
import {
  createSeedRolesForCompany,
  normalizePageActionsWithToggleRules,
  isLockoutProtectedCell,
  resolveEffectiveRbac,
} from '../modules/rbac.ts';

test('TASK N3: Roles & Permissions: seed roles, lockout protection, cascading rules, and custom role lifecycle', async () => {
  const store = new MemoryStore();
  const companyId = 'test-company-n3';
  const roles = await store.listCompanyRoles(companyId);

  // 1. Built-in roles seeded
  assert.ok(roles.length >= 6);
  const adminRole = roles.find((r) => r.key === 'CompanyAdmin');
  assert.ok(adminRole);
  assert.equal(adminRole.isBuiltIn, true);

  // 2. Lockout protection for CompanyAdmin on Roles & Permissions
  const lockoutMsg = isLockoutProtectedCell('CompanyAdmin', 'settings-roles', {
    view: false,
    add: false,
    edit: false,
    delete: false,
    extras: {},
  });
  assert.ok(lockoutMsg);
  assert.match(lockoutMsg, /Lock-out protection/);

  // 3. Cascading rule: Disabling View clears Add, Edit, Delete, extras
  const fullCell = {
    view: true,
    add: true,
    edit: true,
    delete: true,
    extras: { export: true },
  };
  const updatedCell = normalizePageActionsWithToggleRules(
    fullCell,
    { action: 'view', value: false },
    [{ key: 'export', labelEn: 'Export', labelAr: 'تصدير' }],
  );
  assert.equal(updatedCell.view, false);
  assert.equal(updatedCell.add, false);
  assert.equal(updatedCell.edit, false);
  assert.equal(updatedCell.delete, false);
  assert.equal(updatedCell.extras.export, false);

  // Cascading rule: Enabling Edit turns View on
  const turnedOnCell = normalizePageActionsWithToggleRules(
    updatedCell,
    { action: 'edit', value: true },
    [],
  );
  assert.equal(turnedOnCell.view, true);
  assert.equal(turnedOnCell.edit, true);

  // 4. Custom role creation and retire toggle
  const customRoleId = `role-${Date.now()}`;
  await store.createCompanyRole({
    id: customRoleId,
    companyId,
    key: 'ShiftSupervisor',
    nameEn: 'Shift Supervisor',
    nameAr: 'مشرف وردية',
    description: 'Custom supervisor role',
    color: 'teal',
    icon: 'shield',
    isSystem: false,
    isBuiltIn: false,
    projectScope: 'assigned',
    active: true,
    version: 1,
    lastChangedAtUtc: new Date().toISOString(),
    lastChangedBy: 'admin-id',
    lastChangedByName: 'Admin',
    createdAtUtc: new Date().toISOString(),
  });

  let role = await store.getCompanyRoleById(companyId, customRoleId);
  assert.ok(role);
  assert.equal(role.nameEn, 'Shift Supervisor');
  assert.equal(role.active, true);

  // Toggle active/retired
  role.active = false;
  await store.updateCompanyRole(role);
  role = await store.getCompanyRoleById(companyId, customRoleId);
  assert.equal(role?.active, false);

  // Delete custom role
  const deleted = await store.deleteCompanyRole(companyId, customRoleId);
  assert.equal(deleted, true);
  const afterDelete = await store.getCompanyRoleById(companyId, customRoleId);
  assert.equal(afterDelete, null);
});

test('TASK N4: Working Shifts catalog & Shift Roster assignment', async () => {
  const store = new MemoryStore();
  const companyId = 'test-company-n4';

  // 1. Initial default shift exists
  const shifts = await store.listCompanyShifts(companyId);
  assert.ok(shifts.length >= 1);
  assert.equal(shifts[0].code, 'DAY');

  // 2. Create night shift (overnight crossMidnight)
  const nightShiftId = `shift-${Date.now()}`;
  await store.createCompanyShift({
    id: nightShiftId,
    companyId,
    code: 'NIGHT',
    nameEn: 'Night Shift',
    nameAr: 'وردية ليلية',
    type: 'night',
    startLocal: '22:00',
    endLocal: '06:00',
    crossMidnight: true,
    graceMinutes: 15,
    overtimeAllowed: true,
    effectiveFrom: '2026-01-01',
    active: true,
    createdAtUtc: new Date().toISOString(),
  });

  const createdShift = await store.getCompanyShiftById(companyId, nightShiftId);
  assert.ok(createdShift);
  assert.equal(createdShift.code, 'NIGHT');
  assert.equal(createdShift.crossMidnight, true);
  assert.equal(createdShift.graceMinutes, 15);

  // 3. Shift Roster assignment
  await store.upsertShiftRoster({
    id: `roster-${Date.now()}`,
    companyId,
    employeeId: 'emp-101',
    employeeName: 'Ahmed Ali',
    shiftId: nightShiftId,
    shiftCode: 'NIGHT',
    workDateLocal: '2026-05-10',
    status: 'published',
    assignedBy: 'user-admin',
    assignedByName: 'System Admin',
    updatedAtUtc: new Date().toISOString(),
  });

  const rosterMay = await store.listShiftRoster(companyId, '2026-05');
  assert.equal(rosterMay.length, 1);
  assert.equal(rosterMay[0].employeeId, 'emp-101');
  assert.equal(rosterMay[0].shiftCode, 'NIGHT');
  assert.equal(rosterMay[0].workDateLocal, '2026-05-10');

  // Roster upsert on same employee and date updates existing entry
  await store.upsertShiftRoster({
    id: `roster-${Date.now()}-2`,
    companyId,
    employeeId: 'emp-101',
    employeeName: 'Ahmed Ali',
    shiftId: 'off',
    shiftCode: 'OFF',
    workDateLocal: '2026-05-10',
    status: 'published',
    assignedBy: 'user-admin',
    assignedByName: 'System Admin',
    updatedAtUtc: new Date().toISOString(),
  });

  const rosterMayUpdated = await store.listShiftRoster(companyId, '2026-05');
  assert.equal(rosterMayUpdated.length, 1);
  assert.equal(rosterMayUpdated[0].shiftCode, 'OFF');
});
