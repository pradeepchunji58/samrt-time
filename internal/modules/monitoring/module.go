package monitoring

import (
	"context"

	"github.com/go-chi/chi/v5"

	mhttp "smart-attendance/internal/modules/monitoring/http"
	"smart-attendance/internal/modules/monitoring/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc        *service.Service
	handler    *mhttp.Handler
	migrations []module.Migration
}

func NewModule(svc *service.Service, ensureIndexes func(context.Context) error) *Module {
	var migs []module.Migration
	if ensureIndexes != nil {
		migs = append(migs, module.Migration{ID: "monitoring_001_indexes", Up: ensureIndexes})
	}
	return &Module{svc: svc, handler: mhttp.NewHandler(svc), migrations: migs}
}

func (m *Module) ID() string   { return "monitoring" }
func (m *Module) Name() string { return "Live Presence & Operations Monitoring" }
func (m *Module) Dependencies() []string {
	return []string{"companies", "worksites", "employees", "attendance", "geofence"}
}
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "monitoring:read", Description: "View live presence board, SSE stream, and emergency roll-call"},
		{Code: "monitoring:heartbeat", Description: "Send on-shift GPS location heartbeats"},
		{Code: "monitoring:write", Description: "Rebuild presence snapshots from attendance events"},
		{Code: "monitoring:purge", Description: "Purge expired historical location samples"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry {
	return []module.MenuEntry{
		{ID: "monitoring", LabelEN: "Live Monitoring", LabelAR: "المراقبة المباشرة", Path: "/monitoring", Permission: "monitoring:read", Order: 30},
	}
}
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration        { return m.migrations }
func (m *Module) EventSubscriptions(_ events.Bus)     {}
func (m *Module) RegisterRoutes(r chi.Router)           { m.handler.Register(r) }
