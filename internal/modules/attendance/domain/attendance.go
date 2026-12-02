package domain

import (
	"context"
	"errors"
	"time"
)

var (
	ErrRecordNotFound   = errors.New("attendance record not found")
	ErrAlreadyCheckedIn = errors.New("employee already has an open check-in")
	ErrNoOpenCheckIn    = errors.New("no open attendance session to check out")
	ErrInvalidPunch     = errors.New("invalid attendance punch parameters")
	ErrMonthLocked      = errors.New("payroll month is locked for changes")
)

type PunchMode string

const (
	ModeOfficeGeofence    PunchMode = "office_geofence"
	ModeRemoteNoBiometric PunchMode = "remote_no_biometric"
)

type AttendanceStatus string

const (
	StatusOnTime      AttendanceStatus = "on_time"
	StatusLate        AttendanceStatus = "late"
	StatusWeekendWork AttendanceStatus = "weekend_work"
	StatusCheckedOut  AttendanceStatus = "checked_out"
)

type ApprovalStatus string

const (
	ApprovalAutoVerified  ApprovalStatus = "auto_verified"
	ApprovalPendingReview ApprovalStatus = "pending_review"
	ApprovalApproved      ApprovalStatus = "approved"
	ApprovalRejected      ApprovalStatus = "rejected"
)

type PunchAction string

const (
	ActionCheckIn    PunchAction = "check_in"
	ActionCheckOut   PunchAction = "check_out"
	ActionBreakStart PunchAction = "break_start"
	ActionBreakEnd   PunchAction = "break_end"
)

type PunchSourceType string

const (
	SourceWeb       PunchSourceType = "web"
	SourceMobile    PunchSourceType = "mobile"
	SourceManual    PunchSourceType = "manual"
	SourceBiometric PunchSourceType = "device"
)

// PunchSource abstracts future hardware/kiosk/QR collectors into normalized raw punches.
type PunchSource interface {
	ID() string
	Normalize(ctx context.Context, raw RawPunchEvent) (RawPunchEvent, error)
}

type WebMobilePunchSource struct{}

func (WebMobilePunchSource) ID() string { return "web_mobile" }
func (WebMobilePunchSource) Normalize(_ context.Context, raw RawPunchEvent) (RawPunchEvent, error) {
	if raw.Source == "" {
		raw.Source = SourceWeb
	}
	return raw, nil
}

type DailyStatus string

const (
	DailyPresent      DailyStatus = "Present"
	DailyLate         DailyStatus = "Late"
	DailyEarlyLeave   DailyStatus = "EarlyLeave"
	DailyHalfDay      DailyStatus = "HalfDay"
	DailyAbsent       DailyStatus = "Absent"
	DailyMissingPunch DailyStatus = "MissingPunch"
	DailyOnLeave      DailyStatus = "OnLeave"
	DailyHoliday      DailyStatus = "Holiday"
	DailyWeeklyOff    DailyStatus = "WeeklyOff"
)

type AttendanceRecord struct {
	ID             string           `json:"id" bson:"_id"`
	CompanyID      string           `json:"companyId" bson:"companyId"`
	EmployeeID     string           `json:"employeeId" bson:"employeeId"`
	EmployeeName   string           `json:"employeeName" bson:"employeeName"`
	WorkSiteID     string           `json:"workSiteId" bson:"workSiteId"`
	WorkSiteName   string           `json:"workSiteName" bson:"workSiteName"`
	SiteTimezone   string           `json:"siteTimezone" bson:"siteTimezone"`
	CheckInUTC     time.Time        `json:"checkInUtc" bson:"checkInUtc"`
	CheckOutUTC    *time.Time       `json:"checkOutUtc,omitempty" bson:"checkOutUtc,omitempty"`
	Mode           PunchMode        `json:"mode" bson:"mode"`
	Status         AttendanceStatus `json:"status" bson:"status"`
	ApprovalStatus ApprovalStatus   `json:"approvalStatus" bson:"approvalStatus"`
	DistanceMeters *float64         `json:"distanceMeters,omitempty" bson:"distanceMeters,omitempty"`
	RemoteNote     string           `json:"remoteNote" bson:"remoteNote"`
	WorkedMinutes  int              `json:"workedMinutes" bson:"workedMinutes"`
	BreakMinutes   int              `json:"breakMinutes" bson:"breakMinutes"`
	OvertimeMins   int              `json:"overtimeMinutes" bson:"overtimeMinutes"`
	RiskFlags      []string         `json:"riskFlags,omitempty" bson:"riskFlags,omitempty"`
	AutoClosed     bool             `json:"autoClosed,omitempty" bson:"autoClosed,omitempty"`
	ReviewedBy     string           `json:"reviewedBy,omitempty" bson:"reviewedBy,omitempty"`
	ReviewedAtUTC  *time.Time       `json:"reviewedAtUtc,omitempty" bson:"reviewedAtUtc,omitempty"`
}

