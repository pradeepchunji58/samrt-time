# Smart Attendance Platform State

- **Current Code Version**: `1.0.0` (`/VERSION`)
- **Current Baseline Schema Version**: `1.0.0` (`0001_baseline_1_0_0`, non-destructive detect-and-index)

## Completed Milestone Summary
- **Go Modular Monolith (`/cmd/server`, `/cmd/backup`, `/internal/platform/*`, `/internal/modules/*`)**:
  - Removed JWT/OAuth/SSO (`internal/platform/security/jwt.go` deleted, `github.com/golang-jwt/jwt/v5` removed from `go.mod`).
  - **Auth & Sessions (`internal/modules/auth`)**: Server-side opaque sessions stored SHA-256 hashed in `HttpOnly`, `Secure`, `SameSite` cookie (`sa_session_id`), idle & absolute TTL, CSRF double-submit token, `AuthProvider` interface with `PasswordAuthProvider`, company code + employee ID/email login, 5-attempt lockout, temporary password with forced change, HR password reset, device list/revoke, module permission catalog, project-scoped roles (`SuperAdmin`, `CompanyAdmin`, `HR`, `ProjectAdmin`, `ProjectManager`, `Employee`).
  - **Invitations & Onboarding (`internal/modules/invitations`)**: Allowlist with email & E.164 mobile normalization, Saudi National ID / Iqama / Passport validation, HMAC-SHA256 composite hash, CSV import, single-use hashed activation codes, restricted `ScopeOnboarding` session, `FileStorage` (`LocalFileStorage` with 5 MB + MIME verification), HR approval/rejection/changes-requested queue.
  - **Scheduling, Attendance, Geofence & Monitoring**: Rules engine covering all 9 attendance statuses, 1- or 2-stage project-scoped daily approvals + field activity workflows, automatic 600x750 pure-white profile photo pipeline behind `ImageProcessor`, Haversine + polygon geofencing (`OpenStreetMapProvider`), SSE live monitoring & emergency roll-call CSV export.
  - **Versioning, Migrations & Encrypted Backups (`internal/platform/version`, `internal/platform/migrations`, `internal/modules/backup`, `cmd/backup`)**: Baseline schema tracking, up/down idempotent migrations with checksums, encrypted gzip+JSONL backups, and CLI.
- **Node Preview Runtime & React UI (`/server.ts`, `/server/*`, `/src/*`)**:
  - Live API & React bilingual UI (EN/AR RTL) on port 3000 with Memory, MongoDB, and MySQL adapters.
  - **Versioning & Migrations (`server/version.ts`, `server/modules/migrations.ts`, `server/cli/migrate.ts`)**: Single `/VERSION` (`1.0.0`), `0001_baseline_1_0_0` non-destructive live DB recorder, batched/resumable/locked/dry-run/checksum-enforced `MigrationRunner`, startup gate (`refuse_start` on newer schema, `503` maintenance page on older schema), per-company feature flags persisted in DB and enforced in server & menu API.
  - **Encrypted Backups (`server/modules/backup.ts`, `server/cli/backup-cli.ts`)**: `SA-BACKUP-V1` neutral JSONL + uploaded files + SHA-256 checksums + gzip + AES-256-GCM encryption, optional `mongodump`, retention pruning, dry-run-first restore with single-company isolation and schema guard.
  - **System Updates & Release Tooling (`server/modules/updates.ts`, `server/routes/system-router.ts`, `src/pages/SystemUpdatesPage.tsx`, `scripts/release.ts`, `scripts/schema-diff.ts`)**: `SuperAdmin`-only `/system/updates` UI & endpoints, fresh password re-entry (`X-Reauth-Token`), offline Ed25519 signed release verification, preflight checks, 7-step apply wizard, feature flag rollout modes, rollback with data-loss window notice, CSV/PDF history export, and schema diff generator.
- **Mobile API & Flutter Employee App (`/internal/modules/mobile`, `/server/routes/mobile-router.ts`, `/mobile/*`)**:
  - Opaque 90-day sliding hashed device sessions, `/config`, `/auth/*`, `/me`, `/home`, `/calendar`, `/punch` + `/punch/precheck` + `/zones`, `/notifications/*`, `/profile` & portrait photo upload.

## Release Notes — v1.0.0 Baseline & System Updates Platform (U1–U4)
- **Version**: `1.0.0` (code & DB schema aligned at `1.0.0`).
- **Migrations**: `0001_baseline_1_0_0` (non-destructive baseline detection & record verification; never drops or mutates live collections).
- **Capabilities Added**: Semantic versioning + DB schema gate, distributed migration runner + CLI, AES-256-GCM encrypted backup/restore + CLI, `SuperAdmin`-only System Updates wizard with Ed25519 signature verification, per-company feature flag controls, `scripts/schema-diff.ts`, and `make release VERSION=x.y.z`.
- **Rollback Notes**: Rolling back code alone is safe within one minor release (N-1 expand-then-contract compatibility). Full backup snapshots revert state cleanly prior to any schema upgrade.
