package repository

import (
	"context"

	"smart-attendance/internal/modules/companies/domain"
)

type CompanyRepository interface {
	Create(ctx context.Context, c domain.Company) error
	GetByID(ctx context.Context, id string) (domain.Company, error)
	GetBySlug(ctx context.Context, slug string) (domain.Company, error)
	GetByCode(ctx context.Context, code string) (domain.Company, error)
	List(ctx context.Context) ([]domain.Company, error)
	Update(ctx context.Context, c domain.Company) error
}
