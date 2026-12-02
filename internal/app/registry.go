package app

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"time"

	"github.com/go-chi/chi/v5"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/attendance"
	attDomain "smart-attendance/internal/modules/attendance/domain"
	attSvc "smart-attendance/internal/modules/attendance/service"
	"smart-attendance/internal/modules/audit"
	auSvc "smart-attendance/internal/modules/audit/service"
	"smart-attendance/internal/modules/auth"
	ahttp "smart-attendance/internal/modules/auth/http"
	authSvc "smart-attendance/internal/modules/auth/service"
	"smart-attendance/internal/modules/companies"
	compDomain "smart-attendance/internal/modules/companies/domain"
	compSvc "smart-attendance/internal/modules/companies/service"
	"smart-attendance/internal/modules/employees"
	empSvc "smart-attendance/internal/modules/employees/service"
	"smart-attendance/internal/modules/geofence"
	gfDomain "smart-attendance/internal/modules/geofence/domain"
	gfSvc "smart-attendance/internal/modules/geofence/service"
	"smart-attendance/internal/modules/hello"
	helloSvc "smart-attendance/internal/modules/hello/service"
	"smart-attendance/internal/modules/invitations"
	invSvc "smart-attendance/internal/modules/invitations/service"
	"smart-attendance/internal/modules/invitations/storage"
	"smart-attendance/internal/modules/monitoring"
	"smart-attendance/internal/modules/monitoring/realtime"
	monSvc "smart-attendance/internal/modules/monitoring/service"
	"smart-attendance/internal/modules/scheduling"
	schDomain "smart-attendance/internal/modules/scheduling/domain"
	schSvc "smart-attendance/internal/modules/scheduling/service"
	"smart-attendance/internal/modules/setup"
	setupDomain "smart-attendance/internal/modules/setup/domain"
	setupSvc "smart-attendance/internal/modules/setup/service"
	"smart-attendance/internal/modules/worksites"
	wsDomain "smart-attendance/internal/modules/worksites/domain"
	wsSvc "smart-attendance/internal/modules/worksites/service"
	"smart-attendance/internal/platform/crypto"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/migrations"
	"smart-attendance/internal/platform/module"
	"smart-attendance/internal/platform/persistence"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/setupcfg"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/timezone"
)

type Config struct {
	DBAdapter          string
	DataEncryptionKey  []byte
	SearchHashKey      []byte
	CookieSecure       bool
	StaticDir          string
	FileStorageDir     string
	SessionIdleTTL     time.Duration
	SessionAbsoluteTTL time.Duration
	MongoDB            *mongo.Database
	MongoClient        *mongo.Client
	SetupToken         string
	ServerConfigFile   string
	EnableSetupWizard  bool
}

type Application struct {
	Router     chi.Router
	Registry   *module.Registry
	SetupToken string
}

