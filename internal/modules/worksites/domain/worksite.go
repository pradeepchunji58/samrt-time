package domain

import (
	"errors"
	"time"
)

var (
	ErrWorkSiteNotFound = errors.New("work site not found")
	ErrInvalidWorkSite  = errors.New("invalid work site parameters")
)

type SiteType string

const (
	SiteOffice     SiteType = "office"
	SiteRemoteArea SiteType = "remote_area"
)

type VerificationMode string

const (
	VerifyGeofence           VerificationMode = "geofence"
	VerifyRemoteReason       VerificationMode = "remote_reason"
	VerifySupervisorApproval VerificationMode = "supervisor_approval"
)

type WebPunchPolicy string

const (
	WebPunchAllow            WebPunchPolicy = "allow"
	WebPunchAllowNetworkOnly WebPunchPolicy = "allow_network_only"
	WebPunchRequireMobileApp WebPunchPolicy = "require_mobile_app"
)

type WorkSite struct {
	ID                  string           `json:"id"`
	CompanyID           string           `json:"companyId"`
	Name                string           `json:"name"`
	SiteType            SiteType         `json:"siteType"`
	Timezone            string           `json:"timezone"`
	Latitude            float64          `json:"latitude"`
	Longitude           float64          `json:"longitude"`
	RadiusMeters        int              `json:"radiusMeters"`
	VerificationMode    VerificationMode `json:"verificationMode"`
	WebPunchPolicy      WebPunchPolicy   `json:"webPunchPolicy"`
	AllowedNetworkCIDRs []string         `json:"allowedNetworkCidrs,omitempty"`
	ShiftStartLocal     string           `json:"shiftStartLocal"`
	ShiftEndLocal       string           `json:"shiftEndLocal"`
	Active              bool             `json:"active"`
	CreatedAtUTC        time.Time        `json:"createdAtUtc"`
}
