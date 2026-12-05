package http

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	authDomain "smart-attendance/internal/modules/auth/domain"
	authSvc "smart-attendance/internal/modules/auth/service"
	"smart-attendance/internal/modules/invitations/storage"
	"smart-attendance/internal/modules/mobile/domain"
	"smart-attendance/internal/modules/mobile/service"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/security"
)

type Handler struct {
	svc          *service.Service
	auth         *authSvc.Service
	loginLimiter *security.RateLimiter
}

func NewHandler(svc *service.Service, auth *authSvc.Service) *Handler {
	return &Handler{
		svc:          svc,
		auth:         auth,
		loginLimiter: security.NewRateLimiter(60, 20),
	}
}

func (h *Handler) RegisterPublic(r chi.Router) {
	r.Get("/config", h.config)
	r.Post("/auth/login", h.login)
}

func (h *Handler) RegisterProtected(r chi.Router) {
	r.Post("/auth/logout", h.logout)
	r.Post("/auth/change-password", h.changePassword)
	r.Get("/me", h.me)
	r.Put("/me/language", h.updateLanguage)
	r.Get("/home", h.home)
	r.Get("/calendar", h.calendar)
	r.Get("/zones", h.zones)
	r.Post("/punch/precheck", h.precheck)
	r.Post("/punch", h.punch)
	r.Get("/notifications", h.notifications)
	r.Post("/notifications/read", h.markNotificationsRead)
	r.Post("/notifications/push-token", h.registerPushToken)
	r.Get("/profile", h.getProfile)
	r.Put("/profile", h.updateProfile)
	r.Post("/profile/documents", h.uploadDocument)
	r.Get("/files/{fileId}", h.downloadFile)
}

func (h *Handler) RegisterWebAdmin(r chi.Router) {
	r.With(security.RequirePermission("employees:read")).Get("/employees/profile-reviews", h.listProfileReviews)
	r.With(security.RequirePermission("employees:read")).Get("/employees/profile-reviews/files/{fileId}", h.downloadReviewFile)
	r.With(security.RequirePermission("employees:write")).Post("/employees/profile-reviews/{userId}", h.reviewProfile)
}

func decodeBody(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, 8<<20))
	return dec.Decode(dst)
}

func extractBearer(r *http.Request) string {
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
		return strings.TrimSpace(auth[7:])
	}
	return ""
}

func (h *Handler) config(w http.ResponseWriter, r *http.Request) {
	code := strings.TrimSpace(r.URL.Query().Get("companyCode"))
	if code == "" {
		code = strings.TrimSpace(r.URL.Query().Get("company"))
	}
	if code == "" {
		code = strings.TrimSpace(r.Header.Get("X-Company-Code"))
	}
	cfg, err := h.svc.GetConfig(r.Context(), code, r.Host)
	if err != nil {
		httpx.WriteError(w, http.StatusNotFound, "COMPANY_NOT_FOUND", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, cfg)
}

type mobileLoginReq struct {
	CompanyCode string `json:"companyCode"`
	EmployeeID  string `json:"employeeId"`
	Identifier  string `json:"identifier"`
	Username    string `json:"username"`
	Email       string `json:"email"`
	Password    string `json:"password"`
	DeviceID    string `json:"deviceId"`
	DeviceLabel string `json:"deviceLabel"`
	DeviceName  string `json:"deviceName"`
	Platform    string `json:"platform"`
	AppVersion  string `json:"appVersion"`
}

func (h *Handler) login(w http.ResponseWriter, r *http.Request) {
	var req mobileLoginReq
	if err := decodeBody(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	loginID := strings.TrimSpace(req.EmployeeID)
	if loginID == "" {
		loginID = strings.TrimSpace(req.Identifier)
	}
	if loginID == "" {
		loginID = strings.TrimSpace(req.Username)
	}
	if loginID == "" {
		loginID = strings.TrimSpace(req.Email)
	}
	if loginID == "" || req.Password == "" {
		httpx.WriteError(w, http.StatusBadRequest, "MISSING_CREDENTIALS", "employeeId and password are required")
		return
	}
	ip := security.ClientIP(r)
	if h.loginLimiter != nil && !h.loginLimiter.AllowAll(
		"ip:"+ip,
		"code:"+req.CompanyCode,
		"cid:"+req.CompanyCode+"|"+loginID,
		"triple:"+ip+"|"+req.CompanyCode+"|"+loginID,
	) {
		httpx.WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "too many login attempts, retry shortly")
		return
	}
	label := req.DeviceLabel
	if label == "" {
		label = req.DeviceName
	}
	res, comp, err := h.svc.Login(r.Context(), req.CompanyCode, r.Host, loginID, req.Password, req.DeviceID, label, req.Platform, req.AppVersion, ip)
	if err != nil {
		if errors.Is(err, authDomain.ErrAccountLocked) {
			httpx.WriteError(w, http.StatusTooManyRequests, "ACCOUNT_LOCKED", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusUnauthorized, "INVALID_CREDENTIALS", "invalid company code, employee ID, or password")
		return
	}
	logoURL := comp.LogoDataURL
	if logoURL == "" {
		logoURL = "/favicon.ico"
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"token":              res.RawSessionToken,
		"tokenType":          "Bearer",
		"sessionId":          res.Session.ID,
		"deviceId":           res.Session.DeviceID,
		"expiresInSeconds":   int(authSvc.MobileIdleTTL.Seconds()),
		"expiresAtUtc":       res.Session.IdleExpiresAtUTC,
		"idleExpiresAtUtc":   res.Session.IdleExpiresAtUTC,
		"mustChangePassword": res.Principal.MustChangePassword,
		"company": map[string]any{
			"id":      comp.ID,
			"code":    comp.Code,
			"name":    comp.Name,
			"nameAr":  comp.Name,
			"logoUrl": logoURL,
		},
		"user": res.Principal,
	})
}

func (h *Handler) logout(w http.ResponseWriter, r *http.Request) {
	raw := extractBearer(r)
	if raw != "" {
		_ = h.auth.Logout(r.Context(), raw)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"loggedOut": true})
}

