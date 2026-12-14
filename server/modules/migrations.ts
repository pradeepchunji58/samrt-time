import crypto from 'node:crypto';
import type {
  DataStore,
  SchemaMigrationRecord,
  SystemSchemaState,
} from '../store.ts';
import { BASELINE_SCHEMA_VERSION, compareSemver, isValidSemver } from '../version.ts';

export interface MigrationDryRunResult {
  affectedCount: number;
  summary: string;
  details: string[];
  sampleIds: string[];
}

export interface MigrationBatchContext {
  store: DataStore;
  batchSize: number;
  cursorState?: string;
}

export interface MigrationStepResult {
  processedCount: number;
  totalCount: number;
  cursorState?: string;
  done: boolean;
  log: string[];
}

export interface MigrationDefinition {
  id: string;
  version: string;
  name: string;
  description: string;
  batchSize?: number;
  sourceDigestSeed?: string;
  dryRun: (ctx: { store: DataStore }) => Promise<MigrationDryRunResult>;
  up: (ctx: MigrationBatchContext) => Promise<MigrationStepResult>;
  down: (ctx: MigrationBatchContext) => Promise<MigrationStepResult>;
}

export interface MigrationProgressEvent {
  migrationId: string;
  version: string;
  phase: 'starting' | 'batch' | 'completed' | 'rolled_back' | 'failed';
  processedCount: number;
  totalCount: number;
  percent: number;
  message: string;
}

export interface StartupGateEvaluation {
  status: 'ready' | 'maintenance' | 'refuse_start';
  codeVersion: string;
  dbSchemaVersion: string | null;
  targetSchemaVersion: string;
  pendingCount: number;
  reason?: string;
  message: string;
}

export function computeMigrationChecksum(def: Pick<MigrationDefinition, 'id' | 'version' | 'name' | 'sourceDigestSeed' | 'up' | 'down'>): string {
  const h = crypto.createHash('sha256');
  h.update(`${def.id}|${def.version}|${def.name}|`);
  if (def.sourceDigestSeed) {
    h.update(def.sourceDigestSeed);
  } else {
    h.update(def.up.toString());
    h.update('|');
    h.update(def.down.toString());
  }
  return h.digest('hex');
}

export function validateMigrationDefinitions(defs: MigrationDefinition[]): void {
  const seenIds = new Set<string>();
  for (const d of defs) {
    if (!d.id || !/^\d{4}_[a-z0-9_]+$/.test(d.id)) {
      throw new Error(`Migration id "${d.id}" must follow NNNN_snake_case convention`);
    }
    if (!isValidSemver(d.version)) {
      throw new Error(`Migration ${d.id} has invalid semantic version "${d.version}"`);
    }
    if (seenIds.has(d.id)) {
      throw new Error(`Duplicate migration id "${d.id}"`);
    }
    seenIds.add(d.id);
    if (typeof d.up !== 'function' || typeof d.down !== 'function') {
      throw new Error(`Migration ${d.id} must define both up and down steps`);
    }
    const upLen = d.up.toString().replace(/\s+/g, '').length;
    const downLen = d.down.toString().replace(/\s+/g, '').length;
    if (upLen < 12 || downLen < 12) {
      throw new Error(`Migration ${d.id} has empty up or down implementation`);
    }
  }
}

/**
 * 0001_baseline_1_0_0:
 * Records an existing live database or newly seeded database at schema version 1.0.0
 * strictly via detect-and-index (zero record mutation, zero rename, zero drops).
 */
export const BASELINE_MIGRATION_1_0_0: MigrationDefinition = {
  id: '0001_baseline_1_0_0',
  version: BASELINE_SCHEMA_VERSION,
  name: 'baseline_existing_live_schema',
  description: 'Detects existing collections/tables without modifying or dropping data and records baseline schema version 1.0.0',
  batchSize: 500,
  sourceDigestSeed: 'baseline-v1.0.0-detect-and-index-only',
  async dryRun({ store }) {
    const counts = await store.countCollections();
    const totalRecords = Object.values(counts).reduce((sum, n) => sum + n, 0);
    return {
      affectedCount: 0,
      summary: `Baseline 1.0.0 will record existing schema (${totalRecords} existing records preserved untouched).`,
      details: Object.entries(counts).map(([col, count]) => `${col}: ${count} existing records verified`),
      sampleIds: [],
    };
  },
  async up({ store }) {
    const counts = await store.countCollections();
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const logs = [
      `Detected adapter=${store.adapterName} database=${store.databaseName}`,
      ...Object.entries(counts).map(([col, c]) => `Verified collection ${col}: ${c} records (untouched)`),
      `Recorded baseline schema ${BASELINE_SCHEMA_VERSION} without modifying live data`,
    ];
    return {
      processedCount: total,
      totalCount: total,
      done: true,
      log: logs,
    };
  },
  async down({ store }) {
    const counts = await store.countCollections();
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    return {
      processedCount: total,
      totalCount: total,
      done: true,
      log: ['Reverted baseline schema version marker 1.0.0 without touching live collections'],
    };
  },
};

export const NEW_MENU_MODULES_1_1_0 = ['leave', 'payroll', 'offboarding', 'projects', 'assets'] as const;

async function readCompaniesRows(store: DataStore): Promise<Record<string, unknown>[]> {
  if (store.adapterName !== 'memory' && typeof (store as { listCompanies?: unknown }).listCompanies === 'function') {
    const list = await store.listCompanies();
    return list.map((c) => ({ ...c }) as unknown as Record<string, unknown>);
  }
  const snap = await store.exportAllCollections();
  return snap.companies ?? [];
}

/**
 * 0002_seed_menu_permissions_1_1_0:
 * Additive, idempotent batched migration seeding v1.1.0 menu modules,
 * hideSoonBadges default (false), and menuVersion='1.1.0' on existing companies
 * without renaming, modifying, or dropping any existing company/employee data.
 */
