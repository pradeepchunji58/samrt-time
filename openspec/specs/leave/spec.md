# Leave Specification

## Purpose
Covers the Leave portal module group and public holiday configuration used by attendance and bulk-attendance calendars.

## Requirements

### Requirement: Leave menu group gating
The system SHALL control visibility of the Leave menu group using feature flag `menu_leave` and module enablement on each company.

#### Scenario: Feature flag disabled
- **WHEN** `menu_leave` is disabled for a company
- **THEN** Leave entries are hidden from navigation for that company

### Requirement: Public holidays management
The system SHALL provide `/leave/public-holidays` gated by `scheduling:write` permissions for managing holiday dates reflected in attendance calendars.

#### Scenario: Holiday reflected in bulk calendar
- **WHEN** a public holiday is configured for a date
- **THEN** `GET /api/v1/attendance/bulk/calendar-meta` marks that date as a public holiday

### Requirement: Leave request and balance workflows
The system SHALL support full employee leave requests, approvals, and leave balance tracking (TO CONFIRM — currently only menu entries and public holidays are verified in backend routes).

#### Scenario: Pending leave workflow
- **WHEN** a user opens leave request/balance routes
- **THEN** current runtime behavior is TO CONFIRM
