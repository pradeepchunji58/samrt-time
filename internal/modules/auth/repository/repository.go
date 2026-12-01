package repository

import (
	"context"

	"smart-attendance/internal/modules/auth/domain"
)

type UserRepository interface {
	CountAll(ctx context.Context) (int64, error)
	Create(ctx context.Context, u domain.User) error
	FindByEmail(ctx context.Context, email string) (domain.User, error)
	FindByID(ctx context.Context, id string) (domain.User, error)
}

type RefreshTokenRepository interface {
	Save(ctx context.Context, t domain.RefreshToken) error
	FindByHash(ctx context.Context, tokenHash string) (domain.RefreshToken, error)
	RevokeByID(ctx context.Context, id string) error
	RevokeFamily(ctx context.Context, familyID string) error
}
