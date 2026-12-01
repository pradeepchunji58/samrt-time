package id

import "testing"

func TestNewV7AndIsValid(t *testing.T) {
	first, err := NewV7()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	second, err := NewV7()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !IsValid(first) || !IsValid(second) {
		t.Fatalf("expected valid UUIDv7 values, got %q and %q", first, second)
	}
	if first == second {
		t.Fatalf("expected unique UUIDv7 values")
	}
	if IsValid("not-a-uuid") {
		t.Fatalf("expected invalid UUID string to fail")
	}
}
