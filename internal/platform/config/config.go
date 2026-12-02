package config

import (
	"crypto/rand"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Port                 string
	AppEnv               string
	AppURL               string
	DefaultTimezone      string
	DBAdapter            string
	MongoURI             string
	MongoDB              string
	MysqlHost            string
	MysqlPort            int
	MysqlDatabase        string
	MysqlUser            string
	MysqlPassword        string
	DataEncryptionKey    []byte
	SearchHashKey        []byte
	CSRFSecret           []byte
	CookieSecure         bool
	StaticDir            string
	FileStorageDir       string
	SessionIdleTTL       time.Duration
	SessionAbsoluteTTL   time.Duration
	ShutdownTimeout      time.Duration
	SetupToken           string
	ServerConfigFile     string
	EnableSetupWizard    bool
}

func LoadFromEnv() Config {
	mongoURI := os.Getenv("MONGODB_URI")
	mysqlHost := strings.TrimSpace(os.Getenv("MYSQL_HOST"))
	adapter := strings.ToLower(strings.TrimSpace(os.Getenv("DB_ADAPTER")))
	if adapter == "" {
		if mysqlHost != "" {
			adapter = "mysql"
		} else if mongoURI != "" {
			adapter = "mongo"
		} else {
			adapter = "memory"
		}
	}
	return Config{
		Port:                 envOr("PORT", "8080"),
		AppEnv:               envOr("APP_ENV", "development"),
		AppURL:               envOr("APP_URL", "http://localhost:8080"),
		DefaultTimezone:      envOr("DEFAULT_TIMEZONE", "Asia/Riyadh"),
		DBAdapter:            adapter,
		MongoURI:             mongoURI,
		MongoDB:              envAny("smart_attendance", "DB_NAME", "MONGODB_DB"),
		MysqlHost:            mysqlHost,
		MysqlPort:            intOr("MYSQL_PORT", 3306),
		MysqlDatabase:        envOr("MYSQL_DATABASE", "time_db"),
		MysqlUser:            strings.TrimSpace(os.Getenv("MYSQL_USER")),
		MysqlPassword:        os.Getenv("MYSQL_PASSWORD"),
		DataEncryptionKey:    secretOrRandom("DATA_ENCRYPTION_KEY"),
		SearchHashKey:        secretOrRandom("SEARCH_HASH_KEY"),
		CSRFSecret:           secretOrRandom("CSRF_SECRET"),
		CookieSecure:         os.Getenv("COOKIE_SECURE") == "true",
		StaticDir:            os.Getenv("STATIC_DIR"),
		FileStorageDir:       envOr("FILE_STORAGE_DIR", "./data/uploads"),
		SessionIdleTTL:       time.Duration(intOr("SESSION_IDLE_MINUTES", 30)) * time.Minute,
		SessionAbsoluteTTL:   time.Duration(intOr("SESSION_ABSOLUTE_HOURS", 12)) * time.Hour,
		ShutdownTimeout:      time.Duration(intOr("SHUTDOWN_TIMEOUT_SECONDS", 10)) * time.Second,
		SetupToken:           strings.TrimSpace(os.Getenv("SETUP_TOKEN")),
		ServerConfigFile:     envOr("SERVER_CONFIG_FILE", ".smart-attendance.config.enc.json"),
		EnableSetupWizard:    os.Getenv("ENABLE_SETUP_WIZARD") == "true",
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envAny(fallback string, keys ...string) string {
	for _, key := range keys {
		if v := strings.TrimSpace(os.Getenv(key)); v != "" {
			return v
		}
	}
	return fallback
}

func intOr(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if parsed, err := strconv.Atoi(v); err == nil && parsed > 0 {
			return parsed
		}
	}
	return fallback
}

func secretOrRandom(key string) []byte {
	if v := os.Getenv(key); v != "" {
		return []byte(v)
	}
	buf := make([]byte, 32)
	_, _ = rand.Read(buf)
	return buf
}
