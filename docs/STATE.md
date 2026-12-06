# Smart Attendance Platform State

- **Current Code Version**: `1.5.0` (`/VERSION`)
- **Current Schema Version**: `1.5.0` (`0006_document_vault_1_5_0` — additive per-company Document Vault provider configuration & stored document metadata on top of `0005_attendance_shifts_1_4_0`, `0004_roles_permissions_1_3_0`, `0003_bulk_attendance_1_2_0`, `0002_seed_menu_permissions_1_1_0`, and `0001_baseline_1_0_0`)

## Completed Milestone Summary
- **Go Modular Monolith (`/cmd/server`, `/cmd/backup`, `/internal/platform/*`, `/internal/modules/*`)**:
  - Removed JWT/OAuth/SSO (`internal/platform/security/jwt.go` deleted, `github.com/golang-jwt/jwt/v5` removed from `go.mod`).
  - **Auth & Sessions (`internal/modules/auth`)**: Server-side opaque sessions stored SHA-256 hashed in `HttpOnly`, `Secure`, `SameSite` cookie (`sa_session_id`), idle & absolute TTL, CSRF double-submit token, `AuthProvider` interface with `PasswordAuthProvider`, company code + employee ID/email login, 5-attempt lockout, temporary password with forced change, HR password reset, device list/revoke, module permission catalog, project-scoped roles (`SuperAdmin`, `CompanyAdmin`, `HR`, `ProjectAdmin`, `ProjectManager`, `Employee`).
  - **Invitations & Onboarding (`internal/modules/invitations`)**: Allowlist with email & E.164 mobile normalization, Saudi National ID / Iqama / Passport validation, HMAC-SHA256 composite hash, CSV import, single-use hashed activation codes, restricted `ScopeOnboarding` session, `FileStorage` (`LocalFileStorage` with 5 MB + MIME verification), HR approval/rejection/changes-requested queue.
  - **Scheduling, Attendance, Geofence & Monitoring**: Rules engine covering all 9 attendance statuses, 1- or 2-stage project-scoped daily approvals + field activity workflows, automatic 600x750 pure-white profile photo pipeline behind `ImageProcessor`, Haversine + polygon geofencing (`OpenStreetMapProvider`), SSE live monitoring & emergency roll-call CSV export.
  - **Versioning, Migrations & Encrypted Backups (`internal/platform/version`, `internal/platform/migrations`, `internal/modules/backup`, `cmd/backup`)**: Baseline schema tracking, up/down idempotent migrations with checksums, encrypted gzip+JSONL backups, and CLI.
  - **Data-Driven Menu Metadata (`internal/platform/module/module.go`)**: Extended `MenuEntry` with optional `GroupID`, `GroupLabelEN`, `GroupLabelAR`, `GroupOrder`, `SubGroup`, `Icon`, `FeatureFlag`, `Status`; added `attendance.bulk` permission and `Bulk Attendance` entry (`internal/modules/attendance/module.go`).
