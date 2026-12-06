package vault

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
)

type R2Config struct {
	AccountID      string
	BucketName     string
	CustomEndpoint string
	KeyPrefix      string
	AccessKeyID    string
	SecretKey      string
}

type R2Store struct {
	cfg    R2Config
	client *http.Client
}

func NewR2Store(cfg R2Config, client *http.Client) *R2Store {
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	return &R2Store{cfg: cfg, client: client}
}

func (s *R2Store) Provider() Provider { return ProviderR2 }

func (s *R2Store) baseEndpoint() string {
	if strings.TrimSpace(s.cfg.CustomEndpoint) != "" {
		return strings.TrimRight(strings.TrimSpace(s.cfg.CustomEndpoint), "/")
	}
	return fmt.Sprintf("https://%s.r2.cloudflarestorage.com", strings.TrimSpace(s.cfg.AccountID))
}

func (s *R2Store) resolveKey(k string) string {
	prefix := strings.Trim(strings.TrimSpace(s.cfg.KeyPrefix), "/")
	clean := strings.TrimLeft(k, "/")
	if prefix == "" {
		return clean
	}
	return prefix + "/" + clean
}

func hmacSHA256(key []byte, data string) []byte {
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(data))
	return mac.Sum(nil)
}

func (s *R2Store) signedRequest(ctx context.Context, method, keyPath, rawQuery, contentType string, body []byte) (*http.Response, error) {
	u, err := url.Parse(s.baseEndpoint())
	if err != nil {
		return nil, &VaultError{Code: ErrValidation, StatusCode: http.StatusBadRequest, Provider: ProviderR2, Message: "Invalid R2 endpoint URL"}
	}
	encodedBucket := url.PathEscape(s.cfg.BucketName)
	var parts []string
	if strings.TrimSpace(keyPath) != "" {
		for _, seg := range strings.Split(strings.TrimLeft(keyPath, "/"), "/") {
			if seg != "" {
				parts = append(parts, url.PathEscape(seg))
			}
		}
	}
	fullPath := "/" + encodedBucket
	if len(parts) > 0 {
		fullPath += "/" + strings.Join(parts, "/")
	}
	basePath := strings.TrimRight(u.Path, "/")
	canonURI := basePath + fullPath

	now := time.Now().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	payloadHash := "UNSIGNED-PAYLOAD"
	if body != nil {
		sum := sha256.Sum256(body)
		payloadHash = hex.EncodeToString(sum[:])
	}

	canonQuery := ""
	if rawQuery != "" {
		qVals, _ := url.ParseQuery(rawQuery)
		keys := make([]string, 0, len(qVals))
		for k := range qVals {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		var qParts []string
		for _, k := range keys {
			vals := qVals[k]
			sort.Strings(vals)
			for _, v := range vals {
				qParts = append(qParts, url.QueryEscape(k)+"="+url.QueryEscape(v))
			}
		}
		canonQuery = strings.Join(qParts, "&")
	}

	headers := map[string]string{
		"host":                 u.Host,
		"x-amz-content-sha256": payloadHash,
		"x-amz-date":           amzDate,
	}
	if contentType != "" {
		headers["content-type"] = contentType
	}
	hKeys := make([]string, 0, len(headers))
	for k := range headers {
		hKeys = append(hKeys, k)
	}
	sort.Strings(hKeys)
	var canonHeaders strings.Builder
	for _, k := range hKeys {
		canonHeaders.WriteString(k)
		canonHeaders.WriteByte(':')
		canonHeaders.WriteString(strings.TrimSpace(headers[k]))
		canonHeaders.WriteByte('\n')
	}
	signedHeaders := strings.Join(hKeys, ";")
	canonReq := strings.Join([]string{method, canonURI, canonQuery, canonHeaders.String(), signedHeaders, payloadHash}, "\n")
	scope := fmt.Sprintf("%s/auto/s3/aws4_request", dateStamp)
	canonHash := sha256.Sum256([]byte(canonReq))
	strToSign := strings.Join([]string{"AWS4-HMAC-SHA256", amzDate, scope, hex.EncodeToString(canonHash[:])}, "\n")

	kDate := hmacSHA256([]byte("AWS4"+s.cfg.SecretKey), dateStamp)
	kRegion := hmacSHA256(kDate, "auto")
	kService := hmacSHA256(kRegion, "s3")
	kSigning := hmacSHA256(kService, "aws4_request")
	sig := hex.EncodeToString(hmacSHA256(kSigning, strToSign))

	targetURL := fmt.Sprintf("%s%s", s.baseEndpoint(), fullPath)
	if rawQuery != "" {
		targetURL += "?" + rawQuery
	}
	var bodyReader io.Reader
	if body != nil {
		bodyReader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, targetURL, bodyReader)
	if err != nil {
		return nil, &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderR2, Retryable: true, Message: err.Error()}
	}
	req.Header.Set("x-amz-date", amzDate)
	req.Header.Set("x-amz-content-sha256", payloadHash)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	req.Header.Set("Authorization", fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s", s.cfg.AccessKeyID, scope, signedHeaders, sig))

	resp, err := s.client.Do(req)
	if err != nil {
		return nil, &VaultError{Code: ErrNetwork, StatusCode: http.StatusBadGateway, Provider: ProviderR2, Retryable: true, Message: "Unable to reach Cloudflare R2 endpoint"}
	}
	return resp, nil
}

func (s *R2Store) Put(ctx context.Context, in PutInput) (PutResult, error) {
	objectKey := s.resolveKey(in.Key)
	return WithRetry(ctx, 3, func() (PutResult, error) {
		resp, err := s.signedRequest(ctx, http.MethodPut, objectKey, "", in.MimeType, in.Buffer)
		if err != nil {
			return PutResult{}, err
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return PutResult{}, MapHTTPFailure(ProviderR2, resp.StatusCode, string(b))
		}
		return PutResult{ProviderRef: objectKey, SizeBytes: int64(len(in.Buffer))}, nil
	})
}

func (s *R2Store) Get(ctx context.Context, providerRef string) ([]byte, error) {
	return WithRetry(ctx, 3, func() ([]byte, error) {
		resp, err := s.signedRequest(ctx, http.MethodGet, providerRef, "", "", nil)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return nil, MapHTTPFailure(ProviderR2, resp.StatusCode, string(b))
		}
		return io.ReadAll(resp.Body)
	})
}

func (s *R2Store) Delete(ctx context.Context, providerRef string) error {
	_, err := WithRetry(ctx, 3, func() (struct{}, error) {
		resp, err := s.signedRequest(ctx, http.MethodDelete, providerRef, "", "", nil)
		if err != nil {
			return struct{}{}, err
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusNotFound {
			return struct{}{}, nil
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return struct{}{}, MapHTTPFailure(ProviderR2, resp.StatusCode, string(b))
		}
		return struct{}{}, nil
	})
	return err
}

func (s *R2Store) Ping(ctx context.Context) (string, error) {
	resp, err := s.signedRequest(ctx, http.MethodGet, "", "list-type=2&max-keys=1", "", nil)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", MapHTTPFailure(ProviderR2, resp.StatusCode, string(b))
	}
	return fmt.Sprintf("Connected to Cloudflare R2 bucket %q.", s.cfg.BucketName), nil
}
