package service

import (
	"context"
	"errors"
	"sort"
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

const (
	MaxFailedLoginAttempts = 5
	LockoutWindow          = 15 * time.Minute
	MobileIdleTTL          = 90 * 24 * time.Hour
	MobileAbsoluteTTL      = 365 * 24 * time.Hour
)

type PermissionInfo struct {
	Code        string `json:"code"`
	ModuleID    string `json:"moduleId"`
	Description string `json:"description"`
}

type Service struct {
	users           repository.UserRepository
	sessions        repository.SessionRepository
	lockouts        repository.LockoutRepository
	authProvider    domain.AuthProvider
	uow             uow.UnitOfWork
	bus             events.Bus
	idleTTL         time.Duration
	absoluteTTL     time.Duration
	nowFn           func() time.Time
	companyFn       func(ctx context.Context, name, slug string) (string, error)
	companyBySlugFn func(ctx context.Context, slug string) (string, error)
	permCatalogFn   func() []PermissionInfo
}

func NewService(
	users repository.UserRepository,
	sessions repository.SessionRepository,
	lockouts repository.LockoutRepository,
	unit uow.UnitOfWork,
	bus events.Bus,
	idleTTL time.Duration,
	absoluteTTL time.Duration,
	companyFn func(ctx context.Context, name, slug string) (string, error),
	companyBySlugFn func(ctx context.Context, slug string) (string, error),
) *Service {
	if idleTTL <= 0 {
		idleTTL = 30 * time.Minute
	}
	if absoluteTTL <= 0 {
		absoluteTTL = 12 * time.Hour
	}
	svc := &Service{
		users:           users,
		sessions:        sessions,
		lockouts:        lockouts,
		uow:             unit,
		bus:             bus,
		idleTTL:         idleTTL,
		absoluteTTL:     absoluteTTL,
		nowFn:           func() time.Time { return time.Now().UTC() },
		companyFn:       companyFn,
		companyBySlugFn: companyBySlugFn,
	}
	svc.authProvider = domain.NewPasswordAuthProvider(func(ctx context.Context, companyID, identifier string) (domain.User, error) {
		lookup := strings.TrimSpace(identifier)
		return svc.users.FindByCompanyIdentifier(ctx, companyID, lookup)
	})
	return svc
}

func (s *Service) SetPermissionCatalogProvider(fn func() []PermissionInfo) {
	s.permCatalogFn = fn
}

func (s *Service) SetNowFunc(fn func() time.Time) {
	if fn != nil {
		s.nowFn = fn
	}
}

type SessionResult struct {
	RawSessionToken string
	Session         domain.Session
	Principal       security.Principal
}

type MobileLoginInput struct {
	CompanyCode string
	Identifier  string
	Password    string
	DeviceID    string
	DeviceLabel string
	Platform    string
	AppVersion  string
	IPAddress   string
}

func (s *Service) NeedsBootstrap(ctx context.Context) (bool, error) {
	count, err := s.users.CountAll(ctx)
	if err != nil {
		return false, err
	}
	return count == 0, nil
}

func (s *Service) BootstrapSuperAdmin(ctx context.Context, fullName, email, password, deviceLabel, ipAddress string) (SessionResult, error) {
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
		now := s.nowFn()
		u := domain.User{
			ID:           id.MustNewV7(),
			CompanyID:    companyID,
			EmployeeCode: "ADMIN",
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
		res, err = s.issueSession(txCtx, u, security.ScopeWorkspace, "", deviceLabel, ipAddress)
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

func (s *Service) Login(ctx context.Context, companyCode, identifier, password, deviceLabel, ipAddress string) (SessionResult, error) {
	cleanCode := strings.TrimSpace(companyCode)
	cleanIdentifier := strings.TrimSpace(identifier)
	lockKey := strings.ToLower(cleanCode + "|" + cleanIdentifier)
	now := s.nowFn()
	if s.lockouts != nil {
		if st, ok, _ := s.lockouts.GetLockout(ctx, lockKey); ok && st.LockedUntilUTC != nil && now.Before(*st.LockedUntilUTC) {
			return SessionResult{}, domain.ErrAccountLocked
		}
	}

	var companyID string
	companyLookupFailed := false
	if s.companyBySlugFn != nil {
		if cleanCode == "" {
			companyLookupFailed = true
		} else {
			cid, err := s.companyBySlugFn(ctx, cleanCode)
			if err != nil || cid == "" {
				companyLookupFailed = true
			} else {
				companyID = cid
			}
		}
	}

	var u domain.User
	var authErr error
	if !companyLookupFailed {
		u, authErr = s.authProvider.Authenticate(ctx, domain.AuthCredentials{
			CompanyID:  companyID,
			Identifier: cleanIdentifier,
			Password:   password,
		})
	} else {
		authErr = domain.ErrInvalidCredentials
	}

	if authErr != nil || (companyID != "" && u.CompanyID != companyID) {
		_ = s.bus.Publish(ctx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          authEvents.EventLoginFailed,
			CompanyID:     companyID,
			ActorUserID:   "anonymous",
			ActorRole:     "Anonymous",
			TargetType:    "auth",
			TargetID:      strings.ToUpper(cleanCode),
			Summary:       "Failed login attempt",
			OccurredAtUTC: now,
		})
		if s.lockouts != nil {
			st, ok, _ := s.lockouts.GetLockout(ctx, lockKey)
			if !ok || now.Sub(st.FirstFailedAt) > LockoutWindow {
				st = domain.LoginAttemptState{Key: lockKey, FailedAttempts: 0, FirstFailedAt: now}
			}
			st.FailedAttempts++
			if st.FailedAttempts >= MaxFailedLoginAttempts {
				until := now.Add(LockoutWindow)
				st.LockedUntilUTC = &until
				_ = s.bus.Publish(ctx, events.DomainEvent{
					ID:            id.MustNewV7(),
					Name:          authEvents.EventLoginLocked,
					CompanyID:     companyID,
					ActorUserID:   "anonymous",
					ActorRole:     "Anonymous",
					TargetType:    "auth",
					TargetID:      lockKey,
					Summary:       "Account locked after repeated failed login attempts",
					OccurredAtUTC: now,
				})
			}
			_ = s.lockouts.SaveLockout(ctx, st)
			if st.LockedUntilUTC != nil {
				return SessionResult{}, domain.ErrAccountLocked
			}
		}
		return SessionResult{}, domain.ErrInvalidCredentials
	}

	if s.lockouts != nil {
		_ = s.lockouts.DeleteLockout(ctx, lockKey)
	}

	res, err := s.issueSession(ctx, u, security.ScopeWorkspace, "", deviceLabel, ipAddress)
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
		TargetID:      res.Principal.SessionID,
		Summary:       "User signed in via " + s.authProvider.ID() + " provider",
		OccurredAtUTC: now,
	})
	return res, nil
}

