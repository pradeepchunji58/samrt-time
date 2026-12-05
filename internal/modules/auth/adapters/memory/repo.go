package memory

import (
	"context"
	"strings"
	"sync"
	"time"

	"smart-attendance/internal/modules/auth/domain"
)

type AuthRepo struct {
	mu       sync.RWMutex
	users    map[string]domain.User
	sessions map[string]domain.Session
	lockouts map[string]domain.LoginAttemptState
}

func NewAuthRepo() *AuthRepo {
	return &AuthRepo{
		users:    make(map[string]domain.User),
		sessions: make(map[string]domain.Session),
		lockouts: make(map[string]domain.LoginAttemptState),
	}
}

func (r *AuthRepo) CountAll(_ context.Context) (int64, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return int64(len(r.users)), nil
}

func (r *AuthRepo) Create(_ context.Context, u domain.User) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	email := strings.ToLower(strings.TrimSpace(u.Email))
	for _, existing := range r.users {
		if strings.ToLower(existing.Email) == email {
			return domain.ErrUserExists
		}
	}
	u.Email = email
	u.EmployeeCode = strings.TrimSpace(u.EmployeeCode)
	u.AssignedProjectIDs = append([]string(nil), u.AssignedProjectIDs...)
	if u.ThemePreference == "" {
		u.ThemePreference = "system"
	}
	if u.LanguagePreference == "" {
		u.LanguagePreference = "en"
	}
	r.users[u.ID] = u
	return nil
}

func (r *AuthRepo) FindByEmail(_ context.Context, email string) (domain.User, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	target := strings.ToLower(strings.TrimSpace(email))
	for _, u := range r.users {
		if u.Email == target {
			return u, nil
		}
	}
	return domain.User{}, domain.ErrInvalidCredentials
}

func (r *AuthRepo) FindByCompanyIdentifier(_ context.Context, companyID, identifier string) (domain.User, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	target := strings.TrimSpace(identifier)
	targetLower := strings.ToLower(target)
	for _, u := range r.users {
		if companyID != "" && u.CompanyID != companyID {
			continue
		}
		if u.Email == targetLower || (u.EmployeeCode != "" && strings.EqualFold(u.EmployeeCode, target)) {
			return u, nil
		}
	}
	return domain.User{}, domain.ErrInvalidCredentials
}

func (r *AuthRepo) FindByID(_ context.Context, id string) (domain.User, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	u, ok := r.users[id]
	if !ok {
		return domain.User{}, domain.ErrInvalidCredentials
	}
	return u, nil
}

func (r *AuthRepo) UpdatePassword(_ context.Context, userID, passwordHash string, mustChange bool) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	u, ok := r.users[userID]
	if !ok {
		return domain.ErrInvalidCredentials
	}
	u.PasswordHash = passwordHash
	u.MustChangePassword = mustChange
	r.users[userID] = u
	return nil
}

func (r *AuthRepo) UpdateThemePreference(_ context.Context, userID, theme string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	u, ok := r.users[userID]
	if !ok {
		return domain.ErrInvalidCredentials
	}
	u.ThemePreference = theme
	r.users[userID] = u
	return nil
}

func (r *AuthRepo) UpdateLanguagePreference(_ context.Context, userID, language string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	u, ok := r.users[userID]
	if !ok {
		return domain.ErrInvalidCredentials
	}
	u.LanguagePreference = language
	r.users[userID] = u
	return nil
}

func (r *AuthRepo) Save(_ context.Context, s domain.Session) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sessions[s.ID] = s
	return nil
}

func (r *AuthRepo) FindByHash(_ context.Context, tokenHash string) (domain.Session, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, s := range r.sessions {
		if s.TokenHash == tokenHash {
			return s, nil
		}
	}
	return domain.Session{}, domain.ErrSessionInvalid
}

func (r *AuthRepo) Touch(_ context.Context, sessionID string, seenAt, newIdleExpiry time.Time) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	s, ok := r.sessions[sessionID]
	if !ok {
		return domain.ErrSessionInvalid
	}
	s.LastSeenAtUTC = seenAt
	s.IdleExpiresAtUTC = newIdleExpiry
	r.sessions[sessionID] = s
	return nil
}

func (r *AuthRepo) UpdateSessionMetadata(_ context.Context, sessionID, deviceID, platform, appVersion, pushToken string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	s, ok := r.sessions[sessionID]
	if !ok {
		return domain.ErrSessionInvalid
	}
	if strings.TrimSpace(deviceID) != "" {
		s.DeviceID = strings.TrimSpace(deviceID)
	}
	if strings.TrimSpace(platform) != "" {
		s.Platform = strings.TrimSpace(platform)
	}
	if strings.TrimSpace(appVersion) != "" {
		s.AppVersion = strings.TrimSpace(appVersion)
	}
	if strings.TrimSpace(pushToken) != "" {
		s.PushToken = strings.TrimSpace(pushToken)
	}
	r.sessions[sessionID] = s
	return nil
}

func (r *AuthRepo) ListByUser(_ context.Context, userID string) ([]domain.Session, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.Session
	for _, s := range r.sessions {
		if s.UserID == userID {
			out = append(out, s)
		}
	}
	return out, nil
}

func (r *AuthRepo) RevokeByID(_ context.Context, id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	s, ok := r.sessions[id]
	if ok && s.RevokedAtUTC == nil {
		now := time.Now().UTC()
		s.RevokedAtUTC = &now
		r.sessions[id] = s
	}
	return nil
}

func (r *AuthRepo) RevokeAllForUser(_ context.Context, userID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now().UTC()
	for id, s := range r.sessions {
		if s.UserID == userID && s.RevokedAtUTC == nil {
			s.RevokedAtUTC = &now
			r.sessions[id] = s
		}
	}
	return nil
}

func (r *AuthRepo) RevokeOtherForUser(_ context.Context, userID, keepSessionID string) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now().UTC()
	count := 0
	for id, s := range r.sessions {
		if s.UserID == userID && s.ID != keepSessionID && s.RevokedAtUTC == nil {
			s.RevokedAtUTC = &now
			r.sessions[id] = s
			count++
		}
	}
	return count, nil
}

func (r *AuthRepo) GetLockout(_ context.Context, key string) (domain.LoginAttemptState, bool, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	st, ok := r.lockouts[key]
	return st, ok, nil
}

func (r *AuthRepo) SaveLockout(_ context.Context, state domain.LoginAttemptState) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lockouts[state.Key] = state
	return nil
}

func (r *AuthRepo) DeleteLockout(_ context.Context, key string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.lockouts, key)
	return nil
}
