package setup

import (
	"github.com/go-chi/chi/v5"

	setupHttp "smart-attendance/internal/modules/setup/http"
	"smart-attendance/internal/modules/setup/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	handler *setupHttp.Handler
}

func NewModule(svc *service.Service, cookieSecure bool) *Module {
	return &Module{handler: setupHttp.NewHandler(svc, cookieSecure)}
}

func (m *Module) ID() string             { return "setup" }
func (m *Module) Name() string           { return "First-Run & Company Onboarding Wizard" }
func (m *Module) Dependencies() []string { return []string{"companies", "auth", "worksites"} }
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "setup:manage", Description: "Run onboarding wizard for new tenant companies"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry { return nil }
func (m *Module) SettingsSchema() []module.SettingField {
	return []module.SettingField{
		{Key: "setupLocked", Label: "First-Run Setup Locked", Type: "boolean", Required: false},
	}
}
func (m *Module) Migrations() []module.Migration     { return nil }
func (m *Module) EventSubscriptions(_ events.Bus)  {}
func (m *Module) RegisterPublicRoutes(r chi.Router)  { m.handler.RegisterPublic(r) }
func (m *Module) RegisterRoutes(r chi.Router)        { m.handler.RegisterProtected(r) }
