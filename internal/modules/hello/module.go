package hello

import (
	"context"

	"github.com/go-chi/chi/v5"

	hhttp "smart-attendance/internal/modules/hello/http"
	"smart-attendance/internal/modules/hello/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc        *service.Service
	handler    *hhttp.Handler
	migrations []module.Migration
}

func NewModule(svc *service.Service, ensureIndexes func(context.Context) error) *Module {
	var migs []module.Migration
	if ensureIndexes != nil {
		migs = append(migs, module.Migration{ID: "hello_001_indexes", Up: ensureIndexes})
	}
	return &Module{svc: svc, handler: hhttp.NewHandler(svc), migrations: migs}
}

func (m *Module) ID() string             { return "hello" }
func (m *Module) Name() string           { return "Hello Sample Module" }
func (m *Module) Dependencies() []string { return []string{"companies"} }
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "hello:read", Description: "Read sample hello greetings"},
		{Code: "hello:write", Description: "Send sample hello ping"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry {
	return []module.MenuEntry{
		{ID: "hello", LabelEN: "Hello Sample", LabelAR: "وحدة مرحبا", Path: "/hello", Permission: "hello:read", Order: 15},
	}
}
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration        { return m.migrations }
func (m *Module) EventSubscriptions(_ events.Bus)     {}
func (m *Module) RegisterRoutes(r chi.Router)           { m.handler.Register(r) }
