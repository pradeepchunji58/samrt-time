package domain

import (
	"context"
	"errors"
	"time"

	"smart-attendance/internal/platform/crypto"
	"smart-attendance/internal/platform/security"
)

var (
	ErrInvalidCredentials  = errors.New("invalid company code, identifier, or password")
	ErrUserExists          = errors.New("user email already exists")
	ErrAlreadyBootstrapped = errors.New("workspace is already bootstrapped")
	ErrSessionInvalid      = errors.New("session is invalid, expired, or revoked")
	ErrAccountLocked       = errors.New("account temporarily locked due to repeated failed login attempts")
	ErrCrossCompanyDenied  = errors.New("cross-company access denied")
)

type User struct {
	ID                 string
	CompanyID          string
	EmployeeCode       string
	Email              string
	FullName           string
	PasswordHash       string
	MustChangePassword bool
	Role               security.Role
	AssignedProjectIDs []string
	ThemePreference    string
	LanguagePreference string
	Active             bool
	CreatedAtUTC       time.Time
}

type Session struct {
	ID                   string
	UserID               string
	CompanyID            string
	Scope                security.SessionScope
	SessionKind          string // web | mobile
	InvitationID         string
	TokenHash            string
	DeviceLabel          string
	DeviceID             string
	Platform             string
	AppVersion           string
	PushToken            string
	IPAddress            string
	CustomIdleTTL        time.Duration
	IdleExpiresAtUTC     time.Time
	AbsoluteExpiresAtUTC time.Time
	LastSeenAtUTC        time.Time
	RevokedAtUTC         *time.Time
	CreatedAtUTC         time.Time
}

type SessionDeviceDTO struct {
	ID                   string    `json:"id"`
	SessionKind          string    `json:"sessionKind,omitempty"`
	DeviceLabel          string    `json:"deviceLabel"`
	DeviceID             string    `json:"deviceId,omitempty"`
	Platform             string    `json:"platform,omitempty"`
	AppVersion           string    `json:"appVersion,omitempty"`
	IPAddress            string    `json:"ipAddress"`
	CreatedAtUTC         time.Time `json:"createdAtUtc"`
	LastSeenAtUTC        time.Time `json:"lastSeenAtUtc"`
	IdleExpiresAtUTC     time.Time `json:"idleExpiresAtUtc"`
	AbsoluteExpiresAtUTC time.Time `json:"absoluteExpiresAtUtc"`
	Current              bool      `json:"current"`
	Revoked              bool      `json:"revoked"`
}

type LoginAttemptState struct {
	Key            string
	FailedAttempts int
	FirstFailedAt  time.Time
	LockedUntilUTC *time.Time
}

type AuthCredentials struct {
	CompanyID  string
	Identifier string
	Password   string
}

type UserLookupFunc func(ctx context.Context, companyID, identifier string) (User, error)

// AuthProvider abstracts credential authentication; only PasswordAuthProvider is implemented (no JWT/OAuth/SSO).
type AuthProvider interface {
	ID() string
	Authenticate(ctx context.Context, creds AuthCredentials) (User, error)
}

type PasswordAuthProvider struct {
	lookup UserLookupFunc
}

func NewPasswordAuthProvider(lookup UserLookupFunc) *PasswordAuthProvider {
	return &PasswordAuthProvider{lookup: lookup}
}

func (p *PasswordAuthProvider) ID() string { return "password" }

func (p *PasswordAuthProvider) Authenticate(ctx context.Context, creds AuthCredentials) (User, error) {
	if p.lookup == nil || creds.Identifier == "" || creds.Password == "" {
		return User{}, ErrInvalidCredentials
	}
	u, err := p.lookup(ctx, creds.CompanyID, creds.Identifier)
	if err != nil || !u.Active || !crypto.VerifyPassword(creds.Password, u.PasswordHash) {
		return User{}, ErrInvalidCredentials
	}
	return u, nil
}