export const MENU_PERMISSIONS_MIGRATION_1_1_0: MigrationDefinition = {
  id: '0002_seed_menu_permissions_1_1_0',
  version: '1.1.0',
  name: 'seed_menu_permissions_and_groups',
  description: 'Seeds v1.1.0 menu modules (leave, payroll, offboarding, projects, assets), hideSoonBadges default, and menuVersion without modifying live records',
  batchSize: 100,
  sourceDigestSeed: 'n1-v1.1.0-seed-menu-permissions-expand-only',
  async dryRun({ store }) {
    const companies = await readCompaniesRows(store);
    const needingUpdate = companies.filter((c) => {
      const enabled = Array.isArray(c.enabledModules) ? c.enabledModules.map(String) : [];
      const missingModule = NEW_MENU_MODULES_1_1_0.some((m) => !enabled.includes(m));
      const missingHide = c.hideSoonBadges === undefined;
      const missingVer = c.menuVersion !== '1.1.0';
      return missingModule || missingHide || missingVer;
    });
    return {
      affectedCount: needingUpdate.length,
      summary: `Would seed v1.1.0 menu groups & hideSoonBadges default across ${needingUpdate.length} of ${companies.length} companies (additive only).`,
      details: [
        `Companies scanned: ${companies.length}`,
        `Companies needing v1.1.0 menu fields: ${needingUpdate.length}`,
        `Added optional module IDs (when missing): ${NEW_MENU_MODULES_1_1_0.join(', ')}`,
        `Added optional field: hideSoonBadges=false, menuVersion='1.1.0'`,
      ],
      sampleIds: needingUpdate.slice(0, 5).map((c) => String(c.id || '')),
    };
  },
  async up({ store, batchSize, cursorState }) {
    const companies = [...(await readCompaniesRows(store))].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
    const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
    const effBatch = Math.max(1, batchSize || 100);
    const slice = companies.slice(startIndex, startIndex + effBatch);
    const updatedRows: Record<string, unknown>[] = [];

    for (const c of slice) {
      const existingModules = Array.isArray(c.enabledModules) ? c.enabledModules.map(String) : [];
      const nextModules = new Set(existingModules);
      let changed = false;
      for (const m of NEW_MENU_MODULES_1_1_0) {
        if (!nextModules.has(m)) {
          nextModules.add(m);
          changed = true;
        }
      }
      const nextHideSoon = c.hideSoonBadges === undefined ? false : Boolean(c.hideSoonBadges);
      if (c.hideSoonBadges === undefined || c.menuVersion !== '1.1.0') {
        changed = true;
      }
      if (changed) {
        updatedRows.push({
          ...c,
          enabledModules: Array.from(nextModules),
          hideSoonBadges: nextHideSoon,
          menuVersion: '1.1.0',
        });
      }
    }

    if (updatedRows.length > 0) {
      await store.importCollectionRecords('companies', updatedRows, { mode: 'merge' });
    }
    const nextIdx = Math.min(companies.length, startIndex + slice.length);
    const done = nextIdx >= companies.length;
    return {
      processedCount: nextIdx,
      totalCount: companies.length,
      cursorState: done ? undefined : String(nextIdx),
      done,
      log: [`Batch [${startIndex}..${nextIdx}] seeded v1.1.0 menu permissions on ${updatedRows.length} company records`],
    };
  },
  async down({ store, batchSize, cursorState }) {
    const companies = [...(await readCompaniesRows(store))].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
    const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
    const effBatch = Math.max(1, batchSize || 100);
    const slice = companies.slice(startIndex, startIndex + effBatch);
    const revertedRows: Record<string, unknown>[] = [];
    const addedSet = new Set<string>(NEW_MENU_MODULES_1_1_0);

    for (const c of slice) {
      const copy = { ...c };
      let changed = false;
      if (Array.isArray(c.enabledModules)) {
        const filtered = c.enabledModules.map(String).filter((m) => !addedSet.has(m));
        if (filtered.length !== c.enabledModules.length) {
          copy.enabledModules = filtered;
          changed = true;
        }
      }
      if ('menuVersion' in copy) {
        delete copy.menuVersion;
        changed = true;
      }
      if (copy.hideSoonBadges === false) {
        delete copy.hideSoonBadges;
        changed = true;
      }
      if (changed) {
        revertedRows.push(copy);
      }
    }

    if (revertedRows.length > 0) {
      await store.importCollectionRecords('companies', revertedRows, { mode: 'merge' });
    }
    const nextIdx = Math.min(companies.length, startIndex + slice.length);
    const done = nextIdx >= companies.length;
    return {
      processedCount: nextIdx,
      totalCount: companies.length,
      cursorState: done ? undefined : String(nextIdx),
      done,
      log: [`Rollback batch [${startIndex}..${nextIdx}] reverted v1.1.0 menu metadata on ${revertedRows.length} company records`],
    };
  },
};

export const BULK_ATTENDANCE_MIGRATION_1_2_0: MigrationDefinition = {
  id: '0003_bulk_attendance_1_2_0',
  version: '1.2.0',
  name: 'bulk_attendance_company_defaults',
  description: 'Seeds optional allowFutureBulkAttendance=false and featureFlags.bulk_attendance=true defaults without modifying existing records',
  batchSize: 100,
  sourceDigestSeed: 'n2-v1.2.0-bulk-attendance-expand-only',
  async dryRun({ store }) {
    const companies = await readCompaniesRows(store);
    const needing = companies.filter((c) => {
      const ff = c.featureFlags && typeof c.featureFlags === 'object' ? (c.featureFlags as Record<string, unknown>) : {};
      return c.allowFutureBulkAttendance === undefined || ff.bulk_attendance === undefined;
    });
    return {
      affectedCount: needing.length,
      summary: `Would add optional bulk attendance policy fields across ${needing.length} of ${companies.length} companies (additive only).`,
      details: [
        `Companies scanned: ${companies.length}`,
        `Companies needing v1.2.0 bulk attendance defaults: ${needing.length}`,
        `Added optional fields: allowFutureBulkAttendance=false, featureFlags.bulk_attendance=true`,
      ],
      sampleIds: needing.slice(0, 5).map((c) => String(c.id || '')),
    };
  },
  async up({ store, batchSize, cursorState }) {
    const companies = [...(await readCompaniesRows(store))].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
    const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
    const effBatch = Math.max(1, batchSize || 100);
    const slice = companies.slice(startIndex, startIndex + effBatch);
    const updatedRows: Record<string, unknown>[] = [];

    for (const c of slice) {
      const ff =
        c.featureFlags && typeof c.featureFlags === 'object'
          ? ({ ...(c.featureFlags as Record<string, unknown>) })
          : {};
      let changed = false;
      const nextAllowFuture = c.allowFutureBulkAttendance === undefined ? false : Boolean(c.allowFutureBulkAttendance);
      if (c.allowFutureBulkAttendance === undefined) {
        changed = true;
      }
      if (ff.bulk_attendance === undefined) {
        ff.bulk_attendance = true;
        changed = true;
      }
      if (changed) {
        updatedRows.push({
          ...c,
          allowFutureBulkAttendance: nextAllowFuture,
          featureFlags: ff,
        });
      }
    }

    if (updatedRows.length > 0) {
      await store.importCollectionRecords('companies', updatedRows, { mode: 'merge' });
    }
    const nextIdx = Math.min(companies.length, startIndex + slice.length);
    const done = nextIdx >= companies.length;
    return {
      processedCount: nextIdx,
      totalCount: companies.length,
      cursorState: done ? undefined : String(nextIdx),
      done,
      log: [`Batch [${startIndex}..${nextIdx}] seeded v1.2.0 bulk attendance defaults on ${updatedRows.length} company records`],
    };
  },
  async down({ store, batchSize, cursorState }) {
    const companies = [...(await readCompaniesRows(store))].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
    const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
    const effBatch = Math.max(1, batchSize || 100);
    const slice = companies.slice(startIndex, startIndex + effBatch);
    const revertedRows: Record<string, unknown>[] = [];

    for (const c of slice) {
      const copy: Record<string, unknown> = { ...c };
      let changed = false;
      if (copy.allowFutureBulkAttendance === false) {
        delete copy.allowFutureBulkAttendance;
        changed = true;
      }
      if (copy.featureFlags && typeof copy.featureFlags === 'object') {
        const ff = { ...(copy.featureFlags as Record<string, unknown>) };
        if ('bulk_attendance' in ff) {
          delete ff.bulk_attendance;
          copy.featureFlags = ff;
          changed = true;
        }
      }
      if (changed) {
        revertedRows.push(copy);
      }
    }

    if (revertedRows.length > 0) {
      await store.importCollectionRecords('companies', revertedRows, { mode: 'merge' });
    }
    const nextIdx = Math.min(companies.length, startIndex + slice.length);
    const done = nextIdx >= companies.length;
    return {
      processedCount: nextIdx,
      totalCount: companies.length,
      cursorState: done ? undefined : String(nextIdx),
      done,
      log: [`Rollback batch [${startIndex}..${nextIdx}] reverted v1.2.0 bulk attendance defaults on ${revertedRows.length} company records`],
    };
  },
};

export const ROLES_PERMISSIONS_MIGRATION_1_3_0: MigrationDefinition = createAdditiveFieldMigration({
  id: '0004_roles_permissions_1_3_0',
  version: '1.3.0',
  name: 'roles_permissions_defaults',
  description: 'Seeds featureFlags.roles_permissions=true default across companies',
  collection: 'companies',
  fieldName: 'featureFlags',
  defaultValue: { roles_permissions: true },
});

