# Field Activity Approvals Specification

## Purpose
Tracks outside-zone field activity punches and routes daily attendance records through project-scoped 1-stage or 2-stage approval workflows.

## Requirements

### Requirement: Outside-zone field activity submission
The system SHALL allow outside-zone punches to be categorized as field activity with reason notes and optional supporting attachments for manager review.

#### Scenario: Field activity flagged
- **WHEN** an employee submits an outside-zone punch under a policy requiring approval
- **THEN** the record appears in the approvals queue for assigned project reviewers

### Requirement: Project-scoped two-stage approvals
The system SHALL support configurable 1-stage or 2-stage daily attendance approval workflows scoped to assigned projects for `ProjectAdmin` and `ProjectManager` roles.

#### Scenario: Reviewer accesses another project
- **WHEN** a project-scoped reviewer attempts to approve a record outside their assigned projects
- **THEN** the system denies access