// LoginMobile authenticates a web account and issues an opaque long-lived mobile device session (90-day sliding idle TTL).
func (s *Service) LoginMobile(ctx context.Context, in MobileLoginInput) (SessionResult, error) {
	cleanCode := strings.TrimSpace(in.CompanyCode)
	cleanIdentifier := strings.TrimSpace(in.Identifier)
	lockKey := strings.ToLower(cleanCode + "|" + cleanIdentifier)
	now := s.nowFn()
	if s.lockouts != nil {
		if st, ok, _ := s.lockouts.GetLockout(ctx, lockKey); ok && st.LockedUntilUTC != nil && now.Before(*st.LockedUntilUTC) {
			return SessionResult{}, domain.ErrAccountLocked
		}
	}

	var companyID string
	companyLookupFailed := false
	if s.companyBySlugFn != nil {
		if cleanCode == "" {
			companyLookupFailed = true
		} else {
			cid, err := s.companyBySlugFn(ctx, cleanCode)
			if err != nil || cid == "" {
				companyLookupFailed = true
			} else {
				companyID = cid
			}
		}
	}

	var u domain.User
	var authErr error
	if !companyLookupFailed {
		u, authErr = s.authProvider.Authenticate(ctx, domain.AuthCredentials{
			CompanyID:  companyID,
			Identifier: cleanIdentifier,
			Password:   in.Password,
		})
	} else {
		authErr = domain.ErrInvalidCredentials
	}

	if authErr != nil || (companyID != "" && u.CompanyID != companyID) {
		_ = s.bus.Publish(ctx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          authEvents.EventLoginFailed,
			CompanyID:     companyID,
			ActorUserID:   "anonymous",
			ActorRole:     "Anonymous",
			TargetType:    "auth",
			TargetID:      strings.ToUpper(cleanCode),
			Summary:       "Failed mobile login attempt",
			OccurredAtUTC: now,
		})
		if s.lockouts != nil {
			st, ok, _ := s.lockouts.GetLockout(ctx, lockKey)
			if !ok || now.Sub(st.FirstFailedAt) > LockoutWindow {
				st = domain.LoginAttemptState{Key: lockKey, FailedAttempts: 0, FirstFailedAt: now}
			}
			st.FailedAttempts++
			if st.FailedAttempts >= MaxFailedLoginAttempts {
				until := now.Add(LockoutWindow)
				st.LockedUntilUTC = &until
				_ = s.bus.Publish(ctx, events.DomainEvent{
					ID:            id.MustNewV7(),
					Name:          authEvents.EventLoginLocked,
					CompanyID:     companyID,
					ActorUserID:   "anonymous",
					ActorRole:     "Anonymous",
					TargetType:    "auth",
					TargetID:      lockKey,
					Summary:       "Account locked after repeated failed mobile login attempts",
					OccurredAtUTC: now,
				})
			}
			_ = s.lockouts.SaveLockout(ctx, st)
			if st.LockedUntilUTC != nil {
				return SessionResult{}, domain.ErrAccountLocked
			}
		}
		return SessionResult{}, domain.ErrInvalidCredentials
	}

	if s.lockouts != nil {
		_ = s.lockouts.DeleteLockout(ctx, lockKey)
	}

	rawToken, err := crypto.RandomTokenHex(32)
	if err != nil {
		return SessionResult{}, err
	}
	sessID := id.MustNewV7()
	label := strings.TrimSpace(in.DeviceLabel)
	if label == "" {
		label = "Mobile App"
	}
	sess := domain.Session{
		ID:                   sessID,
		UserID:               u.ID,
		CompanyID:            u.CompanyID,
		Scope:                security.ScopeWorkspace,
		SessionKind:          "mobile",
		TokenHash:            crypto.SHA256Hex(rawToken),
		DeviceLabel:          defaultDeviceLabel(label),
		DeviceID:             strings.TrimSpace(in.DeviceID),
		Platform:             strings.TrimSpace(in.Platform),
		AppVersion:           strings.TrimSpace(in.AppVersion),
		IPAddress:            in.IPAddress,
		CustomIdleTTL:        MobileIdleTTL,
		IdleExpiresAtUTC:     now.Add(MobileIdleTTL),
		AbsoluteExpiresAtUTC: now.Add(MobileAbsoluteTTL),
		LastSeenAtUTC:        now,
		CreatedAtUTC:         now,
	}
	if err := s.sessions.Save(ctx, sess); err != nil {
		return SessionResult{}, err
	}
	principal := s.buildPrincipal(sessID, u)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          authEvents.EventUserLoggedIn,
		CompanyID:     u.CompanyID,
		ActorUserID:   u.ID,
		ActorRole:     string(u.Role),
		TargetType:    "mobile_session",
		TargetID:      sessID,
		Summary:       "User signed in on mobile device " + sess.DeviceLabel,
		OccurredAtUTC: now,
	})
	return SessionResult{
		RawSessionToken: rawToken,
		Session:         sess,
		Principal:       principal,
	}, nil
}

