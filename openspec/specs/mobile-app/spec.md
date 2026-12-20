# Mobile App Specification

## Purpose
Provides mobile API endpoints, an in-browser mobile emulator, APK release distribution, push-token registration, and mobile notifications.

## Requirements

### Requirement: Mobile authentication and self-service API
The system SHALL expose mobile login, profile, password change, attendance punch, geofence precheck, and location ping routes under `server/routes/mobile-router.ts`.

#### Scenario: Invalid mobile login
- **WHEN** a mobile client sends invalid credentials
- **THEN** the server responds with HTTP 401 and generic `INVALID_CREDENTIALS`

### Requirement: Mobile release packaging and distribution
The system SHALL store uploaded Android release ZIP archives via Document Vault (`mobile_release`) and serve mobile app info and downloads under `/settings/mobile-application`.

#### Scenario: Android package build
- **WHEN** `scripts/package-mobile.ps1` builds the Android distribution ZIP
- **THEN** the archive contains only the compiled APK file (and excludes `openspec/`)

### Requirement: Mobile emulator controls
The system SHALL provide `/settings/mobile-emulator` and respect each company's `allowEmulatorPunches` setting.

#### Scenario: Emulator punches disabled
- **WHEN** `allowEmulatorPunches` is false for a company
- **THEN** simulated emulator punches are disallowed (TO CONFIRM exact error response)
