package repository

import (
	"context"

	"smart-attendance/internal/modules/hello/domain"
)

type HelloRepository interface {
	Create(ctx context.Context, g domain.Greeting) error
	List(ctx context.Context) ([]domain.Greeting, error)
}
