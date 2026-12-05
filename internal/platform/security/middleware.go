package security

import (
	"crypto/subtle"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/tenant"
)

const SessionCookieName = "sa_session_id"

// SessionAuthMiddleware validates opaque HttpOnly session cookies, checks forced password change, and enforces tenant isolation.
func SessionAuthMiddleware(auth SessionAuthenticator) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			c, err := r.Cookie(SessionCookieName)
			if err != nil || strings.TrimSpace(c.Value) == "" {
				httpx.WriteError(w, http.StatusUnauthorized, "UNAUTHORIZED", "missing session cookie")
				return
			}
			principal, err := auth.AuthenticateSession(r.Context(), c.Value)
			if err != nil {
				httpx.WriteError(w, http.StatusUnauthorized, "SESSION_INVALID", "invalid, expired, or revoked session")
				return
			}
			if principal.Scope == ScopeOnboarding {
				httpx.WriteError(w, http.StatusForbidden, "ONBOARDING_RESTRICTED", "onboarding session cannot access workspace routes")
				return
			}
			if principal.MustChangePassword {
				p := r.URL.Path
				if p != "/api/v1/auth/change-password" && p != "/api/v1/auth/logout" && p != "/api/v1/auth/me" && p != "/api/v1/auth/csrf" {
					httpx.WriteError(w, http.StatusForbidden, "PASSWORD_CHANGE_REQUIRED", "temporary password must be changed before accessing workspace")
					return
				}
			}

			// SuperAdmin may switch company scope via X-Company-ID; all other roles are strictly locked to session CompanyID.
			activeCompanyID := principal.CompanyID
			if requested := strings.TrimSpace(r.Header.Get("X-Company-ID")); requested != "" {
				if principal.Role != RoleSuperAdmin && requested != principal.CompanyID {
					httpx.WriteError(w, http.StatusForbidden, "TENANT_FORBIDDEN", "cross-company access denied")
					return
				}
				activeCompanyID = requested
			}

			ctx := WithPrincipal(r.Context(), principal)
			if activeCompanyID != "" {
				ctx = tenant.WithCompanyID(ctx, activeCompanyID)
			}
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// BearerAuthMiddleware validates opaque Authorization: Bearer tokens for mobile API routes without cookies or JWT.
func BearerAuthMiddleware(auth SessionAuthenticator) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
			var rawToken string
			if len(authHeader) > 7 && strings.EqualFold(authHeader[:7], "Bearer ") {
				rawToken = strings.TrimSpace(authHeader[7:])
			}
			if rawToken == "" {
				httpx.WriteError(w, http.StatusUnauthorized, "UNAUTHORIZED", "missing bearer token")
				return
			}
			principal, err := auth.AuthenticateSession(r.Context(), rawToken)
			if err != nil {
				httpx.WriteError(w, http.StatusUnauthorized, "SESSION_INVALID", "invalid, expired, or revoked device session")
				return
			}
			if principal.Scope == ScopeOnboarding {
				httpx.WriteError(w, http.StatusForbidden, "ONBOARDING_RESTRICTED", "onboarding session cannot access mobile routes")
				return
			}
			if principal.MustChangePassword {
				p := r.URL.Path
				if p != "/api/v1/mobile/auth/change-password" &&
					p != "/api/v1/mobile/auth/logout" &&
					p != "/api/v1/mobile/me" &&
					p != "/api/v1/mobile/me/language" {
					httpx.WriteError(w, http.StatusForbidden, "PASSWORD_CHANGE_REQUIRED", "temporary password must be changed before accessing mobile workspace")
					return
				}
			}
			ctx := WithPrincipal(r.Context(), principal)
			if principal.CompanyID != "" {
				ctx = tenant.WithCompanyID(ctx, principal.CompanyID)
			}
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// OnboardingAuthMiddleware allows only restricted onboarding sessions for activation & onboarding portal endpoints.
func OnboardingAuthMiddleware(auth SessionAuthenticator) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			c, err := r.Cookie(SessionCookieName)
			if err != nil || strings.TrimSpace(c.Value) == "" {
				httpx.WriteError(w, http.StatusUnauthorized, "UNAUTHORIZED", "missing onboarding session")
				return
			}
			principal, err := auth.AuthenticateSession(r.Context(), c.Value)
			if err != nil || principal.Scope != ScopeOnboarding || principal.InvitationID == "" {
				httpx.WriteError(w, http.StatusUnauthorized, "ONBOARDING_SESSION_INVALID", "invalid or expired onboarding session")
				return
			}
			ctx := WithPrincipal(r.Context(), principal)
			ctx = tenant.WithCompanyID(ctx, principal.CompanyID)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func RequirePermission(permission string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			p, ok := PrincipalFromContext(r.Context())
			if !ok {
				httpx.WriteError(w, http.StatusUnauthorized, "UNAUTHORIZED", "authentication required")
				return
			}
			if !HasPermission(p, permission) {
				httpx.WriteError(w, http.StatusForbidden, "FORBIDDEN", "insufficient permissions")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// CSRFMiddleware protects cookie-backed and mutating requests using double-submit CSRF tokens.
func CSRFMiddleware(cookieName string, exemptPaths ...string) func(http.Handler) http.Handler {
	exempt := make(map[string]struct{}, len(exemptPaths))
	for _, p := range exemptPaths {
		exempt[p] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet || r.Method == http.MethodHead || r.Method == http.MethodOptions {
				next.ServeHTTP(w, r)
				return
			}
			if _, ok := exempt[r.URL.Path]; ok {
				next.ServeHTTP(w, r)
				return
			}
			if strings.HasPrefix(r.URL.Path, "/api/v1/mobile/") {
				authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
				if r.URL.Path == "/api/v1/mobile/auth/login" ||
					(len(authHeader) > 7 && strings.EqualFold(authHeader[:7], "Bearer ")) {
					next.ServeHTTP(w, r)
					return
				}
			}
			c, err := r.Cookie(cookieName)
			headerTok := r.Header.Get("X-CSRF-Token")
			if err != nil || c.Value == "" || headerTok == "" || subtle.ConstantTimeCompare([]byte(c.Value), []byte(headerTok)) != 1 {
				httpx.WriteError(w, http.StatusForbidden, "CSRF_INVALID", "missing or invalid CSRF token")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func RequestLoggingMiddleware(logger *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			next.ServeHTTP(w, r)
			logger.Info("http_request",
				slog.String("request_id", httpx.RequestIDFromContext(r.Context())),
				slog.String("method", r.Method),
				slog.String("path", r.URL.Path),
				slog.Int64("duration_ms", time.Since(start).Milliseconds()),
			)
		})
	}
}

// IsHTTPSRequest detects whether the client connection is HTTPS directly or via reverse-proxy headers.
func IsHTTPSRequest(r *http.Request, forceSecure bool) bool {
	if forceSecure || (r != nil && r.TLS != nil) {
		return true
	}
	if r == nil {
		return false
	}
	for _, part := range strings.Split(r.Header.Get("X-Forwarded-Proto"), ",") {
		if strings.EqualFold(strings.TrimSpace(part), "https") {
			return true
		}
	}
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Scheme")), "https") {
		return true
	}
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Ssl")), "on") {
		return true
	}
	if strings.Contains(strings.ToLower(r.Header.Get("Forwarded")), "proto=https") {
		return true
	}
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(r.Header.Get("Origin"))), "https://") {
		return true
	}
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(r.Header.Get("Referer"))), "https://") {
		return true
	}
	host := strings.ToLower(r.Header.Get("X-Forwarded-Host"))
	if host == "" {
		host = strings.ToLower(r.Host)
	}
	return strings.Contains(host, ".run.app")
}

