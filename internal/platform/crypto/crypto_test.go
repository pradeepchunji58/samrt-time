package crypto

import "testing"

func TestArgon2idAndFieldCipher(t *testing.T) {
	hash, err := HashPassword("StrongPass#2026")
	if err != nil {
		t.Fatalf("hash error: %v", err)
	}
	if !VerifyPassword("StrongPass#2026", hash) {
		t.Fatalf("expected password verification to succeed")
	}
	if VerifyPassword("WrongPass#2026", hash) {
		t.Fatalf("expected wrong password to fail verification")
	}

	cipher := NewFieldCipher([]byte("enc-secret"), []byte("hash-secret"))
	enc, err := cipher.Encrypt("1048291042")
	if err != nil {
		t.Fatalf("encrypt error: %v", err)
	}
	if enc == "1048291042" {
		t.Fatalf("expected ciphertext to differ from plaintext")
	}
	dec, err := cipher.Decrypt(enc)
	if err != nil || dec != "1048291042" {
		t.Fatalf("decrypt mismatch: got %q, err=%v", dec, err)
	}
	if cipher.SearchHash("1048291042") != cipher.SearchHash(" 1048291042 ") {
		t.Fatalf("expected normalized search hashes to match")
	}
	if MaskTail("1048291042", 4) != "******1042" {
		t.Fatalf("unexpected mask output")
	}
}
