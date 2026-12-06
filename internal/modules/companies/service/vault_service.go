package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"smart-attendance/internal/modules/companies/domain"
	"smart-attendance/internal/modules/companies/repository"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/vault"
)

type VaultService struct {
	companies repository.CompanyRepository
	repo      repository.VaultRepository
	cipher    *vault.SecretCipher
	resolver  *vault.Resolver
	bus       events.Bus
	migMu     sync.Mutex
	migJobs   map[string]domain.VaultMigrationJob
}

func NewVaultService(
	companies repository.CompanyRepository,
	repo repository.VaultRepository,
	cipher *vault.SecretCipher,
	resolver *vault.Resolver,
	bus events.Bus,
) *VaultService {
	return &VaultService{
		companies: companies,
		repo:      repo,
		cipher:    cipher,
		resolver:  resolver,
		bus:       bus,
		migJobs:   make(map[string]domain.VaultMigrationJob),
	}
}

func providerLabel(p vault.Provider) string {
	switch p {
	case vault.ProviderR2:
		return "Cloudflare R2"
	case vault.ProviderGoogleDrive:
		return "Google Drive"
	case vault.ProviderOneDrive:
		return "Microsoft OneDrive"
	default:
		return "Built-in Storage"
	}
}

func strVal(m map[string]any, key string) string {
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	s, ok := v.(string)
	if !ok {
		return fmt.Sprint(v)
	}
	return strings.TrimSpace(s)
}

func strMapVal(m map[string]string, key string) string {
	if m == nil {
		return ""
	}
	return strings.TrimSpace(m[key])
}

