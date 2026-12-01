package domain

import (
	"errors"
	"time"

	"smart-attendance/internal/platform/security"
)

var (
	ErrInvalidCredentials = errors.New("invalid email or password")
	ErrUserExists         = errors.New("user email already exists")
	ErrAlreadyBootstrapped = errors.New("workspace is already bootstrapped")
	ErrRefreshTokenInvalid = errors.New("refresh token is invalid, expired, or reused")
)

type User struct {
	ID           string
	CompanyID    string
	Email        string
	FullName     string
	PasswordHash string
	Role         security.Role
	Active       bool
	CreatedAtUTC time.Time
}

type RefreshToken struct {
	ID           string
	FamilyID     string
	UserID       string
	CompanyID    string
	TokenHash    string
	ExpiresAtUTC time.Time
	RevokedAtUTC *time.Time
	CreatedAtUTC time.Time
}
