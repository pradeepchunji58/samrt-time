package http

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/modules/monitoring/domain"
	"smart-attendance/internal/modules/monitoring/service"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
)

type Handler struct {
	svc *service.Service
}

func NewHandler(svc *service.Service) *Handler {
	return &Handler{svc: svc}
}

func (h *Handler) Register(r chi.Router) {
	r.With(security.RequirePermission("monitoring:read")).Get("/monitoring/snapshot", h.snapshot)
	r.With(security.RequirePermission("monitoring:read")).Get("/monitoring/stream", h.stream)
	r.With(security.RequirePermission("monitoring:heartbeat")).Post("/monitoring/heartbeat", h.heartbeat)
	r.With(security.RequirePermission("monitoring:write")).Post("/monitoring/rebuild", h.rebuild)
	r.With(security.RequirePermission("monitoring:read")).Get("/monitoring/roll-call", h.rollCall)
	r.With(security.RequirePermission("monitoring:purge")).Post("/monitoring/purge-locations", h.purgeLocations)
}

func (h *Handler) snapshot(w http.ResponseWriter, r *http.Request) {
	snap, err := h.svc.Snapshot(r.Context(), r.URL.Query().Get("workSiteId"), r.URL.Query().Get("bucket"))
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "SNAPSHOT_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, snap)
}

func (h *Handler) stream(w http.ResponseWriter, r *http.Request) {
	cid, err := tenant.RequireCompanyID(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusForbidden, "TENANT_REQUIRED", err.Error())
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		httpx.WriteError(w, http.StatusInternalServerError, "SSE_UNSUPPORTED", "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	ch, cancel := h.svc.Subscribe(cid)
	defer cancel()

	if snap, err := h.svc.Snapshot(r.Context(), "", ""); err == nil {
		b, _ := json.Marshal(snap.Counts)
		_, _ = fmt.Fprintf(w, "event: snapshot\ndata: %s\n\n", b)
		flusher.Flush()
	}

	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case ev, open := <-ch:
			if !open {
				return
			}
			b, _ := json.Marshal(ev)
			_, _ = fmt.Fprintf(w, "event: update\ndata: %s\n\n", b)
			flusher.Flush()
		case <-ticker.C:
			_, _ = fmt.Fprintf(w, ": keepalive\n\n")
			flusher.Flush()
		}
	}
}

type heartbeatReq struct {
	WorkSiteID      string  `json:"workSiteId"`
	OnShift         bool    `json:"onShift"`
	ConsentAccepted bool    `json:"consentAccepted"`
	Latitude        float64 `json:"latitude"`
	Longitude       float64 `json:"longitude"`
	AccuracyMeters  float64 `json:"accuracyMeters"`
	InsideZone      bool    `json:"insideZone"`
}

func (h *Handler) heartbeat(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req heartbeatReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	sample, err := h.svc.RecordHeartbeat(r.Context(), domain.LocationHeartbeatInput{
		EmployeeID:      p.UserID,
		EmployeeName:    p.FullName,
		WorkSiteID:      req.WorkSiteID,
		OnShift:         req.OnShift,
		ConsentAccepted: req.ConsentAccepted,
		Latitude:        req.Latitude,
		Longitude:       req.Longitude,
		AccuracyMeters:  req.AccuracyMeters,
		InsideZone:      req.InsideZone,
	})
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "HEARTBEAT_REJECTED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, sample)
}

func (h *Handler) rebuild(w http.ResponseWriter, r *http.Request) {
	snap, err := h.svc.RebuildFromEvents(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "REBUILD_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, snap)
}

func (h *Handler) rollCall(w http.ResponseWriter, r *http.Request) {
	csvBytes, items, err := h.svc.EmergencyRollCallCSV(r.Context(), r.URL.Query().Get("workSiteId"))
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "ROLLCALL_FAILED", err.Error())
		return
	}
	if r.URL.Query().Get("format") == "csv" {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="emergency-roll-call.csv"`)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(csvBytes)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items, "count": len(items)})
}

type purgeReq struct {
	RetentionDays int `json:"retentionDays"`
}

func (h *Handler) purgeLocations(w http.ResponseWriter, r *http.Request) {
	var req purgeReq
	_ = httpx.DecodeJSON(r, &req)
	deleted, err := h.svc.PurgeOldLocations(r.Context(), req.RetentionDays)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "PURGE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"purgedCount": deleted})
}