// AuthenticateSession validates an opaque session token against server-side store, checking revocation, idle, and absolute expiry.
func (s *Service) AuthenticateSession(ctx context.Context, rawSessionToken string) (security.Principal, error) {
	if strings.TrimSpace(rawSessionToken) == "" {
		return security.Principal{}, domain.ErrSessionInvalid
	}
	stored, err := s.sessions.FindByHash(ctx, crypto.SHA256Hex(rawSessionToken))
	if err != nil || stored.RevokedAtUTC != nil {
		return security.Principal{}, domain.ErrSessionInvalid
	}
	now := s.nowFn()
	if now.After(stored.IdleExpiresAtUTC) || now.After(stored.AbsoluteExpiresAtUTC) {
		return security.Principal{}, domain.ErrSessionInvalid
	}
	idleWindow := s.idleTTL
	if stored.CustomIdleTTL > 0 {
		idleWindow = stored.CustomIdleTTL
	}
	nextIdle := now.Add(idleWindow)
	if nextIdle.After(stored.AbsoluteExpiresAtUTC) {
		nextIdle = stored.AbsoluteExpiresAtUTC
	}
	_ = s.sessions.Touch(ctx, stored.ID, now, nextIdle)

	if stored.Scope == security.ScopeOnboarding {
		return security.Principal{
			SessionID:    stored.ID,
			Scope:        security.ScopeOnboarding,
			InvitationID: stored.InvitationID,
			UserID:       stored.UserID,
			CompanyID:    stored.CompanyID,
			Role:         security.RoleEmployee,
		}, nil
	}

	u, err := s.users.FindByID(ctx, stored.UserID)
	if err != nil || !u.Active {
		return security.Principal{}, domain.ErrSessionInvalid
	}
	return s.buildPrincipal(stored.ID, u), nil
}

