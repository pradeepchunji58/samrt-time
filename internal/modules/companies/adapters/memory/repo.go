package memory

import (
	"context"
	"slices"
	"strings"
	"sync"

	"smart-attendance/internal/modules/companies/domain"
)

type CompanyRepo struct {
	mu    sync.RWMutex
	items map[string]domain.Company
}

func NewCompanyRepo() *CompanyRepo {
	return &CompanyRepo{items: make(map[string]domain.Company)}
}

func cloneCompany(c domain.Company) domain.Company {
	c.WeekendDays = slices.Clone(c.WeekendDays)
	c.EnabledModules = slices.Clone(c.EnabledModules)
	c.Departments = slices.Clone(c.Departments)
	return c
}

func (r *CompanyRepo) Create(_ context.Context, c domain.Company) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, existing := range r.items {
		if existing.Slug == c.Slug {
			return domain.ErrDuplicateSlug
		}
	}
	r.items[c.ID] = cloneCompany(c)
	return nil
}

func (r *CompanyRepo) GetByID(_ context.Context, id string) (domain.Company, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	c, ok := r.items[id]
	if !ok {
		return domain.Company{}, domain.ErrCompanyNotFound
	}
	return cloneCompany(c), nil
}

func (r *CompanyRepo) GetBySlug(_ context.Context, slug string) (domain.Company, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	target := strings.ToLower(strings.TrimSpace(slug))
	for _, c := range r.items {
		if c.Slug == target {
			return cloneCompany(c), nil
		}
	}
	return domain.Company{}, domain.ErrCompanyNotFound
}

func (r *CompanyRepo) List(_ context.Context) ([]domain.Company, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]domain.Company, 0, len(r.items))
	for _, c := range r.items {
		out = append(out, cloneCompany(c))
	}
	return out, nil
}

func (r *CompanyRepo) Update(_ context.Context, c domain.Company) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.items[c.ID]; !ok {
		return domain.ErrCompanyNotFound
	}
	r.items[c.ID] = cloneCompany(c)
	return nil
}
