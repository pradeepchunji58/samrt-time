package setup_test

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	authMem "smart-attendance/internal/modules/auth/adapters/memory"
	authSvc "smart-attendance/internal/modules/auth/service"
	compMem "smart-attendance/internal/modules/companies/adapters/memory"
	compSvc "smart-attendance/internal/modules/companies/service"
	setupMem "smart-attendance/internal/modules/setup/adapters/memory"
	"smart-attendance/internal/modules/setup/domain"
	setupSvc "smart-attendance/internal/modules/setup/service"
	wsMem "smart-attendance/internal/modules/worksites/adapters/memory"
	wsSvc "smart-attendance/internal/modules/worksites/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/setupcfg"
	"smart-attendance/internal/platform/uow"
	"smart-attendance/internal/platform/crypto"
)

func TestSetupWizardTokenGateDraftAndLock(t *testing.T) {
	ctx := context.Background()
	cipher := crypto.NewFieldCipher([]byte("01234567890123456789012345678901"), []byte("abcdefghijklmnopqrstuvwxyz012345"))
	cfgStore, err := setupcfg.NewStore(filepath.Join(t.TempDir(), "setup.enc.json"), cipher)
	if err != nil {
		t.Fatal(err)
	}
	tokMgr, err := setupcfg.NewSetupTokenManager("one-time-setup-tok")
	if err != nil {
		t.Fatal(err)
	}

	bus := events.NewInMemoryBus()
	compService := compSvc.NewService(compMem.NewCompanyRepo(), uow.NoopUnitOfWork{}, bus)
	authRepo := authMem.NewAuthRepo()
	authService := authSvc.NewService(
		authRepo,
		authRepo,
		authRepo,
		uow.NoopUnitOfWork{},
		bus,
		30*time.Minute,
		12*time.Hour,
		func(ctx context.Context, name, slug string) (string, error) {
			c, err := compService.Create(ctx, compSvc.CreateInput{Name: name, Slug: slug})
			return c.ID, err
		},
		func(ctx context.Context, slug string) (string, error) {
			c, err := compService.GetBySlug(ctx, slug)
			return c.ID, err
		},
	)
	wsService := wsSvc.NewService(wsMem.NewWorkSiteRepo(), uow.NoopUnitOfWork{}, bus)
	svc := setupSvc.NewService(setupMem.NewDraftRepo(), compService, authService, wsService, cfgStore, tokMgr, nil)

	if err := svc.VerifyToken(ctx, "wrong"); err == nil {
		t.Fatal("expected invalid setup token error")
	}
	if err := svc.VerifyToken(ctx, "one-time-setup-tok"); err != nil {
		t.Fatalf("expected valid token, got %v", err)
	}

	draft := setupSvc.DefaultDraft()
	draft.CurrentStep = 4
	draft.Database = domain.DatabaseStep{
		Adapter:  "mongo",
		MongoURI: "mongodb+srv://user:secretpass@cluster0.example.net/asmart",
		MongoDB:  "ASmart",
	}
	saved, err := svc.SaveDraft(ctx, "first-run", draft)
	if err != nil {
		t.Fatal(err)
	}
	if saved.Database.MongoURI != "" || !saved.Database.HasURI {
		t.Fatalf("expected mongoUri to be redacted in saved draft, got %+v", saved.Database)
	}

	// Apply first-run wizard
	draft.Admin = domain.AdminStep{
		FullName: "Amina Al-Mansoor",
		Email:    "amina@desert.sa",
		Password: "StrongPassword123",
	}
	res, err := svc.ApplyFirstRun(ctx, "one-time-setup-tok", draft)
	if err != nil {
		t.Fatalf("apply first run failed: %v", err)
	}
	if res.Company.Slug != "arabian-desert-ops" || res.AdminSession == nil {
		t.Fatalf("unexpected apply result: %+v", res)
	}

	// Setup must now be locked against reuse.
	if err := svc.VerifyToken(ctx, "one-time-setup-tok"); err != domain.ErrSetupLocked {
		t.Fatalf("expected ErrSetupLocked, got %v", err)
	}

	// SuperAdmin can onboard another company without DB/SuperAdmin step idempotently.
	adminCtx := security.WithPrincipal(ctx, res.AdminSession.Principal)
	second := setupSvc.DefaultDraft()
	second.Company.Name = "Red Sea Grid"
	second.Company.Slug = "red-sea-grid"
	second.Admin = domain.AdminStep{}
	if _, err := svc.ApplyCompanyOnboarding(adminCtx, second); err != nil {
		t.Fatalf("first add-company apply failed: %v", err)
	}
	if _, err := svc.ApplyCompanyOnboarding(adminCtx, second); err != nil {
		t.Fatalf("repeated idempotent add-company apply failed: %v", err)
	}
}
