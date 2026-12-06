package vault

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

type Provider string

const (
	ProviderBuiltin     Provider = "builtin"
	ProviderR2          Provider = "r2"
	ProviderGoogleDrive Provider = "google_drive"
	ProviderOneDrive    Provider = "onedrive"
)

const MaxUploadBytes = 2 * 1024 * 1024 // 2 MB

var AllowedMimes = map[string]bool{
	"application/pdf": true,
	"image/jpeg":      true,
	"image/png":       true,
	"image/webp":      true,
}

var ImageOnlyMimes = map[string]bool{
	"image/jpeg": true,
	"image/png":  true,
	"image/webp": true,
}

var executableExtensions = map[string]bool{
	".exe": true, ".dll": true, ".bat": true, ".cmd": true, ".sh": true, ".bash": true,
	".ps1": true, ".msi": true, ".com": true, ".scr": true, ".js": true, ".mjs": true,
	".cjs": true, ".vbs": true, ".jar": true, ".app": true, ".bin": true, ".elf": true,
	".php": true, ".py": true, ".rb": true,
}

type ErrorCode string

const (
	ErrBadCredentials   ErrorCode = "BAD_CREDENTIALS"
	ErrNotFound         ErrorCode = "NOT_FOUND"
	ErrPermissionDenied ErrorCode = "PERMISSION_DENIED"
	ErrRateLimit        ErrorCode = "RATE_LIMIT"
	ErrTimeout          ErrorCode = "TIMEOUT"
	ErrNetwork          ErrorCode = "NETWORK_ERROR"
	ErrProvider         ErrorCode = "PROVIDER_ERROR"
	ErrValidation       ErrorCode = "VALIDATION_ERROR"
	ErrActiveProvider   ErrorCode = "ACTIVE_PROVIDER"
	ErrTestRequired     ErrorCode = "TEST_REQUIRED"
	ErrFeatureDisabled  ErrorCode = "FEATURE_DISABLED"
)

type VaultError struct {
	Code       ErrorCode `json:"code"`
	StatusCode int       `json:"-"`
	Provider   Provider  `json:"provider,omitempty"`
	Message    string    `json:"error"`
	Retryable  bool      `json:"-"`
}

func (e *VaultError) Error() string {
	return e.Message
}

type EncryptedBlob struct {
	KeyVersion string `json:"keyVersion" bson:"keyVersion"`
	IV         string `json:"iv" bson:"iv"`
	Tag        string `json:"tag" bson:"tag"`
	Ciphertext string `json:"ciphertext" bson:"ciphertext"`
}

type PutInput struct {
	Key          string
	CompanyCode  string
	EmployeeID   string
	DocType      string
	OriginalName string
	MimeType     string
	Buffer       []byte
}

type PutResult struct {
	ProviderRef string
	SizeBytes   int64
}

type FileStore interface {
	Provider() Provider
	Put(ctx context.Context, in PutInput) (PutResult, error)
	Get(ctx context.Context, providerRef string) ([]byte, error)
	Delete(ctx context.Context, providerRef string) error
	Ping(ctx context.Context) (string, error)
}

// SecretCipher provides AES-256-GCM secret encryption with versioned keys for rotation.
type SecretCipher struct {
	keys          map[string][32]byte
	activeVersion string
}

func parseKeyMaterial(raw string) [32]byte {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) == 64 {
		if b, err := hex.DecodeString(trimmed); err == nil && len(b) == 32 {
			var out [32]byte
			copy(out[:], b)
			return out
		}
	}
	if b, err := base64.StdEncoding.DecodeString(trimmed); err == nil && len(b) == 32 {
		var out [32]byte
		copy(out[:], b)
		return out
	}
	return sha256.Sum256([]byte("smart-attendance-vault:" + trimmed))
}

