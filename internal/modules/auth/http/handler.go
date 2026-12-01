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
	RefreshCookieName = "sa_refresh_token"
	CSRFCookieName    = "sa_csrf_token"
)

type MenuProvider func(ctx context.Context, companyID string) []module.MenuEntry

type Handler struct {
	svc          *service.Service
	cookieSecure bool
	menuFn       MenuProvider
}

func NewHandler(svc *service.Service, cookieSecure bool, menuFn MenuProvider) *Handler {
	return &Handler{svc: svc, cookieSecure: cookieSecure, menuFn: menuFn}
}

func (h *Handler) RegisterPublic(r chi.Router) {
	r.Get("/auth/bootstrap-status", h.bootstrapStatus)
	r.Post("/auth/bootstrap", h.bootstrap)
	r.Get("/auth/csrf", h.csrf)
	r.Post("/auth/login", h.login)
	r.Post("/auth/refresh", h.refresh)
}

func (h *Handler) RegisterProtected(r chi.Router) {
	r.Post("/auth/logout", h.logout)
	r.Get("/auth/me", h.me)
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
	res, err := h.svc.BootstrapSuperAdmin(r.Context(), req.FullName, req.Email, req.Password)
	if err != nil {
		if errors.Is(err, domain.ErrAlreadyBootstrapped) {
			httpx.WriteError(w, http.StatusConflict, "ALREADY_BOOTSTRAPPED", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusBadRequest, "BOOTSTRAP_FAILED", err.Error())
		return
	}
	h.setRefreshCookie(w, res.RefreshToken, 7*24*time.Hour)
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"accessToken": res.AccessToken,
		"user":        res.Principal,
	})
}

func (h *Handler) csrf(w http.ResponseWriter, _ *http.Request) {
	tok, err := crypto.RandomTokenHex(24)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "CSRF_FAILED", "failed to generate csrf token")
		return
	}
	sameSite := http.SameSiteLaxMode
	if h.cookieSecure {
		sameSite = http.SameSiteNoneMode
	}
	http.SetCookie(w, &http.Cookie{
		Name:     CSRFCookieName,
		Value:    tok,
		Path:     "/",
		HttpOnly: false,
		Secure:   h.cookieSecure,
		SameSite: sameSite,
		MaxAge:   3600,
	})
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"csrfToken": tok})
}

type loginReq struct {
	Identifier string `json:"identifier"`
	Username   string `json:"username"`
	Email      string `json:"email"`
	Password   string `json:"password"`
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
	res, err := h.svc.Login(r.Context(), loginID, req.Password)
	if err != nil {
		httpx.WriteError(w, http.StatusUnauthorized, "INVALID_CREDENTIALS", "invalid email or password")
		return
	}
	h.setRefreshCookie(w, res.RefreshToken, 7*24*time.Hour)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"accessToken": res.AccessToken,
		"user":        res.Principal,
	})
}

func (h *Handler) refresh(w http.ResponseWriter, r *http.Request) {
	c, err := r.Cookie(RefreshCookieName)
	if err != nil || c.Value == "" {
		httpx.WriteError(w, http.StatusUnauthorized, "NO_REFRESH_TOKEN", "missing refresh cookie")
		return
	}
	res, err := h.svc.RotateRefresh(r.Context(), c.Value)
	if err != nil {
		h.setRefreshCookie(w, "", -1)
		httpx.WriteError(w, http.StatusUnauthorized, "REFRESH_INVALID", err.Error())
		return
	}
	h.setRefreshCookie(w, res.RefreshToken, 7*24*time.Hour)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"accessToken": res.AccessToken,
		"user":        res.Principal,
	})
}

func (h *Handler) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(RefreshCookieName); err == nil {
		_ = h.svc.Logout(r.Context(), c.Value)
	}
	h.setRefreshCookie(w, "", -1)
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

func (h *Handler) setRefreshCookie(w http.ResponseWriter, value string, ttl time.Duration) {
	sameSite := http.SameSiteLaxMode
	if h.cookieSecure {
		sameSite = http.SameSiteNoneMode
	}
	maxAge := int(ttl.Seconds())
	if ttl < 0 {
		maxAge = -1
	}
	http.SetCookie(w, &http.Cookie{
		Name:     RefreshCookieName,
		Value:    value,
		Path:     "/api/v1/auth",
		HttpOnly: true,
		Secure:   h.cookieSecure,
		SameSite: sameSite,
		MaxAge:   maxAge,
	})
}