// Build constructs the modular monolith using the configured persistence adapter ("memory" or "mongo").
func Build(ctx context.Context, cfg Config, logger *slog.Logger) (*Application, error) {
	if cfg.SessionIdleTTL == 0 {
		cfg.SessionIdleTTL = 30 * time.Minute
	}
	if cfg.SessionAbsoluteTTL == 0 {
		cfg.SessionAbsoluteTTL = 12 * time.Hour
	}
	if cfg.FileStorageDir == "" {
		cfg.FileStorageDir = filepath.Join(os.TempDir(), "smart-attendance-uploads")
	}
	if cfg.DBAdapter == "" {
		if cfg.MongoDB != nil {
			cfg.DBAdapter = "mongo"
		} else {
			cfg.DBAdapter = "memory"
		}
	}

	stores, err := persistence.NewStoreSet(ctx, cfg.DBAdapter, cfg.MongoClient, cfg.MongoDB)
	if err != nil {
		return nil, err
	}
	fileStore, err := storage.NewLocalFileStorage(cfg.FileStorageDir, storage.DefaultMaxFileBytes)
	if err != nil {
		return nil, err
	}

	bus := events.NewInMemoryBus()
	cipher := crypto.NewFieldCipher(cfg.DataEncryptionKey, cfg.SearchHashKey)
	rtPub := realtime.NewInMemoryRealtimePublisher()

	companyService := compSvc.NewService(stores.Companies, stores.UnitOfWork, bus)
	workSiteService := wsSvc.NewService(stores.WorkSites, stores.UnitOfWork, bus)
	employeeService := empSvc.NewService(stores.Employees, cipher, stores.UnitOfWork, bus, func(ctx context.Context, cid string) (int, error) {
		c, err := companyService.GetByID(ctx, cid)
		if err != nil {
			return 365, err
		}
		return c.RetentionDays, nil
	})
	geofenceService := gfSvc.NewService(stores.Geofence, stores.UnitOfWork, bus)
	schedulingService := schSvc.NewService(
		stores.Scheduling,
		stores.UnitOfWork,
		bus,
		employeeService.VisibleTeamUserIDs,
		func(ctx context.Context, userID string) (string, error) {
			e, err := employeeService.FindByUserID(ctx, userID)
			return e.WorkSiteID, err
		},
	)

	attendanceService := attSvc.NewService(
		stores.Attendance,
		stores.UnitOfWork,
		bus,
		func(ctx context.Context, siteID string) (attSvc.WorkSiteInfo, error) {
			ws, err := workSiteService.GetByID(ctx, siteID)
			if err != nil {
				return attSvc.WorkSiteInfo{}, err
			}
			return attSvc.WorkSiteInfo{
				ID:              ws.ID,
				Name:            ws.Name,
				Timezone:        ws.Timezone,
				Latitude:        ws.Latitude,
				Longitude:       ws.Longitude,
				RadiusMeters:    ws.RadiusMeters,
				ShiftStartLocal: ws.ShiftStartLocal,
				IsRemoteArea:    ws.SiteType == "remote_area",
			}, nil
		},
		func(ctx context.Context, cid string) ([]string, error) {
			c, err := companyService.GetByID(ctx, cid)
			if err != nil {
				return timezone.DefaultWeekendDays, err
			}
			return c.WeekendDays, nil
		},
	)
	attendanceService.SetTeamFilter(employeeService.VisibleTeamUserIDs)
	attendanceService.SetGeofenceEvaluator(func(ctx context.Context, zoneID, employeeID, workSiteID string, in gfDomain.GeofenceCheckInput) (gfDomain.GeofenceEvaluation, error) {
		return geofenceService.EvaluateCheck(ctx, zoneID, employeeID, workSiteID, in)
	})
	attendanceService.SetScheduleResolver(func(ctx context.Context, employeeID, workSiteID, dateStr string) (attDomain.ScheduleExpectation, error) {
		rs, err := schedulingService.ResolveForEmployee(ctx, employeeID, workSiteID, dateStr)
		if err != nil {
			return attDomain.ScheduleExpectation{}, err
		}
		return attDomain.ScheduleExpectation{
			Kind:                     rs.Kind,
			IsWorkingDay:             rs.IsWorkingDay,
			IsHoliday:                rs.IsHoliday,
			IsWeeklyOff:              rs.IsWeeklyOff,
			StartLocal:               rs.StartLocal,
			EndLocal:                 rs.EndLocal,
			CrossesMidnight:          rs.CrossesMidnight,
			RequiredMinutes:          rs.RequiredMinutes,
			GraceLateMinutes:         rs.GraceLateMinutes,
			GraceEarlyLeaveMinutes:   rs.GraceEarlyLeaveMinutes,
			HalfDayThresholdMinutes:  rs.HalfDayThresholdMinutes,
			OvertimeThresholdMinutes: rs.OvertimeThresholdMinutes,
		}, nil
	})

	monitoringService := monSvc.NewService(
		stores.Monitoring,
		rtPub,
		bus,
		func(ctx context.Context) ([]empDomain.EmployeeDTO, error) {
			return employeeService.List(ctx, "")
		},
		func(ctx context.Context) ([]attDomain.AttendanceRecord, error) {
			return attendanceService.List(ctx, "")
		},
		employeeService.VisibleTeamUserIDs,
		func(ctx context.Context, cid string) (int, error) {
			c, err := companyService.GetByID(ctx, cid)
			if err != nil {
				return 30, err
			}
			return c.LocationRetentionDays, nil
		},
	)

	auditService := auSvc.NewService(stores.Audit)
	helloService := helloSvc.NewService(stores.Hello, stores.UnitOfWork, bus)

	var registry *module.Registry
	menuBuilder := func(reqCtx context.Context, companyID string) []module.MenuEntry {
		var enabled []string
		if companyID != "" {
			if c, err := companyService.GetByID(reqCtx, companyID); err == nil {
				enabled = c.EnabledModules
			}
		}
		var entries []module.MenuEntry
		for _, d := range registry.Descriptors() {
			if len(enabled) > 0 && !slices.Contains(enabled, d.ID) {
				continue
			}
			entries = append(entries, d.MenuEntries...)
		}
		sort.Slice(entries, func(i, j int) bool { return entries[i].Order < entries[j].Order })
		return entries
	}

	authService := authSvc.NewService(
		stores.Users,
		stores.Sessions,
		stores.Lockouts,
		stores.UnitOfWork,
		bus,
		cfg.SessionIdleTTL,
		cfg.SessionAbsoluteTTL,
		func(ctx context.Context, name, slug string) (string, error) {
			c, err := companyService.Create(ctx, compSvc.CreateInput{
				Name:            name,
				Slug:            slug,
				DefaultTimezone: timezone.DefaultTimezone,
				WeekendDays:     timezone.DefaultWeekendDays,
				RetentionDays:   365,
			})
			if err != nil {
				return "", err
			}
			return c.ID, nil
		},
		func(ctx context.Context, slug string) (string, error) {
			c, err := companyService.GetBySlug(ctx, slug)
			if err != nil {
				return "", err
			}
			return c.ID, nil
		},
	)

	invitationsService := invSvc.NewService(
		stores.Invitations,
		fileStore,
		cipher,
		cfg.SearchHashKey,
		stores.UnitOfWork,
		bus,
		authService,
		employeeService,
		func(ctx context.Context, cid string) (compDomain.OnboardingConfig, error) {
			c, err := companyService.GetByID(ctx, cid)
			return c.OnboardingConfig, err
		},
	)

	compMod := companies.NewModule(companyService, stores.CompanyIdx)
	authMod := auth.NewModule(authService, cfg.CookieSecure, menuBuilder, stores.AuthIdx)
	wsMod := worksites.NewModule(workSiteService, stores.WorkSiteIdx)
	empMod := employees.NewModule(employeeService, stores.EmployeeIdx)
	invMod := invitations.NewModule(invitationsService, cfg.CookieSecure, stores.InvitationsIdx)
	schMod := scheduling.NewModule(schedulingService, stores.SchedulingIdx)
	attMod := attendance.NewModule(attendanceService, stores.AttendanceIdx)
	gfMod := geofence.NewModule(geofenceService, stores.GeofenceIdx)
	monMod := monitoring.NewModule(monitoringService, stores.MonitoringIdx)
	auMod := audit.NewModule(auditService, stores.AuditIdx)
	helloMod := hello.NewModule(helloService, stores.HelloIdx)

	cfgStore, err := setupcfg.NewStore(cfg.ServerConfigFile, cipher)
	if err != nil {
		return nil, err
	}
	tokMgr, err := setupcfg.NewSetupTokenManager(cfg.SetupToken)
	if err != nil {
		return nil, err
	}
	setupService := setupSvc.NewService(
		stores.WizardDrafts,
		companyService,
		authService,
		workSiteService,
		cfgStore,
		tokMgr,
		func(testCtx context.Context, adapter, mongoURI, mongoDB string) setupDomain.TestResult {
			pingCtx, cancel := context.WithTimeout(testCtx, 6*time.Second)
			defer cancel()
			client, err := mongo.Connect(pingCtx, options.Client().ApplyURI(mongoURI))
			if err != nil {
				return setupDomain.TestResult{OK: false, Message: "MongoDB connect failed: " + err.Error()}
			}
			defer func() { _ = client.Disconnect(context.Background()) }()
			if err := client.Ping(pingCtx, nil); err != nil {
				return setupDomain.TestResult{OK: false, Message: "MongoDB ping failed: " + err.Error()}
			}
			return setupDomain.TestResult{OK: true, Message: "Connected and pinged MongoDB database " + mongoDB}
		},
	)
	setupService.SetWizardEnabled(cfg.EnableSetupWizard)
	setupMod := setup.NewModule(setupService, cfg.CookieSecure)

	registry, err = module.NewRegistry(
		compMod, authMod, wsMod, empMod, invMod, schMod, gfMod, attMod, monMod, auMod, helloMod, setupMod,
	)
	if err != nil {
		return nil, err
	}

	authService.SetPermissionCatalogProvider(func() []authSvc.PermissionInfo {
		var out []authSvc.PermissionInfo
		for _, d := range registry.Descriptors() {
			for _, perm := range d.Permissions {
				out = append(out, authSvc.PermissionInfo{
					Code:        perm.Code,
					ModuleID:    d.ID,
					Description: perm.Description,
				})
			}
		}
		return out
	})

	migRunner := migrations.NewRunner(stores.MigrationStore, stores.UnitOfWork)
	for _, m := range registry.Modules() {
		if err := migRunner.RunModule(ctx, m.ID(), m.Migrations()); err != nil {
			return nil, err
		}
	}
	registry.RegisterEvents(bus)

	r := chi.NewRouter()
	limiter := security.NewRateLimiter(120, 40)
	r.Use(httpx.RequestIDMiddleware)
	r.Use(security.RequestLoggingMiddleware(logger))
	r.Use(limiter.Middleware)
	r.Use(security.CSRFMiddleware(
		ahttp.CSRFCookieName,
		"/api/v1/auth/bootstrap",
		"/api/v1/auth/login",
		"/api/v1/activation/verify",
		"/api/v1/setup/verify-token",
		"/api/v1/setup/draft",
		"/api/v1/setup/test-db",
		"/api/v1/setup/test-email",
		"/api/v1/setup/apply",
	))

	r.Route("/api/v1", func(api chi.Router) {
		api.Get("/health", func(w http.ResponseWriter, r *http.Request) {
			httpx.WriteJSON(w, http.StatusOK, map[string]string{
				"status":    "ok",
				"adapter":   cfg.DBAdapter,
				"requestId": httpx.RequestIDFromContext(r.Context()),
			})
		})
		api.Get("/ready", func(w http.ResponseWriter, r *http.Request) {
			if cfg.MongoClient != nil {
				pingCtx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
				defer cancel()
				if err := cfg.MongoClient.Ping(pingCtx, nil); err != nil {
					httpx.WriteError(w, http.StatusServiceUnavailable, "NOT_READY", "database unavailable")
					return
				}
			}
			httpx.WriteJSON(w, http.StatusOK, map[string]string{
				"status":    "ready",
				"adapter":   cfg.DBAdapter,
				"requestId": httpx.RequestIDFromContext(r.Context()),
			})
		})

		authMod.RegisterPublicRoutes(api)
		setupMod.RegisterPublicRoutes(api)
		invMod.RegisterPublicRoutes(api)

		api.Group(func(onb chi.Router) {
			onb.Use(security.OnboardingAuthMiddleware(authService))
			invMod.RegisterOnboardingRoutes(onb)
		})

		api.Group(func(protected chi.Router) {
			protected.Use(security.SessionAuthMiddleware(authService))
			protected.Get("/modules", func(w http.ResponseWriter, _ *http.Request) {
				httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": registry.Descriptors()})
			})
			registry.MountAll(protected, companyService, "companies", "auth", "setup")
		})
	})

	if cfg.StaticDir != "" {
		r.NotFound(spaHandler(cfg.StaticDir))
	}

	if !cfg.EnableSetupWizard {
		if needs, err := authService.NeedsBootstrap(ctx); err == nil && needs {
			seedDefaultWorkspace(ctx, companyService, authService, workSiteService, employeeService, schedulingService, geofenceService)
		}
	}

	setupTokOut := ""
	if cfg.EnableSetupWizard {
		if needs, err := authService.NeedsBootstrap(ctx); err == nil && needs && !cfgStore.IsLocked() {
			setupTokOut = tokMgr.TokenForStdout()
		}
	}

	return &Application{Router: r, Registry: registry, SetupToken: setupTokOut}, nil
}

