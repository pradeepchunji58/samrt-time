package auth

import (
	"context"

	"github.com/go-chi/chi/v5"

	ahttp "smart-attendance/internal/modules/auth/http"
	"smart-attendance/internal/modules/auth/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc        *service.Service
	handler    *ahttp.Handler
	migrations []module.Migration
}

func NewModule(svc *service.Service, cookieSecure bool, menuFn ahttp.MenuProvider, ensureIndexes func(context.Context) error) *Module {
	var migs []module.Migration
	if ensureIndexes != nil {
		migs = append(migs, module.Migration{ID: "auth_001_indexes", Up: ensureIndexes})
	}
	return &Module{
		svc:        svc,
		handler:    ahttp.NewHandler(svc, cookieSecure, menuFn),
		migrations: migs,
	}
}

func (m *Module) ID() string             { return "auth" }
func (m *Module) Name() string           { return "Authentication & Sessions" }
func (m *Module) Dependencies() []string { return []string{"companies"} }
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "auth:session", Description: "Manage own authentication sessions"},
		{Code: "auth:reset_password", Description: "HR reset employee passwords to temporary password"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry       { return nil }
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration        { return m.migrations }
func (m *Module) EventSubscriptions(_ events.Bus)     {}
func (m *Module) RegisterPublicRoutes(r chi.Router)     { m.handler.RegisterPublic(r) }
func (m *Module) RegisterRoutes(r chi.Router)           { m.handler.RegisterProtected(r) }