// IssueOnboardingSession creates a restricted session permitted only on onboarding portal routes.
func (s *Service) IssueOnboardingSession(ctx context.Context, companyID, invitationID, email, deviceLabel, ipAddress string) (string, error) {
	rawToken, err := crypto.RandomTokenHex(32)
	if err != nil {
		return "", err
	}
	now := s.nowFn()
	err = s.sessions.Save(ctx, domain.Session{
		ID:                   id.MustNewV7(),
		UserID:               "onboarding:" + invitationID,
		CompanyID:            companyID,
		Scope:                security.ScopeOnboarding,
		InvitationID:         invitationID,
		TokenHash:            crypto.SHA256Hex(rawToken),
		DeviceLabel:          defaultDeviceLabel(deviceLabel),
		IPAddress:            ipAddress,
		IdleExpiresAtUTC:     now.Add(2 * time.Hour),
		AbsoluteExpiresAtUTC: now.Add(4 * time.Hour),
		LastSeenAtUTC:        now,
		CreatedAtUTC:         now,
	})
	return rawToken, err
}

func (s *Service) Logout(ctx context.Context, rawSessionToken string) error {
	if strings.TrimSpace(rawSessionToken) == "" {
		return nil
	}
	stored, err := s.sessions.FindByHash(ctx, crypto.SHA256Hex(rawSessionToken))
	if err != nil {
		return nil
	}
	return s.sessions.RevokeByID(ctx, stored.ID)
}

func (s *Service) ListSessions(ctx context.Context, userID, currentSessionID string) ([]domain.SessionDeviceDTO, error) {
	rows, err := s.sessions.ListByUser(ctx, userID)
	if err != nil {
		return nil, err
	}
	sort.Slice(rows, func(i, j int) bool {
		return rows[i].CreatedAtUTC.After(rows[j].CreatedAtUTC)
	})
	out := make([]domain.SessionDeviceDTO, 0, len(rows))
	for _, row := range rows {
		kind := row.SessionKind
		if kind == "" {
			kind = "web"
		}
		out = append(out, domain.SessionDeviceDTO{
			ID:                   row.ID,
			SessionKind:          kind,
			DeviceLabel:          row.DeviceLabel,
			DeviceID:             row.DeviceID,
			Platform:             row.Platform,
			AppVersion:           row.AppVersion,
			IPAddress:            row.IPAddress,
			CreatedAtUTC:         row.CreatedAtUTC,
			LastSeenAtUTC:        row.LastSeenAtUTC,
			IdleExpiresAtUTC:     row.IdleExpiresAtUTC,
			AbsoluteExpiresAtUTC: row.AbsoluteExpiresAtUTC,
			Current:              row.ID == currentSessionID,
			Revoked:              row.RevokedAtUTC != nil,
		})
	}
	return out, nil
}