export const ATTENDANCE_SHIFTS_MIGRATION_1_4_0: MigrationDefinition = createAdditiveFieldMigration({
  id: '0005_attendance_shifts_1_4_0',
  version: '1.4.0',
  name: 'attendance_shifts_defaults',
  description: 'Seeds featureFlags.attendance_shifts=true and attendance_shift_roster=true defaults',
  collection: 'companies',
  fieldName: 'featureFlags',
  defaultValue: { attendance_shifts: true, attendance_shift_roster: true },
});

/**
 * 0006_document_vault_1_5_0:
 * Additive, idempotent migration introducing featureFlags.documentVault=false default
 * and ensuring existing companies can preserve pre-existing builtin file storage records.
 */
export const DOCUMENT_VAULT_MIGRATION_1_5_0: MigrationDefinition = {
  id: '0006_document_vault_1_5_0',
  version: '1.5.0',
  name: 'document_vault_defaults',
  description: 'Seeds featureFlags.documentVault=false default and prepares per-company document_vault_configs and stored_documents metadata',
  batchSize: 100,
  sourceDigestSeed: 'r10-v1.5.0-document-vault-expand-only',
  async dryRun({ store }) {
    const companies = await readCompaniesRows(store);
    const needing = companies.filter((c) => {
      const ff = c.featureFlags && typeof c.featureFlags === 'object' ? (c.featureFlags as Record<string, unknown>) : {};
      return ff.documentVault === undefined;
    });
    return {
      affectedCount: needing.length,
      summary: `Would initialize featureFlags.documentVault=false across ${needing.length} of ${companies.length} companies without altering existing employee documents.`,
      details: [
        `Companies scanned: ${companies.length}`,
        `Companies needing documentVault flag default: ${needing.length}`,
        `Existing documents remain stored in built-in storage and fully downloadable`,
      ],
      sampleIds: needing.slice(0, 5).map((c) => String(c.id || '')),
    };
  },
  async up({ store, batchSize, cursorState }) {
    const companies = [...(await readCompaniesRows(store))].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
    const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
    const effBatch = Math.max(1, batchSize || 100);
    const slice = companies.slice(startIndex, startIndex + effBatch);
    const updatedRows: Record<string, unknown>[] = [];

    for (const c of slice) {
      const ff =
        c.featureFlags && typeof c.featureFlags === 'object'
          ? { ...(c.featureFlags as Record<string, unknown>) }
          : {};
      if (ff.documentVault === undefined) {
        ff.documentVault = false;
        updatedRows.push({
          ...c,
          featureFlags: ff,
        });
      }
    }

    if (updatedRows.length > 0) {
      await store.importCollectionRecords('companies', updatedRows, { mode: 'merge' });
    }
    const nextIdx = Math.min(companies.length, startIndex + slice.length);
    const done = nextIdx >= companies.length;
    return {
      processedCount: nextIdx,
      totalCount: companies.length,
      cursorState: done ? undefined : String(nextIdx),
      done,
      log: [`Batch [${startIndex}..${nextIdx}] seeded v1.5.0 documentVault defaults on ${updatedRows.length} company records`],
    };
  },
  async down({ store, batchSize, cursorState }) {
    const companies = [...(await readCompaniesRows(store))].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
    const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
    const effBatch = Math.max(1, batchSize || 100);
    const slice = companies.slice(startIndex, startIndex + effBatch);
    const revertedRows: Record<string, unknown>[] = [];

    for (const c of slice) {
      const copy: Record<string, unknown> = { ...c };
      if (copy.featureFlags && typeof copy.featureFlags === 'object') {
        const ff = { ...(copy.featureFlags as Record<string, unknown>) };
        if ('documentVault' in ff) {
          delete ff.documentVault;
          copy.featureFlags = ff;
          revertedRows.push(copy);
        }
      }
    }

    if (revertedRows.length > 0) {
      await store.importCollectionRecords('companies', revertedRows, { mode: 'merge' });
    }
    const nextIdx = Math.min(companies.length, startIndex + slice.length);
    const done = nextIdx >= companies.length;
    return {
      processedCount: nextIdx,
      totalCount: companies.length,
      cursorState: done ? undefined : String(nextIdx),
      done,
      log: [`Rollback batch [${startIndex}..${nextIdx}] removed documentVault flag from ${revertedRows.length} company records`],
    };
  },
};

export const ASSETS_MODULE_MIGRATION_1_6_0: MigrationDefinition = {
  id: '0007_assets_module_1_6_0',
  version: '1.5.0',
  name: 'assets_module_and_custody_schema',
  description: 'Seeds featureFlags.assets_module=true, ensures assets module enabled and ProjectLocation/Contractor/Asset defaults without modifying live records',
  batchSize: 100,
  sourceDigestSeed: 'assets-v1.6.0-expand-only',
  async dryRun({ store }) {
    const companies = await readCompaniesRows(store);
    const needing = companies.filter((c) => {
      const ff = c.featureFlags && typeof c.featureFlags === 'object' ? (c.featureFlags as Record<string, unknown>) : {};
      const enabled = Array.isArray(c.enabledModules) ? c.enabledModules.map(String) : [];
      return ff.assets_module === undefined || !enabled.includes('assets');
    });
    return {
      affectedCount: needing.length,
      summary: `Would initialize v1.6.0 Assets module defaults across ${needing.length} of ${companies.length} companies (additive only).`,
      details: [
        `Companies scanned: ${companies.length}`,
        `Companies needing assets_module defaults: ${needing.length}`,
        `Existing company, employee, and attendance records preserved untouched`,
      ],
      sampleIds: needing.slice(0, 5).map((c) => String(c.id || '')),
    };
  },
  async up({ store, batchSize, cursorState }) {
    const companies = [...(await readCompaniesRows(store))].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
    const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
    const effBatch = Math.max(1, batchSize || 100);
    const slice = companies.slice(startIndex, startIndex + effBatch);
    const updatedRows: Record<string, unknown>[] = [];

    for (const c of slice) {
      const ff =
        c.featureFlags && typeof c.featureFlags === 'object'
          ? { ...(c.featureFlags as Record<string, unknown>) }
          : {};
      const existingModules = Array.isArray(c.enabledModules) ? c.enabledModules.map(String) : [];
      const nextModules = new Set(existingModules);
      let changed = false;
      if (ff.assets_module === undefined) {
        ff.assets_module = true;
        changed = true;
      }
      if (ff.menu_assets === undefined) {
        ff.menu_assets = true;
        changed = true;
      }
      if (!nextModules.has('assets')) {
        nextModules.add('assets');
        changed = true;
      }
      if (changed) {
        updatedRows.push({
          ...c,
          enabledModules: Array.from(nextModules),
          featureFlags: ff,
        });
      }
    }

    if (updatedRows.length > 0) {
      await store.importCollectionRecords('companies', updatedRows, { mode: 'merge' });
    }
    const nextIdx = Math.min(companies.length, startIndex + slice.length);
    const done = nextIdx >= companies.length;
    return {
      processedCount: nextIdx,
      totalCount: companies.length,
      cursorState: done ? undefined : String(nextIdx),
      done,
      log: [`Batch [${startIndex}..${nextIdx}] seeded v1.6.0 Assets module defaults on ${updatedRows.length} company records`],
    };
  },
  async down({ store, batchSize, cursorState }) {
    const companies = [...(await readCompaniesRows(store))].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
    const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
    const effBatch = Math.max(1, batchSize || 100);
    const slice = companies.slice(startIndex, startIndex + effBatch);
    const revertedRows: Record<string, unknown>[] = [];

    for (const c of slice) {
      const copy: Record<string, unknown> = { ...c };
      if (copy.featureFlags && typeof copy.featureFlags === 'object') {
        const ff = { ...(copy.featureFlags as Record<string, unknown>) };
        if ('assets_module' in ff) {
          delete ff.assets_module;
          copy.featureFlags = ff;
          revertedRows.push(copy);
        }
      }
    }

    if (revertedRows.length > 0) {
      await store.importCollectionRecords('companies', revertedRows, { mode: 'merge' });
    }
    const nextIdx = Math.min(companies.length, startIndex + slice.length);
    const done = nextIdx >= companies.length;
    return {
      processedCount: nextIdx,
      totalCount: companies.length,
      cursorState: done ? undefined : String(nextIdx),
      done,
      log: [`Rollback batch [${startIndex}..${nextIdx}] removed assets_module flag from ${revertedRows.length} company records`],
    };
  },
};

