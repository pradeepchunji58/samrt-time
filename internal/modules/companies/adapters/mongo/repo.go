package mongo

import (
	"context"
	"errors"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/companies/domain"
	"smart-attendance/internal/platform/uow"
)

type shiftDoc struct {
	StartLocal   string `bson:"startLocal"`
	EndLocal     string `bson:"endLocal"`
	GraceMinutes int    `bson:"graceMinutes"`
}

type signInPolicyDoc struct {
	AllowEmail            bool   `bson:"allowEmail"`
	AllowEmployeeID       bool   `bson:"allowEmployeeId"`
	MinPasswordLength     int    `bson:"minPasswordLength"`
	RequireUppercase      bool   `bson:"requireUppercase"`
	RequireNumber         bool   `bson:"requireNumber"`
	SessionTimeoutMinutes int    `bson:"sessionTimeoutMinutes"`
	SSOStatus             string `bson:"ssoStatus"`
}

type emailSettingsDoc struct {
	Enabled     bool   `bson:"enabled"`
	Provider    string `bson:"provider"`
	Host        string `bson:"host"`
	Port        int    `bson:"port"`
	Username    string `bson:"username"`
	FromEmail   string `bson:"fromEmail"`
	UseTLS      bool   `bson:"useTls"`
	HasPassword bool   `bson:"hasPassword"`
}

type onboardingSectionDoc struct {
	Photo            bool `bson:"photo"`
	NamesEnAr        bool `bson:"namesEnAr"`
	PersonalDetails  bool `bson:"personalDetails"`
	EmergencyContact bool `bson:"emergencyContact"`
	JobDetails       bool `bson:"jobDetails"`
	IDDocument       bool `bson:"idDocument"`
	CustomFields     bool `bson:"customFields"`
}

type customFieldDoc struct {
	Key      string `bson:"key"`
	Label    string `bson:"label"`
	Required bool   `bson:"required"`
}

type onboardingConfigDoc struct {
	EmployeeIDFormat       string               `bson:"employeeIdFormat"`
	Sections               onboardingSectionDoc `bson:"sections"`
	CustomFieldDefinitions []customFieldDoc     `bson:"customFieldDefinitions"`
}

type companyDoc struct {
	ID                    string              `bson:"_id"`
	Name                  string              `bson:"name"`
	Slug                  string              `bson:"slug"`
	Code                  string              `bson:"code,omitempty"`
	AppName               string              `bson:"appName,omitempty"`
	WorkSiteLabel         string              `bson:"workSiteLabel,omitempty"`
	IsDemo                bool                `bson:"isDemo,omitempty"`
	DedicatedDBConfigured bool                `bson:"dedicatedDbConfigured,omitempty"`
	DedicatedDBConfigRef  string              `bson:"dedicatedDbConfigRef,omitempty"`
	LogoDataURL           string              `bson:"logoDataUrl,omitempty"`
	DefaultTimezone       string              `bson:"defaultTimezone"`
	DefaultLanguage       string              `bson:"defaultLanguage"`
	WeekendDays           []string            `bson:"weekendDays"`
	RetentionDays         int                 `bson:"retentionDays"`
	LocationRetentionDays int                 `bson:"locationRetentionDays"`
	EnabledModules        []string            `bson:"enabledModules"`
	Departments           []string            `bson:"departments"`
	DefaultShift          shiftDoc            `bson:"defaultShift"`
	SignInPolicy          signInPolicyDoc     `bson:"signInPolicy"`
	EmailSettings         emailSettingsDoc    `bson:"emailSettings"`
	OnboardingConfig      onboardingConfigDoc `bson:"onboardingConfig"`
	CreatedAtUTC          time.Time           `bson:"createdAtUtc"`
	UpdatedAtUTC          time.Time           `bson:"updatedAtUtc"`
}

type CompanyRepo struct {
	col *mongo.Collection
}

func NewCompanyRepo(db *mongo.Database) *CompanyRepo {
	return &CompanyRepo{col: db.Collection("companies")}
}

func (r *CompanyRepo) EnsureIndexes(ctx context.Context) error {
	_, err := r.col.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "slug", Value: 1}}, Options: options.Index().SetUnique(true)},
		{Keys: bson.D{{Key: "code", Value: 1}}, Options: options.Index().SetUnique(true).SetSparse(true)},
	})
	return err
}

func (r *CompanyRepo) Create(ctx context.Context, c domain.Company) error {
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	c.Code = domain.NormalizeCompanyCode(c.Code)
	doc := toDoc(c)
	_, err := r.col.InsertOne(ctx, doc)
	if mongo.IsDuplicateKeyError(err) {
		if strings.Contains(err.Error(), "code") {
			return domain.ErrDuplicateCode
		}
		return domain.ErrDuplicateSlug
	}
	return err
}

