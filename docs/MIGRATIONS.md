# Versioning, Schema Migrations & Startup Gate (`docs/MIGRATIONS.md`)

## 1. Versioning Model (Rules 18–23)
- **Single Code Version (`/VERSION`)**: Holds one `MAJOR.MINOR.PATCH` semantic version (`1.0.0` baseline).
- **Separate Database Schema Version (`schema_state`)**: Persisted in the database (`MemoryStore`, `MongoStore`, `MysqlStore`, and Go `internal/platform/migrations`).
- **Per-Company Feature Flags**: Stored per tenant on `Company.featureFlags`, verified on the server API and filtered in `/api/v1/auth/me` menu/principal payloads.

## 2. Migration Guarantees
- Every data change uses a numbered, idempotent migration (`NNNN_snake_case`) implementing **both** `up` and `down` plus `dryRun`.
- **Checksum Enforcement**: Applied migrations store a SHA-256 digest of their `up`/`down`/metadata. Editing an already-applied migration fails verification instead of silently mutating history.
- **Expand-then-Contract**: Add new optional fields/collections first while preserving N-1 fields for at least one release so code-only rollbacks work cleanly. Never rename or drop existing fields in the same release.
- **Distributed Lock & Resumability**: `MigrationRunner` acquires an exclusive lock in `schema_locks` and saves batch `cursorState` progress so interrupted migrations resume cleanly.
- **Baseline `0001_baseline_1_0_0`**: Detects existing collections/tables (`companies`, `users`, `employees`, `worksites`, `attendance`, etc.) and counts records without resetting, renaming, or dropping live data.

## 3. Startup Gate Behavior
- **DB schema > Code version**: Server refuses to start (`exit(1)`) and logs the version mismatch so older code cannot corrupt newer data.
- **DB schema < Code version**: Server serves a `503` maintenance response on app routes while keeping `/api/v1/health`, `/api/v1/auth/*`, `/api/v1/system/*`, and `/system/updates` open for `SuperAdmin` recovery.
- Migrations never run silently at production startup unless explicitly invoked via **Admin > System > Updates** or the CLI.

## 4. Migration CLI (`server/cli/migrate.ts`)
```bash
npx tsx server/cli/migrate.ts status
npx tsx server/cli/migrate.ts dry-run
npx tsx server/cli/migrate.ts baseline
npx tsx server/cli/migrate.ts up --batch-size 100
npx tsx server/cli/migrate.ts down --to 1.0.0
```