type changePasswordReq struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

func (h *Handler) changePassword(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req changePasswordReq
	if err := decodeBody(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	if err := h.auth.ChangePassword(r.Context(), p.UserID, req.CurrentPassword, req.NewPassword); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "PASSWORD_CHANGE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "mustChangePassword": false})
}

func (h *Handler) me(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	resp, err := h.svc.GetMe(r.Context(), p)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "PROFILE_ERROR", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, resp)
}

type langReq struct {
	Language string `json:"language"`
}

func (h *Handler) updateLanguage(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req langReq
	if err := decodeBody(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	saved, err := h.auth.UpdateLanguagePreference(r.Context(), p.UserID, req.Language)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_LANGUAGE", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"languagePreference": saved})
}

func (h *Handler) home(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	resp, err := h.svc.BuildHome(r.Context(), p)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "HOME_ERROR", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) calendar(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	month := strings.TrimSpace(r.URL.Query().Get("month"))
	resp, err := h.svc.BuildCalendar(r.Context(), p, month)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_MONTH", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) zones(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	zones, site, hasSite, err := h.svc.ZonesForToday(r.Context(), p)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "ZONES_ERROR", err.Error())
		return
	}
	var wsPayload any
	if hasSite {
		wsPayload = site
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"workSite": wsPayload,
		"zones":    zones,
	})
}

type precheckReq struct {
	Latitude       *float64 `json:"latitude"`
	Longitude      *float64 `json:"longitude"`
	Accuracy       float64  `json:"accuracy"`
	AccuracyMeters float64  `json:"accuracyMeters"`
	WorkSiteID     string   `json:"workSiteId"`
}

