# Projects Specification

## Purpose
Provides project-scoped live monitoring, roll-call visibility, and project timesheets built on top of work sites.

## Requirements

### Requirement: Project-scoped visibility
The system SHALL limit `ProjectAdmin`, `ProjectManager`, and `ProjectITAdmin` users to their assigned project/work-site IDs across monitoring, attendance, and asset views.

#### Scenario: Project selector filtering
- **WHEN** a project-scoped user opens `/projects/dashboard`
- **THEN** only assigned projects and their attendance monitoring events appear

### Requirement: Timesheets view
The system SHALL expose `/projects/timesheets` gated by `menu_projects` and module permissions for reviewing project attendance hours.

#### Scenario: Feature flag disabled
- **WHEN** `menu_projects` is disabled for a company
- **THEN** Projects menu entries are hidden from navigation
