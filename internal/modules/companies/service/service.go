package service

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"smart-attendance/internal/modules/companies/domain"
	compEvents "smart-attendance/internal/modules/companies/events"
	"smart-attendance/internal/modules/companies/repository"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/timezone"
	"smart-attendance/internal/platform/uow"
)

type Service struct {
	repo repository.CompanyRepository
	uow  uow.UnitOfWork
	bus  events.Bus
}

func NewService(repo repository.CompanyRepository, unit uow.UnitOfWork, bus events.Bus) *Service {
	return &Service{repo: repo, uow: unit, bus: bus}
}

type CreateInput struct {
	Name                  string
	Slug                  string
	LogoDataURL           string
	DefaultTimezone       string
	DefaultLanguage       string
	WeekendDays           []string
	RetentionDays         int
	LocationRetentionDays int
	EnabledModules        []string
	Departments           []string
	DefaultShift          *domain.ShiftConfig
	SignInPolicy          *domain.SignInPolicy
	EmailSettings         *domain.EmailSettings
	OnboardingConfig      *domain.OnboardingConfig
}

type UpdateSettingsInput struct {
	Name                  *string
	LogoDataURL           *string
	DefaultTimezone       *string
	DefaultLanguage       *string
	WeekendDays           []string
	RetentionDays         *int
	LocationRetentionDays *int
	EnabledModules        []string
	Departments           []string
	DefaultShift          *domain.ShiftConfig
	SignInPolicy          *domain.SignInPolicy
	EmailSettings         *domain.EmailSettings
	OnboardingConfig      *domain.OnboardingConfig
}

func normalizeLanguage(lang string) string {
	if strings.ToLower(strings.TrimSpace(lang)) == "ar" {
		return "ar"
	}
	return "en"
}

func sanitizeLogoDataURL(v string) string {
	v = strings.TrimSpace(v)
	if v == "" || len(v) > 256*1024 {
		return ""
	}
	if strings.HasPrefix(v, "data:image/png;base64,") || strings.HasPrefix(v, "data:image/jpeg;base64,") || strings.HasPrefix(v, "data:image/webp;base64,") {
		return v
	}
	return ""
}

func (s *Service) Create(ctx context.Context, in CreateInput) (domain.Company, error) {
	name := strings.TrimSpace(in.Name)
	slug := strings.ToLower(strings.TrimSpace(in.Slug))
	if name == "" || slug == "" {
		return domain.Company{}, domain.ErrInvalidCompany
	}
	tz := strings.TrimSpace(in.DefaultTimezone)
	if tz == "" {
		tz = timezone.DefaultTimezone
	}
	if _, err := timezone.ValidateIANA(tz); err != nil {
		return domain.Company{}, domain.ErrInvalidCompany
	}
	wknd, err := timezone.NormalizeWeekend(in.WeekendDays)
	if err != nil {
		return domain.Company{}, domain.ErrInvalidCompany
	}
	ret := in.RetentionDays
	if ret < 30 {
		ret = 365
	}
	locRet := in.LocationRetentionDays
	if locRet < 1 {
		locRet = 30
	}
	mods := in.EnabledModules
	if len(mods) == 0 {
		mods = []string{
			"companies", "auth", "invitations", "worksites",
			"employees", "scheduling", "attendance", "geofence",
			"monitoring", "audit", "hello",
		}
	}
	depts := slices.Clone(in.Departments)
	if len(depts) == 0 {
		depts = []string{"Operations", "HR", "Field Engineering"}
	}
	shift := domain.DefaultShift()
	if in.DefaultShift != nil && in.DefaultShift.StartLocal != "" {
		shift = *in.DefaultShift
	}
	policy := domain.DefaultSignInPolicy()
	if in.SignInPolicy != nil && in.SignInPolicy.MinPasswordLength > 0 {
		policy = *in.SignInPolicy
		if policy.SSOStatus == "" {
			policy.SSOStatus = "coming_soon"
		}
	}
	var emailCfg domain.EmailSettings
	if in.EmailSettings != nil {
		emailCfg = *in.EmailSettings
	}
	onbCfg := domain.DefaultOnboardingConfig()
	if in.OnboardingConfig != nil && strings.TrimSpace(in.OnboardingConfig.EmployeeIDFormat) != "" {
		onbCfg = *in.OnboardingConfig
	}
	now := time.Now().UTC()
	c := domain.Company{
		ID:                    id.MustNewV7(),
		Name:                  name,
		Slug:                  slug,
		LogoDataURL:           sanitizeLogoDataURL(in.LogoDataURL),
		DefaultTimezone:       tz,
		DefaultLanguage:       normalizeLanguage(in.DefaultLanguage),
		WeekendDays:           wknd,
		RetentionDays:         ret,
		LocationRetentionDays: locRet,
		EnabledModules:        mods,
		Departments:           depts,
		DefaultShift:          shift,
		SignInPolicy:          policy,
		EmailSettings:         emailCfg,
		OnboardingConfig:      onbCfg,
		CreatedAtUTC:          now,
		UpdatedAtUTC:          now,
	}
	err = s.uow.Do(ctx, func(txCtx context.Context) error {
		if err := s.repo.Create(txCtx, c); err != nil {
			return err
		}
		actor, _ := security.PrincipalFromContext(txCtx)
		return s.bus.Publish(txCtx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          compEvents.EventCompanyCreated,
			CompanyID:     c.ID,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "company",
			TargetID:      c.ID,
			Summary:       "Created company " + c.Name,
			OccurredAtUTC: now,
		})
	})
	return c, err
}

