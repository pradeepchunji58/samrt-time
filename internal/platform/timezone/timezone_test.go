package timezone

import (
	"testing"
	"time"
)

func TestWeekendAndLateEvaluation(t *testing.T) {
	// 2026-12-04 is a Friday in Asia/Riyadh (UTC+3).
	fridayUTC := time.Date(2026, 12, 4, 6, 0, 0, 0, time.UTC)
	isWknd, err := IsWeekend(fridayUTC, DefaultTimezone, []string{"FRI", "SAT"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !isWknd {
		t.Fatalf("expected Friday in Asia/Riyadh to be weekend")
	}

	// 06:00 UTC is 09:00 Asia/Riyadh -> late for 08:30 shift with 10 min grace.
	late, err := IsLate(fridayUTC, DefaultTimezone, "08:30", 10)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !late {
		t.Fatalf("expected 09:00 Asia/Riyadh to be late for 08:30 shift")
	}
}
