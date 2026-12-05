package mobile

import (
	"github.com/go-chi/chi/v5"

	authSvc "smart-attendance/internal/modules/auth/service"
	mhttp "smart-attendance/internal/modules/mobile/http"
	"smart-attendance/internal/modules/mobile/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc     *service.Service
	handler *mhttp.Handler
}

func NewModule(svc *service.Service, auth *authSvc.Service) *Module {
	return &Module{
		svc:     svc,
		handler: mhttp.NewHandler(svc, auth),
	}
}

func (m *Module) ID() string   { return "mobile" }
func (m *Module) Name() string { return "Employee Mobile API" }
func (m *Module) Dependencies() []string {
	return []string{"companies", "auth", "worksites", "employees", "scheduling", "attendance", "geofence", "monitoring"}
}

func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "mobile:access", Description: "Access employee mobile API endpoints"},
	}
}

func (m *Module) MenuEntries() []module.MenuEntry { return nil }
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration       { return nil }
func (m *Module) EventSubscriptions(_ events.Bus)      {}

func (m *Module) RegisterPublicRoutes(r chi.Router) {
	m.handler.RegisterPublic(r)
}

func (m *Module) RegisterProtectedRoutes(r chi.Router) {
	m.handler.RegisterProtected(r)
}

func (m *Module) RegisterWebAdminRoutes(r chi.Router) {
	m.handler.RegisterWebAdmin(r)
}

func (m *Module) RegisterRoutes(_ chi.Router) {}