export const C2_MENU_RBAC_MIGRATION_1_7_0: MigrationDefinition = {
  id: '0008_c2_menu_rbac_update_1_7_0',
  version: '1.5.0',
  name: 'c2_menu_reorg_my_space_appeals_report_rbac',
  description: 'Seeds v1.7.0 C2 menu reorganization flags (my_space, attendance_appeals, attendance_report) and syncs company RBAC matrices without modifying live records',
  batchSize: 100,
  sourceDigestSeed: 'c2-menu-rbac-v1.7.0-expand-only',
  async dryRun({ store }) {
    const companies = await readCompaniesRows(store);
    const needing = companies.filter((c) => {
      const ff = c.featureFlags && typeof c.featureFlags === 'object' ? (c.featureFlags as Record<string, unknown>) : {};
      return (
        ff.my_space === undefined ||
        ff.attendance_appeals === undefined ||
        ff.attendance_report === undefined ||
        typeof (c as Record<string, unknown>).c2MenuRbacSeededAtUtc !== 'string'
      );
    });
    return {
      affectedCount: needing.length,
      summary: `Would enable C2 menu & RBAC flags (my_space, attendance_appeals, attendance_report) across ${needing.length} of ${companies.length} companies.`,
      details: [
        `Companies scanned: ${companies.length}`,
        `Companies needing C2 flags: ${needing.length}`,
        `Existing company, employee, and attendance records preserved untouched`,
      ],
      sampleIds: needing.slice(0, 5).map((c) => String(c.id || '')),
    };
  },
  async up({ store, batchSize, cursorState }) {
    const companies = [...(await readCompaniesRows(store))].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
    const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
    const effBatch = Math.max(1, batchSize || 100);
    const slice = companies.slice(startIndex, startIndex + effBatch);
    const updatedRows: Record<string, unknown>[] = [];
    const nowIso = new Date().toISOString();

    for (const c of slice) {
      const ff =
        c.featureFlags && typeof c.featureFlags === 'object'
          ? { ...(c.featureFlags as Record<string, unknown>) }
          : {};
      let changed = false;
      if (ff.my_space === undefined) {
        ff.my_space = true;
        changed = true;
      }
      if (ff.attendance_appeals === undefined) {
        ff.attendance_appeals = true;
        changed = true;
      }
      if (ff.attendance_report === undefined) {
        ff.attendance_report = true;
        changed = true;
      }
      if (typeof (c as Record<string, unknown>).c2MenuRbacSeededAtUtc !== 'string') {
        changed = true;
      }
      if (changed) {
        updatedRows.push({
          ...c,
          featureFlags: ff,
          c2MenuRbacSeededAtUtc: nowIso,
        });
      }
    }

    if (updatedRows.length > 0) {
      await store.importCollectionRecords('companies', updatedRows, { mode: 'merge' });
    }
    const nextIdx = Math.min(companies.length, startIndex + slice.length);
    const done = nextIdx >= companies.length;
    return {
      processedCount: nextIdx,
      totalCount: companies.length,
      cursorState: done ? undefined : String(nextIdx),
      done,
      log: [`Batch [${startIndex}..${nextIdx}] seeded v1.7.0 C2 menu/RBAC flags on ${updatedRows.length} company records`],
    };
  },
  async down({ store, batchSize, cursorState }) {
    const companies = [...(await readCompaniesRows(store))].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
    const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
    const effBatch = Math.max(1, batchSize || 100);
    const slice = companies.slice(startIndex, startIndex + effBatch);
    const revertedRows: Record<string, unknown>[] = [];

    for (const c of slice) {
      const copy: Record<string, unknown> = { ...c };
      let touched = false;
      if ('c2MenuRbacSeededAtUtc' in copy) {
        delete copy.c2MenuRbacSeededAtUtc;
        touched = true;
      }
      if (copy.featureFlags && typeof copy.featureFlags === 'object') {
        const ff = { ...(copy.featureFlags as Record<string, unknown>) };
        for (const k of ['my_space', 'attendance_appeals', 'attendance_report']) {
          if (k in ff) {
            delete ff[k];
            touched = true;
          }
        }
        copy.featureFlags = ff;
      }
      if (touched) {
        revertedRows.push(copy);
      }
    }

    if (revertedRows.length > 0) {
      await store.importCollectionRecords('companies', revertedRows, { mode: 'merge' });
    }
    const nextIdx = Math.min(companies.length, startIndex + slice.length);
    const done = nextIdx >= companies.length;
    return {
      processedCount: nextIdx,
      totalCount: companies.length,
      cursorState: done ? undefined : String(nextIdx),
      done,
      log: [`Rollback batch [${startIndex}..${nextIdx}] removed C2 menu/RBAC flags from ${revertedRows.length} company records`],
    };
  },
};

const H1_LEGACY_DEFAULT_COMPANY_NAMES = new Set([
  'tdc',
  'yanbu',
  'tdc yanbu',
  'tdc yanbu project',
  'workspace hq',
  'workspace',
]);

async function inspectOldDefaultTdcProject(store: DataStore, companyId: string) {
  const sites = await store.listWorkSites(companyId);
  const candidates = sites.filter(
    (s) =>
      (s.code && s.code.toUpperCase() === 'YNB-01') ||
      s.name.trim().toLowerCase() === 'tdc yanbu project',
  );
  if (candidates.length === 0) return [];
  const [employees, attendance, assets, custodies, locations] = await Promise.all([
    store.listEmployees(companyId, '', '').catch(() => []),
    store.listAttendance(companyId).catch(() => []),
    store.listAssets(companyId).catch(() => []),
    store.listAssetCustodies(companyId).catch(() => []),
    store.listProjectLocations(companyId).catch(() => []),
  ]);
  const out: Array<{ id: string; name: string; canDelete: boolean; referenceCount: number }> = [];
  for (const site of candidates) {
    let refs = 0;
    for (const e of employees) {
      if (e.workSiteId === site.id || (Array.isArray(e.assignedProjectIds) && e.assignedProjectIds.includes(site.id))) {
        refs++;
      }
    }
    for (const a of attendance) {
      if (a.workSiteId === site.id) refs++;
    }
    for (const ast of assets) {
      if (ast.projectId === site.id) refs++;
    }
    for (const cu of custodies) {
      if (cu.projectId === site.id) refs++;
    }
    for (const loc of locations) {
      if (loc.projectId === site.id) refs++;
    }
    out.push({ id: site.id, name: site.name, canDelete: refs === 0, referenceCount: refs });
  }
  return out;
}