// WriteSessionCookie sets or clears the HttpOnly opaque session cookie, enabling SameSite=None; Secure; Partitioned on HTTPS.
func WriteSessionCookie(w http.ResponseWriter, r *http.Request, forceSecure bool, value string, ttl time.Duration) {
	writeAppCookie(w, r, forceSecure, SessionCookieName, value, true, ttl)
}

// WriteCSRFCookie sets or clears the double-submit CSRF cookie.
func WriteCSRFCookie(w http.ResponseWriter, r *http.Request, forceSecure bool, cookieName, value string, ttl time.Duration) {
	writeAppCookie(w, r, forceSecure, cookieName, value, false, ttl)
}

func writeAppCookie(w http.ResponseWriter, r *http.Request, forceSecure bool, name, value string, httpOnly bool, ttl time.Duration) {
	secure := IsHTTPSRequest(r, forceSecure)
	sameSite := http.SameSiteLaxMode
	if secure {
		sameSite = http.SameSiteNoneMode
	}
	maxAge := int(ttl.Seconds())
	var expires time.Time
	if ttl <= 0 {
		maxAge = -1
		expires = time.Unix(0, 0).UTC()
	}
	http.SetCookie(w, &http.Cookie{
		Name:        name,
		Value:       value,
		Path:        "/",
		HttpOnly:    httpOnly,
		Secure:      secure,
		SameSite:    sameSite,
		Partitioned: secure,
		MaxAge:      maxAge,
		Expires:     expires,
	})
}