- **Node Preview Runtime & React UI (`/server.ts`, `/server/*`, `/src/*`)**:
  - Live API & React bilingual UI (EN/AR RTL) on port 3000 with Memory, MongoDB, and MySQL adapters.
  - **Reorganized 9-Group Navigation & Page Registry (Task N1, `src/components/Layout.tsx`, `src/routes/pageRegistry.tsx`, `server/store.ts`)**:
    - Exact 9 groups: Teams > Employees, Attendance, Leave, Payroll, Onboarding, Offboarding, Projects, Assets, Settings (with Dashboards first).
    - Server-filtered `menuGroups` via `GET /api/v1/auth/me` and direct-URL verification via `GET /api/v1/menu/authorize?path=...` enforcing role permissions, module enablement, and per-company feature flags (`menu_leave`, `menu_payroll`, `menu_projects`, `menu_assets`, `menu_offboarding`, `bulk_attendance`).
    - Legacy URL redirects preserved (`/monitoring`, `/attendance`, `/scheduling`, `/geofence`, `/employees`, `/invitations`, `/worksites`, `/settings`, `/`).
    - Company-level `hideSoonBadges` and `allowFutureBulkAttendance` options in Company Profile settings.
    - Built pages preserved & expanded: `DashboardPage`, `AttendancePage`, `BulkAttendancePage` (`/attendance/bulk`), `AttendanceAnalyticsPages`, `SchedulingPage`, `EmployeesPage`, `InvitationsOnboardingPage`, `MonitoringPage`, `WorkSitesAndGeofencePage`, `CompanySettingsPage`, `PayrollReportsPage`, `RolesAccessPage`, `SystemUpdatesPage`, plus `PlaceholderPage` and utility routes (`/audit`, `/hello`).
  - **Bulk Attendance (`server/modules/bulk_attendance.ts`, `src/pages/BulkAttendancePage.tsx`)**:
    - Multi-day calendar picker with single click, Shift+click, drag-range, `Select week`, `Select full month`, weekly off & public holiday markers.
    - Role/project-scoped grid with `Department`, `Site`, search, `Unmarked only` / `Marked only`, and `Overwrite recorded` toggles.
    - Quick Fill (`Full Day` green, `Off Day` dark, `Absent` red) with 12-hour AM/PM time pickers, required framed bulk Note box, preview-only `Apply`/`Clear`, virtualized scrolling, server-side pagination, expandable per-day rows, overnight shift support, payroll/month-lock checks, idempotency deduplication, rules engine recalculation, non-destructive overwrite history, and audit logging.
  - **Versioning & Migrations (`server/version.ts`, `server/modules/migrations.ts`, `server/cli/migrate.ts`)**: Single `/VERSION` (`1.2.0`), `0001_baseline_1_0_0`, `0002_seed_menu_permissions_1_1_0`, and `0003_bulk_attendance_1_2_0`.
  - **Encrypted Backups & System Updates (`server/modules/backup.ts`, `server/modules/updates.ts`)**: `SA-BACKUP-V1` encrypted backups, signed release verification, preflight checks, and rollback support.

## Release Notes — v1.5.0 Per-Company Document Vault (Task R10)
- **Version**: `1.5.0` (code & DB schema aligned at `1.5.0`).
- **Migrations**: `0006_document_vault_1_5_0` (additive, idempotent; initializes `featureFlags.documentVault: false` default on companies and adds `document_vault_configs` + `stored_documents` across Memory, MongoDB, and MySQL adapters without touching existing employee files).
- **Feature Flag Added (`defaultEnabled: false`)**: `documentVault` (`introducedIn: '1.5.0'`).
- **Providers (`FileStore` interface)**:
  - `builtin`: Built-in encrypted local tenant storage (`LocalFileStorage`, default).
  - `r2`: Cloudflare R2 S3-compatible AWS SigV4 (`region=auto`, path-style).
  - `google_drive`: Google Shared Drive + Service Account RS256 JWT (`supportsAllDrives=true`).
  - `onedrive`: Microsoft OneDrive / SharePoint via Entra ID `client_credentials` + Graph API.
- **Security & Isolation**:
  - AES-256-GCM encryption at rest (`VaultSecretCipher` with `DOCUMENT_VAULT_MASTER_KEY` + multi-version key ring + `rotateBlob`).
  - Zero plaintext secrets in API DTOs, error responses, or audit logs (`REDACTED_AUDIT_KEYS`).
  - Strict `SuperAdmin` and own-tenant `CompanyAdmin` RBAC enforcement; cross-tenant `CompanyAdmin`, `HR`, and lower roles receive `403`.
  - Fail-closed uploads (no silent fallback to built-in storage when an active external provider fails), 2 MB upload limit, MIME allowlist + magic-byte validation + executable rejection, sanitized object keys, and transparent download resolution across provider switches.
  - Phase 2 migration worker (`POST .../migration/start`) copies non-active documents, verifies SHA-256 checksums, and preserves source objects.
- **UI & Operator Docs**:
  - Settings > Document Vault (`/settings/document-vault`) in `src/pages/settings/DocumentVaultPage.tsx`.
  - Operator guides and key rotation documentation in `/README.md`.

## Release Notes — v1.4.1 Layout & Navigation (Task N5)
- **Version**: `1.4.1` (code update; backward-compatible with schema `1.4.0`).
- **Layout & Sidebar**:
  - Full-width content area (`width: 100%`, `max-width: none`, `scrollbar-gutter: stable`, `min-width: 0`), eliminating right-hand gaps across all viewports.
  - Hideable sidebar with desktop hamburger toggle button remembered per user in `localStorage` (`sa_sidebar_collapsed_<userId>`).
  - Mobile drawer overlay and clean scrollbar styling.

