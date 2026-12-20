# Notifications and Email Specification

## Purpose
Handles in-app notifications, mobile push-token registration, and per-company SMTP email settings.

## Requirements

### Requirement: In-app notifications
The system SHALL provide notification listing endpoints for web (`/api/v1/notifications`) and mobile (`/notifications`, `/notifications/read`, `/notifications/push-token`) scoped to the authenticated user and company.

#### Scenario: Reading notifications
- **WHEN** an authenticated user fetches notifications
- **THEN** only notifications for that user and company are returned

### Requirement: Per-company SMTP configuration
The system SHALL store company email settings defaulting provider to `smtp` under Settings > Email (`/settings/email`) and avoid exposing plaintext SMTP credentials in responses (TO CONFIRM live SMTP send behavior and template coverage).

#### Scenario: Saving email settings
- **WHEN** an authorized admin updates email configuration on their company
- **THEN** settings persist scoped to `companyId`
