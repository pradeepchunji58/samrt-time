# Work Sites and Geofence Specification

## Purpose
Defines office and remote work sites together with circular and polygon geofence zones used to evaluate punch locations.

## Requirements

### Requirement: Work site management
The system SHALL allow authorized users to create, update, and list company-scoped work sites with coordinates, radius, and site type.

#### Scenario: Creating a work site
- **WHEN** a user with `worksites:write` creates a work site
- **THEN** the site is stored under the active company and available for geofencing and employee assignment

### Requirement: Circle and polygon geofences
The system SHALL evaluate GPS coordinates against active circle (Haversine) and polygon geofence zones with configurable outside-zone policies and maximum GPS accuracy thresholds.

#### Scenario: Outside-zone punch
- **WHEN** a punch occurs outside the assigned zone perimeter
- **THEN** the system applies the zone's `outsidePolicy` (`allow_and_flag` or `require_reason_and_approval`)

### Requirement: Geofence precheck
The system SHALL provide a side-effect-free mobile location precheck to test whether coordinates fall inside an authorized zone.

#### Scenario: Running location precheck
- **WHEN** a mobile client calls the geofence precheck endpoint
- **THEN** the system returns zone match status without recording an attendance punch
