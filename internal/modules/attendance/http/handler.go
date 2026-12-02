package http

import (
	"net/http"
	"time"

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

	r.With(security.RequirePermission("attendance:checkin")).Post("/attendance/punches", h.recordPunch)
	r.With(security.RequirePermission("attendance:read")).Get("/attendance/daily", h.listDaily)
	r.With(security.RequirePermission("attendance:review")).Post("/attendance/daily/recalculate", h.recalculateDay)
	r.With(security.RequirePermission("attendance:read")).Get("/attendance/reminders", h.reminders)
	r.With(security.RequirePermission("attendance:review")).Post("/attendance/auto-close", h.autoClose)
	r.With(security.RequirePermission("attendance:read")).Get("/attendance/month-locks", h.listMonthLocks)
	r.With(security.RequirePermission("attendance:lock")).Post("/attendance/month-locks", h.setMonthLock)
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
	WorkSiteID     string                 `json:"workSiteId"`
	ZoneID         string                 `json:"zoneId"`
	Mode           domain.PunchMode       `json:"mode"`
	Source         domain.PunchSourceType `json:"source"`
	Latitude       *float64               `json:"latitude"`
	Longitude      *float64               `json:"longitude"`
	AccuracyMeters float64                `json:"accuracyMeters"`
	DeviceID       string                 `json:"deviceId"`
	DeviceTimeUTC  *time.Time             `json:"deviceTimeUtc"`
	PhotoBase64    string                 `json:"photoBase64"`
	RemoteNote     string                 `json:"remoteNote"`
	IdempotencyKey string                 `json:"idempotencyKey"`
}

func (h *Handler) checkIn(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req checkInReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	rec, err := h.svc.CheckIn(r.Context(), service.CheckInInput{
		EmployeeID:     p.UserID,
		EmployeeName:   p.FullName,
		WorkSiteID:     req.WorkSiteID,
		ZoneID:         req.ZoneID,
		Mode:           req.Mode,
		Source:         req.Source,
		Latitude:       req.Latitude,
		Longitude:      req.Longitude,
		AccuracyMeters: req.AccuracyMeters,
		DeviceID:       req.DeviceID,
		DeviceTimeUTC:  req.DeviceTimeUTC,
		PhotoBase64:    req.PhotoBase64,
		RemoteNote:     req.RemoteNote,
		IdempotencyKey: req.IdempotencyKey,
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

type punchReq struct {
	WorkSiteID     string                 `json:"workSiteId"`
	Action         domain.PunchAction     `json:"action"`
	Source         domain.PunchSourceType `json:"source"`
	Latitude       *float64               `json:"latitude"`
	Longitude      *float64               `json:"longitude"`
	AccuracyMeters float64                `json:"accuracyMeters"`
	DeviceID       string                 `json:"deviceId"`
	DeviceTimeUTC  *time.Time             `json:"deviceTimeUtc"`
	Note           string                 `json:"note"`
	IdempotencyKey string                 `json:"idempotencyKey"`
}

func (h *Handler) recordPunch(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req punchReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	ev, dedup, sum, err := h.svc.RecordPunch(r.Context(), service.RecordPunchInput{
		EmployeeID:     p.UserID,
		EmployeeName:   p.FullName,
		WorkSiteID:     req.WorkSiteID,
		Action:         req.Action,
		Source:         req.Source,
		Latitude:       req.Latitude,
		Longitude:      req.Longitude,
		AccuracyMeters: req.AccuracyMeters,
		DeviceID:       req.DeviceID,
		DeviceTimeUTC:  req.DeviceTimeUTC,
		Note:           req.Note,
		IdempotencyKey: req.IdempotencyKey,
	})
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "PUNCH_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"event": ev, "deduplicated": dedup, "dailySummary": sum})
}

func (h *Handler) listDaily(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	empID := r.URL.Query().Get("employeeId")
	if p.Role == security.RoleEmployee {
		empID = p.UserID
	}
	items, err := h.svc.ListDailySummaries(r.Context(), empID, r.URL.Query().Get("month"))
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "DAILY_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

type recalcReq struct {
	EmployeeID   string `json:"employeeId"`
	EmployeeName string `json:"employeeName"`
	WorkSiteID   string `json:"workSiteId"`
	Date         string `json:"date"`
	Timezone     string `json:"timezone"`
	Reason       string `json:"reason"`
}

func (h *Handler) recalculateDay(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req recalcReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	sum, err := h.svc.RecalculateDay(r.Context(), req.EmployeeID, req.EmployeeName, req.Date, req.WorkSiteID, req.Timezone, req.Reason, p.UserID)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "RECALCULATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, sum)
}

func (h *Handler) reminders(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.MissedPunchReminders(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "REMINDERS_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

type autoCloseReq struct {
	CutoffHours int `json:"cutoffHours"`
}

func (h *Handler) autoClose(w http.ResponseWriter, r *http.Request) {
	var req autoCloseReq
	_ = httpx.DecodeJSON(r, &req)
	count, err := h.svc.AutoCloseMissedPunches(r.Context(), req.CutoffHours)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "AUTOCLOSE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"autoClosedCount": count})
}

func (h *Handler) listMonthLocks(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListMonthLocks(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "MONTH_LOCKS_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

type monthLockReq struct {
	YearMonth string `json:"yearMonth"`
	Locked    bool   `json:"locked"`
}

func (h *Handler) setMonthLock(w http.ResponseWriter, r *http.Request) {
	var req monthLockReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	lock, err := h.svc.SetMonthLock(r.Context(), req.YearMonth, req.Locked)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "MONTH_LOCK_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, lock)
}
