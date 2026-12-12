import assert from 'node:assert/strict';
import test from 'node:test';
import { uuidv7 } from '../crypto.ts';
import { buildBuiltinMigrations, MigrationRunner } from '../modules/migrations.ts';
import {
  ALL_DEFAULT_MODULES,
  authorizeMenuRoute,
  defaultCompanyPolicies,
  filterMenuForPrincipal,
  MemoryStore,
  rolePermissions,
  type Company,
  type Role,
} from '../store.ts';
import { defaultFeatureFlagsMap } from '../version.ts';

function makeCompany(overrides: Partial<Company> = {}): Company {
  const now = new Date().toISOString();
  return {
    id: uuidv7(),
    name: 'Test Co',
    slug: 'testco',
    code: 'TEST',
    defaultTimezone: 'Asia/Riyadh',
    ...defaultCompanyPolicies(),
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    enabledModules: [...ALL_DEFAULT_MODULES],
    featureFlags: defaultFeatureFlagsMap(),
    createdAtUtc: now,
    updatedAtUtc: now,
    ...overrides,
  };
}

test('TASK N1 / C2: SuperAdmin menu groups and item labels follow the exact 9-group order', () => {
  const company = makeCompany();
  const { menuGroups } = filterMenuForPrincipal({
    role: 'SuperAdmin',
    permissions: rolePermissions('SuperAdmin'),
    company,
  });

  assert.deepEqual(
    menuGroups.map((g) => g.groupId),
    ['my_space', 'teams', 'attendance', 'leave', 'payroll', 'onboarding', 'projects', 'assets', 'settings'],
  );

  const byGroup = Object.fromEntries(menuGroups.map((g) => [g.groupId, g.items.map((i) => i.labelEn)]));

  assert.deepEqual(byGroup.my_space, [
    'My Attendance',
    'My Attendance History',
    'My Documents',
    'Profile Update',
  ]);
  assert.deepEqual(byGroup.teams, ['All employees', 'Documents', 'Profile updates']);
  assert.deepEqual(byGroup.attendance, [
    'Attendance Dashboard',
    'Attendances',
    'Bulk Attendance',
    'Attendance Appeals',
    'Attendance Requests',
    'Attendance Report',
    'Late Arrivals',
    'Early Departures',
    'Monthly Summary',
    'Check-in/Check-out Logs',
    'Shifts',
    'Shift Roster',
    'Time Policy',
  ]);
  assert.deepEqual(byGroup.leave, [
    'Leave Dashboard',
    'My Leave Requests',
    'Leave Requests',
    'Leave Allocation Requests',
    'Leave Balance',
    'Restricted Leave Period',
    'Public Holidays',
    'Configuration',
  ]);
  assert.deepEqual(byGroup.payroll, [
    'Payroll Dashboard',
    'Pay Slips',
    'Loans and Salary Advances',
    'Reimbursements',
    'Contracts',
    'Contract Details',
    'Visa Expiring',
    'Reports',
    'Configuration',
  ]);
  assert.deepEqual(byGroup.onboarding, ['Onboarding Dashboard', 'Candidates', 'Offboarding Dashboard']);
  assert.deepEqual(byGroup.projects, ['Project Dashboard', 'Project Tasks', 'Timesheets']);
  assert.deepEqual(byGroup.assets, [
    'Asset Dashboard',
    'Asset Register',
    'Deploy and Handover',
    'Physical Audit',
    'Asset Requests',
    'Valuation Report',
    'Document Vault',
    'System Log',
    'Configuration',
  ]);
  assert.deepEqual(byGroup.settings, [
    'Company Profile',
    'Work Sites and Geofence Zones',
    'Email (SMTP)',
    'Roles and Access',
    'System Updates',
    'Data Connections',
    'Mobile Application',
    'Mobile Emulator',
  ]);

  // Every group's Arabic labels must be populated and non-empty
  for (const g of menuGroups) {
    assert.ok(g.labelAr.trim().length > 0, `Group ${g.groupId} missing labelAr`);
    for (const item of g.items) {
      assert.ok(item.labelAr.trim().length > 0, `Item ${item.id} missing labelAr`);
    }
  }
});

test('TASK N1 / C2: Employee receives only personal-scope menu items including My Space', () => {
  const company = makeCompany();
  const { menu } = filterMenuForPrincipal({
    role: 'Employee',
    permissions: rolePermissions('Employee'),
    company,
  });

  assert.deepEqual(
    menu.map((m) => m.labelEn),
    [
      'My Attendance',
      'My Attendance History',
      'My Documents',
      'Profile Update',
      'My Leave Requests',
      'Pay Slips',
      'Loans and Salary Advances',
      'Reimbursements',
      'Timesheets',
      'Asset Requests',
    ],
  );
});

