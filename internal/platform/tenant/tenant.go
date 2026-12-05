package tenant

import (
	"context"
	"errors"
	"strings"
	"sync"
)

type ctxKey struct{}

var (
	ErrMissingCompanyScope = errors.New("missing companyId tenant scope in context")
	ErrCrossTenantAccess   = errors.New("cross-tenant access forbidden")
	ErrTenantNotConfigured = errors.New("tenant routing not configured")
)

// DedicatedDBConfig holds encrypted server-side DB routing settings and is never serialized to browser JSON.
type DedicatedDBConfig struct {
	Adapter         string `json:"adapter"`
	EncryptedURIRef string `json:"-"`
	DatabaseName    string `json:"databaseName,omitempty"`
}

// TenantRouteConfig describes safe public/internal routing metadata for a company.
type TenantRouteConfig struct {
	CompanyID     string            `json:"companyId"`
	CompanyCode   string            `json:"companyCode"`
	IsDemo        bool              `json:"isDemo"`
	UsesDedicated bool              `json:"usesDedicated"`
	DedicatedDB   DedicatedDBConfig `json:"-"`
}

// TenantResolver resolves a company's database routing configuration server-side.
type TenantResolver interface {
	ResolveByCompanyID(ctx context.Context, companyID string) (TenantRouteConfig, error)
	ResolveByCode(ctx context.Context, code string) (TenantRouteConfig, error)
}

type StaticTenantResolver struct {
	mu      sync.RWMutex
	byID    map[string]TenantRouteConfig
	byCode  map[string]string
}

func NewStaticTenantResolver(configs ...TenantRouteConfig) *StaticTenantResolver {
	r := &StaticTenantResolver{
		byID:   make(map[string]TenantRouteConfig),
		byCode: make(map[string]string),
	}
	for _, cfg := range configs {
		r.Register(cfg)
	}
	return r
}

func (r *StaticTenantResolver) Register(cfg TenantRouteConfig) {
	r.mu.Lock()
	defer r.mu.Unlock()
	cfg.CompanyCode = strings.ToUpper(strings.TrimSpace(cfg.CompanyCode))
	if cfg.DedicatedDB.EncryptedURIRef != "" {
		cfg.UsesDedicated = true
	}
	r.byID[cfg.CompanyID] = cfg
	if cfg.CompanyCode != "" {
		r.byCode[cfg.CompanyCode] = cfg.CompanyID
	}
}

func (r *StaticTenantResolver) ResolveByCompanyID(_ context.Context, companyID string) (TenantRouteConfig, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	cfg, ok := r.byID[strings.TrimSpace(companyID)]
	if !ok {
		return TenantRouteConfig{}, ErrTenantNotConfigured
	}
	return cfg, nil
}

func (r *StaticTenantResolver) ResolveByCode(_ context.Context, code string) (TenantRouteConfig, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	cid, ok := r.byCode[strings.ToUpper(strings.TrimSpace(code))]
	if !ok {
		return TenantRouteConfig{}, ErrTenantNotConfigured
	}
	return r.byID[cid], nil
}

// WithCompanyID attaches the verified tenant companyId to the request context.
func WithCompanyID(ctx context.Context, companyID string) context.Context {
	return context.WithValue(ctx, ctxKey{}, companyID)
}

// CompanyID extracts the scoped companyId from context.
func CompanyID(ctx context.Context) (string, bool) {
	v, ok := ctx.Value(ctxKey{}).(string)
	if !ok || v == "" {
		return "", false
	}
	return v, true
}

// RequireCompanyID enforces tenant isolation in one place for every repository and service query.
func RequireCompanyID(ctx context.Context) (string, error) {
	id, ok := CompanyID(ctx)
	if !ok {
		return "", ErrMissingCompanyScope
	}
	return id, nil
}

// AssertRecordOwned verifies a record belongs to the context's companyId before returning or mutating it.
func AssertRecordOwned(ctx context.Context, recordCompanyID string) error {
	cid, err := RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	if recordCompanyID != cid {
		return ErrCrossTenantAccess
	}
	return nil
}

// ScopedKey combines companyId and entity key so un-scoped lookups are structurally impossible.
type ScopedKey struct {
	CompanyID string
	ID        string
}

func NewScopedKey(ctx context.Context, id string) (ScopedKey, error) {
	cid, err := RequireCompanyID(ctx)
	if err != nil {
		return ScopedKey{}, err
	}
	if id == "" {
		return ScopedKey{}, errors.New("entity id is required")
	}
	return ScopedKey{CompanyID: cid, ID: id}, nil
}