func (h *Handler) precheck(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req precheckReq
	if err := decodeBody(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	if req.Latitude == nil || req.Longitude == nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_LOCATION", "latitude and longitude are required")
		return
	}
	acc := req.Accuracy
	if acc <= 0 {
		acc = req.AccuracyMeters
	}
	resp, err := h.svc.Precheck(r.Context(), p, *req.Latitude, *req.Longitude, acc, req.WorkSiteID)
	if err != nil {
		httpx.WriteError(w, http.StatusNotFound, "WORKSITE_NOT_FOUND", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, resp)
}

type punchReq struct {
	Type                  string   `json:"type"`
	PunchType             string   `json:"punchType"`
	Latitude              *float64 `json:"latitude"`
	Longitude             *float64 `json:"longitude"`
	Accuracy              float64  `json:"accuracy"`
	AccuracyMeters        float64  `json:"accuracyMeters"`
	DeviceTime            string   `json:"deviceTime"`
	DeviceTimeUTC         string   `json:"deviceTimeUtc"`
	DeviceID              string   `json:"deviceId"`
	MockedLocation        bool     `json:"mockedLocation"`
	IsMocked              bool     `json:"isMockedLocation"`
	IdempotencyKey        string   `json:"idempotencyKey"`
	Reason                string   `json:"reason"`
	RemoteNote            string   `json:"remoteNote"`
	FieldActivityCategory string   `json:"fieldActivityCategory"`
	FieldActivityComment  string   `json:"fieldActivityComment"`
	AttachmentID          string   `json:"attachmentId"`
	AttachmentName        string   `json:"attachmentName"`
	WorkSiteID            string   `json:"workSiteId"`
}

func (h *Handler) punch(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req punchReq
	if err := decodeBody(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	pt := req.Type
	if pt == "" {
		pt = req.PunchType
	}
	if pt != "check-in" && pt != "check-out" && pt != "check_in" && pt != "check_out" {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_PUNCH_TYPE", "type must be check-in or check-out")
		return
	}
	acc := req.Accuracy
	if acc <= 0 {
		acc = req.AccuracyMeters
	}
	var devTime *time.Time
	rawTS := req.DeviceTime
	if rawTS == "" {
		rawTS = req.DeviceTimeUTC
	}
	if rawTS != "" {
		if t, err := time.Parse(time.RFC3339, rawTS); err == nil {
			devTime = &t
		}
	}
	reason := req.FieldActivityComment
	if reason == "" {
		reason = req.Reason
	}
	if reason == "" {
		reason = req.RemoteNote
	}
	resp, statusCode, err := h.svc.AuthoritativePunch(r.Context(), p, service.PunchInput{
		Type:                  pt,
		Latitude:              req.Latitude,
		Longitude:             req.Longitude,
		Accuracy:              acc,
		DeviceTimeUTC:         devTime,
		DeviceID:              req.DeviceID,
		MockedLocation:        req.MockedLocation || req.IsMocked,
		IdempotencyKey:        req.IdempotencyKey,
		Reason:                reason,
		FieldActivityCategory: req.FieldActivityCategory,
		FieldActivityComment:  reason,
		AttachmentID:          req.AttachmentID,
		AttachmentName:        req.AttachmentName,
		WorkSiteID:            req.WorkSiteID,
	})
	if err != nil {
		httpx.WriteError(w, statusCode, "PUNCH_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, statusCode, resp)
}

func (h *Handler) notifications(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	items, unread := h.svc.ListNotifications(p.CompanyID, p.UserID)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"items":       items,
		"unreadCount": unread,
	})
}

type readNotifReq struct {
	IDs []string `json:"ids"`
	All bool     `json:"all"`
}

func (h *Handler) markNotificationsRead(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req readNotifReq
	_ = decodeBody(r, &req)
	updated := h.svc.MarkNotificationsRead(p.CompanyID, p.UserID, req.IDs, req.All || len(req.IDs) == 0)
	_, unread := h.svc.ListNotifications(p.CompanyID, p.UserID)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"markedRead":  updated,
		"unreadCount": unread,
	})
}

type pushTokenReq struct {
	PushToken  string `json:"pushToken"`
	Token      string `json:"token"`
	DeviceID   string `json:"deviceId"`
	Platform   string `json:"platform"`
	AppVersion string `json:"appVersion"`
}

func (h *Handler) registerPushToken(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req pushTokenReq
	if err := decodeBody(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	tok := strings.TrimSpace(req.PushToken)
	if tok == "" {
		tok = strings.TrimSpace(req.Token)
	}
	if tok == "" {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_PUSH_TOKEN", "pushToken is required")
		return
	}
	if err := h.auth.UpdateSessionMetadata(r.Context(), p.SessionID, req.DeviceID, req.Platform, req.AppVersion, tok); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "PUSH_TOKEN_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"registered": true, "sessionId": p.SessionID})
}

func (h *Handler) getProfile(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	prof, err := h.svc.GetProfile(r.Context(), p)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "PROFILE_ERROR", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, prof)
}

func (h *Handler) updateProfile(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var raw map[string]any
	if err := decodeBody(r, &raw); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	fields := make(map[string]string)
	custom := make(map[string]string)
	submit := true
	if subVal, ok := raw["submit"].(bool); ok {
		submit = subVal
	}
	if wrappedFields, ok := raw["fields"].(map[string]any); ok {
		for k, v := range wrappedFields {
			if s, ok := v.(string); ok {
				fields[k] = s
			}
		}
	}
	if wrappedCustom, ok := raw["customFields"].(map[string]any); ok {
		for k, v := range wrappedCustom {
			if s, ok := v.(string); ok {
				custom[k] = s
			}
		}
	}
	for k, v := range raw {
		if k == "fields" || k == "customFields" || k == "submit" || k == "enforceDocuments" {
			continue
		}
		if s, ok := v.(string); ok {
			fields[k] = s
			if k == "fullNameEn" && fields["fullName"] == "" {
				fields["fullName"] = s
			} else if k == "designation" && fields["jobTitle"] == "" {
				fields["jobTitle"] = s
			}
		}
	}

	prof, err := h.svc.UpdateProfile(r.Context(), p, fields, custom, submit)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "PROFILE_UPDATE_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, prof)
}

