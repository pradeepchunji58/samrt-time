# Onboarding and Offboarding Specification

## Purpose
Manages candidate invitations, activation-code onboarding with document upload and HR review, and reserves the Offboarding module entry.

## Requirements

### Requirement: Invitation allowlist and activation
The system SHALL let HR create onboarding invitations (individually or via CSV) with normalized email/mobile, National ID/Iqama/Passport validation, and single-use hashed activation codes.

#### Scenario: Activating an invitation
- **WHEN** a candidate submits a valid invitation link token and activation code
- **THEN** the system issues a restricted onboarding session for completing details and uploading documents

### Requirement: Onboarding document upload and HR review
The system SHALL validate onboarding file uploads (MIME allowlist and 5 MB cap) and route completed submissions to HR for approval, rejection, or changes requested.

#### Scenario: Unsupported onboarding file type
- **WHEN** a candidate uploads a file outside JPEG, PNG, WEBP, or PDF
- **THEN** `LocalFileStorage.put` rejects the upload

### Requirement: Offboarding module flag
The system SHALL gate the `/offboarding/dashboard` menu entry behind feature flag `menu_offboarding` and permission `offboarding:read` (full offboarding backend workflows are TO CONFIRM).

#### Scenario: Offboarding disabled
- **WHEN** `menu_offboarding` is disabled on a company
- **THEN** Offboarding menu entries are hidden from navigation
