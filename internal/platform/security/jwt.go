package security

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

type Role string

const (
	RoleSuperAdmin   Role = "SuperAdmin"
	RoleCompanyAdmin Role = "CompanyAdmin"
	RoleHR           Role = "HR"
	RoleManager      Role = "Manager"
	RoleEmployee     Role = "Employee"
)

type Principal struct {
	UserID      string   `json:"userId"`
	CompanyID   string   `json:"companyId"`
	Email       string   `json:"email"`
	FullName    string   `json:"fullName"`
	Role        Role     `json:"role"`
	Permissions []string `json:"permissions"`
}

type principalCtxKey struct{}

func WithPrincipal(ctx context.Context, p Principal) context.Context {
	return context.WithValue(ctx, principalCtxKey{}, p)
}

func PrincipalFromContext(ctx context.Context) (Principal, bool) {
	p, ok := ctx.Value(principalCtxKey{}).(Principal)
	return p, ok
}

type Claims struct {
	CompanyID   string   `json:"cid"`
	Email       string   `json:"email"`
	FullName    string   `json:"name"`
	Role        Role     `json:"role"`
	Permissions []string `json:"perms"`
	jwt.RegisteredClaims
}

type TokenManager struct {
	secret    []byte
	accessTTL time.Duration
}

func NewTokenManager(secret []byte, accessTTL time.Duration) *TokenManager {
	return &TokenManager{secret: secret, accessTTL: accessTTL}
}

func (tm *TokenManager) IssueAccessToken(p Principal) (string, error) {
	now := time.Now().UTC()
	claims := Claims{
		CompanyID:   p.CompanyID,
		Email:       p.Email,
		FullName:    p.FullName,
		Role:        p.Role,
		Permissions: p.Permissions,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   p.UserID,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(tm.accessTTL)),
			Issuer:    "smart-attendance",
		},
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return tok.SignedString(tm.secret)
}

func (tm *TokenManager) ParseAccessToken(tokenStr string) (Principal, error) {
	tok, err := jwt.ParseWithClaims(tokenStr, &Claims{}, func(t *jwt.Token) (any, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected signing method: %v", t.Header["alg"])
		}
		return tm.secret, nil
	})
	if err != nil {
		return Principal{}, err
	}
	claims, ok := tok.Claims.(*Claims)
	if !ok || !tok.Valid || claims.Subject == "" {
		return Principal{}, errors.New("invalid access token")
	}
	return Principal{
		UserID:      claims.Subject,
		CompanyID:   claims.CompanyID,
		Email:       claims.Email,
		FullName:    claims.FullName,
		Role:        claims.Role,
		Permissions: claims.Permissions,
	}, nil
}

// RolePermissions maps server-side roles to explicit permission codes.
func RolePermissions(role Role) []string {
	switch role {
	case RoleSuperAdmin:
		return []string{"*"}
	case RoleCompanyAdmin:
		return []string{
			"companies:read", "companies:settings",
			"worksites:read", "worksites:write",
			"employees:read", "employees:write",
			"attendance:read", "attendance:checkin", "attendance:review",
			"audit:read",
			"hello:read", "hello:write",
		}
	case RoleHR:
		return []string{
			"companies:read",
			"worksites:read", "worksites:write",
			"employees:read", "employees:write",
			"attendance:read", "attendance:checkin", "attendance:review",
			"audit:read",
			"hello:read", "hello:write",
		}
	case RoleManager:
		return []string{
			"companies:read",
			"worksites:read",
			"employees:read",
			"attendance:read", "attendance:checkin", "attendance:review",
			"hello:read", "hello:write",
		}
	case RoleEmployee:
		return []string{
			"companies:read",
			"worksites:read",
			"attendance:read", "attendance:checkin",
			"hello:read",
		}
	default:
		return nil
	}
}

func HasPermission(p Principal, required string) bool {
	for _, perm := range p.Permissions {
		if perm == "*" || perm == required {
			return true
		}
	}
	return false
}