type uploadDocReq struct {
	Kind          string `json:"kind"`
	DocumentType  string `json:"documentType"`
	Type          string `json:"type"`
	OriginalName  string `json:"originalName"`
	FileName      string `json:"fileName"`
	MimeType      string `json:"mimeType"`
	DataBase64    string `json:"dataBase64"`
	ContentBase64 string `json:"contentBase64"`
}

func (h *Handler) uploadDocument(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	var req uploadDocReq
	if err := decodeBody(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	b64 := strings.TrimSpace(req.ContentBase64)
	if b64 == "" {
		b64 = strings.TrimSpace(req.DataBase64)
	}
	if idx := strings.Index(b64, ";base64,"); idx != -1 && strings.HasPrefix(b64, "data:") {
		b64 = b64[idx+len(";base64,"):]
	}
	if b64 == "" {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_BASE64", "dataBase64 or contentBase64 must be non-empty base64")
		return
	}
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_BASE64", "document payload must be valid base64")
		return
	}
	docType := strings.TrimSpace(req.Kind)
	if docType == "" {
		docType = strings.TrimSpace(req.DocumentType)
	}
	if docType == "" {
		docType = strings.TrimSpace(req.Type)
	}
	if docType == "" {
		docType = "national_id"
	}
	fileName := strings.TrimSpace(req.FileName)
	if fileName == "" {
		fileName = strings.TrimSpace(req.OriginalName)
	}
	if fileName == "" {
		fileName = docType + ".bin"
	}
	doc, err := h.svc.UploadDocument(r.Context(), p, docType, fileName, req.MimeType, raw)
	if err != nil {
		status := http.StatusBadRequest
		code := "UPLOAD_FAILED"
		if errors.Is(err, storage.ErrUnsupportedFileType) {
			status = http.StatusUnsupportedMediaType
			code = "UNSUPPORTED_FILE_TYPE"
		} else if errors.Is(err, storage.ErrFileTooLarge) {
			status = http.StatusRequestEntityTooLarge
			code = "FILE_TOO_LARGE"
		}
		httpx.WriteError(w, status, code, err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"document": doc})
}

func (h *Handler) downloadFile(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	fileID := chi.URLParam(r, "fileId")
	meta, buf, err := h.svc.OpenPrivateFile(r.Context(), p, fileID)
	if err != nil {
		if errors.Is(err, service.ErrForbiddenFile) {
			httpx.WriteError(w, http.StatusForbidden, "FORBIDDEN", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusNotFound, "FILE_NOT_FOUND", err.Error())
		return
	}
	w.Header().Set("Content-Type", meta.ContentType)
	w.Header().Set("Content-Length", strconv.Itoa(len(buf)))
	w.Header().Set("Cache-Control", "private, max-age=300")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf)
}

func (h *Handler) listProfileReviews(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	if p.Role != security.RoleSuperAdmin && p.Role != security.RoleCompanyAdmin && p.Role != security.RoleHR {
		httpx.WriteError(w, http.StatusForbidden, "FORBIDDEN", "HR or Admin role required")
		return
	}
	items, err := h.svc.ListProfileReviews(r.Context(), p.CompanyID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "PROFILE_REVIEWS_ERROR", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) downloadReviewFile(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	if p.Role != security.RoleSuperAdmin && p.Role != security.RoleCompanyAdmin && p.Role != security.RoleHR {
		httpx.WriteError(w, http.StatusForbidden, "FORBIDDEN", "HR or Admin role required")
		return
	}
	h.downloadFile(w, r)
}

type profileReviewDecisionReq struct {
	Decision string `json:"decision"`
	Comment  string `json:"comment"`
}

func (h *Handler) reviewProfile(w http.ResponseWriter, r *http.Request) {
	p, _ := security.PrincipalFromContext(r.Context())
	if p.Role != security.RoleSuperAdmin && p.Role != security.RoleCompanyAdmin && p.Role != security.RoleHR {
		httpx.WriteError(w, http.StatusForbidden, "FORBIDDEN", "HR or Admin role required")
		return
	}
	targetUserID := chi.URLParam(r, "userId")
	var req profileReviewDecisionReq
	if err := decodeBody(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	prof, err := h.svc.ReviewProfile(r.Context(), p, targetUserID, req.Decision, req.Comment)
	if err != nil {
		if errors.Is(err, service.ErrProfileNotFound) {
			httpx.WriteError(w, http.StatusNotFound, "PROFILE_NOT_FOUND", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusBadRequest, "PROFILE_REVIEW_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"submissionStatus": prof.SubmissionStatus,
		"hrComments":       prof.HRComments,
	})
}

var _ = domain.MinimumAppVersion
