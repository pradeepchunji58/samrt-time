package companies

import (
	"context"

	"github.com/go-chi/chi/v5"

	chttp "smart-attendance/internal/modules/companies/http"
	"smart-attendance/internal/modules/companies/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc        *service.Service
	handler    *chttp.Handler
	migrations []module.Migration
}

func NewModule(svc *service.Service, ensureIndexes func(context.Context) error) *Module {
	var migs []module.Migration
	if ensureIndexes != nil {
		migs = append(migs, module.Migration{ID: "companies_001_indexes", Up: ensureIndexes})
	}
	return &Module{
		svc:        svc,
		handler:    chttp.NewHandler(svc),
		migrations: migs,
	}
}

func (m *Module) SetVaultService(vs *service.VaultService) {
	m.handler.SetVaultService(vs)
}

func (m *Module) ID() string             { return "companies" }
func (m *Module) Name() string           { return "Companies & Tenant Settings" }
func (m *Module) Dependencies() []string { return nil }
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "companies:read", Description: "View company configuration"},
		{Code: "companies:settings", Description: "Update company timezone, weekend, retention, and modules"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry {
	return []module.MenuEntry{
		{ID: "company-settings", GroupID: "settings", LabelEN: "Company Settings", LabelAR: "إعدادات الشركة", Path: "/settings", Permission: "companies:settings", Order: 50},
		{ID: "settings-document-vault", GroupID: "settings", LabelEN: "Document Vault", LabelAR: "خزنة المستندات", Icon: "vault", Path: "/settings/document-vault", Permission: "companies:settings", FeatureFlag: "documentVault", Order: 95},
	}
}
func (m *Module) SettingsSchema() []module.SettingField {
	return []module.SettingField{
		{Key: "defaultTimezone", Type: "iana_timezone", Required: true, Description: "Default IANA timezone (Asia/Riyadh)"},
		{Key: "weekendDays", Type: "weekday_array", Required: true, Description: "Configurable weekend days"},
		{Key: "retentionDays", Type: "integer", Required: true, Description: "Personal data retention period in days"},
	}
}
func (m *Module) Migrations() []module.Migration    { return m.migrations }
func (m *Module) EventSubscriptions(_ events.Bus) {}
func (m *Module) RegisterPublicRoutes(r chi.Router) { m.handler.RegisterPublic(r) }
func (m *Module) RegisterRoutes(r chi.Router)       { m.handler.Register(r) }
