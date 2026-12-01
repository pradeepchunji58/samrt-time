package domain

import (
	"errors"
	"time"
)

var (
	ErrRecordNotFound   = errors.New("attendance record not found")
	ErrAlreadyCheckedIn = errors.New("employee already has an open check-in")
	ErrNoOpenCheckIn    = errors.New("no open attendance session to check out")
	ErrInvalidPunch     = errors.New("invalid attendance check-in parameters")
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

type AttendanceRecord struct {
	ID             string           `json:"id"`
	CompanyID      string           `json:"companyId"`
	EmployeeID     string           `json:"employeeId"`
	EmployeeName   string           `json:"employeeName"`
	WorkSiteID     string           `json:"workSiteId"`
	WorkSiteName   string           `json:"workSiteName"`
	SiteTimezone   string           `json:"siteTimezone"`
	CheckInUTC     time.Time        `json:"checkInUtc"`
	CheckOutUTC    *time.Time       `json:"checkOutUtc"`
	Mode           PunchMode        `json:"mode"`
	Status         AttendanceStatus `json:"status"`
	ApprovalStatus ApprovalStatus   `json:"approvalStatus"`
	DistanceMeters *float64         `json:"distanceMeters"`
	RemoteNote     string           `json:"remoteNote"`
	WorkedMinutes  int              `json:"workedMinutes"`
	ReviewedBy     string           `json:"reviewedBy,omitempty"`
	ReviewedAtUTC  *time.Time       `json:"reviewedAtUtc,omitempty"`
}
