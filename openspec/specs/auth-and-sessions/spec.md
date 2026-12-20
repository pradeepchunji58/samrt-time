# Auth and Sessions Specification

## Purpose
Authenticates users within a specific company tenant and manages server-side opaque sessions, CSRF tokens, lockouts, and device revocation.

## Requirements

### Requirement: Company-scoped password sign-in
The system SHALL authenticate users using a company code (or slug/ID), employee ID or email identifier, and password scoped strictly to that company.

#### Scenario: Valid credentials
- **WHEN** a user submits a valid company code, identifier, and password for an active account
- **THEN** the system creates a server-side session cookie, returns a CSRF token and principal profile, and clears prior lockout failures

#### Scenario: Cross-tenant or invalid credentials
- **WHEN** a user submits an unknown company code, mismatched tenant identifier, wrong password, or inactive account
- **THEN** the system rejects sign-in with HTTP 401 and generic code `INVALID_CREDENTIALS`

### Requirement: Lockout and sign-in policy enforcement
The system SHALL lock an account temporarily after repeated failed password attempts and enforce company-level email/employee-ID sign-in policies.

#### Scenario: Repeated failed attempts
- **WHEN** failed sign-in attempts reach the lockout threshold
- **THEN** the system responds with code `LOCKED` and a retry-after duration

### Requirement: Server-side sessions and CSRF
The system SHALL store opaque session identifiers hashed server-side with `HttpOnly` cookies, enforce idle and absolute expiry, and support listing and revoking active sessions.

#### Scenario: Session revocation
- **WHEN** an authenticated user logs out or revokes a session
- **THEN** the session is marked revoked and subsequent requests using it are rejected

### Requirement: Password reset and forced change
The system SHALL support temporary passwords requiring a password change and authenticated password updates.

#### Scenario: Password change request
- **WHEN** a user provides the incorrect current password while changing passwords
- **THEN** the system rejects the request with HTTP 401 and `INVALID_CREDENTIALS`
