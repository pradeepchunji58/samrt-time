package repository

import (
	"context"

	"smart-attendance/internal/modules/attendance/domain"
)

type AttendanceRepository interface {
	Create(ctx context.Context, rec domain.AttendanceRecord) error
	GetByID(ctx context.Context, id string) (domain.AttendanceRecord, error)
	FindOpenByEmployee(ctx context.Context, employeeID string) (domain.AttendanceRecord, error)
	List(ctx context.Context, employeeIDFilter string) ([]domain.AttendanceRecord, error)
	Update(ctx context.Context, rec domain.AttendanceRecord) error

	RecordRawPunch(ctx context.Context, p domain.RawPunchEvent) (domain.RawPunchEvent, bool, error)
	ListRawPunches(ctx context.Context, employeeID, dateStr string) ([]domain.RawPunchEvent, error)
	UpsertDailySummary(ctx context.Context, s domain.DailySummary) error
	GetDailySummary(ctx context.Context, employeeID, dateStr string) (domain.DailySummary, bool, error)
	ListDailySummaries(ctx context.Context, employeeID, monthPrefix string) ([]domain.DailySummary, error)
	SetMonthLock(ctx context.Context, lock domain.MonthLock) error
	IsMonthLocked(ctx context.Context, companyID, yearMonth string) (bool, error)
	ListMonthLocks(ctx context.Context) ([]domain.MonthLock, error)
	CreateLeave(ctx context.Context, l domain.LeaveEntry) error
	ListLeaves(ctx context.Context, employeeID string) ([]domain.LeaveEntry, error)

	CreateFieldActivity(ctx context.Context, fa domain.FieldActivityRequest) error
	GetFieldActivity(ctx context.Context, id string) (domain.FieldActivityRequest, error)
	ListFieldActivities(ctx context.Context) ([]domain.FieldActivityRequest, error)
	UpdateFieldActivity(ctx context.Context, fa domain.FieldActivityRequest) error
}
