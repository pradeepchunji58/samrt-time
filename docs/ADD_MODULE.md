# How to Add a Module

Every feature in Smart Attendance lives in `/internal/modules/<name>` and implements the single `module.Module` interface defined in `/internal/platform/module/module.go`. Look at `/internal/modules/hello` as the minimal reference implementation.

## 1. Directory Layout

```text
internal/modules/<name>/
├── domain/          # Pure Go structs and domain errors (NO mongo/bson imports, UUIDv7 string IDs)
├── repository/      # Repository interfaces + shared contract_test.go
├── adapters/
│   ├── memory/      # In-memory implementation passing contract_test.go
│   └── mongo/       # MongoDB implementation with BSON structs and EnsureIndexes()
├── events/          # Domain event name constants published to events.Bus
├── service/         # Business logic using tenant.RequireCompanyID(ctx) and uow.UnitOfWork
├── http/            # chi HTTP handlers guarded by security.RequirePermission(...)
└── module.go        # Implements module.Module
```

## 2. Rules Every Module Must Follow

1. **No cross-module collection reads**: Only communicate with other modules via exported Go service interfaces or `events.Bus` domain events.
2. **No database driver in `domain` or `service`**: Keep `bson` tags, `ObjectID`, and `go.mongodb.org/mongo-driver` strictly inside `adapters/mongo`. Use UUIDv7 strings (`internal/platform/id`).
3. **Tenant isolation**: Every repository query and mutation must call `tenant.RequireCompanyID(ctx)` and filter by `companyId`.
4. **Shared repository contract test**: Put a contract test suite in `repository/contract_test.go` that tests tenant isolation and core CRUD behavior against `adapters/memory` (and `adapters/mongo` when `MONGODB_URI` is configured).
5. **Time & Security**: Store timestamps in UTC (`time.Time` / RFC 3339). Never log passwords, tokens, national ID, mobile numbers, or coordinates. Encrypt sensitive PII with `crypto.FieldCipher`.

## 3. Implement `module.Module`

Implement the `module.Module` interface in `internal/modules/<name>/module.go`:
- `ID()`: unique lowercase identifier (e.g., `"hello"`).
- `Dependencies()`: slice of module IDs that must initialize/migrate before this module (topologically sorted by `module.NewRegistry`).
- `Permissions()`: permission codes registered for RBAC checks (`"<name>:read"`, `"<name>:write"`).
- `MenuEntries()`: sidebar menu entries returned by `GET /api/v1/auth/me` when the module is enabled for the active company and the user holds the required permission.
- `SettingsSchema()`: optional per-company configuration fields.
- `Migrations()`: index creation or setup migrations run at startup.
- `EventSubscriptions(bus)`: subscribe to domain events from other modules.
- `RegisterRoutes(r)`: mount `chi` routes under `/api/v1`.

## 4. Register in One Place

1. Wire the repository, service, and module in `/internal/app/registry.go` and pass it into `module.NewRegistry(...)`.
2. Add the module ID to default `EnabledModules` in `/internal/modules/companies/service/service.go` (if enabled by default for new companies).
3. Add permissions for the applicable roles in `/internal/platform/security/jwt.go` (`RolePermissions`).
4. Update `/api/openapi.yaml` with the new endpoints and schemas.

## 5. Frontend Integration

1. Add translations to `/src/i18n/translations.ts` (`en` and `ar`).
2. Add API client methods in `/src/api/client.ts`.
3. Create `/src/pages/<Name>Page.tsx` using only CSS variables (`/src/styles/tokens.css`) and CSS Modules (`*.module.css`).
4. Mount the route in `/src/App.tsx` wrapped in `<RouteGuard moduleId="<name>" permission="<name>:read">`.
5. Note: When a module is disabled for a company via `PATCH /api/v1/companies/{companyId}/settings`, `GET /api/v1/auth/me` automatically omits its menu entries and the backend returns `404` on all of its routes.
