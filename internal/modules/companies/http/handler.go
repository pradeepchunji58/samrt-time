package http

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/modules/companies/domain"
	"smart-attendance/internal/modules/companies/service"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/security"
)

type Handler struct {
	svc      *service.Service
	vaultSvc *service.VaultService
}

func NewHandler(svc *service.Service) *Handler {
	return &Handler{svc: svc}
}

func (h *Handler) SetVaultService(vs *service.VaultService) {
	h.vaultSvc = vs
}

func (h *Handler) RegisterPublic(r chi.Router) {
	r.Get("/public/company-branding", h.publicBranding)
}

func (h *Handler) publicBranding(w http.ResponseWriter, r *http.Request) {
	code := r.URL.Query().Get("companyCode")
	httpx.WriteJSON(w, http.StatusOK, h.svc.GetPublicBranding(r.Context(), code))
}

func (h *Handler) Register(r chi.Router) {
	r.With(security.RequirePermission("companies:read")).Get("/companies", h.list)
	r.With(security.RequirePermission("*")).Post("/companies", h.create)
	r.With(security.RequirePermission("companies:settings")).Patch("/companies/{companyId}/settings", h.updateSettings)
	r.With(security.RequirePermission("companies:settings")).Get("/companies/{companyId}/template", h.exportTemplate)
	r.With(security.RequirePermission("companies:settings")).Post("/companies/{companyId}/template/import", h.importTemplate)
	r.With(security.RequirePermission("companies:settings")).Get("/companies/{companyId}/document-vault", h.getVaultOverview)
	r.With(security.RequirePermission("companies:settings")).Put("/companies/{companyId}/document-vault/{provider}", h.saveVaultProvider)
	r.With(security.RequirePermission("companies:settings")).Post("/companies/{companyId}/document-vault/{provider}/test", h.testVaultProvider)
	r.With(security.RequirePermission("companies:settings")).Post("/companies/{companyId}/document-vault/{provider}/activate", h.activateVaultProvider)
	r.With(security.RequirePermission("companies:settings")).Delete("/companies/{companyId}/document-vault/{provider}", h.clearVaultProvider)
	r.With(security.RequirePermission("companies:settings")).Get("/companies/{companyId}/document-vault/migration/status", h.getVaultMigrationStatus)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	p, ok := security.PrincipalFromContext(r.Context())
	if !ok {
		httpx.WriteError(w, http.StatusUnauthorized, "UNAUTHORIZED", "authentication required")
		return
	}
	if p.Role == security.RoleSuperAdmin {
		items, err := h.svc.List(r.Context())
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "LIST_FAILED", err.Error())
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
		return
	}
	c, err := h.svc.GetByID(r.Context(), p.CompanyID)
	if err != nil {
		httpx.WriteError(w, http.StatusNotFound, "NOT_FOUND", "company not found")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": []domain.Company{c}})
}

