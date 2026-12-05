package service

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
	"time"

	authDomain "smart-attendance/internal/modules/auth/domain"
	authSvc "smart-attendance/internal/modules/auth/service"
	compDomain "smart-attendance/internal/modules/companies/domain"
	compSvc "smart-attendance/internal/modules/companies/service"
	"smart-attendance/internal/modules/setup/domain"
	"smart-attendance/internal/modules/setup/repository"
	wsDomain "smart-attendance/internal/modules/worksites/domain"
	wsSvc "smart-attendance/internal/modules/worksites/service"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/setupcfg"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/timezone"
)

type DatabaseTester func(ctx context.Context, adapter, mongoURI, mongoDB string) domain.TestResult

type Service struct {
	drafts    repository.DraftRepository
	companies *compSvc.Service
	auth      *authSvc.Service
	worksites *wsSvc.Service
	cfgStore      *setupcfg.Store
	tokMgr        *setupcfg.SetupTokenManager
	dbTester      DatabaseTester
	wizardEnabled bool
}

func NewService(
	drafts repository.DraftRepository,
	companies *compSvc.Service,
	auth *authSvc.Service,
	worksites *wsSvc.Service,
	cfgStore *setupcfg.Store,
	tokMgr *setupcfg.SetupTokenManager,
	dbTester DatabaseTester,
) *Service {
	return &Service{
		drafts:        drafts,
		companies:     companies,
		auth:          auth,
		worksites:     worksites,
		cfgStore:      cfgStore,
		tokMgr:        tokMgr,
		dbTester:      dbTester,
		wizardEnabled: true,
	}
}

func (s *Service) SetWizardEnabled(enabled bool) {
	s.wizardEnabled = enabled
}

type StatusView struct {
	NeedsSetup    bool                  `json:"needsSetup"`
	Locked        bool                  `json:"locked"`
	WizardEnabled bool                  `json:"wizardEnabled"`
	TokenRequired bool                  `json:"tokenRequired"`
	Config        setupcfg.PublicStatus `json:"config"`
}

func (s *Service) Status(ctx context.Context) (StatusView, error) {
	needsBoot, err := s.auth.NeedsBootstrap(ctx)
	if err != nil {
		return StatusView{}, err
	}
	locked := !s.wizardEnabled || s.cfgStore.IsLocked() || !needsBoot
	return StatusView{
		NeedsSetup:    s.wizardEnabled && needsBoot && !s.cfgStore.IsLocked(),
		Locked:        locked,
		WizardEnabled: s.wizardEnabled,
		TokenRequired: s.wizardEnabled && needsBoot && !s.cfgStore.IsLocked(),
		Config:        s.cfgStore.Status(),
	}, nil
}

func (s *Service) VerifyToken(ctx context.Context, token string) error {
	st, err := s.Status(ctx)
	if err != nil {
		return err
	}
	if st.Locked {
		return domain.ErrSetupLocked
	}
	if !s.tokMgr.Verify(token) {
		return domain.ErrInvalidSetupTok
	}
	return nil
}

func DefaultDraft() domain.WizardDraftPayload {
	return domain.WizardDraftPayload{
		CurrentStep: 1,
		Database: domain.DatabaseStep{
			Adapter: "memory",
			MongoDB: "smart_attendance",
		},
		Company: domain.CompanyStep{
			Name:            "Demo",
			Slug:            "demo",
			Code:            "DEMO",
			DefaultTimezone: timezone.DefaultTimezone,
			DefaultLanguage: "en",
			WeekendDays:     []string{"FRI", "SAT"},
			RetentionDays:   365,
		},
		EnabledModules: []string{"companies", "auth", "invitations", "worksites", "employees", "scheduling", "attendance", "geofence", "monitoring", "audit", "hello"},
		WorkSites: []domain.WorkSiteDraft{
			{
				Name:             "Riyadh Olaya HQ",
				SiteType:         "office",
				Timezone:         "Asia/Riyadh",
				Latitude:         24.7136,
				Longitude:        46.6753,
				RadiusMeters:     300,
				VerificationMode: "geofence",
			},
			{
				Name:             "Khurais Remote Field Camp",
				SiteType:         "remote_area",
				Timezone:         "Asia/Riyadh",
				Latitude:         25.072,
				Longitude:        48.055,
				RadiusMeters:     800,
				VerificationMode: "remote_reason",
			},
		},
		Departments:         []string{"Operations", "HR", "Field Engineering"},
		DefaultShift:        compDomain.DefaultShift(),
		SignInPolicy:        compDomain.DefaultSignInPolicy(),
		Email:               domain.EmailDraft{Enabled: false, Provider: "smtp", Port: 587, UseTLS: true},
		SeedSampleWorkspace: true,
	}
}

