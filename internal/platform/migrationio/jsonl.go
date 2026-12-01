package migrationio

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

// Record is a database-neutral JSON Lines record used to export/import between MongoDB, Memory, or future SQL adapters.
type Record struct {
	Collection string          `json:"collection"`
	CompanyID  string          `json:"companyId"`
	ID         string          `json:"id"`
	Data       json.RawMessage `json:"data"`
}

func WriteJSONL(w io.Writer, records []Record) error {
	bw := bufio.NewWriter(w)
	for _, rec := range records {
		if rec.Collection == "" || rec.ID == "" {
			return fmt.Errorf("jsonl record requires collection and id")
		}
		line, err := json.Marshal(rec)
		if err != nil {
			return err
		}
		if _, err := bw.Write(line); err != nil {
			return err
		}
		if err := bw.WriteByte('\n'); err != nil {
			return err
		}
	}
	return bw.Flush()
}

func ReadJSONL(r io.Reader, companyFilter string, handler func(Record) error) (int, error) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	count := 0
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var rec Record
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			return count, fmt.Errorf("decode jsonl line: %w", err)
		}
		if companyFilter != "" && rec.CompanyID != companyFilter {
			continue
		}
		if err := handler(rec); err != nil {
			return count, err
		}
		count++
	}
	return count, scanner.Err()
}
