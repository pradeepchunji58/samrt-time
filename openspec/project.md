# Smart Attendance Project Context

## Purpose
Smart Attendance is a multi-tenant workforce attendance, time tracking, geofencing, onboarding, employee records, document vault, and enterprise asset custody platform designed for office and remote-area teams without biometric hardware.

## Tech Stack
- **Web Frontend**: React 19, TypeScript, Vite, Tailwind CSS (`src/`), token-driven light and dark themes, bilingual English (LTR) and Arabic (RTL).
- **Web Server / Runtime**: Node.js 22, Express, TypeScript (`server.ts`, `server/`), modular monolith organized into domain modules (`server/modules/`) and route routers (`server/routes/`).
- **Go Reference Runtime**: Modular monolith reference implementation under `cmd/` and `internal/`.
- **Mobile Client**: Flutter mobile app under `mobile/` (Android APK packaged via `scripts/package-mobile.ps1`).
- **Database Adapters**: Database-neutral `DataStore` repository contract supporting:
  - DuckDB embedded (`@duckdb/node-api`, optional dependency; memory mode default for dev/testing, file mode via `DUCKDB_PATH`)
  - Memory fallback (`MemoryStore` when DuckDB cannot load or `FORCE_MEMORY_ADAPTER=true`)
  - PostgreSQL (`pg`)
  - MySQL (`mysql2`)
  - MongoDB (`mongodb`)
- **Optional Cache / Realtime**: Redis (`ioredis`) for rate limits, sessions, latest location, and cache with safe fallback when disabled.
- **Document Storage**: Per-company Document Vault (`builtin`, Cloudflare `r2`, `google_drive`, `onedrive`).
- **Reporting & Exports**: DuckDB-backed `ReportingStore`, PDF (`pdfkit`), Excel (`exceljs`), QR (`qrcode`), presentations (`pptxgenjs`).

## Architecture Rules
- **Modular monolith**: Keep domain logic in `server/modules/*` and HTTP wiring in `server/routes/*`. Do not scatter persistence logic in UI components.
- **Database-neutral repositories**: All features read/write through the `DataStore` interface (and `UnitOfWork` transactions). Avoid vendor-specific SQL outside adapter files and SQL dialect helpers.
- **Multi-tenant by company**: Every tenant record, query, upload, report, and backup is strictly scoped by `companyId`. Never leak data across companies.
- **Timestamps and timezone**: Store timestamps in UTC ISO-8601 (`*Utc` fields). Default display/working timezone is `Asia/Riyadh` unless overridden per company.
- **Localization and direction**: Support English (`en`, LTR) and Arabic (`ar`, RTL) using logical CSS properties and translation keys (`src/i18n/translations.ts`).
- **Role-based access (RBAC)**: Enforce server-side permissions and role matrix checks (`server/modules/rbac.ts`) on every route and menu item. Client checks are for UX only.
- **Server-side sessions**: Use opaque server-side sessions stored SHA-256 hashed in `HttpOnly`, `Secure` (in production), `SameSite` cookies with CSRF double-submit token protection (no client-stored JWTs).
- **UI restyle / backend preservation rule**: For UI redesign tasks, do not change API contracts, database code, auth, sessions, RBAC, geofence or attendance logic, routes, or anything under `server/`, `cmd/`, `internal/`, or `mobile/`. Do not remove existing pages, fields, buttons, or permission checks; move rather than delete. Use only real data from existing endpoints and design tokens (no raw hex in components).
- **Base path support**: Honor `BASE_PATH` (default `/`) across Vite base, router, API URLs, manifest, service worker, cookies, redirects, and callback URLs.

## Security Rules
- Never print, hardcode, or store real secrets, API keys, private signing keys, or credentials in code, prompts, specs, zips, or logs.
- Use prepared statements / parameterized queries everywhere; never interpolate untrusted input into SQL.
- Validate all inputs and enforce server-side authentication, tenant isolation, and RBAC on every endpoint.
- Keep user file uploads locked to allowed MIME types, extensions, magic bytes, and size limits; allow internal archives only for explicit system purposes.
- Redact sensitive fields in audit logs and API responses (`REDACTED_AUDIT_KEYS`).
- Disable DuckDB external SQL file/URL access and unsigned/auto-loaded extensions.
- Exclude `openspec/` from deployment zips (`web-app/`), versioned update bundles, and the Android build.

## Naming Conventions
- **Capabilities & change folders**: lowercase `kebab-case` (e.g., `auth-and-sessions`, `add-leave-approval`).
- **Archive folders**: `<yyyy-mm-dd>-<change-name>/` inside `openspec/changes/archive/`.
- **TypeScript files**: `PascalCase.tsx` for React pages/components; `kebab-case.ts` or existing module naming for backend modules/routers (`*-router.ts`, `*-store.ts`).
- **UTC fields**: suffix with `Utc` (e.g., `createdAtUtc`, `checkInUtc`).
- **Permissions**: `<domain>:<action>` (or legacy dot form where already defined, e.g., `attendance.bulk`).
- **Feature flags**: `snake_case` or existing `camelCase` catalog keys in `server/version.ts`.
- **Database adapters**: `'duckdb' | 'memory' | 'postgres' | 'mysql' | 'mongo'`.
