package photos

import (
	"github.com/go-chi/chi/v5"

	empSvc "smart-attendance/internal/modules/employees/service"
	phttp "smart-attendance/internal/modules/photos/http"
	"smart-attendance/internal/modules/photos/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc     *service.Service
	handler *phttp.Handler
}

func NewModule(svc *service.Service, emp *empSvc.Service) *Module {
	return &Module{
		svc:     svc,
		handler: phttp.NewHandler(svc, emp),
	}
}

func (m *Module) ID() string                        { return "photos" }
func (m *Module) Name() string                      { return "Profile Photo Pipeline" }
func (m *Module) Dependencies() []string            { return []string{"companies", "employees"} }
func (m *Module) Permissions() []module.Permission  { return nil }
func (m *Module) MenuEntries() []module.MenuEntry   { return nil }
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration    { return nil }
func (m *Module) EventSubscriptions(_ events.Bus)   {}
func (m *Module) RegisterRoutes(r chi.Router)         { m.handler.Register(r) }
