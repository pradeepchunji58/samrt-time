package invitations

import (
	"context"

	"github.com/go-chi/chi/v5"

	ihttp "smart-attendance/internal/modules/invitations/http"
	"smart-attendance/internal/modules/invitations/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc        *service.Service
	handler    *ihttp.Handler
	migrations []module.Migration
}

func NewModule(svc *service.Service, cookieSecure bool, ensureIndexes func(context.Context) error) *Module {
	var migs []module.Migration
	if ensureIndexes != nil {
		migs = append(migs, module.Migration{ID: "invitations_001_indexes", Up: ensureIndexes})
	}
	return &Module{
		svc:        svc,
		handler:    ihttp.NewHandler(svc, cookieSecure),
		migrations: migs,
	}
}

func (m *Module) ID() string   { return "invitations" }
func (m *Module) Name() string { return "Invitations & Onboarding" }
func (m *Module) Dependencies() []string {
	return []string{"companies", "auth", "worksites", "employees"}
}
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "invitations:read", Description: "View invitation allowlist and masked IDs"},
		{Code: "invitations:write", Description: "Create/import/revoke invitations and issue activation codes"},
		{Code: "onboarding:review", Description: "Review onboarding submissions and approve employees"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry {
	return []module.MenuEntry{
		{ID: "invitations", LabelEN: "Invitations & Onboarding", LabelAR: "الدعوات والتسجيل", Path: "/invitations", Permission: "invitations:read", Order: 32},
	}
}
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration        { return m.migrations }
func (m *Module) EventSubscriptions(_ events.Bus)     {}
func (m *Module) RegisterRoutes(r chi.Router)           { m.handler.RegisterProtected(r) }
func (m *Module) RegisterPublicRoutes(r chi.Router)     { m.handler.RegisterPublic(r) }
func (m *Module) RegisterOnboardingRoutes(r chi.Router) { m.handler.RegisterOnboarding(r) }
