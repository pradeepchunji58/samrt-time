package module

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/tenant"
)

type stubMod struct {
	id   string
	deps []string
}

func (s stubMod) ID() string                        { return s.id }
func (s stubMod) Name() string                      { return s.id }
func (s stubMod) Dependencies() []string            { return s.deps }
func (s stubMod) Permissions() []Permission         { return nil }
func (s stubMod) MenuEntries() []MenuEntry          { return nil }
func (s stubMod) SettingsSchema() []SettingField    { return nil }
func (s stubMod) Migrations() []Migration           { return nil }
func (s stubMod) EventSubscriptions(_ events.Bus)   {}
func (s stubMod) RegisterRoutes(r chi.Router) {
	r.Get("/"+s.id, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
}

type stubChecker struct {
	enabled map[string]bool
}

func (c stubChecker) IsModuleEnabled(_ context.Context, _, moduleID string) (bool, error) {
	return c.enabled[moduleID], nil
}

func TestRegistryTopologicalOrderAndCycles(t *testing.T) {
	// Pass modules out of dependency order: c -> b -> a
	reg, err := NewRegistry(
		stubMod{id: "c", deps: []string{"b"}},
		stubMod{id: "a", deps: nil},
		stubMod{id: "b", deps: []string{"a"}},
	)
	if err != nil {
		t.Fatalf("unexpected registry error: %v", err)
	}
	want := []string{"a", "b", "c"}
	if !slices.Equal(reg.OrderedIDs(), want) {
		t.Fatalf("expected dependency order %v, got %v", want, reg.OrderedIDs())
	}

	// Cycle detection
	if _, err := NewRegistry(
		stubMod{id: "x", deps: []string{"y"}},
		stubMod{id: "y", deps: []string{"x"}},
	); err == nil {
		t.Fatalf("expected cyclic dependency error")
	}
}

func TestDisabledModuleReturns404(t *testing.T) {
	reg, err := NewRegistry(stubMod{id: "hello"})
	if err != nil {
		t.Fatalf("registry failed: %v", err)
	}
	r := chi.NewRouter()
	reg.MountAll(r, stubChecker{enabled: map[string]bool{"hello": false}})

	req := httptest.NewRequest(http.MethodGet, "/hello", nil)
	req = req.WithContext(tenant.WithCompanyID(req.Context(), "company-1"))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for disabled module, got %d", rec.Code)
	}
}
