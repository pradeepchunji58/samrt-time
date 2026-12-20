# DuckDB Embedded Adapter & Fast Reporting Store

## What DuckDB Is Used For

DuckDB (`@duckdb/node-api`, installed as an **optional dependency**) serves two roles in this application:

1. **Default Local / Embedded Database Adapter** — Replaces the legacy in-memory adapter when no external database (`PostgreSQL`, `MySQL`, or `MongoDB`) is configured. If the native `@duckdb/node-api` module cannot load on a host build, startup never fails: the server logs a clear warning, surfaces it on **Settings > Data Connections**, and falls back automatically to the in-memory adapter.
2. **Fast Analytical Reporting Store (`ReportingStore`)** — Maintains a lightweight, company-scoped DuckDB copy of `attendance`, `punches`, `leave`, `overtime`, and `headcount` tables to accelerate heavy reports (Attendance Report, department & project summaries, overtime, headcount trends).

> **What stays on existing stores:** Redis remains responsible for sessions, latest locations, and caching. Employee lookups, login, and punching stay on the main database. Role permissions and the audit log are unchanged.

---

## Modes

| Mode | Env / Setting | Persistence | Recommended Use |
|------|---------------|-------------|-----------------|
| **Memory** (default) | `DUCKDB_MODE=memory` | Ephemeral (in RAM — lost on restart) | Demo, local previews, CI, and automated testing |
| **File** | `DUCKDB_MODE=file`, `DUCKDB_PATH=data/workspace.duckdb` | Persisted on local disk with batched `CHECKPOINT` and `CHECKPOINT` on shutdown | Single-server deployments with a mounted persistent volume |

### Limits to Keep in Mind

- **Single writer process:** DuckDB allows one writer process per database file. Inside the Node server, all writes are serialized through a single FIFO async write queue with `AsyncLocalStorage`-backed transactions (`withTransaction`), while reads run in parallel across reader connections. Do **not** point multiple container replicas at the same `.duckdb` file.
- **Local disk warning (file mode):** A file stored on container local disk will be lost on redeploy unless your host mounts a persistent folder at `DUCKDB_PATH`. Use PostgreSQL, MySQL, or MongoDB for multi-instance or stateless cloud deployments.
- **Optional dependency:** `@duckdb/node-api` lives under `optionalDependencies`. Environments that skip optional packages continue running via the in-memory fallback.

---

## Security Settings

Every DuckDB instance created by the app (primary store, reporting store, and synthetic benchmark) enforces these locked-down options:

- `allow_unsigned_extensions = 'false'`
- `autoinstall_known_extensions = 'false'`
- `autoload_known_extensions = 'false'`
- `enable_external_access = 'false'` — blocks SQL access to arbitrary local files (e.g. `read_csv('/etc/passwd')`) and remote URLs.
- `memory_limit` (default `256MB`, validated against `KB`/`MB`/`GB`)
- `threads` (default `2`, clamped `1–16`)
- `temp_directory` (default `data/duckdb-tmp`, falling back to OS temp directory if unwritable)

All queries and mutations use **parameterized prepared statements** (`$1`, `$2`, ...). Values are never concatenated into SQL strings.

---

## Fast Reporting Store (`ReportingStore`)

- Refreshes incrementally using an `updated_at_utc` watermark on a background schedule (default every 180 seconds) and immediately after bulk attendance saves.
- Reconciles deleted IDs per company so edits, corrections, and deletions are always reflected accurately.
- Strictly scoped by `company_id` on every table and query.
- **Direct primary read:** When DuckDB is already the main database, `ReportingStore` reads directly from it without maintaining a duplicate copy.
- **Automatic staleness fallback:** If **Use fast reporting store** is turned off, DuckDB is unavailable, or the company's reporting copy is missing or older than `REPORTING_MAX_STALENESS_SECONDS` (default 600s), reports fall back automatically to the main database.
- Reports display **`Data as of HH:MM`** indicating when the reporting data was last refreshed.
- **Settings > System > Performance** includes a **Benchmark** button that seeds **200,000 purely synthetic attendance rows** (no real employee data) in an isolated temporary database, prints side-by-side timings against a row-scan baseline, and deletes all temporary files immediately afterward.

---

## Backups & Restoring from Backup

Because `enable_external_access` is permanently set to `'false'`, backups are exported in Node via parameterized `SELECT` queries into a versioned JSON envelope and compressed with gzip (`.json.gz`).

- **Automatic daily backup (file mode):** When `DUCKDB_BACKUP_ENABLED` is not `false`, the server exports a compressed backup to the **Document Vault** once every 24 hours and retains the **latest 7** backups.
- **Manual backup:** Go to **Settings > Data Connections > DuckDB (embedded)** and click **Backup now**.
- **Restore from backup:**
  1. Open **Settings > Data Connections > DuckDB (embedded)**.
  2. Under **Document Vault Backups (latest 7)**, pick the snapshot you want.
  3. Click **Restore** and then **Confirm restore**.
  4. The server downloads and validates the gzipped envelope, replaces the tables inside a single atomic write transaction, runs `CHECKPOINT`, and records an audit log entry.
- **API endpoints (SuperAdmin only):**
  - `GET /api/v1/system/connections/duckdb/status`
  - `POST /api/v1/system/connections/duckdb/test`
  - `PUT /api/v1/system/connections/duckdb`
  - `GET /api/v1/system/connections/duckdb/backups`
  - `POST /api/v1/system/connections/duckdb/backup`
  - `POST /api/v1/system/connections/duckdb/restore`
  - `GET /api/v1/system/reporting-store/status`
  - `POST /api/v1/system/reporting-store/rebuild`
  - `POST /api/v1/system/performance/benchmark`

---

## Environment Variables

```env
DUCKDB_MODE=memory
DUCKDB_PATH=data/workspace.duckdb
DUCKDB_MEMORY_LIMIT=256MB
DUCKDB_THREADS=2
DUCKDB_TEMP_DIR=data/duckdb-tmp
DUCKDB_BACKUP_ENABLED=true
USE_FAST_REPORTING_STORE=true
REPORTING_SYNC_INTERVAL_SECONDS=180
REPORTING_MAX_STALENESS_SECONDS=600
FORCE_MEMORY_ADAPTER=false
```
