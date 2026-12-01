package repository

import (
	"context"

	"smart-attendance/internal/modules/worksites/domain"
)

type WorkSiteRepository interface {
	Create(ctx context.Context, ws domain.WorkSite) error
	GetByID(ctx context.Context, id string) (domain.WorkSite, error)
	List(ctx context.Context) ([]domain.WorkSite, error)
}