func sanitizeDraftForStorage(in domain.WizardDraftPayload) domain.WizardDraftPayload {
	out := in
	if out.Database.MongoURI != "" {
		out.Database.HasURI = true
		out.Database.URIMasked = setupcfg.MaskConnectionURI(out.Database.MongoURI)
		out.Database.MongoURI = ""
	}
	if out.Database.MysqlPassword != "" {
		out.Database.MysqlHasPassword = true
		out.Database.MysqlPassword = ""
	}
	out.Admin.Password = ""
	if out.Email.Password != "" {
		out.Email.HasPassword = true
		out.Email.Password = ""
	}
	if out.SignInPolicy.SSOStatus == "" {
		out.SignInPolicy.SSOStatus = "coming_soon"
	}
	return out
}

func (s *Service) GetDraft(ctx context.Context, key string) (domain.WizardDraftPayload, error) {
	rec, ok, err := s.drafts.Get(ctx, key)
	if err != nil {
		return domain.WizardDraftPayload{}, err
	}
	if !ok {
		d := DefaultDraft()
		st := s.cfgStore.Status()
		d.Database.Adapter = st.DBAdapter
		d.Database.MongoDB = st.MongoDB
		d.Database.HasURI = st.HasMongoURI
		d.Database.URIMasked = st.URIMasked
		d.Database.MysqlHost = st.MysqlHost
		d.Database.MysqlPort = st.MysqlPort
		d.Database.MysqlDatabase = st.MysqlDatabase
		d.Database.MysqlUser = st.MysqlUser
		d.Database.MysqlHasPassword = st.MysqlHasPassword
		return d, nil
	}
	return sanitizeDraftForStorage(rec.Payload), nil
}

func (s *Service) SaveDraft(ctx context.Context, key string, in domain.WizardDraftPayload) (domain.WizardDraftPayload, error) {
	if in.CurrentStep < 1 || in.CurrentStep > 9 {
		in.CurrentStep = 1
	}
	if strings.TrimSpace(in.Database.MongoURI) != "" || strings.TrimSpace(in.Database.Adapter) != "" || strings.TrimSpace(in.Database.MysqlHost) != "" {
		_ = s.cfgStore.SaveDatabaseConfigFull(setupcfg.DatabaseInput{
			Adapter:       in.Database.Adapter,
			MongoDB:       in.Database.MongoDB,
			MongoURI:      in.Database.MongoURI,
			MysqlHost:     in.Database.MysqlHost,
			MysqlPort:     in.Database.MysqlPort,
			MysqlDatabase: in.Database.MysqlDatabase,
			MysqlUser:     in.Database.MysqlUser,
			MysqlPassword: in.Database.MysqlPassword,
		})
	}
	if in.Email.Password != "" && in.Company.Slug != "" {
		_ = s.cfgStore.SaveSMTPPassword(in.Company.Slug, in.Email.Password)
	}
	clean := sanitizeDraftForStorage(in)
	err := s.drafts.Save(ctx, domain.WizardDraftRecord{
		Key:          key,
		Payload:      clean,
		UpdatedAtUTC: time.Now().UTC(),
	})
	return clean, err
}

func (s *Service) TestDatabase(ctx context.Context, adapter, mongoURI, mongoDB string) domain.TestResult {
	return s.TestDatabaseStep(ctx, domain.DatabaseStep{
		Adapter:  adapter,
		MongoURI: mongoURI,
		MongoDB:  mongoDB,
	})
}

func (s *Service) TestDatabaseStep(ctx context.Context, cfg domain.DatabaseStep) domain.TestResult {
	cleanAdapter := strings.ToLower(strings.TrimSpace(cfg.Adapter))
	if cleanAdapter == "" || cleanAdapter == "memory" {
		return domain.TestResult{OK: true, Message: "In-memory adapter ready (development mode)"}
	}
	if cleanAdapter == "mysql" {
		host := strings.TrimSpace(cfg.MysqlHost)
		db := strings.TrimSpace(cfg.MysqlDatabase)
		user := strings.TrimSpace(cfg.MysqlUser)
		port := cfg.MysqlPort
		if port <= 0 {
			port = 3306
		}
		if host == "" || db == "" || user == "" {
			return domain.TestResult{OK: false, Message: "MySQL host, database name, and username are required"}
		}
		dialer := net.Dialer{Timeout: 4 * time.Second}
		conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(host, fmt.Sprintf("%d", port)))
		if err != nil {
			return domain.TestResult{OK: false, Message: fmt.Sprintf("MySQL endpoint %s:%d unreachable: %v", host, port, err)}
		}
		_ = conn.Close()
		return domain.TestResult{OK: true, Message: fmt.Sprintf("MySQL endpoint %s:%d reachable (database %s)", host, port, db)}
	}
	if cleanAdapter != "mongo" {
		return domain.TestResult{OK: false, Message: "Unsupported adapter: " + cleanAdapter}
	}
	if strings.TrimSpace(cfg.MongoURI) == "" {
		return domain.TestResult{OK: false, Message: "MongoDB connection URI is required"}
	}
	parsed, err := url.Parse(strings.TrimSpace(cfg.MongoURI))
	if err != nil || (parsed.Scheme != "mongodb" && parsed.Scheme != "mongodb+srv") {
		return domain.TestResult{OK: false, Message: "URI must start with mongodb:// or mongodb+srv://"}
	}
	if s.dbTester == nil {
		return domain.TestResult{OK: true, Message: "MongoDB URI syntax validated"}
	}
	return s.dbTester(ctx, cleanAdapter, strings.TrimSpace(cfg.MongoURI), strings.TrimSpace(cfg.MongoDB))
}

func isBlockedEmailHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if h == "" || h == "localhost" || strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".internal") {
		return true
	}
	ips, err := net.LookupIP(h)
	if err != nil {
		return false
	}
	for _, ip := range ips {
		if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() {
			return true
		}
	}
	return false
}

func (s *Service) TestEmail(ctx context.Context, cfg domain.EmailDraft) domain.TestResult {
	if !cfg.Enabled {
		return domain.TestResult{OK: true, Message: "Email notifications disabled; delivery skipped cleanly"}
	}
	host := strings.TrimSpace(cfg.Host)
	if host == "" || cfg.Port <= 0 || cfg.Port > 65535 || !strings.Contains(cfg.FromEmail, "@") {
		return domain.TestResult{OK: false, Message: "Provide valid SMTP host, port, and From email"}
	}
	allowedPorts := map[int]bool{25: true, 465: true, 587: true, 2525: true}
	if !allowedPorts[cfg.Port] {
		return domain.TestResult{OK: false, Message: "SMTP port must be 25, 465, 587, or 2525"}
	}
	if isBlockedEmailHost(host) {
		return domain.TestResult{OK: false, Message: "Blocked internal or link-local SMTP host"}
	}
	dialer := net.Dialer{Timeout: 3 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(host, fmt.Sprintf("%d", cfg.Port)))
	if err != nil {
		return domain.TestResult{OK: false, Message: "SMTP reachability check failed: " + err.Error()}
	}
	_ = conn.Close()
	return domain.TestResult{OK: true, Message: fmt.Sprintf("SMTP endpoint %s:%d reachable", host, cfg.Port)}
}

type ApplyResult struct {
	Company     compDomain.Company `json:"company"`
	AdminSession *authSvc.SessionResult `json:"adminSession,omitempty"`
}

func slugify(name, rawSlug string) string {
	src := strings.TrimSpace(rawSlug)
	if src == "" {
		src = strings.TrimSpace(name)
	}
	src = strings.ToLower(src)
	var b strings.Builder
	lastDash := false
	for _, r := range src {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			lastDash = false
		} else if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
			lastDash = true
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return "primary-company"
	}
	return out
}