// UpsertBySlug creates a new company or updates an existing one with the same slug (idempotent wizard apply).
func (s *Service) UpsertBySlug(ctx context.Context, in CreateInput) (domain.Company, error) {
	existing, err := s.repo.GetBySlug(ctx, in.Slug)
	if err != nil {
		if errors.Is(err, domain.ErrCompanyNotFound) {
			return s.Create(ctx, in)
		}
		return domain.Company{}, err
	}
	name := strings.TrimSpace(in.Name)
	return s.UpdateSettings(ctx, existing.ID, UpdateSettingsInput{
		Name:                  &name,
		LogoDataURL:           &in.LogoDataURL,
		DefaultTimezone:       &in.DefaultTimezone,
		DefaultLanguage:       &in.DefaultLanguage,
		WeekendDays:           in.WeekendDays,
		RetentionDays:         &in.RetentionDays,
		LocationRetentionDays: &in.LocationRetentionDays,
		EnabledModules:        in.EnabledModules,
		Departments:           in.Departments,
		DefaultShift:          in.DefaultShift,
		SignInPolicy:          in.SignInPolicy,
		EmailSettings:         in.EmailSettings,
		OnboardingConfig:      in.OnboardingConfig,
	})
}

func (s *Service) GetByID(ctx context.Context, id string) (domain.Company, error) {
	return s.repo.GetByID(ctx, id)
}

func (s *Service) GetBySlug(ctx context.Context, slug string) (domain.Company, error) {
	return s.repo.GetBySlug(ctx, slug)
}

func (s *Service) List(ctx context.Context) ([]domain.Company, error) {
	return s.repo.List(ctx)
}

func (s *Service) IsModuleEnabled(ctx context.Context, companyID, moduleID string) (bool, error) {
	c, err := s.repo.GetByID(ctx, companyID)
	if err != nil {
		return false, err
	}
	return slices.Contains(c.EnabledModules, moduleID), nil
}