func (r *CompanyRepo) GetByID(ctx context.Context, id string) (domain.Company, error) {
	var doc companyDoc
	err := r.col.FindOne(ctx, bson.M{"_id": id}).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.Company{}, domain.ErrCompanyNotFound
	}
	if err != nil {
		return domain.Company{}, err
	}
	return toDomain(doc), nil
}

func (r *CompanyRepo) GetBySlug(ctx context.Context, slug string) (domain.Company, error) {
	var doc companyDoc
	err := r.col.FindOne(ctx, bson.M{"slug": strings.ToLower(strings.TrimSpace(slug))}).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.Company{}, domain.ErrCompanyNotFound
	}
	if err != nil {
		return domain.Company{}, err
	}
	return toDomain(doc), nil
}

func (r *CompanyRepo) GetByCode(ctx context.Context, code string) (domain.Company, error) {
	norm := domain.NormalizeCompanyCode(code)
	if norm == "" {
		return domain.Company{}, domain.ErrCompanyNotFound
	}
	var doc companyDoc
	err := r.col.FindOne(ctx, bson.M{"code": norm}).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.Company{}, domain.ErrCompanyNotFound
	}
	if err != nil {
		return domain.Company{}, err
	}
	return toDomain(doc), nil
}

func (r *CompanyRepo) List(ctx context.Context) ([]domain.Company, error) {
	cur, err := r.col.Find(ctx, bson.M{}, options.Find().SetSort(bson.D{{Key: "createdAtUtc", Value: 1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.Company
	for cur.Next(ctx) {
		var doc companyDoc
		if err := cur.Decode(&doc); err != nil {
			return nil, err
		}
		out = append(out, toDomain(doc))
	}
	return out, cur.Err()
}

func (r *CompanyRepo) Update(ctx context.Context, c domain.Company) error {
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	c.Code = domain.NormalizeCompanyCode(c.Code)
	res, err := r.col.ReplaceOne(ctx, bson.M{"_id": c.ID}, toDoc(c))
	if err != nil {
		if mongo.IsDuplicateKeyError(err) {
			return domain.ErrDuplicateCode
		}
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrCompanyNotFound
	}
	return nil
}

func toDoc(c domain.Company) companyDoc {
	cfDocs := make([]customFieldDoc, 0, len(c.OnboardingConfig.CustomFieldDefinitions))
	for _, f := range c.OnboardingConfig.CustomFieldDefinitions {
		cfDocs = append(cfDocs, customFieldDoc{Key: f.Key, Label: f.Label, Required: f.Required})
	}
	return companyDoc{
		ID:                    c.ID,
		Name:                  c.Name,
		Slug:                  c.Slug,
		Code:                  domain.NormalizeCompanyCode(c.Code),
		AppName:               c.AppName,
		WorkSiteLabel:         c.WorkSiteLabel,
		IsDemo:                c.IsDemo,
		DedicatedDBConfigured: c.DedicatedDBConfigured,
		DedicatedDBConfigRef:  c.DedicatedDBConfigRef,
		LogoDataURL:           c.LogoDataURL,
		DefaultTimezone:       c.DefaultTimezone,
		DefaultLanguage:       c.DefaultLanguage,
		WeekendDays:           c.WeekendDays,
		RetentionDays:         c.RetentionDays,
		LocationRetentionDays: c.LocationRetentionDays,
		EnabledModules:        c.EnabledModules,
		Departments:           c.Departments,
		DefaultShift: shiftDoc{
			StartLocal:   c.DefaultShift.StartLocal,
			EndLocal:     c.DefaultShift.EndLocal,
			GraceMinutes: c.DefaultShift.GraceMinutes,
		},
		SignInPolicy: signInPolicyDoc{
			AllowEmail:            c.SignInPolicy.AllowEmail,
			AllowEmployeeID:       c.SignInPolicy.AllowEmployeeID,
			MinPasswordLength:     c.SignInPolicy.MinPasswordLength,
			RequireUppercase:      c.SignInPolicy.RequireUppercase,
			RequireNumber:         c.SignInPolicy.RequireNumber,
			SessionTimeoutMinutes: c.SignInPolicy.SessionTimeoutMinutes,
			SSOStatus:             c.SignInPolicy.SSOStatus,
		},
		EmailSettings: emailSettingsDoc{
			Enabled:     c.EmailSettings.Enabled,
			Provider:    c.EmailSettings.Provider,
			Host:        c.EmailSettings.Host,
			Port:        c.EmailSettings.Port,
			Username:    c.EmailSettings.Username,
			FromEmail:   c.EmailSettings.FromEmail,
			UseTLS:      c.EmailSettings.UseTLS,
			HasPassword: c.EmailSettings.HasPassword,
		},
		OnboardingConfig: onboardingConfigDoc{
			EmployeeIDFormat: c.OnboardingConfig.EmployeeIDFormat,
			Sections: onboardingSectionDoc{
				Photo:            c.OnboardingConfig.Sections.Photo,
				NamesEnAr:        c.OnboardingConfig.Sections.NamesEnAr,
				PersonalDetails:  c.OnboardingConfig.Sections.PersonalDetails,
				EmergencyContact: c.OnboardingConfig.Sections.EmergencyContact,
				JobDetails:       c.OnboardingConfig.Sections.JobDetails,
				IDDocument:       c.OnboardingConfig.Sections.IDDocument,
				CustomFields:     c.OnboardingConfig.Sections.CustomFields,
			},
			CustomFieldDefinitions: cfDocs,
		},
		CreatedAtUTC: c.CreatedAtUTC,
		UpdatedAtUTC: c.UpdatedAtUTC,
	}
}

func toDomain(d companyDoc) domain.Company {
	lang := d.DefaultLanguage
	if lang == "" {
		lang = "en"
	}
	appName := strings.TrimSpace(d.AppName)
	if appName == "" {
		appName = domain.DefaultAppName
	}
	wsLabel := strings.TrimSpace(d.WorkSiteLabel)
	if wsLabel == "" {
		wsLabel = domain.DefaultWorkSiteLabel
	}
	shift := domain.ShiftConfig{
		StartLocal:   d.DefaultShift.StartLocal,
		EndLocal:     d.DefaultShift.EndLocal,
		GraceMinutes: d.DefaultShift.GraceMinutes,
	}
	if shift.StartLocal == "" {
		shift = domain.DefaultShift()
	}
	policy := domain.SignInPolicy{
		AllowEmail:            d.SignInPolicy.AllowEmail,
		AllowEmployeeID:       d.SignInPolicy.AllowEmployeeID,
		MinPasswordLength:     d.SignInPolicy.MinPasswordLength,
		RequireUppercase:      d.SignInPolicy.RequireUppercase,
		RequireNumber:         d.SignInPolicy.RequireNumber,
		SessionTimeoutMinutes: d.SignInPolicy.SessionTimeoutMinutes,
		SSOStatus:             d.SignInPolicy.SSOStatus,
	}
	if policy.MinPasswordLength == 0 {
		policy = domain.DefaultSignInPolicy()
	}
	onb := domain.DefaultOnboardingConfig()
	if d.OnboardingConfig.EmployeeIDFormat != "" {
		cfs := make([]domain.CustomFieldDefinition, 0, len(d.OnboardingConfig.CustomFieldDefinitions))
		for _, f := range d.OnboardingConfig.CustomFieldDefinitions {
			cfs = append(cfs, domain.CustomFieldDefinition{Key: f.Key, Label: f.Label, Required: f.Required})
		}
		onb = domain.OnboardingConfig{
			EmployeeIDFormat: d.OnboardingConfig.EmployeeIDFormat,
			Sections: domain.OnboardingSectionConfig{
				Photo:            d.OnboardingConfig.Sections.Photo,
				NamesEnAr:        d.OnboardingConfig.Sections.NamesEnAr,
				PersonalDetails:  d.OnboardingConfig.Sections.PersonalDetails,
				EmergencyContact: d.OnboardingConfig.Sections.EmergencyContact,
				JobDetails:       d.OnboardingConfig.Sections.JobDetails,
				IDDocument:       d.OnboardingConfig.Sections.IDDocument,
				CustomFields:     d.OnboardingConfig.Sections.CustomFields,
			},
			CustomFieldDefinitions: cfs,
		}
	}
	locRet := d.LocationRetentionDays
	if locRet <= 0 {
		locRet = 30
	}
	return domain.Company{
		ID:                    d.ID,
		Name:                  d.Name,
		Slug:                  d.Slug,
		Code:                  d.Code,
		AppName:               appName,
		WorkSiteLabel:         wsLabel,
		IsDemo:                d.IsDemo,
		DedicatedDBConfigured: d.DedicatedDBConfigured,
		DedicatedDBConfigRef:  d.DedicatedDBConfigRef,
		LogoDataURL:           d.LogoDataURL,
		DefaultTimezone:       d.DefaultTimezone,
		DefaultLanguage:       lang,
		WeekendDays:           d.WeekendDays,
		RetentionDays:         d.RetentionDays,
		LocationRetentionDays: locRet,
		EnabledModules:        d.EnabledModules,
		Departments:           d.Departments,
		DefaultShift:          shift,
		SignInPolicy:          policy,
		EmailSettings: domain.EmailSettings{
			Enabled:     d.EmailSettings.Enabled,
			Provider:    d.EmailSettings.Provider,
			Host:        d.EmailSettings.Host,
			Port:        d.EmailSettings.Port,
			Username:    d.EmailSettings.Username,
			FromEmail:   d.EmailSettings.FromEmail,
			UseTLS:      d.EmailSettings.UseTLS,
			HasPassword: d.EmailSettings.HasPassword,
		},
		OnboardingConfig: onb,
		CreatedAtUTC:     d.CreatedAtUTC,
		UpdatedAtUTC:     d.UpdatedAtUTC,
	}
}