func (s *Service) RevokeSession(ctx context.Context, userID, sessionID string) error {
	rows, err := s.sessions.ListByUser(ctx, userID)
	if err != nil {
		return err
	}
	for _, row := range rows {
		if row.ID == sessionID {
			if err := s.sessions.RevokeByID(ctx, sessionID); err != nil {
				return err
			}
			_ = s.bus.Publish(ctx, events.DomainEvent{
				ID:            id.MustNewV7(),
				Name:          authEvents.EventSessionRevoked,
				CompanyID:     row.CompanyID,
				ActorUserID:   userID,
				ActorRole:     "User",
				TargetType:    "session",
				TargetID:      sessionID,
				Summary:       "Revoked device session",
				OccurredAtUTC: s.nowFn(),
			})
			return nil
		}
	}
	return domain.ErrSessionInvalid
}

func (s *Service) ListSessionsAsHR(ctx context.Context, targetUserID string, actor security.Principal) ([]domain.SessionDeviceDTO, error) {
	u, err := s.users.FindByID(ctx, targetUserID)
	if err != nil {
		return nil, err
	}
	if actor.Role != security.RoleSuperAdmin && u.CompanyID != actor.CompanyID {
		return nil, domain.ErrCrossCompanyDenied
	}
	rows, err := s.sessions.ListByUser(ctx, targetUserID)
	if err != nil {
		return nil, err
	}
	sort.Slice(rows, func(i, j int) bool {
		return rows[i].CreatedAtUTC.After(rows[j].CreatedAtUTC)
	})
	out := make([]domain.SessionDeviceDTO, 0, len(rows))
	for _, row := range rows {
		if row.CompanyID != u.CompanyID {
			continue
		}
		kind := row.SessionKind
		if kind == "" {
			kind = "web"
		}
		out = append(out, domain.SessionDeviceDTO{
			ID:                   row.ID,
			SessionKind:          kind,
			DeviceLabel:          row.DeviceLabel,
			DeviceID:             row.DeviceID,
			Platform:             row.Platform,
			AppVersion:           row.AppVersion,
			IPAddress:            row.IPAddress,
			CreatedAtUTC:         row.CreatedAtUTC,
			LastSeenAtUTC:        row.LastSeenAtUTC,
			IdleExpiresAtUTC:     row.IdleExpiresAtUTC,
			AbsoluteExpiresAtUTC: row.AbsoluteExpiresAtUTC,
			Current:              row.ID == actor.SessionID,
			Revoked:              row.RevokedAtUTC != nil,
		})
	}
	return out, nil
}

func (s *Service) RevokeSessionAsHR(ctx context.Context, targetUserID, sessionID string, actor security.Principal) error {
	u, err := s.users.FindByID(ctx, targetUserID)
	if err != nil {
		return err
	}
	if actor.Role != security.RoleSuperAdmin && u.CompanyID != actor.CompanyID {
		return domain.ErrCrossCompanyDenied
	}
	rows, err := s.sessions.ListByUser(ctx, targetUserID)
	if err != nil {
		return err
	}
	for _, row := range rows {
		if row.ID == sessionID && row.CompanyID == u.CompanyID {
			if err := s.sessions.RevokeByID(ctx, sessionID); err != nil {
				return err
			}
			_ = s.bus.Publish(ctx, events.DomainEvent{
				ID:            id.MustNewV7(),
				Name:          authEvents.EventSessionRevoked,
				CompanyID:     row.CompanyID,
				ActorUserID:   actor.UserID,
				ActorRole:     string(actor.Role),
				TargetType:    "device_session",
				TargetID:      sessionID,
				Summary:       "HR revoked device session for employee",
				OccurredAtUTC: s.nowFn(),
			})
			return nil
		}
	}
	return domain.ErrSessionInvalid
}

func (s *Service) UpdateSessionMetadata(ctx context.Context, sessionID, deviceID, platform, appVersion, pushToken string) error {
	return s.sessions.UpdateSessionMetadata(ctx, sessionID, deviceID, platform, appVersion, pushToken)
}

func (s *Service) GetSessionByRawToken(ctx context.Context, rawToken string) (domain.Session, error) {
	if strings.TrimSpace(rawToken) == "" {
		return domain.Session{}, domain.ErrSessionInvalid
	}
	return s.sessions.FindByHash(ctx, crypto.SHA256Hex(rawToken))
}

