import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { Pool, PoolClient, QueryResult } from 'pg';
import type { Pool as MysqlPool, PoolConnection as MysqlPoolConnection, RowDataPacket } from 'mysql2/promise';
import { FieldCipher, hashPassword } from '../crypto.ts';
import {
  MemoryStore,
  ensureDefaultAdminSeed,
  type Company,
  type DataStore,
  type SchemaMigrationRecord,
  type SystemSchemaState,
  type User,
} from '../store.ts';
import { createAppContext } from '../app-context.ts';
import {
  MigrationRunner,
  buildBuiltinMigrations,
  evaluateStartupGate,
} from '../modules/migrations.ts';
import {
  executeUnifiedMigrationLifecycle,
  getSqlDialect,
  performVerifyAndSwitchDatabase,
  seedSafeBaseData,
} from '../modules/db-lifecycle.ts';
import { PostgresStore } from '../postgres-store.ts';
import { MysqlStore } from '../mysql-store.ts';
import { ServerConfigStore } from '../server-config.ts';
import { createSystemRouter } from '../routes/system-router.ts';
import express from 'express';

const execFileAsync = promisify(execFile);

/**
 * Lightweight stateful PostgreSQL Pool harness supporting:
 * - DDL, _pg_schema_migrations, information_schema.tables & information_schema.columns
 * - system_schema_state, kv_collections, companies, users, worksites, employees, refresh_tokens, audit_logs
 * - pg_try_advisory_lock / pg_advisory_unlock across simulated concurrent pools
 * - BEGIN / COMMIT / ROLLBACK snapshots for transaction rollback verification
 */
interface PgMockState {
  tables: Map<string, Array<{ name: string; dataType: string; udtName?: string; nullable: boolean }>>;
  pgMigrations: Map<string, { version: string; description: string }>;
  systemSchemaState: Map<string, SystemSchemaState>;
  kvCollections: Map<string, { collection_name: string; company_id: string; doc_id: string; payload_json: unknown }>;
  companies: Map<string, Company>;
  users: Map<string, User>;
  worksites: Map<string, unknown>;
  employees: Map<string, unknown>;
  locks: Map<string, { owner_id: string }>;
  advisoryLocks: Set<string>;
}

function clonePgState(s: PgMockState): PgMockState {
  return {
    tables: new Map(Array.from(s.tables.entries()).map(([k, v]) => [k, v.map((c) => ({ ...c }))])),
    pgMigrations: new Map(Array.from(s.pgMigrations.entries()).map(([k, v]) => [k, { ...v }])),
    systemSchemaState: new Map(Array.from(s.systemSchemaState.entries()).map(([k, v]) => [k, structuredClone(v)])),
    kvCollections: new Map(Array.from(s.kvCollections.entries()).map(([k, v]) => [k, structuredClone(v)])),
    companies: new Map(Array.from(s.companies.entries()).map(([k, v]) => [k, structuredClone(v)])),
    users: new Map(Array.from(s.users.entries()).map(([k, v]) => [k, structuredClone(v)])),
    worksites: new Map(Array.from(s.worksites.entries()).map(([k, v]) => [k, structuredClone(v)])),
    employees: new Map(Array.from(s.employees.entries()).map(([k, v]) => [k, structuredClone(v)])),
    locks: new Map(Array.from(s.locks.entries()).map(([k, v]) => [k, { ...v }])),
    advisoryLocks: new Set(s.advisoryLocks),
  };
}

function createEmptyPgState(): PgMockState {
  return {
    tables: new Map(),
    pgMigrations: new Map(),
    systemSchemaState: new Map(),
    kvCollections: new Map(),
    companies: new Map(),
    users: new Map(),
    worksites: new Map(),
    employees: new Map(),
    locks: new Map(),
    advisoryLocks: new Set(),
  };
}

