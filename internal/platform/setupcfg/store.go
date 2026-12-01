package setupcfg

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"smart-attendance/internal/platform/crypto"
)

type StoredConfig struct {
	SetupLocked            bool              `json:"setupLocked"`
	DBAdapter              string            `json:"dbAdapter"`
	MongoDB                string            `json:"mongoDb"`
	MongoURIEncrypted      string            `json:"mongoUriEncrypted,omitempty"`
	MysqlHost              string            `json:"mysqlHost,omitempty"`
	MysqlPort              int               `json:"mysqlPort,omitempty"`
	MysqlDatabase          string            `json:"mysqlDatabase,omitempty"`
	MysqlUser              string            `json:"mysqlUser,omitempty"`
	MysqlPasswordEncrypted string            `json:"mysqlPasswordEncrypted,omitempty"`
	SMTPPasswordsEnc       map[string]string `json:"smtpPasswordsEncrypted,omitempty"`
	UpdatedAtUTC           time.Time         `json:"updatedAtUtc"`
}

type PublicStatus struct {
	SetupLocked      bool   `json:"setupLocked"`
	DBAdapter        string `json:"dbAdapter"`
	MongoDB          string `json:"mongoDb"`
	HasMongoURI      bool   `json:"hasMongoUri"`
	URIMasked        string `json:"uriMasked,omitempty"`
	MysqlHost        string `json:"mysqlHost,omitempty"`
	MysqlPort        int    `json:"mysqlPort,omitempty"`
	MysqlDatabase    string `json:"mysqlDatabase,omitempty"`
	MysqlUser        string `json:"mysqlUser,omitempty"`
	MysqlHasPassword bool   `json:"mysqlHasPassword"`
}

type DatabaseInput struct {
	Adapter       string
	MongoDB       string
	MongoURI      string
	MysqlHost     string
	MysqlPort     int
	MysqlDatabase string
	MysqlUser     string
	MysqlPassword string
	LockSetup     bool
}

type Store struct {
	mu       sync.RWMutex
	filePath string
	cipher   *crypto.FieldCipher
	data     StoredConfig
}

func NewStore(filePath string, cipher *crypto.FieldCipher) (*Store, error) {
	if strings.TrimSpace(filePath) == "" {
		filePath = ".smart-attendance.config.enc.json"
	}
	s := &Store{
		filePath: filePath,
		cipher:   cipher,
		data: StoredConfig{
			DBAdapter:        "memory",
			MongoDB:          "smart_attendance",
			MysqlPort:        3306,
			MysqlDatabase:    "time_db",
			SMTPPasswordsEnc: make(map[string]string),
		},
	}
	if raw, err := os.ReadFile(filePath); err == nil && len(raw) > 0 {
		var parsed StoredConfig
		if err := json.Unmarshal(raw, &parsed); err != nil {
			return nil, err
		}
		if parsed.SMTPPasswordsEnc == nil {
			parsed.SMTPPasswordsEnc = make(map[string]string)
		}
		s.data = parsed
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return s, nil
}

func (s *Store) IsLocked() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.data.SetupLocked
}

func (s *Store) Status() PublicStatus {
	s.mu.RLock()
	defer s.mu.RUnlock()
	hasURI := s.data.MongoURIEncrypted != ""
	masked := ""
	if hasURI {
		if plain, err := s.cipher.Decrypt(s.data.MongoURIEncrypted); err == nil {
			masked = MaskConnectionURI(plain)
		}
	}
	port := s.data.MysqlPort
	if port <= 0 {
		port = 3306
	}
	return PublicStatus{
		SetupLocked:      s.data.SetupLocked,
		DBAdapter:        s.data.DBAdapter,
		MongoDB:          s.data.MongoDB,
		HasMongoURI:      hasURI,
		URIMasked:        masked,
		MysqlHost:        s.data.MysqlHost,
		MysqlPort:        port,
		MysqlDatabase:    s.data.MysqlDatabase,
		MysqlUser:        s.data.MysqlUser,
		MysqlHasPassword: s.data.MysqlPasswordEncrypted != "",
	}
}

