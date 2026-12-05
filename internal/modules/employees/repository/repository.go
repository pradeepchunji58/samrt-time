package repository

import (
	"context"

	"smart-attendance/internal/modules/employees/domain"
)

type EmployeeRepository interface {
	Create(ctx context.Context, e domain.Employee) error
	GetByID(ctx context.Context, id string) (domain.Employee, error)
	FindByUserID(ctx context.Context, userID string) (domain.Employee, error)
	List(ctx context.Context, searchHash string, textQuery string) ([]domain.Employee, error)
	UpdateProfile(ctx context.Context, e domain.Employee) error
}
