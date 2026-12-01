package memory

import (
	"context"
	"sort"
	"sync"

	"smart-attendance/internal/modules/hello/domain"
	"smart-attendance/internal/platform/tenant"
)

type HelloRepo struct {
	mu    sync.RWMutex
	items []domain.Greeting
}

func NewHelloRepo() *HelloRepo {
	return &HelloRepo{}
}

func (r *HelloRepo) Create(ctx context.Context, g domain.Greeting) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	g.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.items = append(r.items, g)
	return nil
}

func (r *HelloRepo) List(ctx context.Context) ([]domain.Greeting, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.Greeting
	for _, g := range r.items {
		if g.CompanyID == cid {
			out = append(out, g)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAtUTC.After(out[j].CreatedAtUTC)
	})
	return out, nil
}