func (s *Service) applyCompanyAndSites(ctx context.Context, in domain.WizardDraftPayload) (compDomain.Company, error) {
	slug := slugify(in.Company.Name, in.Company.Slug)
	emailCfg := compDomain.EmailSettings{
		Enabled:     in.Email.Enabled,
		Provider:    in.Email.Provider,
		Host:        in.Email.Host,
		Port:        in.Email.Port,
		Username:    in.Email.Username,
		FromEmail:   in.Email.FromEmail,
		UseTLS:      in.Email.UseTLS,
		HasPassword: in.Email.Password != "" || in.Email.HasPassword,
	}
	if in.Email.Password != "" {
		if err := s.cfgStore.SaveSMTPPassword(slug, in.Email.Password); err != nil {
			return compDomain.Company{}, err
		}
	}

	comp, err := s.companies.UpsertBySlug(ctx, compSvc.CreateInput{
		Name:            in.Company.Name,
		Slug:            slug,
		Code:            in.Company.Code,
		IsDemo:          strings.EqualFold(strings.TrimSpace(in.Company.Code), compDomain.DemoCompanyCode),
		LogoDataURL:     in.Company.LogoDataURL,
		DefaultTimezone: in.Company.DefaultTimezone,
		DefaultLanguage: in.Company.DefaultLanguage,
		WeekendDays:     in.Company.WeekendDays,
		RetentionDays:   in.Company.RetentionDays,
		EnabledModules:  in.EnabledModules,
		Departments:     in.Departments,
		DefaultShift:    &in.DefaultShift,
		SignInPolicy:    &in.SignInPolicy,
		EmailSettings:   &emailCfg,
	})
	if err != nil {
		return compDomain.Company{}, err
	}

	scopedCtx := tenant.WithCompanyID(ctx, comp.ID)
	for _, ws := range in.WorkSites {
		if strings.TrimSpace(ws.Name) == "" {
			continue
		}
		tz := strings.TrimSpace(ws.Timezone)
		if tz == "" {
			tz = comp.DefaultTimezone
		}
		st := wsDomain.SiteOffice
		if ws.SiteType == string(wsDomain.SiteRemoteArea) {
			st = wsDomain.SiteRemoteArea
		}
		vm := wsDomain.VerifyGeofence
		if ws.VerificationMode == string(wsDomain.VerifyRemoteReason) {
			vm = wsDomain.VerifyRemoteReason
		} else if ws.VerificationMode == string(wsDomain.VerifySupervisorApproval) {
			vm = wsDomain.VerifySupervisorApproval
		}
		_, err := s.worksites.UpsertByName(scopedCtx, wsSvc.CreateInput{
			Name:             ws.Name,
			SiteType:         st,
			Timezone:         tz,
			Latitude:         ws.Latitude,
			Longitude:        ws.Longitude,
			RadiusMeters:     ws.RadiusMeters,
			VerificationMode: vm,
			ShiftStartLocal:  in.DefaultShift.StartLocal,
			ShiftEndLocal:    in.DefaultShift.EndLocal,
		})
		if err != nil {
			return compDomain.Company{}, err
		}
	}
	return comp, nil
}

func (s *Service) ApplyFirstRun(ctx context.Context, setupToken string, in domain.WizardDraftPayload) (ApplyResult, error) {
	if err := s.VerifyToken(ctx, setupToken); err != nil {
		return ApplyResult{}, err
	}
	if strings.TrimSpace(in.Admin.FullName) == "" || !strings.Contains(in.Admin.Email, "@") || len(in.Admin.Password) < 10 {
		return ApplyResult{}, domain.ErrInvalidAdminUser
	}
	if err := s.cfgStore.SaveDatabaseConfigFull(setupcfg.DatabaseInput{
		Adapter:       in.Database.Adapter,
		MongoDB:       in.Database.MongoDB,
		MongoURI:      in.Database.MongoURI,
		MysqlHost:     in.Database.MysqlHost,
		MysqlPort:     in.Database.MysqlPort,
		MysqlDatabase: in.Database.MysqlDatabase,
		MysqlUser:     in.Database.MysqlUser,
		MysqlPassword: in.Database.MysqlPassword,
	}); err != nil {
		return ApplyResult{}, err
	}
	comp, err := s.applyCompanyAndSites(ctx, in)
	if err != nil {
		return ApplyResult{}, err
	}
	user, err := s.auth.EnsureUser(ctx, comp.ID, in.Admin.FullName, in.Admin.Email, in.Admin.Password, security.RoleSuperAdmin)
	if err != nil {
		return ApplyResult{}, err
	}
	sess, err := s.auth.IssueSessionForUser(ctx, user)
	if err != nil {
		return ApplyResult{}, err
	}
	if err := s.cfgStore.Lock(); err != nil {
		return ApplyResult{}, err
	}
	s.tokMgr.MarkLocked()
	_, _ = s.SaveDraft(ctx, "first-run", in)
	return ApplyResult{Company: comp, AdminSession: &sess}, nil
}

func (s *Service) ApplyCompanyOnboarding(ctx context.Context, in domain.WizardDraftPayload) (ApplyResult, error) {
	p, ok := security.PrincipalFromContext(ctx)
	if !ok || p.Role != security.RoleSuperAdmin {
		return ApplyResult{}, errors.New("SuperAdmin role required")
	}
	comp, err := s.applyCompanyAndSites(ctx, in)
	if err != nil {
		return ApplyResult{}, err
	}
	if strings.TrimSpace(in.Admin.Email) != "" && len(in.Admin.Password) >= 10 {
		name := strings.TrimSpace(in.Admin.FullName)
		if name == "" {
			name = comp.Name + " Admin"
		}
		_, err := s.auth.EnsureUser(ctx, comp.ID, name, in.Admin.Email, in.Admin.Password, security.RoleCompanyAdmin)
		if err != nil && !errors.Is(err, authDomain.ErrUserExists) {
			return ApplyResult{}, err
		}
	}
	_, _ = s.SaveDraft(ctx, "company:"+p.UserID, in)
	return ApplyResult{Company: comp}, nil
}
