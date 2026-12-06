package domain

import (
	"errors"
	"regexp"
	"strings"
	"time"
)

const (
	DefaultAppName       = "Workspace"
	DefaultWorkSiteLabel = "Project"
	DemoCompanyCode      = "DEMO"
)

var (
	ErrCompanyNotFound      = errors.New("company not found")
	ErrDuplicateSlug        = errors.New("company slug already exists")
	ErrDuplicateCode        = errors.New("company code already exists")
	ErrInvalidCompany       = errors.New("invalid company parameters")
	ErrInvalidCompanyCode   = errors.New("company code must be 4 or 5 uppercase letters")
	ErrReservedCompanyCode  = errors.New("DEMO company code is reserved exclusively for the demo company")
	ErrForbiddenCompanyEdit = errors.New("only SuperAdmin can modify company code, app name, or project label")
)

var companyCodeRegexp = regexp.MustCompile(`^[A-Z]{4,5}$`)

func NormalizeCompanyCode(code string) string {
	return strings.ToUpper(strings.TrimSpace(code))
}

func IsValidCompanyCode(code string) bool {
	return companyCodeRegexp.MatchString(code)
}

type ShiftConfig struct {
	StartLocal   string `json:"startLocal"`
	EndLocal     string `json:"endLocal"`
	GraceMinutes int    `json:"graceMinutes"`
}

type SignInPolicy struct {
	AllowEmail            bool   `json:"allowEmail"`
	AllowEmployeeID       bool   `json:"allowEmployeeId"`
	MinPasswordLength     int    `json:"minPasswordLength"`
	RequireUppercase      bool   `json:"requireUppercase"`
	RequireNumber         bool   `json:"requireNumber"`
	SessionTimeoutMinutes int    `json:"sessionTimeoutMinutes"`
	SSOStatus             string `json:"ssoStatus"`
}

