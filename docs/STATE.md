# Smart Attendance — System State

Last updated: 2026-12-01

## Architecture Overview
- **Backend (Go Modular Monolith)**: `/cmd/server/main.go`, `/internal/app/registry.go`, `/internal/platform/*`, `/internal/modules/*` using `net/http` + `chi/v5`, environment configuration (`/internal/platform/config`), `X-Request-ID` propagation, structured `slog` redacting logger, UUIDv7 string IDs, `UnitOfWork` interface, topological dependency ordering in `module.Registry`, and mandatory tenant `companyId` context enforcement.
- **Persistence Abstraction (Task 2)**:
  - Database-neutral query options (`Filter`, `Sort`, `CursorPage`, `Options`, `PageResult[T]`) in `/internal/platform/query`.
  - Adapter selector via `DB_ADAPTER=memory|mongo` in `/internal/platform/config` and `/internal/platform/persistence/factory.go` (`persistence.NewStoreSet`), allowing full backend adapter swap via config change alone.
  - Atomic transaction boundary via `uow.UnitOfWork` (`/internal/platform/uow`) with `NoopUnitOfWork` and `MongoUnitOfWork`.
  - Versioned per-module migrations & index runner (`/internal/platform/migrations`) tracking applied versions in `schema_migrations`.
  - Non-skippable tenant enforcement (`/internal/platform/tenant`: `RequireCompanyID`, `AssertRecordOwned`, `ScopedKey`) tested at repository and HTTP levels (Company A vs Company B isolation).
  - Shared contract tests (`repository/contract_test.go`) across modules running against `adapters/memory` and `adapters/mongo` (when `MONGODB_URI` is set).
  - Neutral JSON Lines (`.jsonl`) export/import library (`/internal/platform/migrationio`) and CLI (`/cmd/dbtool`) for cross-database migration.
- **First-Run & Multi-Company Onboarding Wizard (Task 3)**:
  - 9-step resumable wizard: (1) DB connection + Test button, (2) SuperAdmin creation, (3) Company profile, logo, timezone, language (`en`/`ar`), weekend & retention, (4) Enabled modules, (5) Work sites & departments, (6) Default shift (`startLocal`, `endLocal`, `graceMinutes`), (7) Sign-in policy (Email + Employee ID; SSO marked `coming_soon`), (8) Email/SMTP settings + SSRF-safe Test button, (9) Review & idempotent Apply.
  - AES-256-GCM encrypted server configuration store (`/internal/platform/setupcfg` & `/server/server-config.ts`) writing `.smart-attendance.config.enc.json` (`0600`) for MongoDB URIs and SMTP passwords; masked/never returned to browser.
  - Constant-time one-time setup token printed on server stdout when uninitialized; permanently locks (`409 SETUP_LOCKED`) after completion.
  - Shared `<OnboardingWizard />` component reused by SuperAdmin (`mode="add-company"`) without DB/SuperAdmin steps, plus company template JSON export/import.
- **Per-Company Module Toggle**: Disabling any optional module in `companies` removes its entries from `GET /api/v1/auth/me` menu and returns `404` on its `/api/v1` routes.
- **Preview Runtime Server (Node/Express + Vite)**: `/server.ts`, `/server/crypto.ts`, `/server/server-config.ts`, `/server/store.ts`, `/server/mongo-store.ts`, `/server/mysql-store.ts` implementing the `/api/v1` REST contract on port `PORT` (default `3000`) with live MongoDB, MySQL, and In-Memory switching via `/system/database/*` and encrypted config `.smart-attendance.config.enc.json`.
- **Frontend (React + TypeScript + Vite)**: `/src/*` styled strictly with CSS variables (`/src/styles/tokens.css`) and CSS modules (`*.module.css`), `<OnboardingWizard />`, Employee ID + Email login, SuperAdmin Database Engine switcher (`MongoDB / MySQL / In-Memory`) in Company Settings, company template export/import, server-driven sidebar menu with company logo, `RouteGuard`, paginated audit diff viewer, and English (`en`, LTR) / Arabic (`ar`, RTL) toggle.
- **Container Stack**: `/Dockerfile`, `/nginx.conf`, `/docker-compose.yml`, `/Makefile`, `/scripts/ci.sh`.
- **Documentation**: `/api/openapi.yaml` (OpenAPI 3.0.3), `/docs/ADD_MODULE.md`, `/docs/NEW_DB_ADAPTER.md`, `/docs/STATE.md`.

## Modules Built
1. `companies` (`/internal/modules/companies`): Multi-tenant company records, logo data URL, default IANA timezone (`Asia/Riyadh`), default language (`en`/`ar`), configurable weekend days, retention days, departments, default shift config, sign-in policy, email settings, per-company `enabledModules` toggles, idempotent `UpsertBySlug`, template export/import, and `Before`/`After`/`Reason` audit events.
2. `auth` (`/internal/modules/auth`): First-run SuperAdmin bootstrap, Email + Employee ID sign-in with company sign-in policy enforcement, Argon2id (Go) / scrypt (Node preview) password hashing, short-lived Bearer JWT access tokens, rotating refresh tokens in HttpOnly cookies with reuse detection, CSRF double-submit verification, RBAC (`SuperAdmin`, `CompanyAdmin`, `HR`, `Manager`, `Employee`), and company-filtered menu endpoint.
3. `hello` (`/internal/modules/hello`): Sample module proving the complete module skeleton pattern (`domain`, `repository`, `adapters/memory`, `adapters/mongo`, `contract_test.go`, `events`, `service`, `http`, `module.go`).
4. `worksites` (`/internal/modules/worksites`): Office geofence and remote-area sites, per-site IANA time zone (`Asia/Riyadh` default), coordinates, geofence radius, local shift hours, and idempotent `UpsertByName`.
5. `employees` (`/internal/modules/employees`): Employee directory with `employeeCode` (`SA-0001`), AES-256-GCM field-level encryption for `nationalId` and `mobile`, keyed HMAC-SHA256 blind indexes, masked display fields, consent recording, and `retentionUntilUtc`.
6. `attendance` (`/internal/modules/attendance`): UTC punch storage, site-timezone weekend and lateness evaluation, office geofence Haversine distance verification, remote-area biometric-free check-in with field note, check-out duration tracking, and Manager/HR/Admin approval/rejection workflow.
7. `audit` (`/internal/modules/audit`): Append-only tenant-scoped audit trail subscribing to wildcard (`*`) domain events with `who`, `what`, `when`, redacted `before`/`after` snapshots, `reason`, and cursor pagination.
8. `setup` (`/internal/modules/setup`): 9-step resumable first-run wizard (`wizard_drafts`), constant-time one-time setup token gate & permanent lock, DB/SMTP test endpoints, encrypted secret storage via `setupcfg`, idempotent workspace initialization, and authenticated SuperAdmin add-company onboarding.

