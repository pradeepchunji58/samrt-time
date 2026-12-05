package domain

import (
	"context"
	"errors"
	"time"
)

var (
	ErrRecordNotFound           = errors.New("attendance record not found")
	ErrAlreadyCheckedIn         = errors.New("employee already has an open check-in")
	ErrNoOpenCheckIn            = errors.New("no open attendance session to check out")
	ErrInvalidPunch             = errors.New("invalid attendance punch parameters")
	ErrMonthLocked              = errors.New("payroll month is locked for changes")
	ErrPayrollDayLocked         = errors.New("day is locked after final approval; provide a correction reason")
	ErrCorrectionReasonRequired = errors.New("a written reason is required to modify a locked day")
	ErrReturnCommentRequired    = errors.New("a comment is required when returning a record")
	ErrRejectReasonRequired     = errors.New("a reason is required when rejecting a record")
	ErrWebPunchBlocked          = errors.New("Open the Workspace app to punch")
	ErrFieldActivityNotFound    = errors.New("field activity request not found")
	ErrFieldActivityRequired    = errors.New("outside geofence zone: field activity category and comment are required")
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

// R7 1- or 2-stage daily attendance approval lifecycle states.
type DailyApprovalState string

const (
	ApprovalStatePending                  DailyApprovalState = "Pending"
	ApprovalStateApprovedByProjectAdmin   DailyApprovalState = "Approved by Project Admin"
	ApprovalStateApprovedByProjectManager DailyApprovalState = "Approved by Project Manager"
	ApprovalStateRejected                 DailyApprovalState = "Rejected"
	ApprovalStateReturned                 DailyApprovalState = "Returned"
)

type FieldActivityCategory string

const (
	FieldCatVisit      FieldActivityCategory = "Field visit"
	FieldCatGovOffice  FieldActivityCategory = "Government office"
	FieldCatClientSite FieldActivityCategory = "Client site"
	FieldCatOther      FieldActivityCategory = "Other"
)

type FieldActivityStatus string

const (
	FieldStatusPending  FieldActivityStatus = "Pending"
	FieldStatusApproved FieldActivityStatus = "Approved"
	FieldStatusRejected FieldActivityStatus = "Rejected"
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
	DailyOnDutyField  DailyStatus = "OnDutyOutside"
	DailyUnapproved   DailyStatus = "Unapproved"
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
	Source         PunchSourceType  `json:"source" bson:"source"`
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
	EmployeeName   string          `json:"employeeName,omitempty" bson:"employeeName,omitempty"`
	WorkSiteID     string          `json:"workSiteId" bson:"workSiteId"`
	WorkSiteName   string          `json:"workSiteName,omitempty" bson:"workSiteName,omitempty"`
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

type DailyCorrectionEntry struct {
	ID            string             `json:"id" bson:"id"`
	ActorUserID   string             `json:"actorUserId" bson:"actorUserId"`
	ActorName     string             `json:"actorName" bson:"actorName"`
	ActorRole     string             `json:"actorRole" bson:"actorRole"`
	Reason        string             `json:"reason" bson:"reason"`
	PreviousState DailyApprovalState `json:"previousState" bson:"previousState"`
	NewState      DailyApprovalState `json:"newState" bson:"newState"`
	PreviousMins  int                `json:"previousWorkedMinutes" bson:"previousWorkedMinutes"`
	NewMins       int                `json:"newWorkedMinutes" bson:"newWorkedMinutes"`
	AtUTC         time.Time          `json:"atUtc" bson:"atUtc"`
}

type DailySummary struct {
	ID                    string                    `json:"id" bson:"_id"`
	CompanyID             string                    `json:"companyId" bson:"companyId"`
	EmployeeID            string                    `json:"employeeId" bson:"employeeId"`
	EmployeeName          string                    `json:"employeeName" bson:"employeeName"`
	WorkSiteID            string                    `json:"workSiteId,omitempty" bson:"workSiteId,omitempty"`
	WorkSiteName          string                    `json:"workSiteName,omitempty" bson:"workSiteName,omitempty"`
	Date                  string                    `json:"date" bson:"date"` // YYYY-MM-DD
	Timezone              string                    `json:"timezone" bson:"timezone"`
	Status                DailyStatus               `json:"status" bson:"status"`
	FirstInUTC            *time.Time                `json:"firstInUtc,omitempty" bson:"firstInUtc,omitempty"`
	LastOutUTC            *time.Time                `json:"lastOutUtc,omitempty" bson:"lastOutUtc,omitempty"`
	WorkedMinutes         int                       `json:"workedMinutes" bson:"workedMinutes"`
	BreakMinutes          int                       `json:"breakMinutes" bson:"breakMinutes"`
	OvertimeMinutes       int                       `json:"overtimeMinutes" bson:"overtimeMinutes"`
	LateMinutes           int                       `json:"lateMinutes" bson:"lateMinutes"`
	EarlyLeaveMins        int                       `json:"earlyLeaveMinutes" bson:"earlyLeaveMinutes"`
	NeedsReview           bool                      `json:"needsReview" bson:"needsReview"`
	AutoClosed            bool                      `json:"autoClosed" bson:"autoClosed"`
	LockedForPayroll      bool                      `json:"lockedForPayroll" bson:"lockedForPayroll"`
	ApprovalState         DailyApprovalState        `json:"approvalState" bson:"approvalState"`
	Stage1ApprovedBy      string                    `json:"stage1ApprovedBy,omitempty" bson:"stage1ApprovedBy,omitempty"`
	Stage1ApprovedAtUTC   *time.Time                `json:"stage1ApprovedAtUtc,omitempty" bson:"stage1ApprovedAtUtc,omitempty"`
	Stage2ApprovedBy      string                    `json:"stage2ApprovedBy,omitempty" bson:"stage2ApprovedBy,omitempty"`
	Stage2ApprovedAtUTC   *time.Time                `json:"stage2ApprovedAtUtc,omitempty" bson:"stage2ApprovedAtUtc,omitempty"`
	ReturnComment         string                    `json:"returnComment,omitempty" bson:"returnComment,omitempty"`
	RejectionReason       string                    `json:"rejectionReason,omitempty" bson:"rejectionReason,omitempty"`
	ExceptionFlags        []string                  `json:"exceptionFlags,omitempty" bson:"exceptionFlags,omitempty"`
	FieldActivityID       string                    `json:"fieldActivityId,omitempty" bson:"fieldActivityId,omitempty"`
	FieldActivityStatus   FieldActivityStatus       `json:"fieldActivityStatus,omitempty" bson:"fieldActivityStatus,omitempty"`
	CorrectionHistory     []DailyCorrectionEntry    `json:"correctionHistory,omitempty" bson:"correctionHistory,omitempty"`
	History               []CalculationHistoryEntry `json:"history" bson:"history"`
	UpdatedAtUTC          time.Time                 `json:"updatedAtUtc" bson:"updatedAtUtc"`
}

type FieldActivityRequest struct {
	ID              string                `json:"id" bson:"_id"`
	CompanyID       string                `json:"companyId" bson:"companyId"`
	EmployeeID      string                `json:"employeeId" bson:"employeeId"`
	EmployeeName    string                `json:"employeeName" bson:"employeeName"`
	WorkSiteID      string                `json:"workSiteId" bson:"workSiteId"`
	WorkSiteName    string                `json:"workSiteName" bson:"workSiteName"`
	WorkDate        string                `json:"workDate" bson:"workDate"`
	PunchID         string                `json:"punchId" bson:"punchId"`
	Source          PunchSourceType       `json:"source" bson:"source"`
	Category        FieldActivityCategory `json:"category" bson:"category"`
	Comment         string                `json:"comment" bson:"comment"`
	AttachmentID    string                `json:"attachmentId,omitempty" bson:"attachmentId,omitempty"`
	AttachmentName  string                `json:"attachmentName,omitempty" bson:"attachmentName,omitempty"`
	Latitude        *float64              `json:"latitude,omitempty" bson:"latitude,omitempty"`
	Longitude       *float64              `json:"longitude,omitempty" bson:"longitude,omitempty"`
	DistanceMeters  float64               `json:"distanceMeters" bson:"distanceMeters"`
	ApproverRole    string                `json:"approverRole" bson:"approverRole"`
	Status          FieldActivityStatus   `json:"status" bson:"status"`
	ReviewedBy      string                `json:"reviewedBy,omitempty" bson:"reviewedBy,omitempty"`
	ReviewedByName  string                `json:"reviewedByName,omitempty" bson:"reviewedByName,omitempty"`
	ReviewComment   string                `json:"reviewComment,omitempty" bson:"reviewComment,omitempty"`
	ReviewedAtUTC   *time.Time            `json:"reviewedAtUtc,omitempty" bson:"reviewedAtUtc,omitempty"`
	CreatedAtUTC    time.Time             `json:"createdAtUtc" bson:"createdAtUtc"`
}

type OverviewTileCounts struct {
	CheckedInToday       int `json:"checkedInToday"`
	CheckedOutToday      int `json:"checkedOutToday"`
	PendingRemoteReviews int `json:"pendingRemoteReviews"`
	ActiveEmployees      int `json:"activeEmployees"`
	ConfiguredSites      int `json:"configuredSites"`
}

type RecentPunchCard struct {
	ID             string          `json:"id"`
	EmployeeID     string          `json:"employeeId"`
	EmployeeName   string          `json:"employeeName"`
	PhotoURL       string          `json:"photoUrl,omitempty"`
	PhotoStatus    string          `json:"photoStatus,omitempty"`
	Action         PunchAction     `json:"action"`
	TimeUTC        time.Time       `json:"timeUtc"`
	TimeLocal      string          `json:"timeLocal"`
	WorkSiteID     string          `json:"workSiteId"`
	WorkSiteName   string          `json:"workSiteName"`
	Source         PunchSourceType `json:"source"`
	Status         string          `json:"status"`
	ApprovalStatus string          `json:"approvalStatus"`
}

type MonthLock struct {
	ID          string    `json:"id" bson:"_id"`
	CompanyID   string    `json:"companyId" bson:"companyId"`
	YearMonth   string    `json:"yearMonth" bson:"yearMonth"` // YYYY-MM
	Locked      bool      `json:"locked" bson:"locked"`
	LockedBy    string    `json:"lockedBy" bson:"lockedBy"`
	LockedAtUTC time.Time `json:"lockedAtUtc" bson:"lockedAtUtc"`
}

type LeaveEntry struct {
	ID         string `json:"id" bson:"_id"`
	CompanyID  string `json:"companyId" bson:"companyId"`
	EmployeeID string `json:"employeeId" bson:"employeeId"`
	StartDate  string `json:"startDate" bson:"startDate"` // YYYY-MM-DD
	EndDate    string `json:"endDate" bson:"endDate"`     // YYYY-MM-DD
	LeaveType  string `json:"leaveType" bson:"leaveType"` // Annual | Sick | Unpaid
}
