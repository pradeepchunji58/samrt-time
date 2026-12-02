package http

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/modules/scheduling/domain"
	"smart-attendance/internal/modules/scheduling/service"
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
	r.With(security.RequirePermission("scheduling:read")).Get("/scheduling/policy", h.getPolicy)
	r.With(security.RequirePermission("scheduling:write")).Put("/scheduling/policy", h.updatePolicy)
	r.With(security.RequirePermission("scheduling:read")).Get("/scheduling/shifts", h.listShifts)
	r.With(security.RequirePermission("scheduling:write")).Post("/scheduling/shifts", h.createShift)
	r.With(security.RequirePermission("scheduling:read")).Get("/scheduling/assignments", h.listAssignments)
	r.With(security.RequirePermission("scheduling:write")).Post("/scheduling/assignments", h.assignShift)
	r.With(security.RequirePermission("scheduling:write")).Post("/scheduling/publish", h.publishRoster)
	r.With(security.RequirePermission("scheduling:read")).Get("/scheduling/holidays", h.listHolidays)
	r.With(security.RequirePermission("scheduling:write")).Post("/scheduling/holidays", h.createHoliday)
	r.With(security.RequirePermission("scheduling:read")).Get("/scheduling/ramadan", h.listRamadan)
	r.With(security.RequirePermission("scheduling:write")).Post("/scheduling/ramadan", h.createRamadan)
	r.With(security.RequirePermission("scheduling:read")).Get("/scheduling/swaps", h.listSwaps)
	r.With(security.RequirePermission("scheduling:read")).Post("/scheduling/swaps", h.requestSwap)
	r.With(security.RequirePermission("scheduling:write")).Post("/scheduling/swaps/{id}/review", h.reviewSwap)
	r.With(security.RequirePermission("scheduling:read")).Get("/scheduling/resolve", h.resolve)
}

func (h *Handler) getPolicy(w http.ResponseWriter, r *http.Request) {
	p, err := h.svc.GetPolicy(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "POLICY_READ_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, p)
}

func (h *Handler) updatePolicy(w http.ResponseWriter, r *http.Request) {
	var req domain.SchedulingPolicy
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	p, err := h.svc.UpdatePolicy(r.Context(), req)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "POLICY_UPDATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, p)
}

func (h *Handler) listShifts(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListShifts(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "SHIFTS_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) createShift(w http.ResponseWriter, r *http.Request) {
	var req domain.ShiftTemplate
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	s, err := h.svc.CreateShift(r.Context(), req)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "SHIFT_CREATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, s)
}

func (h *Handler) listAssignments(w http.ResponseWriter, r *http.Request) {
	empID := r.URL.Query().Get("employeeId")
	items, err := h.svc.ListAssignments(r.Context(), empID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "ASSIGNMENTS_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) assignShift(w http.ResponseWriter, r *http.Request) {
	var req service.BulkAssignInput
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	items, warnings, err := h.svc.AssignShift(r.Context(), req)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "ASSIGN_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"items": items, "warnings": warnings})
}

type publishReq struct {
	FromDate string `json:"fromDate"`
	ToDate   string `json:"toDate"`
}

func (h *Handler) publishRoster(w http.ResponseWriter, r *http.Request) {
	var req publishReq
	_ = httpx.DecodeJSON(r, &req)
	count, err := h.svc.PublishRoster(r.Context(), req.FromDate, req.ToDate)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "PUBLISH_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"publishedCount": count})
}

func (h *Handler) listHolidays(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListHolidays(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "HOLIDAYS_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) createHoliday(w http.ResponseWriter, r *http.Request) {
	var req domain.HolidayEntry
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	item, err := h.svc.CreateHoliday(r.Context(), req)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "HOLIDAY_CREATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, item)
}

func (h *Handler) listRamadan(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListRamadanSchedules(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "RAMADAN_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) createRamadan(w http.ResponseWriter, r *http.Request) {
	var req domain.RamadanSchedule
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	item, err := h.svc.CreateRamadanSchedule(r.Context(), req)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "RAMADAN_CREATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, item)
}

func (h *Handler) listSwaps(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListSwaps(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "SWAPS_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) requestSwap(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req domain.ShiftSwapRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	if req.RequesterUserID == "" || p.Role == security.RoleEmployee {
		req.RequesterUserID = p.UserID
	}
	item, err := h.svc.RequestSwap(r.Context(), req)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "SWAP_CREATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, item)
}

type swapReviewReq struct {
	Approve bool `json:"approve"`
}

func (h *Handler) reviewSwap(w http.ResponseWriter, r *http.Request) {
	var req swapReviewReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	item, err := h.svc.ReviewSwap(r.Context(), chi.URLParam(r, "id"), req.Approve)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "SWAP_REVIEW_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, item)
}

func (h *Handler) resolve(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	empID := r.URL.Query().Get("employeeId")
	if empID == "" || p.Role == security.RoleEmployee {
		empID = p.UserID
	}
	dateStr := r.URL.Query().Get("date")
	if dateStr == "" {
		dateStr = time.Now().UTC().Format("2006-01-02")
	}
	res, err := h.svc.ResolveForEmployee(r.Context(), empID, r.URL.Query().Get("workSiteId"), dateStr)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "RESOLVE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, res)
}
