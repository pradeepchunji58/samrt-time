package http

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/modules/worksites/domain"
	"smart-attendance/internal/modules/worksites/service"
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
	r.With(security.RequirePermission("worksites:read")).Get("/worksites", h.list)
	r.With(security.RequirePermission("worksites:write")).Post("/worksites", h.create)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.List(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

type createReq struct {
	Name                string                  `json:"name"`
	SiteType            domain.SiteType         `json:"siteType"`
	Timezone            string                  `json:"timezone"`
	Latitude            float64                 `json:"latitude"`
	Longitude           float64                 `json:"longitude"`
	RadiusMeters        int                     `json:"radiusMeters"`
	VerificationMode    domain.VerificationMode `json:"verificationMode"`
	WebPunchPolicy      domain.WebPunchPolicy   `json:"webPunchPolicy"`
	AllowedNetworkCIDRs []string                `json:"allowedNetworkCidrs"`
	ShiftStartLocal     string                  `json:"shiftStartLocal"`
	ShiftEndLocal       string                  `json:"shiftEndLocal"`
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var req createReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	ws, err := h.svc.Create(r.Context(), service.CreateInput{
		Name:                req.Name,
		SiteType:            req.SiteType,
		Timezone:            req.Timezone,
		Latitude:            req.Latitude,
		Longitude:           req.Longitude,
		RadiusMeters:        req.RadiusMeters,
		VerificationMode:    req.VerificationMode,
		WebPunchPolicy:      req.WebPunchPolicy,
		AllowedNetworkCIDRs: req.AllowedNetworkCIDRs,
		ShiftStartLocal:     req.ShiftStartLocal,
		ShiftEndLocal:       req.ShiftEndLocal,
	})
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "CREATE_WORKSITE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, ws)
}
