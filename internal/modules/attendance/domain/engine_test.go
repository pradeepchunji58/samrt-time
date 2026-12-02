package domain_test

import (
	"testing"
	"time"

	"smart-attendance/internal/modules/attendance/domain"
)

func TestEvaluateDailyAttendanceAllNineStatusesAndRecalculation(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Riyadh")
	ts := func(hour, min int) time.Time {
		return time.Date(2026, 6, 7, hour, min, 0, 0, loc).UTC()
	}
	baseSched := domain.ScheduleExpectation{
		Kind:                    "working",
		IsWorkingDay:            true,
		StartLocal:              "08:30",
		EndLocal:                "17:00",
		RequiredMinutes:         480,
		GraceLateMinutes:        10,
		GraceEarlyLeaveMinutes:  5,
		HalfDayThresholdMinutes: 240,
		OvertimeThresholdMinutes: 480,
	}

	// 1. Present (with 30m break subtracted cleanly + overtime check)
	present := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID: "e1", Date: "2026-06-07", Timezone: "Asia/Riyadh", Schedule: baseSched, NowUTC: ts(18, 0),
		Punches: []domain.RawPunchEvent{
			{Action: domain.ActionCheckIn, ServerTimeUTC: ts(8, 30)},
			{Action: domain.ActionBreakStart, ServerTimeUTC: ts(12, 30)},
			{Action: domain.ActionBreakEnd, ServerTimeUTC: ts(13, 0)},
			{Action: domain.ActionCheckOut, ServerTimeUTC: ts(17, 30)},
		},
	})
	if present.Status != domain.DailyPresent || present.WorkedMinutes != 510 || present.BreakMinutes != 30 || present.OvertimeMinutes != 30 {
		t.Fatalf("unexpected Present summary: %+v", present)
	}

	// 2. Late
	late := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID: "e1", Date: "2026-06-07", Timezone: "Asia/Riyadh", Schedule: baseSched, NowUTC: ts(18, 0),
		Punches: []domain.RawPunchEvent{
			{Action: domain.ActionCheckIn, ServerTimeUTC: ts(9, 0)},
			{Action: domain.ActionCheckOut, ServerTimeUTC: ts(17, 30)},
		},
	})
	if late.Status != domain.DailyLate || late.LateMinutes != 30 {
		t.Fatalf("expected Late, got %+v", late)
	}

	// 3. EarlyLeave
	early := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID: "e1", Date: "2026-06-07", Timezone: "Asia/Riyadh", Schedule: baseSched, NowUTC: ts(18, 0),
		Punches: []domain.RawPunchEvent{
			{Action: domain.ActionCheckIn, ServerTimeUTC: ts(8, 30)},
			{Action: domain.ActionCheckOut, ServerTimeUTC: ts(16, 0)},
		},
	})
	if early.Status != domain.DailyEarlyLeave || early.EarlyLeaveMins != 60 {
		t.Fatalf("expected EarlyLeave, got %+v", early)
	}

	// 4. HalfDay
	half := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID: "e1", Date: "2026-06-07", Timezone: "Asia/Riyadh", Schedule: baseSched, NowUTC: ts(18, 0),
		Punches: []domain.RawPunchEvent{
			{Action: domain.ActionCheckIn, ServerTimeUTC: ts(8, 30)},
			{Action: domain.ActionCheckOut, ServerTimeUTC: ts(11, 30)},
		},
	})
	if half.Status != domain.DailyHalfDay {
		t.Fatalf("expected HalfDay, got %+v", half)
	}

	// 5. MissingPunch
	missing := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID: "e1", Date: "2026-06-07", Timezone: "Asia/Riyadh", Schedule: baseSched, NowUTC: ts(18, 0),
		Punches: []domain.RawPunchEvent{{Action: domain.ActionCheckIn, ServerTimeUTC: ts(8, 30)}},
	})
	if missing.Status != domain.DailyMissingPunch || !missing.NeedsReview {
		t.Fatalf("expected MissingPunch, got %+v", missing)
	}

	// 6. Absent
	absent := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID: "e1", Date: "2026-06-07", Timezone: "Asia/Riyadh", Schedule: baseSched, DayFinished: true, NowUTC: ts(18, 0),
	})
	if absent.Status != domain.DailyAbsent {
		t.Fatalf("expected Absent, got %+v", absent)
	}

	// 7. OnLeave
	leave := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID: "e1", Date: "2026-06-07", Timezone: "Asia/Riyadh", Schedule: baseSched, OnLeave: true, NowUTC: ts(18, 0),
	})
	if leave.Status != domain.DailyOnLeave {
		t.Fatalf("expected OnLeave, got %+v", leave)
	}

	// 8. Holiday
	holSched := baseSched
	holSched.IsWorkingDay = false
	holSched.IsHoliday = true
	holiday := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID: "e1", Date: "2026-06-07", Timezone: "Asia/Riyadh", Schedule: holSched, NowUTC: ts(18, 0),
	})
	if holiday.Status != domain.DailyHoliday {
		t.Fatalf("expected Holiday, got %+v", holiday)
	}

	// 9. WeeklyOff
	offSched := baseSched
	offSched.IsWorkingDay = false
	offSched.IsWeeklyOff = true
	wkOff := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID: "e1", Date: "2026-06-07", Timezone: "Asia/Riyadh", Schedule: offSched, NowUTC: ts(18, 0),
	})
	if wkOff.Status != domain.DailyWeeklyOff {
		t.Fatalf("expected WeeklyOff, got %+v", wkOff)
	}

	// Recalculation preserves calculation history versions
	recalc := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID:   "e1",
		Date:         "2026-06-07",
		Timezone:     "Asia/Riyadh",
		Schedule:     baseSched,
		ExistingHist: missing.History,
		Reason:       "Manual check-out correction",
		ActorUserID:  "hr-1",
		NowUTC:       ts(19, 0),
		Punches: []domain.RawPunchEvent{
			{Action: domain.ActionCheckIn, ServerTimeUTC: ts(8, 30)},
			{Action: domain.ActionCheckOut, ServerTimeUTC: ts(17, 0)},
		},
	})
	if len(recalc.History) != 2 || recalc.Status != domain.DailyPresent {
		t.Fatalf("expected version 2 calculation history -> Present, got %+v", recalc)
	}
}
