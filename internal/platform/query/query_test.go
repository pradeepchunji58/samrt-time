package query

import "testing"

func TestCursorRoundTripAndLimit(t *testing.T) {
	if NormalizeLimit(0) != DefaultLimit {
		t.Fatalf("expected default limit")
	}
	if NormalizeLimit(9999) != MaxLimit {
		t.Fatalf("expected max limit clamp")
	}
	cur := EncodeCursor("01950000-0000-7000-8000-000000000001", "2026-12-01T00:00:00Z")
	id, sv, err := DecodeCursor(cur)
	if err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if id != "01950000-0000-7000-8000-000000000001" || sv != "2026-12-01T00:00:00Z" {
		t.Fatalf("unexpected decoded cursor: %q %q", id, sv)
	}
	if _, _, err := DecodeCursor("!!!invalid!!!"); err == nil {
		t.Fatalf("expected error on invalid cursor")
	}
}