func NewSecretCipherFromEnv() *SecretCipher {
	ring := make(map[string]string)
	for _, envPair := range os.Environ() {
		idx := strings.IndexByte(envPair, '=')
		if idx <= 0 {
			continue
		}
		k, v := envPair[:idx], envPair[idx+1:]
		if strings.HasPrefix(k, "DOCUMENT_VAULT_MASTER_KEY_") && strings.TrimSpace(v) != "" {
			ver := strings.ToLower(strings.TrimPrefix(k, "DOCUMENT_VAULT_MASTER_KEY_"))
			ring[ver] = strings.TrimSpace(v)
		}
	}
	activeVer := strings.TrimSpace(os.Getenv("DOCUMENT_VAULT_ACTIVE_KEY_VERSION"))
	if activeVer == "" {
		activeVer = "v1"
	}
	if primary := strings.TrimSpace(os.Getenv("DOCUMENT_VAULT_MASTER_KEY")); primary != "" {
		if _, exists := ring[activeVer]; !exists {
			ring[activeVer] = primary
		}
		if _, exists := ring["v1"]; !exists {
			ring["v1"] = primary
		}
	}
	if len(ring) == 0 {
		fallback := strings.TrimSpace(os.Getenv("DATA_ENCRYPTION_KEY"))
		if fallback == "" {
			fallback = "dev-document-vault-key-change-in-production"
		}
		ring[activeVer] = fallback
	}
	return NewSecretCipher(ring, activeVer)
}

func NewSecretCipher(ring map[string]string, activeVersion string) *SecretCipher {
	keys := make(map[string][32]byte, len(ring))
	for ver, mat := range ring {
		if strings.TrimSpace(mat) != "" {
			keys[ver] = parseKeyMaterial(mat)
		}
	}
	if _, ok := keys[activeVersion]; !ok {
		for ver := range keys {
			activeVersion = ver
			break
		}
	}
	return &SecretCipher{keys: keys, activeVersion: activeVersion}
}

func (c *SecretCipher) EncryptJSON(v any) (EncryptedBlob, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return EncryptedBlob{}, err
	}
	key, ok := c.keys[c.activeVersion]
	if !ok {
		return EncryptedBlob{}, errors.New("vault encryption key unavailable")
	}
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return EncryptedBlob{}, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return EncryptedBlob{}, err
	}
	iv := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, iv); err != nil {
		return EncryptedBlob{}, err
	}
	sealed := gcm.Seal(nil, iv, raw, nil)
	tagSize := gcm.Overhead()
	ctLen := len(sealed) - tagSize
	return EncryptedBlob{
		KeyVersion: c.activeVersion,
		IV:         base64.StdEncoding.EncodeToString(iv),
		Tag:        base64.StdEncoding.EncodeToString(sealed[ctLen:]),
		Ciphertext: base64.StdEncoding.EncodeToString(sealed[:ctLen]),
	}, nil
}

func (c *SecretCipher) DecryptJSON(blob EncryptedBlob, dst any) error {
	key, ok := c.keys[blob.KeyVersion]
	if !ok {
		return fmt.Errorf("unknown vault key version %q", blob.KeyVersion)
	}
	iv, err := base64.StdEncoding.DecodeString(blob.IV)
	if err != nil {
		return err
	}
	tag, err := base64.StdEncoding.DecodeString(blob.Tag)
	if err != nil {
		return err
	}
	ct, err := base64.StdEncoding.DecodeString(blob.Ciphertext)
	if err != nil {
		return err
	}
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	combined := append(ct, tag...)
	plain, err := gcm.Open(nil, iv, combined, nil)
	if err != nil {
		return err
	}
	return json.Unmarshal(plain, dst)
}

func (c *SecretCipher) RotateBlob(blob EncryptedBlob) (EncryptedBlob, error) {
	var data map[string]any
	if err := c.DecryptJSON(blob, &data); err != nil {
		return EncryptedBlob{}, err
	}
	return c.EncryptJSON(data)
}

func DetectMagicMime(buf []byte) string {
	if len(buf) >= 4 && buf[0] == 0x25 && buf[1] == 0x50 && buf[2] == 0x44 && buf[3] == 0x46 {
		return "application/pdf"
	}
	if len(buf) >= 3 && buf[0] == 0xFF && buf[1] == 0xD8 && buf[2] == 0xFF {
		return "image/jpeg"
	}
	if len(buf) >= 8 && buf[0] == 0x89 && buf[1] == 0x50 && buf[2] == 0x4E && buf[3] == 0x47 &&
		buf[4] == 0x0D && buf[5] == 0x0A && buf[6] == 0x1A && buf[7] == 0x0A {
		return "image/png"
	}
	if len(buf) >= 12 && string(buf[0:4]) == "RIFF" && string(buf[8:12]) == "WEBP" {
		return "image/webp"
	}
	return ""
}

