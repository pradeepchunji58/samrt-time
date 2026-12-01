# Adding a New Database Adapter

Smart Attendance isolates all persistence driver dependencies inside `internal/platform/adapters/<db>` and `internal/modules/<module>/adapters/<db>`. Domain entities, services, and HTTP handlers never import database drivers, BSON/SQL tags, or ObjectID types.

## 1. Architecture Guarantees

1. **String UUIDv7 IDs**: All entity primary keys and foreign keys (`id`, `companyId`, `userId`, `workSiteId`, `employeeId`) are opaque UUIDv7 strings generated via `internal/platform/id`.
2. **Non-Skippable Tenant Scoping**: Every tenant-owned repository method must call `tenant.RequireCompanyID(ctx)` (and `tenant.AssertRecordOwned(ctx, rec.CompanyID)` when validating decoded rows). Queries missing a tenant context fail with `tenant.ErrMissingCompanyID`.
3. **Database-Neutral Queries**: Use `internal/platform/query` (`Filter`, `Sort`, `CursorPage`, `Options`, `PageResult[T]`) for filtering, sorting, and cursor pagination. Cursors are base64url-encoded opaque strings decoded via `query.DecodeCursor`.
4. **Transactions via UnitOfWork**: Services invoke `uow.UnitOfWork.Do(ctx, fn)`. Driver-specific transaction/session handles stay inside the `ctx` passed to adapters (see `internal/platform/uow/mongo_uow.go`).

## 2. Step-by-Step Guide (Example: PostgreSQL)

### Step 1: Implement Platform Adapter Primitives
1. **Query Translator** (`internal/platform/adapters/postgres/query.go`):
   - Translate `query.Options` (`OpEq`, `OpIn`, `OpGte`, `OpLte`, `OpContains`) and `CursorPage` into parameterized SQL `WHERE`, `ORDER BY`, and `LIMIT` clauses. Never interpolate field names or values without an allow-listed column map.
2. **UnitOfWork** (`internal/platform/uow/postgres.go`):
   - Implement `uow.UnitOfWork` (`Do(ctx, fn)`), starting a `BEGIN` / `COMMIT` / `ROLLBACK` transaction stored in `context.Context`.
3. **Migration Store** (`internal/platform/migrations/postgres.go`):
   - Implement `migrations.Store` (`EnsureTable`, `Applied`, `Record`) backed by a `schema_migrations` table keyed by `(module_id, version)`.

### Step 2: Implement Module Repository Adapters
For each module under `internal/modules/<name>/`:
1. Create `internal/modules/<name>/adapters/postgres/repo.go`.
2. Implement the exact interface defined in `internal/modules/<name>/repository/repository.go`:
   - `companies`: `CompanyRepository`
   - `auth`: `UserRepository` & `RefreshTokenRepository`
   - `worksites`: `WorkSiteRepository`
   - `employees`: `EmployeeRepository`
   - `attendance`: `AttendanceRepository`
   - `audit`: `AuditRepository` (including `Append` and `Query(ctx, query.Options)`)
   - `hello`: `HelloRepository`
3. Enforce `tenant.RequireCompanyID(ctx)` on every query, insert, and update, and add `(company_id, ...)` composite indexes in `EnsureIndexes` / module migrations.

### Step 3: Wire into the Persistence Factory & Config
1. Add the new adapter name (e.g. `"postgres"`) and connection string env var (e.g. `POSTGRES_DSN`) to `internal/platform/config/config.go`.
2. Add a `case "postgres":` branch to `persistence.NewStoreSet(...)` in `internal/platform/persistence/factory.go`.
3. Update `cmd/server/main.go` to open the driver pool when `cfg.DBAdapter == "postgres"` and pass it to `persistence.NewStoreSet`.
4. Switching databases requires only setting `DB_ADAPTER=postgres` (and `POSTGRES_DSN=...`).

### Step 4: Pass the Shared Contract Tests
Update each `internal/modules/<name>/repository/contract_test.go` to run the shared `run*Contract(t, repo)` helper against the new adapter (gated by `POSTGRES_DSN`), verifying:
- CRUD and query/cursor pagination parity with `adapters/memory` and `adapters/mongo`
- Missing-tenant rejection (`tenant.ErrMissingCompanyID`)
- Cross-tenant isolation (`company A` records are unreadable/unlisted by `company B`)

### Step 5: Migrate Data with Neutral JSON Lines (`cmd/dbtool`)
Use `internal/platform/migrationio` and `cmd/dbtool` to move data between databases without driver lock-in:

```bash
# Export a single tenant or all tenants to neutral JSON Lines (.jsonl)
go run ./cmd/dbtool --mode=export --file=backup.jsonl --company-id=<uuid>

# Import into the target database (supports streaming line-by-line)
go run ./cmd/dbtool --mode=import --file=backup.jsonl
```

Each line in the JSONL stream is a self-describing `migrationio.Record` (`{ "collection", "companyId", "id", "data" }`).