func (s *Store) SaveDatabaseConfig(adapter, mongoDB, mongoURI string, lockSetup bool) error {
	return s.SaveDatabaseConfigFull(DatabaseInput{
		Adapter:   adapter,
		MongoDB:   mongoDB,
		MongoURI:  mongoURI,
		LockSetup: lockSetup,
	})
}

func (s *Store) SaveDatabaseConfigFull(in DatabaseInput) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	cleanAdapter := strings.ToLower(strings.TrimSpace(in.Adapter))
	if cleanAdapter == "" {
		cleanAdapter = "memory"
	}
	s.data.DBAdapter = cleanAdapter
	if strings.TrimSpace(in.MongoDB) != "" {
		s.data.MongoDB = strings.TrimSpace(in.MongoDB)
	}
	if strings.TrimSpace(in.MongoURI) != "" {
		enc, err := s.cipher.Encrypt(strings.TrimSpace(in.MongoURI))
		if err != nil {
			return err
		}
		s.data.MongoURIEncrypted = enc
	}
	if strings.TrimSpace(in.MysqlHost) != "" {
		s.data.MysqlHost = strings.TrimSpace(in.MysqlHost)
	}
	if in.MysqlPort > 0 && in.MysqlPort <= 65535 {
		s.data.MysqlPort = in.MysqlPort
	}
	if strings.TrimSpace(in.MysqlDatabase) != "" {
		s.data.MysqlDatabase = strings.TrimSpace(in.MysqlDatabase)
	}
	if strings.TrimSpace(in.MysqlUser) != "" {
		s.data.MysqlUser = strings.TrimSpace(in.MysqlUser)
	}
	if in.MysqlPassword != "" {
		enc, err := s.cipher.Encrypt(in.MysqlPassword)
		if err != nil {
			return err
		}
		s.data.MysqlPasswordEncrypted = enc
	}
	if in.LockSetup {
		s.data.SetupLocked = true
	}
	s.data.UpdatedAtUTC = time.Now().UTC()
	return s.persistLocked()
}

func (s *Store) SaveSMTPPassword(companySlug, password string) error {
	if strings.TrimSpace(companySlug) == "" || password == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	enc, err := s.cipher.Encrypt(password)
	if err != nil {
		return err
	}
	if s.data.SMTPPasswordsEnc == nil {
		s.data.SMTPPasswordsEnc = make(map[string]string)
	}
	s.data.SMTPPasswordsEnc[strings.ToLower(strings.TrimSpace(companySlug))] = enc
	s.data.UpdatedAtUTC = time.Now().UTC()
	return s.persistLocked()
}

func (s *Store) Lock() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.SetupLocked = true
	s.data.UpdatedAtUTC = time.Now().UTC()
	return s.persistLocked()
}

func (s *Store) persistLocked() error {
	if dir := filepath.Dir(s.filePath); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	encoded, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.filePath, encoded, 0o600)
}

func MaskConnectionURI(raw string) string {
	idxScheme := strings.Index(raw, "://")
	if idxScheme < 0 {
		return crypto.MaskTail(raw, 4)
	}
	rest := raw[idxScheme+3:]
	atIdx := strings.Index(rest, "@")
	if atIdx < 0 {
		return raw
	}
	return raw[:idxScheme+3] + "****:****@" + rest[atIdx+1:]
}

// SetupTokenManager holds a one-time setup token generated at startup and verifies it in constant time.
type SetupTokenManager struct {
	mu    sync.RWMutex
	token string
	used  bool
}

func NewSetupTokenManager(preset string) (*SetupTokenManager, error) {
	tok := strings.TrimSpace(preset)
	if tok == "" {
		generated, err := crypto.RandomTokenHex(16)
		if err != nil {
			return nil, err
		}
		tok = generated
	}
	return &SetupTokenManager{token: tok}, nil
}

func (m *SetupTokenManager) TokenForStdout() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.token
}

func (m *SetupTokenManager) Verify(candidate string) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.used || m.token == "" {
		return false
	}
	c := strings.TrimSpace(candidate)
	if len(c) != len(m.token) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(c), []byte(m.token)) == 1
}

func (m *SetupTokenManager) MarkLocked() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.used = true
}
