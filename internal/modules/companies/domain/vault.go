package domain

import (
	"errors"
	"time"

	"smart-attendance/internal/platform/vault"
)

var (
	ErrVaultForbidden       = errors.New("only SuperAdmin or CompanyAdmin can manage Document Vault settings")
	ErrVaultFeatureDisabled = errors.New("documentVault feature flag is disabled for this company")
	ErrVaultNotFound        = errors.New("document vault record not found")
	ErrVaultTestRequired    = errors.New("run a successful Test connection before activating provider")
	ErrVaultActiveProvider  = errors.New("cannot clear credentials for the active provider")
)

type VaultConfigRecord struct {
	ID               string               `json:"id" bson:"_id"`
	CompanyID        string               `json:"companyId" bson:"companyId"`
	Provider         vault.Provider       `json:"provider" bson:"provider"`
	IsActive         bool                 `json:"isActive" bson:"isActive"`
	Config           map[string]any       `json:"config" bson:"config"`
	EncryptedSecrets *vault.EncryptedBlob `json:"-" bson:"encryptedSecrets,omitempty"`
	ConfigHash       string               `json:"configHash" bson:"configHash"`
	LastTestAtUTC    *time.Time           `json:"lastTestAtUtc" bson:"lastTestAtUtc,omitempty"`
	LastTestStatus   string               `json:"lastTestStatus,omitempty" bson:"lastTestStatus,omitempty"`
	LastTestMessage  string               `json:"lastTestMessage,omitempty" bson:"lastTestMessage,omitempty"`
	TestedConfigHash string               `json:"testedConfigHash,omitempty" bson:"testedConfigHash,omitempty"`
	ConfigVersion    int                  `json:"configVersion" bson:"configVersion"`
	UpdatedBy        string               `json:"updatedBy,omitempty" bson:"updatedBy,omitempty"`
	UpdatedByName    string               `json:"updatedByName,omitempty" bson:"updatedByName,omitempty"`
	UpdatedAtUTC     time.Time            `json:"updatedAtUtc" bson:"updatedAtUtc"`
}

type StoredDocumentRecord struct {
	ID             string         `json:"id" bson:"_id"`
	LegacyFileID   string         `json:"legacyFileId,omitempty" bson:"legacyFileId,omitempty"`
	CompanyID      string         `json:"companyId" bson:"companyId"`
	EmployeeID     string         `json:"employeeId" bson:"employeeId"`
	DocType        string         `json:"docType" bson:"docType"`
	Provider       vault.Provider `json:"provider" bson:"provider"`
	ProviderRef    string         `json:"providerRef" bson:"providerRef"`
	VaultConfigID  string         `json:"vaultConfigId,omitempty" bson:"vaultConfigId,omitempty"`
	OriginalName   string         `json:"originalName" bson:"originalName"`
	SizeBytes      int64          `json:"sizeBytes" bson:"sizeBytes"`
	MimeType       string         `json:"mimeType" bson:"mimeType"`
	ChecksumSHA256 string         `json:"checksumSha256" bson:"checksumSha256"`
	UploaderUserID string         `json:"uploaderUserId" bson:"uploaderUserId"`
	UploadedAtUTC  time.Time      `json:"uploadedAtUtc" bson:"uploadedAtUtc"`
}

type VaultSecretStatus struct {
	HasAccessKeyID          bool   `json:"hasAccessKeyId,omitempty"`
	AccessKeyIDMasked       string `json:"accessKeyIdMasked,omitempty"`
	HasSecretAccessKey      bool   `json:"hasSecretAccessKey,omitempty"`
	SecretAccessKeyMasked   string `json:"secretAccessKeyMasked,omitempty"`
	HasServiceAccountJSON   bool   `json:"hasServiceAccountJson,omitempty"`
	ServiceAccountJSONMask  string `json:"serviceAccountJsonMasked,omitempty"`
	ServiceAccountEmail     string `json:"serviceAccountEmail,omitempty"`
	HasClientSecret         bool   `json:"hasClientSecret,omitempty"`
	ClientSecretMasked      string `json:"clientSecretMasked,omitempty"`
}

type VaultProviderSummary struct {
	Provider        vault.Provider    `json:"provider"`
	Label           string            `json:"label"`
	IsActive        bool              `json:"isActive"`
	IsConfigured    bool              `json:"isConfigured"`
	CanActivate     bool              `json:"canActivate"`
	Config          map[string]any    `json:"config"`
	SecretStatus    VaultSecretStatus `json:"secretStatus"`
	LastTestAtUTC   *time.Time        `json:"lastTestAtUtc"`
	LastTestStatus  *string           `json:"lastTestStatus"`
	LastTestMessage *string           `json:"lastTestMessage"`
	ConfigVersion   int               `json:"configVersion"`
	UpdatedAtUTC    *time.Time        `json:"updatedAtUtc"`
	UpdatedByName   *string           `json:"updatedByName,omitempty"`
}

type VaultStats struct {
	FilesCount     int   `json:"filesCount"`
	TotalSizeBytes int64 `json:"totalSizeBytes"`
}

type VaultOverview struct {
	CompanyID        string                 `json:"companyId"`
	CompanyName      string                 `json:"companyName"`
	CompanyCode      string                 `json:"companyCode"`
	FeatureEnabled   bool                   `json:"featureEnabled"`
	ActiveProvider   vault.Provider         `json:"activeProvider"`
	ConnectionHealth string                 `json:"connectionHealth"`
	LastTestAtUTC    *time.Time             `json:"lastTestAtUtc"`
	LastTestStatus   *string                `json:"lastTestStatus"`
	LastTestMessage  *string                `json:"lastTestMessage"`
	Stats            VaultStats             `json:"stats"`
	Providers        []VaultProviderSummary `json:"providers"`
}

type VaultMigrationJob struct {
	ID             string         `json:"id"`
	CompanyID      string         `json:"companyId"`
	SourceFilter   string         `json:"sourceFilter"`
	TargetProvider vault.Provider `json:"targetProvider"`
	Status         string         `json:"status"`
	TotalFiles     int            `json:"totalFiles"`
	CopiedFiles    int            `json:"copiedFiles"`
	VerifiedFiles  int            `json:"verifiedFiles"`
	SkippedFiles   int            `json:"skippedFiles"`
	FailedFiles    int            `json:"failedFiles"`
	StartedAtUTC   *time.Time     `json:"startedAtUtc"`
	FinishedAtUTC  *time.Time     `json:"finishedAtUtc"`
	StartedBy      string         `json:"startedBy,omitempty"`
	LastError      string         `json:"lastError,omitempty"`
	Note           string         `json:"note"`
}
