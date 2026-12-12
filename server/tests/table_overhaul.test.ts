import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { createAppContext } from '../app-context.ts';
import { FieldCipher, uuidv7 } from '../crypto.ts';
import {
  type AssetActivityRecord,
  type AssetRecord,
  generateQrToken,
  newAssetId,
} from '../modules/assets.ts';
import { createAssetsRouter } from '../routes/assets-router.ts';
import { createModulesRouter, type RequestWithAuth, type RouterDeps } from '../routes/modules-router.ts';
import {
  ALL_DEFAULT_MODULES,
  defaultCompanyPolicies,
  MemoryStore,
  rolePermissions,
  type Company,
  type EmployeeRecord,
  type Role,
  type WorkSite,
} from '../store.ts';
import { defaultFeatureFlagsMap } from '../version.ts';
import {
  buildDerivedFilterOptions,
  buildPageNumbers,
  DEFAULT_PAGE_SIZE,
  filterTableRows,
  getStoredPageSize,
  PAGE_SIZE_OPTIONS,
  parseDateTimestamp,
  parseNumericValue,
  saveStoredPageSize,
  sortTableRows,
  type ColumnFilterValue,
  type TableColumnMeta,
} from '../../src/components/ui/tableUtils.ts';

interface SampleRow {
  idx: number;
  code: string;
  name: string;
  category: string;
  status: string;
  project: string;
  amount: number;
  displayAmount: string;
  eventDate: string;
}

function makeMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function buildSampleRows(count: number): SampleRow[] {
  const categories = ['Laptops', 'Vehicles', 'Tools', 'Safety Gear'];
  const statuses = ['Active', 'In Store', 'Under repair', 'Disposed'];
  const projects = ['Riyadh HQ', 'Jeddah Port', 'Dammam Rig'];
  const rows: SampleRow[] = [];
  // Generate scrambled dates and numeric amounts so sorting checks are meaningful
  for (let i = 0; i < count; i++) {
    const seq = ((i * 73 + 17) % count) + 1;
    const month = ((seq * 5) % 12) + 1;
    const day = ((seq * 11) % 28) + 1;
    const year = 2024 + (seq % 3);
    const amount = ((seq * 137) % 15000) + 10;
    rows.push({
      idx: i,
      code: `REC-${String(seq).padStart(4, '0')}`,
      name: `Sample Item ${seq} (${i % 5 === 0 ? 'Urgent' : 'Standard'})`,
      category: categories[i % categories.length],
      status: statuses[Math.floor(i / categories.length) % statuses.length],
      project: projects[i % projects.length],
      amount,
      displayAmount: `SAR ${amount.toLocaleString('en-US')}`,
      eventDate: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    });
  }
  return rows;
}

const SAMPLE_COLUMNS: TableColumnMeta<SampleRow>[] = [
  { key: 'sno', header: '#', sortable: false, filterType: 'none', render: (_r, idx) => String((idx ?? 0) + 1) },
  { key: 'code', header: 'Code', sortType: 'text', filterType: 'text', filterValue: (r) => r.code, render: (r) => r.code },
  { key: 'name', header: 'Name', sortType: 'text', filterType: 'text', filterValue: (r) => r.name, render: (r) => r.name },
  { key: 'category', header: 'Category', filterType: 'select', filterValue: (r) => r.category, render: (r) => r.category },
  { key: 'status', header: 'Status', filterType: 'select', filterValue: (r) => r.status, render: (r) => r.status },
  { key: 'project', header: 'Project', filterType: 'select', filterValue: (r) => r.project, render: (r) => r.project },
  {
    key: 'amount',
    header: 'Value',
    numeric: true,
    sortType: 'number',
    sortValue: (r) => r.amount,
    filterType: 'text',
    filterValue: (r) => r.displayAmount,
    render: (r) => r.displayAmount,
  },
  {
    key: 'eventDate',
    header: 'Date',
    sortType: 'date',
    sortValue: (r) => r.eventDate,
    filterType: 'date',
    filterValue: (r) => r.eventDate,
    render: (r) => r.eventDate,
  },
  { key: 'actions', header: 'Action', sortable: false, filterType: 'none', render: () => 'Actions' },
];

