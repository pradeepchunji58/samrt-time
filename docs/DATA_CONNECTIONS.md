# Data Connections, Cache Layer & PostgreSQL Adapter

`Settings > Data Connections` (`/settings/data-connections`) is restricted to **SuperAdmin** and manages the server's primary storage engine, Redis cache, Google Sheets mirror credentials, and MongoDB ↔ PostgreSQL JSON Lines (`NDJSON`) migrations.

## 1. Primary Database Engines

Supported adapters (`DataStore` interface in `/server/store.ts`):
- **`memory`** — In-memory development store.
- **`mongo`** — MongoDB adapter (`/server/mongo-store.ts`).
- **`postgres`** — PostgreSQL adapter (`/server/postgres-store.ts`) using normalized JSONB document tables with tenant indexes (`company_id`) and full transactional parity.
- **`mysql`** — MySQL adapter (`/server/mysql-store.ts`).

Configuration is stored AES-256-GCM encrypted in `server-config.json` (never echoed in plaintext via API responses; secret inputs start empty in the UI).

## 2. Redis Cache & Real-Time Layer (`/server/modules/cache.ts`)

- **Resilient Fallback**: When Redis (`REDIS_URL` or saved Redis credentials) is disabled or unreachable, `ResilientCacheService` automatically degrades to an in-memory TTL store without blocking API traffic.
- **Tenant-Isolated Keys**: Every cached read key follows:
  `sa:{env}:{companyId}:{entity}:pv{permissionVersion}:{queryHash}`
- **Single-Flight Protection**: Concurrent cache misses on the same key coalesce onto one database query.
- **Blocked Sensitive Entities**: `documents`, `binaries`, `secrets`, `tokens`, and `previews` bypass caching and are never written to Redis.
- **Distributed Primitives**: Provides `acquireJobLock` / `releaseJobLock` (for migrations and background jobs) and fixed-window `incrementRateLimit`.

## 3. Google Sheets Mirror

Stores encrypted Spreadsheet ID, Service Account Email, Service Account JSON private key, tab prefix, and sync interval for scheduled read-only backup mirroring. `Test connection` validates key formatting and credentials without leaking the private key.

## 4. MongoDB ↔ PostgreSQL NDJSON Migration (`/server/modules/data-migration.ts`)

- **Dry Run** (`POST /api/v1/system/data-connections/migrate/dry-run`): Computes per-collection record counts, deterministic SHA-256 digests, NDJSON line previews, and a rollback checklist without writing to the target database.
- **Execute** (`POST /api/v1/system/data-connections/migrate/execute`): Requires fresh SuperAdmin password re-authentication (`X-Reauth-Token`), acquires a distributed migration lock, takes an automatic pre-migration encrypted backup snapshot, streams NDJSON collections into the target store, and verifies SHA-256 parity.
