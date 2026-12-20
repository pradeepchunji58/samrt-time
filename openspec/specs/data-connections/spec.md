# Data Connections Specification

## Purpose
Allows `SuperAdmin` operators to inspect, test, configure, and safely switch database adapters (DuckDB, Memory, PostgreSQL, MySQL, MongoDB) and Redis cache connectivity.

## Requirements

### Requirement: Supported database adapters and fallback
The system SHALL support `duckdb`, `memory`, `postgres`, `mysql`, and `mongo` behind the `DataStore` interface, using DuckDB (`@duckdb/node-api` optional dependency) as the default local store and falling back to `MemoryStore` with a warning if DuckDB cannot load.

#### Scenario: Missing optional DuckDB binary
- **WHEN** `@duckdb/node-api` fails to load at startup
- **THEN** the server starts cleanly using `MemoryStore` and surfaces a warning on `/settings/data-connections`

### Requirement: DuckDB security, queue, and backups
The system SHALL enforce DuckDB write serialization via a single queue, parallel reads, prepared statements everywhere, disabled external access and unsigned/auto extensions, batched `CHECKPOINT` in file mode, and compressed Document Vault backups keeping the last 7 archives.

#### Scenario: Restoring a DuckDB vault backup
- **WHEN** a `SuperAdmin` triggers restore from a listed `duckdb_backup` archive
- **THEN** the backup restores atomically inside a write transaction followed by `CHECKPOINT`

### Requirement: Verified database switching and health monitor
The system SHALL test target databases, inspect schema compatibility, require Adopt for compatible unbaselined tables, reject incompatible schemas, serialize switches via lock, and run periodic health checks including Redis status.

#### Scenario: Failed switch midway
- **WHEN** an error occurs during database migration/switch
- **THEN** the transaction rolls back, the lock releases, and the previously active database remains active

### Requirement: SuperAdmin access restriction
The system SHALL restrict DuckDB status, test, config, backup, restore, reporting-store rebuild, and performance benchmark endpoints to `SuperAdmin`.

#### Scenario: Non-SuperAdmin request
- **WHEN** a non-`SuperAdmin` calls any `/connections/duckdb/*` or `/system/performance/benchmark` route
- **THEN** the server responds with HTTP 403