func sha256Str(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func (s *VaultService) buildStore(rec domain.VaultConfigRecord) (vault.FileStore, error) {
	if rec.Provider == vault.ProviderBuiltin {
		return s.resolver.Builtin(), nil
	}
	if rec.EncryptedSecrets == nil {
		return nil, &vault.VaultError{Code: vault.ErrValidation, StatusCode: http.StatusBadRequest, Provider: rec.Provider, Message: "Vault credentials not configured"}
	}
	var secrets map[string]string
	if err := s.cipher.DecryptJSON(*rec.EncryptedSecrets, &secrets); err != nil {
		return nil, &vault.VaultError{Code: vault.ErrBadCredentials, StatusCode: http.StatusBadGateway, Provider: rec.Provider, Message: "Unable to decrypt provider credentials"}
	}
	return s.resolver.Resolve(rec.CompanyID, rec.Provider, rec.ConfigVersion, func() (vault.FileStore, error) {
		switch rec.Provider {
		case vault.ProviderR2:
			return vault.NewR2Store(vault.R2Config{
				AccountID:      strVal(rec.Config, "accountId"),
				BucketName:     strVal(rec.Config, "bucketName"),
				CustomEndpoint: strVal(rec.Config, "customEndpoint"),
				KeyPrefix:      strVal(rec.Config, "keyPrefix"),
				AccessKeyID:    strMapVal(secrets, "accessKeyId"),
				SecretKey:      strMapVal(secrets, "secretAccessKey"),
			}, nil), nil
		case vault.ProviderGoogleDrive:
			return vault.NewGoogleDriveStore(vault.GoogleDriveConfig{
				SharedDriveID:      strVal(rec.Config, "sharedDriveId"),
				RootFolderID:       strVal(rec.Config, "rootFolderId"),
				ServiceAccountJSON: strMapVal(secrets, "serviceAccountJson"),
			}, nil), nil
		case vault.ProviderOneDrive:
			return vault.NewOneDriveStore(vault.OneDriveConfig{
				TenantID:       strVal(rec.Config, "tenantId"),
				ClientID:       strVal(rec.Config, "clientId"),
				ClientSecret:   strMapVal(secrets, "clientSecret"),
				DriveID:        strVal(rec.Config, "driveId"),
				SiteID:         strVal(rec.Config, "siteId"),
				LibraryName:    strVal(rec.Config, "libraryName"),
				RootFolderPath: strVal(rec.Config, "rootFolderPath"),
			}, nil), nil
		default:
			return nil, &vault.VaultError{Code: vault.ErrValidation, StatusCode: http.StatusBadRequest, Message: "Unsupported provider"}
		}
	})
}

func (s *VaultService) toSummaryDTO(p vault.Provider, rec *domain.VaultConfigRecord, active vault.Provider) domain.VaultProviderSummary {
	if p == vault.ProviderBuiltin {
		return domain.VaultProviderSummary{
			Provider:      vault.ProviderBuiltin,
			Label:         providerLabel(vault.ProviderBuiltin),
			IsActive:      active == vault.ProviderBuiltin,
			IsConfigured:  true,
			CanActivate:   true,
			Config:        map[string]any{},
			ConfigVersion: 1,
		}
	}
	summary := domain.VaultProviderSummary{
		Provider: p,
		Label:    providerLabel(p),
		IsActive: active == p,
		Config:   map[string]any{},
	}
	if rec == nil {
		return summary
	}
	summary.Config = rec.Config
	summary.IsConfigured = rec.EncryptedSecrets != nil
	summary.CanActivate = summary.IsConfigured && rec.LastTestStatus == "ok" && rec.TestedConfigHash != "" && rec.TestedConfigHash == rec.ConfigHash
	summary.LastTestAtUTC = rec.LastTestAtUTC
	if rec.LastTestStatus != "" {
		st := rec.LastTestStatus
		summary.LastTestStatus = &st
	}
	if rec.LastTestMessage != "" {
		msg := rec.LastTestMessage
		summary.LastTestMessage = &msg
	}
	summary.ConfigVersion = rec.ConfigVersion
	t := rec.UpdatedAtUTC
	summary.UpdatedAtUTC = &t
	if rec.UpdatedByName != "" {
		nm := rec.UpdatedByName
		summary.UpdatedByName = &nm
	}
	if rec.EncryptedSecrets != nil {
		var dec map[string]string
		if err := s.cipher.DecryptJSON(*rec.EncryptedSecrets, &dec); err == nil {
			switch p {
			case vault.ProviderR2:
				ak := strMapVal(dec, "accessKeyId")
				sk := strMapVal(dec, "secretAccessKey")
				summary.SecretStatus.HasAccessKeyID = ak != ""
				summary.SecretStatus.AccessKeyIDMasked = vault.MaskSecretTail(ak)
				summary.SecretStatus.HasSecretAccessKey = sk != ""
				summary.SecretStatus.SecretAccessKeyMasked = vault.MaskSecretTail(sk)
			case vault.ProviderGoogleDrive:
				sa := strMapVal(dec, "serviceAccountJson")
				summary.SecretStatus.HasServiceAccountJSON = sa != ""
				summary.SecretStatus.ServiceAccountEmail = strVal(rec.Config, "serviceAccountEmail")
				if summary.SecretStatus.HasServiceAccountJSON {
					summary.SecretStatus.ServiceAccountJSONMask = "SA:" + summary.SecretStatus.ServiceAccountEmail
				}
			case vault.ProviderOneDrive:
				cs := strMapVal(dec, "clientSecret")
				summary.SecretStatus.HasClientSecret = cs != ""
				summary.SecretStatus.ClientSecretMasked = vault.MaskSecretTail(cs)
			}
		}
	}
	return summary
}

func (s *VaultService) GetOverview(ctx context.Context, company domain.Company) (domain.VaultOverview, error) {
	configs, err := s.repo.ListVaultConfigs(ctx, company.ID)
	if err != nil {
		return domain.VaultOverview{}, err
	}
	byProvider := make(map[vault.Provider]*domain.VaultConfigRecord, len(configs))
	active := vault.ProviderBuiltin
	for i := range configs {
		c := &configs[i]
		byProvider[c.Provider] = c
		if c.IsActive {
			active = c.Provider
		}
	}
	docs, err := s.repo.ListStoredDocuments(ctx, company.ID)
	if err != nil {
		return domain.VaultOverview{}, err
	}
	var totalBytes int64
	for _, d := range docs {
		totalBytes += d.SizeBytes
	}
	health := "connected"
	var lastTestAt *time.Time
	var lastStatus *string
	var lastMsg *string
	if active == vault.ProviderBuiltin {
		m := "Built-in local storage active"
		st := "ok"
		lastStatus = &st
		lastMsg = &m
	} else if cfg, ok := byProvider[active]; ok {
		lastTestAt = cfg.LastTestAtUTC
		if cfg.LastTestStatus != "" {
			st := cfg.LastTestStatus
			lastStatus = &st
		}
		if cfg.LastTestMessage != "" {
			m := cfg.LastTestMessage
			lastMsg = &m
		}
		if cfg.LastTestStatus == "ok" {
			health = "connected"
		} else if cfg.LastTestStatus == "error" {
			health = "error"
		} else {
			health = "not_configured"
		}
	} else {
		health = "not_configured"
	}

	providers := make([]domain.VaultProviderSummary, 0, 4)
	for _, p := range []vault.Provider{vault.ProviderBuiltin, vault.ProviderR2, vault.ProviderGoogleDrive, vault.ProviderOneDrive} {
		providers = append(providers, s.toSummaryDTO(p, byProvider[p], active))
	}
	code := company.Code
	if code == "" {
		code = strings.ToUpper(company.Slug)
	}
	return domain.VaultOverview{
		CompanyID:        company.ID,
		CompanyName:      company.Name,
		CompanyCode:      code,
		FeatureEnabled:   company.FeatureFlags["documentVault"],
		ActiveProvider:   active,
		ConnectionHealth: health,
		LastTestAtUTC:    lastTestAt,
		LastTestStatus:   lastStatus,
		LastTestMessage:  lastMsg,
		Stats:            domain.VaultStats{FilesCount: len(docs), TotalSizeBytes: totalBytes},
		Providers:        providers,
	}, nil
}

func (s *VaultService) SaveProviderConfig(ctx context.Context, company domain.Company, provider vault.Provider, body map[string]any, actor security.Principal) (domain.VaultProviderSummary, error) {
	configs, err := s.repo.ListVaultConfigs(ctx, company.ID)
	if err != nil {
		return domain.VaultProviderSummary{}, err
	}
	active := vault.ProviderBuiltin
	var existing *domain.VaultConfigRecord
	for i := range configs {
		if configs[i].IsActive {
			active = configs[i].Provider
		}
		if configs[i].Provider == provider {
			existing = &configs[i]
		}
	}
	prevSecrets := map[string]string{}
	if existing != nil && existing.EncryptedSecrets != nil {
		_ = s.cipher.DecryptJSON(*existing.EncryptedSecrets, &prevSecrets)
	}

	nextConfig := map[string]any{}
	nextSecrets := map[string]string{}

	switch provider {
	case vault.ProviderBuiltin:
	case vault.ProviderR2:
		accountID := strVal(body, "accountId")
		bucket := strVal(body, "bucketName")
		endpoint := strVal(body, "customEndpoint")
		prefix := strVal(body, "keyPrefix")
		if accountID == "" || bucket == "" {
			return domain.VaultProviderSummary{}, &vault.VaultError{Code: vault.ErrValidation, StatusCode: http.StatusBadRequest, Provider: provider, Message: "Account ID and Bucket name are required"}
		}
		if endpoint != "" {
			u, err := url.Parse(endpoint)
			if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
				return domain.VaultProviderSummary{}, &vault.VaultError{Code: vault.ErrValidation, StatusCode: http.StatusBadRequest, Provider: provider, Message: "Custom endpoint must be a valid URL"}
			}
		}
		ak := strVal(body, "accessKeyId")
		if ak == "" {
			ak = prevSecrets["accessKeyId"]
		}
		sk := strVal(body, "secretAccessKey")
		if sk == "" {
			sk = prevSecrets["secretAccessKey"]
		}
		if ak == "" || sk == "" {
			return domain.VaultProviderSummary{}, &vault.VaultError{Code: vault.ErrValidation, StatusCode: http.StatusBadRequest, Provider: provider, Message: "Access Key ID and Secret Access Key are required"}
		}
		nextConfig["accountId"] = accountID
		nextConfig["bucketName"] = bucket
		if endpoint != "" {
			nextConfig["customEndpoint"] = endpoint
		}
		if prefix != "" {
			nextConfig["keyPrefix"] = prefix
		}
		nextSecrets["accessKeyId"] = ak
		nextSecrets["secretAccessKey"] = sk
	case vault.ProviderGoogleDrive:
		sharedDrive := strVal(body, "sharedDriveId")
		rootFolder := strVal(body, "rootFolderId")
		if sharedDrive == "" {
			return domain.VaultProviderSummary{}, &vault.VaultError{Code: vault.ErrValidation, StatusCode: http.StatusBadRequest, Provider: provider, Message: "Google Shared Drive ID is required"}
		}
		saJSON := strVal(body, "serviceAccountJson")
		if saJSON == "" {
			saJSON = prevSecrets["serviceAccountJson"]
		}
		var sa struct {
			ClientEmail string `json:"client_email"`
			PrivateKey  string `json:"private_key"`
		}
		if err := json.Unmarshal([]byte(saJSON), &sa); err != nil || sa.ClientEmail == "" || sa.PrivateKey == "" {
			return domain.VaultProviderSummary{}, &vault.VaultError{Code: vault.ErrValidation, StatusCode: http.StatusBadRequest, Provider: provider, Message: "Valid Service Account JSON with client_email and private_key is required"}
		}
		nextConfig["authMode"] = "service_account"
		nextConfig["sharedDriveId"] = sharedDrive
		nextConfig["serviceAccountEmail"] = sa.ClientEmail
		if rootFolder != "" {
			nextConfig["rootFolderId"] = rootFolder
		}
		nextSecrets["serviceAccountJson"] = saJSON
	case vault.ProviderOneDrive:
		tenantID := strVal(body, "tenantId")
		clientID := strVal(body, "clientId")
		driveID := strVal(body, "driveId")
		siteID := strVal(body, "siteId")
		libraryName := strVal(body, "libraryName")
		rootPath := strVal(body, "rootFolderPath")
		if tenantID == "" || clientID == "" || (driveID == "" && siteID == "") {
			return domain.VaultProviderSummary{}, &vault.VaultError{Code: vault.ErrValidation, StatusCode: http.StatusBadRequest, Provider: provider, Message: "Tenant ID, Client ID, and Drive ID or Site ID are required"}
		}
		cs := strVal(body, "clientSecret")
		if cs == "" {
			cs = prevSecrets["clientSecret"]
		}
		if cs == "" {
			return domain.VaultProviderSummary{}, &vault.VaultError{Code: vault.ErrValidation, StatusCode: http.StatusBadRequest, Provider: provider, Message: "Client Secret is required"}
		}
		nextConfig["tenantId"] = tenantID
		nextConfig["clientId"] = clientID
		if driveID != "" {
			nextConfig["driveId"] = driveID
		}
		if siteID != "" {
			nextConfig["siteId"] = siteID
		}
		if libraryName != "" {
			nextConfig["libraryName"] = libraryName
		}
		if rootPath != "" {
			nextConfig["rootFolderPath"] = rootPath
		}
		nextSecrets["clientSecret"] = cs
	default:
		return domain.VaultProviderSummary{}, &vault.VaultError{Code: vault.ErrValidation, StatusCode: http.StatusBadRequest, Message: "Unsupported vault provider"}
	}

	hashInput, _ := json.Marshal(map[string]any{"provider": provider, "config": nextConfig, "secrets": nextSecrets})
	cfgHash := sha256Str(string(hashInput))
	var encBlob *vault.EncryptedBlob
	if provider != vault.ProviderBuiltin {
		blob, err := s.cipher.EncryptJSON(nextSecrets)
		if err != nil {
			return domain.VaultProviderSummary{}, err
		}
		encBlob = &blob
	}
	now := time.Now().UTC()
	rec := domain.VaultConfigRecord{
		ID:               "vault-" + id.MustNewV7(),
		CompanyID:        company.ID,
		Provider:         provider,
		IsActive:         existing != nil && existing.IsActive,
		Config:           nextConfig,
		EncryptedSecrets: encBlob,
		ConfigHash:       cfgHash,
		ConfigVersion:    1,
		UpdatedBy:        actor.UserID,
		UpdatedByName:    actor.FullName,
		UpdatedAtUTC:     now,
	}
	if existing != nil {
		rec.ID = existing.ID
		rec.ConfigVersion = existing.ConfigVersion + 1
		if existing.ConfigHash == cfgHash {
			rec.LastTestAtUTC = existing.LastTestAtUTC
			rec.LastTestStatus = existing.LastTestStatus
			rec.LastTestMessage = existing.LastTestMessage
			rec.TestedConfigHash = existing.TestedConfigHash
		}
	}
	if err := s.repo.UpsertVaultConfig(ctx, rec); err != nil {
		return domain.VaultProviderSummary{}, err
	}
	s.resolver.InvalidateCompany(company.ID)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          "document_vault.saved",
		CompanyID:     company.ID,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "document_vault",
		TargetID:      rec.ID,
		Summary:       fmt.Sprintf("Saved %s configuration for %s", providerLabel(provider), company.Name),
		After:         map[string]any{"provider": provider, "config": nextConfig, "configVersion": rec.ConfigVersion},
		OccurredAtUTC: now,
	})
	return s.toSummaryDTO(provider, &rec, active), nil
}

