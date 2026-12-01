package employees

import (
	"context"

	"github.com/go-chi/chi/v5"

	ehttp "smart-attendance/internal/modules/employees/http"
	"smart-attendance/internal/modules/employees/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc        *service.Service
	handler    *ehttp.Handler
	migrations []module.Migration
}

func NewModule(svc *service.Service, ensureIndexes func(context.Context) error) *Module {
	var migs []module.Migration
	if ensureIndexes != nil {
		migs = append(migs, module.Migration{ID: "employees_001_indexes", Up: ensureIndexes})
	}
	return &Module{svc: svc, handler: ehttp.NewHandler(svc), migrations: migs}
}

func (m *Module) ID() string             { return "employees" }
func (m *Module) Name() string           { return "Employees & Encrypted PII" }
func (m *Module) Dependencies() []string { return []string{"companies", "worksites"} }
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "employees:read", Description: "View and search employee directory"},
		{Code: "employees:write", Description: "Onboard employees with encrypted PII and consent"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry {
	return []module.MenuEntry{
		{ID: "employees", LabelEN: "Employees", LabelAR: "الموظفون", Path: "/employees", Permission: "employees:read", Order: 25},
	}
}
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration        { return m.migrations }
func (m *Module) EventSubscriptions(_ events.Bus)     {}
func (m *Module) RegisterRoutes(r chi.Router)           { m.handler.Register(r) }
