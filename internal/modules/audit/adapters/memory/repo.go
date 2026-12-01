package memory

import (
	"context"
	"sync"

	"smart-attendance/internal/modules/audit/domain"
	memquery "smart-attendance/internal/platform/adapters/memory"
	"smart-attendance/internal/platform/query"
	"smart-attendance/internal/platform/tenant"
)

type AuditRepo struct {
	mu    sync.RWMutex
	items []domain.AuditEntry
}

func NewAuditRepo() *AuditRepo {
	return &AuditRepo{}
}

func (r *AuditRepo) Append(ctx context.Context, entry domain.AuditEntry) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	entry.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.items = append(r.items, entry)
	return nil
}

func (r *AuditRepo) Query(ctx context.Context, opts query.Options) (query.PageResult[domain.AuditEntry], error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return query.PageResult[domain.AuditEntry]{}, err
	}
	r.mu.RLock()
	scoped := make([]domain.AuditEntry, 0, len(r.items))
	for _, it := range r.items {
		if it.CompanyID == cid {
			scoped = append(scoped, it)
		}
	}
	r.mu.RUnlock()

	if len(opts.Sort) == 0 {
		opts.Sort = []query.Sort{
			{Field: "occurredAtUtc", Direction: query.SortDesc},
			{Field: "id", Direction: query.SortDesc},
		}
	}

	return memquery.Apply(scoped, opts, func(e domain.AuditEntry, field string) (any, bool) {
		switch field {
		case "id":
			return e.ID, true
		case "action":
			return e.Action, true
		case "targetType":
			return e.TargetType, true
		case "actorUserId":
			return e.ActorUserID, true
		case "occurredAtUtc":
			return e.OccurredAtUTC, true
		default:
			return nil, false
		}
	}, func(e domain.AuditEntry) string { return e.ID })
}
