# Reports Specification

## Purpose
Generates attendance summaries, late arrival and early departure analytics, monthly summaries, payroll reports, asset valuation exports, and DuckDB-accelerated reporting reads.

## Requirements

### Requirement: Attendance analytics and exports
The system SHALL serve `/attendance/report`, `/attendance/late-arrivals`, `/attendance/early-departures`, `/attendance/monthly-summary`, and `/payroll/reports` scoped to the active company and user permissions.

#### Scenario: Attendance report freshness indicator
- **WHEN** `GET /api/v1/attendance/report` completes
- **THEN** the response includes `dataSource`, `dataAsOfUtc`, and `dataAsOfLabel` displayed as `"Data as of HH:MM"`

### Requirement: DuckDB ReportingStore sync and fallback
The system SHALL maintain a company-scoped DuckDB reporting copy (`rpt_attendance`, `rpt_punches`, `rpt_leave`, `rpt_overtime`, `rpt_headcount`, `rpt_watermarks`) when the main database is not DuckDB, read primary DuckDB directly when DuckDB is the main database, and fall back to the main database when stale or unavailable.

#### Scenario: Stale reporting copy
- **WHEN** a company's `rpt_watermarks` timestamp exceeds the max staleness threshold
- **THEN** reporting queries fall back to the main database and report `staleFallbackReason: 'stale'`

### Requirement: Synthetic performance benchmark
The system SHALL allow `SuperAdmin` users on `/settings/performance` to run a 200,000-row synthetic benchmark comparing main DB and DuckDB query times without touching real employee records and cleaning up temporary files afterward.

#### Scenario: Benchmark completion
- **WHEN** `POST /api/v1/system/performance/benchmark` finishes or errors
- **THEN** temporary benchmark files are cleaned up and only synthetic metrics are returned
