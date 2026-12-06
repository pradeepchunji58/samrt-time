package vault

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strings"
	"sync"
	"time"
)

type GoogleDriveConfig struct {
	SharedDriveID      string
	RootFolderID       string
	ServiceAccountJSON string
}

type serviceAccountKey struct {
	ClientEmail string `json:"client_email"`
	PrivateKey  string `json:"private_key"`
	TokenURI    string `json:"token_uri"`
}

type GoogleDriveStore struct {
	cfg         GoogleDriveConfig
	client      *http.Client
	mu          sync.Mutex
	token       string
	tokenExpiry time.Time
}

func NewGoogleDriveStore(cfg GoogleDriveConfig, client *http.Client) *GoogleDriveStore {
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	return &GoogleDriveStore{cfg: cfg, client: client}
}

func (s *GoogleDriveStore) Provider() Provider { return ProviderGoogleDrive }

func (s *GoogleDriveStore) accessToken(ctx context.Context) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.token != "" && time.Now().Add(45*time.Second).Before(s.tokenExpiry) {
		return s.token, nil
	}
	var sa serviceAccountKey
	if err := json.Unmarshal([]byte(s.cfg.ServiceAccountJSON), &sa); err != nil || sa.ClientEmail == "" || sa.PrivateKey == "" {
		return "", &VaultError{Code: ErrBadCredentials, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Message: "Invalid Google Service Account JSON"}
	}
	tokenURI := sa.TokenURI
	if tokenURI == "" {
		tokenURI = "https://oauth2.googleapis.com/token"
	}
	now := time.Now().UTC().Unix()
	hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","typ":"JWT"}`))
	claimBytes, _ := json.Marshal(map[string]any{
		"iss":   sa.ClientEmail,
		"scope": "https://www.googleapis.com/auth/drive",
		"aud":   tokenURI,
		"iat":   now,
		"exp":   now + 3600,
	})
	claims := base64.RawURLEncoding.EncodeToString(claimBytes)
	unsigned := hdr + "." + claims

	block, _ := pem.Decode([]byte(strings.ReplaceAll(sa.PrivateKey, `\n`, "\n")))
	if block == nil {
		return "", &VaultError{Code: ErrBadCredentials, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Message: "Invalid Google Service Account private key"}
	}
	privAny, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		if rsaKey, err2 := x509.ParsePKCS1PrivateKey(block.Bytes); err2 == nil {
			privAny = rsaKey
		} else {
			return "", &VaultError{Code: ErrBadCredentials, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Message: "Unable to parse Service Account private key"}
		}
	}
	rsaPriv, ok := privAny.(*rsa.PrivateKey)
	if !ok {
		return "", &VaultError{Code: ErrBadCredentials, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Message: "Service Account key is not RSA"}
	}
	digest := sha256.Sum256([]byte(unsigned))
	sigBytes, err := rsa.SignPKCS1v15(rand.Reader, rsaPriv, crypto.SHA256, digest[:])
	if err != nil {
		return "", &VaultError{Code: ErrBadCredentials, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Message: "Failed to sign Service Account JWT"}
	}
	assertion := unsigned + "." + base64.RawURLEncoding.EncodeToString(sigBytes)

	form := url.Values{}
	form.Set("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer")
	form.Set("assertion", assertion)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, tokenURI, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := s.client.Do(req)
	if err != nil {
		return "", &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Retryable: true, Message: "Unable to reach Google OAuth endpoint"}
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", MapHTTPFailure(ProviderGoogleDrive, resp.StatusCode, string(b))
	}
	var out struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil || out.AccessToken == "" {
		return "", &VaultError{Code: ErrBadCredentials, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Message: "Google OAuth token missing"}
	}
	s.token = out.AccessToken
	if out.ExpiresIn <= 0 {
		out.ExpiresIn = 3500
	}
	s.tokenExpiry = time.Now().Add(time.Duration(out.ExpiresIn) * time.Second)
	return s.token, nil
}

