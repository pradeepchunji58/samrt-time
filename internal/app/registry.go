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
	attSvc "smart-attendance/internal/modules/attendance/service"
	"smart-attendance/internal/modules/audit"
	auSvc "smart-attendance/internal/modules/audit/service"
	"smart-attendance/internal/modules/auth"
	ahttp "smart-attendance/internal/modules/auth/http"
	authSvc "smart-attendance/internal/modules/auth/service"
	"smart-attendance/internal/modules/companies"
	compSvc "smart-attendance/internal/modules/companies/service"
	"smart-attendance/internal/modules/employees"
	empSvc "smart-attendance/internal/modules/employees/service"
	"smart-attendance/internal/modules/hello"
	helloSvc "smart-attendance/internal/modules/hello/service"
	"smart-attendance/internal/modules/setup"
	setupDomain "smart-attendance/internal/modules/setup/domain"
	setupSvc "smart-attendance/internal/modules/setup/service"
	"smart-attendance/internal/modules/worksites"
	wsSvc "smart-attendance/internal/modules/worksites/service"
	"smart-attendance/internal/platform/crypto"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/migrations"
	"smart-attendance/internal/platform/module"
	"smart-attendance/internal/platform/persistence"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/setupcfg"
	"smart-attendance/internal/platform/timezone"
)

type Config struct {
	DBAdapter         string
	JWTSecret         []byte
	DataEncryptionKey []byte
	SearchHashKey     []byte
	CookieSecure      bool
	StaticDir         string
	AccessTokenTTL    time.Duration
	RefreshTokenTTL   time.Duration
	MongoDB           *mongo.Database
	MongoClient       *mongo.Client
	SetupToken        string
	ServerConfigFile  string
	EnableSetupWizard bool
}

type Application struct {
	Router     chi.Router
	Registry   *module.Registry
	SetupToken string
}

// Build constructs the modular monolith using the configured persistence adapter ("memory" or "mongo").
func Build(ctx context.Context, cfg Config, logger *slog.Logger) (*Application, error) {
	if cfg.AccessTokenTTL == 0 {
		cfg.AccessTokenTTL = 15 * time.Minute
	}
	if cfg.RefreshTokenTTL == 0 {
		cfg.RefreshTokenTTL = 7 * 24 * time.Hour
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

	bus := events.NewInMemoryBus()
	cipher := crypto.NewFieldCipher(cfg.DataEncryptionKey, cfg.SearchHashKey)
	tm := security.NewTokenManager(cfg.JWTSecret, cfg.AccessTokenTTL)

	companyService := compSvc.NewService(stores.Companies, stores.UnitOfWork, bus)
	workSiteService := wsSvc.NewService(stores.WorkSites, stores.UnitOfWork, bus)
	employeeService := empSvc.NewService(stores.Employees, cipher, stores.UnitOfWork, bus, func(ctx context.Context, cid string) (int, error) {
		c, err := companyService.GetByID(ctx, cid)
		if err != nil {
			return 365, err
		}
		return c.RetentionDays, nil
	})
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
	auditService := auSvc.NewService(stores.Audit)
	helloService := helloSvc.NewService(stores.Hello, stores.UnitOfWork, bus)

	compMod := companies.NewModule(companyService, stores.CompanyIdx)
	wsMod := worksites.NewModule(workSiteService, stores.WorkSiteIdx)
	empMod := employees.NewModule(employeeService, stores.EmployeeIdx)
	attMod := attendance.NewModule(attendanceService, stores.AttendanceIdx)
	auMod := audit.NewModule(auditService, stores.AuditIdx)
	helloMod := hello.NewModule(helloService, stores.HelloIdx)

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

	authService := authSvc.NewService(stores.Users, stores.RefreshTokens, tm, stores.UnitOfWork, bus, cfg.RefreshTokenTTL, func(ctx context.Context, name, slug string) (string, error) {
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
	})
	authMod := auth.NewModule(authService, cfg.CookieSecure, menuBuilder, stores.AuthIdx)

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

	registry, err = module.NewRegistry(compMod, authMod, wsMod, empMod, attMod, auMod, helloMod, setupMod)
	if err != nil {
		return nil, err
	}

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

		api.Group(func(protected chi.Router) {
			protected.Use(security.AuthMiddleware(tm))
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
			defComp, cerr := companyService.UpsertBySlug(ctx, compSvc.CreateInput{
				Name:            "Arabian Desert Operations",
				Slug:            "arabian-desert-ops",
				DefaultTimezone: timezone.DefaultTimezone,
				DefaultLanguage: "en",
				WeekendDays:     timezone.DefaultWeekendDays,
				RetentionDays:   365,
			})
			if cerr == nil {
				_, _ = authService.EnsureUser(ctx, defComp.ID, "Workspace Administrator", "admin@smartattendance.local", "admin@123", security.RoleSuperAdmin)
			}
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
