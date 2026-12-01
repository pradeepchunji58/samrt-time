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

// AuthMiddleware verifies Bearer JWT access tokens and enforces tenant companyId scoping.
func AuthMiddleware(tm *TokenManager) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hdr := r.Header.Get("Authorization")
			if !strings.HasPrefix(hdr, "Bearer ") {
				httpx.WriteError(w, http.StatusUnauthorized, "UNAUTHORIZED", "missing bearer token")
				return
			}
			tokenStr := strings.TrimSpace(strings.TrimPrefix(hdr, "Bearer "))
			principal, err := tm.ParseAccessToken(tokenStr)
			if err != nil {
				httpx.WriteError(w, http.StatusUnauthorized, "INVALID_TOKEN", "invalid or expired access token")
				return
			}

			// SuperAdmin may switch company scope via X-Company-ID; all other roles are locked to token CompanyID.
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
