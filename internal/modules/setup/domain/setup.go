package domain

import (
	"errors"
	"time"

	compDomain "smart-attendance/internal/modules/companies/domain"
)

var (
	ErrSetupLocked      = errors.New("initial setup is locked after completion")
	ErrInvalidSetupTok  = errors.New("invalid or missing one-time setup token")
	ErrInvalidDraft     = errors.New("invalid wizard draft payload")
	ErrInvalidAdminUser = errors.New("valid SuperAdmin name, email, and password are required")
)

type DatabaseStep struct {
	Adapter          string `json:"adapter"` // memory | mongo | mysql
	MongoURI         string `json:"mongoUri,omitempty"`
	MongoDB          string `json:"mongoDb"`
	HasURI           bool   `json:"hasUri,omitempty"`
	URIMasked        string `json:"uriMasked,omitempty"`
	MysqlHost        string `json:"mysqlHost,omitempty"`
	MysqlPort        int    `json:"mysqlPort,omitempty"`
	MysqlDatabase    string `json:"mysqlDatabase,omitempty"`
	MysqlUser        string `json:"mysqlUser,omitempty"`
	MysqlPassword    string `json:"mysqlPassword,omitempty"`
	MysqlHasPassword bool   `json:"mysqlHasPassword,omitempty"`
}

type AdminStep struct {
	FullName string `json:"fullName"`
	Email    string `json:"email"`
	Password string `json:"password,omitempty"`
}

type CompanyStep struct {
	Name            string   `json:"name"`
	Slug            string   `json:"slug"`
	Code            string   `json:"code,omitempty"`
	LogoDataURL     string   `json:"logoDataUrl,omitempty"`
	DefaultTimezone string   `json:"defaultTimezone"`
	DefaultLanguage string   `json:"defaultLanguage"`
	WeekendDays     []string `json:"weekendDays"`
	RetentionDays   int      `json:"retentionDays"`
}

type WorkSiteDraft struct {
	Name             string  `json:"name"`
	SiteType         string  `json:"siteType"`
	Timezone         string  `json:"timezone"`
	Latitude         float64 `json:"latitude"`
	Longitude        float64 `json:"longitude"`
	RadiusMeters     int     `json:"radiusMeters"`
	VerificationMode string  `json:"verificationMode"`
}

type EmailDraft struct {
	Enabled     bool   `json:"enabled"`
	Provider    string `json:"provider"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Username    string `json:"username"`
	Password    string `json:"password,omitempty"`
	HasPassword bool   `json:"hasPassword,omitempty"`
	FromEmail   string `json:"fromEmail"`
	UseTLS      bool   `json:"useTls"`
}

type WizardDraftPayload struct {
	CurrentStep         int                     `json:"currentStep"`
	Database            DatabaseStep            `json:"database"`
	Admin               AdminStep               `json:"admin"`
	Company             CompanyStep             `json:"company"`
	EnabledModules      []string                `json:"enabledModules"`
	WorkSites           []WorkSiteDraft         `json:"workSites"`
	Departments         []string                `json:"departments"`
	DefaultShift        compDomain.ShiftConfig  `json:"defaultShift"`
	SignInPolicy        compDomain.SignInPolicy `json:"signInPolicy"`
	Email               EmailDraft              `json:"email"`
	SeedSampleWorkspace bool                    `json:"seedSampleWorkspace"`
}

type WizardDraftRecord struct {
	Key          string             `json:"key"`
	Payload      WizardDraftPayload `json:"payload"`
	UpdatedAtUTC time.Time          `json:"updatedAtUtc"`
}

type TestResult struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}