test('Table engine: default 50 page size, options [50,100,150,300,350], per-user persistence, and page numbers across 420 records', () => {
  assert.equal(DEFAULT_PAGE_SIZE, 50);
  assert.deepEqual([...PAGE_SIZE_OPTIONS], [50, 100, 150, 300, 350]);

  const storage = makeMemoryStorage();
  assert.equal(getStoredPageSize('assets-register', 'user-a', storage), 50);
  assert.equal(getStoredPageSize('assets-register', 'user-b', storage), 50);

  saveStoredPageSize('assets-register', 300, 'user-a', storage);
  saveStoredPageSize('assets-register', 150, 'user-b', storage);
  assert.equal(getStoredPageSize('assets-register', 'user-a', storage), 300);
  assert.equal(getStoredPageSize('assets-register', 'user-b', storage), 150);

  // Unknown value safely falls back to 50
  assert.equal(saveStoredPageSize('assets-register', 999, 'user-a', storage), 50);

  // Page numbers for 420 records at 50/page (9 pages)
  const pages9Mid = buildPageNumbers(5, 9);
  assert.deepEqual(pages9Mid, [1, 'ellipsis', 4, 5, 6, 'ellipsis', 9]);
  const pages2 = buildPageNumbers(1, Math.ceil(420 / 350));
  assert.deepEqual(pages2, [1, 2]);
});

test('Table engine: 3-click sort (asc -> desc -> original) sorts numbers & dates by true value across 420 sample records', () => {
  const rows = buildSampleRows(420);
  assert.equal(rows.length, 420);

  // Numeric & date parser sanity checks
  assert.equal(parseNumericValue('SAR 1,250.50'), 1250.5);
  assert.equal(parseNumericValue('EMP-009'), null);
  assert.equal(parseNumericValue('2026-04-15'), null);
  assert.ok((parseDateTimestamp('2024-02-01') ?? 0) < (parseDateTimestamp('2026-01-10') ?? 0));

  // Numeric ascending & descending
  const ascNum = sortTableRows(rows, SAMPLE_COLUMNS, 'amount', 'asc');
  for (let i = 1; i < ascNum.length; i++) {
    assert.ok(ascNum[i - 1].amount <= ascNum[i].amount, 'numeric asc must sort by number value, not string');
  }
  const descNum = sortTableRows(rows, SAMPLE_COLUMNS, 'amount', 'desc');
  for (let i = 1; i < descNum.length; i++) {
    assert.ok(descNum[i - 1].amount >= descNum[i].amount, 'numeric desc must sort by number value');
  }

  // Date ascending & descending
  const ascDate = sortTableRows(rows, SAMPLE_COLUMNS, 'eventDate', 'asc');
  for (let i = 1; i < ascDate.length; i++) {
    assert.ok(ascDate[i - 1].eventDate <= ascDate[i].eventDate, 'date asc must sort chronologically');
  }
  const descDate = sortTableRows(rows, SAMPLE_COLUMNS, 'eventDate', 'desc');
  for (let i = 1; i < descDate.length; i++) {
    assert.ok(descDate[i - 1].eventDate >= descDate[i].eventDate, 'date desc must sort chronologically');
  }

  // Third click (null) returns original order untouched
  const originalAgain = sortTableRows(rows, SAMPLE_COLUMNS, null, null);
  assert.deepEqual(
    originalAgain.map((r) => r.idx),
    rows.map((r) => r.idx),
  );
});

test('Table engine: global search + simultaneous column filters (text, dropdown, date range) + derived options across 420 records', () => {
  const rows = buildSampleRows(420);

  // Derived dropdown options cover all categories across all 420 records
  const catOpts = buildDerivedFilterOptions(
    SAMPLE_COLUMNS.find((c) => c.key === 'category')!,
    rows,
  );
  assert.deepEqual(
    catOpts.map((o) => o.value),
    ['Laptops', 'Safety Gear', 'Tools', 'Vehicles'],
  );

  // Global search works across columns (even outside first 50 rows)
  const urgentRows = filterTableRows(rows, SAMPLE_COLUMNS, 'Urgent', {});
  assert.equal(urgentRows.length, 84); // 420 / 5

  // Combined multi-column filter: text + dropdown + date range
  const filters: Record<string, ColumnFilterValue> = {
    code: { kind: 'text', value: 'REC-' },
    category: { kind: 'select', value: 'Vehicles' },
    status: { kind: 'select', value: 'Active' },
    eventDate: { kind: 'date', from: '2025-01-01', to: '2025-12-31' },
  };
  const multiFiltered = filterTableRows(rows, SAMPLE_COLUMNS, 'Sample Item', filters);
  assert.ok(multiFiltered.length > 0 && multiFiltered.length < 420);
  for (const r of multiFiltered) {
    assert.equal(r.category, 'Vehicles');
    assert.equal(r.status, 'Active');
    assert.ok(r.eventDate >= '2025-01-01' && r.eventDate <= '2025-12-31');
  }

  // Clear filters returns full 420
  const cleared = filterTableRows(rows, SAMPLE_COLUMNS, '', {});
  assert.equal(cleared.length, 420);
});