export const H1_DEFAULTS_AND_PROJECTS_MIGRATION_1_5_0: MigrationDefinition = {
  id: '0009_h1_defaults_and_projects_1_5_0',
  version: '1.5.0',
  name: 'h1_default_company_name_and_unreferenced_project_cleanup',
  description: 'Renames unedited legacy default TDC company names to "TDC Head Office" and removes unused legacy default TDC project only if zero records reference it.',
  batchSize: 100,
  sourceDigestSeed: 'h1-defaults-projects-safe-migration-v1',
  async dryRun({ store }) {
    const companies = await readCompaniesRows(store);
    const renames: string[] = [];
    const projectDeletes: string[] = [];
    const sampleIds: string[] = [];
    for (const c of companies) {
      const code = String(c.code || '').toUpperCase();
      const slug = String(c.slug || '').toLowerCase();
      const isTdcDefaultTenant = !c.isDemo && (code === 'TDC' || slug === 'tdc');
      const curName = String(c.name || '').trim();
      if (isTdcDefaultTenant && H1_LEGACY_DEFAULT_COMPANY_NAMES.has(curName.toLowerCase())) {
        renames.push(`${curName} -> TDC Head Office`);
        sampleIds.push(String(c.id || ''));
      }
      if (isTdcDefaultTenant && c.id) {
        const oldProjects = await inspectOldDefaultTdcProject(store, String(c.id));
        for (const p of oldProjects) {
          if (p.canDelete) {
            projectDeletes.push(`Delete unreferenced "${p.name}" (${p.id})`);
            sampleIds.push(p.id);
          }
        }
      }
    }
    const affectedCount = renames.length + projectDeletes.length;
    return {
      affectedCount,
      summary: `Would rename ${renames.length} unedited default company name(s) and delete ${projectDeletes.length} unreferenced legacy default project(s).`,
      details: [...renames, ...projectDeletes, 'Custom company names and referenced projects are preserved untouched.'],
      sampleIds: sampleIds.slice(0, 5),
    };
  },
  async up({ store }) {
    const companies = await readCompaniesRows(store);
    const updatedCompanies: Record<string, unknown>[] = [];
    const logs: string[] = [];
    for (const c of companies) {
      const code = String(c.code || '').toUpperCase();
      const slug = String(c.slug || '').toLowerCase();
      const isTdcDefaultTenant = !c.isDemo && (code === 'TDC' || slug === 'tdc');
      const curName = String(c.name || '').trim();
      if (isTdcDefaultTenant && H1_LEGACY_DEFAULT_COMPANY_NAMES.has(curName.toLowerCase())) {
        const curNameAr = String(c.nameAr || '').trim();
        const nextNameAr =
          !curNameAr || curNameAr === 'تي دي سي' || curNameAr === 'ينبع'
            ? 'المقر الرئيسي لـ TDC'
            : curNameAr;
        updatedCompanies.push({
          ...c,
          _h1PrevDefaultName: curName,
          _h1PrevDefaultNameAr: curNameAr || undefined,
          name: 'TDC Head Office',
          nameAr: nextNameAr,
          ...(typeof c.address === 'string' && c.address.toLowerCase().includes('yanbu')
            ? { address: 'Olaya District, Riyadh, Saudi Arabia' }
            : {}),
        });
        logs.push(`Renamed unedited legacy default company "${curName}" -> "TDC Head Office"`);
      }
      if (isTdcDefaultTenant && c.id) {
        const oldProjects = await inspectOldDefaultTdcProject(store, String(c.id));
        for (const p of oldProjects) {
          if (p.canDelete) {
            await store.deleteWorkSite(String(c.id), p.id);
            logs.push(`Deleted unreferenced legacy default project "${p.name}" (${p.id})`);
          } else {
            logs.push(`Kept legacy project "${p.name}" (${p.id}) because ${p.referenceCount} record(s) reference it`);
          }
        }
      }
    }
    if (updatedCompanies.length > 0) {
      await store.importCollectionRecords('companies', updatedCompanies, { mode: 'merge' });
    }
    return {
      processedCount: companies.length,
      totalCount: companies.length,
      done: true,
      log: logs.length > 0 ? logs : ['No unedited default company names or unreferenced legacy default projects needed updates'],
    };
  },
  async down({ store }) {
    const companies = await readCompaniesRows(store);
    const reverted: Record<string, unknown>[] = [];
    for (const c of companies) {
      const prevName = (c as Record<string, unknown>)._h1PrevDefaultName;
      if (typeof prevName === 'string' && c.name === 'TDC Head Office') {
        const copy = { ...c };
        copy.name = prevName;
        if (typeof (copy as Record<string, unknown>)._h1PrevDefaultNameAr === 'string') {
          copy.nameAr = (copy as Record<string, unknown>)._h1PrevDefaultNameAr;
        }
        delete copy._h1PrevDefaultName;
        delete copy._h1PrevDefaultNameAr;
        reverted.push(copy);
      }
    }
    if (reverted.length > 0) {
      await store.importCollectionRecords('companies', reverted, { mode: 'merge' });
    }
    return {
      processedCount: companies.length,
      totalCount: companies.length,
      done: true,
      log: [`Reverted ${reverted.length} default company rename(s)`],
    };
  },
};

export function buildBuiltinMigrations(): MigrationDefinition[] {
  return [
    BASELINE_MIGRATION_1_0_0,
    MENU_PERMISSIONS_MIGRATION_1_1_0,
    BULK_ATTENDANCE_MIGRATION_1_2_0,
    ROLES_PERMISSIONS_MIGRATION_1_3_0,
    ATTENDANCE_SHIFTS_MIGRATION_1_4_0,
    DOCUMENT_VAULT_MIGRATION_1_5_0,
    ASSETS_MODULE_MIGRATION_1_6_0,
    C2_MENU_RBAC_MIGRATION_1_7_0,
    H1_DEFAULTS_AND_PROJECTS_MIGRATION_1_5_0,
  ];
}

/**
 * Helper factory creating an expand-then-contract additive field migration
 * with batched execution, crash-safe cursorState resume, dry-run preview, and clean down step.
 */
