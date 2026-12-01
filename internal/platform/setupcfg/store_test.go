package setupcfg

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"smart-attendance/internal/platform/crypto"
)

func TestEncryptedServerConfigHidesSecretsAndPersists(t *testing.T) {
	tmp := filepath.Join(t.TempDir(), "config.enc.json")
	cipher := crypto.NewFieldCipher([]byte("01234567890123456789012345678901"), []byte("abcdefghijklmnopqrstuvwxyz012345"))
	store, err := NewStore(tmp, cipher)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}

	secretURI := "mongodb+srv://alice:super-secret-pass@cluster0.example.net/asmart"
	if err := store.SaveDatabaseConfig("mongo", "ASmart", secretURI, true); err != nil {
		t.Fatalf("save db config: %v", err)
	}
	if err := store.SaveSMTPPassword("acme", "smtp-secret-99"); err != nil {
		t.Fatalf("save smtp password: %v", err)
	}

	raw, err := os.ReadFile(tmp)
	if err != nil {
		t.Fatalf("read file: %v", err)
	}
	if strings.Contains(string(raw), "super-secret-pass") || strings.Contains(string(raw), "smtp-secret-99") {
		t.Fatalf("secrets leaked in plaintext on disk: %s", string(raw))
	}

	reopened, err := NewStore(tmp, cipher)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	st := reopened.Status()
	if !st.SetupLocked || !st.HasMongoURI || st.DBAdapter != "mongo" || st.MongoDB != "ASmart" {
		t.Fatalf("unexpected status: %+v", st)
	}
	if strings.Contains(st.URIMasked, "super-secret-pass") {
		t.Fatalf("secret leaked in masked status: %s", st.URIMasked)
	}
}

func TestSetupTokenManagerVerifyAndLock(t *testing.T) {
	tm, err := NewSetupTokenManager("fixed-one-time-token")
	if err != nil {
		t.Fatalf("new token manager: %v", err)
	}
	if !tm.Verify("fixed-one-time-token") {
		t.Fatal("expected valid token to verify")
	}
	if tm.Verify("wrong-token") {
		t.Fatal("expected invalid token to fail")
	}
	tm.MarkLocked()
	if tm.Verify("fixed-one-time-token") {
		t.Fatal("expected locked token manager to reject further checks")
	}
}
