# Bulk Attendance Specification

## Purpose
Enables HR and project-scoped managers to mark or update attendance for multiple employees across multiple days in a single grid workflow.

## Requirements

### Requirement: Feature-flagged and scoped bulk access
The system SHALL gate `/attendance/bulk` behind feature flag `bulk_attendance` and permission `attendance.bulk`, limiting `ProjectAdmin` and `ProjectManager` users to assigned projects.

#### Scenario: Employee attempts access
- **WHEN** an `Employee` navigates to `/attendance/bulk`
- **THEN** access is denied

### Requirement: Calendar metadata and future-date rules
The system SHALL expose weekly offs, public holidays, month locks, and future-date markers via `GET /api/v1/attendance/bulk/calendar-meta` and block future entries unless `allowFutureBulkAttendance` is enabled.

#### Scenario: Locked month cell
- **WHEN** a user tries to overwrite a date in a locked month
- **THEN** the save is rejected for that employee-day

### Requirement: Transactional save with overwrite history
The system SHALL process `POST /api/v1/attendance/bulk/save` with idempotency deduplication, rules-engine recalculation, `"Manual (Bulk)"` source attribution, non-destructive overwrite history (`supersededAtUtc`), audit logging, and reporting-store sync trigger.

#### Scenario: Re-saving an existing mark
- **WHEN** `Overwrite recorded` is enabled and an existing record is replaced
- **THEN** the prior record is preserved with `supersededAtUtc` set and an `attendance.bulk_saved` audit entry is appended
