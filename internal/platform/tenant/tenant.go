package tenant

import (
	"context"
	"errors"
)

type ctxKey struct{}

var (
	ErrMissingCompanyScope = errors.New("missing companyId tenant scope in context")
	ErrCrossTenantAccess   = errors.New("cross-tenant access forbidden")
)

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
