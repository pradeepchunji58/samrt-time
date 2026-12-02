package domain_test

import (
	"testing"

	"smart-attendance/internal/modules/scheduling/domain"
)

func TestResolveEmployeeScheduleTable(t *testing.T) {
	policy := domain.DefaultPolicy("comp-1")
	shifts := map[string]domain.ShiftTemplate{
		"fixed-day": {
			ID:                       "fixed-day",
			Name:                     "Standard Day",
			Type:                     domain.ShiftFixed,
			StartLocal:               "08:00",
			EndLocal:                 "16:00",
			RequiredDailyMinutes:     480,
			BreakMinutes:             30,
			MaxContinuousWorkMinutes: 300,
			GraceLateMinutes:         10,
			OvertimeMultiplier:       1.5,
		},
		"night-cross": {
			ID:                       "night-cross",
			Name:                     "Night Patrol",
			Type:                     domain.ShiftNightCrossMidnight,
			StartLocal:               "22:00",
			EndLocal:                 "06:00",
			RequiredDailyMinutes:     480,
			BreakMinutes:             30,
			MaxContinuousWorkMinutes: 300,
		},
		"remote-2x1": {
			ID:                   "remote-2x1",
			Name:                 "Desert 2w On / 1w Off",
			Type:                 domain.ShiftRemoteRotation,
			StartLocal:           "06:00",
			EndLocal:             "14:00",
			RequiredDailyMinutes: 480,
			RotationWeeksOn:      2,
			RotationWeeksOff:     1,
		},
	}

	holidays := []domain.HolidayEntry{
		{ID: "hol-1", Date: "2026-09-23", Name: "Saudi National Day", WorkSiteID: ""},
	}
	ramadan := []domain.RamadanSchedule{
		{
			ID:                  "ram-1",
			Name:                "Ramadan 2026",
			StartDate:           "2026-02-18",
			EndDate:             "2026-03-19",
			StartLocal:          "09:00",
			EndLocal:            "15:00",
			DailyHours:          6,
			EligibleEmployeeIDs: []string{"emp-1", "emp-night"},
		},
	}

	assignments := []domain.ShiftAssignment{
		{ID: "a1", EmployeeID: "emp-1", ShiftID: "fixed-day", EffectiveFrom: "2026-01-01"},
		{ID: "a2", EmployeeID: "emp-night", ShiftID: "night-cross", EffectiveFrom: "2026-01-01"},
		{ID: "a3", EmployeeID: "emp-remote", ShiftID: "remote-2x1", EffectiveFrom: "2026-05-01"},
	}

	swaps := []domain.ShiftSwapRequest{
		{ID: "sw1", RequesterUserID: "emp-1", TargetUserID: "emp-night", Date: "2026-05-04", RequesterShiftID: "fixed-day", TargetShiftID: "night-cross", Status: domain.SwapApproved},
	}

	cases := []struct {
		name            string
		employeeID      string
		date            string
		wantKind        string
		wantMidnight    bool
		wantReqMinutes  int
		wantRamadan     bool
		wantSwap        bool
	}{
		{"Standard working Sunday", "emp-1", "2026-05-03", "working", false, 480, false, false},
		{"Saudi weekend Friday off", "emp-1", "2026-05-08", "weekly_off", false, 0, false, false},
		{"National Day holiday", "emp-1", "2026-09-23", "holiday", false, 0, false, false},
		{"Night shift crossing midnight", "emp-night", "2026-05-05", "working", true, 480, false, false},
		{"Ramadan 6h eligible day", "emp-1", "2026-02-22", "ramadan", false, 360, true, false},
		{"Remote rotation week 1 ON", "emp-remote", "2026-05-08", "working", false, 480, false, false},
		{"Remote rotation week 3 OFF", "emp-remote", "2026-05-16", "rotation_off", false, 0, false, false},
		{"Approved shift swap applied", "emp-1", "2026-05-04", "working", true, 480, false, true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := domain.ResolveEmployeeSchedule(tc.employeeID, "site-1", tc.date, policy, shifts, assignments, holidays, ramadan, swaps)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got.Kind != tc.wantKind {
				t.Fatalf("kind=%q want=%q", got.Kind, tc.wantKind)
			}
			if got.CrossesMidnight != tc.wantMidnight {
				t.Fatalf("crossesMidnight=%v want=%v", got.CrossesMidnight, tc.wantMidnight)
			}
			if got.RequiredMinutes != tc.wantReqMinutes {
				t.Fatalf("requiredMinutes=%d want=%d", got.RequiredMinutes, tc.wantReqMinutes)
			}
			if got.IsRamadan != tc.wantRamadan {
				t.Fatalf("isRamadan=%v want=%v", got.IsRamadan, tc.wantRamadan)
			}
			if got.IsSwapApplied != tc.wantSwap {
				t.Fatalf("isSwapApplied=%v want=%v", got.IsSwapApplied, tc.wantSwap)
			}
		})
	}
}
