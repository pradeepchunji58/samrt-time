package scheduling

import (
	"context"

	"github.com/go-chi/chi/v5"

	shttp "smart-attendance/internal/modules/scheduling/http"
	"smart-attendance/internal/modules/scheduling/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc        *service.Service
	handler    *shttp.Handler
	migrations []module.Migration
}

func NewModule(svc *service.Service, ensureIndexes func(context.Context) error) *Module {
	var migs []module.Migration
	if ensureIndexes != nil {
		migs = append(migs, module.Migration{ID: "scheduling_001_indexes", Up: ensureIndexes})
	}
	return &Module{svc: svc, handler: shttp.NewHandler(svc), migrations: migs}
}

func (m *Module) ID() string   { return "scheduling" }
func (m *Module) Name() string { return "Shifts, Rosters & Ramadan Scheduling" }
func (m *Module) Dependencies() []string {
	return []string{"companies", "worksites", "employees"}
}
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "scheduling:read", Description: "View shift templates, rosters, holidays, and personal schedule"},
		{Code: "scheduling:write", Description: "Manage shifts, policies, Ramadan dates, rosters, and swap approvals"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry {
	return []module.MenuEntry{
		{ID: "scheduling", LabelEN: "Scheduling", LabelAR: "الجداول والورديات", Path: "/scheduling", Permission: "scheduling:read", Order: 25},
	}
}
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration        { return m.migrations }
func (m *Module) EventSubscriptions(_ events.Bus)     {}
func (m *Module) RegisterRoutes(r chi.Router)           { m.handler.Register(r) }