type EmailSettings struct {
	Enabled     bool   `json:"enabled"`
	Provider    string `json:"provider"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Username    string `json:"username"`
	FromEmail   string `json:"fromEmail"`
	UseTLS      bool   `json:"useTls"`
	HasPassword bool   `json:"hasPassword"`
}

type OnboardingSectionConfig struct {
	Photo            bool `json:"photo"`
	NamesEnAr        bool `json:"namesEnAr"`
	PersonalDetails  bool `json:"personalDetails"`
	EmergencyContact bool `json:"emergencyContact"`
	JobDetails       bool `json:"jobDetails"`
	IDDocument       bool `json:"idDocument"`
	CustomFields     bool `json:"customFields"`
}

type CustomFieldDefinition struct {
	Key      string `json:"key"`
	Label    string `json:"label"`
	Required bool   `json:"required"`
}

type OnboardingConfig struct {
	EmployeeIDFormat       string                  `json:"employeeIdFormat"`
	Sections               OnboardingSectionConfig `json:"sections"`
	CustomFieldDefinitions []CustomFieldDefinition `json:"customFieldDefinitions"`
}

type PhotoSettings struct {
	ChinCropRatio            float64 `json:"chinCropRatio"`
	ChinCropRatioRationale   string  `json:"chinCropRatioRationale"`
	RequireHRApproval        bool    `json:"requireHrApproval"`
	MaxUploadBytes           int     `json:"maxUploadBytes"`
	BackgroundRemovalEnabled bool    `json:"backgroundRemovalEnabled"`
}

type AttendanceWorkflowConfig struct {
	ApprovalStages        int    `json:"approvalStages"`        // 1 or 2
	FieldActivityApprover string `json:"fieldActivityApprover"` // ProjectManager | ProjectAdmin | HR
}

type Company struct {
	ID                    string                   `json:"id"`
	Name                  string                   `json:"name"`
	Slug                  string                   `json:"slug"`
	Code                  string                   `json:"code,omitempty"`
	AppName               string                   `json:"appName"`
	WorkSiteLabel         string                   `json:"workSiteLabel"`
	IsDemo                bool                     `json:"isDemo"`
	DedicatedDBConfigured bool                     `json:"dedicatedDbConfigured,omitempty"`
	DedicatedDBConfigRef  string                   `json:"-"`
	LogoDataURL           string                   `json:"logoDataUrl,omitempty"`
	DefaultTimezone       string                   `json:"defaultTimezone"`
	DefaultLanguage       string                   `json:"defaultLanguage"`
	WeekendDays           []string                 `json:"weekendDays"`
	RetentionDays         int                      `json:"retentionDays"`
	LocationRetentionDays int                      `json:"locationRetentionDays"`
	EnabledModules        []string                 `json:"enabledModules"`
	Departments           []string                 `json:"departments"`
	DefaultShift          ShiftConfig              `json:"defaultShift"`
	SignInPolicy          SignInPolicy             `json:"signInPolicy"`
	EmailSettings         EmailSettings            `json:"emailSettings"`
	OnboardingConfig      OnboardingConfig         `json:"onboardingConfig"`
	PhotoSettings         PhotoSettings            `json:"photoSettings"`
	AttendanceWorkflow    AttendanceWorkflowConfig `json:"attendanceWorkflow"`
	FeatureFlags          map[string]bool          `json:"featureFlags,omitempty"`
	CreatedAtUTC          time.Time                `json:"createdAtUtc"`
	UpdatedAtUTC          time.Time                `json:"updatedAtUtc"`
}

type PublicBranding struct {
	CompanyID       string `json:"companyId,omitempty"`
	CompanyName     string `json:"companyName"`
	Code            string `json:"code,omitempty"`
	AppName         string `json:"appName"`
	WorkSiteLabel   string `json:"workSiteLabel"`
	IsDemo          bool   `json:"isDemo"`
	LogoDataURL     string `json:"logoDataUrl,omitempty"`
	DefaultLanguage string `json:"defaultLanguage"`
}

type CompanyTemplate struct {
	SchemaVersion   string        `json:"schemaVersion"`
	ExportedAtUTC   time.Time     `json:"exportedAtUtc"`
	DefaultTimezone string        `json:"defaultTimezone"`
	DefaultLanguage string        `json:"defaultLanguage"`
	WeekendDays     []string      `json:"weekendDays"`
	RetentionDays   int           `json:"retentionDays"`
	EnabledModules  []string      `json:"enabledModules"`
	Departments     []string      `json:"departments"`
	DefaultShift    ShiftConfig   `json:"defaultShift"`
	SignInPolicy    SignInPolicy  `json:"signInPolicy"`
	EmailSettings   EmailSettings `json:"emailSettings"`
}

func DefaultShift() ShiftConfig {
	return ShiftConfig{StartLocal: "08:30", EndLocal: "17:00", GraceMinutes: 10}
}

func DefaultSignInPolicy() SignInPolicy {
	return SignInPolicy{
		AllowEmail:            true,
		AllowEmployeeID:       true,
		MinPasswordLength:     10,
		RequireUppercase:      true,
		RequireNumber:         true,
		SessionTimeoutMinutes: 30,
		SSOStatus:             "coming_soon",
	}
}

func DefaultPhotoSettings() PhotoSettings {
	return PhotoSettings{
		ChinCropRatio:            0.70,
		ChinCropRatioRationale:   "Derived from anthropometric 50th-percentile adult head height (~21.5 cm): ending the 600x750 (4:5) frame 15 cm below the chin equals 15 / 21.5 ≈ 0.70 of head height to keep head, neck, and upper shoulders balanced.",
		RequireHRApproval:        false,
		MaxUploadBytes:           2 * 1024 * 1024,
		BackgroundRemovalEnabled: true,
	}
}

func DefaultAttendanceWorkflowConfig() AttendanceWorkflowConfig {
	return AttendanceWorkflowConfig{
		ApprovalStages:        2,
		FieldActivityApprover: "ProjectManager",
	}
}

func DefaultOnboardingConfig() OnboardingConfig {
	return OnboardingConfig{
		EmployeeIDFormat: "EMP-{SEQ4}",
		Sections: OnboardingSectionConfig{
			Photo:            true,
			NamesEnAr:        true,
			PersonalDetails:  true,
			EmergencyContact: true,
			JobDetails:       true,
			IDDocument:       true,
			CustomFields:     true,
		},
		CustomFieldDefinitions: []CustomFieldDefinition{
			{Key: "tshirtSize", Label: "PPE / Uniform Size", Required: false},
			{Key: "drivingLicense", Label: "Field Driving Permit Number", Required: false},
		},
	}
}
