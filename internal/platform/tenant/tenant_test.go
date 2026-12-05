package tenant

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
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

func TestTenantResolverAndSecretRedaction(t *testing.T) {
	ctx := context.Background()
	resolver := NewStaticTenantResolver(TenantRouteConfig{
		CompanyID:   "cid-tdc",
		CompanyCode: "tdc",
		IsDemo:      false,
		DedicatedDB: DedicatedDBConfig{
			Adapter:         "mongo",
			EncryptedURIRef: "enc:super-secret-mongo-uri",
			DatabaseName:    "tdc_prod",
		},
	})

	route, err := resolver.ResolveByCode(ctx, "TDC")
	if err != nil || route.CompanyID != "cid-tdc" || !route.UsesDedicated {
		t.Fatalf("expected case-insensitive TDC route resolution, got %+v err=%v", route, err)
	}
	rawJSON, err := json.Marshal(route)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawJSON), "super-secret-mongo-uri") {
		t.Fatalf("expected EncryptedURIRef to be excluded from JSON, got %s", string(rawJSON))
	}
}
