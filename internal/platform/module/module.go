package module

import (
	"context"
	"fmt"
	"net/http"
	"slices"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/tenant"
)

type Permission struct {
	Code        string `json:"code"`
	Description string `json:"description"`
}

type MenuEntry struct {
	ID           string `json:"id"`
	GroupID      string `json:"groupId,omitempty"`
	GroupLabelEN string `json:"groupLabelEn,omitempty"`
	GroupLabelAR string `json:"groupLabelAr,omitempty"`
	GroupOrder   int    `json:"groupOrder,omitempty"`
	SubGroup     string `json:"subGroup,omitempty"`
	LabelEN      string `json:"labelEn"`
	LabelAR      string `json:"labelAr"`
	Icon         string `json:"icon,omitempty"`
	Path         string `json:"path"`
	Permission   string `json:"permission"`
	FeatureFlag  string `json:"featureFlag,omitempty"`
	Status       string `json:"status,omitempty"`
	Order        int    `json:"order"`
}

type SettingField struct {
	Key         string `json:"key"`
	Type        string `json:"type"`
	Required    bool   `json:"required"`
	Description string `json:"description"`
}

type Migration struct {
	ID string
	Up func(ctx context.Context) error
}

// Module is the single contract every feature module in /internal/modules/<name> implements.
type Module interface {
	ID() string
	Name() string
	Dependencies() []string
	Permissions() []Permission
	MenuEntries() []MenuEntry
	SettingsSchema() []SettingField
	Migrations() []Migration
	EventSubscriptions(bus events.Bus)
	RegisterRoutes(r chi.Router)
}

// CompanyModuleChecker queries whether a module is enabled for the active tenant company.
type CompanyModuleChecker interface {
	IsModuleEnabled(ctx context.Context, companyID, moduleID string) (bool, error)
}

type Descriptor struct {
	ID             string         `json:"id"`
	Name           string         `json:"name"`
	Dependencies   []string       `json:"dependencies"`
	Permissions    []Permission   `json:"permissions"`
	MenuEntries    []MenuEntry    `json:"menuEntries"`
	SettingsSchema []SettingField `json:"settingsSchema"`
}

// Registry registers all modules in one place, sorts by dependencies, and mounts routes.
type Registry struct {
	modules []Module
	byID    map[string]Module
}

func NewRegistry(modules ...Module) (*Registry, error) {
	byID := make(map[string]Module, len(modules))
	rawOrder := make([]string, 0, len(modules))
	for _, m := range modules {
		if _, exists := byID[m.ID()]; exists {
			return nil, fmt.Errorf("duplicate module id %q", m.ID())
		}
		byID[m.ID()] = m
		rawOrder = append(rawOrder, m.ID())
	}

	// Validate all declared dependencies exist
	for _, id := range rawOrder {
		m := byID[id]
		for _, dep := range m.Dependencies() {
			if _, ok := byID[dep]; !ok {
				return nil, fmt.Errorf("module %q depends on unknown module %q", m.ID(), dep)
			}
		}
	}

	// Topological sort (DFS post-order with cycle detection)
	state := make(map[string]int, len(modules)) // 0=unvisited, 1=visiting, 2=visited
	sorted := make([]Module, 0, len(modules))

	var visit func(id string) error
	visit = func(id string) error {
		switch state[id] {
		case 1:
			return fmt.Errorf("cyclic module dependency detected involving %q", id)
		case 2:
			return nil
		}
		state[id] = 1
		m := byID[id]
		for _, dep := range m.Dependencies() {
			if err := visit(dep); err != nil {
				return err
			}
		}
		state[id] = 2
		sorted = append(sorted, m)
		return nil
	}

	for _, id := range rawOrder {
		if err := visit(id); err != nil {
			return nil, err
		}
	}

	return &Registry{
		modules: sorted,
		byID:    byID,
	}, nil
}

func (r *Registry) OrderedIDs() []string {
	ids := make([]string, 0, len(r.modules))
	for _, m := range r.modules {
		ids = append(ids, m.ID())
	}
	return ids
}

func (r *Registry) Modules() []Module {
	return slices.Clone(r.modules)
}

func (r *Registry) RunMigrations(ctx context.Context) error {
	for _, m := range r.modules {
		for _, mig := range m.Migrations() {
			if err := mig.Up(ctx); err != nil {
				return fmt.Errorf("module %s migration %s: %w", m.ID(), mig.ID, err)
			}
		}
	}
	return nil
}

func (r *Registry) RegisterEvents(bus events.Bus) {
	for _, m := range r.modules {
		m.EventSubscriptions(bus)
	}
}

func (r *Registry) Descriptors() []Descriptor {
	out := make([]Descriptor, 0, len(r.modules))
	for _, m := range r.modules {
		out = append(out, Descriptor{
			ID:             m.ID(),
			Name:           m.Name(),
			Dependencies:   slices.Clone(m.Dependencies()),
			Permissions:    slices.Clone(m.Permissions()),
			MenuEntries:    slices.Clone(m.MenuEntries()),
			SettingsSchema: slices.Clone(m.SettingsSchema()),
		})
	}
	return out
}

func (r *Registry) MountAll(router chi.Router, checker CompanyModuleChecker, alwaysEnabled ...string) {
	for _, m := range r.modules {
		mod := m
		router.Group(func(sub chi.Router) {
			if checker != nil && !slices.Contains(alwaysEnabled, mod.ID()) {
				sub.Use(RequireModuleEnabled(checker, mod.ID()))
			}
			mod.RegisterRoutes(sub)
		})
	}
}

// RequireModuleEnabled returns 404 Not Found when a module is disabled for the active company.
func RequireModuleEnabled(checker CompanyModuleChecker, moduleID string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			companyID, err := tenant.RequireCompanyID(r.Context())
			if err != nil {
				httpx.WriteError(w, http.StatusForbidden, "TENANT_REQUIRED", "company scope is required")
				return
			}
			enabled, err := checker.IsModuleEnabled(r.Context(), companyID, moduleID)
			if err != nil {
				httpx.WriteError(w, http.StatusInternalServerError, "MODULE_CHECK_FAILED", "failed to verify module state")
				return
			}
			if !enabled {
				httpx.WriteError(w, http.StatusNotFound, "NOT_FOUND", "resource not found")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
