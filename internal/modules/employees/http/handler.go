package http

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/modules/employees/domain"
	"smart-attendance/internal/modules/employees/service"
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
	r.With(security.RequirePermission("employees:read")).Get("/employees", h.list)
	r.With(security.RequirePermission("employees:write")).Post("/employees", h.create)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	items, err := h.svc.List(r.Context(), q)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

type createReq struct {
	UserID             string        `json:"userId"`
	EmployeeCode       string        `json:"employeeCode"`
	FullName           string        `json:"fullName"`
	FullNameAR         string        `json:"fullNameAr"`
	Email              string        `json:"email"`
	Role               security.Role `json:"role"`
	AssignedProjectIDs []string      `json:"assignedProjectIds"`
	Department         string        `json:"department"`
	WorkSiteID         string        `json:"workSiteId"`
	ManagerID          string        `json:"managerId"`
	JoiningDate        string        `json:"joiningDate"`
	ShiftID            string        `json:"shiftId"`
	GeofenceZoneID     string        `json:"geofenceZoneId"`
	NationalID         string        `json:"nationalId"`
	Mobile             string        `json:"mobile"`
	ConsentAccepted    bool          `json:"consentAccepted"`
	ConsentVersion     string        `json:"consentVersion"`
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var req createReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	role := req.Role
	if role == "" {
		role = security.RoleEmployee
	}
	dto, err := h.svc.Create(r.Context(), service.CreateInput{
		UserID:             req.UserID,
		EmployeeCode:       req.EmployeeCode,
		FullName:           req.FullName,
		FullNameAR:         req.FullNameAR,
		Email:              req.Email,
		Role:               role,
		AssignedProjectIDs: req.AssignedProjectIDs,
		Department:         req.Department,
		WorkSiteID:         req.WorkSiteID,
		ManagerID:          req.ManagerID,
		JoiningDate:        req.JoiningDate,
		ShiftID:            req.ShiftID,
		GeofenceZoneID:     req.GeofenceZoneID,
		NationalID:         req.NationalID,
		Mobile:             req.Mobile,
		ConsentAccepted:    req.ConsentAccepted,
		ConsentVersion:     req.ConsentVersion,
	})
	if err != nil {
		if errors.Is(err, domain.ErrDuplicatePII) {
			httpx.WriteError(w, http.StatusConflict, "DUPLICATE_EMPLOYEE", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusBadRequest, "CREATE_EMPLOYEE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, dto)
}
