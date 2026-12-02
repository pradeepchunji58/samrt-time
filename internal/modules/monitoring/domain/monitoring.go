package domain

import (
	"errors"
	"time"
)

var (
	ErrOffShiftHeartbeat = errors.New("location heartbeat rejected: employee is not on an active shift")
	ErrConsentRequired   = errors.New("location heartbeat rejected: employee location consent is not accepted")
)

type PresenceBucket string

const (
	BucketOnSite          PresenceBucket = "on_site"
	BucketCheckedInRemote PresenceBucket = "checked_in_remote"
	BucketOutsideZone     PresenceBucket = "outside_zone"
	BucketLate            PresenceBucket = "late"
	BucketAbsent          PresenceBucket = "absent"
	BucketOnLeave         PresenceBucket = "on_leave"
	BucketPendingCheckout PresenceBucket = "pending_checkout"
	BucketFlagged         PresenceBucket = "flagged"
	BucketOffDuty         PresenceBucket = "off_duty"
)

type EmployeePresence struct {
	CompanyID        string         `json:"companyId" bson:"companyId"`
	EmployeeID       string         `json:"employeeId" bson:"employeeId"`
	EmployeeName     string         `json:"employeeName" bson:"employeeName"`
	Department       string         `json:"department,omitempty" bson:"department,omitempty"`
	WorkSiteID       string         `json:"workSiteId,omitempty" bson:"workSiteId,omitempty"`
	WorkSiteName     string         `json:"workSiteName,omitempty" bson:"workSiteName,omitempty"`
	Bucket           PresenceBucket `json:"bucket" bson:"bucket"`
	OnShift          bool           `json:"onShift" bson:"onShift"`
	CheckedIn        bool           `json:"checkedIn" bson:"checkedIn"`
	ConsentAccepted  bool           `json:"consentAccepted" bson:"consentAccepted"`
	Latitude         *float64       `json:"latitude,omitempty" bson:"latitude,omitempty"`
	Longitude        *float64       `json:"longitude,omitempty" bson:"longitude,omitempty"`
	AccuracyMeters   float64        `json:"accuracyMeters,omitempty" bson:"accuracyMeters,omitempty"`
	LastHeartbeatUTC *time.Time     `json:"lastHeartbeatUtc,omitempty" bson:"lastHeartbeatUtc,omitempty"`
	RiskFlags        []string       `json:"riskFlags,omitempty" bson:"riskFlags,omitempty"`
	InsideZone       bool           `json:"insideZone" bson:"insideZone"`
}

type SnapshotCounts struct {
	TotalEmployees  int `json:"totalEmployees"`
	OnSite          int `json:"onSite"`
	CheckedInRemote int `json:"checkedInRemote"`
	OutsideZone     int `json:"outsideZone"`
	Late            int `json:"late"`
	Absent          int `json:"absent"`
	OnLeave         int `json:"onLeave"`
	PendingCheckout int `json:"pendingCheckout"`
	Flagged         int `json:"flagged"`
	OffDuty         int `json:"offDuty"`
}

type MonitoringSnapshot struct {
	CompanyID      string             `json:"companyId"`
	GeneratedAtUTC time.Time          `json:"generatedAtUtc"`
	Counts         SnapshotCounts     `json:"counts"`
	Employees      []EmployeePresence `json:"employees"`
}

type LocationHeartbeatInput struct {
	EmployeeID      string
	EmployeeName    string
	WorkSiteID      string
	OnShift         bool
	ConsentAccepted bool
	Latitude        float64
	Longitude       float64
	AccuracyMeters  float64
	InsideZone      bool
	NowUTC          time.Time
}

type LocationSample struct {
	ID             string    `json:"id" bson:"_id"`
	CompanyID      string    `json:"companyId" bson:"companyId"`
	EmployeeID     string    `json:"employeeId" bson:"employeeId"`
	WorkSiteID     string    `json:"workSiteId" bson:"workSiteId"`
	Latitude       float64   `json:"latitude" bson:"latitude"`
	Longitude      float64   `json:"longitude" bson:"longitude"`
	AccuracyMeters float64   `json:"accuracyMeters" bson:"accuracyMeters"`
	CapturedAtUTC  time.Time `json:"capturedAtUtc" bson:"capturedAtUtc"`
}

func BuildHeartbeatSample(companyID string, id string, in LocationHeartbeatInput) (LocationSample, error) {
	if !in.OnShift {
		return LocationSample{}, ErrOffShiftHeartbeat
	}
	if !in.ConsentAccepted {
		return LocationSample{}, ErrConsentRequired
	}
	return LocationSample{
		ID:             id,
		CompanyID:      companyID,
		EmployeeID:     in.EmployeeID,
		WorkSiteID:     in.WorkSiteID,
		Latitude:       in.Latitude,
		Longitude:      in.Longitude,
		AccuracyMeters: in.AccuracyMeters,
		CapturedAtUTC:  in.NowUTC,
	}, nil
}

// ComputeCounts aggregates all 9 monitoring status buckets in O(N) single pass.
func ComputeCounts(items []EmployeePresence) SnapshotCounts {
	var c SnapshotCounts
	c.TotalEmployees = len(items)
	for _, it := range items {
		switch it.Bucket {
		case BucketOnSite:
			c.OnSite++
		case BucketCheckedInRemote:
			c.CheckedInRemote++
		case BucketOutsideZone:
			c.OutsideZone++
		case BucketLate:
			c.Late++
		case BucketAbsent:
			c.Absent++
		case BucketOnLeave:
			c.OnLeave++
		case BucketPendingCheckout:
			c.PendingCheckout++
		case BucketFlagged:
			c.Flagged++
		case BucketOffDuty:
			c.OffDuty++
		}
		if len(it.RiskFlags) > 0 && it.Bucket != BucketFlagged {
			c.Flagged++
		}
		if it.CheckedIn && !it.InsideZone && it.Bucket == BucketFlagged {
			c.OutsideZone++
		}
	}
	return c
}