export function createAdditiveFieldMigration(params: {
  id: string;
  version: string;
  name: string;
  description: string;
  collection: 'companies' | 'employees' | 'worksites' | 'attendance';
  fieldName: string;
  defaultValue: unknown;
  batchSize?: number;
}): MigrationDefinition {
  const bSize = Math.max(1, params.batchSize ?? 100);
  const seed = `additive:${params.id}:${params.version}:${params.collection}:${params.fieldName}:${JSON.stringify(params.defaultValue)}`;
  return {
    id: params.id,
    version: params.version,
    name: params.name,
    description: params.description,
    batchSize: bSize,
    sourceDigestSeed: seed,
    async dryRun({ store }) {
      const rows =
        params.collection === 'companies'
          ? await readCompaniesRows(store)
          : (await store.exportAllCollections())[params.collection] ?? [];
      const toChange = rows.filter((r) => r[params.fieldName] === undefined);
      return {
        affectedCount: toChange.length,
        summary: `Would add optional field "${params.fieldName}" to ${toChange.length} of ${rows.length} "${params.collection}" records.`,
        details: [
          `Collection: ${params.collection}`,
          `Total records scanned: ${rows.length}`,
          `Records missing "${params.fieldName}": ${toChange.length}`,
          `Default value: ${JSON.stringify(params.defaultValue)}`,
        ],
        sampleIds: toChange.slice(0, 5).map((r) => String(r.id || r._id || '')),
      };
    },
    async up({ store, batchSize, cursorState }) {
      const rows =
        params.collection === 'companies'
          ? await readCompaniesRows(store)
          : (await store.exportAllCollections())[params.collection] ?? [];
      const ordered = [...rows].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
      const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
      const effBatch = Math.max(1, batchSize || bSize);
      const slice = ordered.slice(startIndex, startIndex + effBatch);
      const updatedRows: Record<string, unknown>[] = [];
      for (const r of slice) {
        if (r[params.fieldName] === undefined) {
          updatedRows.push({ ...r, [params.fieldName]: params.defaultValue });
        }
      }
      if (updatedRows.length > 0) {
        await store.importCollectionRecords(params.collection, updatedRows, { mode: 'merge' });
      }
      const nextIdx = Math.min(ordered.length, startIndex + slice.length);
      const done = nextIdx >= ordered.length;
      return {
        processedCount: nextIdx,
        totalCount: ordered.length,
        cursorState: done ? undefined : String(nextIdx),
        done,
        log: [
          `Batch [${startIndex}..${nextIdx}] updated ${updatedRows.length} "${params.collection}" records (+${params.fieldName})`,
        ],
      };
    },
    async down({ store, batchSize, cursorState }) {
      const rows =
        params.collection === 'companies'
          ? await readCompaniesRows(store)
          : (await store.exportAllCollections())[params.collection] ?? [];
      const ordered = [...rows].sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
      const startIndex = cursorState ? Math.max(0, Number.parseInt(cursorState, 10) || 0) : 0;
      const effBatch = Math.max(1, batchSize || bSize);
      const slice = ordered.slice(startIndex, startIndex + effBatch);
      const revertedRows: Record<string, unknown>[] = [];
      for (const r of slice) {
        if (params.fieldName in r) {
          const copy = { ...r };
          delete copy[params.fieldName];
          revertedRows.push(copy);
        }
      }
      if (revertedRows.length > 0) {
        await store.importCollectionRecords(params.collection, revertedRows, { mode: 'merge' });
      }
      const nextIdx = Math.min(ordered.length, startIndex + slice.length);
      const done = nextIdx >= ordered.length;
      return {
        processedCount: nextIdx,
        totalCount: ordered.length,
        cursorState: done ? undefined : String(nextIdx),
        done,
        log: [
          `Rollback batch [${startIndex}..${nextIdx}] removed "${params.fieldName}" from ${revertedRows.length} "${params.collection}" records`,
        ],
      };
    },
  };
}

export interface SerializedMigrationDef {
  id: string;
  version: string;
  name: string;
  description: string;
  checksum: string;
  kind: 'additive_field' | 'baseline' | 'noop_verified';
  collection?: 'companies' | 'employees' | 'worksites' | 'attendance';
  fieldName?: string;
  defaultValue?: unknown;
  batchSize?: number;
}

export function hydrateSerializedMigration(spec: SerializedMigrationDef): MigrationDefinition {
  let def: MigrationDefinition;
  if (spec.kind === 'baseline' || spec.id === BASELINE_MIGRATION_1_0_0.id) {
    def = BASELINE_MIGRATION_1_0_0;
  } else if (spec.kind === 'additive_field' && spec.collection && spec.fieldName) {
    def = createAdditiveFieldMigration({
      id: spec.id,
      version: spec.version,
      name: spec.name,
      description: spec.description,
      collection: spec.collection,
      fieldName: spec.fieldName,
      defaultValue: spec.defaultValue ?? null,
      batchSize: spec.batchSize ?? 100,
    });
  } else {
    def = {
      id: spec.id,
      version: spec.version,
      name: spec.name,
      description: spec.description,
      sourceDigestSeed: `noop:${spec.id}:${spec.version}:${spec.name}`,
      async dryRun() {
        return { affectedCount: 0, summary: `${spec.name} (schema metadata only)`, details: [], sampleIds: [] };
      },
      async up() {
        return { processedCount: 0, totalCount: 0, done: true, log: [`Applied ${spec.id}`] };
      },
      async down() {
        return { processedCount: 0, totalCount: 0, done: true, log: [`Reverted ${spec.id}`] };
      },
    };
  }
  const actualChecksum = computeMigrationChecksum(def);
  if (spec.checksum && spec.checksum !== actualChecksum) {
    throw new Error(`Migration ${spec.id} checksum mismatch: expected ${spec.checksum}, got ${actualChecksum}`);
  }
  return def;
}

export class MigrationRunner {
  private readonly store: DataStore;
  private readonly registry: MigrationDefinition[];
  private readonly lockId: string;

  constructor(store: DataStore, migrations: MigrationDefinition[] = buildBuiltinMigrations(), lockId = 'schema_migrations_lock') {
    validateMigrationDefinitions(migrations);
    this.store = store;
    this.registry = [...migrations].sort((a, b) => a.id.localeCompare(b.id));
    this.lockId = lockId;
  }

  listDefinitions(): MigrationDefinition[] {
    return [...this.registry];
  }

  getTargetSchemaVersion(): string {
    if (this.registry.length === 0) return BASELINE_SCHEMA_VERSION;
    let max = this.registry[0].version;
    for (const m of this.registry) {
      if (compareSemver(m.version, max) > 0) {
        max = m.version;
      }
    }
    return max;
  }

  registerDynamicMigrations(extra: MigrationDefinition[]): MigrationDefinition[] {
    const merged = new Map<string, MigrationDefinition>();
    for (const m of this.registry) merged.set(m.id, m);
    for (const m of extra) {
      const existing = merged.get(m.id);
      if (existing && computeMigrationChecksum(existing) !== computeMigrationChecksum(m)) {
        throw new Error(`Cannot overwrite existing migration ${m.id} with modified checksum`);
      }
      merged.set(m.id, m);
    }
    const ordered = Array.from(merged.values()).sort((a, b) => a.id.localeCompare(b.id));
    validateMigrationDefinitions(ordered);
    this.registry.length = 0;
    this.registry.push(...ordered);
    return ordered;
  }

  async verifyChecksums(): Promise<{ ok: boolean; mismatch?: string }> {
    const applied = await this.store.listSchemaMigrations();
    const byId = new Map(this.registry.map((m) => [m.id, m]));
    for (const rec of applied) {
      if (rec.status !== 'completed' && rec.status !== 'running') continue;
      const def = byId.get(rec.id);
      if (!def) continue;
      const currentChecksum = computeMigrationChecksum(def);
      if (rec.checksum !== currentChecksum) {
        return {
          ok: false,
          mismatch: `Migration "${rec.id}" checksum mismatch (applied=${rec.checksum}, current=${currentChecksum}). Old migrations cannot be edited.`,
        };
      }
    }
    return { ok: true };
  }

  async getStatus(): Promise<{
    dbSchemaVersion: string | null;
    targetSchemaVersion: string;
    state: SystemSchemaState | null;
    applied: SchemaMigrationRecord[];
    pending: Array<{ id: string; version: string; name: string; description: string; checksum: string; status: string }>;
  }> {
    const [state, applied] = await Promise.all([
      this.store.getSystemSchemaState(),
      this.store.listSchemaMigrations(),
    ]);
    const completedIds = new Set(applied.filter((a) => a.status === 'completed').map((a) => a.id));
    const appliedMap = new Map(applied.map((a) => [a.id, a]));
    const pending = this.registry
      .filter((m) => !completedIds.has(m.id))
      .map((m) => ({
        id: m.id,
        version: m.version,
        name: m.name,
        description: m.description,
        checksum: computeMigrationChecksum(m),
        status: appliedMap.get(m.id)?.status ?? 'pending',
      }));
    return {
      dbSchemaVersion: state?.schemaVersion ?? null,
      targetSchemaVersion: this.getTargetSchemaVersion(),
      state,
      applied,
      pending,
    };
  }

