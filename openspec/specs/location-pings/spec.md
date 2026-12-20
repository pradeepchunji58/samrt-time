# Location Pings Specification

## Purpose
Ingests, stores, queries, and enforces retention on employee GPS location pings for live monitoring across all database adapters.

## Requirements

### Requirement: Tenant-scoped ping ingestion and storage
The system SHALL ingest mobile GPS pings via the `/location-pings` route, store them in the `location_pings` table/collection scoped by `companyId` with `capturedAtUtc` and `receivedAtUtc`, and respect each company's `locationTrackingEnabled` setting.

#### Scenario: Storing a location ping
- **WHEN** an authenticated mobile client submits coordinates to `/location-pings`
- **THEN** the ping is recorded with employee ID, work site ID, coordinates, accuracy, inside-zone flag, and UTC timestamps

### Requirement: Retention cleanup
The system SHALL prune expired location pings older than the company's `locationRetentionDays` (default 30 days).

#### Scenario: Daily retention check
- **WHEN** location pings fall before the retention cutoff timestamp
- **THEN** expired pings for that company are eligible for deletion from `location_pings`