type createReq struct {
	Name            string                `json:"name"`
	Slug            string                `json:"slug"`
	Code            string                `json:"code"`
	AppName         string                `json:"appName"`
	WorkSiteLabel   string                `json:"workSiteLabel"`
	LogoDataURL     string                `json:"logoDataUrl"`
	DefaultTimezone string                `json:"defaultTimezone"`
	DefaultLanguage string                `json:"defaultLanguage"`
	WeekendDays     []string              `json:"weekendDays"`
	RetentionDays   int                   `json:"retentionDays"`
	EnabledModules  []string              `json:"enabledModules"`
	Departments     []string              `json:"departments"`
	DefaultShift    *domain.ShiftConfig   `json:"defaultShift"`
	SignInPolicy    *domain.SignInPolicy  `json:"signInPolicy"`
	EmailSettings   *domain.EmailSettings `json:"emailSettings"`
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var req createReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	c, err := h.svc.Create(r.Context(), service.CreateInput{
		Name:            req.Name,
		Slug:            req.Slug,
		Code:            req.Code,
		AppName:         req.AppName,
		WorkSiteLabel:   req.WorkSiteLabel,
		LogoDataURL:     req.LogoDataURL,
		DefaultTimezone: req.DefaultTimezone,
		DefaultLanguage: req.DefaultLanguage,
		WeekendDays:     req.WeekendDays,
		RetentionDays:   req.RetentionDays,
		EnabledModules:  req.EnabledModules,
		Departments:     req.Departments,
		DefaultShift:    req.DefaultShift,
		SignInPolicy:    req.SignInPolicy,
		EmailSettings:   req.EmailSettings,
	})
	if err != nil {
		if errors.Is(err, domain.ErrDuplicateSlug) {
			httpx.WriteError(w, http.StatusConflict, "DUPLICATE_SLUG", err.Error())
			return
		}
		if errors.Is(err, domain.ErrDuplicateCode) {
			httpx.WriteError(w, http.StatusConflict, "DUPLICATE_CODE", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_COMPANY", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, c)
}

type updateSettingsReq struct {
	Name                  *string                  `json:"name"`
	Code                  *string                  `json:"code"`
	AppName               *string                  `json:"appName"`
	WorkSiteLabel         *string                  `json:"workSiteLabel"`
	LogoDataURL           *string                  `json:"logoDataUrl"`
	DefaultTimezone       *string                  `json:"defaultTimezone"`
	DefaultLanguage       *string                  `json:"defaultLanguage"`
	WeekendDays           []string                 `json:"weekendDays"`
	RetentionDays         *int                     `json:"retentionDays"`
	LocationRetentionDays *int                     `json:"locationRetentionDays"`
	EnabledModules        []string                 `json:"enabledModules"`
	Departments           []string                 `json:"departments"`
	DefaultShift          *domain.ShiftConfig      `json:"defaultShift"`
	SignInPolicy          *domain.SignInPolicy     `json:"signInPolicy"`
	EmailSettings         *domain.EmailSettings    `json:"emailSettings"`
	OnboardingConfig      *domain.OnboardingConfig         `json:"onboardingConfig"`
	PhotoSettings         *domain.PhotoSettings            `json:"photoSettings"`
	AttendanceWorkflow    *domain.AttendanceWorkflowConfig `json:"attendanceWorkflow"`
}

func (h *Handler) updateSettings(w http.ResponseWriter, r *http.Request) {
	companyID := chi.URLParam(r, "companyId")
	p, _ := security.PrincipalFromContext(r.Context())
	if p.Role != security.RoleSuperAdmin && p.CompanyID != companyID {
		httpx.WriteError(w, http.StatusForbidden, "TENANT_FORBIDDEN", "cannot update another company")
		return
	}
	var req updateSettingsReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	c, err := h.svc.UpdateSettings(r.Context(), companyID, service.UpdateSettingsInput{
		Name:                  req.Name,
		Code:                  req.Code,
		AppName:               req.AppName,
		WorkSiteLabel:         req.WorkSiteLabel,
		LogoDataURL:           req.LogoDataURL,
		DefaultTimezone:       req.DefaultTimezone,
		DefaultLanguage:       req.DefaultLanguage,
		WeekendDays:           req.WeekendDays,
		RetentionDays:         req.RetentionDays,
		LocationRetentionDays: req.LocationRetentionDays,
		EnabledModules:        req.EnabledModules,
		Departments:           req.Departments,
		DefaultShift:          req.DefaultShift,
		SignInPolicy:          req.SignInPolicy,
		EmailSettings:         req.EmailSettings,
		OnboardingConfig:      req.OnboardingConfig,
		PhotoSettings:         req.PhotoSettings,
		AttendanceWorkflow:    req.AttendanceWorkflow,
	})
	if err != nil {
		if errors.Is(err, domain.ErrForbiddenCompanyEdit) {
			httpx.WriteError(w, http.StatusForbidden, "FORBIDDEN", err.Error())
			return
		}
		if errors.Is(err, domain.ErrDuplicateCode) {
			httpx.WriteError(w, http.StatusConflict, "DUPLICATE_CODE", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusBadRequest, "UPDATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, c)
}

func (h *Handler) exportTemplate(w http.ResponseWriter, r *http.Request) {
	companyID := chi.URLParam(r, "companyId")
	p, _ := security.PrincipalFromContext(r.Context())
	if p.Role != security.RoleSuperAdmin && p.CompanyID != companyID {
		httpx.WriteError(w, http.StatusForbidden, "TENANT_FORBIDDEN", "cannot export another company")
		return
	}
	tpl, err := h.svc.ExportTemplate(r.Context(), companyID)
	if err != nil {
		httpx.WriteError(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, tpl)
}

func (h *Handler) importTemplate(w http.ResponseWriter, r *http.Request) {
	companyID := chi.URLParam(r, "companyId")
	p, _ := security.PrincipalFromContext(r.Context())
	if p.Role != security.RoleSuperAdmin && p.CompanyID != companyID {
		httpx.WriteError(w, http.StatusForbidden, "TENANT_FORBIDDEN", "cannot import into another company")
		return
	}
	var tpl domain.CompanyTemplate
	if err := httpx.DecodeJSON(r, &tpl); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	updated, err := h.svc.ImportTemplate(r.Context(), companyID, tpl)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "IMPORT_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, updated)
}