## REST Endpoints (`/api/v1`)
- `GET /health`, `GET /ready`
- `GET /setup/status`
- `POST /setup/verify-token`, `GET /setup/draft`, `PUT /setup/draft`, `POST /setup/test-db`, `POST /setup/test-email`, `POST /setup/apply` (gated by `X-Setup-Token`, locks after apply)
- `GET /onboarding/draft`, `PUT /onboarding/draft`, `POST /onboarding/test-email`, `POST /onboarding/apply` (SuperAdmin only)
- `GET /system/database`, `POST /system/database/test`, `POST /system/database/apply` (SuperAdmin only — test and switch between MongoDB, MySQL, and In-Memory)
- `GET /auth/bootstrap-status`, `POST /auth/bootstrap`, `GET /auth/csrf`, `POST /auth/login` (Email or Employee ID), `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`
- `GET /modules`
- `GET /companies`, `POST /companies`, `PATCH /companies/{companyId}/settings`, `GET /companies/{companyId}/template`, `POST /companies/{companyId}/template/import`
- `GET /hello`, `POST /hello/ping`
- `GET /worksites`, `POST /worksites`
- `GET /employees?q=`, `POST /employees`
- `GET /attendance`, `POST /attendance/check-in`, `POST /attendance/check-out`, `POST /attendance/{recordId}/review`
- `GET /audit?cursor=&limit=&action=`

## MongoDB Collections & MySQL Tables
- `schema_migrations` (`moduleId` + `version` unique index)
- `wizard_drafts` (`_id` / `draft_key`: `first-run` or `company:<userId>`, secret-redacted drafts)
- `companies` (`slug` unique index)
- `users` (`email` unique index, `companyId`, `employeeCode`)
- `refresh_tokens` (`tokenHash` unique index, `familyId`)
- `hello_greetings` (`companyId`, `createdAtUtc`)
- `worksites` (`companyId`, `name`)
- `employees` (`companyId` + `nationalIdHash` unique index, `companyId` + `mobileHash`, `companyId` + `userId`, `companyId` + `employeeCode`)
- `attendance_records` (`companyId` + `checkInUtc`, `companyId` + `employeeId` + `checkOutUtc`)
- `audit_logs` (`companyId` + `occurredAtUtc`, `companyId` + `action` + `occurredAtUtc`)

## Environment Variables
- `PORT`, `APP_ENV`, `APP_URL`, `STATIC_DIR`, `DEFAULT_TIMEZONE` (`Asia/Riyadh`), `SHUTDOWN_TIMEOUT_SECONDS`
- `DB_ADAPTER` (`memory`, `mongo`, or `mysql`), `MONGODB_URI`, `DB_NAME` / `MONGODB_DB`
- `MYSQL_HOST`, `MYSQL_PORT` (`3306`), `MYSQL_DATABASE`, `MYSQL_USER`, `MYSQL_PASSWORD`
- `JWT_SECRET`, `ACCESS_TOKEN_TTL_MINUTES`, `REFRESH_TOKEN_TTL_HOURS`
- `DATA_ENCRYPTION_KEY`, `SEARCH_HASH_KEY`, `CSRF_SECRET`, `COOKIE_SECURE`
- `ENABLE_SETUP_WIZARD` (`false` by default — routes directly to default admin sign-in `admin` / `admin@123` while carrying active DB credentials; set `true` to re-enable the first-run initialization wizard), `SETUP_TOKEN`, `SERVER_CONFIG_FILE` (`.smart-attendance.config.enc.json`)
- `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`

## Open Issues & Next Steps
- Go toolchain (`go`) and `docker` are not installed in this web preview sandbox; run `make ci`, `go test -race -v ./...`, and `make up` (`docker compose up --build -d`) in a Go/Docker environment.
- Remote MySQL host `118.139.178.40:3306` (`time_db`) returned `ER_ACCESS_DENIED_ERROR` for the sandbox outbound IP (`'time'@'34.34.246.74'`); grant `'time'@'%'` or the runtime outbound IP on the MySQL server, then test and switch live via **Company Settings -> Database Engine & Connection** (server gracefully falls back to in-memory meanwhile).
- Initialization wizard entry page is temporarily disabled (`ENABLE_SETUP_WIZARD=false`); set `ENABLE_SETUP_WIZARD=true` when ready to enable the final initialization onboarding stage.
- Future SSO providers (SAML / OIDC) are intentionally marked `coming_soon` in Company Sign-In Policy until IdP integration.
