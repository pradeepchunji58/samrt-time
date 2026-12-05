package backup

import (
	"bytes"
	"compress/gzip"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type BackupMetadata struct {
	ID             string         `json:"id"`
	CreatedAtUTC   string         `json:"createdAtUtc"`
	CreatedBy      string         `json:"createdBy"`
	AppVersion     string         `json:"appVersion"`
	SchemaVersion  string         `json:"schemaVersion"`
	Adapter        string         `json:"adapter"`
	DatabaseName   string         `json:"databaseName"`
	CompanyID      string         `json:"companyIdFilter,omitempty"`
	CollectionCnts map[string]int `json:"collectionCounts"`
	FileName       string         `json:"fileName"`
	ArchiveSHA256  string         `json:"archiveSha256"`
}

type EncryptedEnvelope struct {
	Magic            string `json:"magic"`
	Cipher           string `json:"cipher"`
	IVBase64         string `json:"ivBase64"`
	CiphertextBase64 string `json:"ciphertextBase64"`
	PayloadSHA256    string `json:"payloadSha256"`
}

type Storage interface {
	Put(fileName string, data []byte, meta BackupMetadata) error
	Get(backupID string) ([]byte, BackupMetadata, error)
	List() ([]BackupMetadata, error)
	Delete(backupID string) error
}

type LocalStorage struct {
	dir       string
	indexPath string
}

func NewLocalStorage(dir string) (*LocalStorage, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return &LocalStorage{
		dir:       dir,
		indexPath: filepath.Join(dir, "index.json"),
	}, nil
}

func (s *LocalStorage) List() ([]BackupMetadata, error) {
	raw, err := os.ReadFile(s.indexPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	var out []BackupMetadata
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil, nil
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAtUTC > out[j].CreatedAtUTC })
	return out, nil
}

func (s *LocalStorage) saveIndex(items []BackupMetadata) error {
	raw, err := json.MarshalIndent(items, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.indexPath, raw, 0o600)
}

func (s *LocalStorage) Put(fileName string, data []byte, meta BackupMetadata) error {
	clean := filepath.Base(fileName)
	target := filepath.Join(s.dir, clean)
	if err := os.WriteFile(target, data, 0o600); err != nil {
		return err
	}
	meta.FileName = clean
	list, _ := s.List()
	filtered := make([]BackupMetadata, 0, len(list)+1)
	filtered = append(filtered, meta)
	for _, m := range list {
		if m.ID != meta.ID {
			filtered = append(filtered, m)
		}
	}
	return s.saveIndex(filtered)
}

func (s *LocalStorage) Get(backupID string) ([]byte, BackupMetadata, error) {
	list, err := s.List()
	if err != nil {
		return nil, BackupMetadata{}, err
	}
	for _, m := range list {
		if m.ID == backupID {
			data, err := os.ReadFile(filepath.Join(s.dir, filepath.Base(m.FileName)))
			return data, m, err
		}
	}
	return nil, BackupMetadata{}, fmt.Errorf("backup %s not found", backupID)
}

func (s *LocalStorage) Delete(backupID string) error {
	list, err := s.List()
	if err != nil {
		return err
	}
	var next []BackupMetadata
	for _, m := range list {
		if m.ID == backupID {
			_ = os.Remove(filepath.Join(s.dir, filepath.Base(m.FileName)))
			continue
		}
		next = append(next, m)
	}
	return s.saveIndex(next)
}

func DeriveAESKey(secret string) ([]byte, error) {
	trimmed := strings.TrimSpace(secret)
	if trimmed == "" {
		return nil, errors.New("BACKUP_ENCRYPTION_KEY is required")
	}
	sum := sha256.Sum256([]byte("backup-aes256gcm:" + trimmed))
	return sum[:], nil
}

func EncryptJSONLines(jsonl []byte, secret string) ([]byte, string, error) {
	key, err := DeriveAESKey(secret)
	if err != nil {
		return nil, "", err
	}
	var gzBuf bytes.Buffer
	gz := gzip.NewWriter(&gzBuf)
	if _, err := gz.Write(jsonl); err != nil {
		return nil, "", err
	}
	if err := gz.Close(); err != nil {
		return nil, "", err
	}
	gzBytes := gzBuf.Bytes()
	payloadSum := sha256.Sum256(gzBytes)

	blk, err := aes.NewCipher(key)
	if err != nil {
		return nil, "", err
	}
	gcm, err := cipher.NewGCM(blk)
	if err != nil {
		return nil, "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, "", err
	}
	sealed := gcm.Seal(nil, nonce, gzBytes, nil)

	env := EncryptedEnvelope{
		Magic:            "SA-BACKUP-V1",
		Cipher:           "aes-256-gcm",
		IVBase64:         base64.StdEncoding.EncodeToString(nonce),
		CiphertextBase64: base64.StdEncoding.EncodeToString(sealed),
		PayloadSHA256:    hex.EncodeToString(payloadSum[:]),
	}
	envBytes, err := json.Marshal(env)
	if err != nil {
		return nil, "", err
	}
	outerSum := sha256.Sum256(envBytes)
	return envBytes, hex.EncodeToString(outerSum[:]), nil
}

func DecryptJSONLines(envBytes []byte, secret string) ([]byte, error) {
	key, err := DeriveAESKey(secret)
	if err != nil {
		return nil, err
	}
	var env EncryptedEnvelope
	if err := json.Unmarshal(envBytes, &env); err != nil {
		return nil, err
	}
	if env.Magic != "SA-BACKUP-V1" || env.Cipher != "aes-256-gcm" {
		return nil, errors.New("unsupported or tampered backup archive")
	}
	nonce, err := base64.StdEncoding.DecodeString(env.IVBase64)
	if err != nil {
		return nil, err
	}
	sealed, err := base64.StdEncoding.DecodeString(env.CiphertextBase64)
	if err != nil {
		return nil, err
	}
	blk, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(blk)
	if err != nil {
		return nil, err
	}
	gzBytes, err := gcm.Open(nil, nonce, sealed, nil)
	if err != nil {
		return nil, fmt.Errorf("backup decryption failed: %w", err)
	}
	sum := sha256.Sum256(gzBytes)
	if hex.EncodeToString(sum[:]) != env.PayloadSHA256 {
		return nil, errors.New("payload sha256 mismatch")
	}
	gr, err := gzip.NewReader(bytes.NewReader(gzBytes))
	if err != nil {
		return nil, err
	}
	defer gr.Close()
	return io.ReadAll(gr)
}

func TimestampName(prefix, scope, id string) string {
	t := time.Now().UTC().Format("20060102-150405")
	short := id
	if len(short) > 8 {
		short = short[:8]
	}
	return fmt.Sprintf("%s-%s-%s-%s.jsonl.gz.enc", prefix, t, scope, short)
}
