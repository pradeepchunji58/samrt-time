package domain

import "time"

const (
	MinimumAppVersion = "1.0.0"
	MaxDocumentBytes  = 5 * 1024 * 1024
)

type ConfigResponse struct {
	CompanyID          string   `json:"companyId"`
	CompanyCode        string   `json:"companyCode"`
	CompanyName        string   `json:"companyName"`
	CompanyNameAr      string   `json:"companyNameAr"`
	AppName            string   `json:"appName"`
	WorkSiteLabel      string   `json:"workSiteLabel"`
	LogoURL            string   `json:"logoUrl"`
	SupportedLanguages []string `json:"supportedLanguages"`
	MinimumAppVersion  string   `json:"minimumAppVersion"`
	DefaultLanguage    string   `json:"defaultLanguage"`
	AllowEmployeeID    bool     `json:"allowEmployeeId"`
	AllowEmail         bool     `json:"allowEmail"`
	PasswordOnlyNotice string   `json:"passwordOnlyNotice"`
}

type MobileMeResponse struct {
	UserID             string `json:"userId"`
	CompanyID          string `json:"companyId"`
	EmployeeID         string `json:"employeeId"`
	EmployeeCode       string `json:"employeeCode"`
	PhotoURL           string `json:"photoUrl"`
	PhotoStatus        string `json:"photoStatus,omitempty"`
	PhotoConsentLine   string `json:"photoConsentLine,omitempty"`
	NameEn             string `json:"nameEn"`
	NameAr             string `json:"nameAr"`
	Designation        string `json:"designation"`
	Department         string `json:"department"`
	Site               string `json:"site"`
	SiteID             string `json:"siteId"`
	SiteTimezone       string `json:"siteTimezone"`
	Email              string `json:"email"`
	MobileMasked       string `json:"mobileMasked"`
	LanguagePreference string `json:"languagePreference"`
	MustChangePassword bool   `json:"mustChangePassword"`
}

type HomeShiftSummary struct {
	Name              string `json:"name"`
	Type              string `json:"type"`
	StartLocal        string `json:"startLocal"`
	EndLocal          string `json:"endLocal"`
	GraceLateMinutes  int    `json:"graceLateMinutes"`
	GraceEarlyMinutes int    `json:"graceEarlyMinutes"`
}

type HomePunchDTO struct {
	ID             string   `json:"id"`
	Type           string   `json:"type"`
	TimeLocal      string   `json:"timeLocal"`
	LocalTime      string   `json:"localTime"`
	ZoneName       string   `json:"zoneName,omitempty"`
	ServerTimeUTC  string   `json:"serverTimeUtc"`
	InsideZone     *bool    `json:"insideZone"`
	DistanceMeters *float64 `json:"distanceMeters"`
	RiskFlags      []string `json:"riskFlags"`
}

type HomeZoneStatus struct {
	HasAssignedSite bool    `json:"hasAssignedSite"`
	SiteID          string  `json:"siteId"`
	SiteName        string  `json:"siteName"`
	ZoneCount       int     `json:"zoneCount"`
	EntryRule       string  `json:"entryRule"`
	AccuracyLimitM  float64 `json:"accuracyLimitMeters"`
}

type HomeResponse struct {
	Date              string           `json:"date"`
	Timezone          string           `json:"timezone"`
	AssignedShift     HomeShiftSummary `json:"assignedShift"`
	ScheduledCheckIn  string           `json:"scheduledCheckIn"`
	ScheduledCheckOut string           `json:"scheduledCheckOut"`
	Status            string           `json:"status"`
	CheckedIn         bool             `json:"checkedIn"`
	WorkedMinutes     int              `json:"workedMinutes"`
	ActualPunches     []HomePunchDTO   `json:"actualPunches"`
	ZoneStatus        HomeZoneStatus   `json:"zoneStatus"`
}

type CalendarDay struct {
	Date          string `json:"date"`
	Status        string `json:"status"`
	FirstIn       string `json:"firstIn,omitempty"`
	LastOut       string `json:"lastOut,omitempty"`
	WorkedMinutes int    `json:"workedMinutes"`
}

type CalendarTotals struct {
	Present int `json:"present"`
	Absent  int `json:"absent"`
	Late    int `json:"late"`
	Leave   int `json:"leave"`
	Holiday int `json:"holiday"`
}

type CalendarResponse struct {
	Month  string         `json:"month"`
	Days   []CalendarDay  `json:"days"`
	Totals CalendarTotals `json:"totals"`
}

type ZoneDTO struct {
	ID                  string     `json:"id"`
	Name                string     `json:"name"`
	Shape               string     `json:"shape"`
	CenterLat           float64    `json:"centerLat"`
	CenterLng           float64    `json:"centerLng"`
	RadiusMeters        float64    `json:"radiusMeters"`
	Vertices            []GeoPoint `json:"vertices,omitempty"`
	EntryRule           string     `json:"entryRule"`
	AccuracyLimitMeters float64    `json:"accuracyLimitMeters"`
	RejectOnLowAccuracy bool       `json:"rejectOnLowAccuracy"`
	Temporary           bool       `json:"temporary"`
}

type GeoPoint struct {
	Lat float64 `json:"lat"`
	Lng float64 `json:"lng"`
}

type PrecheckResponse struct {
	Inside                      bool     `json:"inside"`
	Outside                     bool     `json:"outside"`
	DistanceMeters              float64  `json:"distanceMeters"`
	DistanceToNearestEdgeMeters float64  `json:"distanceToNearestEdgeMeters"`
	NearestZoneID               string   `json:"nearestZoneId"`
	NearestZoneName             string   `json:"nearestZoneName"`
	EntryRule                   string   `json:"entryRule"`
	AccuracyLimitMeters         float64  `json:"accuracyLimitMeters"`
	AccuracyOK                  bool     `json:"accuracyOk"`
	Allowed                     bool     `json:"allowed"`
	ReasonRequired              bool     `json:"reasonRequired"`
	RiskFlags                   []string `json:"riskFlags"`
	Message                     string   `json:"message"`
}

