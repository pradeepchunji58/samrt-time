# Roles and Permissions Specification

## Purpose
Manages built-in and custom company roles plus a page-level permission matrix enforced on both server routes and navigation filtering.

## Requirements

### Requirement: Built-in and custom roles
The system SHALL manage built-in roles (`SuperAdmin`, `CompanyAdmin`, `HR`, `ProjectAdmin`, `ProjectManager`, `Employee`, `AssetManager`, `StoreKeeper`, `ProjectITAdmin`, `DepartmentHead`, `Auditor`, `User`) and company custom roles with active/retired status.

#### Scenario: Deleting a custom role
- **WHEN** an admin tries to delete a role that still has assigned accounts or is built-in
- **THEN** the system rejects the deletion

### Requirement: Permission matrix cascading and lockout guard
The system SHALL enforce View/Add/Edit/Delete and extra action toggles under `/settings/roles-access`, prevent `CompanyAdmin` lockout on Roles & Permissions, and record audit entries for every change.

#### Scenario: Disabling View permission
- **WHEN** an admin disables `View` for a page cell in the matrix
- **THEN** `Add`, `Edit`, `Delete`, and extra action flags for that cell are automatically cleared

### Requirement: Server-side single source of truth
The system SHALL filter menus via `GET /api/v1/auth/me` and enforce route authorization via `GET /api/v1/menu/authorize` and API middleware using the active role matrix and feature flags.

#### Scenario: Unauthorized route request
- **WHEN** a user lacks the required permission or module flag for an endpoint
- **THEN** the server rejects the request with HTTP 403
