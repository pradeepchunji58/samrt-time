package memory

import (
	"context"
	"sync"

	"smart-attendance/internal/modules/setup/domain"
)

type DraftRepo struct {
	mu    sync.RWMutex
	items map[string]domain.WizardDraftRecord
}

func NewDraftRepo() *DraftRepo {
	return &DraftRepo{items: make(map[string]domain.WizardDraftRecord)}
}

func (r *DraftRepo) Get(_ context.Context, key string) (domain.WizardDraftRecord, bool, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	rec, ok := r.items[key]
	return rec, ok, nil
}

func (r *DraftRepo) Save(_ context.Context, rec domain.WizardDraftRecord) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.items[rec.Key] = rec
	return nil
}
