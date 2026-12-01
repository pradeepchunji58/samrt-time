package audit

import (
	"context"

	"github.com/go-chi/chi/v5"

	auhttp "smart-attendance/internal/modules/audit/http"
	"smart-attendance/internal/modules/audit/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc        *service.Service
	handler    *auhttp.Handler
	migrations []module.Migration
}

func NewModule(svc *service.Service, ensureIndexes func(context.Context) error) *Module {
	var migs []module.Migration
	if ensureIndexes != nil {
		migs = append(migs, module.Migration{ID: "audit_001_indexes", Up: ensureIndexes})
	}
	return &Module{svc: svc, handler: auhttp.NewHandler(svc), migrations: migs}
}

func (m *Module) ID() string             { return "audit" }
func (m *Module) Name() string           { return "Audit Trail" }
func (m *Module) Dependencies() []string { return []string{"companies"} }
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "audit:read", Description: "View redacted audit logs"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry {
	return []module.MenuEntry{
		{ID: "audit", LabelEN: "Audit Log", LabelAR: "سجل التدقيق", Path: "/audit", Permission: "audit:read", Order: 40},
	}
}
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration        { return m.migrations }
func (m *Module) EventSubscriptions(bus events.Bus) {
	bus.Subscribe("*", m.svc.HandleEvent)
}
func (m *Module) RegisterRoutes(r chi.Router) { m.handler.Register(r) }