test('TASK N1: Role-based filtering hides System Updates from non-SuperAdmin and hides company admin settings from ProjectAdmin', () => {
  const company = makeCompany();

  for (const role of ['CompanyAdmin', 'HR'] as Role[]) {
    const { menu } = filterMenuForPrincipal({
      role,
      permissions: rolePermissions(role),
      company,
    });
    assert.equal(menu.some((m) => m.path === '/system/updates'), false, `${role} should not see System Updates`);
    assert.equal(menu.some((m) => m.path === '/settings/data-connections'), false, `${role} should not see Data Connections`);
    assert.equal(menu.some((m) => m.path === '/settings/company-profile'), true, `${role} should see Company Profile`);
    assert.equal(
      menu.some((m) => m.path === '/settings/mobile-emulator'),
      role === 'CompanyAdmin',
      `${role} visibility on Mobile Emulator`,
    );
  }
  const hrEmuAuth = authorizeMenuRoute({
    rawPath: '/settings/mobile-emulator',
    role: 'HR',
    permissions: rolePermissions('HR'),
    company,
  });
  assert.equal(hrEmuAuth.allowed, false);
  assert.equal(hrEmuAuth.statusCode, 403);

  const projectAdminMenu = filterMenuForPrincipal({
    role: 'ProjectAdmin',
    permissions: rolePermissions('ProjectAdmin'),
    company,
  }).menu;
  assert.equal(projectAdminMenu.some((m) => m.path === '/attendance/dashboard'), true);
  assert.equal(projectAdminMenu.some((m) => m.path === '/projects/dashboard'), true);
  assert.equal(projectAdminMenu.some((m) => m.path === '/settings/work-sites-geofences'), true);
  assert.equal(projectAdminMenu.some((m) => m.path === '/settings/company-profile'), false);
  assert.equal(projectAdminMenu.some((m) => m.path === '/settings/roles-access'), false);
  assert.equal(projectAdminMenu.some((m) => m.path === '/system/updates'), false);
});

test('TASK N1: Feature flags and disabled modules hide menu entries and block direct URL access server-side', () => {
  const company = makeCompany({
    featureFlags: {
      ...defaultFeatureFlagsMap(),
      menu_leave: false,
      menu_assets: false,
    },
    enabledModules: ALL_DEFAULT_MODULES.filter((m) => m !== 'payroll'),
  });

  const { menu } = filterMenuForPrincipal({
    role: 'CompanyAdmin',
    permissions: rolePermissions('CompanyAdmin'),
    company,
  });

  assert.equal(menu.some((m) => m.groupId === 'leave'), false);
  assert.equal(menu.some((m) => m.groupId === 'assets'), false);
  assert.equal(menu.some((m) => m.groupId === 'payroll'), false);

  const leaveAuth = authorizeMenuRoute({
    rawPath: '/leave/dashboard',
    role: 'CompanyAdmin',
    permissions: rolePermissions('CompanyAdmin'),
    company,
  });
  assert.equal(leaveAuth.allowed, false);
  assert.equal(leaveAuth.statusCode, 403);
  assert.equal(leaveAuth.code, 'FEATURE_FLAG_DISABLED');

  const payrollAuth = authorizeMenuRoute({
    rawPath: '/payroll/reports',
    role: 'CompanyAdmin',
    permissions: rolePermissions('CompanyAdmin'),
    company,
  });
  assert.equal(payrollAuth.allowed, false);
  assert.equal(payrollAuth.statusCode, 404);
  assert.equal(payrollAuth.code, 'MODULE_DISABLED');
});