  async dryRunPending(extraMigrations: MigrationDefinition[] = []): Promise<Array<{
    id: string;
    version: string;
    name: string;
    checksum: string;
    result: MigrationDryRunResult;
  }>> {
    if (extraMigrations.length > 0) {
      this.registerDynamicMigrations(extraMigrations);
    }
    const check = await this.verifyChecksums();
    if (!check.ok) {
      throw new Error(check.mismatch);
    }
    const applied = await this.store.listSchemaMigrations();
    const completedIds = new Set(applied.filter((a) => a.status === 'completed').map((a) => a.id));
    const out: Array<{ id: string; version: string; name: string; checksum: string; result: MigrationDryRunResult }> = [];
    for (const def of this.registry) {
      if (completedIds.has(def.id)) continue;
      const result = await def.dryRun({ store: this.store });
      out.push({
        id: def.id,
        version: def.version,
        name: def.name,
        checksum: computeMigrationChecksum(def),
        result,
      });
    }
    return out;
  }

  async runUp(options: {
    executedBy: string;
    dryRun?: boolean;
    batchSize?: number;
    targetVersion?: string;
    extraMigrations?: MigrationDefinition[];
    ownerId?: string;
    skipLock?: boolean;
    maxBatchesPerMigration?: number;
    beforeMutate?: () => Promise<void>;
    onProgress?: (ev: MigrationProgressEvent) => void;
  }): Promise<{
    dryRun: boolean;
    appliedCount: number;
    schemaVersion: string | null;
    records: SchemaMigrationRecord[];
    dryRunReports: Array<{ id: string; version: string; result: MigrationDryRunResult }>;
  }> {
    if (options.extraMigrations && options.extraMigrations.length > 0) {
      this.registerDynamicMigrations(options.extraMigrations);
    }
    const checksumRes = await this.verifyChecksums();
    if (!checksumRes.ok) {
      throw new Error(checksumRes.mismatch);
    }

    if (options.dryRun) {
      const reports = await this.dryRunPending();
      const state = await this.store.getSystemSchemaState();
      return {
        dryRun: true,
        appliedCount: 0,
        schemaVersion: state?.schemaVersion ?? null,
        records: await this.store.listSchemaMigrations(),
        dryRunReports: reports.map((r) => ({ id: r.id, version: r.version, result: r.result })),
      };
    }

    const owner = options.ownerId || `runner-${process.pid}-${crypto.randomUUID()}`;
    const shouldLock = !options.skipLock;
    if (shouldLock) {
      const locked = await this.store.acquireMigrationLock(this.lockId, owner, 5 * 60_000);
      if (!locked) {
        const err = new Error('Another migration process currently holds the schema migration lock.') as Error & { code?: string };
        err.code = 'MIGRATION_LOCKED';
        throw err;
      }
    }

    let appliedCount = 0;
    try {
      const existing = await this.store.listSchemaMigrations();
      const existingMap = new Map(existing.map((r) => [r.id, r]));
      const pendingDefs = this.registry.filter((def) => {
        if (options.targetVersion && compareSemver(def.version, options.targetVersion) > 0) return false;
        const prev = existingMap.get(def.id);
        return !prev || prev.status !== 'completed';
      });

      if (pendingDefs.length > 0 && options.beforeMutate) {
        await options.beforeMutate();
      }

      const existingState = await this.store.getSystemSchemaState();
      let latestSchema = existingState?.schemaVersion ?? null;

      for (const def of pendingDefs) {
        const checksum = computeMigrationChecksum(def);
        const prev = existingMap.get(def.id);
        if (prev && prev.checksum !== checksum) {
          throw new Error(`Migration ${def.id} checksum changed since partial run (old=${prev.checksum}, new=${checksum})`);
        }
        const startedMs = Date.now();
        const startedAtUtc = prev?.startedAtUtc ?? new Date(startedMs).toISOString();
        let cursorState = prev?.status === 'running' || prev?.status === 'failed' ? prev.cursorState : undefined;
        const logLines: string[] = prev?.log ? [...prev.log] : [];
        if (cursorState) {
          logLines.push(`Resuming migration ${def.id} from saved checkpoint cursor=${cursorState}`);
        } else {
          logLines.push(`Starting migration ${def.id} (${def.version})`);
        }

        const runningRec: SchemaMigrationRecord = {
          id: def.id,
          version: def.version,
          name: def.name,
          checksum,
          status: 'running',
          startedAtUtc,
          executedBy: options.executedBy,
          log: [...logLines],
          cursorState,
          processedCount: prev?.processedCount ?? 0,
          totalCount: prev?.totalCount ?? 0,
        };
        await this.store.upsertSchemaMigration(runningRec);

        options.onProgress?.({
          migrationId: def.id,
          version: def.version,
          phase: 'starting',
          processedCount: runningRec.processedCount ?? 0,
          totalCount: runningRec.totalCount ?? 0,
          percent: 0,
          message: `Starting ${def.id}`,
        });

        let batchCount = 0;
        let done = false;
        let lastProcessed = runningRec.processedCount ?? 0;
        let lastTotal = runningRec.totalCount ?? 0;

        try {
          while (!done) {
            if (options.maxBatchesPerMigration && batchCount >= options.maxBatchesPerMigration) {
              throw new Error(`Simulated or configured interruption after ${batchCount} batch(es)`);
            }
            const stepRes = await def.up({
              store: this.store,
              batchSize: options.batchSize ?? def.batchSize ?? 100,
              cursorState,
            });
            batchCount++;
            cursorState = stepRes.cursorState;
            lastProcessed = stepRes.processedCount;
            lastTotal = stepRes.totalCount;
            done = stepRes.done;
            logLines.push(...stepRes.log);

            await this.store.upsertSchemaMigration({
              ...runningRec,
              status: done ? 'completed' : 'running',
              cursorState,
              processedCount: lastProcessed,
              totalCount: lastTotal,
              log: [...logLines],
              ...(done
                ? {
                    finishedAtUtc: new Date().toISOString(),
                    durationMs: Math.max(1, Date.now() - startedMs),
                  }
                : {}),
            });

            const pct = lastTotal > 0 ? Math.min(100, Math.round((lastProcessed / lastTotal) * 100)) : done ? 100 : 0;
            options.onProgress?.({
              migrationId: def.id,
              version: def.version,
              phase: done ? 'completed' : 'batch',
              processedCount: lastProcessed,
              totalCount: lastTotal,
              percent: pct,
              message: stepRes.log[stepRes.log.length - 1] || `Processed ${lastProcessed}/${lastTotal}`,
            });
          }

          if (!latestSchema || compareSemver(def.version, latestSchema) > 0) {
            latestSchema = def.version;
          }
          await this.store.saveSystemSchemaState({
            id: 'global',
            schemaVersion: latestSchema,
            codeVersionAtUpdate: existingState?.codeVersionAtUpdate || latestSchema,
            lastUpdateAtUtc: new Date().toISOString(),
            maintenanceMode: existingState?.maintenanceMode ?? false,
          });
          appliedCount++;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logLines.push(`FAILED: ${msg}`);
          await this.store.upsertSchemaMigration({
            ...runningRec,
            status: 'failed',
            cursorState,
            processedCount: lastProcessed,
            totalCount: lastTotal,
            finishedAtUtc: new Date().toISOString(),
            durationMs: Math.max(1, Date.now() - startedMs),
            log: [...logLines],
          });
          options.onProgress?.({
            migrationId: def.id,
            version: def.version,
            phase: 'failed',
            processedCount: lastProcessed,
            totalCount: lastTotal,
            percent: lastTotal > 0 ? Math.round((lastProcessed / lastTotal) * 100) : 0,
            message: msg,
          });
          throw err;
        }
      }

      return {
        dryRun: false,
        appliedCount,
        schemaVersion: latestSchema,
        records: await this.store.listSchemaMigrations(),
        dryRunReports: [],
      };
    } finally {
      if (shouldLock) {
        await this.store.releaseMigrationLock(this.lockId, owner);
      }
    }
  }

