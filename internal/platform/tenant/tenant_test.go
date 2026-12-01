package tenant

import (
	"context"
	"errors"
	"testing"
)

func TestRequireCompanyIDAndOwnership(t *testing.T) {
	ctx := context.Background()
	if _, err := RequireCompanyID(ctx); !errors.Is(err, ErrMissingCompanyScope) {
		t.Fatalf("expected ErrMissingCompanyScope, got %v", err)
	}
	if _, err := NewScopedKey(ctx, "rec-1"); !errors.Is(err, ErrMissingCompanyScope) {
		t.Fatalf("expected NewScopedKey without tenant to fail")
	}

	companyA := "01950000-0000-7000-8000-000000000001"
	companyB := "01950000-0000-7000-8000-000000000002"
	ctxA := WithCompanyID(ctx, companyA)

	if err := AssertRecordOwned(ctxA, companyA); err != nil {
		t.Fatalf("expected companyA record to pass, got %v", err)
	}
	if err := AssertRecordOwned(ctxA, companyB); !errors.Is(err, ErrCrossTenantAccess) {
		t.Fatalf("expected ErrCrossTenantAccess for companyB record, got %v", err)
	}
}