func (s *Service) UpdateSettings(ctx context.Context, companyID string, in UpdateSettingsInput) (domain.Company, error) {
	var updated domain.Company
	err := s.uow.Do(ctx, func(txCtx context.Context) error {
		c, err := s.repo.GetByID(txCtx, companyID)
		if err != nil {
			return err
		}
		before := map[string]any{
			"defaultTimezone": c.DefaultTimezone,
			"defaultLanguage": c.DefaultLanguage,
			"weekendDays":     slices.Clone(c.WeekendDays),
			"retentionDays":   c.RetentionDays,
			"enabledModules":  slices.Clone(c.EnabledModules),
		}
		if in.Name != nil && strings.TrimSpace(*in.Name) != "" {
			c.Name = strings.TrimSpace(*in.Name)
		}
		if in.LogoDataURL != nil {
			c.LogoDataURL = sanitizeLogoDataURL(*in.LogoDataURL)
		}
		if in.DefaultTimezone != nil && strings.TrimSpace(*in.DefaultTimezone) != "" {
			if _, err := timezone.ValidateIANA(*in.DefaultTimezone); err != nil {
				return domain.ErrInvalidCompany
			}
			c.DefaultTimezone = *in.DefaultTimezone
		}
		if in.DefaultLanguage != nil {
			c.DefaultLanguage = normalizeLanguage(*in.DefaultLanguage)
		}
		if in.WeekendDays != nil {
			wknd, err := timezone.NormalizeWeekend(in.WeekendDays)
			if err != nil {
				return domain.ErrInvalidCompany
			}
			c.WeekendDays = wknd
		}
		if in.RetentionDays != nil {
			if *in.RetentionDays < 30 {
				return domain.ErrInvalidCompany
			}
			c.RetentionDays = *in.RetentionDays
		}
		if in.LocationRetentionDays != nil && *in.LocationRetentionDays >= 1 {
			c.LocationRetentionDays = *in.LocationRetentionDays
		}
		if in.EnabledModules != nil {
			c.EnabledModules = slices.Clone(in.EnabledModules)
		}
		if in.Departments != nil {
			c.Departments = slices.Clone(in.Departments)
		}
		if in.DefaultShift != nil {
			c.DefaultShift = *in.DefaultShift
		}
		if in.SignInPolicy != nil {
			c.SignInPolicy = *in.SignInPolicy
		}
		if in.EmailSettings != nil {
			c.EmailSettings = *in.EmailSettings
		}
		if in.OnboardingConfig != nil {
			c.OnboardingConfig = *in.OnboardingConfig
		}
		c.UpdatedAtUTC = time.Now().UTC()
		if err := s.repo.Update(txCtx, c); err != nil {
			return err
		}
		updated = c
		actor, _ := security.PrincipalFromContext(txCtx)
		return s.bus.Publish(txCtx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          compEvents.EventCompanySettingsUpdated,
			CompanyID:     c.ID,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "company",
			TargetID:      c.ID,
			Summary:       "Updated company settings",
			Before:        before,
			After:         map[string]any{"defaultTimezone": c.DefaultTimezone, "defaultLanguage": c.DefaultLanguage, "weekendDays": c.WeekendDays, "retentionDays": c.RetentionDays, "enabledModules": c.EnabledModules},
			Reason:        "Company settings administration",
			OccurredAtUTC: c.UpdatedAtUTC,
		})
	})
	return updated, err
}

func (s *Service) ExportTemplate(ctx context.Context, companyID string) (domain.CompanyTemplate, error) {
	c, err := s.repo.GetByID(ctx, companyID)
	if err != nil {
		return domain.CompanyTemplate{}, err
	}
	email := c.EmailSettings
	email.HasPassword = false
	return domain.CompanyTemplate{
		SchemaVersion:   "1.0",
		ExportedAtUTC:   time.Now().UTC(),
		DefaultTimezone: c.DefaultTimezone,
		DefaultLanguage: c.DefaultLanguage,
		WeekendDays:     slices.Clone(c.WeekendDays),
		RetentionDays:   c.RetentionDays,
		EnabledModules:  slices.Clone(c.EnabledModules),
		Departments:     slices.Clone(c.Departments),
		DefaultShift:    c.DefaultShift,
		SignInPolicy:    c.SignInPolicy,
		EmailSettings:   email,
	}, nil
}

func (s *Service) ImportTemplate(ctx context.Context, companyID string, tpl domain.CompanyTemplate) (domain.Company, error) {
	ret := tpl.RetentionDays
	if ret < 30 {
		ret = 365
	}
	return s.UpdateSettings(ctx, companyID, UpdateSettingsInput{
		DefaultTimezone: &tpl.DefaultTimezone,
		DefaultLanguage: &tpl.DefaultLanguage,
		WeekendDays:     tpl.WeekendDays,
		RetentionDays:   &ret,
		EnabledModules:  tpl.EnabledModules,
		Departments:     tpl.Departments,
		DefaultShift:    &tpl.DefaultShift,
		SignInPolicy:    &tpl.SignInPolicy,
		EmailSettings:   &tpl.EmailSettings,
	})
}