func (s *GoogleDriveStore) ensureFolder(ctx context.Context, tok, parentID, name string) (string, error) {
	q := fmt.Sprintf("name = '%s' and '%s' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
		strings.ReplaceAll(name, "'", "\\'"), strings.ReplaceAll(parentID, "'", "\\'"))
	searchURL := "https://www.googleapis.com/drive/v3/files?corpora=drive&driveId=" +
		url.QueryEscape(s.cfg.SharedDriveID) +
		"&includeItemsFromAllDrives=true&supportsAllDrives=true&fields=files(id,name)&q=" + url.QueryEscape(q)
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, searchURL, nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := s.client.Do(req)
	if err != nil {
		return "", &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Retryable: true, Message: err.Error()}
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", MapHTTPFailure(ProviderGoogleDrive, resp.StatusCode, string(b))
	}
	var listRes struct {
		Files []struct {
			ID string `json:"id"`
		} `json:"files"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&listRes)
	if len(listRes.Files) > 0 && listRes.Files[0].ID != "" {
		return listRes.Files[0].ID, nil
	}
	meta, _ := json.Marshal(map[string]any{
		"name":     name,
		"mimeType": "application/vnd.google-apps.folder",
		"parents":  []string{parentID},
	})
	createReq, _ := http.NewRequestWithContext(ctx, http.MethodPost, "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id", bytes.NewReader(meta))
	createReq.Header.Set("Authorization", "Bearer "+tok)
	createReq.Header.Set("Content-Type", "application/json")
	cResp, err := s.client.Do(createReq)
	if err != nil {
		return "", &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Retryable: true, Message: err.Error()}
	}
	defer cResp.Body.Close()
	if cResp.StatusCode < 200 || cResp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(cResp.Body, 512))
		return "", MapHTTPFailure(ProviderGoogleDrive, cResp.StatusCode, string(b))
	}
	var created struct {
		ID string `json:"id"`
	}
	_ = json.NewDecoder(cResp.Body).Decode(&created)
	return created.ID, nil
}

func (s *GoogleDriveStore) Put(ctx context.Context, in PutInput) (PutResult, error) {
	return WithRetry(ctx, 3, func() (PutResult, error) {
		tok, err := s.accessToken(ctx)
		if err != nil {
			return PutResult{}, err
		}
		parent := s.cfg.RootFolderID
		if strings.TrimSpace(parent) == "" {
			parent = s.cfg.SharedDriveID
		}
		for _, seg := range []string{in.CompanyCode, in.EmployeeID, in.DocType} {
			nextID, err := s.ensureFolder(ctx, tok, parent, seg)
			if err != nil {
				return PutResult{}, err
			}
			parent = nextID
		}
		var body bytes.Buffer
		mw := multipart.NewWriter(&body)
		metaPart, _ := mw.CreatePart(textproto.MIMEHeader{"Content-Type": []string{"application/json; charset=UTF-8"}})
		metaJSON, _ := json.Marshal(map[string]any{
			"name":    fmt.Sprintf("%s-%s", in.DocType, in.OriginalName),
			"parents": []string{parent},
		})
		_, _ = metaPart.Write(metaJSON)
		filePart, _ := mw.CreatePart(textproto.MIMEHeader{"Content-Type": []string{in.MimeType}})
		_, _ = filePart.Write(in.Buffer)
		_ = mw.Close()

		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id", &body)
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Content-Type", "multipart/related; boundary="+mw.Boundary())
		resp, err := s.client.Do(req)
		if err != nil {
			return PutResult{}, &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Retryable: true, Message: err.Error()}
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return PutResult{}, MapHTTPFailure(ProviderGoogleDrive, resp.StatusCode, string(b))
		}
		var out struct {
			ID string `json:"id"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return PutResult{ProviderRef: out.ID, SizeBytes: int64(len(in.Buffer))}, nil
	})
}

func (s *GoogleDriveStore) Get(ctx context.Context, providerRef string) ([]byte, error) {
	return WithRetry(ctx, 3, func() ([]byte, error) {
		tok, err := s.accessToken(ctx)
		if err != nil {
			return nil, err
		}
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "https://www.googleapis.com/drive/v3/files/"+url.PathEscape(providerRef)+"?alt=media&supportsAllDrives=true", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := s.client.Do(req)
		if err != nil {
			return nil, &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Retryable: true, Message: err.Error()}
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return nil, MapHTTPFailure(ProviderGoogleDrive, resp.StatusCode, string(b))
		}
		return io.ReadAll(resp.Body)
	})
}

func (s *GoogleDriveStore) Delete(ctx context.Context, providerRef string) error {
	_, err := WithRetry(ctx, 3, func() (struct{}, error) {
		tok, err := s.accessToken(ctx)
		if err != nil {
			return struct{}{}, err
		}
		req, _ := http.NewRequestWithContext(ctx, http.MethodDelete, "https://www.googleapis.com/drive/v3/files/"+url.PathEscape(providerRef)+"?supportsAllDrives=true", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := s.client.Do(req)
		if err != nil {
			return struct{}{}, &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Retryable: true, Message: err.Error()}
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusNotFound {
			return struct{}{}, nil
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return struct{}{}, MapHTTPFailure(ProviderGoogleDrive, resp.StatusCode, string(b))
		}
		return struct{}{}, nil
	})
	return err
}

func (s *GoogleDriveStore) Ping(ctx context.Context) (string, error) {
	tok, err := s.accessToken(ctx)
	if err != nil {
		return "", err
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "https://www.googleapis.com/drive/v3/drives/"+url.PathEscape(s.cfg.SharedDriveID)+"?fields=id,name", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := s.client.Do(req)
	if err != nil {
		return "", &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderGoogleDrive, Retryable: true, Message: err.Error()}
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", MapHTTPFailure(ProviderGoogleDrive, resp.StatusCode, string(b))
	}
	return fmt.Sprintf("Connected to Google Shared Drive %q.", s.cfg.SharedDriveID), nil
}