function createPgPoolHarness(shared: { state: PgMockState; failConnect?: boolean }) {
  const executeQuery = async (
    sqlRaw: string,
    values: unknown[] = [],
    txRef?: { active: boolean; snapshot: PgMockState | null },
    sessionLocks?: Set<string>,
  ): Promise<QueryResult<Record<string, unknown>>> => {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    const st = shared.state;

    if (shared.failConnect) {
      throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
    }

    if (sql === 'BEGIN') {
      if (txRef && !txRef.active) {
        txRef.active = true;
        txRef.snapshot = clonePgState(st);
      }
      return { rows: [], rowCount: 0, command: 'BEGIN', oid: 0, fields: [] };
    }
    if (sql === 'COMMIT') {
      if (txRef) {
        txRef.active = false;
        txRef.snapshot = null;
      }
      return { rows: [], rowCount: 0, command: 'COMMIT', oid: 0, fields: [] };
    }
    if (sql === 'ROLLBACK') {
      if (txRef?.active && txRef.snapshot) {
        // Restore database state but preserve active advisory lock state held outside transaction
        const heldAdvisory = new Set(st.advisoryLocks);
        shared.state = txRef.snapshot;
        shared.state.advisoryLocks = heldAdvisory;
        txRef.active = false;
        txRef.snapshot = null;
      }
      return { rows: [], rowCount: 0, command: 'ROLLBACK', oid: 0, fields: [] };
    }

    if (sql.includes('SELECT version() AS ver')) {
      return {
        rows: [{ ver: 'PostgreSQL 16.4 (MockPool)', sch: 'public' }],
        rowCount: 1,
        command: 'SELECT',
        oid: 0,
        fields: [],
      };
    }
    if (sql === 'SELECT 1') {
      return { rows: [{ '?column?': 1 }], rowCount: 1, command: 'SELECT', oid: 0, fields: [] };
    }

    // Advisory lock / unlock
    if (sql.includes('pg_try_advisory_lock')) {
      const key = `${values[0]}:${values[1]}`;
      if (st.advisoryLocks.has(key)) {
        return { rows: [{ locked: false }], rowCount: 1, command: 'SELECT', oid: 0, fields: [] };
      }
      st.advisoryLocks.add(key);
      sessionLocks?.add(key);
      return { rows: [{ locked: true }], rowCount: 1, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('pg_advisory_unlock')) {
      const key = `${values[0]}:${values[1]}`;
      st.advisoryLocks.delete(key);
      sessionLocks?.delete(key);
      return { rows: [{ unlocked: true }], rowCount: 1, command: 'SELECT', oid: 0, fields: [] };
    }

    // information_schema inspection
    if (sql.includes('FROM information_schema.tables')) {
      const rows = Array.from(st.tables.keys()).map((t) => ({ table_name: t }));
      return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM information_schema.columns')) {
      const rows: Array<Record<string, unknown>> = [];
      for (const [tbl, cols] of st.tables.entries()) {
        for (const c of cols) {
          rows.push({
            table_name: tbl,
            column_name: c.name,
            data_type: c.dataType,
            udt_name: c.udtName ?? c.dataType,
            is_nullable: c.nullable ? 'YES' : 'NO',
          });
        }
      }
      return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    }

    // CREATE TABLE IF NOT EXISTS ...
    const createTblMatch = sql.match(/^CREATE TABLE IF NOT EXISTS\s+"?([a-zA-Z0-9_]+)"?\s*\(([\s\S]+)\)$/i);
    if (createTblMatch) {
      const tbl = createTblMatch[1].toLowerCase();
      if (!st.tables.has(tbl)) {
        const colsSection = createTblMatch[2];
        const parsedCols: Array<{ name: string; dataType: string; udtName?: string; nullable: boolean }> = [];
        for (const rawPart of colsSection.split(',')) {
          const part = rawPart.trim();
          if (!part || /^(PRIMARY KEY|UNIQUE|CONSTRAINT|FOREIGN KEY)/i.test(part)) continue;
          const m = part.match(/^"?([a-zA-Z0-9_]+)"?\s+([A-Za-z0-9_()]+)/);
          if (!m) continue;
          const colName = m[1].toLowerCase();
          const rawType = m[2].toUpperCase();
          const dataType = rawType.startsWith('JSONB')
            ? 'jsonb'
            : rawType.startsWith('TIMESTAMPTZ')
              ? 'timestamp with time zone'
              : rawType.startsWith('BOOLEAN')
                ? 'boolean'
                : rawType.startsWith('BIGINT')
                  ? 'bigint'
                  : rawType.startsWith('DOUBLE') || rawType.startsWith('REAL')
                    ? 'double precision'
                    : rawType.startsWith('NUMERIC') || rawType.startsWith('DECIMAL')
                      ? 'numeric'
                      : rawType.startsWith('INT') || rawType.startsWith('SMALLINT')
                        ? 'integer'
                        : 'character varying';
          parsedCols.push({
            name: colName,
            dataType,
            udtName: rawType.toLowerCase(),
            nullable: !/NOT NULL/i.test(part),
          });
        }
        st.tables.set(tbl, parsedCols);
      }
      return { rows: [], rowCount: 0, command: 'CREATE', oid: 0, fields: [] };
    }

    if (/^CREATE INDEX IF NOT EXISTS/i.test(sql) || /^ALTER TABLE/i.test(sql)) {
      return { rows: [], rowCount: 0, command: 'DDL', oid: 0, fields: [] };
    }

    // _pg_schema_migrations
    if (sql.startsWith('SELECT version FROM _pg_schema_migrations')) {
      const rows = Array.from(st.pgMigrations.values()).map((r) => ({ version: r.version }));
      return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.startsWith('INSERT INTO _pg_schema_migrations')) {
      const ver = String(values[0]);
      if (!st.pgMigrations.has(ver)) {
        st.pgMigrations.set(ver, { version: ver, description: String(values[1] ?? '') });
      }
      return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] };
    }

    // system_schema_state
    if (sql.includes('FROM system_schema_state WHERE id = $1') || sql.includes('FROM "system_schema_state" WHERE id = $1')) {
      const rec = st.systemSchemaState.get(String(values[0]));
      return {
        rows: rec ? [{ id: rec.id, payload_json: structuredClone(rec) }] : [],
        rowCount: rec ? 1 : 0,
        command: 'SELECT',
        oid: 0,
        fields: [],
      };
    }
    if (sql.startsWith('INSERT INTO system_schema_state')) {
      const parsed = JSON.parse(String(values[1])) as SystemSchemaState;
      st.systemSchemaState.set(String(values[0]), parsed);
      return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] };
    }

    // kv_collections
    if (sql.includes('SELECT COUNT(*)::int AS cnt FROM "kv_collections" WHERE collection_name = $1')) {
      const col = String(values[0]);
      let cnt = 0;
      for (const row of st.kvCollections.values()) {
        if (row.collection_name === col) cnt += 1;
      }
      return { rows: [{ cnt }], rowCount: 1, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM kv_collections WHERE collection_name = $1 AND company_id = $2 AND doc_id = $3')) {
      const key = `${values[0]}|${values[1]}|${values[2]}`;
      const row = st.kvCollections.get(key);
      return { rows: row ? [{ payload_json: structuredClone(row.payload_json) }] : [], rowCount: row ? 1 : 0, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM kv_collections WHERE collection_name = $1 AND company_id = $2')) {
      const rows = Array.from(st.kvCollections.values())
        .filter((r) => r.collection_name === String(values[0]) && r.company_id === String(values[1]))
        .map((r) => ({ payload_json: structuredClone(r.payload_json) }));
      return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM kv_collections WHERE collection_name = $1')) {
      const rows = Array.from(st.kvCollections.values())
        .filter((r) => r.collection_name === String(values[0]))
        .map((r) => ({ payload_json: structuredClone(r.payload_json) }));
      return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.startsWith('INSERT INTO kv_collections')) {
      const col = String(values[0]);
      const cid = String(values[1]);
      const docId = String(values[2]);
      const payload = JSON.parse(String(values[3]));
      st.kvCollections.set(`${col}|${cid}|${docId}`, {
        collection_name: col,
        company_id: cid,
        doc_id: docId,
        payload_json: payload,
      });
      return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] };
    }
    if (sql.startsWith('DELETE FROM kv_collections')) {
      const key = `${values[0]}|${values[1]}|${values[2]}`;
      const deleted = st.kvCollections.delete(key);
      return { rows: [], rowCount: deleted ? 1 : 0, command: 'DELETE', oid: 0, fields: [] };
    }

    // migration_locks
    if (sql.startsWith('INSERT INTO migration_locks')) {
      st.locks.set(String(values[0]), { owner_id: String(values[1]) });
      return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] };
    }
    if (sql.startsWith('DELETE FROM migration_locks')) {
      const existing = st.locks.get(String(values[0]));
      if (existing && existing.owner_id === String(values[1])) {
        st.locks.delete(String(values[0]));
      }
      return { rows: [], rowCount: 1, command: 'DELETE', oid: 0, fields: [] };
    }

    // companies
    if (sql.startsWith('INSERT INTO companies')) {
      const payload = JSON.parse(String(values[5])) as Company;
      st.companies.set(payload.id, payload);
      return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM companies WHERE id = $1')) {
      const c = st.companies.get(String(values[0]));
      return { rows: c ? [{ payload_json: structuredClone(c) }] : [], rowCount: c ? 1 : 0, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM companies WHERE LOWER(slug) = $1')) {
      const slug = String(values[0]).toLowerCase();
      const c = Array.from(st.companies.values()).find((x) => x.slug.toLowerCase() === slug);
      return { rows: c ? [{ payload_json: structuredClone(c) }] : [], rowCount: c ? 1 : 0, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM companies WHERE UPPER(code) = $1')) {
      const code = String(values[0]).toUpperCase();
      const c = Array.from(st.companies.values()).find((x) => (x.code || '').toUpperCase() === code);
      return { rows: c ? [{ payload_json: structuredClone(c) }] : [], rowCount: c ? 1 : 0, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM companies')) {
      const rows = Array.from(st.companies.values()).map((c) => ({ payload_json: structuredClone(c) }));
      return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    }

    // users
    if (sql.startsWith('SELECT COUNT(*)::text AS cnt FROM users')) {
      return { rows: [{ cnt: String(st.users.size) }], rowCount: 1, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.startsWith('INSERT INTO users')) {
      const payload = JSON.parse(String(values[7])) as User;
      st.users.set(payload.id, payload);
      return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM users WHERE id = $1')) {
      const u = st.users.get(String(values[0]));
      return { rows: u ? [{ payload_json: structuredClone(u) }] : [], rowCount: u ? 1 : 0, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM users WHERE LOWER(email) = $1')) {
      const em = String(values[0]).toLowerCase();
      const u = Array.from(st.users.values()).find((x) => x.email.toLowerCase() === em);
      return { rows: u ? [{ payload_json: structuredClone(u) }] : [], rowCount: u ? 1 : 0, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM users WHERE company_id = $1 AND (LOWER(email) = $2 OR UPPER(employee_code) = $3)')) {
      const cid = String(values[0]);
      const em = String(values[1]).toLowerCase();
      const code = String(values[2]).toUpperCase();
      const u = Array.from(st.users.values()).find(
        (x) => x.companyId === cid && (x.email.toLowerCase() === em || (x.employeeCode || '').toUpperCase() === code),
      );
      return { rows: u ? [{ payload_json: structuredClone(u) }] : [], rowCount: u ? 1 : 0, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM users WHERE company_id = $1')) {
      const cid = String(values[0]);
      const rows = Array.from(st.users.values())
        .filter((u) => u.companyId === cid)
        .map((u) => ({ payload_json: structuredClone(u) }));
      return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM users')) {
      const rows = Array.from(st.users.values()).map((u) => ({ payload_json: structuredClone(u) }));
      return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    }

    // Generic SELECT COUNT(*) FROM <table>
    const cntMatch = sql.match(/^SELECT COUNT\(\*\)(?:::text|::int)?\s+AS\s+cnt\s+FROM\s+([a-zA-Z0-9_]+)/i);
    if (cntMatch) {
      return { rows: [{ cnt: 0 }], rowCount: 1, command: 'SELECT', oid: 0, fields: [] };
    }

    // Audit / refresh_tokens / worksites / employees inserts for copy/smoke paths
    if (sql.startsWith('INSERT INTO worksites')) {
      const payload = JSON.parse(String(values[5]));
      st.worksites.set(String(values[0]), payload);
      return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] };
    }
    if (sql.startsWith('INSERT INTO employees')) {
      const payload = JSON.parse(String(values[10]));
      st.employees.set(String(values[0]), payload);
      return { rows: [], rowCount: 1, command: 'INSERT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM worksites')) {
      return { rows: Array.from(st.worksites.values()).map((p) => ({ payload_json: p })), rowCount: st.worksites.size, command: 'SELECT', oid: 0, fields: [] };
    }
    if (sql.includes('FROM employees')) {
      return { rows: Array.from(st.employees.values()).map((p) => ({ payload_json: p })), rowCount: st.employees.size, command: 'SELECT', oid: 0, fields: [] };
    }

    return { rows: [], rowCount: 0, command: 'OK', oid: 0, fields: [] };
  };

  const makeClient = (): PoolClient => {
    const txRef = { active: false, snapshot: null as PgMockState | null };
    const sessionLocks = new Set<string>();
    return {
      query: (sql: string, vals?: unknown[]) => executeQuery(sql, vals, txRef, sessionLocks),
      release: () => {
        for (const k of sessionLocks) {
          shared.state.advisoryLocks.delete(k);
        }
        sessionLocks.clear();
      },
    } as unknown as PoolClient;
  };

  return {
    query: (sql: string, vals?: unknown[]) => executeQuery(sql, vals),
    connect: async () => {
      if (shared.failConnect) {
        throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
      }
      return makeClient();
    },
    end: async () => undefined,
  } as unknown as Pool;
}

/**
 * Lightweight stateful MySQL Pool harness supporting:
 * - SELECT 1, ensureSchema DDL, information_schema inspection
 * - GET_LOCK / RELEASE_LOCK session locks
 * - schema_migrations, schema_state (with baseline columns), companies, users
 * - beginTransaction / commit / rollback
 */
interface MysqlMockState {
  tables: Map<string, Array<{ name: string; dataType: string; columnType: string; nullable: boolean }>>;
  schemaMigrations: Map<string, Record<string, unknown>>;
  schemaState: Map<string, Record<string, unknown>>;
  companies: Map<string, Company>;
  users: Map<string, User>;
  locks: Map<string, { owner_id: string }>;
  namedLocks: Set<string>;
}

function createEmptyMysqlState(): MysqlMockState {
  return {
    tables: new Map(),
    schemaMigrations: new Map(),
    schemaState: new Map(),
    companies: new Map(),
    users: new Map(),
    locks: new Map(),
    namedLocks: new Set(),
  };
}

function cloneMysqlState(s: MysqlMockState): MysqlMockState {
  return {
    tables: new Map(Array.from(s.tables.entries()).map(([k, v]) => [k, v.map((c) => ({ ...c }))])),
    schemaMigrations: new Map(Array.from(s.schemaMigrations.entries()).map(([k, v]) => [k, structuredClone(v)])),
    schemaState: new Map(Array.from(s.schemaState.entries()).map(([k, v]) => [k, structuredClone(v)])),
    companies: new Map(Array.from(s.companies.entries()).map(([k, v]) => [k, structuredClone(v)])),
    users: new Map(Array.from(s.users.entries()).map(([k, v]) => [k, structuredClone(v)])),
    locks: new Map(Array.from(s.locks.entries()).map(([k, v]) => [k, { ...v }])),
    namedLocks: new Set(s.namedLocks),
  };
}

function createMysqlPoolHarness(shared: { state: MysqlMockState; failConnect?: boolean }) {
  const execSql = async (
    sqlRaw: string,
    values: unknown[] = [],
    sessionLocks?: Set<string>,
  ): Promise<[RowDataPacket[], unknown[]]> => {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    const st = shared.state;
    if (shared.failConnect) {
      throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED' });
    }
    if (sql === 'SELECT 1') {
      return [[{ '1': 1 } as RowDataPacket], []];
    }
    if (sql.includes('GET_LOCK')) {
      const lockKey = String(values[0]);
      if (st.namedLocks.has(lockKey)) {
        return [[{ locked: 0 } as RowDataPacket], []];
      }
      st.namedLocks.add(lockKey);
      sessionLocks?.add(lockKey);
      return [[{ locked: 1 } as RowDataPacket], []];
    }
    if (sql.includes('RELEASE_LOCK')) {
      const lockKey = String(values[0]);
      st.namedLocks.delete(lockKey);
      sessionLocks?.delete(lockKey);
      return [[{ released: 1 } as RowDataPacket], []];
    }
    if (sql.includes('FROM information_schema.tables')) {
      return [
        Array.from(st.tables.keys()).map((t) => ({ table_name: t }) as unknown as RowDataPacket),
        [],
      ];
    }
    if (sql.includes('FROM information_schema.columns')) {
      const rows: RowDataPacket[] = [];
      for (const [tbl, cols] of st.tables.entries()) {
        for (const c of cols) {
          rows.push({
            table_name: tbl,
            column_name: c.name,
            data_type: c.dataType,
            column_type: c.columnType,
            is_nullable: c.nullable ? 'YES' : 'NO',
          } as unknown as RowDataPacket);
        }
      }
      return [rows, []];
    }

    const createTblMatch = sql.match(/^CREATE TABLE IF NOT EXISTS\s+`?([a-zA-Z0-9_]+)`?\s*\(([\s\S]+)\)/i);
    if (createTblMatch) {
      const tbl = createTblMatch[1].toLowerCase();
      if (!st.tables.has(tbl)) {
        const parsedCols: Array<{ name: string; dataType: string; columnType: string; nullable: boolean }> = [];
        for (const rawPart of createTblMatch[2].split(',')) {
          const part = rawPart.trim();
          if (!part || /^(PRIMARY KEY|UNIQUE|KEY|INDEX|CONSTRAINT)/i.test(part)) continue;
          const m = part.match(/^`?([a-zA-Z0-9_]+)`?\s+([A-Za-z0-9_()]+)/);
          if (!m) continue;
          const rawType = m[2].toLowerCase();
          parsedCols.push({
            name: m[1].toLowerCase(),
            dataType: rawType.startsWith('varchar') ? 'varchar' : rawType.startsWith('tinyint') ? 'tinyint' : rawType,
            columnType: rawType,
            nullable: !/NOT NULL/i.test(part),
          });
        }
        st.tables.set(tbl, parsedCols);
      }
      return [[], []];
    }

    if (/^ALTER TABLE/i.test(sql) || /^CREATE INDEX/i.test(sql)) {
      return [[], []];
    }

    if (sql.includes('SELECT COUNT(*) AS cnt FROM `schema_migrations` WHERE status = ?')) {
      const cnt = Array.from(st.schemaMigrations.values()).filter((r) => r.status === values[0]).length;
      return [[{ cnt } as unknown as RowDataPacket], []];
    }
    if (sql.startsWith('SELECT * FROM schema_migrations')) {
      const rows = Array.from(st.schemaMigrations.values()).sort((a, b) =>
        String(a.id).localeCompare(String(b.id)),
      ) as RowDataPacket[];
      return [rows, []];
    }
    if (sql.startsWith('INSERT INTO schema_migrations')) {
      st.schemaMigrations.set(String(values[0]), {
        id: values[0],
        version: values[1],
        name: values[2],
        checksum: values[3],
        status: values[4],
        started_at_utc: values[5],
        finished_at_utc: values[6],
        duration_ms: values[7],
        executed_by: values[8],
        log_json: values[9],
        cursor_state: values[10],
        processed_count: values[11],
        total_count: values[12],
      });
      return [[], []];
    }

    if (sql.includes('FROM `schema_state` WHERE id = ?') || sql.includes('FROM schema_state WHERE id = ?')) {
      const rec = st.schemaState.get(String(values[0]));
      return [rec ? [structuredClone(rec) as RowDataPacket] : [], []];
    }
    if (sql.startsWith('INSERT INTO schema_state')) {
      st.schemaState.set(String(values[0]), {
        id: values[0],
        schema_version: values[1],
        code_version_at_update: values[2],
        last_update_at_utc: values[3],
        maintenance_mode: values[4],
        maintenance_reason: values[5],
        active_release_id: values[6],
        baseline_version: values[7],
        baseline_checksum: values[8],
        baseline_recorded_at_utc: values[9],
      });
      return [[], []];
    }
    if (sql.startsWith('INSERT INTO schema_locks')) {
      st.locks.set(String(values[0]), { owner_id: String(values[1]) });
      return [[], []];
    }
    if (sql.startsWith('DELETE FROM schema_locks')) {
      st.locks.delete(String(values[0]));
      return [[], []];
    }

    if (sql.includes('SELECT COUNT(*) AS cnt FROM users')) {
      return [[{ cnt: st.users.size } as unknown as RowDataPacket], []];
    }
    if (sql.includes('SELECT * FROM companies')) {
      const rows = Array.from(st.companies.values()).map((c) => ({
        id: c.id,
        name: c.name,
        slug: c.slug,
        code: c.code ?? null,
        logo_data_url: c.logoDataUrl ?? null,
        profile_json: JSON.stringify({
          nameAr: c.nameAr,
          appName: c.appName,
          workSiteLabel: c.workSiteLabel,
          isDemo: Boolean(c.isDemo),
        }),
        default_timezone: c.defaultTimezone,
        default_language: c.defaultLanguage,
        weekend_days_json: JSON.stringify(c.weekendDays),
        retention_days: c.retentionDays,
        enabled_modules_json: JSON.stringify(c.enabledModules),
        departments_json: JSON.stringify(c.departments),
        default_shift_json: JSON.stringify(c.defaultShift),
        sign_in_policy_json: JSON.stringify(c.signInPolicy),
        email_settings_json: JSON.stringify(c.emailSettings),
        created_at_utc: c.createdAtUtc,
        updated_at_utc: c.updatedAtUtc,
      })) as unknown as RowDataPacket[];
      return [rows, []];
    }
    if (sql.startsWith('INSERT INTO companies')) {
      const id = String(values[0]);
      const prof = JSON.parse(String(values[5] || '{}')) as Record<string, unknown>;
      st.companies.set(id, {
        id,
        name: String(values[1]),
        slug: String(values[2]),
        code: values[3] ? String(values[3]) : undefined,
        logoDataUrl: values[4] ? String(values[4]) : undefined,
        nameAr: typeof prof.nameAr === 'string' ? prof.nameAr : undefined,
        appName: typeof prof.appName === 'string' ? prof.appName : 'Smart Attendance',
        workSiteLabel: typeof prof.workSiteLabel === 'string' ? prof.workSiteLabel : 'Project',
        isDemo: Boolean(prof.isDemo),
        defaultTimezone: String(values[6]),
        defaultLanguage: (values[7] as 'en' | 'ar') || 'en',
        weekendDays: JSON.parse(String(values[8])),
        retentionDays: Number(values[9]),
        enabledModules: JSON.parse(String(values[10])),
        departments: JSON.parse(String(values[11])),
        defaultShift: JSON.parse(String(values[12])),
        signInPolicy: JSON.parse(String(values[13])),
        emailSettings: JSON.parse(String(values[14])),
        createdAtUtc: String(values[15]),
        updatedAtUtc: String(values[16]),
      });
      return [[], []];
    }
    if (sql.includes('FROM users')) {
      const all = Array.from(st.users.values());
      let filtered = all;
      if (sql.includes('WHERE id = ?')) {
        filtered = all.filter((u) => u.id === String(values[0]));
      } else if (sql.includes('WHERE LOWER(email) = ?')) {
        filtered = all.filter((u) => u.email.toLowerCase() === String(values[0]).toLowerCase());
      } else if (sql.includes('WHERE company_id = ? AND UPPER(employee_code) = ?')) {
        filtered = all.filter((u) => u.companyId === String(values[0]) && (u.employeeCode || '').toUpperCase() === String(values[1]).toUpperCase());
      } else if (sql.includes('WHERE company_id = ?')) {
        filtered = all.filter((u) => u.companyId === String(values[0]));
      }
      const rows = filtered.map((u) => ({
        id: u.id,
        company_id: u.companyId,
        employee_code: u.employeeCode ?? null,
        email: u.email,
        full_name: u.fullName,
        role: u.role,
        password_hash: u.passwordHash,
        active: u.active ? 1 : 0,
        theme_preference: u.themePreference ?? 'system',
        language_preference: u.languagePreference ?? 'en',
        created_at_utc: u.createdAtUtc,
      })) as unknown as RowDataPacket[];
      return [rows, []];
    }
    if (sql.startsWith('INSERT INTO users')) {
      const id = String(values[0]);
      st.users.set(id, {
        id,
        companyId: String(values[1]),
        email: String(values[2]),
        employeeCode: values[3] ? String(values[3]) : undefined,
        fullName: String(values[4]),
        passwordHash: String(values[5]),
        role: values[6] as User['role'],
        active: Boolean(values[7]),
        themePreference: (values[8] as User['themePreference']) || 'system',
        createdAtUtc: String(values[9]),
      });
      return [[], []];
    }

    return [[], []];
  };

  return {
    query: (sql: string, values?: unknown[]) => execSql(sql, values),
    getConnection: async () => {
      if (shared.failConnect) {
        throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED' });
      }
      let snapshot: MysqlMockState | null = null;
      const sessionLocks = new Set<string>();
      const conn = {
        query: (sql: string, values?: unknown[]) => execSql(sql, values, sessionLocks),
        beginTransaction: async () => {
          snapshot = cloneMysqlState(shared.state);
        },
        commit: async () => {
          snapshot = null;
        },
        rollback: async () => {
          if (snapshot) {
            const heldLocks = new Set(shared.state.namedLocks);
            shared.state = snapshot;
            shared.state.namedLocks = heldLocks;
            snapshot = null;
          }
        },
        release: () => {
          for (const k of sessionLocks) {
            shared.state.namedLocks.delete(k);
          }
          sessionLocks.clear();
        },
      };
      return conn as unknown as MysqlPoolConnection;
    },
    end: async () => undefined,
  } as unknown as MysqlPool;
}

function makeTestTempEnv(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const cipher = new FieldCipher(crypto.randomBytes(32), crypto.randomBytes(32));
  const configPath = path.join(dir, '.smart-attendance.config.enc.json');
  const serverCfg = new ServerConfigStore(configPath, cipher);
  return {
    dir,
    cipher,
    configPath,
    serverCfg,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

// =========================================================================
// 1. SQL Dialect Helpers
// =========================================================================
test('D5d: SQL dialect helpers handle quoting, placeholders, identity, boolean, timestamp, and lock SQL for Postgres & MySQL', () => {
  const pg = getSqlDialect('postgres');
  const my = getSqlDialect('mysql');

  assert.equal(pg.quoteIdent('users'), '"users"');
  assert.equal(my.quoteIdent('users'), '`users`');
  assert.equal(pg.placeholder(1), '$1');
  assert.equal(my.placeholder(1), '?');
  assert.match(pg.autoIncrementSql, /IDENTITY/i);
  assert.match(my.autoIncrementSql, /AUTO_INCREMENT/i);
  assert.equal(pg.booleanType, 'BOOLEAN');
  assert.equal(my.booleanType, 'TINYINT(1)');
  assert.equal(pg.timestampType, 'TIMESTAMPTZ');
  assert.equal(my.timestampType, 'DATETIME(3)');
  assert.equal(pg.jsonType, 'JSONB');
  assert.equal(my.jsonType, 'JSON');
  assert.match(pg.advisoryLockSql, /pg_try_advisory_lock/);
  assert.match(pg.advisoryUnlockSql, /pg_advisory_unlock/);
  assert.match(my.advisoryLockSql, /GET_LOCK/);
  assert.match(my.advisoryUnlockSql, /RELEASE_LOCK/);
});

// =========================================================================
// 2. Case (a) Empty Database Switch (PostgreSQL + Safe Seed + Baseline)
// =========================================================================
test('D5d: Verify & switch on empty Postgres database runs migrations, records baseline, seeds SuperAdmin via safe seed rules, and clears maintenance', async (t) => {
  const env = makeTestTempEnv('d5d-empty-pg-');
  t.after(env.cleanup);

  const sourceStore = new MemoryStore();
  // Create empty source store without hardcoded DEMO/TDC defaults to test safe bootstrap seeding
  const storeRef: { current: DataStore } = { current: sourceStore };
  const ctx = createAppContext(() => storeRef.current, env.cipher, { serverConfig: env.serverCfg });

  const pgShared = { state: createEmptyPgState() };
  const pool = createPgPoolHarness(pgShared);

  // Reject default demo password under safe seed rules
  await assert.rejects(
    () =>
      performVerifyAndSwitchDatabase({
        targetAdapter: 'postgres',
        body: {
          adapter: 'postgres',
          postgresHost: 'db.example.com',
          postgresDatabase: 'cloud_empty',
          copySourceData: false,
          bootstrapAdmin: {
            email: 'admin@cloud.local',
            fullName: 'Cloud Admin',
            password: 'DemoAdmin@123',
          },
        },
        actor: { userId: 'u-0', sessionId: 'sess-0', email: 'super@cloud.local', role: 'SuperAdmin', activeCompanyId: 'comp-0' },
        storeRef,
        ctx,
        serverCfg: env.serverCfg,
        connectCandidateStore: () =>
          PostgresStore.connect(
            { host: 'db.example.com', database: 'cloud_empty', poolOverride: pool, migrationPoolOverride: pool },
            { skipAutoSchema: true },
          ),
        onPersistConfig: () => env.serverCfg.saveDatabaseConfig({ adapter: 'postgres', setActiveAdapter: true, postgresHost: 'db.example.com', postgresDatabase: 'cloud_empty' }),
        invalidateGateCache: () => undefined,
      }),
    /unsafe default password/i,
  );

  // Switch succeeds with a strong safe bootstrap password and empty target DB
  pgShared.state = createEmptyPgState();
  const res = await performVerifyAndSwitchDatabase({
    targetAdapter: 'postgres',
    body: {
      adapter: 'postgres',
      postgresHost: 'db.example.com',
      postgresDatabase: 'cloud_empty',
      copySourceData: false,
      bootstrapAdmin: {
        email: 'root@enterprise.example',
        fullName: 'Enterprise SuperAdmin',
        password: 'Strong#Cloud$Pass2026!',
        companyName: 'Enterprise Cloud Co',
        companyCode: 'ECC',
      },
    },
    actor: { userId: 'u-0', sessionId: 'sess-0', email: 'root@enterprise.example', role: 'SuperAdmin', activeCompanyId: 'comp-0' },
    storeRef,
    ctx,
    serverCfg: env.serverCfg,
    connectCandidateStore: () =>
      PostgresStore.connect(
        { host: 'db.example.com', database: 'cloud_empty', poolOverride: pool, migrationPoolOverride: pool },
        { skipAutoSchema: true },
      ),
    onPersistConfig: () => env.serverCfg.saveDatabaseConfig({ adapter: 'postgres', setActiveAdapter: true, postgresHost: 'db.example.com', postgresDatabase: 'cloud_empty' }),
    invalidateGateCache: () => undefined,
  });

  assert.equal(res.adapter, 'postgres');
  assert.equal(res.verification.caseKind, 'empty');
  assert.ok(res.verification.baseline?.version);
  assert.ok(res.verification.baseline?.checksum);
  assert.ok(res.verification.baseline?.recordedAtUtc);
  assert.equal(storeRef.current.adapterName, 'postgres');
  assert.equal(pgShared.state.advisoryLocks.size, 0);

  // Baseline, migrations, company, roles, and SuperAdmin are recorded in PostgreSQL state
  const migs = await storeRef.current.listSchemaMigrations();
  assert.ok(migs.some((m) => m.id === '0001_baseline_1_0_0' && m.status === 'completed'));
  const schemaState = await storeRef.current.getSystemSchemaState();
  assert.equal(schemaState?.maintenanceMode, false);
  assert.ok(schemaState?.baselineVersion);
  assert.ok(schemaState?.baselineChecksum);

  const companies = await storeRef.current.listCompanies();
  assert.ok(companies.some((c) => c.code === 'ECC'));
  const roles = await storeRef.current.listCompanyRoles(companies[0].id);
  assert.ok(roles.length > 0);
  const superAdmin = await storeRef.current.findUserByEmail('root@enterprise.example');
  assert.equal(superAdmin?.role, 'SuperAdmin');

  // Maintenance gate immediately returns ready
  const gate = await evaluateStartupGate({
    store: storeRef.current,
    runner: new MigrationRunner(storeRef.current, buildBuiltinMigrations()),
    codeVersion: ctx.updates.getActiveCodeVersion(),
    isProduction: true,
    strictGate: true,
    autoBaselineInNonProd: false,
  });
  assert.equal(gate.status, 'ready');
});

// =========================================================================
// 3. MySQL Empty DB Switch + Case (b) Existing Baselined DB Switch
// =========================================================================
test('D5d: MySQL empty DB switch and Case (b) baselined DB switch applying only pending migrations', async (t) => {
  const env = makeTestTempEnv('d5d-mysql-baselined-');
  t.after(env.cleanup);

  const sourceStore = new MemoryStore();
  await ensureDefaultAdminSeed(sourceStore, env.cipher);
  const storeRef: { current: DataStore } = { current: sourceStore };
  const ctx = createAppContext(() => storeRef.current, env.cipher, { serverConfig: env.serverCfg });

  const mysqlShared = { state: createEmptyMysqlState() };
  const mysqlPool = createMysqlPoolHarness(mysqlShared);

  // Switch onto empty MySQL database
  const res = await performVerifyAndSwitchDatabase({
    targetAdapter: 'mysql',
    body: {
      adapter: 'mysql',
      mysqlHost: 'mysql.example.com',
      mysqlDatabase: 'cloud_mysql',
      mysqlUser: 'admin',
      mysqlPassword: 'StrongPassword#1',
      allowDefaultSeed: true,
    },
    actor: { userId: 'u-0', sessionId: 'sess-0', email: 'admin@smart-attendance.local', role: 'SuperAdmin', activeCompanyId: 'comp-0' },
    storeRef,
    ctx,
    serverCfg: env.serverCfg,
    connectCandidateStore: () =>
      MysqlStore.connect(
        { host: 'mysql.example.com', port: 3306, database: 'cloud_mysql', user: 'admin', password: 'StrongPassword#1', poolOverride: mysqlPool },
        { skipAutoSchema: true },
      ),
    onPersistConfig: () => env.serverCfg.saveDatabaseConfig({ adapter: 'mysql', setActiveAdapter: true, mysqlHost: 'mysql.example.com', mysqlDatabase: 'cloud_mysql', mysqlUser: 'admin' }),
    invalidateGateCache: () => undefined,
  });

  assert.equal(res.adapter, 'mysql');
  assert.equal(res.verification.caseKind, 'empty');
  assert.equal(mysqlShared.state.namedLocks.size, 0);
  const myState = await storeRef.current.getSystemSchemaState();
  assert.ok(myState?.baselineVersion);
  assert.ok(myState?.baselineChecksum);
  assert.equal(myState?.maintenanceMode, false);

  // Verify MySQL GET_LOCK contention blocks a concurrent second connection
  const myStore = storeRef.current as unknown as MysqlStore;
  const held = await myStore.acquireMigrationLock('schema_migrations_lock', 'inst-a', 60_000);
  assert.equal(held, true);
  const contested = await myStore.acquireMigrationLock('schema_migrations_lock', 'inst-b', 60_000);
  assert.equal(contested, false);
  await myStore.releaseMigrationLock('schema_migrations_lock', 'inst-a');
  assert.equal(mysqlShared.state.namedLocks.size, 0);

  // Now test Case (b): an existing baselined DB with a pending migration
  const targetMem = new MemoryStore();
  await ensureDefaultAdminSeed(targetMem, env.cipher);
  // Pre-record baseline at 0.9.0 / outdated state before builtin 1.0.0 migration
  await targetMem.saveSystemSchemaState({
    id: 'global',
    schemaVersion: '0.9.0',
    codeVersionAtUpdate: '0.9.0',
    lastUpdateAtUtc: new Date().toISOString(),
    maintenanceMode: true,
    baselineVersion: '0.9.0',
    baselineChecksum: 'old-baseline',
  });
  const memInspected = await targetMem.countCollections();
  assert.ok((memInspected.users ?? 0) > 0);

  const sourceMem2 = new MemoryStore();
  await ensureDefaultAdminSeed(sourceMem2, env.cipher);
  const ref2: { current: DataStore } = { current: sourceMem2 };
  const ctx2 = createAppContext(() => ref2.current, env.cipher, { serverConfig: env.serverCfg });
  const baselinedSwitch = await performVerifyAndSwitchDatabase({
    targetAdapter: 'memory',
    body: { adapter: 'memory', allowDefaultSeed: true },
    actor: { userId: 'u-0', sessionId: 'sess-0', email: 'admin@smart-attendance.local', role: 'SuperAdmin', activeCompanyId: 'comp-0' },
    storeRef: ref2,
    ctx: ctx2,
    serverCfg: env.serverCfg,
    connectCandidateStore: async () => targetMem,
    onPersistConfig: () => undefined,
    invalidateGateCache: () => undefined,
  });
  assert.equal(baselinedSwitch.verification.caseKind, 'baselined');
  const updatedState = await targetMem.getSystemSchemaState();
  assert.equal(updatedState?.schemaVersion, ctx2.updates.getActiveCodeVersion());
  assert.equal(updatedState?.maintenanceMode, false);
});

// =========================================================================
// 4. Case (c) Tables Without Baseline (Compatible -> Adopt; Incompatible -> Stop)
// =========================================================================
test('D5d: Case (c) unbaselined tables require Adopt when compatible (preserving data) and reject with SCHEMA_DIFF_CONFLICT when incompatible', async (t) => {
  const env = makeTestTempEnv('d5d-unbaselined-');
  t.after(env.cleanup);

  const sourceStore = new MemoryStore();
  await ensureDefaultAdminSeed(sourceStore, env.cipher);
  const storeRef: { current: DataStore } = { current: sourceStore };
  const ctx = createAppContext(() => storeRef.current, env.cipher, { serverConfig: env.serverCfg });

  // Populate Postgres state with schema tables + user data, then wipe system_schema_state & schema_migrations to simulate unbaselined prior attempt
  const pgShared = { state: createEmptyPgState() };
  const pool = createPgPoolHarness(pgShared);
  const prePg = await PostgresStore.connect(
    { host: 'pg.local', database: 'prior_db', poolOverride: pool, migrationPoolOverride: pool },
    { skipAutoSchema: false },
  );
  await ensureDefaultAdminSeed(prePg, env.cipher);
  pgShared.state.systemSchemaState.clear();
  pgShared.state.kvCollections.clear();
  const userCountBeforeAdopt = pgShared.state.users.size;
  assert.ok(userCountBeforeAdopt >= 2);

  // First attempt without adoptExistingSchema -> returns requiresAdopt: true without altering rows or switching
  const inspectResult = await performVerifyAndSwitchDatabase({
    targetAdapter: 'postgres',
    body: { adapter: 'postgres', postgresHost: 'pg.local', postgresDatabase: 'prior_db', allowDefaultSeed: true },
    actor: { userId: 'u-0', sessionId: 'sess-0', email: 'admin@smart-attendance.local', role: 'SuperAdmin', activeCompanyId: 'comp-0' },
    storeRef,
    ctx,
    serverCfg: env.serverCfg,
    connectCandidateStore: () =>
      PostgresStore.connect({ host: 'pg.local', database: 'prior_db', poolOverride: pool, migrationPoolOverride: pool }, { skipAutoSchema: true }),
    onPersistConfig: () => env.serverCfg.saveDatabaseConfig({ adapter: 'postgres', setActiveAdapter: true, postgresHost: 'pg.local', postgresDatabase: 'prior_db' }),
    invalidateGateCache: () => undefined,
  });

  assert.equal(inspectResult.requiresAdopt, true);
  assert.equal(inspectResult.schemaDiff?.compatible, true);
  assert.equal(storeRef.current.adapterName, 'memory'); // Not switched yet
  assert.equal(pgShared.state.systemSchemaState.size, 0); // No baseline written yet
  assert.equal(pgShared.state.advisoryLocks.size, 0); // Lock cleanly released

  // Confirm with adoptExistingSchema: true -> adopts schema & records baseline without mutating user rows
  const adoptedResult = await performVerifyAndSwitchDatabase({
    targetAdapter: 'postgres',
    body: { adapter: 'postgres', postgresHost: 'pg.local', postgresDatabase: 'prior_db', adoptExistingSchema: true, allowDefaultSeed: true },
    actor: { userId: 'u-0', sessionId: 'sess-0', email: 'admin@smart-attendance.local', role: 'SuperAdmin', activeCompanyId: 'comp-0' },
    storeRef,
    ctx,
    serverCfg: env.serverCfg,
    connectCandidateStore: () =>
      PostgresStore.connect({ host: 'pg.local', database: 'prior_db', poolOverride: pool, migrationPoolOverride: pool }, { skipAutoSchema: true }),
    onPersistConfig: () => env.serverCfg.saveDatabaseConfig({ adapter: 'postgres', setActiveAdapter: true, postgresHost: 'pg.local', postgresDatabase: 'prior_db' }),
    invalidateGateCache: () => undefined,
  });

  assert.equal(adoptedResult.requiresAdopt, undefined);
  assert.equal(adoptedResult.verification.caseKind, 'unbaselined');
  assert.equal(storeRef.current.adapterName, 'postgres');
  assert.equal(pgShared.state.users.size, userCountBeforeAdopt);
  assert.ok(pgShared.state.systemSchemaState.get('current')?.baselineVersion);

  // Now simulate incompatible unbaselined tables (drop required `users` table & change column type)
  pgShared.state.systemSchemaState.clear();
  pgShared.state.kvCollections.clear();
  pgShared.state.tables.delete('users');
  const companiesCols = pgShared.state.tables.get('companies') ?? [];
  const nameCol = companiesCols.find((c) => c.name === 'name');
  if (nameCol) nameCol.dataType = 'integer';

  const prevRef = storeRef.current;
  await assert.rejects(
    () =>
      performVerifyAndSwitchDatabase({
        targetAdapter: 'postgres',
        body: { adapter: 'postgres', postgresHost: 'pg.local', postgresDatabase: 'broken_db', adoptExistingSchema: true },
        actor: { userId: 'u-0', sessionId: 'sess-0', email: 'admin@smart-attendance.local', role: 'SuperAdmin', activeCompanyId: 'comp-0' },
        storeRef,
        ctx,
        serverCfg: env.serverCfg,
        connectCandidateStore: () =>
          PostgresStore.connect({ host: 'pg.local', database: 'broken_db', poolOverride: pool, migrationPoolOverride: pool }, { skipAutoSchema: true }),
        onPersistConfig: () => undefined,
        invalidateGateCache: () => undefined,
      }),
    (err: Error & { code?: string; schemaDiff?: { missingTables: string[]; typeMismatches: Array<{ table: string; column: string }> } }) => {
      assert.equal(err.code, 'SCHEMA_DIFF_CONFLICT');
      assert.ok(err.schemaDiff?.missingTables.includes('users'));
      assert.ok(err.schemaDiff?.typeMismatches.some((m) => m.table === 'companies' && m.column === 'name'));
      return true;
    },
  );
  assert.equal(storeRef.current, prevRef);
  assert.equal(pgShared.state.systemSchemaState.size, 0);
  assert.equal(pgShared.state.advisoryLocks.size, 0);
});

// =========================================================================
// 5. Midway Failure Rollback + Lock Release + Old Connection Kept Active
// =========================================================================
test('D5d: Failure midway during switch rolls back transaction, releases lock, and preserves previous active connection', async (t) => {
  const env = makeTestTempEnv('d5d-rollback-');
  t.after(env.cleanup);

  const sourceStore = new MemoryStore();
  await ensureDefaultAdminSeed(sourceStore, env.cipher);
  const storeRef: { current: DataStore } = { current: sourceStore };
  const ctx = createAppContext(() => storeRef.current, env.cipher, { serverConfig: env.serverCfg });

  const pgShared = { state: createEmptyPgState() };
  const pool = createPgPoolHarness(pgShared);

  await assert.rejects(
    () =>
      performVerifyAndSwitchDatabase({
        targetAdapter: 'postgres',
        body: {
          adapter: 'postgres',
          postgresHost: 'pg.local',
          postgresDatabase: 'rollback_db',
          simulateFailureStep: 'baseline',
          allowDefaultSeed: true,
        },
        actor: { userId: 'u-0', sessionId: 'sess-0', email: 'admin@smart-attendance.local', role: 'SuperAdmin', activeCompanyId: 'comp-0' },
        storeRef,
        ctx,
        serverCfg: env.serverCfg,
        connectCandidateStore: () =>
          PostgresStore.connect({ host: 'pg.local', database: 'rollback_db', poolOverride: pool, migrationPoolOverride: pool }, { skipAutoSchema: true }),
        onPersistConfig: () => env.serverCfg.saveDatabaseConfig({ adapter: 'postgres', setActiveAdapter: true, postgresHost: 'pg.local', postgresDatabase: 'rollback_db' }),
        invalidateGateCache: () => undefined,
      }),
    /Simulated failure while recording schema baseline/i,
  );

  // Active store remains original MemoryStore, serverCfg unchanged, transaction rolled back, lock released
  assert.equal(storeRef.current, sourceStore);
  assert.equal(env.serverCfg.status().dbAdapter, 'memory');
  assert.equal(pgShared.state.tables.size, 0);
  assert.equal(pgShared.state.companies.size, 0);
  assert.equal(pgShared.state.systemSchemaState.size, 0);
  assert.equal(pgShared.state.advisoryLocks.size, 0);
});

// =========================================================================
// 6. Two Simultaneous Switches (Lock Contention -> 409 MIGRATION_LOCKED)
// =========================================================================
test('D5d: Simultaneous switches serialize via DB lock and reject overlapping switch cleanly', async (t) => {
  const env = makeTestTempEnv('d5d-concurrent-');
  t.after(env.cleanup);

  const sourceStore = new MemoryStore();
  await ensureDefaultAdminSeed(sourceStore, env.cipher);
  const storeRef: { current: DataStore } = { current: sourceStore };
  const ctx = createAppContext(() => storeRef.current, env.cipher, { serverConfig: env.serverCfg });

  const pgShared = { state: createEmptyPgState() };
  const pool = createPgPoolHarness(pgShared);

  // Hold the lock via an active locker store simulating instance #1 mid-migration
  const lockerStore = await PostgresStore.connect(
    { host: 'pg.local', database: 'lock_db', poolOverride: pool, migrationPoolOverride: pool },
    { skipAutoSchema: true },
  );
  const gotLock = await lockerStore.acquireMigrationLock('schema_migrations_lock', 'instance-1', 60_000);
  assert.equal(gotLock, true);

  await assert.rejects(
    () =>
      performVerifyAndSwitchDatabase({
        targetAdapter: 'postgres',
        body: { adapter: 'postgres', postgresHost: 'pg.local', postgresDatabase: 'lock_db', allowDefaultSeed: true },
        actor: { userId: 'u-0', sessionId: 'sess-0', email: 'admin@smart-attendance.local', role: 'SuperAdmin', activeCompanyId: 'comp-0' },
        storeRef,
        ctx,
        serverCfg: env.serverCfg,
        connectCandidateStore: () =>
          PostgresStore.connect({ host: 'pg.local', database: 'lock_db', poolOverride: pool, migrationPoolOverride: pool }, { skipAutoSchema: true }),
        onPersistConfig: () => undefined,
        invalidateGateCache: () => undefined,
      }),
    (err: Error & { code?: string }) => {
      assert.equal(err.code, 'MIGRATION_LOCKED');
      return true;
    },
  );

  // Release instance #1 lock; instance #2 switch now succeeds
  await lockerStore.releaseMigrationLock('schema_migrations_lock', 'instance-1');
  const secondSwitch = await performVerifyAndSwitchDatabase({
    targetAdapter: 'postgres',
    body: { adapter: 'postgres', postgresHost: 'pg.local', postgresDatabase: 'lock_db', allowDefaultSeed: true },
    actor: { userId: 'u-0', sessionId: 'sess-0', email: 'admin@smart-attendance.local', role: 'SuperAdmin', activeCompanyId: 'comp-0' },
    storeRef,
    ctx,
    serverCfg: env.serverCfg,
    connectCandidateStore: () =>
      PostgresStore.connect({ host: 'pg.local', database: 'lock_db', poolOverride: pool, migrationPoolOverride: pool }, { skipAutoSchema: true }),
    onPersistConfig: () => undefined,
    invalidateGateCache: () => undefined,
  });
  assert.equal(secondSwitch.adapter, 'postgres');
  assert.equal(pgShared.state.advisoryLocks.size, 0);
});

// =========================================================================
// 7. CLI (`npm run migrate -- --baseline`), Restart Persistence & Maintenance Login E2E
// =========================================================================
test('D5d: CLI --baseline applies migrations & baseline, ServerConfigStore persists across restart & flags ephemeral FS', async (t) => {
  const env = makeTestTempEnv('d5d-cli-persist-');
  t.after(env.cleanup);

  // Persistence across restart (non-/tmp persistent directory)
  const persistentDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-d5d-persist-'));
  t.after(() => fs.rmSync(persistentDir, { recursive: true, force: true }));
  const persistentConfigPath = path.join(persistentDir, '.smart-attendance.config.enc.json');
  const persistentCfg = new ServerConfigStore(persistentConfigPath, env.cipher);

  persistentCfg.saveDatabaseConfig({
    adapter: 'postgres',
    setActiveAdapter: true,
    postgresHost: 'cloud-pg.example.com',
    postgresPort: 5432,
    postgresDatabase: 'smart_cloud',
    postgresUser: 'app_user',
    postgresPassword: 'SuperSecretCloudPassword!',
  });

  const reloadedCfg = new ServerConfigStore(persistentConfigPath, env.cipher);
  const pgParams = reloadedCfg.getDecryptedPostgresConfig();
  assert.equal(reloadedCfg.status().dbAdapter, 'postgres');
  assert.equal(pgParams.host, 'cloud-pg.example.com');
  assert.equal(pgParams.password, 'SuperSecretCloudPassword!');
  const persistDiag = reloadedCfg.getPersistenceDiagnostics(false);
  assert.equal(persistDiag.persistent, true);
  assert.equal(persistDiag.mode, 'encrypted_file');
  assert.equal(persistDiag.warning, undefined);

  // Ephemeral warning detection (via EPHEMERAL_FILESYSTEM or /tmp path)
  const tmpDiag = env.serverCfg.getPersistenceDiagnostics(false);
  assert.equal(tmpDiag.persistent, false);
  assert.equal(tmpDiag.mode, 'ephemeral');
  assert.ok(tmpDiag.warning && tmpDiag.warning.length > 0);
  process.env.EPHEMERAL_FILESYSTEM = 'true';
  try {
    const eph = reloadedCfg.getPersistenceDiagnostics(false);
    assert.equal(eph.persistent, false);
    assert.equal(eph.mode, 'ephemeral');
    assert.ok(eph.warning && eph.warning.length > 0);
  } finally {
    delete process.env.EPHEMERAL_FILESYSTEM;
  }

  // CLI --baseline
  const { stdout } = await execFileAsync(
    process.execPath,
    ['--import', 'tsx', 'server/cli/migrate.ts', '--adapter', 'memory', '--baseline'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        SERVER_CONFIG_FILE: env.configPath,
        ALLOW_DEFAULT_SEED: 'true',
      },
      timeout: 30_000,
    },
  );
  assert.match(stdout, /Baseline recorded|schemaVersion/i);

  // Also check unified migration lifecycle directly with System Updates router endpoint
  const mem = new MemoryStore();
  await ensureDefaultAdminSeed(mem, env.cipher);
  const runner = new MigrationRunner(mem, buildBuiltinMigrations());
  const life = await executeUnifiedMigrationLifecycle({
    store: mem,
    runner,
    mode: 'baseline',
    executedBy: 'system-updates-test',
    codeVersion: '1.0.0',
  });
  assert.ok(life.baselineChecksum);
  assert.equal(life.maintenanceMode, false);
});

test('D5d: Maintenance mode HTTP login flow allows SuperAdmin (scoped menu + Run migrations), blocks normal user with structured code, and handles DB_UNREACHABLE', async (t) => {
  const env = makeTestTempEnv('d5d-http-maint-');
  const port = 14380 + Math.floor(Math.random() * 500);
  const backupsDir = path.join(env.dir, 'backups');
  const auditDir = path.join(env.dir, 'audit');
  const vaultDir = path.join(env.dir, 'vault');
  const encKeyPath = path.join(env.dir, 'enc.key');
  const hashKeyPath = path.join(env.dir, 'hash.key');

  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'server.ts', '--port', String(port)],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        NODE_ENV: 'production',
        STRICT_SCHEMA_GATE: 'true',
        REQUIRE_AUTH: 'true',
        ENABLE_SETUP_WIZARD: 'false',
        ALLOW_DEFAULT_SEED: 'true',
        SERVER_CONFIG_FILE: env.configPath,
        BACKUPS_DIR: backupsDir,
        AUDIT_LOG_DIR: auditDir,
        DOCUMENT_VAULT_FALLBACK_DIR: vaultDir,
        DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
        SEARCH_HASH_KEY: crypto.randomBytes(32).toString('hex'),
        PUBLIC_APP_URL: `http://127.0.0.1:${port}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  t.after(() => {
    child.kill('SIGKILL');
    env.cleanup();
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/v1/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      // waiting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(ready, true, 'Ephemeral test server failed to start');

  // 1. Login page "/" still renders HTTP 200 HTML even in maintenance mode
  const htmlRes = await fetch(`${baseUrl}/`);
  assert.equal(htmlRes.status, 200);
  const htmlText = await htmlRes.text();
  assert.match(htmlText, /<!doctype html|<div id="root"/i);

  // 2. Normal user login is politely rejected with structured SCHEMA_NOT_BASELINED / SCHEMA_OUTDATED code
  const empLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ companyCode: 'DEMO', identifier: 'EMP-001', password: 'DemoEmp@123' }),
  });
  assert.equal(empLoginRes.status, 503);
  const empBody = (await empLoginRes.json()) as { code?: string; error?: string };
  assert.ok(
    empBody.code === 'SCHEMA_NOT_BASELINED' || empBody.code === 'SCHEMA_OUTDATED',
    `Expected structured schema code, got ${JSON.stringify(empBody)}`,
  );

  // 3. SuperAdmin (TDC / SYSADMIN) login succeeds during maintenance mode
  const adminLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ companyCode: 'TDC', identifier: 'SYSADMIN', password: 'SuperAdmin@123' }),
  });
  assert.equal(adminLoginRes.status, 200);
  const adminCookie = (adminLoginRes.headers.getSetCookie?.() || [])
    .map((c) => c.split(';')[0])
    .join('; ');
  const adminLoginJson = (await adminLoginRes.json()) as { csrfToken?: string; user: { role: string } };
  assert.equal(adminLoginJson.user.role, 'SuperAdmin');

  // 4. /auth/me shows maintenance active and menu strictly limited to System Updates & Data Connections
  const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(meRes.status, 200);
  const meJson = (await meRes.json()) as {
    maintenance?: { active: boolean };
    menu: Array<{ path: string }>;
  };
  assert.equal(meJson.maintenance?.active, true);
  assert.deepEqual(
    meJson.menu.map((m) => m.path).sort(),
    ['/settings/data-connections', '/system/updates'],
  );

  // Regular workspace route authorization blocked while maintenance is active
  const blockedRouteRes = await fetch(`${baseUrl}/api/v1/menu/authorize?path=/attendance/dashboard`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(blockedRouteRes.status, 403);
  const blockedRouteJson = (await blockedRouteRes.json()) as { code?: string };
  assert.equal(blockedRouteJson.code, 'MAINTENANCE_MODE');

  // 5. SuperAdmin runs migrations / records baseline via /system/migrations/run
  const csrfHeader = adminLoginJson.csrfToken || '';
  assert.ok(csrfHeader.length > 0, 'Expected login response csrfToken matching session cookie');

  const verifyPwdRes = await fetch(`${baseUrl}/api/v1/system/verify-password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfHeader,
      Cookie: adminCookie,
    },
    body: JSON.stringify({ password: 'SuperAdmin@123' }),
  });
  assert.equal(verifyPwdRes.status, 200);
  const { reauthToken } = (await verifyPwdRes.json()) as { reauthToken: string };

  const runMigRes = await fetch(`${baseUrl}/api/v1/system/migrations/run`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfHeader,
      'X-Reauth-Token': reauthToken,
      Cookie: adminCookie,
    },
    body: JSON.stringify({ batchSize: 100 }),
  });
  assert.equal(runMigRes.status, 200);
  const runMigJson = (await runMigRes.json()) as { maintenanceMode: boolean; baselineVersion?: string };
  assert.equal(runMigJson.maintenanceMode, false);
  assert.ok(runMigJson.baselineVersion);

  // 6. Normal user can now log in cleanly without maintenance mode
  const empLoginAfterRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ companyCode: 'DEMO', identifier: 'EMP-001', password: 'DemoEmp@123' }),
  });
  assert.equal(empLoginAfterRes.status, 200);
});

