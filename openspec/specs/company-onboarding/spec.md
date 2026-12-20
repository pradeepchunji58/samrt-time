# Company Onboarding Specification

## Purpose
Handles first-run workspace setup, tenant company creation, branding configuration, and company-level operational policies.

## Requirements

### Requirement: First-run setup wizard gating
The system SHALL expose a token-gated setup wizard when enabled on an empty non-ephemeral database and lock it once setup completes or users exist.

#### Scenario: Ephemeral local store boot
- **WHEN** the server starts in memory mode or DuckDB memory mode with the setup wizard disabled
- **THEN** the system seeds the default `DEMO` and `TDC` companies and accounts and marks the setup token locked

#### Scenario: Empty persistent database in setup mode
- **WHEN** the setup wizard is enabled and zero users exist
- **THEN** `/api/v1/setup/status` reports `needsSetup: true` and requires the one-time setup token

### Requirement: Company branding and profile settings
The system SHALL allow authorized administrators to update company name, Arabic name, code, logo, timezone, weekend days, retention settings, and enabled modules scoped to their company.

#### Scenario: Public branding lookup
- **WHEN** the login screen queries public branding by company code
- **THEN** the system returns the matching company's public app name and logo metadata without exposing secrets
