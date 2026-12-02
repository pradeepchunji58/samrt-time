package http

import (
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	authHttp "smart-attendance/internal/modules/auth/http"
	"smart-attendance/internal/modules/invitations/domain"
	"smart-attendance/internal/modules/invitations/service"
	"smart-attendance/internal/platform/crypto"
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
	r.Post("/activation/verify", h.verifyActivation)
}

func (h *Handler) RegisterOnboarding(r chi.Router) {
	r.Get("/onboarding-portal/form", h.getPortalForm)
	r.Put("/onboarding-portal/draft", h.savePortalDraft)
	r.Post("/onboarding-portal/submit", h.submitPortalForm)
	r.Post("/onboarding-portal/upload", h.uploadPortalFile)
}

func (h *Handler) RegisterProtected(r chi.Router) {
	r.With(security.RequirePermission("invitations:read")).Get("/invitations", h.listInvitations)
	r.With(security.RequirePermission("invitations:write")).Post("/invitations", h.createInvitation)
	r.With(security.RequirePermission("invitations:write")).Post("/invitations/import", h.importCSV)
	r.With(security.RequirePermission("invitations:write")).Post("/invitations/{id}/issue-activation", h.issueActivation)
	r.With(security.RequirePermission("invitations:write")).Post("/invitations/{id}/revoke", h.revokeInvitation)

	r.With(security.RequirePermission("onboarding:review")).Get("/onboarding-approvals", h.listApprovals)
	r.With(security.RequirePermission("onboarding:review")).Post("/onboarding-approvals/{id}/review", h.reviewOnboarding)
	r.With(security.RequirePermission("onboarding:review")).Get("/onboarding-files/{fileId}", h.getPrivateFile)
}

func (h *Handler) listInvitations(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListInvitations(r.Context(), r.URL.Query().Get("status"))
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "INVITATIONS_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) createInvitation(w http.ResponseWriter, r *http.Request) {
	var req service.CreateInvitationInput
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	inv, err := h.svc.CreateInvitation(r.Context(), req)
	if err != nil {
		if errors.Is(err, domain.ErrDuplicateInvitation) {
			httpx.WriteError(w, http.StatusConflict, "DUPLICATE_INVITATION", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusBadRequest, "INVITATION_CREATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, inv)
}

type importReq struct {
	CSV string `json:"csv"`
}

func (h *Handler) importCSV(w http.ResponseWriter, r *http.Request) {
	var req importReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	results, err := h.svc.ImportCSV(r.Context(), req.CSV)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "CSV_IMPORT_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"results": results})
}

type issueActReq struct {
	TTLHours int `json:"ttlHours"`
}

func (h *Handler) issueActivation(w http.ResponseWriter, r *http.Request) {
	var req issueActReq
	_ = httpx.DecodeJSON(r, &req)
	view, err := h.svc.IssueActivation(r.Context(), chi.URLParam(r, "id"), req.TTLHours)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "ACTIVATION_ISSUE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, view)
}

func (h *Handler) revokeInvitation(w http.ResponseWriter, r *http.Request) {
	inv, err := h.svc.RevokeInvitation(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "REVOKE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, inv)
}

func (h *Handler) verifyActivation(w http.ResponseWriter, r *http.Request) {
	var req service.VerifyActivationInput
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	res, err := h.svc.VerifyActivation(r.Context(), req, r.UserAgent(), r.RemoteAddr)
	if err != nil {
		if errors.Is(err, domain.ErrActivationLocked) {
			httpx.WriteError(w, http.StatusTooManyRequests, "ACTIVATION_LOCKED", "activation attempts exceeded; request a new code from HR")
			return
		}
		httpx.WriteError(w, http.StatusUnauthorized, "ACTIVATION_FAILED", "activation details could not be verified")
		return
	}
	security.WriteSessionCookie(w, r, h.cookieSecure, res.RawOnboardingToken, 4*time.Hour)
	csrfTok, _ := crypto.RandomTokenHex(24)
	if csrfTok != "" {
		security.WriteCSRFCookie(w, r, h.cookieSecure, authHttp.CSRFCookieName, csrfTok, time.Hour)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"invitation":    res.Invitation,
		"companyConfig": res.CompanyConfig,
		"csrfToken":     csrfTok,
	})
}

func (h *Handler) getPortalForm(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	state, err := h.svc.GetOnboardingFormState(r.Context(), p.InvitationID)
	if err != nil {
		httpx.WriteError(w, http.StatusNotFound, "PORTAL_FORM_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, state)
}

func (h *Handler) savePortalDraft(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req domain.OnboardingSubmission
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	sub, inv, err := h.svc.SaveOnboardingDraft(r.Context(), p.InvitationID, req, false)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "DRAFT_SAVE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"submission": sub, "invitation": inv})
}

func (h *Handler) submitPortalForm(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req domain.OnboardingSubmission
	_ = httpx.DecodeJSON(r, &req)
	sub, inv, err := h.svc.SaveOnboardingDraft(r.Context(), p.InvitationID, req, true)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "SUBMIT_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"submission": sub, "invitation": inv})
}

type uploadReq struct {
	Kind        string `json:"kind"` // photo | idDocument
	FileName    string `json:"fileName"`
	ContentType string `json:"contentType"`
	DataBase64  string `json:"dataBase64"`
}

func (h *Handler) uploadPortalFile(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req uploadReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	raw := req.DataBase64
	if idx := strings.Index(raw, ","); idx >= 0 {
		raw = raw[idx+1:]
	}
	decoded, err := base64.StdEncoding.DecodeString(raw)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_BASE64", "invalid file encoding")
		return
	}
	meta, err := h.svc.UploadOnboardingFile(r.Context(), p.InvitationID, req.Kind, req.FileName, req.ContentType, decoded)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "UPLOAD_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, meta)
}

func (h *Handler) listApprovals(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListApprovalQueue(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "APPROVALS_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) reviewOnboarding(w http.ResponseWriter, r *http.Request) {
	var req service.ReviewDecisionInput
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	res, err := h.svc.ReviewOnboarding(r.Context(), chi.URLParam(r, "id"), req)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "REVIEW_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, res)
}

func (h *Handler) getPrivateFile(w http.ResponseWriter, r *http.Request) {
	rc, obj, err := h.svc.OpenPrivateFile(r.Context(), chi.URLParam(r, "fileId"))
	if err != nil {
		httpx.WriteError(w, http.StatusNotFound, "FILE_NOT_FOUND", err.Error())
		return
	}
	defer func() { _ = rc.Close() }()
	w.Header().Set("Content-Type", obj.ContentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, rc)
}
