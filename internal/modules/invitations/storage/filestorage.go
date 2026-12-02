package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"smart-attendance/internal/platform/id"
)

const DefaultMaxFileBytes int64 = 5 * 1024 * 1024 // 5 MB

var (
	ErrUnsupportedFileType = errors.New("unsupported file type (allowed: image/jpeg, image/png, image/webp, application/pdf)")
	ErrFileTooLarge        = errors.New("file exceeds maximum allowed size of 5 MB")
	ErrFileNotFound        = errors.New("stored file not found")
)

type StoredObject struct {
	FileID      string
	StoragePath string
	ContentType string
	SizeBytes   int64
}

// FileStorage defines private object persistence for onboarding ID scans and portraits.
type FileStorage interface {
	SavePrivate(ctx context.Context, companyID, ownerID, originalName, declaredContentType string, content []byte) (StoredObject, error)
	OpenPrivate(ctx context.Context, companyID, fileID string) (io.ReadCloser, StoredObject, error)
}

type LocalFileStorage struct {
	baseDir  string
	maxBytes int64
}

func NewLocalFileStorage(baseDir string, maxBytes int64) (*LocalFileStorage, error) {
	if strings.TrimSpace(baseDir) == "" {
		baseDir = "./data/uploads"
	}
	if maxBytes <= 0 {
		maxBytes = DefaultMaxFileBytes
	}
	if err := os.MkdirAll(baseDir, 0o750); err != nil {
		return nil, fmt.Errorf("init local file storage: %w", err)
	}
	return &LocalFileStorage{baseDir: baseDir, maxBytes: maxBytes}, nil
}

func IsAllowedContentType(ct string) bool {
	switch strings.ToLower(strings.TrimSpace(ct)) {
	case "image/jpeg", "image/png", "image/webp", "application/pdf":
		return true
	default:
		return false
	}
}

func extForContentType(ct string) string {
	switch ct {
	case "image/jpeg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "application/pdf":
		return ".pdf"
	default:
		return ".bin"
	}
}

func sanitizeSegment(v string) string {
	var b strings.Builder
	for _, r := range v {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "unknown"
	}
	return b.String()
}

func (s *LocalFileStorage) SavePrivate(_ context.Context, companyID, ownerID, _ string, declaredContentType string, content []byte) (StoredObject, error) {
	if int64(len(content)) == 0 || int64(len(content)) > s.maxBytes {
		return StoredObject{}, ErrFileTooLarge
	}
	detected := http.DetectContentType(content)
	if strings.HasPrefix(detected, "text/plain") && strings.EqualFold(strings.TrimSpace(declaredContentType), "application/pdf") && len(content) >= 4 && string(content[:4]) == "%PDF" {
		detected = "application/pdf"
	}
	if !IsAllowedContentType(detected) {
		if !IsAllowedContentType(declaredContentType) {
			return StoredObject{}, ErrUnsupportedFileType
		}
		detected = strings.ToLower(strings.TrimSpace(declaredContentType))
	}
	cid := sanitizeSegment(companyID)
	oid := sanitizeSegment(ownerID)
	fileID := id.MustNewV7()
	ext := extForContentType(detected)

	dir := filepath.Join(s.baseDir, cid, oid)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return StoredObject{}, err
	}
	dest := filepath.Join(dir, fileID+ext)
	if err := os.WriteFile(dest, content, 0o640); err != nil {
		return StoredObject{}, err
	}
	return StoredObject{
		FileID:      fileID + ext,
		StoragePath: dest,
		ContentType: detected,
		SizeBytes:   int64(len(content)),
	}, nil
}

func (s *LocalFileStorage) OpenPrivate(_ context.Context, companyID, fileID string) (io.ReadCloser, StoredObject, error) {
	cid := sanitizeSegment(companyID)
	cleanFile := filepath.Base(fileID)
	if cleanFile == "." || cleanFile == ".." || strings.Contains(fileID, "/") || strings.Contains(fileID, "\\") {
		return nil, StoredObject{}, ErrFileNotFound
	}
	compDir := filepath.Join(s.baseDir, cid)
	var matchPath string
	_ = filepath.WalkDir(compDir, func(path string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() && d.Name() == cleanFile {
			matchPath = path
			return io.EOF
		}
		return nil
	})
	if matchPath == "" {
		return nil, StoredObject{}, ErrFileNotFound
	}
	info, err := os.Stat(matchPath)
	if err != nil {
		return nil, StoredObject{}, ErrFileNotFound
	}
	f, err := os.Open(matchPath)
	if err != nil {
		return nil, StoredObject{}, err
	}
	buf := make([]byte, 512)
	n, _ := f.Read(buf)
	_, _ = f.Seek(0, 0)
	ct := http.DetectContentType(buf[:n])
	return f, StoredObject{
		FileID:      cleanFile,
		StoragePath: matchPath,
		ContentType: ct,
		SizeBytes:   info.Size(),
	}, nil
}