// RawPunchEvent is an append-only immutable punch record deduplicated by companyId+idempotencyKey.
type RawPunchEvent struct {
	ID             string          `json:"id" bson:"_id"`
	CompanyID      string          `json:"companyId" bson:"companyId"`
	EmployeeID     string          `json:"employeeId" bson:"employeeId"`
	WorkSiteID     string          `json:"workSiteId" bson:"workSiteId"`
	WorkDate       string          `json:"workDate" bson:"workDate"` // YYYY-MM-DD in site timezone
	Action         PunchAction     `json:"action" bson:"action"`
	Source         PunchSourceType `json:"source" bson:"source"`
	ServerTimeUTC  time.Time       `json:"serverTimeUtc" bson:"serverTimeUtc"`
	DeviceTimeUTC  *time.Time      `json:"deviceTimeUtc,omitempty" bson:"deviceTimeUtc,omitempty"`
	Latitude       *float64        `json:"latitude,omitempty" bson:"latitude,omitempty"`
	Longitude      *float64        `json:"longitude,omitempty" bson:"longitude,omitempty"`
	AccuracyMeters float64         `json:"accuracyMeters,omitempty" bson:"accuracyMeters,omitempty"`
	DeviceID       string          `json:"deviceId,omitempty" bson:"deviceId,omitempty"`
	PhotoBase64    string          `json:"photoBase64,omitempty" bson:"photoBase64,omitempty"`
	Note           string          `json:"note,omitempty" bson:"note,omitempty"`
	IdempotencyKey string          `json:"idempotencyKey,omitempty" bson:"idempotencyKey,omitempty"`
	RiskFlags      []string        `json:"riskFlags,omitempty" bson:"riskFlags,omitempty"`
	GeofenceInside *bool           `json:"geofenceInside,omitempty" bson:"geofenceInside,omitempty"`
	DistanceMeters *float64        `json:"distanceMeters,omitempty" bson:"distanceMeters,omitempty"`
}

type CalculationHistoryEntry struct {
	Version       int         `json:"version" bson:"version"`
	Status        DailyStatus `json:"status" bson:"status"`
	WorkedMinutes int         `json:"workedMinutes" bson:"workedMinutes"`
	BreakMinutes  int         `json:"breakMinutes" bson:"breakMinutes"`
	OvertimeMins  int         `json:"overtimeMinutes" bson:"overtimeMinutes"`
	Reason        string      `json:"reason" bson:"reason"`
	ActorUserID   string      `json:"actorUserId" bson:"actorUserId"`
	AtUTC         time.Time   `json:"atUtc" bson:"atUtc"`
}

type DailySummary struct {
	ID              string                    `json:"id" bson:"_id"`
	CompanyID       string                    `json:"companyId" bson:"companyId"`
	EmployeeID      string                    `json:"employeeId" bson:"employeeId"`
	EmployeeName    string                    `json:"employeeName" bson:"employeeName"`
	Date            string                    `json:"date" bson:"date"` // YYYY-MM-DD
	Timezone        string                    `json:"timezone" bson:"timezone"`
	Status          DailyStatus               `json:"status" bson:"status"`
	FirstInUTC      *time.Time                `json:"firstInUtc,omitempty" bson:"firstInUtc,omitempty"`
	LastOutUTC      *time.Time                `json:"lastOutUtc,omitempty" bson:"lastOutUtc,omitempty"`
	WorkedMinutes   int                       `json:"workedMinutes" bson:"workedMinutes"`
	BreakMinutes    int                       `json:"breakMinutes" bson:"breakMinutes"`
	OvertimeMinutes int                       `json:"overtimeMinutes" bson:"overtimeMinutes"`
	LateMinutes     int                       `json:"lateMinutes" bson:"lateMinutes"`
	EarlyLeaveMins  int                       `json:"earlyLeaveMinutes" bson:"earlyLeaveMinutes"`
	NeedsReview     bool                      `json:"needsReview" bson:"needsReview"`
	AutoClosed      bool                      `json:"autoClosed" bson:"autoClosed"`
	LockedForPayroll bool                     `json:"lockedForPayroll" bson:"lockedForPayroll"`
	History         []CalculationHistoryEntry `json:"history" bson:"history"`
	UpdatedAtUTC    time.Time                 `json:"updatedAtUtc" bson:"updatedAtUtc"`
}

type MonthLock struct {
	ID           string    `json:"id" bson:"_id"`
	CompanyID    string    `json:"companyId" bson:"companyId"`
	YearMonth    string    `json:"yearMonth" bson:"yearMonth"` // YYYY-MM
	Locked       bool      `json:"locked" bson:"locked"`
	LockedBy     string    `json:"lockedBy" bson:"lockedBy"`
	LockedAtUTC  time.Time `json:"lockedAtUtc" bson:"lockedAtUtc"`
}

type LeaveEntry struct {
	ID         string `json:"id" bson:"_id"`
	CompanyID  string `json:"companyId" bson:"companyId"`
	EmployeeID string `json:"employeeId" bson:"employeeId"`
	StartDate  string `json:"startDate" bson:"startDate"` // YYYY-MM-DD
	EndDate    string `json:"endDate" bson:"endDate"`     // YYYY-MM-DD
	LeaveType  string `json:"leaveType" bson:"leaveType"` // Annual | Sick | Unpaid
}