## Release Notes — v1.4.0 Attendance > Shifts & Shift Roster (Task N4)
- **Version**: `1.4.0` (DB schema aligned at `1.4.0`).
- **Migrations**: `0005_attendance_shifts_1_4_0` (additive working shifts catalog and shift roster scheduling).
- **Feature Flags Added (`defaultEnabled: true`)**: `attendance_shifts`, `attendance_shift_roster`.
- **Pages & APIs**:
  - Attendance > Shifts (`/attendance/shifts`): Day/Night shifts, overnight cross-midnight calculations, grace minutes, overtime rules, effective dates, staff count, CSV import/export.
  - Attendance > Shift Roster (`/attendance/shift-roster`): Month calendar grid per employee, assign shifts, mark off, repeat patterns, draft/publish workflow with notifications.

## Release Notes — v1.3.0 Settings > Roles and Permissions (Task N3)
- **Version**: `1.3.0` (DB schema aligned at `1.3.0`).
- **Migrations**: `0004_roles_permissions_1_3_0` (additive roles collection and permission matrix cells).
- **Feature Flag Added (`defaultEnabled: true`)**: `roles_permissions`.
- **Pages & APIs**:
  - Replaces `/settings/roles-access` with Settings > Roles & Permissions (`/settings/roles-access`).
  - Section 1 (Roles): Coloured chip + icon (crown for Admin), editable description, accounts count with drawer to view/add/remove users, Active toggle (retire/restore; retired stays on current holders and hides from pickers), last changed timestamp + user, edit, delete (custom roles with 0 accounts only). Built-in roles: Company Admin, HR, Project Admin, Project Manager, Employee, User.
  - Section 2 (Permission Matrix): V/A/E/D per role and page with toggle cascading rules (disabling View clears Add/Edit/Delete/extras; enabling any action turns on View). Extra action toggles (Approve, Export, View sensitive ID, Unmask phone). Server-enforced single source of truth across all API routes and menu route filtering. Lock-out protection for Company Admin on Settings > Roles & Permissions. Audit log on every change.

## Release Notes — v1.2.0 Attendance > Bulk Attendance (Task N2)
- **Version**: `1.2.0` (code & DB schema aligned at `1.2.0`).
- **Migrations**: `0003_bulk_attendance_1_2_0` (idempotent, batched, dry-run & rollback ready; adds `allowFutureBulkAttendance: false` and `featureFlags.bulk_attendance: true` on companies without modifying or removing any existing records).
- **Feature Flag Added (`defaultEnabled: true`, SuperAdmin toggleable per company)**: `bulk_attendance`.
- **Menu & Permissions**: Added **Bulk Attendance** (`التحضير الجماعي`) to **Attendance** right after **Attendances** (`/attendance/bulk`, permission `attendance.bulk`). Accessible to `HR`, `CompanyAdmin`, `SuperAdmin` across all sites and `ProjectAdmin` / `ProjectManager` strictly within assigned projects; excluded for `Employee` & `Manager`.
- **APIs Added**:
  - `GET /api/v1/attendance/bulk/calendar-meta`: Returns weekly offs, public holidays, future-date markers, and month locks for the calendar picker.
  - `GET /api/v1/attendance/bulk/grid`: Returns scoped, filtered, and server-paged employee attendance grid with multi-day cell breakdowns.
  - `POST /api/v1/attendance/bulk/save`: Transactional per employee-day batch save with idempotency key deduplication, rules-engine calculation, `"Manual (Bulk)"` source logging, non-destructive overwrite history (`supersededAtUtc`), and `attendance.bulk_saved` audit entries.
- **Rollback Notes**: Code-only rollback to `1.1.0` remains safe under the expand-then-contract rule; `0003_bulk_attendance_1_2_0` down step cleanly removes `allowFutureBulkAttendance` and `featureFlags.bulk_attendance` if ever downgraded.

## Release Notes — v1.1.0 Portal Navigation Reorganization (Task N1)
- **Version**: `1.1.0` (code & DB schema aligned at `1.1.0`).
- **Migrations**: `0002_seed_menu_permissions_1_1_0`.
- **Feature Flags Added (`defaultEnabled: true`)**: `menu_leave`, `menu_payroll`, `menu_projects`, `menu_assets`, `menu_offboarding`.
- **Summary**: Reorganized portal menu into the 9-group structure, split Attendance Dashboard vs My Attendance, added Late Arrivals / Early Departures / Monthly Summary / Timesheets / Payroll Reports / Roles & Access / Email SMTP views, and kept `/audit` & `/hello` utility routes accessible.

