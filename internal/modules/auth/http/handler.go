package http

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/modules/auth/domain"
	"smart-attendance/internal/modules/auth/service"
	"smart-attendance/internal/platform/crypto"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/module"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
)

const (
	SessionCookieName = security.SessionCookieName
	CSRFCookieName    = "sa_csrf_token"
)

type MenuProvider func(ctx context.Context, companyID string) []module.MenuEntry

type Handler struct {
	svc          *service.Service
	cookieSecure bool
	menuFn       MenuProvider
	loginLimiter *security.RateLimiter
}

func NewHandler(svc *service.Service, cookieSecure bool, menuFn MenuProvider) *Handler {
	return &Handler{
		svc:          svc,
		cookieSecure: cookieSecure,
		menuFn:       menuFn,
		loginLimiter: security.NewRateLimiter(60, 20),
	}
}

func (h *Handler) SetLoginRateLimiter(rl *security.RateLimiter) {
	if rl != nil {
		h.loginLimiter = rl
	}
}

func (h *Handler) RegisterPublic(r chi.Router) {
	r.Get("/auth/bootstrap-status", h.bootstrapStatus)
	r.Post("/auth/bootstrap", h.bootstrap)
	r.Get("/auth/csrf", h.csrf)
	r.Post("/auth/login", h.login)
}

func (h *Handler) RegisterProtected(r chi.Router) {
	r.Post("/auth/logout", h.logout)
	r.Get("/auth/me", h.me)
	r.Put("/auth/preferences", h.updatePreferences)
	r.Post("/auth/change-password", h.changePassword)
	r.Get("/auth/sessions", h.listSessions)
	r.Delete("/auth/sessions/{sessionId}", h.revokeSession)
	r.Post("/auth/sessions/revoke-others", h.revokeOtherSessions)
	r.Get("/auth/permissions", h.permissions)
	r.With(security.RequirePermission("auth:reset_password")).Post("/employees/{employeeId}/reset-password", h.resetEmployeePassword)
	r.With(security.RequirePermission("employees:read")).Get("/employees/{employeeId}/sessions", h.listEmployeeSessions)
	r.With(security.RequirePermission("employees:write")).Delete("/employees/{employeeId}/sessions/{sessionId}", h.revokeEmployeeSession)
}

func (h *Handler) bootstrapStatus(w http.ResponseWriter, r *http.Request) {
	needs, err := h.svc.NeedsBootstrap(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "BOOTSTRAP_CHECK_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]bool{"needsBootstrap": needs})
}

type bootstrapReq struct {
	FullName string `json:"fullName"`
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (h *Handler) bootstrap(w http.ResponseWriter, r *http.Request) {
	var req bootstrapReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	res, err := h.svc.BootstrapSuperAdmin(r.Context(), req.FullName, req.Email, req.Password, r.UserAgent(), r.RemoteAddr)
	if err != nil {
		if errors.Is(err, domain.ErrAlreadyBootstrapped) {
			httpx.WriteError(w, http.StatusConflict, "ALREADY_BOOTSTRAPPED", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusBadRequest, "BOOTSTRAP_FAILED", err.Error())
		return
	}
	h.setSessionCookie(w, r, res.RawSessionToken, 12*time.Hour)
	csrfTok := h.setCSRFCookie(w, r)
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"csrfToken": csrfTok,
		"user":      res.Principal,
	})
}

func (h *Handler) csrf(w http.ResponseWriter, r *http.Request) {
	tok := h.setCSRFCookie(w, r)
	if tok == "" {
		httpx.WriteError(w, http.StatusInternalServerError, "CSRF_FAILED", "failed to generate csrf token")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"csrfToken": tok})
}

type loginReq struct {
	CompanyCode string `json:"companyCode"`
	Identifier  string `json:"identifier"`
	Username    string `json:"username"`
	Email       string `json:"email"`
	Password    string `json:"password"`
}

func (h *Handler) login(w http.ResponseWriter, r *http.Request) {
	var req loginReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	loginID := req.Identifier
	if loginID == "" {
		loginID = req.Username
	}
	if loginID == "" {
		loginID = req.Email
	}
	clientIP := security.ClientIP(r)
	if h.loginLimiter != nil {
		if !h.loginLimiter.AllowAll(
			"ip:"+clientIP,
			"company:"+req.CompanyCode,
			"ident:"+req.CompanyCode+"|"+loginID,
			"ipident:"+clientIP+"|"+req.CompanyCode+"|"+loginID,
		) {
			httpx.WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "too many login attempts, please retry shortly")
			return
		}
	}
	res, err := h.svc.Login(r.Context(), req.CompanyCode, loginID, req.Password, r.UserAgent(), clientIP)
	if err != nil {
		if errors.Is(err, domain.ErrAccountLocked) {
			httpx.WriteError(w, http.StatusTooManyRequests, "ACCOUNT_LOCKED", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusUnauthorized, "INVALID_CREDENTIALS", "invalid company code, identifier, or password")
		return
	}
	h.setSessionCookie(w, r, res.RawSessionToken, 12*time.Hour)
	csrfTok := h.setCSRFCookie(w, r)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"csrfToken": csrfTok,
		"user":      res.Principal,
	})
}

