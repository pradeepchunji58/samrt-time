# Attendance Punch Specification

## Purpose
Records employee check-ins and check-outs from allowed channels with timezone, shift, geofence, and early checkout policy evaluation.

## Requirements

### Requirement: Allowed punch source enforcement
The system SHALL enforce company-configured `allowedPunchSources` (`web`, `mobile`, `qr`) and optional emulator punch settings.

#### Scenario: Disallowed punch channel
- **WHEN** an employee attempts to punch from a disabled channel
- **THEN** the system rejects the punch

### Requirement: Attendance calculation and UTC storage
The system SHALL store punch timestamps in UTC (`checkInUtc`, `checkOutUtc`) and compute worked duration, late flags, early departure, and overtime using company/shift policies.

#### Scenario: Standard check-in and check-out
- **WHEN** an employee completes a check-in and check-out pair
- **THEN** both UTC timestamps are persisted and worked minutes are calculated

### Requirement: Early checkout reason policy
The system SHALL enforce the company's `earlyCheckoutReasonMode` policy when an employee checks out early.

#### Scenario: Missing required reason
- **WHEN** `earlyCheckoutReasonMode` requires a reason and none is submitted
- **THEN** the punch is rejected pending a valid reason (TO CONFIRM exact error code)