test('TASK N1 / C2: Direct URL authorization blocks unauthorized roles and resolves legacy redirects', () => {
  const company = makeCompany();

  const empCompanyProfile = authorizeMenuRoute({
    rawPath: '/settings/company-profile',
    role: 'Employee',
    permissions: rolePermissions('Employee'),
    company,
  });
  assert.equal(empCompanyProfile.allowed, false);
  assert.equal(empCompanyProfile.statusCode, 403);

  const adminSysUpdates = authorizeMenuRoute({
    rawPath: '/system/updates',
    role: 'CompanyAdmin',
    permissions: rolePermissions('CompanyAdmin'),
    company,
  });
  assert.equal(adminSysUpdates.allowed, false);
  assert.equal(adminSysUpdates.statusCode, 403);

  const superSysUpdates = authorizeMenuRoute({
    rawPath: '/system/updates',
    role: 'SuperAdmin',
    permissions: rolePermissions('SuperAdmin'),
    company,
  });
  assert.equal(superSysUpdates.allowed, true);
  assert.equal(superSysUpdates.canonicalPath, '/system/updates');

  const empRoot = authorizeMenuRoute({
    rawPath: '/',
    role: 'Employee',
    permissions: rolePermissions('Employee'),
    company,
  });
  assert.equal(empRoot.allowed, true);
  assert.equal(empRoot.canonicalPath, '/attendance/my');

  const mgrRoot = authorizeMenuRoute({
    rawPath: '/',
    role: 'CompanyAdmin',
    permissions: rolePermissions('CompanyAdmin'),
    company,
  });
  assert.equal(mgrRoot.allowed, true);
  assert.equal(mgrRoot.canonicalPath, '/attendance/dashboard');

  const legacyAddEmp = authorizeMenuRoute({
    rawPath: '/teams/employees/add',
    role: 'CompanyAdmin',
    permissions: rolePermissions('CompanyAdmin'),
    company,
  });
  assert.equal(legacyAddEmp.allowed, true);
  assert.equal(legacyAddEmp.canonicalPath, '/onboarding/candidates');
  assert.equal(legacyAddEmp.redirectedFrom, '/teams/employees/add');

  const legacyTasks = authorizeMenuRoute({
    rawPath: '/onboarding/tasks',
    role: 'Employee',
    permissions: rolePermissions('Employee'),
    company,
  });
  assert.equal(legacyTasks.allowed, true);
  assert.equal(legacyTasks.canonicalPath, '/my-space/documents');
  assert.equal(legacyTasks.redirectedFrom, '/onboarding/tasks');

  const legacyWorksites = authorizeMenuRoute({
    rawPath: '/worksites',
    role: 'CompanyAdmin',
    permissions: rolePermissions('CompanyAdmin'),
    company,
  });
  assert.equal(legacyWorksites.allowed, true);
  assert.equal(legacyWorksites.canonicalPath, '/settings/work-sites-geofences');
  assert.equal(legacyWorksites.redirectedFrom, '/worksites');

  // Orphan utility routes (/audit, /hello) still authorize when enabled & permitted
  const auditAuth = authorizeMenuRoute({
    rawPath: '/audit',
    role: 'HR',
    permissions: rolePermissions('HR'),
    company,
  });
  assert.equal(auditAuth.allowed, true);
});

test('TASK N1 / C2: Migrations 0002 & 0008 dryRun, idempotent up, and down steps work without data loss', async () => {
  const store = new MemoryStore();
  const legacyCompany = makeCompany({
    enabledModules: ['companies', 'auth', 'worksites', 'employees', 'attendance', 'scheduling', 'geofence', 'monitoring'],
    hideSoonBadges: undefined,
    menuVersion: undefined,
    featureFlags: {},
  });
  await store.createCompany(legacyCompany);

  const migrations = buildBuiltinMigrations();
  const runner = new MigrationRunner(store, migrations);

  // Dry run should report all builtin migrations
  const dry = await runner.dryRunPending();
  assert.equal(dry.length, migrations.length);
  const mig0002Dry = dry.find((d) => d.id === '0002_seed_menu_permissions_1_1_0');
  assert.ok(mig0002Dry);
  assert.equal(mig0002Dry.result.affectedCount, 1);
  const mig0008Dry = dry.find((d) => d.id === '0008_c2_menu_rbac_update_1_7_0');
  assert.ok(mig0008Dry);
  assert.equal(mig0008Dry.result.affectedCount, 1);

  // Up run applies all registered migrations cleanly
  const applied = await runner.runUp({ executedBy: 'test-runner', batchSize: 10 });
  assert.equal(applied.appliedCount, migrations.length);
  const updatedCompany = await store.getCompanyById(legacyCompany.id);
  assert.ok(updatedCompany);
  assert.equal(updatedCompany.menuVersion, '1.1.0');
  assert.equal(updatedCompany.hideSoonBadges, false);
  assert.equal(updatedCompany.featureFlags?.my_space, true);
  assert.equal(updatedCompany.featureFlags?.attendance_appeals, true);
  assert.equal(updatedCompany.featureFlags?.attendance_report, true);
  for (const mod of ['leave', 'payroll', 'offboarding', 'projects', 'assets']) {
    assert.ok(updatedCompany.enabledModules.includes(mod), `Missing ${mod} after 1.1.0 migration`);
  }

  // Idempotent re-run applies 0 migrations
  const reRun = await runner.runUp({ executedBy: 'test-runner', batchSize: 10 });
  assert.equal(reRun.appliedCount, 0);

  // Down step reverts 1.1.0 additions without deleting original company modules
  const mig0002 = migrations.find((m) => m.id === '0002_seed_menu_permissions_1_1_0')!;
  await mig0002.down({
    store,
    batchSize: 10,
  });
  const revertedCompany = await store.getCompanyById(legacyCompany.id);
  assert.ok(revertedCompany);
  assert.equal(revertedCompany.enabledModules.includes('attendance'), true);
  assert.equal(revertedCompany.enabledModules.includes('leave'), false);
});