async function createLargeScaleHarness() {
  const store = new MemoryStore();
  const cipher = new FieldCipher(Buffer.alloc(32, 7), Buffer.alloc(32, 3));
  const now = new Date().toISOString();

  const company: Company = {
    id: uuidv7(),
    name: 'Scale Test Co',
    slug: 'scaletest',
    code: 'SCL',
    defaultTimezone: 'Asia/Riyadh',
    ...defaultCompanyPolicies(),
    weekendDays: ['FRI', 'SAT'],
    retentionDays: 365,
    enabledModules: [...ALL_DEFAULT_MODULES],
    featureFlags: defaultFeatureFlagsMap(),
    createdAtUtc: now,
    updatedAtUtc: now,
  };
  await store.createCompany(company);

  const siteA: WorkSite = {
    id: 'site-alpha',
    companyId: company.id,
    code: 'ALP',
    name: 'Riyadh Alpha Project',
    siteType: 'office',
    timezone: 'Asia/Riyadh',
    latitude: 24.7136,
    longitude: 46.6753,
    radiusMeters: 250,
    verificationMode: 'geofence',
    shiftStartLocal: '08:00',
    shiftEndLocal: '17:00',
    active: true,
    createdAtUtc: now,
  };
  const siteB: WorkSite = {
    id: 'site-beta',
    companyId: company.id,
    code: 'BET',
    name: 'Jeddah Beta Site',
    siteType: 'remote_area',
    timezone: 'Asia/Riyadh',
    latitude: 21.5433,
    longitude: 39.1728,
    radiusMeters: 300,
    verificationMode: 'geofence',
    shiftStartLocal: '08:00',
    shiftEndLocal: '17:00',
    active: true,
    createdAtUtc: now,
  };
  await store.createWorkSite(siteA);
  await store.createWorkSite(siteB);

  const ctx = createAppContext(() => store, cipher);

  // Seed 420 employees
  for (let i = 1; i <= 420; i++) {
    const emp: EmployeeRecord = {
      id: `emp-${i}`,
      companyId: company.id,
      userId: `user-${i}`,
      employeeCode: `EMP-${String(i).padStart(4, '0')}`,
      fullName: `Employee Scale ${String(i).padStart(4, '0')}`,
      email: `emp${i}@scale.test`,
      role: i === 1 ? 'SuperAdmin' : 'Employee',
      department: i % 2 === 0 ? 'Engineering' : 'Operations',
      workSiteId: i % 3 === 0 ? siteB.id : siteA.id,
      nationalIdHash: `nid-h-${i}`,
      nationalIdMasked: '10***99',
      nationalIdEncrypted: 'enc',
      mobileHash: `mob-h-${i}`,
      mobileEncrypted: 'enc',
      mobileMasked: '+9665***01',
      consentRecordedAtUtc: now,
      consentVersion: 'v1.0',
      retentionUntilUtc: new Date(Date.now() + 365 * 86400_000).toISOString(),
      active: true,
      createdAtUtc: now,
    };
    await store.createEmployee(emp);
  }

  // Seed 420 sample assets & 420 system log activities in MemoryStore (isolated, never touches live data)
  const statuses: AssetRecord['status'][] = ['In Store', 'Assigned', 'Under repair', 'Damaged'];
  const cats = [
    { id: 'cat-lap', key: 'LAP', name: 'Laptop' },
    { id: 'cat-veh', key: 'VEH', name: 'Vehicle' },
    { id: 'cat-tol', key: 'TOL', name: 'Power Tool' },
  ];

  for (let i = 1; i <= 420; i++) {
    const seq = ((i * 37) % 420) + 1;
    const cat = cats[i % cats.length];
    const status = statuses[i % statuses.length];
    const purchaseVal = 500 + seq * 25;
    const warrantyYear = 2025 + (i % 3);
    const warrantyMonth = ((i * 3) % 12) + 1;
    const warrantyDay = ((i * 7) % 28) + 1;
    const warrantyExpiry = `${warrantyYear}-${String(warrantyMonth).padStart(2, '0')}-${String(warrantyDay).padStart(2, '0')}`;
    const updatedTs = new Date(Date.UTC(2026, 0, 1) + i * 3600_000).toISOString();

    const asset: AssetRecord = {
      id: `ast-${String(i).padStart(4, '0')}`,
      companyId: company.id,
      tag: `AST-${String(seq).padStart(4, '0')}`,
      description: `${cat.name} Unit #${seq}`,
      categoryId: cat.id,
      categoryKey: cat.key,
      categoryName: cat.name,
      assetClass: 'Movable',
      brand: i % 2 === 0 ? 'Dell' : 'Toyota',
      model: `M-${seq}`,
      serialNumber: `SN-${String(seq).padStart(5, '0')}`,
      oemSerialNumber: `OEM-${seq}`,
      specifications: { custom: {} },
      condition: 'Good',
      status,
      purchaseDate: '2024-06-15',
      purchaseValue: purchaseVal,
      additionalCost: 0,
      currentBookValue: purchaseVal * 0.8,
      vendor: 'Sample Vendor',
      invoiceNumber: `INV-${seq}`,
      oracleRef: `ORA-${seq}`,
      warrantyStart: '2024-06-15',
      warrantyExpiry,
      projectId: i % 2 === 0 ? siteA.id : siteB.id,
      locationId: '',
      notes: `Isolated sample asset ${i}`,
      qrToken: generateQrToken(),
      qrDisabled: false,
      qrScanCount: i % 10,
      hasCustodyHistory: false,
      createdBy: 'user-1',
      createdByName: 'Scale Admin',
      createdAtUtc: updatedTs,
      updatedBy: 'user-1',
      updatedByName: 'Scale Admin',
      updatedAtUtc: updatedTs,
    };
    await store.upsertAsset(asset);

    const activity: AssetActivityRecord = {
      id: newAssetId('act'),
      companyId: company.id,
      assetId: asset.id,
      assetTag: asset.tag,
      action: i % 2 === 0 ? 'assets.created' : 'assets.updated',
      summary: `Activity entry #${i} for ${asset.tag}`,
      actorUserId: 'user-1',
      actorName: i % 2 === 0 ? 'Zaid Admin' : 'Amira Storekeeper',
      actorRole: 'SuperAdmin',
      createdAtUtc: new Date(Date.UTC(2026, 1, 1) + i * 7200_000).toISOString(),
    };
    await store.appendAssetActivity(activity);

    await store.appendAudit({
      companyId: company.id,
      actorUserId: 'user-1',
      actorRole: 'SuperAdmin',
      action: i % 3 === 0 ? 'employee.updated' : 'asset.verified',
      targetType: i % 3 === 0 ? 'Employee' : 'Asset',
      targetId: asset.id,
      summary: `Audit trail item #${i}`,
    });
  }

  const app = express();
  app.use(express.json({ limit: '5mb' }));

  const asyncHandler: RouterDeps['asyncHandler'] = (fn) => (req, res, next) => {
    Promise.resolve(fn(req as RequestWithAuth, res, next)).catch(next);
  };

  const authMiddleware: express.RequestHandler = asyncHandler(async (req, _res, next) => {
    req.principal = {
      sessionId: 'sess-scale',
      scope: 'workspace',
      userId: 'user-1',
      companyId: company.id,
      activeCompanyId: company.id,
      email: 'admin@scale.test',
      fullName: 'Scale Admin',
      role: 'SuperAdmin' as Role,
      permissions: rolePermissions('SuperAdmin'),
      mustChangePassword: false,
    };
    next();
  });

  const requireModule = (): express.RequestHandler => (_req, _res, next) => next();
  const requirePermission = (): express.RequestHandler => (_req, _res, next) => next();

  app.use(
    '/api/v1',
    createAssetsRouter({
      ctx,
      authMiddleware,
      optionalSessionMiddleware: authMiddleware,
      requireModule,
      requirePermission,
      asyncHandler,
      getStore: () => store,
    }),
  );

  app.use(
    '/api/v1',
    createModulesRouter(ctx, {
      authMiddleware,
      onboardingMiddleware: authMiddleware,
      optionalSessionMiddleware: authMiddleware,
      requireModule,
      requirePermission,
      asyncHandler,
      setSessionCookie: () => undefined,
      setCsrfCookie: () => undefined,
    }),
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  return {
    store,
    company,
    baseUrl,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test('Server tables (>350 records): /assets handles 420 records across page sizes 50..350, sorting, global search & column filters', async () => {
  const h = await createLargeScaleHarness();
  try {
    // 1. Default pageSize=50 returns 50 of 420 across 9 pages
    const p1 = (await (await fetch(`${h.baseUrl}/assets?page=1&pageSize=50`)).json()) as {
      items: Array<{ tag: string; totalCostValue?: number; warrantyExpiry?: string }>;
      total: number;
      page: number;
      pageSize: number;
      totalPages: number;
    };
    assert.equal(p1.total, 420);
    assert.equal(p1.page, 1);
    assert.equal(p1.pageSize, 50);
    assert.equal(p1.totalPages, 9);
    assert.equal(p1.items.length, 50);

    // Last page at 50/page returns remainder (20)
    const p9 = (await (await fetch(`${h.baseUrl}/assets?page=9&pageSize=50`)).json()) as typeof p1;
    assert.equal(p9.items.length, 20);

    // Test every allowed pageSize [100, 150, 300, 350]
    for (const size of [100, 150, 300, 350]) {
      const res = (await (await fetch(`${h.baseUrl}/assets?page=1&pageSize=${size}`)).json()) as typeof p1;
      assert.equal(res.items.length, size);
      assert.equal(res.total, 420);
      assert.equal(res.totalPages, Math.ceil(420 / size));
    }

    // 2. Numeric sort across ALL 420 records (not just page 1)
    const sortedValAsc = (await (
      await fetch(`${h.baseUrl}/assets?page=1&pageSize=50&sortBy=value&sortDir=asc`)
    ).json()) as typeof p1;
    assert.equal(sortedValAsc.items[0].totalCostValue, 525); // 500 + 1*25 (lowest across all 420)
    for (let i = 1; i < sortedValAsc.items.length; i++) {
      assert.ok((sortedValAsc.items[i - 1].totalCostValue ?? 0) <= (sortedValAsc.items[i].totalCostValue ?? 0));
    }

    // 3. Date sort across ALL 420 records
    const sortedWarDesc = (await (
      await fetch(`${h.baseUrl}/assets?page=1&pageSize=50&sortBy=warrantyExpiry&sortDir=desc`)
    ).json()) as typeof p1;
    for (let i = 1; i < sortedWarDesc.items.length; i++) {
      assert.ok((sortedWarDesc.items[i - 1].warrantyExpiry ?? '') >= (sortedWarDesc.items[i].warrantyExpiry ?? ''));
    }

    // 4. Multi-column filter + global search across ALL 420 records
    const filtered = (await (
      await fetch(
        `${h.baseUrl}/assets?page=1&pageSize=50&colCategory=VEH&colStatus=Assigned&warrantyFrom=2026-01-01&warrantyTo=2026-12-31`,
      )
    ).json()) as typeof p1;
    assert.ok(filtered.total > 0 && filtered.total < 420);
  } finally {
    await h.close();
  }
});

test('Server tables (>350 records): /assets/system-log and /attendance/bulk/grid and audit store support 420+ records cleanly', async () => {
  const h = await createLargeScaleHarness();
  try {
    // Asset system log with 420 events
    const logP1 = (await (
      await fetch(`${h.baseUrl}/assets/system-log?page=1&pageSize=50&sortBy=createdAtUtc&sortDir=asc`)
    ).json()) as {
      items: AssetActivityRecord[];
      total: number;
      actions: string[];
    };
    assert.equal(logP1.total, 420);
    assert.equal(logP1.items.length, 50);
    assert.equal(logP1.items[0].summary, 'Activity entry #1 for AST-0038');
    assert.deepEqual(logP1.actions, ['assets.created', 'assets.updated']);

    const logPageSize350 = (await (
      await fetch(`${h.baseUrl}/assets/system-log?page=1&pageSize=350`)
    ).json()) as typeof logP1;
    assert.equal(logPageSize350.items.length, 350);

    const logFiltered = (await (
      await fetch(`${h.baseUrl}/assets/system-log?page=1&pageSize=50&action=assets.created&actorName=Zaid`)
    ).json()) as typeof logP1;
    assert.equal(logFiltered.total, 210);

    // Bulk attendance grid with 420 employees across [50, 150, 350]
    const bulk50 = (await (
      await fetch(`${h.baseUrl}/attendance/bulk/grid?dates=2025-05-04&page=1&pageSize=50`)
    ).json()) as {
      items: unknown[];
      pagination: { totalEmployees: number; totalPages: number };
    };
    assert.equal(bulk50.pagination.totalEmployees, 420);
    assert.equal(bulk50.pagination.totalPages, 9);
    assert.equal(bulk50.items.length, 50);

    const bulk350 = (await (
      await fetch(`${h.baseUrl}/attendance/bulk/grid?dates=2025-05-04&page=2&pageSize=350`)
    ).json()) as typeof bulk50;
    assert.equal(bulk350.pagination.totalPages, 2);
    assert.equal(bulk350.items.length, 70);

    // Audit store holds all 420 entries cleanly
    const auditFull = await h.store.queryAudit({ companyId: h.company.id, limit: 5000 });
    assert.equal(auditFull.items.length, 420);
  } finally {
    await h.close();
  }
});
