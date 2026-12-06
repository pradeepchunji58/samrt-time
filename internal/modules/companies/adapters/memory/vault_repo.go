package memory

import (
	"context"
	"sync"

	"smart-attendance/internal/modules/companies/domain"
	"smart-attendance/internal/platform/vault"
)

type VaultRepo struct {
	mu      sync.RWMutex
	configs map[string]domain.VaultConfigRecord
	docs    map[string]domain.StoredDocumentRecord
}

func NewVaultRepo() *VaultRepo {
	return &VaultRepo{
		configs: make(map[string]domain.VaultConfigRecord),
		docs:    make(map[string]domain.StoredDocumentRecord),
	}
}

func cfgKey(companyID string, provider vault.Provider) string {
	return companyID + "::" + string(provider)
}

func (r *VaultRepo) ListVaultConfigs(_ context.Context, companyID string) ([]domain.VaultConfigRecord, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.VaultConfigRecord
	for _, c := range r.configs {
		if c.CompanyID == companyID {
			out = append(out, c)
		}
	}
	return out, nil
}

func (r *VaultRepo) GetVaultConfig(_ context.Context, companyID string, provider vault.Provider) (domain.VaultConfigRecord, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	c, ok := r.configs[cfgKey(companyID, provider)]
	if !ok {
		return domain.VaultConfigRecord{}, domain.ErrVaultNotFound
	}
	return c, nil
}

func (r *VaultRepo) UpsertVaultConfig(_ context.Context, rec domain.VaultConfigRecord) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.configs[cfgKey(rec.CompanyID, rec.Provider)] = rec
	return nil
}

func (r *VaultRepo) DeleteVaultConfig(_ context.Context, companyID string, provider vault.Provider) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.configs, cfgKey(companyID, provider))
	return nil
}

func (r *VaultRepo) CreateStoredDocument(_ context.Context, doc domain.StoredDocumentRecord) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.docs[doc.ID] = doc
	return nil
}

func (r *VaultRepo) ListStoredDocuments(_ context.Context, companyID string) ([]domain.StoredDocumentRecord, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.StoredDocumentRecord
	for _, d := range r.docs {
		if d.CompanyID == companyID {
			out = append(out, d)
		}
	}
	return out, nil
}

func (r *VaultRepo) GetStoredDocumentByID(_ context.Context, companyID, id string) (domain.StoredDocumentRecord, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	d, ok := r.docs[id]
	if !ok || d.CompanyID != companyID {
		return domain.StoredDocumentRecord{}, domain.ErrVaultNotFound
	}
	return d, nil
}

func (r *VaultRepo) GetStoredDocumentByLegacyFileID(_ context.Context, companyID, legacyID string) (domain.StoredDocumentRecord, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, d := range r.docs {
		if d.CompanyID == companyID && d.LegacyFileID == legacyID {
			return d, nil
		}
	}
	return domain.StoredDocumentRecord{}, domain.ErrVaultNotFound
}

func (r *VaultRepo) UpdateStoredDocument(_ context.Context, doc domain.StoredDocumentRecord) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	existing, ok := r.docs[doc.ID]
	if !ok || existing.CompanyID != doc.CompanyID {
		return domain.ErrVaultNotFound
	}
	r.docs[doc.ID] = doc
	return nil
}
