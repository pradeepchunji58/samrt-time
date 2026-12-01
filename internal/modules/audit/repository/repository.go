package repository

import (
	"context"

	"smart-attendance/internal/modules/audit/domain"
	"smart-attendance/internal/platform/query"
)

type AuditRepository interface {
	Append(ctx context.Context, entry domain.AuditEntry) error
	Query(ctx context.Context, opts query.Options) (query.PageResult[domain.AuditEntry], error)
}
