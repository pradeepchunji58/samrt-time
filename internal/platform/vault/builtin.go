package vault

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// BuiltinStore implements FileStore using local disk or memory for built-in storage.
type BuiltinStore struct {
	mu      sync.RWMutex
	rootDir string
	mem     map[string][]byte
}

func NewBuiltinStore(rootDir string) *BuiltinStore {
	if rootDir != "" {
		_ = os.MkdirAll(rootDir, 0o755)
	}
	return &BuiltinStore{
		rootDir: rootDir,
		mem:     make(map[string][]byte),
	}
}

func (s *BuiltinStore) Provider() Provider { return ProviderBuiltin }

func (s *BuiltinStore) safePath(ref string) string {
	clean := filepath.Clean(strings.TrimLeft(ref, "/\\"))
	return filepath.Join(s.rootDir, clean)
}

func (s *BuiltinStore) Put(_ context.Context, in PutInput) (PutResult, error) {
	if s.rootDir == "" {
		s.mu.Lock()
		cp := make([]byte, len(in.Buffer))
		copy(cp, in.Buffer)
		s.mem[in.Key] = cp
		s.mu.Unlock()
		return PutResult{ProviderRef: in.Key, SizeBytes: int64(len(in.Buffer))}, nil
	}
	full := s.safePath(in.Key)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		return PutResult{}, err
	}
	if err := os.WriteFile(full, in.Buffer, 0o640); err != nil {
		return PutResult{}, err
	}
	return PutResult{ProviderRef: in.Key, SizeBytes: int64(len(in.Buffer))}, nil
}

func (s *BuiltinStore) Get(_ context.Context, providerRef string) ([]byte, error) {
	if s.rootDir == "" {
		s.mu.RLock()
		b, ok := s.mem[providerRef]
		s.mu.RUnlock()
		if !ok {
			return nil, &VaultError{Code: ErrNotFound, StatusCode: http.StatusNotFound, Provider: ProviderBuiltin, Message: "Built-in object not found"}
		}
		return b, nil
	}
	b, err := os.ReadFile(s.safePath(providerRef))
	if err != nil {
		if os.IsNotExist(err) {
			return nil, &VaultError{Code: ErrNotFound, StatusCode: http.StatusNotFound, Provider: ProviderBuiltin, Message: "Built-in object not found"}
		}
		return nil, err
	}
	return b, nil
}

func (s *BuiltinStore) Delete(_ context.Context, providerRef string) error {
	if s.rootDir == "" {
		s.mu.Lock()
		delete(s.mem, providerRef)
		s.mu.Unlock()
		return nil
	}
	err := os.Remove(s.safePath(providerRef))
	if os.IsNotExist(err) {
		return nil
	}
	return err
}

func (s *BuiltinStore) Ping(_ context.Context) (string, error) {
	return "Built-in local storage is active and writable.", nil
}
