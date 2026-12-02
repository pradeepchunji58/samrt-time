package geofence

import (
	"context"

	"github.com/go-chi/chi/v5"

	ghttp "smart-attendance/internal/modules/geofence/http"
	"smart-attendance/internal/modules/geofence/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc        *service.Service
	handler    *ghttp.Handler
	migrations []module.Migration
}

func NewModule(svc *service.Service, ensureIndexes func(context.Context) error) *Module {
	var migs []module.Migration
	if ensureIndexes != nil {
		migs = append(migs, module.Migration{ID: "geofence_001_indexes", Up: ensureIndexes})
	}
	return &Module{svc: svc, handler: ghttp.NewHandler(svc), migrations: migs}
}

func (m *Module) ID() string             { return "geofence" }
func (m *Module) Name() string           { return "Geofence Zones & Fraud Controls" }
func (m *Module) Dependencies() []string { return []string{"companies", "worksites", "employees"} }
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "geofence:read", Description: "View geofence zones and check server-side containment"},
		{Code: "geofence:write", Description: "Create/edit circle or polygon geofences and policies"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry {
	return []module.MenuEntry{
		{ID: "geofence", LabelEN: "Geofence Zones", LabelAR: "النطاقات الجغرافية", Path: "/geofence", Permission: "geofence:read", Order: 28},
	}
}
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration        { return m.migrations }
func (m *Module) EventSubscriptions(_ events.Bus)     {}
func (m *Module) RegisterRoutes(r chi.Router)           { m.handler.Register(r) }
