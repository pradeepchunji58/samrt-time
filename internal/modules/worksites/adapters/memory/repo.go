package memory

import (
	"context"
	"sync"

	"smart-attendance/internal/modules/worksites/domain"
	"smart-attendance/internal/platform/tenant"
)

type WorkSiteRepo struct {
	mu    sync.RWMutex
	items map[string]domain.WorkSite
}

func NewWorkSiteRepo() *WorkSiteRepo {
	return &WorkSiteRepo{items: make(map[string]domain.WorkSite)}
}

func (r *WorkSiteRepo) Create(ctx context.Context, ws domain.WorkSite) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	ws.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.items[ws.ID] = ws
	return nil
}

func (r *WorkSiteRepo) GetByID(ctx context.Context, id string) (domain.WorkSite, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.WorkSite{}, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	ws, ok := r.items[id]
	if !ok || ws.CompanyID != cid {
		return domain.WorkSite{}, domain.ErrWorkSiteNotFound
	}
	return ws, nil
}

func (r *WorkSiteRepo) List(ctx context.Context) ([]domain.WorkSite, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.WorkSite
	for _, ws := range r.items {
		if ws.CompanyID == cid {
			out = append(out, ws)
		}
	}
	return out, nil
}