var invalidNameChars = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)
var invalidSegmentChars = regexp.MustCompile(`[^a-zA-Z0-9_-]+`)

func SanitizeFileName(name, mimeType string) string {
	base := filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	cleaned := strings.Trim(invalidNameChars.ReplaceAllString(base, "-"), ".-")
	if cleaned == "" {
		cleaned = "document"
	}
	ext := strings.ToLower(filepath.Ext(cleaned))
	if executableExtensions[ext] {
		cleaned = strings.TrimSuffix(cleaned, ext)
	}
	if filepath.Ext(cleaned) == "" {
		switch mimeType {
		case "application/pdf":
			cleaned += ".pdf"
		case "image/png":
			cleaned += ".png"
		case "image/webp":
			cleaned += ".webp"
		default:
			cleaned += ".jpg"
		}
	}
	if len(cleaned) > 120 {
		e := filepath.Ext(cleaned)
		cleaned = cleaned[:120-len(e)] + e
	}
	return cleaned
}

func ValidateUpload(buf []byte, mimeType, originalName string, imagesOnly bool) (string, string, error) {
	if len(buf) == 0 {
		return "", "", &VaultError{Code: ErrValidation, StatusCode: http.StatusBadRequest, Message: "Uploaded file cannot be empty"}
	}
	if len(buf) > MaxUploadBytes {
		return "", "", &VaultError{Code: ErrValidation, StatusCode: http.StatusRequestEntityTooLarge, Message: "File exceeds maximum allowed size of 2 MB"}
	}
	cleanMime := strings.ToLower(strings.TrimSpace(mimeType))
	if cleanMime == "image/jpg" {
		cleanMime = "image/jpeg"
	}
	allowed := AllowedMimes
	if imagesOnly {
		allowed = ImageOnlyMimes
	}
	if !allowed[cleanMime] {
		return "", "", &VaultError{Code: ErrValidation, StatusCode: http.StatusUnsupportedMediaType, Message: fmt.Sprintf("Unsupported file type %q. Allowed: PDF, JPEG, PNG, WEBP", mimeType)}
	}
	ext := strings.ToLower(filepath.Ext(filepath.Base(strings.ReplaceAll(originalName, "\\", "/"))))
	if executableExtensions[ext] {
		return "", "", &VaultError{Code: ErrValidation, StatusCode: http.StatusUnsupportedMediaType, Message: fmt.Sprintf("Executable or script files (%s) are not allowed", ext)}
	}
	magic := DetectMagicMime(buf)
	if magic == "" || magic != cleanMime {
		return "", "", &VaultError{Code: ErrValidation, StatusCode: http.StatusUnsupportedMediaType, Message: fmt.Sprintf("File content signature does not match declared type (%s)", cleanMime)}
	}
	return cleanMime, SanitizeFileName(originalName, cleanMime), nil
}

func BuildObjectKey(companyCode, employeeID, docType, fileID, originalName, mimeType string) string {
	seg := func(v, fallback string) string {
		s := strings.Trim(invalidSegmentChars.ReplaceAllString(strings.TrimSpace(v), "-"), "-")
		if s == "" {
			return fallback
		}
		return s
	}
	safeCode := strings.ToUpper(seg(companyCode, "COMP"))
	safeEmp := seg(employeeID, "emp")
	safeDoc := strings.ToLower(seg(docType, "document"))
	safeFile := SanitizeFileName(originalName, mimeType)
	return fmt.Sprintf("%s/%s/%s/%s-%s", safeCode, safeEmp, safeDoc, seg(fileID, "file"), safeFile)
}

