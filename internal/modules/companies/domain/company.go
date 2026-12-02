package domain

import (
	"errors"
	"time"
)

var (
	ErrCompanyNotFound = errors.New("company not found")
	ErrDuplicateSlug   = errors.New("company slug already exists")
	ErrInvalidCompany  = errors.New("invalid company parameters")
)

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

type Company struct {
	ID                    string           `json:"id"`
	Name                  string           `json:"name"`
	Slug                  string           `json:"slug"`
	LogoDataURL           string           `json:"logoDataUrl,omitempty"`
	DefaultTimezone       string           `json:"defaultTimezone"`
	DefaultLanguage       string           `json:"defaultLanguage"`
	WeekendDays           []string         `json:"weekendDays"`
	RetentionDays         int              `json:"retentionDays"`
	LocationRetentionDays int              `json:"locationRetentionDays"`
	EnabledModules        []string         `json:"enabledModules"`
	Departments           []string         `json:"departments"`
	DefaultShift          ShiftConfig      `json:"defaultShift"`
	SignInPolicy          SignInPolicy     `json:"signInPolicy"`
	EmailSettings         EmailSettings    `json:"emailSettings"`
	OnboardingConfig      OnboardingConfig `json:"onboardingConfig"`
	CreatedAtUTC          time.Time        `json:"createdAtUtc"`
	UpdatedAtUTC          time.Time        `json:"updatedAtUtc"`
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