test('D5d: Unreachable configured cloud database returns structured DB_UNREACHABLE JSON on /api/v1/auth/login while serving /', async (t) => {
  const env = makeTestTempEnv('d5d-db-unreachable-');
  const port = 14900 + Math.floor(Math.random() * 400);
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'server.ts', '--port', String(port)],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        NODE_ENV: 'production',
        STRICT_SCHEMA_GATE: 'true',
        DB_ADAPTER: 'postgres',
        POSTGRES_HOST: '127.0.0.1',
        POSTGRES_PORT: '59999',
        POSTGRES_DATABASE: 'unreachable_db',
        POSTGRES_USER: 'app_user',
        POSTGRES_PASSWORD: 'StrongPassword#1',
        ENABLE_SETUP_WIZARD: 'false',
        SERVER_CONFIG_FILE: env.configPath,
        BACKUPS_DIR: path.join(env.dir, 'backups'),
        AUDIT_LOG_DIR: path.join(env.dir, 'audit'),
        DOCUMENT_VAULT_FALLBACK_DIR: path.join(env.dir, 'vault'),
        DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
        SEARCH_HASH_KEY: crypto.randomBytes(32).toString('hex'),
        PUBLIC_APP_URL: `http://127.0.0.1:${port}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  t.after(() => {
    child.kill('SIGKILL');
    env.cleanup();
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/v1/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      // waiting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(ready, true, 'Unreachable DB test server failed to start');

  const htmlRes = await fetch(`${baseUrl}/`);
  assert.equal(htmlRes.status, 200);

  const readyRes = await fetch(`${baseUrl}/api/v1/ready`);
  assert.equal(readyRes.status, 503);

  const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ companyCode: 'DEMO', identifier: 'ADMIN', password: 'DemoAdmin@123' }),
  });
  assert.equal(loginRes.status, 503);
  const loginJson = (await loginRes.json()) as { code?: string; error?: string };
  assert.equal(loginJson.code, 'DB_UNREACHABLE');
  assert.match(loginJson.error || '', /Unable to reach/i);
});

