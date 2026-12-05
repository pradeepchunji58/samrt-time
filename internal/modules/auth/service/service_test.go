package service_test

import (
	"context"
	"errors"
	"testing"
	"time"

	authMem "smart-attendance/internal/modules/auth/adapters/memory"
	"smart-attendance/internal/modules/auth/domain"
	"smart-attendance/internal/modules/auth/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/uow"
)

func TestIdentityWrongPasswordLockoutExpiryRevocationAndCrossCompany(t *testing.T) {
	ctx := context.Background()
	repo := authMem.NewAuthRepo()
	bus := events.NewInMemoryBus()

	now := time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	slugs := map[string]string{"comp-a": "cid-a", "comp-b": "cid-b"}

	svc := service.NewService(
		repo, repo, repo, uow.NoopUnitOfWork{}, bus,
		30*time.Minute, 2*time.Hour,
		func(_ context.Context, _, slug string) (string, error) { return slugs[slug], nil },
		func(_ context.Context, slug string) (string, error) {
			if cid, ok := slugs[slug]; ok {
				return cid, nil
			}
			return "", errors.New("unknown company")
		},
	)
	svc.SetNowFunc(func() time.Time { return now })

	_, err := svc.RegisterUser(ctx, "cid-a", "EMP-101", "Tariq", "tariq@compa.sa", "CorrectPass#2026", security.RoleEmployee, false)
	if err != nil {
		t.Fatal(err)
	}

	// Wrong password 5 times -> triggers lockout
	for i := 0; i < 4; i++ {
		if _, err := svc.Login(ctx, "comp-a", "EMP-101", "WrongPass!", "Chrome", "10.0.0.1"); !errors.Is(err, domain.ErrInvalidCredentials) {
			t.Fatalf("attempt %d expected ErrInvalidCredentials, got %v", i+1, err)
		}
	}
	if _, err := svc.Login(ctx, "comp-a", "EMP-101", "WrongPass!", "Chrome", "10.0.0.1"); !errors.Is(err, domain.ErrAccountLocked) {
		t.Fatalf("attempt 5 expected ErrAccountLocked, got %v", err)
	}
	if _, err := svc.Login(ctx, "comp-a", "EMP-101", "CorrectPass#2026", "Chrome", "10.0.0.1"); !errors.Is(err, domain.ErrAccountLocked) {
		t.Fatalf("locked account must reject even correct password, got %v", err)
	}

	// Wrong company code returns identical generic ErrInvalidCredentials
	now = now.Add(16 * time.Minute)
	if _, err := svc.Login(ctx, "unknown-co", "EMP-101", "CorrectPass#2026", "Chrome", "10.0.0.1"); !errors.Is(err, domain.ErrInvalidCredentials) {
		t.Fatalf("expected generic ErrInvalidCredentials for unknown company, got %v", err)
	}

	// Cross-company login denied with identical generic ErrInvalidCredentials (no leak)
	if _, err := svc.Login(ctx, "comp-b", "EMP-101", "CorrectPass#2026", "Chrome", "10.0.0.1"); !errors.Is(err, domain.ErrInvalidCredentials) {
		t.Fatalf("expected generic ErrInvalidCredentials for cross-company login, got %v", err)
	}

	// Successful login with employeeCode
	res, err := svc.Login(ctx, "comp-a", "EMP-101", "CorrectPass#2026", "Mobile Safari", "10.0.0.2")
	if err != nil {
		t.Fatalf("expected successful login, got %v", err)
	}
	if _, err := svc.AuthenticateSession(ctx, res.RawSessionToken); err != nil {
		t.Fatalf("expected active session valid, got %v", err)
	}

	// Idle expiry (35 min) invalidates session
	now = now.Add(35 * time.Minute)
	if _, err := svc.AuthenticateSession(ctx, res.RawSessionToken); !errors.Is(err, domain.ErrSessionInvalid) {
		t.Fatalf("expected idle expiry ErrSessionInvalid, got %v", err)
	}

	// Re-login & device revocation
	res2, err := svc.Login(ctx, "comp-a", "EMP-101", "CorrectPass#2026", "Desktop Edge", "10.0.0.3")
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.RevokeSession(ctx, res2.Principal.UserID, res2.Principal.SessionID); err != nil {
		t.Fatalf("revoke failed: %v", err)
	}
	if _, err := svc.AuthenticateSession(ctx, res2.RawSessionToken); !errors.Is(err, domain.ErrSessionInvalid) {
		t.Fatalf("expected revoked session ErrSessionInvalid, got %v", err)
	}
}
