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
}
