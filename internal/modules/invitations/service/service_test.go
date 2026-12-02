package service_test

import (
	"context"
	"errors"
	"testing"
	"time"

	authMem "smart-attendance/internal/modules/auth/adapters/memory"
	authSvc "smart-attendance/internal/modules/auth/service"
	compDomain "smart-attendance/internal/modules/companies/domain"
	compMem "smart-attendance/internal/modules/companies/adapters/memory"
	compSvc "smart-attendance/internal/modules/companies/service"
	empMem "smart-attendance/internal/modules/employees/adapters/memory"
	empSvc "smart-attendance/internal/modules/employees/service"
	invMem "smart-attendance/internal/modules/invitations/adapters/memory"
	"smart-attendance/internal/modules/invitations/domain"
	"smart-attendance/internal/modules/invitations/service"
	"smart-attendance/internal/modules/invitations/storage"
	"smart-attendance/internal/platform/crypto"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

func TestInvitationActivationAndOnboardingFlow(t *testing.T) {
	ctx := context.Background()
	bus := events.NewInMemoryBus()
	cipher := crypto.NewFieldCipher([]byte("01234567890123456789012345678901"), []byte("abcdefghijklmnopqrstuvwxyz012345"))
	compService := compSvc.NewService(compMem.NewCompanyRepo(), uow.NoopUnitOfWork{}, bus)
	comp, err := compService.Create(ctx, compSvc.CreateInput{Name: "Desert Ops", Slug: "desert-ops"})
	if err != nil {
		t.Fatal(err)
	}
	authRepo := authMem.NewAuthRepo()
	authService := authSvc.NewService(
		authRepo, authRepo, authRepo, uow.NoopUnitOfWork{}, bus,
		30*time.Minute, 12*time.Hour,
		func(ctx context.Context, name, slug string) (string, error) {
			c, err := compService.Create(ctx, compSvc.CreateInput{Name: name, Slug: slug})
			return c.ID, err
		},
		func(ctx context.Context, slug string) (string, error) {
			c, err := compService.GetBySlug(ctx, slug)
			return c.ID, err
		},
	)
	empService := empSvc.NewService(empMem.NewEmployeeRepo(), cipher, uow.NoopUnitOfWork{}, bus, nil)
	files, err := storage.NewLocalFileStorage(t.TempDir(), storage.DefaultMaxFileBytes)
	if err != nil {
		t.Fatal(err)
	}
	svc := service.NewService(
		invMem.NewInvitationRepo(),
		files,
		cipher,
		[]byte("test-composite-hash-key-32-bytes"),
		uow.NoopUnitOfWork{},
		bus,
		authService,
		empService,
		func(ctx context.Context, cid string) (compDomain.OnboardingConfig, error) {
			c, err := compService.GetByID(ctx, cid)
			return c.OnboardingConfig, err
		},
	)

	hrCtx := tenant.WithCompanyID(ctx, comp.ID)
	hrCtx = security.WithPrincipal(hrCtx, security.Principal{UserID: "hr-1", CompanyID: comp.ID, Role: security.RoleHR})

	// 1. Saudi ID format enforcement & normalization
	if _, err := svc.CreateInvitation(hrCtx, service.CreateInvitationInput{
		Email: "BAD", Mobile: "0551234567", NationalIDType: domain.IDTypeSaudiNationalID, NationalID: "2099999999",
	}); err == nil {
		t.Fatal("expected error for invalid email or Saudi citizen ID starting with 2")
	}

	inv, err := svc.CreateInvitation(hrCtx, service.CreateInvitationInput{
		Email:          "NOUR@DESERT.SA ",
		Mobile:         "0551234567",
		NationalIDType: domain.IDTypeIqama,
		NationalID:     "2109876543",
		FullName:       "Nour Al-Qahtani",
	})
	if err != nil {
		t.Fatalf("create invitation failed: %v", err)
	}
	if inv.EmailNormalized != "nour@desert.sa" || inv.MobileE164 != "+966551234567" || inv.NationalIDMasked != "******6543" {
		t.Fatalf("unexpected normalization: %+v", inv)
	}

	// Duplicate keys rejected
	if _, err := svc.CreateInvitation(hrCtx, service.CreateInvitationInput{
		Email: "nour@desert.sa", Mobile: "+966551234567", NationalIDType: domain.IDTypeIqama, NationalID: "2109876543",
	}); !errors.Is(err, domain.ErrDuplicateInvitation) {
		t.Fatalf("expected ErrDuplicateInvitation, got %v", err)
	}

	// Issue activation ticket & verify wrong code / wrong keys get generic ErrActivationInvalid
	ticket, err := svc.IssueActivation(hrCtx, inv.ID, 48)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.VerifyActivation(ctx, service.VerifyActivationInput{
		Code: ticket.ActivationCode, Email: "nour@desert.sa", Mobile: "+966551234567", NationalID: "2999999999",
	}, "mobile", "127.0.0.1"); !errors.Is(err, domain.ErrActivationInvalid) {
		t.Fatalf("expected generic ErrActivationInvalid on mismatch, got %v", err)
	}

	// Valid activation succeeds and issues restricted onboarding session
	actRes, err := svc.VerifyActivation(ctx, service.VerifyActivationInput{
		Code: ticket.ActivationCode, Email: "nour@desert.sa", Mobile: "0551234567", NationalID: "2109876543",
	}, "mobile", "127.0.0.1")
	if err != nil {
		t.Fatalf("verify activation failed: %v", err)
	}
	principal, err := authService.AuthenticateSession(ctx, actRes.RawOnboardingToken)
	if err != nil || principal.Scope != security.ScopeOnboarding {
		t.Fatalf("expected restricted onboarding session scope, got err=%v principal=%+v", err, principal)
	}

	// Reused code fails
	if _, err := svc.VerifyActivation(ctx, service.VerifyActivationInput{
		Code: ticket.ActivationCode, Email: "nour@desert.sa", Mobile: "0551234567", NationalID: "2109876543",
	}, "mobile", "127.0.0.1"); !errors.Is(err, domain.ErrActivationInvalid) {
		t.Fatalf("expected reused code to fail, got %v", err)
	}

	// Save & submit onboarding, then approve -> temp password requires change on first login
	if _, _, err := svc.SaveOnboardingDraft(hrCtx, inv.ID, domain.OnboardingSubmission{
		ConsentAccepted: true,
		FullNameEN:      "Nour Al-Qahtani",
		FullNameAR:      "نور القحطاني",
	}, true); err != nil {
		t.Fatalf("submit failed: %v", err)
	}
	revRes, err := svc.ReviewOnboarding(hrCtx, inv.ID, service.ReviewDecisionInput{Decision: "approve"})
	if err != nil {
		t.Fatalf("approve failed: %v", err)
	}
	if revRes.EmployeeCode == "" || revRes.TemporaryPassword == "" {
		t.Fatalf("expected employee code & temporary password on approval")
	}
	loginRes, err := authService.Login(ctx, "desert-ops", revRes.EmployeeCode, revRes.TemporaryPassword, "phone", "127.0.0.1")
	if err != nil || !loginRes.Principal.MustChangePassword {
		t.Fatalf("expected login with forced password change, got err=%v mustChange=%v", err, loginRes.Principal.MustChangePassword)
	}
}
