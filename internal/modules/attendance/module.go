package attendance

import (
	"context"

	"github.com/go-chi/chi/v5"

	ahttp "smart-attendance/internal/modules/attendance/http"
	"smart-attendance/internal/modules/attendance/service"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/module"
)

type Module struct {
	svc        *service.Service
	handler    *ahttp.Handler
	migrations []module.Migration
}

func NewModule(svc *service.Service, ensureIndexes func(context.Context) error) *Module {
	var migs []module.Migration
	if ensureIndexes != nil {
		migs = append(migs, module.Migration{ID: "attendance_001_indexes", Up: ensureIndexes})
	}
	return &Module{svc: svc, handler: ahttp.NewHandler(svc), migrations: migs}
}

func (m *Module) ID() string             { return "attendance" }
func (m *Module) Name() string           { return "Attendance & Time Tracking" }
func (m *Module) Dependencies() []string { return []string{"companies", "worksites", "employees"} }
func (m *Module) Permissions() []module.Permission {
	return []module.Permission{
		{Code: "attendance:read", Description: "View attendance logs and daily rules timeline"},
		{Code: "attendance:checkin", Description: "Check in, check out, and record break punches"},
		{Code: "attendance.bulk", Description: "Bulk mark or replace attendance across multiple employees and days"},
		{Code: "attendance:review", Description: "Approve/reject exceptions and recalculate daily summaries"},
		{Code: "attendance:approve_stage1", Description: "Stage 1 Project Admin daily attendance approval and bulk approval"},
		{Code: "attendance:approve_stage2", Description: "Stage 2 Project Manager period finalization, returns, and locked-day corrections"},
		{Code: "attendance:lock", Description: "Lock or unlock payroll months"},
	}
}
func (m *Module) MenuEntries() []module.MenuEntry {
	return []module.MenuEntry{
		{ID: "attendance-dashboard", GroupID: "attendance", GroupLabelEN: "Attendance", GroupLabelAR: "الحضور", GroupOrder: 20, LabelEN: "Attendance Dashboard", LabelAR: "لوحة الحضور", Path: "/attendance/dashboard", Permission: "attendance:read", Status: "built", Order: 20},
		{ID: "attendance-list", GroupID: "attendance", GroupLabelEN: "Attendance", GroupLabelAR: "الحضور", GroupOrder: 20, LabelEN: "Attendances", LabelAR: "سجلات الحضور", Path: "/attendance/records", Permission: "attendance:read", Status: "built", Order: 22},
		{ID: "attendance-bulk", GroupID: "attendance", GroupLabelEN: "Attendance", GroupLabelAR: "الحضور", GroupOrder: 20, LabelEN: "Bulk Attendance", LabelAR: "التحضير الجماعي", Path: "/attendance/bulk", Permission: "attendance.bulk", FeatureFlag: "bulk_attendance", Status: "built", Order: 23},
	}
}
func (m *Module) SettingsSchema() []module.SettingField { return nil }
func (m *Module) Migrations() []module.Migration        { return m.migrations }
func (m *Module) EventSubscriptions(_ events.Bus)     {}
func (m *Module) RegisterRoutes(r chi.Router)           { m.handler.Register(r) }
