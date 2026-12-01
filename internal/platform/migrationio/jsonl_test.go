package migrationio

import (
	"bytes"
	"encoding/json"
	"testing"
)

func TestJSONLRoundTripAndTenantFilter(t *testing.T) {
	var buf bytes.Buffer
	in := []Record{
		{Collection: "worksites", CompanyID: "comp-a", ID: "ws-1", Data: json.RawMessage(`{"name":"Riyadh"}`)},
		{Collection: "worksites", CompanyID: "comp-b", ID: "ws-2", Data: json.RawMessage(`{"name":"Jeddah"}`)},
	}
	if err := WriteJSONL(&buf, in); err != nil {
		t.Fatalf("write failed: %v", err)
	}
	var out []Record
	n, err := ReadJSONL(&buf, "comp-a", func(r Record) error {
		out = append(out, r)
		return nil
	})
	if err != nil || n != 1 || out[0].ID != "ws-1" {
		t.Fatalf("expected 1 filtered record for comp-a, got n=%d out=%+v err=%v", n, out, err)
	}
}
