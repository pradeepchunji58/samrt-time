package http

import (
	"encoding/base64"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	empSvc "smart-attendance/internal/modules/employees/service"
	"smart-attendance/internal/modules/photos/domain"
	"smart-attendance/internal/modules/photos/service"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
)

type Handler struct {
	svc *service.Service
	emp *empSvc.Service
}

func NewHandler(svc *service.Service, emp *empSvc.Service) *Handler {
	return &Handler{svc: svc, emp: emp}
}

func (h *Handler) Register(r chi.Router) {
	r.With(security.RequirePermission("attendance:read")).Post("/employees/me/photo", h.uploadOwnPhoto)
	r.With(security.RequirePermission("employees:write")).Post("/employees/{userId}/photo", h.uploadOrReprocessForEmployee)
	r.With(security.RequirePermission("employees:write")).Post("/employees/{userId}/photo/approve", h.approvePhoto)
	r.With(security.RequirePermission("attendance:read")).Get("/employees/photos/{fileId}", h.getProcessedPhoto)
}

type uploadPhotoReq struct {
	FileName        string                  `json:"fileName"`
	MimeType        string                  `json:"mimeType"`
	DataBase64      string                  `json:"dataBase64"`
	ConsentAccepted bool                    `json:"consentAccepted"`
	Adjustments     domain.PhotoAdjustments `json:"adjustments"`
	Commit          bool                    `json:"commit"`
}

func decodePhotoB64(raw string) ([]byte, error) {
	b64 := strings.TrimSpace(raw)
	if idx := strings.Index(b64, ";base64,"); idx != -1 && strings.HasPrefix(b64, "data:") {
		b64 = b64[idx+len(";base64,"):]
	}
	return base64.StdEncoding.DecodeString(b64)
}

func (h *Handler) uploadOwnPhoto(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	h.handleProcess(w, r, p.UserID)
}

func (h *Handler) uploadOrReprocessForEmployee(w http.ResponseWriter, r *http.Request) {
	targetUserID := chi.URLParam(r, "userId")
	h.handleProcess(w, r, targetUserID)
}

func (h *Handler) handleProcess(w http.ResponseWriter, r *http.Request, targetUserID string) {
	var req uploadPhotoReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	rawBytes, err := decodePhotoB64(req.DataBase64)
	if err != nil || len(rawBytes) == 0 {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_IMAGE", "valid image base64 is required")
		return
	}
	res, err := h.svc.ProcessUpload(r.Context(), service.ProcessUploadInput{
		UserID:          targetUserID,
		FileName:        req.FileName,
		MimeType:        req.MimeType,
		RawBytes:        rawBytes,
		Adjustments:     req.Adjustments,
		ConsentAccepted: req.ConsentAccepted,
		Commit:          req.Commit,
	})
	if err != nil {
		httpx.WriteJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"error":  err.Error(),
			"result": res,
		})
		return
	}
	if h.emp != nil {
		now := res.ProcessedAtUTC
		_, _ = h.emp.UpdateProfile(r.Context(), targetUserID, empSvc.UpdateProfileInput{
			OriginalPhotoFileID:       res.OriginalFileID,
			ProcessedPhotoFileID:      res.ProcessedFileID,
			PhotoStatus:               string(res.PhotoStatus),
			PhotoConsentAcceptedAtUTC: &now,
			PhotoConsentVersion:       "r6-no-recognition-v1",
		})
	}
	httpx.WriteJSON(w, http.StatusOK, res)
}

type approvePhotoReq struct {
	Approved bool `json:"approved"`
}

func (h *Handler) approvePhoto(w http.ResponseWriter, r *http.Request) {
	targetUserID := chi.URLParam(r, "userId")
	var req approvePhotoReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	status := string(domain.StatusApproved)
	if !req.Approved {
		status = string(domain.StatusNeedsReview)
	}
	if h.emp == nil {
		httpx.WriteError(w, http.StatusInternalServerError, "EMP_UNAVAILABLE", "employee service unavailable")
		return
	}
	dto, err := h.emp.UpdateProfile(r.Context(), targetUserID, empSvc.UpdateProfileInput{PhotoStatus: status})
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "PHOTO_APPROVE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, dto)
}

func (h *Handler) getProcessedPhoto(w http.ResponseWriter, r *http.Request) {
	cid, err := tenant.RequireCompanyID(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusUnauthorized, "TENANT_REQUIRED", err.Error())
		return
	}
	fileID := chi.URLParam(r, "fileId")
	buf, ct, _ := h.svc.OpenProcessedPhoto(r.Context(), cid, fileID)
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "private, max-age=300")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf)
}