func (s *VaultService) TestConnection(ctx context.Context, company domain.Company, provider vault.Provider, actor security.Principal) (bool, string, domain.VaultProviderSummary, error) {
	configs, err := s.repo.ListVaultConfigs(ctx, company.ID)
	if err != nil {
		return false, "", domain.VaultProviderSummary{}, err
	}
	active := vault.ProviderBuiltin
	var rec *domain.VaultConfigRecord
	for i := range configs {
		if configs[i].IsActive {
			active = configs[i].Provider
		}
		if configs[i].Provider == provider {
			rec = &configs[i]
		}
	}
	now := time.Now().UTC()
	if rec == nil && provider == vault.ProviderBuiltin {
		r := domain.VaultConfigRecord{
			ID: "vault-" + id.MustNewV7(), CompanyID: company.ID, Provider: vault.ProviderBuiltin,
			IsActive: active == vault.ProviderBuiltin, Config: map[string]any{}, ConfigHash: sha256Str("builtin"),
			ConfigVersion: 1, UpdatedBy: actor.UserID, UpdatedByName: actor.FullName, UpdatedAtUTC: now,
		}
		rec = &r
	}
	if rec == nil {
		return false, "", domain.VaultProviderSummary{}, domain.ErrVaultNotFound
	}
	st, err := s.buildStore(*rec)
	ok := false
	msg := ""
	if err != nil {
		msg = err.Error()
	} else {
		pingMsg, pingErr := st.Ping(ctx)
		if pingErr != nil {
			msg = pingErr.Error()
		} else {
			ok = true
			msg = pingMsg
		}
	}
	rec.LastTestAtUTC = &now
	if ok {
		rec.LastTestStatus = "ok"
		rec.TestedConfigHash = rec.ConfigHash
	} else {
		rec.LastTestStatus = "error"
		rec.TestedConfigHash = ""
	}
	rec.LastTestMessage = msg
	rec.UpdatedAtUTC = now
	if err := s.repo.UpsertVaultConfig(ctx, *rec); err != nil {
		return false, "", domain.VaultProviderSummary{}, err
	}
	return ok, msg, s.toSummaryDTO(provider, rec, active), nil
}