func (s *Service) RevokeOtherSessions(ctx context.Context, userID, currentSessionID string) (int, error) {
	return s.sessions.RevokeOtherForUser(ctx, userID, currentSessionID)
}

func (s *Service) ChangePassword(ctx context.Context, userID, currentPassword, newPassword string) error {
	u, err := s.users.FindByID(ctx, userID)
	if err != nil {
		return err
	}
	if !crypto.VerifyPassword(currentPassword, u.PasswordHash) {
		return errors.New("current password is incorrect")
	}
	hash, err := crypto.HashPassword(newPassword)
	if err != nil {
		return err
	}
	if err := s.users.UpdatePassword(ctx, userID, hash, false); err != nil {
		return err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          authEvents.EventPasswordChanged,
		CompanyID:     u.CompanyID,
		ActorUserID:   userID,
		ActorRole:     string(u.Role),
		TargetType:    "user",
		TargetID:      userID,
		Summary:       "User updated password",
		OccurredAtUTC: s.nowFn(),
	})
	return nil
}

func (s *Service) UpdateThemePreference(ctx context.Context, userID, theme string) (string, error) {
	norm := strings.ToLower(strings.TrimSpace(theme))
	if norm != "light" && norm != "dark" && norm != "system" {
		return "", errors.New("themePreference must be light, dark, or system")
	}
	u, err := s.users.FindByID(ctx, userID)
	if err != nil {
		return "", err
	}
	if err := s.users.UpdateThemePreference(ctx, userID, norm); err != nil {
		return "", err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          authEvents.EventPreferencesUpdated,
		CompanyID:     u.CompanyID,
		ActorUserID:   userID,
		ActorRole:     string(u.Role),
		TargetType:    "user",
		TargetID:      userID,
		Summary:       "Updated theme preference to " + norm,
		OccurredAtUTC: s.nowFn(),
	})
	return norm, nil
}

func (s *Service) UpdateLanguagePreference(ctx context.Context, userID, language string) (string, error) {
	norm := strings.ToLower(strings.TrimSpace(language))
	if norm != "en" && norm != "ar" {
		return "", errors.New("language must be en or ar")
	}
	u, err := s.users.FindByID(ctx, userID)
	if err != nil {
		return "", err
	}
	if err := s.users.UpdateLanguagePreference(ctx, userID, norm); err != nil {
		return "", err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          authEvents.EventPreferencesUpdated,
		CompanyID:     u.CompanyID,
		ActorUserID:   userID,
		ActorRole:     string(u.Role),
		TargetType:    "user",
		TargetID:      userID,
		Summary:       "Updated language preference to " + norm,
		OccurredAtUTC: s.nowFn(),
	})
	return norm, nil
}

func (s *Service) ResetPasswordByHR(ctx context.Context, targetUserID string, actor security.Principal) (string, error) {
	u, err := s.users.FindByID(ctx, targetUserID)
	if err != nil {
		return "", err
	}
	if actor.Role != security.RoleSuperAdmin && u.CompanyID != actor.CompanyID {
		return "", domain.ErrCrossCompanyDenied
	}
	tempPwd, err := crypto.GenerateTemporaryPassword()
	if err != nil {
		return "", err
	}
	hash, err := crypto.HashPassword(tempPwd)
	if err != nil {
		return "", err
	}
	if err := s.users.UpdatePassword(ctx, targetUserID, hash, true); err != nil {
		return "", err
	}
	_ = s.sessions.RevokeAllForUser(ctx, targetUserID)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          authEvents.EventPasswordResetByHR,
		CompanyID:     u.CompanyID,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "user",
		TargetID:      targetUserID,
		Summary:       "HR reset user password with one-time temporary password",
		OccurredAtUTC: s.nowFn(),
	})
	return tempPwd, nil
}

func (s *Service) RegisterUser(ctx context.Context, companyID, employeeCode, fullName, email, password string, role security.Role, mustChange bool) (domain.User, error) {
	return s.RegisterUserWithProjects(ctx, companyID, employeeCode, fullName, email, password, role, nil, mustChange)
}

