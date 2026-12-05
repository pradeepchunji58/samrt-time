package security

import (
	"context"
	"slices"
)

type Role string

const (
	RoleSuperAdmin     Role = "SuperAdmin"
	RoleCompanyAdmin   Role = "CompanyAdmin"
	RoleProjectAdmin   Role = "ProjectAdmin"
	RoleProjectManager Role = "ProjectManager"
	RoleHR             Role = "HR"
	RoleManager        Role = "Manager"
	RoleEmployee       Role = "Employee"
)

type SessionScope string

const (
	ScopeWorkspace  SessionScope = "workspace"
	ScopeOnboarding SessionScope = "onboarding"
)

type Principal struct {
	SessionID          string       `json:"-"`
	Scope              SessionScope `json:"scope,omitempty"`
	InvitationID       string       `json:"invitationId,omitempty"`
	UserID             string       `json:"userId"`
	CompanyID          string       `json:"companyId"`
	Email              string       `json:"email"`
	FullName           string       `json:"fullName"`
	Role               Role         `json:"role"`
	AssignedProjectIDs []string     `json:"assignedProjectIds,omitempty"`
	Permissions        []string     `json:"permissions"`
	MustChangePassword bool         `json:"mustChangePassword,omitempty"`
	ThemePreference    string       `json:"themePreference,omitempty"`
	LanguagePreference string       `json:"languagePreference,omitempty"`
}

func IsProjectScopedRole(role Role) bool {
	return role == RoleProjectAdmin || role == RoleProjectManager || role == RoleManager
}

func AllowedProjectMap(p Principal) map[string]bool {
	if !IsProjectScopedRole(p.Role) {
		return nil
	}
	out := make(map[string]bool, len(p.AssignedProjectIDs))
	for _, pid := range p.AssignedProjectIDs {
		if pid != "" {
			out[pid] = true
		}
	}
	return out
}

type SessionAuthenticator interface {
	AuthenticateSession(ctx context.Context, rawSessionToken string) (Principal, error)
}

type principalCtxKey struct{}

func WithPrincipal(ctx context.Context, p Principal) context.Context {
	return context.WithValue(ctx, principalCtxKey{}, p)
}

func PrincipalFromContext(ctx context.Context) (Principal, bool) {
	p, ok := ctx.Value(principalCtxKey{}).(Principal)
	return p, ok
}

// RolePermissions maps server-side roles to explicit permission codes, optionally expanding against all registered module permissions.
func RolePermissions(role Role, catalogCodes ...[]string) []string {
	var allCatalog []string
	if len(catalogCodes) > 0 {
		allCatalog = catalogCodes[0]
	}

	switch role {
	case RoleSuperAdmin:
		return []string{"*"}
	case RoleCompanyAdmin:
		base := []string{
			"companies:read", "companies:settings",
			"auth:session", "auth:reset_password",
			"worksites:read", "worksites:write",
			"employees:read", "employees:write",
			"invitations:read", "invitations:write",
			"onboarding:review",
			"scheduling:read", "scheduling:write",
			"attendance:read", "attendance:checkin", "attendance:review", "attendance:approve_stage1", "attendance:approve_stage2", "attendance:lock",
			"geofence:read", "geofence:write",
			"monitoring:read", "monitoring:write", "monitoring:purge",
			"audit:read",
			"hello:read", "hello:write",
		}
		for _, c := range allCatalog {
			if c != "system:database" && !slices.Contains(base, c) {
				base = append(base, c)
			}
		}
		return base
	case RoleProjectAdmin:
		return []string{
			"companies:read",
			"auth:session",
			"worksites:read", "worksites:write",
			"employees:read",
			"scheduling:read", "scheduling:write",
			"attendance:read", "attendance:checkin", "attendance:review", "attendance:approve_stage1",
			"geofence:read", "geofence:write",
			"monitoring:read", "monitoring:heartbeat",
			"hello:read", "hello:write",
		}
	case RoleProjectManager, RoleManager:
		return []string{
			"companies:read",
			"auth:session",
			"worksites:read",
			"employees:read",
			"scheduling:read", "scheduling:write",
			"attendance:read", "attendance:checkin", "attendance:review", "attendance:approve_stage2",
			"geofence:read",
			"monitoring:read",
			"hello:read", "hello:write",
		}
	case RoleHR:
		return []string{
			"companies:read",
			"auth:session", "auth:reset_password",
			"worksites:read", "worksites:write",
			"employees:read", "employees:write",
			"invitations:read", "invitations:write",
			"onboarding:review",
			"scheduling:read", "scheduling:write",
			"attendance:read", "attendance:checkin", "attendance:review", "attendance:approve_stage1", "attendance:approve_stage2", "attendance:lock",
			"geofence:read", "geofence:write",
			"monitoring:read",
			"audit:read",
			"hello:read", "hello:write",
		}
	case RoleEmployee:
		return []string{
			"companies:read",
			"auth:session",
			"worksites:read",
			"scheduling:read",
			"attendance:read", "attendance:checkin",
			"geofence:read",
			"monitoring:heartbeat",
			"hello:read",
		}
	default:
		return nil
	}
}

func HasPermission(p Principal, required string) bool {
	if p.Scope == ScopeOnboarding {
		return false
	}
	for _, perm := range p.Permissions {
		if perm == "*" || perm == required {
			return true
		}
	}
	return false
}
