package memory

import (
	"context"
	"strings"
	"sync"
	"time"

	"smart-attendance/internal/modules/auth/domain"
)

type AuthRepo struct {
	mu     sync.RWMutex
	users  map[string]domain.User
	tokens map[string]domain.RefreshToken
}

func NewAuthRepo() *AuthRepo {
	return &AuthRepo{
		users:  make(map[string]domain.User),
		tokens: make(map[string]domain.RefreshToken),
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

func (r *AuthRepo) FindByID(_ context.Context, id string) (domain.User, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	u, ok := r.users[id]
	if !ok {
		return domain.User{}, domain.ErrInvalidCredentials
	}
	return u, nil
}

func (r *AuthRepo) Save(_ context.Context, t domain.RefreshToken) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.tokens[t.ID] = t
	return nil
}

func (r *AuthRepo) FindByHash(_ context.Context, tokenHash string) (domain.RefreshToken, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, t := range r.tokens {
		if t.TokenHash == tokenHash {
			return t, nil
		}
	}
	return domain.RefreshToken{}, domain.ErrRefreshTokenInvalid
}

func (r *AuthRepo) RevokeByID(_ context.Context, id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	t, ok := r.tokens[id]
	if ok {
		now := time.Now().UTC()
		t.RevokedAtUTC = &now
		r.tokens[id] = t
	}
	return nil
}

func (r *AuthRepo) RevokeFamily(_ context.Context, familyID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now().UTC()
	for id, t := range r.tokens {
		if t.FamilyID == familyID && t.RevokedAtUTC == nil {
			t.RevokedAtUTC = &now
			r.tokens[id] = t
		}
	}
	return nil
}
