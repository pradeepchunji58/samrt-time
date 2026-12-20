# Employees Specification

## Purpose
Manages company-scoped employee records, directory search, sensitive field protection, profile update requests, and self-service employee views.

## Requirements

### Requirement: Tenant-scoped employee directory
The system SHALL list, search, create, and update employees strictly within the authenticated user's company and role scope.

#### Scenario: Employee search
- **WHEN** a user with `employees:read` searches `/teams/employees`
- **THEN** the system returns only matching employees belonging to the active company

### Requirement: Sensitive data masking
The system SHALL gate sensitive employee identifiers and unmasked phone numbers behind explicit permissions such as `employees:view_sensitive`.

#### Scenario: User without sensitive permission
- **WHEN** a user lacking sensitive view permission loads employee details
- **THEN** sensitive fields remain masked or omitted

### Requirement: Employee type classification
The system SHALL distinguish `TDC` and `Contractor` employee types (defaulting to `TDC`) for reporting and asset custody checks.

#### Scenario: Legacy employee record
- **WHEN** an employee record has no explicit `employeeType`
- **THEN** the system treats the employee as `TDC`

### Requirement: Self-service profile updates
The system SHALL allow employees to view their profile, documents, and attendance history and submit profile updates for HR review.

#### Scenario: Profile update submission
- **WHEN** an employee submits a profile change via `/my-space/profile`
- **THEN** the change is queued for review under `/teams/employees/profile-updates`