func (s *Service) RegisterUserWithProjects(ctx context.Context, companyID, employeeCode, fullName, email, password string, role security.Role, assignedProjectIDs []string, mustChange bool) (domain.User, error) {
	hash, err := crypto.HashPassword(password)
	if err != nil {
		return domain.User{}, err
	}
	u := domain.User{
		ID:                 id.MustNewV7(),
		CompanyID:          companyID,
		EmployeeCode:       strings.TrimSpace(employeeCode),
		Email:              strings.ToLower(strings.TrimSpace(email)),
		FullName:           strings.TrimSpace(fullName),
		PasswordHash:       hash,
		MustChangePassword: mustChange,
		Role:               role,
		AssignedProjectIDs: append([]string(nil), assignedProjectIDs...),
		Active:             true,
		CreatedAtUTC:       s.nowFn(),
	}
	err = s.users.Create(ctx, u)
	return u, err
}

func (s *Service) EnsureUser(ctx context.Context, companyID, fullName, email, password string, role security.Role) (domain.User, error) {
	cleanEmail := strings.ToLower(strings.TrimSpace(email))
	if existing, err := s.users.FindByEmail(ctx, cleanEmail); err == nil {
		return existing, nil
	}
	return s.RegisterUser(ctx, companyID, "", fullName, cleanEmail, password, role, false)
}

func (s *Service) IssueSessionForUser(ctx context.Context, u domain.User) (SessionResult, error) {
	return s.issueSession(ctx, u, security.ScopeWorkspace, "", "Setup Browser", "")
}

func (s *Service) PermissionsCatalog() []PermissionInfo {
	if s.permCatalogFn != nil {
		return s.permCatalogFn()
	}
	return nil
}

func (s *Service) issueSession(ctx context.Context, u domain.User, scope security.SessionScope, invitationID, deviceLabel, ipAddress string) (SessionResult, error) {
	rawToken, err := crypto.RandomTokenHex(32)
	if err != nil {
		return SessionResult{}, err
	}
	now := s.nowFn()
	sessID := id.MustNewV7()
	err = s.sessions.Save(ctx, domain.Session{
		ID:                   sessID,
		UserID:               u.ID,
		CompanyID:            u.CompanyID,
		Scope:                scope,
		InvitationID:         invitationID,
		TokenHash:            crypto.SHA256Hex(rawToken),
		DeviceLabel:          defaultDeviceLabel(deviceLabel),
		IPAddress:            ipAddress,
		IdleExpiresAtUTC:     now.Add(s.idleTTL),
		AbsoluteExpiresAtUTC: now.Add(s.absoluteTTL),
		LastSeenAtUTC:        now,
		CreatedAtUTC:         now,
	})
	if err != nil {
		return SessionResult{}, err
	}
	return SessionResult{
		RawSessionToken: rawToken,
		Principal:       s.buildPrincipal(sessID, u),
	}, nil
}

func (s *Service) buildPrincipal(sessionID string, u domain.User) security.Principal {
	var allCodes []string
	if s.permCatalogFn != nil {
		for _, item := range s.permCatalogFn() {
			allCodes = append(allCodes, item.Code)
		}
	}
	theme := strings.TrimSpace(u.ThemePreference)
	if theme == "" {
		theme = "system"
	}
	lang := strings.TrimSpace(u.LanguagePreference)
	if lang != "ar" {
		lang = "en"
	}
	return security.Principal{
		SessionID:          sessionID,
		Scope:              security.ScopeWorkspace,
		UserID:             u.ID,
		CompanyID:          u.CompanyID,
		Email:              u.Email,
		FullName:           u.FullName,
		Role:               u.Role,
		AssignedProjectIDs: append([]string(nil), u.AssignedProjectIDs...),
		Permissions:        security.RolePermissions(u.Role, allCodes),
		MustChangePassword: u.MustChangePassword,
		ThemePreference:    theme,
		LanguagePreference: lang,
	}
}

func defaultDeviceLabel(label string) string {
	trimmed := strings.TrimSpace(label)
	if trimmed == "" {
		return "Web Browser"
	}
	if len(trimmed) > 80 {
		return trimmed[:80]
	}
	return trimmed
}
