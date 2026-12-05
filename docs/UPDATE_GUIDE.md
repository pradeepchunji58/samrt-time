# Admin System Updates Guide (`docs/UPDATE_GUIDE.md`)

## 1. Access & Security Controls
- Menu entry **Admin > System > Updates** (`/system/updates`) and all `/api/v1/system/*` endpoints are restricted strictly to **`SuperAdmin`** (`403 SUPERADMIN_ONLY` for `CompanyAdmin`, `HR`, `Manager`, `Employee`, etc.).
- Before executing pending migrations, applying an update, rolling back, or restoring a non-dry-run snapshot, the operator must enter their current `SuperAdmin` password via `POST /api/v1/system/verify-password` to obtain a short-lived `X-Reauth-Token`.
- Release packages must be signed by the offline Ed25519 private key and verified against `RELEASE_SIGNING_PUBLIC_KEY`. The private key is never embedded in the app or container.

## 2. Applying a Release (7-Step Wizard)
1. **Confirm Release & SuperAdmin Authorization**: Verifies Ed25519 signature, SHA-256 bundle/pack hashes, base version bounds, disk headroom, and migration dry-run affected row counts.
2. **Pre-Update Encrypted Backup & Verify**: Automatically takes an AES-256-GCM snapshot and verifies its integrity before any change.
3. **Optional Maintenance Mode**: Optionally switches on the `503` maintenance page during schema changes.
4. **Batched Schema Migrations**: Runs pending migrations under distributed lock with progress percentage updates.
5. **Health & Smoke Checks**: Pings database, validates all migration checksums, and snapshots collection counts.
6. **Per-Company Feature Rollout**: Choice of `none` (keep off), `demo_first`, `selected_companies`, or `all_companies`.
7. **Finalize Release State & History**: Updates `schema_state`, clears maintenance mode, stages slot metadata, and appends audit & update history (exportable as CSV and PDF).

## 3. Rollback & Data-Loss Window
- **Schema Rollback (`down`)**: Reverts additive schema fields via numbered `down` steps while preserving tenant attendance & employee records.
- **Snapshot Restore (`restoreBackupId`)**: Restores the exact pre-update backup; any records written between that backup timestamp and rollback execution are reverted (clearly displayed before confirmation).

## 4. Deployment Modes
- **`persistent_disk`**: Stages version slot metadata into `.smart-attendance-releases/` on persistent storage.
- **`stateless_container` (Cloud Run / Docker Compose)**: Deploy the new container image revision without changing DB credentials; the Startup Gate places the app into safe maintenance mode if the DB schema is older until `SuperAdmin` runs migrations from `/system/updates` or CLI.
