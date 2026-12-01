package http

import (
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	authHttp "smart-attendance/internal/modules/auth/http"
	"smart-attendance/internal/modules/setup/domain"
	"smart-attendance/internal/modules/setup/service"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/security"
)

type Handler struct {
	svc          *service.Service
	cookieSecure bool
}

func NewHandler(svc *service.Service, cookieSecure bool) *Handler {
	return &Handler{svc: svc, cookieSecure: cookieSecure}
}

func (h *Handler) RegisterPublic(r chi.Router) {
	r.Get("/setup/status", h.status)
	r.Post("/setup/verify-token", h.verifyToken)
	r.Get("/setup/draft", h.getFirstRunDraft)
	r.Put("/setup/draft", h.saveFirstRunDraft)
	r.Post("/setup/test-db", h.testDatabase)
	r.Post("/setup/test-email", h.testEmail)
	r.Post("/setup/apply", h.applyFirstRun)
}

func (h *Handler) RegisterProtected(r chi.Router) {
	r.With(security.RequirePermission("*")).Get("/onboarding/draft", h.getCompanyDraft)
	r.With(security.RequirePermission("*")).Put("/onboarding/draft", h.saveCompanyDraft)
	r.With(security.RequirePermission("*")).Post("/onboarding/test-email", h.testEmailProtected)
	r.With(security.RequirePermission("*")).Post("/onboarding/apply", h.applyCompany)
}

func (h *Handler) status(w http.ResponseWriter, r *http.Request) {
	st, err := h.svc.Status(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "SETUP_STATUS_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, st)
}

type tokenReq struct {
	SetupToken string `json:"setupToken"`
}

func (h *Handler) verifyToken(w http.ResponseWriter, r *http.Request) {
	tok := r.Header.Get("X-Setup-Token")
	if tok == "" {
		var req tokenReq
		_ = httpx.DecodeJSON(r, &req)
		tok = req.SetupToken
	}
	if err := h.svc.VerifyToken(r.Context(), tok); err != nil {
		h.writeSetupErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]bool{"valid": true})
}

func (h *Handler) getFirstRunDraft(w http.ResponseWriter, r *http.Request) {
	if err := h.svc.VerifyToken(r.Context(), r.Header.Get("X-Setup-Token")); err != nil {
		h.writeSetupErr(w, err)
		return
	}
	draft, err := h.svc.GetDraft(r.Context(), "first-run")
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "DRAFT_READ_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, draft)
}

func (h *Handler) saveFirstRunDraft(w http.ResponseWriter, r *http.Request) {
	if err := h.svc.VerifyToken(r.Context(), r.Header.Get("X-Setup-Token")); err != nil {
		h.writeSetupErr(w, err)
		return
	}
	var payload domain.WizardDraftPayload
	if err := httpx.DecodeJSON(r, &payload); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	saved, err := h.svc.SaveDraft(r.Context(), "first-run", payload)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "DRAFT_SAVE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, saved)
}

func (h *Handler) testDatabase(w http.ResponseWriter, r *http.Request) {
	if err := h.svc.VerifyToken(r.Context(), r.Header.Get("X-Setup-Token")); err != nil {
		h.writeSetupErr(w, err)
		return
	}
	var req domain.DatabaseStep
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, h.svc.TestDatabaseStep(r.Context(), req))
}

func (h *Handler) testEmail(w http.ResponseWriter, r *http.Request) {
	if err := h.svc.VerifyToken(r.Context(), r.Header.Get("X-Setup-Token")); err != nil {
		h.writeSetupErr(w, err)
		return
	}
	var req domain.EmailDraft
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, h.svc.TestEmail(r.Context(), req))
}

func (h *Handler) applyFirstRun(w http.ResponseWriter, r *http.Request) {
	tok := r.Header.Get("X-Setup-Token")
	var payload domain.WizardDraftPayload
	if err := httpx.DecodeJSON(r, &payload); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	res, err := h.svc.ApplyFirstRun(r.Context(), tok, payload)
	if err != nil {
		h.writeSetupErr(w, err)
		return
	}
	if res.AdminSession != nil {
		sameSite := http.SameSiteLaxMode
		if h.cookieSecure {
			sameSite = http.SameSiteNoneMode
		}
		http.SetCookie(w, &http.Cookie{
			Name:     authHttp.RefreshCookieName,
			Value:    res.AdminSession.RefreshToken,
			Path:     "/api/v1/auth",
			HttpOnly: true,
			Secure:   h.cookieSecure,
			SameSite: sameSite,
			MaxAge:   int((7 * 24 * time.Hour).Seconds()),
		})
		httpx.WriteJSON(w, http.StatusCreated, map[string]any{
			"company":     res.Company,
			"accessToken": res.AdminSession.AccessToken,
			"user":        res.AdminSession.Principal,
		})
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, res)
}

func (h *Handler) getCompanyDraft(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	draft, err := h.svc.GetDraft(r.Context(), "company:"+p.UserID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "DRAFT_READ_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, draft)
}

func (h *Handler) saveCompanyDraft(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var payload domain.WizardDraftPayload
	if err := httpx.DecodeJSON(r, &payload); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	saved, err := h.svc.SaveDraft(r.Context(), "company:"+p.UserID, payload)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "DRAFT_SAVE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, saved)
}

func (h *Handler) testEmailProtected(w http.ResponseWriter, r *http.Request) {
	var req domain.EmailDraft
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, h.svc.TestEmail(r.Context(), req))
}

func (h *Handler) applyCompany(w http.ResponseWriter, r *http.Request) {
	var payload domain.WizardDraftPayload
	if err := httpx.DecodeJSON(r, &payload); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	res, err := h.svc.ApplyCompanyOnboarding(r.Context(), payload)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "ONBOARDING_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, res.Company)
}

func (h *Handler) writeSetupErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, domain.ErrSetupLocked):
		httpx.WriteError(w, http.StatusConflict, "SETUP_LOCKED", err.Error())
	case errors.Is(err, domain.ErrInvalidSetupTok):
		httpx.WriteError(w, http.StatusForbidden, "INVALID_SETUP_TOKEN", err.Error())
	default:
		httpx.WriteError(w, http.StatusBadRequest, "SETUP_FAILED", err.Error())
	}
}