func (s *VaultService) ActivateProvider(ctx context.Context, company domain.Company, provider vault.Provider, actor security.Principal) (domain.VaultOverview, error) {
	configs, err := s.repo.ListVaultConfigs(ctx, company.ID)
	if err != nil {
		return domain.VaultOverview{}, err
	}
	now := time.Now().UTC()
	if provider != vault.ProviderBuiltin {
		var target *domain.VaultConfigRecord
		for i := range configs {
			if configs[i].Provider == provider {
				target = &configs[i]
				break
			}
		}
		if target == nil || target.LastTestStatus != "ok" || target.TestedConfigHash != target.ConfigHash {
			return domain.VaultOverview{}, domain.ErrVaultTestRequired
		}
	}
	hasTarget := false
	for _, c := range configs {
		if c.Provider == provider {
			hasTarget = true
		}
		if c.IsActive != (c.Provider == provider) {
			c.IsActive = c.Provider == provider
			c.UpdatedAtUTC = now
			c.UpdatedBy = actor.UserID
			c.UpdatedByName = actor.FullName
			if err := s.repo.UpsertVaultConfig(ctx, c); err != nil {
				return domain.VaultOverview{}, err
			}
		}
	}
	if !hasTarget && provider == vault.ProviderBuiltin {
		_ = s.repo.UpsertVaultConfig(ctx, domain.VaultConfigRecord{
			ID: "vault-" + id.MustNewV7(), CompanyID: company.ID, Provider: vault.ProviderBuiltin,
			IsActive: true, Config: map[string]any{}, ConfigHash: sha256Str("builtin"),
			TestedConfigHash: sha256Str("builtin"), LastTestStatus: "ok", LastTestAtUTC: &now,
			LastTestMessage: "Built-in storage active.", ConfigVersion: 1,
			UpdatedBy: actor.UserID, UpdatedByName: actor.FullName, UpdatedAtUTC: now,
		})
	}
	s.resolver.InvalidateCompany(company.ID)
	return s.GetOverview(ctx, company)
}

