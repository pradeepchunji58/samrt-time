package repository

import (
	"context"

	"smart-attendance/internal/modules/scheduling/domain"
)

type SchedulingRepository interface {
	UpsertPolicy(ctx context.Context, p domain.SchedulingPolicy) error
	GetLatestPolicy(ctx context.Context, companyID string) (domain.SchedulingPolicy, error)

	CreateShift(ctx context.Context, s domain.ShiftTemplate) error
	GetShiftByID(ctx context.Context, id string) (domain.ShiftTemplate, error)
	ListShifts(ctx context.Context) ([]domain.ShiftTemplate, error)

	UpsertAssignment(ctx context.Context, a domain.ShiftAssignment) error
	ListAssignments(ctx context.Context, employeeID string) ([]domain.ShiftAssignment, error)
	PublishAssignments(ctx context.Context, fromDate, toDate string) (int, error)

	CreateHoliday(ctx context.Context, h domain.HolidayEntry) error
	ListHolidays(ctx context.Context) ([]domain.HolidayEntry, error)

	CreateRamadanSchedule(ctx context.Context, r domain.RamadanSchedule) error
	ListRamadanSchedules(ctx context.Context) ([]domain.RamadanSchedule, error)

	CreateSwap(ctx context.Context, s domain.ShiftSwapRequest) error
	UpdateSwap(ctx context.Context, s domain.ShiftSwapRequest) error
	GetSwapByID(ctx context.Context, id string) (domain.ShiftSwapRequest, error)
	ListSwaps(ctx context.Context) ([]domain.ShiftSwapRequest, error)
}
