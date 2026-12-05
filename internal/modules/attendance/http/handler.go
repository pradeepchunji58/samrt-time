package http

import (
	"errors"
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
	r.With(security.RequirePermission("attendance:read")).Get("/attendance/overview", h.overview)
	r.With(security.RequirePermission("attendance:checkin")).Post("/attendance/check-in", h.checkIn)
	r.With(security.RequirePermission("attendance:checkin")).Post("/attendance/check-out", h.checkOut)
	r.With(security.RequirePermission("attendance:review")).Post("/attendance/{recordId}/review", h.review)

	r.With(security.RequirePermission("attendance:checkin")).Post("/attendance/punches", h.recordPunch)
	r.With(security.RequirePermission("attendance:read")).Get("/attendance/daily", h.listDaily)
	r.With(security.RequirePermission("attendance:read")).Get("/attendance/daily/approvals", h.listDailyApprovals)
	r.With(security.RequirePermission("attendance:approve_stage1")).Post("/attendance/daily/approve-stage1", h.approveStage1)
	r.With(security.RequirePermission("attendance:approve_stage1")).Post("/attendance/daily/bulk-approve", h.bulkApproveStage1)
	r.With(security.RequirePermission("attendance:approve_stage2")).Post("/attendance/daily/approve-stage2", h.approveStage2)
	r.With(security.RequirePermission("attendance:approve_stage2")).Post("/attendance/daily/return", h.returnDay)
	r.With(security.RequirePermission("attendance:approve_stage1")).Post("/attendance/daily/reject", h.rejectDay)
	r.With(security.RequirePermission("attendance:approve_stage2")).Post("/attendance/daily/correct", h.correctLockedDay)
	r.With(security.RequirePermission("attendance:review")).Post("/attendance/daily/recalculate", h.recalculateDay)

	r.With(security.RequirePermission("attendance:read")).Get("/attendance/field-activities", h.listFieldActivities)
	r.With(security.RequirePermission("attendance:checkin")).Post("/attendance/field-activities", h.submitFieldActivity)
	r.With(security.RequirePermission("attendance:review")).Post("/attendance/field-activities/{id}/review", h.reviewFieldActivity)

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

func (h *Handler) overview(w http.ResponseWriter, r *http.Request) {
	projectID := r.URL.Query().Get("projectId")
	if projectID == "" {
		projectID = r.URL.Query().Get("workSiteId")
	}
	res, err := h.svc.BuildOverview(r.Context(), projectID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "OVERVIEW_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, res)
}

type checkInReq struct {
	WorkSiteID     string           `json:"workSiteId"`
	ZoneID         string           `json:"zoneId"`
	Mode           domain.PunchMode `json:"mode"`
	DeviceID       string           `json:"deviceId"`
	DeviceTimeUTC  *time.Time       `json:"deviceTimeUtc"`
	RemoteNote     string           `json:"remoteNote"`
	IdempotencyKey string           `json:"idempotencyKey"`
}

func (h *Handler) checkIn(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req checkInReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	// R9: Server strictly derives SourceWeb for web endpoint and never accepts coordinates from browser
	rec, err := h.svc.CheckIn(r.Context(), service.CheckInInput{
		EmployeeID:     p.UserID,
		EmployeeName:   p.FullName,
		WorkSiteID:     req.WorkSiteID,
		ZoneID:         req.ZoneID,
		Mode:           req.Mode,
		Source:         domain.SourceWeb,
		ClientIP:       security.ClientIP(r),
		DeviceID:       req.DeviceID,
		DeviceTimeUTC:  req.DeviceTimeUTC,
		RemoteNote:     req.RemoteNote,
		IdempotencyKey: req.IdempotencyKey,
	})
	if err != nil {
		if errors.Is(err, domain.ErrWebPunchBlocked) {
			httpx.WriteError(w, http.StatusForbidden, "WEB_PUNCH_BLOCKED", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusBadRequest, "CHECKIN_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, rec)
}

func (h *Handler) checkOut(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	rec, err := h.svc.CheckOut(r.Context(), p.UserID, security.ClientIP(r))
	if err != nil {
		if errors.Is(err, domain.ErrWebPunchBlocked) {
			httpx.WriteError(w, http.StatusForbidden, "WEB_PUNCH_BLOCKED", err.Error())
			return
		}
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
	WorkSiteID     string             `json:"workSiteId"`
	Action         domain.PunchAction `json:"action"`
	DeviceID       string             `json:"deviceId"`
	DeviceTimeUTC  *time.Time         `json:"deviceTimeUtc"`
	Note           string             `json:"note"`
	IdempotencyKey string             `json:"idempotencyKey"`
}

func (h *Handler) recordPunch(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req punchReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	// R9: Server decides source = web and never reads client geolocation from web route
	ev, dedup, sum, err := h.svc.RecordPunch(r.Context(), service.RecordPunchInput{
		EmployeeID:     p.UserID,
		EmployeeName:   p.FullName,
		WorkSiteID:     req.WorkSiteID,
		Action:         req.Action,
		Source:         domain.SourceWeb,
		ClientIP:       security.ClientIP(r),
		DeviceID:       req.DeviceID,
		DeviceTimeUTC:  req.DeviceTimeUTC,
		Note:           req.Note,
		IdempotencyKey: req.IdempotencyKey,
	})
	if err != nil {
		if errors.Is(err, domain.ErrWebPunchBlocked) {
			httpx.WriteError(w, http.StatusForbidden, "WEB_PUNCH_BLOCKED", err.Error())
			return
		}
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

func (h *Handler) listDailyApprovals(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListDailyApprovals(
		r.Context(),
		r.URL.Query().Get("workSiteId"),
		r.URL.Query().Get("month"),
		r.URL.Query().Get("state"),
	)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "APPROVALS_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

type dayKeyReq struct {
	EmployeeID string `json:"employeeId"`
	Date       string `json:"date"`
}

func (h *Handler) approveStage1(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req dayKeyReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	sum, err := h.svc.ApproveStage1(r.Context(), p, req.EmployeeID, req.Date)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "STAGE1_APPROVE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, sum)
}

type bulkApproveReq struct {
	Targets   []service.BulkStage1Target `json:"targets"`
	CleanOnly bool                       `json:"cleanOnly"`
}

func (h *Handler) bulkApproveStage1(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req bulkApproveReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	count, err := h.svc.BulkApproveStage1(r.Context(), p, req.Targets, req.CleanOnly)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "BULK_APPROVE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"approvedCount": count})
}

func (h *Handler) approveStage2(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req dayKeyReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	sum, err := h.svc.ApproveStage2(r.Context(), p, req.EmployeeID, req.Date)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "STAGE2_APPROVE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, sum)
}

type commentDayReq struct {
	EmployeeID string `json:"employeeId"`
	Date       string `json:"date"`
	Comment    string `json:"comment"`
	Reason     string `json:"reason"`
}

func (h *Handler) returnDay(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req commentDayReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	c := req.Comment
	if c == "" {
		c = req.Reason
	}
	sum, err := h.svc.ReturnToProjectAdmin(r.Context(), p, req.EmployeeID, req.Date, c)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "RETURN_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, sum)
}

func (h *Handler) rejectDay(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req commentDayReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	reason := req.Reason
	if reason == "" {
		reason = req.Comment
	}
	sum, err := h.svc.RejectDaily(r.Context(), p, req.EmployeeID, req.Date, reason)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "REJECT_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, sum)
}

type correctDayReq struct {
	EmployeeID    string                    `json:"employeeId"`
	Date          string                    `json:"date"`
	WorkedMinutes *int                      `json:"workedMinutes"`
	ApprovalState domain.DailyApprovalState `json:"approvalState"`
	Reason        string                    `json:"reason"`
}

func (h *Handler) correctLockedDay(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req correctDayReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	sum, err := h.svc.CorrectLockedDay(r.Context(), p, req.EmployeeID, req.Date, req.WorkedMinutes, req.ApprovalState, req.Reason)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "CORRECTION_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, sum)
}

func (h *Handler) listFieldActivities(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.ListFieldActivities(r.Context(), r.URL.Query().Get("status"))
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "FIELD_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

type fieldActSubmitReq struct {
	WorkSiteID     string                       `json:"workSiteId"`
	WorkSiteName   string                       `json:"workSiteName"`
	WorkDate       string                       `json:"workDate"`
	PunchID        string                       `json:"punchId"`
	Category       domain.FieldActivityCategory `json:"category"`
	Comment        string                       `json:"comment"`
	AttachmentID   string                       `json:"attachmentId"`
	AttachmentName string                       `json:"attachmentName"`
}

func (h *Handler) submitFieldActivity(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req fieldActSubmitReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	fa, err := h.svc.SubmitFieldActivity(r.Context(), service.SubmitFieldActivityInput{
		EmployeeID:     p.UserID,
		EmployeeName:   p.FullName,
		WorkSiteID:     req.WorkSiteID,
		WorkSiteName:   req.WorkSiteName,
		WorkDate:       req.WorkDate,
		PunchID:        req.PunchID,
		Source:         domain.SourceWeb,
		Category:       req.Category,
		Comment:        req.Comment,
		AttachmentID:   req.AttachmentID,
		AttachmentName: req.AttachmentName,
	})
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "FIELD_ACTIVITY_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, fa)
}

type reviewFieldActReq struct {
	Approve bool   `json:"approve"`
	Comment string `json:"comment"`
}

func (h *Handler) reviewFieldActivity(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	idStr := chi.URLParam(r, "id")
	var req reviewFieldActReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	fa, err := h.svc.ReviewFieldActivity(r.Context(), p, idStr, req.Approve, req.Comment)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "FIELD_REVIEW_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, fa)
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