  async runDown(options: {
    targetVersion: string;
    executedBy: string;
    batchSize?: number;
    ownerId?: string;
    onProgress?: (ev: MigrationProgressEvent) => void;
  }): Promise<{ rolledBackCount: number; schemaVersion: string; records: SchemaMigrationRecord[] }> {
    if (!isValidSemver(options.targetVersion)) {
      throw new Error(`Invalid rollback targetVersion "${options.targetVersion}"`);
    }
    const owner = options.ownerId || `rollback-${process.pid}-${crypto.randomUUID()}`;
    const locked = await this.store.acquireMigrationLock(this.lockId, owner, 5 * 60_000);
    if (!locked) {
      const err = new Error('Another migration process currently holds the schema migration lock.') as Error & { code?: string };
      err.code = 'MIGRATION_LOCKED';
      throw err;
    }

    let rolledBackCount = 0;
    try {
      const applied = await this.store.listSchemaMigrations();
      const appliedMap = new Map(applied.map((a) => [a.id, a]));
      const toRollback = [...this.registry]
        .reverse()
        .filter((def) => {
          const rec = appliedMap.get(def.id);
          return rec && rec.status === 'completed' && compareSemver(def.version, options.targetVersion) > 0;
        });

      for (const def of toRollback) {
        const startedMs = Date.now();
        const prev = appliedMap.get(def.id)!;
        const logLines = [...prev.log, `Rolling back ${def.id} (${def.version}) towards ${options.targetVersion}`];
        let cursorState: string | undefined;
        let done = false;
        while (!done) {
          const stepRes = await def.down({
            store: this.store,
            batchSize: options.batchSize ?? def.batchSize ?? 100,
            cursorState,
          });
          cursorState = stepRes.cursorState;
          done = stepRes.done;
          logLines.push(...stepRes.log);
        }
        await this.store.upsertSchemaMigration({
          ...prev,
          status: 'rolled_back',
          cursorState: undefined,
          finishedAtUtc: new Date().toISOString(),
          durationMs: Math.max(1, Date.now() - startedMs),
          executedBy: options.executedBy,
          log: logLines,
        });
        options.onProgress?.({
          migrationId: def.id,
          version: def.version,
          phase: 'rolled_back',
          processedCount: prev.totalCount ?? 0,
          totalCount: prev.totalCount ?? 0,
          percent: 100,
          message: `Rolled back ${def.id}`,
        });
        rolledBackCount++;
      }

      const currentRecords = await this.store.listSchemaMigrations();
      let remainingSchema = BASELINE_SCHEMA_VERSION;
      const completedVers = currentRecords
        .filter((r) => r.status === 'completed')
        .map((r) => r.version)
        .sort(compareSemver);
      if (completedVers.length > 0) {
        remainingSchema = completedVers[completedVers.length - 1];
      } else {
        remainingSchema = options.targetVersion;
      }
      const prevState = await this.store.getSystemSchemaState();
      await this.store.saveSystemSchemaState({
        id: 'global',
        schemaVersion: remainingSchema,
        codeVersionAtUpdate: prevState?.codeVersionAtUpdate || remainingSchema,
        lastUpdateAtUtc: new Date().toISOString(),
        maintenanceMode: prevState?.maintenanceMode ?? false,
      });

      return {
        rolledBackCount,
        schemaVersion: remainingSchema,
        records: currentRecords,
      };
    } finally {
      await this.store.releaseMigrationLock(this.lockId, owner);
    }
  }
}

export async function evaluateStartupGate(params: {
  store: DataStore;
  runner: MigrationRunner;
  codeVersion: string;
  isProduction: boolean;
  strictGate?: boolean;
  autoBaselineInNonProd?: boolean;
}): Promise<StartupGateEvaluation> {
  const checksumCheck = await params.runner.verifyChecksums();
  if (!checksumCheck.ok) {
    return {
      status: 'refuse_start',
      codeVersion: params.codeVersion,
      dbSchemaVersion: (await params.store.getSystemSchemaState())?.schemaVersion ?? null,
      targetSchemaVersion: params.runner.getTargetSchemaVersion(),
      pendingCount: 0,
      reason: 'MIGRATION_CHECKSUM_MISMATCH',
      message: checksumCheck.mismatch || 'Applied migration checksum mismatch detected.',
    };
  }

  let statusInfo = await params.runner.getStatus();
  const targetSchemaVersion = statusInfo.targetSchemaVersion;
  const autoBaseline = params.autoBaselineInNonProd ?? !params.isProduction;

  // On clean/dev non-strict startup, bring DB cleanly up to codeVersion without blocking dev workflows.
  // In production or strict mode, never auto-run migrations; serve maintenance page instead.
  if (
    autoBaseline &&
    !params.strictGate &&
    !params.isProduction &&
    (!statusInfo.dbSchemaVersion || compareSemver(statusInfo.dbSchemaVersion, params.codeVersion) < 0)
  ) {
    await params.runner.runUp({
      executedBy: 'system:baseline-detect',
      targetVersion: params.codeVersion,
    });
    statusInfo = await params.runner.getStatus();
  }

  const dbSchemaVersion = statusInfo.dbSchemaVersion;

  if (!dbSchemaVersion) {
    return {
      status: 'maintenance',
      codeVersion: params.codeVersion,
      dbSchemaVersion: null,
      targetSchemaVersion,
      pendingCount: statusInfo.pending.length,
      reason: 'SCHEMA_NOT_INITIALIZED',
      message:
        'Database schema baseline has not been recorded yet. Server is in maintenance mode until migrations run from System Updates or CLI.',
    };
  }

  if (compareSemver(dbSchemaVersion, params.codeVersion) > 0) {
    return {
      status: 'refuse_start',
      codeVersion: params.codeVersion,
      dbSchemaVersion,
      targetSchemaVersion,
      pendingCount: statusInfo.pending.length,
      reason: 'SCHEMA_NEWER_THAN_CODE',
      message: `Database schema version (${dbSchemaVersion}) is newer than running application code version (${params.codeVersion}). Refusing to start to protect data integrity.`,
    };
  }

  const strict = Boolean(params.strictGate || params.isProduction);
  if (compareSemver(dbSchemaVersion, targetSchemaVersion) < 0 && (strict || statusInfo.pending.length > 0)) {
    return {
      status: 'maintenance',
      codeVersion: params.codeVersion,
      dbSchemaVersion,
      targetSchemaVersion,
      pendingCount: statusInfo.pending.length,
      reason: 'SCHEMA_OLDER_THAN_CODE',
      message: `Database schema (${dbSchemaVersion}) is older than expected (${targetSchemaVersion}). Serving maintenance page until SuperAdmin runs pending migrations.`,
    };
  }

  if (statusInfo.state?.maintenanceMode) {
    return {
      status: 'maintenance',
      codeVersion: params.codeVersion,
      dbSchemaVersion,
      targetSchemaVersion,
      pendingCount: statusInfo.pending.length,
      reason: 'MAINTENANCE_MODE_ENABLED',
      message: 'Maintenance mode is active while system update or restore completes.',
    };
  }

  return {
    status: 'ready',
    codeVersion: params.codeVersion,
    dbSchemaVersion,
    targetSchemaVersion,
    pendingCount: statusInfo.pending.length,
    message: `Database schema (${dbSchemaVersion}) matches application code (${params.codeVersion}).`,
  };
}
