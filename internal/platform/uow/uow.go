package uow

import "context"

// UnitOfWork executes repository operations inside an atomic transaction boundary
// without exposing database-driver session types to domain or service code.
type UnitOfWork interface {
	Do(ctx context.Context, fn func(ctx context.Context) error) error
}

// NoopUnitOfWork is used by in-memory adapters or single-node deployments.
type NoopUnitOfWork struct{}

func (NoopUnitOfWork) Do(ctx context.Context, fn func(ctx context.Context) error) error {
	return fn(ctx)
}
