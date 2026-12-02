package http

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/modules/geofence/domain"
	"smart-attendance/internal/modules/geofence/service"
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
	r.With(security.RequirePermission("geofence:read")).Get("/geofence/provider", h.providerConfig)
	r.With(security.RequirePermission("geofence:read")).Get("/geofence/zones", h.listZones)
	r.With(security.RequirePermission("geofence:write")).Post("/geofence/zones", h.createZone)
	r.With(security.RequirePermission("geofence:read")).Get("/geofence/assignments", h.listAssignments)
	r.With(security.RequirePermission("geofence:write")).Post("/geofence/assignments", h.assignZone)
	r.With(security.RequirePermission("geofence:read")).Post("/geofence/evaluate", h.evaluate)
}

func (h *Handler) providerConfig(w http.ResponseWriter, _ *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, h.svc.MapProviderConfig())
}

func (h *Handler) listZones(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListZones(r.Context(), r.URL.Query().Get("workSiteId"))
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "ZONES_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items, "mapProvider": h.svc.MapProviderConfig()})
}

func (h *Handler) createZone(w http.ResponseWriter, r *http.Request) {
	var req domain.GeofenceZone
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	z, err := h.svc.CreateZone(r.Context(), req)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "ZONE_CREATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, z)
}

func (h *Handler) listAssignments(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListAssignments(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "ASSIGNMENTS_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) assignZone(w http.ResponseWriter, r *http.Request) {
	var req domain.ZoneAssignment
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	item, err := h.svc.AssignZone(r.Context(), req)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "ZONE_ASSIGN_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, item)
}

type evaluateReq struct {
	ZoneID         string     `json:"zoneId"`
	WorkSiteID     string     `json:"workSiteId"`
	Lat            float64    `json:"lat"`
	Lng            float64    `json:"lng"`
	AccuracyMeters float64    `json:"accuracyMeters"`
	DeviceID       string     `json:"deviceId"`
	DeviceTimeUTC  *time.Time `json:"deviceTimeUtc"`
	IsMockLocation bool       `json:"isMockLocation"`
	OutsideReason  string     `json:"outsideReason"`
}

func (h *Handler) evaluate(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req evaluateReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	eval, err := h.svc.EvaluateCheck(r.Context(), req.ZoneID, p.UserID, req.WorkSiteID, domain.GeofenceCheckInput{
		Lat:            req.Lat,
		Lng:            req.Lng,
		AccuracyMeters: req.AccuracyMeters,
		DeviceID:       req.DeviceID,
		DeviceTimeUTC:  req.DeviceTimeUTC,
		ServerTimeUTC:  time.Now().UTC(),
		IsMockLocation: req.IsMockLocation,
		OutsideReason:  req.OutsideReason,
	})
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "EVALUATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, eval)
}
