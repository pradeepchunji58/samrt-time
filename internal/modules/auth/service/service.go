package service

import (
	"context"
	"strings"
	"time"

	"smart-attendance/internal/modules/auth/domain"
	authEvents "smart-attendance/internal/modules/auth/events"
	"smart-attendance/internal/modules/auth/repository"
	"smart-attendance/internal/platform/crypto"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/uow"
)

// CompanyProvisioner is the exported interface from the companies module used during bootstrap.
type CompanyProvisioner interface {
	EnsureDefaultCompany(ctx context.Context, name, slug string) (companyID string, err error)
}

type Service struct {
	users      repository.UserRepository
	tokens     repository.RefreshTokenRepository
	tm         *security.TokenManager
	uow        uow.UnitOfWork
	bus        events.Bus
	refreshTTL time.Duration
	companyFn  func(ctx context.Context, name, slug string) (string, error)
}

func NewService(
	users repository.UserRepository,
	tokens repository.RefreshTokenRepository,
	tm *security.TokenManager,
	unit uow.UnitOfWork,
	bus events.Bus,
	refreshTTL time.Duration,
	companyFn func(ctx context.Context, name, slug string) (string, error),
) *Service {
	return &Service{
		users:      users,
		tokens:     tokens,
		tm:         tm,
		uow:        unit,
		bus:        bus,
		refreshTTL: refreshTTL,
		companyFn:  companyFn,
	}
}

type SessionResult struct {
	AccessToken  string
	RefreshToken string
	Principal    security.Principal
}

func (s *Service) NeedsBootstrap(ctx context.Context) (bool, error) {
	count, err := s.users.CountAll(ctx)
	if err != nil {
		return false, err
	}
	return count == 0, nil
}

func (s *Service) BootstrapSuperAdmin(ctx context.Context, fullName, email, password string) (SessionResult, error) {
	count, err := s.users.CountAll(ctx)
	if err != nil {
		return SessionResult{}, err
	}
	if count > 0 {
		return SessionResult{}, domain.ErrAlreadyBootstrapped
	}
	hash, err := crypto.HashPassword(password)
	if err != nil {
		return SessionResult{}, err
	}
	var res SessionResult
	err = s.uow.Do(ctx, func(txCtx context.Context) error {
		companyID, err := s.companyFn(txCtx, "Headquarters", "headquarters")
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		u := domain.User{
			ID:           id.MustNewV7(),
			CompanyID:    companyID,
			Email:        strings.ToLower(strings.TrimSpace(email)),
			FullName:     strings.TrimSpace(fullName),
			PasswordHash: hash,
			Role:         security.RoleSuperAdmin,
			Active:       true,
			CreatedAtUTC: now,
		}
		if err := s.users.Create(txCtx, u); err != nil {
			return err
		}
		res, err = s.issueSession(txCtx, u, id.MustNewV7())
		if err != nil {
			return err
		}
		return s.bus.Publish(txCtx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          authEvents.EventBootstrapped,
			CompanyID:     u.CompanyID,
			ActorUserID:   u.ID,
			ActorRole:     string(u.Role),
			TargetType:    "user",
			TargetID:      u.ID,
			Summary:       "Initial SuperAdmin workspace claimed",
			OccurredAtUTC: now,
		})
	})
	return res, err
}

func (s *Service) Login(ctx context.Context, email, password string) (SessionResult, error) {
	lookup := strings.TrimSpace(email)
	if strings.EqualFold(lookup, "admin") {
		lookup = "admin@smartattendance.local"
	}
	u, err := s.users.FindByEmail(ctx, lookup)
	if err != nil || !u.Active || !crypto.VerifyPassword(password, u.PasswordHash) {
		return SessionResult{}, domain.ErrInvalidCredentials
	}
	res, err := s.issueSession(ctx, u, id.MustNewV7())
	if err != nil {
		return SessionResult{}, err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          authEvents.EventUserLoggedIn,
		CompanyID:     u.CompanyID,
		ActorUserID:   u.ID,
		ActorRole:     string(u.Role),
		TargetType:    "session",
		TargetID:      u.ID,
		Summary:       "User signed in",
		OccurredAtUTC: time.Now().UTC(),
	})
	return res, nil
}

