package http

import (
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/modules/companies/domain"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/vault"
)

func (h *Handler) requireVaultAccess(w http.ResponseWriter, r *http.Request) (domain.Company, security.Principal, bool) {
	p, ok := security.PrincipalFromContext(r.Context())
	if !ok {
		httpx.WriteError(w, http.StatusUnauthorized, "UNAUTHORIZED", "authentication required")
		return domain.Company{}, security.Principal{}, false
	}
	if p.Role != security.RoleSuperAdmin && p.Role != security.RoleCompanyAdmin {
		httpx.WriteError(w, http.StatusForbidden, "FORBIDDEN", domain.ErrVaultForbidden.Error())
		return domain.Company{}, p, false
	}
	companyID := chi.URLParam(r, "companyId")
	if p.Role == security.RoleCompanyAdmin && p.CompanyID != companyID {
		httpx.WriteError(w, http.StatusForbidden, "TENANT_FORBIDDEN", "cannot manage another company vault")
		return domain.Company{}, p, false
	}
	c, err := h.svc.GetByID(r.Context(), companyID)
	if err != nil {
		httpx.WriteError(w, http.StatusNotFound, "NOT_FOUND", "company not found")
		return domain.Company{}, p, false
	}
	if !c.FeatureFlags["documentVault"] {
		httpx.WriteError(w, http.StatusForbidden, "FEATURE_FLAG_DISABLED", domain.ErrVaultFeatureDisabled.Error())
		return domain.Company{}, p, false
	}
	if h.vaultSvc == nil {
		httpx.WriteError(w, http.StatusServiceUnavailable, "VAULT_UNAVAILABLE", "document vault service not wired")
		return domain.Company{}, p, false
	}
	return c, p, true
}

func parseVaultProvider(raw string) (vault.Provider, bool) {
	switch vault.Provider(strings.ToLower(strings.TrimSpace(raw))) {
	case vault.ProviderBuiltin, vault.ProviderR2, vault.ProviderGoogleDrive, vault.ProviderOneDrive:
		return vault.Provider(strings.ToLower(strings.TrimSpace(raw))), true
	default:
		return "", false
	}
}

func writeVaultErr(w http.ResponseWriter, err error) {
	var ve *vault.VaultError
	if errors.As(err, &ve) {
		code := ve.StatusCode
		if code == 0 {
			code = http.StatusBadGateway
		}
		httpx.WriteJSON(w, code, map[string]any{
			"error":    ve.Message,
			"code":     ve.Code,
			"provider": ve.Provider,
		})
		return
	}
	switch {
	case errors.Is(err, domain.ErrVaultTestRequired):
		httpx.WriteError(w, http.StatusBadRequest, "TEST_REQUIRED", err.Error())
	case errors.Is(err, domain.ErrVaultActiveProvider):
		httpx.WriteError(w, http.StatusConflict, "ACTIVE_PROVIDER", err.Error())
	case errors.Is(err, domain.ErrVaultNotFound):
		httpx.WriteError(w, http.StatusNotFound, "NOT_FOUND", err.Error())
	default:
		httpx.WriteError(w, http.StatusInternalServerError, "VAULT_ERROR", err.Error())
	}
}

func (h *Handler) getVaultOverview(w http.ResponseWriter, r *http.Request) {
	c, _, ok := h.requireVaultAccess(w, r)
	if !ok {
		return
	}
	ov, err := h.vaultSvc.GetOverview(r.Context(), c)
	if err != nil {
		writeVaultErr(w, err)
		return
	}
	mig := h.vaultSvc.GetMigrationStatus(c.ID, ov.ActiveProvider)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"companyId":        ov.CompanyID,
		"companyName":      ov.CompanyName,
		"companyCode":      ov.CompanyCode,
		"featureEnabled":   ov.FeatureEnabled,
		"activeProvider":   ov.ActiveProvider,
		"connectionHealth": ov.ConnectionHealth,
		"lastTestAtUtc":    ov.LastTestAtUTC,
		"lastTestStatus":   ov.LastTestStatus,
		"lastTestMessage":  ov.LastTestMessage,
		"stats":            ov.Stats,
		"providers":        ov.Providers,
		"migration":        mig,
	})
}

func (h *Handler) saveVaultProvider(w http.ResponseWriter, r *http.Request) {
	c, p, ok := h.requireVaultAccess(w, r)
	if !ok {
		return
	}
	provider, valid := parseVaultProvider(chi.URLParam(r, "provider"))
	if !valid {
		httpx.WriteError(w, http.StatusBadRequest, "VALIDATION_ERROR", "unsupported provider")
		return
	}
	var body map[string]any
	if err := httpx.DecodeJSON(r, &body); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	sum, err := h.vaultSvc.SaveProviderConfig(r.Context(), c, provider, body, p)
	if err != nil {
		writeVaultErr(w, err)
		return
	}
	ov, _ := h.vaultSvc.GetOverview(r.Context(), c)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"provider": sum, "overview": ov})
}

func (h *Handler) testVaultProvider(w http.ResponseWriter, r *http.Request) {
	c, p, ok := h.requireVaultAccess(w, r)
	if !ok {
		return
	}
	provider, valid := parseVaultProvider(chi.URLParam(r, "provider"))
	if !valid {
		httpx.WriteError(w, http.StatusBadRequest, "VALIDATION_ERROR", "unsupported provider")
		return
	}
	okTest, msg, sum, err := h.vaultSvc.TestConnection(r.Context(), c, provider, p)
	if err != nil {
		writeVaultErr(w, err)
		return
	}
	ov, _ := h.vaultSvc.GetOverview(r.Context(), c)
	status := http.StatusOK
	if !okTest {
		status = http.StatusUnprocessableEntity
	}
	httpx.WriteJSON(w, status, map[string]any{"ok": okTest, "message": msg, "summary": sum, "overview": ov})
}

func (h *Handler) activateVaultProvider(w http.ResponseWriter, r *http.Request) {
	c, p, ok := h.requireVaultAccess(w, r)
	if !ok {
		return
	}
	provider, valid := parseVaultProvider(chi.URLParam(r, "provider"))
	if !valid {
		httpx.WriteError(w, http.StatusBadRequest, "VALIDATION_ERROR", "unsupported provider")
		return
	}
	ov, err := h.vaultSvc.ActivateProvider(r.Context(), c, provider, p)
	if err != nil {
		writeVaultErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, ov)
}

func (h *Handler) clearVaultProvider(w http.ResponseWriter, r *http.Request) {
	c, p, ok := h.requireVaultAccess(w, r)
	if !ok {
		return
	}
	provider, valid := parseVaultProvider(chi.URLParam(r, "provider"))
	if !valid {
		httpx.WriteError(w, http.StatusBadRequest, "VALIDATION_ERROR", "unsupported provider")
		return
	}
	ov, err := h.vaultSvc.ClearProviderConfig(r.Context(), c, provider, p)
	if err != nil {
		writeVaultErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, ov)
}

func (h *Handler) getVaultMigrationStatus(w http.ResponseWriter, r *http.Request) {
	c, _, ok := h.requireVaultAccess(w, r)
	if !ok {
		return
	}
	ov, err := h.vaultSvc.GetOverview(r.Context(), c)
	if err != nil {
		writeVaultErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, h.vaultSvc.GetMigrationStatus(c.ID, ov.ActiveProvider))
}
