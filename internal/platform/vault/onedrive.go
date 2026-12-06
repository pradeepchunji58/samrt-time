package vault

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

type OneDriveConfig struct {
	TenantID       string
	ClientID       string
	ClientSecret   string
	DriveID        string
	SiteID         string
	LibraryName    string
	RootFolderPath string
}

type OneDriveStore struct {
	cfg             OneDriveConfig
	client          *http.Client
	mu              sync.Mutex
	token           string
	tokenExpiry     time.Time
	resolvedDriveID string
}

func NewOneDriveStore(cfg OneDriveConfig, client *http.Client) *OneDriveStore {
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	return &OneDriveStore{
		cfg:             cfg,
		client:          client,
		resolvedDriveID: strings.TrimSpace(cfg.DriveID),
	}
}

func (s *OneDriveStore) Provider() Provider { return ProviderOneDrive }

func (s *OneDriveStore) accessToken(ctx context.Context) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.token != "" && time.Now().Add(45*time.Second).Before(s.tokenExpiry) {
		return s.token, nil
	}
	form := url.Values{}
	form.Set("client_id", s.cfg.ClientID)
	form.Set("client_secret", s.cfg.ClientSecret)
	form.Set("scope", "https://graph.microsoft.com/.default")
	form.Set("grant_type", "client_credentials")

	tokenURL := fmt.Sprintf("https://login.microsoftonline.com/%s/oauth2/v2.0/token", url.PathEscape(s.cfg.TenantID))
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, tokenURL, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := s.client.Do(req)
	if err != nil {
		return "", &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderOneDrive, Retryable: true, Message: "Unable to reach Microsoft Entra token endpoint"}
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", MapHTTPFailure(ProviderOneDrive, resp.StatusCode, string(b))
	}
	var out struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil || out.AccessToken == "" {
		return "", &VaultError{Code: ErrBadCredentials, StatusCode: http.StatusBadGateway, Provider: ProviderOneDrive, Message: "Microsoft Graph access token missing"}
	}
	s.token = out.AccessToken
	if out.ExpiresIn <= 0 {
		out.ExpiresIn = 3500
	}
	s.tokenExpiry = time.Now().Add(time.Duration(out.ExpiresIn) * time.Second)
	return s.token, nil
}

