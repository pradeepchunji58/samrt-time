package repository

import (
	"context"
	"time"

	"smart-attendance/internal/modules/auth/domain"
)

type UserRepository interface {
	CountAll(ctx context.Context) (int64, error)
	Create(ctx context.Context, u domain.User) error
	FindByEmail(ctx context.Context, email string) (domain.User, error)
	FindByCompanyIdentifier(ctx context.Context, companyID, identifier string) (domain.User, error)
	FindByID(ctx context.Context, id string) (domain.User, error)
	UpdatePassword(ctx context.Context, userID, passwordHash string, mustChange bool) error
	UpdateThemePreference(ctx context.Context, userID, theme string) error
	UpdateLanguagePreference(ctx context.Context, userID, language string) error
}

type SessionRepository interface {
	Save(ctx context.Context, s domain.Session) error
	FindByHash(ctx context.Context, tokenHash string) (domain.Session, error)
	Touch(ctx context.Context, sessionID string, seenAt, newIdleExpiry time.Time) error
	UpdateSessionMetadata(ctx context.Context, sessionID, deviceID, platform, appVersion, pushToken string) error
	ListByUser(ctx context.Context, userID string) ([]domain.Session, error)
	RevokeByID(ctx context.Context, id string) error
	RevokeAllForUser(ctx context.Context, userID string) error
	RevokeOtherForUser(ctx context.Context, userID, keepSessionID string) (int, error)
}

type LockoutRepository interface {
	GetLockout(ctx context.Context, key string) (domain.LoginAttemptState, bool, error)
	SaveLockout(ctx context.Context, state domain.LoginAttemptState) error
	DeleteLockout(ctx context.Context, key string) error
}
