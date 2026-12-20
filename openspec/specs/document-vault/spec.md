# Document Vault Specification

## Purpose
Provides per-company configurable document storage with encrypted credentials across built-in storage, Cloudflare R2, Google Drive, and Microsoft OneDrive.

## Requirements

### Requirement: Per-company provider selection
The system SHALL allow `SuperAdmin` or the owning company's `CompanyAdmin` (when `featureFlags.documentVault` is enabled) to configure and activate `builtin`, `r2`, `google_drive`, or `onedrive` storage independently per company.

#### Scenario: Cross-tenant or unauthorized configuration attempt
- **WHEN** a lower role or a `CompanyAdmin` from another company attempts to edit vault settings
- **THEN** the system responds with HTTP 403

### Requirement: Encrypted provider secrets
The system SHALL encrypt external provider credentials at rest using AES-256-GCM with versioned keys and never return plaintext secrets in API responses or audit logs.

#### Scenario: Reading vault configuration
- **WHEN** an authorized admin fetches Document Vault settings
- **THEN** secret values are omitted or redacted

### Requirement: Fail-closed uploads and non-breaking switches
The system SHALL validate file type, extension, magic bytes, and size limits for user uploads, record each document's originating `provider` and `providerRef`, and fail loudly if the active external provider fails.

#### Scenario: External provider failure on upload
- **WHEN** an active external provider rejects an upload or is unreachable
- **THEN** the upload fails with an error and does not silently fall back to local disk

#### Scenario: Switching active provider
- **WHEN** a company switches from one provider to another
- **THEN** new uploads go to the new provider while existing documents remain downloadable from their recorded provider

### Requirement: System archive separation
The system SHALL allow internal system archives (`mobile_release` ZIP and `duckdb_backup` gzip) only for designated internal document types without relaxing user upload allow-lists.

#### Scenario: User uploads a gzip file
- **WHEN** a user uploads an `application/gzip` file as a regular employee document
- **THEN** the upload is rejected