func (s *OneDriveStore) resolveDrive(ctx context.Context, tok string) (string, error) {
	if s.resolvedDriveID != "" {
		return s.resolvedDriveID, nil
	}
	if strings.TrimSpace(s.cfg.SiteID) == "" {
		return "", &VaultError{Code: ErrValidation, StatusCode: http.StatusBadRequest, Provider: ProviderOneDrive, Message: "OneDrive Drive ID or Site ID is required"}
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "https://graph.microsoft.com/v1.0/sites/"+url.PathEscape(s.cfg.SiteID)+"/drives?$select=id,name", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := s.client.Do(req)
	if err != nil {
		return "", &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderOneDrive, Retryable: true, Message: err.Error()}
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", MapHTTPFailure(ProviderOneDrive, resp.StatusCode, string(b))
	}
	var out struct {
		Value []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"value"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if len(out.Value) == 0 {
		return "", &VaultError{Code: ErrNotFound, StatusCode: http.StatusBadGateway, Provider: ProviderOneDrive, Message: "No document libraries found on SharePoint site"}
	}
	chosen := out.Value[0]
	for _, d := range out.Value {
		if strings.EqualFold(d.Name, s.cfg.LibraryName) {
			chosen = d
			break
		}
	}
	s.resolvedDriveID = chosen.ID
	return chosen.ID, nil
}

func (s *OneDriveStore) encodeGraphPath(rel string) string {
	root := strings.Trim(strings.TrimSpace(s.cfg.RootFolderPath), "/")
	combined := strings.TrimLeft(rel, "/")
	if root != "" {
		combined = root + "/" + combined
	}
	var segs []string
	for _, p := range strings.Split(combined, "/") {
		if p != "" {
			segs = append(segs, url.PathEscape(p))
		}
	}
	return strings.Join(segs, "/")
}

func (s *OneDriveStore) Put(ctx context.Context, in PutInput) (PutResult, error) {
	return WithRetry(ctx, 3, func() (PutResult, error) {
		tok, err := s.accessToken(ctx)
		if err != nil {
			return PutResult{}, err
		}
		driveID, err := s.resolveDrive(ctx, tok)
		if err != nil {
			return PutResult{}, err
		}
		ep := fmt.Sprintf("https://graph.microsoft.com/v1.0/drives/%s/root:/%s:/content", url.PathEscape(driveID), s.encodeGraphPath(in.Key))
		req, _ := http.NewRequestWithContext(ctx, http.MethodPut, ep, bytes.NewReader(in.Buffer))
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Content-Type", in.MimeType)
		resp, err := s.client.Do(req)
		if err != nil {
			return PutResult{}, &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderOneDrive, Retryable: true, Message: err.Error()}
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return PutResult{}, MapHTTPFailure(ProviderOneDrive, resp.StatusCode, string(b))
		}
		var out struct {
			ID string `json:"id"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return PutResult{ProviderRef: out.ID, SizeBytes: int64(len(in.Buffer))}, nil
	})
}

func (s *OneDriveStore) Get(ctx context.Context, providerRef string) ([]byte, error) {
	return WithRetry(ctx, 3, func() ([]byte, error) {
		tok, err := s.accessToken(ctx)
		if err != nil {
			return nil, err
		}
		driveID, err := s.resolveDrive(ctx, tok)
		if err != nil {
			return nil, err
		}
		ep := fmt.Sprintf("https://graph.microsoft.com/v1.0/drives/%s/items/%s/content", url.PathEscape(driveID), url.PathEscape(providerRef))
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ep, nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := s.client.Do(req)
		if err != nil {
			return nil, &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderOneDrive, Retryable: true, Message: err.Error()}
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return nil, MapHTTPFailure(ProviderOneDrive, resp.StatusCode, string(b))
		}
		return io.ReadAll(resp.Body)
	})
}

func (s *OneDriveStore) Delete(ctx context.Context, providerRef string) error {
	_, err := WithRetry(ctx, 3, func() (struct{}, error) {
		tok, err := s.accessToken(ctx)
		if err != nil {
			return struct{}{}, err
		}
		driveID, err := s.resolveDrive(ctx, tok)
		if err != nil {
			return struct{}{}, err
		}
		ep := fmt.Sprintf("https://graph.microsoft.com/v1.0/drives/%s/items/%s", url.PathEscape(driveID), url.PathEscape(providerRef))
		req, _ := http.NewRequestWithContext(ctx, http.MethodDelete, ep, nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := s.client.Do(req)
		if err != nil {
			return struct{}{}, &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderOneDrive, Retryable: true, Message: err.Error()}
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusNotFound {
			return struct{}{}, nil
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return struct{}{}, MapHTTPFailure(ProviderOneDrive, resp.StatusCode, string(b))
		}
		return struct{}{}, nil
	})
	return err
}

func (s *OneDriveStore) Ping(ctx context.Context) (string, error) {
	tok, err := s.accessToken(ctx)
	if err != nil {
		return "", err
	}
	driveID, err := s.resolveDrive(ctx, tok)
	if err != nil {
		return "", err
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("https://graph.microsoft.com/v1.0/drives/%s?$select=id,name,driveType", url.PathEscape(driveID)), nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := s.client.Do(req)
	if err != nil {
		return "", &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderOneDrive, Retryable: true, Message: err.Error()}
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", MapHTTPFailure(ProviderOneDrive, resp.StatusCode, string(b))
	}
	return fmt.Sprintf("Connected to Microsoft OneDrive (%s).", driveID), nil
}
