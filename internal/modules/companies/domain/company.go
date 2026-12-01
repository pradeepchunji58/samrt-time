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

type Company struct {
	ID              string        `json:"id"`
	Name            string        `json:"name"`
	Slug            string        `json:"slug"`
	LogoDataURL     string        `json:"logoDataUrl,omitempty"`
	DefaultTimezone string        `json:"defaultTimezone"`
	DefaultLanguage string        `json:"defaultLanguage"`
	WeekendDays     []string      `json:"weekendDays"`
	RetentionDays   int           `json:"retentionDays"`
	EnabledModules  []string      `json:"enabledModules"`
	Departments     []string      `json:"departments"`
	DefaultShift    ShiftConfig   `json:"defaultShift"`
	SignInPolicy    SignInPolicy  `json:"signInPolicy"`
	EmailSettings   EmailSettings `json:"emailSettings"`
	CreatedAtUTC    time.Time     `json:"createdAtUtc"`
	UpdatedAtUTC    time.Time     `json:"updatedAtUtc"`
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
		SessionTimeoutMinutes: 15,
		SSOStatus:             "coming_soon",
	}
}
