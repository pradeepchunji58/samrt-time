package http

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/modules/attendance/domain"
	"smart-attendance/internal/modules/attendance/service"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/security"
)

type Handler struct {
	svc *service.Service
}

func NewHandler(svc *service.Service) *Handler {
	return &Handler{svc: svc}
}

func (h *Handler) Register(r chi.Router) {
	r.With(security.RequirePermission("attendance:read")).Get("/attendance", h.list)
	r.With(security.RequirePermission("attendance:checkin")).Post("/attendance/check-in", h.checkIn)
	r.With(security.RequirePermission("attendance:checkin")).Post("/attendance/check-out", h.checkOut)
	r.With(security.RequirePermission("attendance:review")).Post("/attendance/{recordId}/review", h.review)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	filter := ""
	if p.Role == security.RoleEmployee {
		filter = p.UserID
	}
	items, err := h.svc.List(r.Context(), filter)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

type checkInReq struct {
	WorkSiteID string           `json:"workSiteId"`
	Mode       domain.PunchMode `json:"mode"`
	Latitude   *float64         `json:"latitude"`
	Longitude  *float64         `json:"longitude"`
	RemoteNote string           `json:"remoteNote"`
}

func (h *Handler) checkIn(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req checkInReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	rec, err := h.svc.CheckIn(r.Context(), service.CheckInInput{
		EmployeeID:   p.UserID,
		EmployeeName: p.FullName,
		WorkSiteID:   req.WorkSiteID,
		Mode:         req.Mode,
		Latitude:     req.Latitude,
		Longitude:    req.Longitude,
		RemoteNote:   req.RemoteNote,
	})
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "CHECKIN_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, rec)
}

func (h *Handler) checkOut(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	rec, err := h.svc.CheckOut(r.Context(), p.UserID)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "CHECKOUT_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, rec)
}

type reviewReq struct {
	Approve bool `json:"approve"`
}

func (h *Handler) review(w http.ResponseWriter, r *http.Request) {
	recordID := chi.URLParam(r, "recordId")
	var req reviewReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	rec, err := h.svc.Review(r.Context(), recordID, req.Approve)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "REVIEW_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, rec)
}
