# System Updates Specification

## Purpose
Manages application versioning, idempotent database migrations, signed release packages, maintenance-mode startup gating, and dual web deployment zip packaging.

## Requirements

### Requirement: Startup schema gate and migrations
The system SHALL compare code version (`/VERSION`) against database schema state at startup, run idempotent migrations on ephemeral local stores (Memory and DuckDB memory mode), auto-baseline empty non-ephemeral databases in non-strict mode, and enter maintenance mode when schema mismatches require operator action.

#### Scenario: Outdated non-ephemeral database
- **WHEN** a configured database schema version is older than the running code version
- **THEN** the system enters maintenance mode allowing `SuperAdmin` to run migrations while blocking normal logins with a structured code

### Requirement: Signed release packages
The system SHALL verify Ed25519 signatures and SHA-256 hashes on uploaded release packages (`manifest`, `appBundle`, `migrationPack`), run preflight dry-runs, support SuperAdmin re-authentication, and exclude `openspec/` from packaged artifacts.

#### Scenario: Invalid release signature
- **WHEN** a release package fails signature or hash verification
- **THEN** `verifyAndStageUpload` rejects the package with HTTP 400

### Requirement: Dual web deployment packages
The system SHALL build `web-app/hrms-full-v{version}.zip` and `web-app/hrms-static-v{version}.zip` via `npm run package:web` or Settings > System Updates, retain the latest 3 of each, honor `BASE_PATH`, and exclude secrets, `node_modules`, tests, mobile sources, Go sources, and `openspec/`.

#### Scenario: Building web packages
- **WHEN** `deploy/build-package.mjs` runs
- **THEN** both zip files are written directly into `web-app/` without `openspec/`, `.env`, `node_modules/`, or private key material