func (h *Handler) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(SessionCookieName); err == nil {
		_ = h.svc.Logout(r.Context(), c.Value)
	}
	h.setSessionCookie(w, r, "", -1)
	security.WriteCSRFCookie(w, r, h.cookieSecure, CSRFCookieName, "", -1)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) me(w http.ResponseWriter, r *http.Request) {
	p, ok := security.PrincipalFromContext(r.Context())
	if !ok {
		httpx.WriteError(w, http.StatusUnauthorized, "UNAUTHORIZED", "authentication required")
		return
	}
	activeCompanyID := p.CompanyID
	if scoped, ok := tenant.CompanyID(r.Context()); ok {
		activeCompanyID = scoped
	}
	allowedMenu := make([]module.MenuEntry, 0)
	for _, entry := range h.menuFn(r.Context(), activeCompanyID) {
		if entry.Permission == "" || security.HasPermission(p, entry.Permission) {
			allowedMenu = append(allowedMenu, entry)
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"user": p,
		"menu": allowedMenu,
	})
}

type updatePreferencesReq struct {
	ThemePreference string `json:"themePreference"`
}

func (h *Handler) updatePreferences(w http.ResponseWriter, r *http.Request) {
	p, ok := security.PrincipalFromContext(r.Context())
	if !ok {
		httpx.WriteError(w, http.StatusUnauthorized, "UNAUTHORIZED", "authentication required")
		return
	}
	var req updatePreferencesReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	saved, err := h.svc.UpdateThemePreference(r.Context(), p.UserID, req.ThemePreference)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "PREFERENCES_UPDATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"themePreference": saved})
}

type changePasswordReq struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

func (h *Handler) changePassword(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req changePasswordReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	if err := h.svc.ChangePassword(r.Context(), p.UserID, req.CurrentPassword, req.NewPassword); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "PASSWORD_CHANGE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "mustChangePassword": false})
}

func (h *Handler) listSessions(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	items, err := h.svc.ListSessions(r.Context(), p.UserID, p.SessionID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "SESSIONS_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) revokeSession(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	sessionID := chi.URLParam(r, "sessionId")
	if err := h.svc.RevokeSession(r.Context(), p.UserID, sessionID); err != nil {
		httpx.WriteError(w, http.StatusNotFound, "SESSION_NOT_FOUND", err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) revokeOtherSessions(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	count, err := h.svc.RevokeOtherSessions(r.Context(), p.UserID, p.SessionID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "REVOKE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"revokedCount": count})
}

func (h *Handler) permissions(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"allPermissions":  h.svc.PermissionsCatalog(),
		"rolePermissions": p.Permissions,
		"role":            p.Role,
	})
}

func (h *Handler) resetEmployeePassword(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	targetUserID := chi.URLParam(r, "employeeId")
	tempPwd, err := h.svc.ResetPasswordByHR(r.Context(), targetUserID, p)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "RESET_PASSWORD_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"userId":            targetUserID,
		"employeeId":        targetUserID,
		"temporaryPassword": tempPwd,
	})
}

func (h *Handler) listEmployeeSessions(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	if p.Role != security.RoleSuperAdmin && p.Role != security.RoleCompanyAdmin && p.Role != security.RoleHR {
		httpx.WriteError(w, http.StatusForbidden, "FORBIDDEN", "HR or Admin role required")
		return
	}
	targetUserID := chi.URLParam(r, "employeeId")
	items, err := h.svc.ListSessionsAsHR(r.Context(), targetUserID, p)
	if err != nil {
		if errors.Is(err, domain.ErrCrossCompanyDenied) {
			httpx.WriteError(w, http.StatusForbidden, "FORBIDDEN", "cross-company access denied")
			return
		}
		httpx.WriteError(w, http.StatusNotFound, "EMPLOYEE_NOT_FOUND", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"devices": items})
}

func (h *Handler) revokeEmployeeSession(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	if p.Role != security.RoleSuperAdmin && p.Role != security.RoleCompanyAdmin && p.Role != security.RoleHR {
		httpx.WriteError(w, http.StatusForbidden, "FORBIDDEN", "HR or Admin role required")
		return
	}
	targetUserID := chi.URLParam(r, "employeeId")
	sessionID := chi.URLParam(r, "sessionId")
	if err := h.svc.RevokeSessionAsHR(r.Context(), targetUserID, sessionID, p); err != nil {
		httpx.WriteError(w, http.StatusNotFound, "SESSION_NOT_FOUND", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"revoked": true, "sessionId": sessionID})
}

func (h *Handler) setCSRFCookie(w http.ResponseWriter, r *http.Request) string {
	tok, err := crypto.RandomTokenHex(24)
	if err != nil {
		return ""
	}
	security.WriteCSRFCookie(w, r, h.cookieSecure, CSRFCookieName, tok, time.Hour)
	return tok
}

func (h *Handler) setSessionCookie(w http.ResponseWriter, r *http.Request, value string, ttl time.Duration) {
	security.WriteSessionCookie(w, r, h.cookieSecure, value, ttl)
}
