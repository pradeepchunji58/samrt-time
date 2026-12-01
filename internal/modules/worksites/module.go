package worksites

import (
	"context"

	"github.com/go-chi/chi/v5"

	whttp "smart-attendance/internal/modules/worksites/http"
	"smart-attendance/internal/modules/worksites/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc        *service.Service
	handler    *whttp.Handler
	migrations []module.Migration
}

func NewModule(svc *service.Service, ensureIndexes func(context.Context) error) *Module {
	var migs []module.Migration
	if ensureIndexes != nil {
		migs = append(migs, module.Migration{ID: "worksites_001_indexes", Up: ensureIndexes})
	}
	return &Module{svc: svc, handler: whttp.NewHandler(svc), migrations: migs}
}

func (m *Module) ID() string             { return "worksites" }
func (m *Module) Name() string           { return "Work Sites & Geofences" }
func (m *Module) Dependencies() []string { return []string{"companies"} }
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "worksites:read", Description: "View office and remote-area work sites"},
		{Code: "worksites:write", Description: "Create and configure work sites"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry {
	return []module.MenuEntry{
		{ID: "worksites", LabelEN: "Work Sites", LabelAR: "مواقع العمل", Path: "/worksites", Permission: "worksites:read", Order: 30},
	}
}
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration        { return m.migrations }
func (m *Module) EventSubscriptions(_ events.Bus)     {}
func (m *Module) RegisterRoutes(r chi.Router)           { m.handler.Register(r) }
