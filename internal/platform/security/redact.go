package security

import (
	"log/slog"
	"os"
	"strings"
)

var sensitiveKeys = map[string]struct{}{
	"password":           {},
	"token":              {},
	"accesstoken":        {},
	"refreshtoken":       {},
	"nationalid":         {},
	"mobile":             {},
	"latitude":           {},
	"longitude":          {},
	"location":           {},
	"authorization":      {},
	"cookie":             {},
	"accesskeyid":        {},
	"secretaccesskey":    {},
	"serviceaccountjson": {},
	"clientsecret":       {},
	"encryptedsecrets":   {},
	"privatekey":         {},
}

// NewRedactingLogger builds an slog JSON logger that redacts passwords, tokens, national ID, and location.
func NewRedactingLogger() *slog.Logger {
	handler := slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: slog.LevelInfo,
		ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
			k := strings.ToLower(strings.ReplaceAll(a.Key, "_", ""))
			if _, blocked := sensitiveKeys[k]; blocked {
				return slog.String(a.Key, "[REDACTED]")
			}
			return a
		},
	})
	return slog.New(handler)
}
