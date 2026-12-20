# Assets Specification

## Purpose
Manages enterprise assets, dynamic category schemas, custody handovers, public QR landing pages, physical audits, valuation reports, requests, and asset documents.

## Requirements

### Requirement: Asset configuration and catalog
The system SHALL store company-scoped asset numbering patterns, depreciation settings, warranty thresholds, categories with dynamic spec fields, project locations, contractors, handover templates, and 16-field QR visibility matrices under `/assets/configuration`.

#### Scenario: Updating QR visibility
- **WHEN** an authorized user with `assets:manage_qr_visibility` modifies QR visibility rules
- **THEN** public QR responses reflect the updated tier and field visibility settings

### Requirement: Asset register, detail, and public QR
The system SHALL support asset listing, search, CSV import/export, bulk actions, QR label printing, 6-tab detail views (`/assets/detail/:id`), and rate-limited `noindex` public QR pages (`/qr/asset/:token`).

#### Scenario: Disabled or retired QR token
- **WHEN** a visitor opens a public QR token for a disabled or retired asset
- **THEN** the system returns a uniform unavailable response without leaking PII

### Requirement: Deploy, handover, and custody guard
The system SHALL require a `TDC` employee as the primary custodian on handovers, support optional secondary custodians, require `assets:approve_transfer` for incomplete-asset overrides, support signed copy upload and A4 printing, and apply the configured employee project-move custody guard.

#### Scenario: Handover with Contractor primary custodian
- **WHEN** a user attempts to deploy an asset with a `Contractor` employee as the primary custodian
- **THEN** the system rejects the handover

### Requirement: Physical audits, reports, vault, log, and requests
The system SHALL provide barcode/QR audit cycles (`/assets/audit`), valuation and warranty reports (`/assets/reports/valuation`, `/assets/reports/warranty`), an Asset Document Vault hub, a read-only system log, and an asset request workflow.

#### Scenario: Viewing financial asset values
- **WHEN** a user without `assets:view_value` opens the asset dashboard or valuation report
- **THEN** financial value figures are withheld
