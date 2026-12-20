# Shifts and Roster Specification

## Purpose
Defines working shift templates (including overnight shifts) and monthly shift roster assignments per employee.

## Requirements

### Requirement: Working shift catalog
The system SHALL allow authorized users to create and manage day and overnight shifts with grace minutes, overtime rules, effective dates, and CSV import/export under `/attendance/shifts`.

#### Scenario: Overnight shift calculation
- **WHEN** a shift crosses midnight
- **THEN** duration and boundary calculations handle the next-day end time

### Requirement: Monthly shift roster
The system SHALL support per-employee monthly shift assignments, off-day marks, repeat patterns, and draft/publish workflows under `/attendance/shift-roster`.

#### Scenario: Publishing a roster
- **WHEN** an authorized scheduler publishes a draft roster
- **THEN** assignments become active and notifications are triggered (TO CONFIRM notification channel details)