type MobilePunchResponse struct {
	Status                      string           `json:"status"` // accepted | flagged | rejected | reason-required
	Code                        string           `json:"code,omitempty"`
	Message                     string           `json:"message"`
	ZoneName                    string           `json:"zoneName"`
	Distance                    float64          `json:"distance"`
	DistanceMeters              float64          `json:"distanceMeters"`
	DistanceToNearestEdgeMeters float64          `json:"distanceToNearestEdgeMeters"`
	RiskFlags                   []string         `json:"riskFlags"`
	PunchID                     string           `json:"punchId,omitempty"`
	FieldActivityID             string           `json:"fieldActivityId,omitempty"`
	FieldActivityRequired       bool             `json:"fieldActivityRequired,omitempty"`
	Deduplicated                bool             `json:"deduplicated,omitempty"`
	DayRecord                   *HomeDayRecord   `json:"dayRecord,omitempty"`
}

type HomeDayRecord struct {
	Date              string         `json:"date"`
	Status            string         `json:"status"`
	ScheduledCheckIn  string         `json:"scheduledCheckIn"`
	ScheduledCheckOut string         `json:"scheduledCheckOut"`
	WorkedMinutes     int            `json:"workedMinutes"`
	ActualPunches     []HomePunchDTO `json:"actualPunches"`
}

type Notification struct {
	ID           string    `json:"id"`
	CompanyID    string    `json:"companyId"`
	UserID       string    `json:"userId"`
	Title        string    `json:"title"`
	TitleAr      string    `json:"titleAr"`
	Body         string    `json:"body"`
	BodyAr       string    `json:"bodyAr"`
	Category     string    `json:"category"` // punch | profile | session | system
	Read         bool      `json:"read"`
	CreatedAtUTC time.Time `json:"createdAtUtc"`
	ReadAtUTC    *time.Time `json:"readAtUtc,omitempty"`
}

type ProfileFieldSpec struct {
	Key      string `json:"key"`
	LabelEn  string `json:"labelEn"`
	LabelAr  string `json:"labelAr"`
	Required bool   `json:"required"`
	Editable bool   `json:"editable"`
}

type RequiredDocSpec struct {
	Type           string   `json:"type"`
	LabelEn        string   `json:"labelEn"`
	LabelAr        string   `json:"labelAr"`
	Required       bool     `json:"required"`
	MaxSizeBytes   int64    `json:"maxSizeBytes"`
	AllowedMimeTypes []string `json:"allowedMimeTypes"`
}

type ProfileDocument struct {
	ID            string    `json:"id"`
	Type          string    `json:"type"`
	FileName      string    `json:"fileName"`
	MimeType      string    `json:"mimeType"`
	SizeBytes     int64     `json:"sizeBytes"`
	UploadedAtUTC time.Time `json:"uploadedAtUtc"`
	URL           string    `json:"url"`
}

type HRComment struct {
	ID           string    `json:"id"`
	AuthorName   string    `json:"authorName"`
	AuthorRole   string    `json:"authorRole"`
	Comment      string    `json:"comment"`
	Decision     string    `json:"decision"`
	CreatedAtUTC time.Time `json:"createdAtUtc"`
}

type MobileProfile struct {
	CompanyID        string             `json:"companyId"`
	UserID           string             `json:"userId"`
	SubmissionStatus string             `json:"submissionStatus"` // draft | submitted | approved | changes_requested | rejected
	PhotoURL         string             `json:"photoUrl"`
	PhotoFileID      string             `json:"photoFileId,omitempty"`
	PhotoStatus      string             `json:"photoStatus,omitempty"`
	PhotoConsentLine string             `json:"photoConsentLine,omitempty"`
	Fields           map[string]string  `json:"fields"`
	CustomFields     map[string]string  `json:"customFields"`
	Documents        []ProfileDocument  `json:"documents"`
	HRComments       []HRComment        `json:"hrComments"`
	RequiredFields   []ProfileFieldSpec `json:"requiredFields"`
	RequiredDocs     []RequiredDocSpec  `json:"requiredDocuments"`
	UpdatedAtUTC     time.Time          `json:"updatedAtUtc"`
	SubmittedAtUTC   *time.Time         `json:"submittedAtUtc,omitempty"`
	ReviewedAtUTC    *time.Time         `json:"reviewedAtUtc,omitempty"`
}

type ProfileReviewItem struct {
	CompanyID        string            `json:"companyId"`
	UserID           string            `json:"userId"`
	EmployeeID       string            `json:"employeeId"`
	EmployeeCode     string            `json:"employeeCode"`
	FullNameEn       string            `json:"fullNameEn"`
	FullNameAr       string            `json:"fullNameAr"`
	Designation      string            `json:"designation"`
	Department       string            `json:"department"`
	SubmissionStatus string            `json:"submissionStatus"`
	LatestHRComment  string            `json:"latestHrComment,omitempty"`
	PhotoURL         string            `json:"photoUrl,omitempty"`
	Documents        []ProfileDocument `json:"documents"`
	HRComments       []HRComment       `json:"hrComments"`
	Fields           map[string]string `json:"fields"`
	CustomFields     map[string]string `json:"customFields"`
	UpdatedAtUTC     time.Time         `json:"updatedAtUtc"`
	SubmittedAtUTC   *time.Time        `json:"submittedAtUtc,omitempty"`
}
