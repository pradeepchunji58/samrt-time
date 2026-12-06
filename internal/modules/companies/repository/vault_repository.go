package repository

import (
	"context"

	"smart-attendance/internal/modules/companies/domain"
	"smart-attendance/internal/platform/vault"
)

type VaultRepository interface {
	ListVaultConfigs(ctx context.Context, companyID string) ([]domain.VaultConfigRecord, error)
	GetVaultConfig(ctx context.Context, companyID string, provider vault.Provider) (domain.VaultConfigRecord, error)
	UpsertVaultConfig(ctx context.Context, rec domain.VaultConfigRecord) error
	DeleteVaultConfig(ctx context.Context, companyID string, provider vault.Provider) error

	CreateStoredDocument(ctx context.Context, doc domain.StoredDocumentRecord) error
	ListStoredDocuments(ctx context.Context, companyID string) ([]domain.StoredDocumentRecord, error)
	GetStoredDocumentByID(ctx context.Context, companyID, id string) (domain.StoredDocumentRecord, error)
	GetStoredDocumentByLegacyFileID(ctx context.Context, companyID, legacyID string) (domain.StoredDocumentRecord, error)
	UpdateStoredDocument(ctx context.Context, doc domain.StoredDocumentRecord) error
}
