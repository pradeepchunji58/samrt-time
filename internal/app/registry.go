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
	empDomain "smart-attendance/internal/modules/employees/domain"
	empSvc "smart-attendance/internal/modules/employees/service"
	"smart-attendance/internal/modules/geofence"
	gfDomain "smart-attendance/internal/modules/geofence/domain"
	gfSvc "smart-attendance/internal/modules/geofence/service"
	"smart-attendance/internal/modules/hello"
	helloSvc "smart-attendance/internal/modules/hello/service"
	"smart-attendance/internal/modules/invitations"
	invSvc "smart-attendance/internal/modules/invitations/service"
	"smart-attendance/internal/modules/invitations/storage"
	"smart-attendance/internal/modules/mobile"
	mobSvc "smart-attendance/internal/modules/mobile/service"
	"smart-attendance/internal/modules/monitoring"
	"smart-attendance/internal/modules/monitoring/realtime"
	monSvc "smart-attendance/internal/modules/monitoring/service"
	"smart-attendance/internal/modules/photos"
	photoDomain "smart-attendance/internal/modules/photos/domain"
	photoSvc "smart-attendance/internal/modules/photos/service"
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
				ID:                  ws.ID,
				Name:                ws.Name,
				Timezone:            ws.Timezone,
				Latitude:            ws.Latitude,
				Longitude:           ws.Longitude,
				RadiusMeters:        ws.RadiusMeters,
				ShiftStartLocal:     ws.ShiftStartLocal,
				IsRemoteArea:        ws.SiteType == "remote_area",
				WebPunchPolicy:      ws.WebPunchPolicy,
				AllowedNetworkCIDRs: ws.AllowedNetworkCIDRs,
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
	attendanceService.SetWorkflowResolver(func(ctx context.Context, cid string) compDomain.AttendanceWorkflowConfig {
		c, err := companyService.GetByID(ctx, cid)
		if err != nil {
			return compDomain.AttendanceWorkflowConfig{ApprovalStages: 2, FieldActivityApprover: "ProjectManager"}
		}
		return c.AttendanceWorkflow
	})
	attendanceService.SetOverviewCounters(
		func(ctx context.Context, workSiteID string) (int, map[string][2]string) {
			emps, _ := employeeService.List(ctx, "")
			photosMap := make(map[string][2]string, len(emps))
			active := 0
			for _, e := range emps {
				photosMap[e.UserID] = [2]string{e.PhotoURL, e.PhotoStatus}
				if e.Active && (workSiteID == "" || e.WorkSiteID == workSiteID) {
					active++
				}
			}
			return active, photosMap
		},
		func(ctx context.Context) int {
			sites, _ := workSiteService.List(ctx)
			return len(sites)
		},
	)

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
		func(ctx context.Context, codeOrSlug string) (string, error) {
			if c, err := companyService.GetByCode(ctx, codeOrSlug); err == nil {
				return c.ID, nil
			}
			c, err := companyService.GetBySlug(ctx, codeOrSlug)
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
	mobileService := mobSvc.NewService(
		companyService, authService, employeeService, workSiteService,
		schedulingService, attendanceService, geofenceService, monitoringService,
		fileStore, bus,
	)
	attendanceService.SetNotificationSender(func(companyID, userID, title, titleAr, body, bodyAr, category string) {
		mobileService.AddNotification(companyID, userID, title, titleAr, body, bodyAr, category)
	})
	mobileMod := mobile.NewModule(mobileService, authService)

	var imgProc photoSvc.ImageProcessor = photoSvc.LocalSoftMatteProcessor{}
	if rembgURL := os.Getenv("REMBG_URL"); rembgURL != "" {
		imgProc = &photoSvc.RembgSidecarProcessor{BaseURL: rembgURL}
	}
	photoService := photoSvc.NewService(imgProc, fileStore, bus, func(ctx context.Context, cid string) photoSvc.CompanyPhotoPolicy {
		c, err := companyService.GetByID(ctx, cid)
		if err != nil {
			return photoSvc.CompanyPhotoPolicy{ChinCropRatio: photoDomain.DefaultChinCropRatio, MaxUploadBytes: photoDomain.MaxUploadBytes, BackgroundRemovalEnabled: true}
		}
		return photoSvc.CompanyPhotoPolicy{
			ChinCropRatio:            c.PhotoSettings.ChinCropRatio,
			RequireHRApproval:        c.PhotoSettings.RequireHRApproval,
			MaxUploadBytes:           int64(c.PhotoSettings.MaxUploadBytes),
			BackgroundRemovalEnabled: c.PhotoSettings.BackgroundRemovalEnabled,
		}
	})
	photoMod := photos.NewModule(photoService, employeeService)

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
		compMod, authMod, wsMod, empMod, photoMod, invMod, schMod, gfMod, attMod, monMod, auMod, helloMod, setupMod, mobileMod,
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

		compMod.RegisterPublicRoutes(api)
		authMod.RegisterPublicRoutes(api)
		setupMod.RegisterPublicRoutes(api)
		invMod.RegisterPublicRoutes(api)

		api.Group(func(onb chi.Router) {
			onb.Use(security.OnboardingAuthMiddleware(authService))
			invMod.RegisterOnboardingRoutes(onb)
		})

		api.Route("/mobile", func(mob chi.Router) {
			mobileMod.RegisterPublicRoutes(mob)
			mob.Group(func(mobProtected chi.Router) {
				mobProtected.Use(security.BearerAuthMiddleware(authService))
				mobileMod.RegisterProtectedRoutes(mobProtected)
			})
		})

		api.Group(func(protected chi.Router) {
			protected.Use(security.SessionAuthMiddleware(authService))
			protected.Get("/modules", func(w http.ResponseWriter, _ *http.Request) {
				httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": registry.Descriptors()})
			})
			registry.MountAll(protected, companyService, "companies", "auth", "setup", "mobile")
			mobileMod.RegisterWebAdminRoutes(protected)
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
	// 1. Primary Demo company ("Demo", code "DEMO") with all 4 demo accounts isolated strictly to DEMO.
	demoComp, cerr := companyService.UpsertBySlug(ctx, compSvc.CreateInput{
		Name:            "Demo",
		Slug:            "demo",
		Code:            compDomain.DemoCompanyCode,
		AppName:         compDomain.DefaultAppName,
		WorkSiteLabel:   compDomain.DefaultWorkSiteLabel,
		IsDemo:          true,
		DefaultTimezone: timezone.DefaultTimezone,
		DefaultLanguage: "en",
		WeekendDays:     timezone.DefaultWeekendDays,
		RetentionDays:   365,
	})
	if cerr == nil {
		demoAdmin, _ := authService.RegisterUser(ctx, demoComp.ID, "ADMIN", "Demo Administrator", "admin@demo.sa", "DemoAdmin@123", security.RoleCompanyAdmin, false)
		demoProj, _ := authService.RegisterUser(ctx, demoComp.ID, "PJM-001", "Nadia Al-Dosari", "nadia.proj@demo.sa", "DemoProj@123", security.RoleProjectAdmin, false)
		demoMgr, _ := authService.RegisterUser(ctx, demoComp.ID, "MGR-001", "Faisal Al-Harbi", "faisal.mgr@demo.sa", "DemoMgr@123", security.RoleManager, false)
		demoEmp, _ := authService.RegisterUser(ctx, demoComp.ID, "EMP-001", "Sara Al-Otaibi", "sara@demo.sa", "DemoEmp@123", security.RoleEmployee, false)

		demoCtx := security.WithPrincipal(tenant.WithCompanyID(ctx, demoComp.ID), security.Principal{
			UserID:    demoAdmin.ID,
			CompanyID: demoComp.ID,
			Role:      security.RoleCompanyAdmin,
		})
		siteHQ, _ := workSiteService.UpsertByName(demoCtx, wsSvc.CreateInput{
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
		_, _ = geofenceService.CreateZone(demoCtx, gfDomain.GeofenceZone{
			WorkSiteID:        siteHQ.ID,
			Name:              "Olaya HQ Perimeter",
			Shape:             gfDomain.ShapeCircle,
			CenterLat:         24.7136,
			CenterLng:         46.6753,
			RadiusMeters:      300,
			OutsidePolicy:     gfDomain.OutsideRequireReasonAndApproval,
			MaxAccuracyMeters: 150,
		})
		dayShift, _ := schedulingService.CreateShift(demoCtx, schDomain.ShiftTemplate{
			Name:                 "Standard Office Day (08:30 - 17:00)",
			Type:                 schDomain.ShiftFixed,
			StartLocal:           "08:30",
			EndLocal:             "17:00",
			RequiredDailyMinutes: 480,
			BreakMinutes:         30,
			GraceLateMinutes:     10,
		})
		_, _ = employeeService.Create(demoCtx, empSvc.CreateInput{
			UserID:          demoProj.ID,
			EmployeeCode:    "PJM-001",
			FullName:        "Nadia Al-Dosari",
			Email:           "nadia.proj@demo.sa",
			Role:            security.RoleProjectAdmin,
			Department:      "Operations",
			WorkSiteID:      siteHQ.ID,
			ShiftID:         dayShift.ID,
			NationalID:      "1033445566",
			Mobile:          "+966509998877",
			ConsentAccepted: true,
			ConsentVersion:  "v1.0",
		})
		_, _ = employeeService.Create(demoCtx, empSvc.CreateInput{
			UserID:          demoMgr.ID,
			EmployeeCode:    "MGR-001",
			FullName:        "Faisal Al-Harbi",
			Email:           "faisal.mgr@demo.sa",
			Role:            security.RoleManager,
			Department:      "Operations",
			WorkSiteID:      siteHQ.ID,
			ShiftID:         dayShift.ID,
			NationalID:      "1044556677",
			Mobile:          "+966501112233",
			ConsentAccepted: true,
			ConsentVersion:  "v1.0",
		})
		_, _ = employeeService.Create(demoCtx, empSvc.CreateInput{
			UserID:          demoEmp.ID,
			EmployeeCode:    "EMP-001",
			FullName:        "Sara Al-Otaibi",
			Email:           "sara@demo.sa",
			Role:            security.RoleEmployee,
			Department:      "Operations",
			WorkSiteID:      siteHQ.ID,
			ManagerID:       demoMgr.ID,
			ShiftID:         dayShift.ID,
			NationalID:      "1088990011",
			Mobile:          "+966504445566",
			ConsentAccepted: true,
			ConsentVersion:  "v1.0",
		})
	}

	// 2. Second sample company ("TDC", code "TDC", non-demo) with isolated users & projects.
	tdcComp, terr := companyService.UpsertBySlug(ctx, compSvc.CreateInput{
		Name:            "TDC",
		Slug:            "tdc",
		Code:            "TDC",
		AllowSeededCode: true,
		AppName:         compDomain.DefaultAppName,
		WorkSiteLabel:   compDomain.DefaultWorkSiteLabel,
		IsDemo:          false,
		DefaultTimezone: timezone.DefaultTimezone,
		DefaultLanguage: "en",
		WeekendDays:     timezone.DefaultWeekendDays,
		RetentionDays:   365,
	})
	if terr == nil {
		tdcAdmin, _ := authService.RegisterUser(ctx, tdcComp.ID, "TDC-ADMIN", "TDC Administrator", "admin@tdc.sa", "TdcAdmin@123", security.RoleCompanyAdmin, false)
		tdcEmp, _ := authService.RegisterUser(ctx, tdcComp.ID, "TDC-001", "Khaled Al-Zahrani", "khaled@tdc.sa", "TdcEmp@123", security.RoleEmployee, false)
		tdcCtx := security.WithPrincipal(tenant.WithCompanyID(ctx, tdcComp.ID), security.Principal{
			UserID:    tdcAdmin.ID,
			CompanyID: tdcComp.ID,
			Role:      security.RoleCompanyAdmin,
		})
		tdcSite, _ := workSiteService.UpsertByName(tdcCtx, wsSvc.CreateInput{
			Name:             "TDC Yanbu Project",
			SiteType:         wsDomain.SiteOffice,
			Timezone:         timezone.DefaultTimezone,
			Latitude:         24.0895,
			Longitude:        38.0618,
			RadiusMeters:     350,
			VerificationMode: wsDomain.VerifyGeofence,
			ShiftStartLocal:  "08:00",
			ShiftEndLocal:    "16:30",
		})
		tdcShift, _ := schedulingService.CreateShift(tdcCtx, schDomain.ShiftTemplate{
			Name:                 "TDC Day Shift (08:00 - 16:30)",
			Type:                 schDomain.ShiftFixed,
			StartLocal:           "08:00",
			EndLocal:             "16:30",
			RequiredDailyMinutes: 480,
			BreakMinutes:         30,
			GraceLateMinutes:     10,
		})
		_, _ = employeeService.Create(tdcCtx, empSvc.CreateInput{
			UserID:          tdcEmp.ID,
			EmployeeCode:    "TDC-001",
			FullName:        "Khaled Al-Zahrani",
			Email:           "khaled@tdc.sa",
			Role:            security.RoleEmployee,
			Department:      "Field Engineering",
			WorkSiteID:      tdcSite.ID,
			ShiftID:         tdcShift.ID,
			NationalID:      "1099887766",
			Mobile:          "+966551234567",
			ConsentAccepted: true,
			ConsentVersion:  "v1.0",
		})
	}
}

// ResetDemoCompany restores baseline demo metadata and settings without touching any real tenant company.
func ResetDemoCompany(ctx context.Context, companyService *compSvc.Service) error {
	c, err := companyService.GetByCode(ctx, compDomain.DemoCompanyCode)
	if err != nil {
		return err
	}
	if !c.IsDemo {
		return compDomain.ErrReservedCompanyCode
	}
	name := "Demo"
	appName := compDomain.DefaultAppName
	wsLabel := compDomain.DefaultWorkSiteLabel
	lang := "en"
	_, err = companyService.UpdateSettings(ctx, c.ID, compSvc.UpdateSettingsInput{
		Name:          &name,
		AppName:       &appName,
		WorkSiteLabel: &wsLabel,
		DefaultLanguage: &lang,
	})
	return err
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
