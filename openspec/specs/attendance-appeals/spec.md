# Attendance Appeals Specification

## Purpose
Allows employees to contest attendance records and enables authorized reviewers to approve or reject appeals within company lookback limits.

## Requirements

### Requirement: Appeal lookback and approval stages
The system SHALL enforce company settings `appealMaxDaysBack` (default 7 days) and `appealTwoStageApproval` on submitted attendance appeals.

#### Scenario: Submitting an appeal outside lookback window
- **WHEN** an employee appeals a date older than `appealMaxDaysBack`
- **THEN** the request is rejected (TO CONFIRM exact error code)

### Requirement: Appeal review queue
The system SHALL restrict `/attendance/appeals` review actions to users holding `attendance:appeals_approve` scoped to the active company and assigned projects.

#### Scenario: Approving an appeal
- **WHEN** an authorized reviewer approves an appeal
- **THEN** the appeal decision is recorded and persisted in the company's audit log