func seedDefaultWorkspace(
	ctx context.Context,
	companyService *compSvc.Service,
	authService *authSvc.Service,
	workSiteService *wsSvc.Service,
	employeeService *empSvc.Service,
	schedulingService *schSvc.Service,
	geofenceService *gfSvc.Service,
) {
	defComp, cerr := companyService.UpsertBySlug(ctx, compSvc.CreateInput{
		Name:            "Arabian Desert Operations",
		Slug:            "arabian-desert-ops",
		DefaultTimezone: timezone.DefaultTimezone,
		DefaultLanguage: "en",
		WeekendDays:     timezone.DefaultWeekendDays,
		RetentionDays:   365,
	})
	if cerr != nil {
		return
	}
	adminUser, _ := authService.RegisterUser(ctx, defComp.ID, "ADMIN", "Workspace Administrator", "admin@smartattendance.local", "admin@123", security.RoleSuperAdmin, false)
	scopedCtx := security.WithPrincipal(tenant.WithCompanyID(ctx, defComp.ID), security.Principal{
		UserID:    adminUser.ID,
		CompanyID: defComp.ID,
		Role:      security.RoleSuperAdmin,
	})
	siteHQ, _ := workSiteService.UpsertByName(scopedCtx, wsSvc.CreateInput{
		Name:             "Riyadh Olaya HQ",
		SiteType:         wsDomain.SiteOffice,
		Timezone:         timezone.DefaultTimezone,
		Latitude:         24.7136,
		Longitude:        46.6753,
		RadiusMeters:     300,
		VerificationMode: wsDomain.VerifyGeofence,
		ShiftStartLocal:  "08:30",
		ShiftEndLocal:    "17:00",
	})
	_, _ = geofenceService.CreateZone(scopedCtx, gfDomain.GeofenceZone{
		WorkSiteID:        siteHQ.ID,
		Name:              "Olaya HQ Perimeter",
		Shape:             gfDomain.ShapeCircle,
		CenterLat:         24.7136,
		CenterLng:         46.6753,
		RadiusMeters:      300,
		OutsidePolicy:     gfDomain.OutsideRequireReasonAndApproval,
		MaxAccuracyMeters: 150,
	})
	dayShift, _ := schedulingService.CreateShift(scopedCtx, schDomain.ShiftTemplate{
		Name:                 "Standard Office Day (08:30 - 17:00)",
		Type:                 schDomain.ShiftFixed,
		StartLocal:           "08:30",
		EndLocal:             "17:00",
		RequiredDailyMinutes: 480,
		BreakMinutes:         30,
		GraceLateMinutes:     10,
	})
	mgrUser, _ := authService.RegisterUser(scopedCtx, defComp.ID, "MGR-001", "Faisal Al-Harbi", "faisal.mgr@desert.sa", "Manager@123", security.RoleManager, false)
	empUser, _ := authService.RegisterUser(scopedCtx, defComp.ID, "EMP-001", "Sara Al-Otaibi", "sara@desert.sa", "Employee@123", security.RoleEmployee, false)
	_, _ = employeeService.Create(scopedCtx, empSvc.CreateInput{
		UserID:          mgrUser.ID,
		EmployeeCode:    "MGR-001",
		FullName:        "Faisal Al-Harbi",
		Email:           "faisal.mgr@desert.sa",
		Role:            security.RoleManager,
		Department:      "Operations",
		WorkSiteID:      siteHQ.ID,
		ShiftID:         dayShift.ID,
		NationalID:      "1044556677",
		Mobile:          "+966501112233",
		ConsentAccepted: true,
		ConsentVersion:  "v1.0",
	})
	_, _ = employeeService.Create(scopedCtx, empSvc.CreateInput{
		UserID:          empUser.ID,
		EmployeeCode:    "EMP-001",
		FullName:        "Sara Al-Otaibi",
		Email:           "sara@desert.sa",
		Role:            security.RoleEmployee,
		Department:      "Operations",
		WorkSiteID:      siteHQ.ID,
		ManagerID:       mgrUser.ID,
		ShiftID:         dayShift.ID,
		NationalID:      "1088990011",
		Mobile:          "+966504445566",
		ConsentAccepted: true,
		ConsentVersion:  "v1.0",
	})
}

func spaHandler(staticDir string) http.HandlerFunc {
	fs := http.FileServer(http.Dir(staticDir))
	return func(w http.ResponseWriter, r *http.Request) {
		target := filepath.Join(staticDir, filepath.Clean(r.URL.Path))
		if info, err := os.Stat(target); err == nil && !info.IsDir() {
			fs.ServeHTTP(w, r)
			return
		}
		http.ServeFile(w, r, filepath.Join(staticDir, "index.html"))
	}
}