func (s *VaultService) ClearProviderConfig(ctx context.Context, company domain.Company, provider vault.Provider, actor security.Principal) (domain.VaultOverview, error) {
	if provider == vault.ProviderBuiltin {
		return domain.VaultOverview{}, domain.ErrVaultActiveProvider
	}
	existing, err := s.repo.GetVaultConfig(ctx, company.ID, provider)
	if errors.Is(err, domain.ErrVaultNotFound) {
		return s.GetOverview(ctx, company)
	}
	if err != nil {
		return domain.VaultOverview{}, err
	}
	if existing.IsActive {
		return domain.VaultOverview{}, domain.ErrVaultActiveProvider
	}
	if err := s.repo.DeleteVaultConfig(ctx, company.ID, provider); err != nil {
		return domain.VaultOverview{}, err
	}
	s.resolver.InvalidateCompany(company.ID)
	_ = actor
	return s.GetOverview(ctx, company)
}

func (s *VaultService) GetMigrationStatus(companyID string, active vault.Provider) domain.VaultMigrationJob {
	s.migMu.Lock()
	defer s.migMu.Unlock()
	if j, ok := s.migJobs[companyID]; ok {
		return j
	}
	return domain.VaultMigrationJob{
		ID:             "mig-" + companyID,
		CompanyID:      companyID,
		SourceFilter:   "all_non_active",
		TargetProvider: active,
		Status:         "idle",
		Note:           "Phase 2 resumable migration framework ready: copy -> verify checksum -> update metadata (source preserved).",
	}
}