func (s *Service) RotateRefresh(ctx context.Context, rawRefreshToken string) (SessionResult, error) {
	hash := crypto.SHA256Hex(rawRefreshToken)
	stored, err := s.tokens.FindByHash(ctx, hash)
	if err != nil {
		return SessionResult{}, domain.ErrRefreshTokenInvalid
	}
	// Reuse detection: if already revoked, revoke entire family immediately.
	if stored.RevokedAtUTC != nil {
		_ = s.tokens.RevokeFamily(ctx, stored.FamilyID)
		return SessionResult{}, domain.ErrRefreshTokenInvalid
	}
	if time.Now().UTC().After(stored.ExpiresAtUTC) {
		_ = s.tokens.RevokeByID(ctx, stored.ID)
		return SessionResult{}, domain.ErrRefreshTokenInvalid
	}
	if err := s.tokens.RevokeByID(ctx, stored.ID); err != nil {
		return SessionResult{}, err
	}
	u, err := s.users.FindByID(ctx, stored.UserID)
	if err != nil || !u.Active {
		return SessionResult{}, domain.ErrRefreshTokenInvalid
	}
	return s.issueSession(ctx, u, stored.FamilyID)
}

func (s *Service) Logout(ctx context.Context, rawRefreshToken string) error {
	if rawRefreshToken == "" {
		return nil
	}
	stored, err := s.tokens.FindByHash(ctx, crypto.SHA256Hex(rawRefreshToken))
	if err != nil {
		return nil
	}
	return s.tokens.RevokeFamily(ctx, stored.FamilyID)
}

func (s *Service) RegisterUser(ctx context.Context, companyID, fullName, email, password string, role security.Role) (domain.User, error) {
	hash, err := crypto.HashPassword(password)
	if err != nil {
		return domain.User{}, err
	}
	u := domain.User{
		ID:           id.MustNewV7(),
		CompanyID:    companyID,
		Email:        strings.ToLower(strings.TrimSpace(email)),
		FullName:     strings.TrimSpace(fullName),
		PasswordHash: hash,
		Role:         role,
		Active:       true,
		CreatedAtUTC: time.Now().UTC(),
	}
	err = s.users.Create(ctx, u)
	return u, err
}

// EnsureUser idempotently retrieves or creates a user for the onboarding wizard.
func (s *Service) EnsureUser(ctx context.Context, companyID, fullName, email, password string, role security.Role) (domain.User, error) {
	cleanEmail := strings.ToLower(strings.TrimSpace(email))
	if existing, err := s.users.FindByEmail(ctx, cleanEmail); err == nil {
		return existing, nil
	}
	return s.RegisterUser(ctx, companyID, fullName, cleanEmail, password, role)
}

// IssueSessionForUser issues an access + refresh session for a newly created SuperAdmin during first-run setup.
func (s *Service) IssueSessionForUser(ctx context.Context, u domain.User) (SessionResult, error) {
	return s.issueSession(ctx, u, id.MustNewV7())
}

func (s *Service) issueSession(ctx context.Context, u domain.User, familyID string) (SessionResult, error) {
	p := security.Principal{
		UserID:      u.ID,
		CompanyID:   u.CompanyID,
		Email:       u.Email,
		FullName:    u.FullName,
		Role:        u.Role,
		Permissions: security.RolePermissions(u.Role),
	}
	access, err := s.tm.IssueAccessToken(p)
	if err != nil {
		return SessionResult{}, err
	}
	rawRefresh, err := crypto.RandomTokenHex(32)
	if err != nil {
		return SessionResult{}, err
	}
	now := time.Now().UTC()
	err = s.tokens.Save(ctx, domain.RefreshToken{
		ID:           id.MustNewV7(),
		FamilyID:     familyID,
		UserID:       u.ID,
		CompanyID:    u.CompanyID,
		TokenHash:    crypto.SHA256Hex(rawRefresh),
		ExpiresAtUTC: now.Add(s.refreshTTL),
		CreatedAtUTC: now,
	})
	if err != nil {
		return SessionResult{}, err
	}
	return SessionResult{AccessToken: access, RefreshToken: rawRefresh, Principal: p}, nil
}