func WithRetry[T any](ctx context.Context, attempts int, fn func() (T, error)) (T, error) {
	if attempts < 1 {
		attempts = 3
	}
	var zero T
	var lastErr error
	for i := 0; i < attempts; i++ {
		val, err := fn()
		if err == nil {
			return val, nil
		}
		lastErr = err
		var ve *VaultError
		if !errors.As(err, &ve) || !ve.Retryable || i == attempts-1 {
			return zero, err
		}
		backoff := time.Duration(150*(1<<i)) * time.Millisecond
		select {
		case <-ctx.Done():
			return zero, ctx.Err()
		case <-time.After(backoff):
		}
	}
	return zero, lastErr
}

func MapHTTPFailure(provider Provider, status int, detail string) *VaultError {
	msg := strings.TrimSpace(detail)
	if len(msg) > 220 {
		msg = msg[:220]
	}
	switch {
	case status == http.StatusUnauthorized:
		return &VaultError{Code: ErrBadCredentials, StatusCode: http.StatusBadGateway, Provider: provider, Message: fmt.Sprintf("%s credentials were rejected (HTTP 401): %s", provider, msg)}
	case status == http.StatusForbidden:
		return &VaultError{Code: ErrPermissionDenied, StatusCode: http.StatusBadGateway, Provider: provider, Message: fmt.Sprintf("%s denied permission (HTTP 403): %s", provider, msg)}
	case status == http.StatusNotFound:
		return &VaultError{Code: ErrNotFound, StatusCode: http.StatusBadGateway, Provider: provider, Message: fmt.Sprintf("%s target resource not found (HTTP 404): %s", provider, msg)}
	case status == http.StatusTooManyRequests:
		return &VaultError{Code: ErrRateLimit, StatusCode: http.StatusBadGateway, Provider: provider, Retryable: true, Message: fmt.Sprintf("%s rate limit exceeded (HTTP 429)", provider)}
	case status >= 500:
		return &VaultError{Code: ErrProvider, StatusCode: http.StatusBadGateway, Provider: provider, Retryable: true, Message: fmt.Sprintf("%s temporary error (HTTP %d)", provider, status)}
	default:
		return &VaultError{Code: ErrProvider, StatusCode: http.StatusBadGateway, Provider: provider, Message: fmt.Sprintf("%s error (HTTP %d): %s", provider, status, msg)}
	}
}

func HashBytesSHA256(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

func MaskSecretTail(s string) string {
	if len(s) <= 4 {
		if s == "" {
			return ""
		}
		return "****"
	}
	return "••••••••" + s[len(s)-4:]
}

func PrettyBytes(b int64) string {
	if b < 1024 {
		return fmt.Sprintf("%d B", b)
	}
	if b < 1024*1024 {
		return fmt.Sprintf("%.1f KB", float64(b)/1024)
	}
	return fmt.Sprintf("%.2f MB", float64(b)/(1024*1024))
}

type cachedEntry struct {
	configVersion int
	store         FileStore
}

// Resolver caches active and historical FileStore instances per company and invalidates on updates.
type Resolver struct {
	mu      sync.RWMutex
	cache   map[string]cachedEntry
	builtin FileStore
	cipher  *SecretCipher
}

func NewResolver(builtin FileStore, cipher *SecretCipher) *Resolver {
	return &Resolver{
		cache:   make(map[string]cachedEntry),
		builtin: builtin,
		cipher:  cipher,
	}
}

func (r *Resolver) InvalidateCompany(companyID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	prefix := companyID + ":"
	for k := range r.cache {
		if strings.HasPrefix(k, prefix) {
			delete(r.cache, k)
		}
	}
}

func (r *Resolver) Builtin() FileStore {
	return r.builtin
}

func (r *Resolver) Resolve(companyID string, provider Provider, configVersion int, build func() (FileStore, error)) (FileStore, error) {
	if provider == ProviderBuiltin {
		return r.builtin, nil
	}
	cacheKey := fmt.Sprintf("%s:%s", companyID, provider)
	r.mu.RLock()
	entry, ok := r.cache[cacheKey]
	r.mu.RUnlock()
	if ok && entry.configVersion == configVersion {
		return entry.store, nil
	}
	st, err := build()
	if err != nil {
		return nil, err
	}
	r.mu.Lock()
	r.cache[cacheKey] = cachedEntry{configVersion: configVersion, store: st}
	r.mu.Unlock()
	return st, nil
}

// Unused import guard helper cleanly referenced
var _ = bytes.NewReader
