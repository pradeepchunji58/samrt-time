package domain

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

type ScheduleExpectation struct {
	Kind                     string // working | holiday | weekly_off | rotation_off | ramadan | unassigned
	IsWorkingDay             bool
	IsHoliday                bool
	IsWeeklyOff              bool
	StartLocal               string
	EndLocal                 string
	CrossesMidnight          bool
	RequiredMinutes          int
	GraceLateMinutes         int
	GraceEarlyLeaveMinutes   int
	HalfDayThresholdMinutes  int
	OvertimeThresholdMinutes int
}

type EngineInput struct {
	EmployeeID   string
	EmployeeName string
	Date         string // YYYY-MM-DD
	Timezone     string
	Schedule     ScheduleExpectation
	OnLeave      bool
	Punches      []RawPunchEvent
	DayFinished  bool // true if evaluating past day or end-of-shift
	ExistingHist []CalculationHistoryEntry
	Reason       string
	ActorUserID  string
	NowUTC       time.Time
}

func parseHHMMMin(hhmm string) (int, bool) {
	parts := strings.Split(strings.TrimSpace(hhmm), ":")
	if len(parts) != 2 {
		return 0, false
	}
	var h, m int
	if _, err := fmt.Sscanf(parts[0]+":"+parts[1], "%d:%d", &h, &m); err != nil {
		return 0, false
	}
	return h*60 + m, true
}

// EvaluateDailyAttendance deterministically computes daily attendance status and minutes from immutable raw punches.
func EvaluateDailyAttendance(in EngineInput) DailySummary {
	loc, err := time.LoadLocation(in.Timezone)
	if err != nil {
		loc = time.UTC
	}
	summary := DailySummary{
		ID:           in.EmployeeID + ":" + in.Date,
		EmployeeID:   in.EmployeeID,
		EmployeeName: in.EmployeeName,
		Date:         in.Date,
		Timezone:     loc.String(),
		UpdatedAtUTC: in.NowUTC,
	}

	punches := make([]RawPunchEvent, len(in.Punches))
	copy(punches, in.Punches)
	sort.Slice(punches, func(i, j int) bool {
		return punches[i].ServerTimeUTC.Before(punches[j].ServerTimeUTC)
	})

	var firstIn *time.Time
	var lastOut *time.Time
	var breakStart *time.Time
	breakMins := 0

	var currentIn *time.Time
	workedRawMins := 0
	for _, p := range punches {
		ts := p.ServerTimeUTC
		switch p.Action {
		case ActionCheckIn:
			if firstIn == nil {
				t := ts
				firstIn = &t
			}
			if currentIn == nil {
				t := ts
				currentIn = &t
			}
		case ActionBreakStart:
			if breakStart == nil {
				t := ts
				breakStart = &t
			}
		case ActionBreakEnd:
			if breakStart != nil {
				diff := int(ts.Sub(*breakStart).Minutes())
				if diff > 0 {
					breakMins += diff
				}
				breakStart = nil
			}
		case ActionCheckOut:
			t := ts
			lastOut = &t
			if currentIn != nil {
				diff := int(ts.Sub(*currentIn).Minutes())
				if diff > 0 {
					workedRawMins += diff
				}
				currentIn = nil
			}
		}
	}

	workedMins := workedRawMins - breakMins
	if workedMins < 0 {
		workedMins = 0
	}
	summary.FirstInUTC = firstIn
	summary.LastOutUTC = lastOut
	summary.WorkedMinutes = workedMins
	summary.BreakMinutes = breakMins

	otThreshold := in.Schedule.OvertimeThresholdMinutes
	if otThreshold <= 0 {
		otThreshold = in.Schedule.RequiredMinutes
	}
	if otThreshold > 0 && workedMins > otThreshold {
		summary.OvertimeMinutes = workedMins - otThreshold
	}

	if in.OnLeave && firstIn == nil {
		summary.Status = DailyOnLeave
	} else if in.Schedule.IsHoliday && firstIn == nil {
		summary.Status = DailyHoliday
	} else if in.Schedule.IsWeeklyOff && firstIn == nil {
		summary.Status = DailyWeeklyOff
	} else if firstIn == nil {
		if in.DayFinished && in.Schedule.IsWorkingDay {
			summary.Status = DailyAbsent
		} else if !in.Schedule.IsWorkingDay {
			summary.Status = DailyWeeklyOff
		} else {
			summary.Status = DailyAbsent
		}
	} else if currentIn != nil {
		summary.Status = DailyMissingPunch
		summary.NeedsReview = true
	} else {
		// Evaluate lateness, early leave, half-day against local schedule window
		dayMidnight, _ := time.ParseInLocation("2006-01-02", in.Date, loc)
		var lateMins, earlyMins int
		if sMin, ok := parseHHMMMin(in.Schedule.StartLocal); ok {
			schedStart := dayMidnight.Add(time.Duration(sMin) * time.Minute)
			grace := in.Schedule.GraceLateMinutes
			if grace <= 0 {
				grace = 10
			}
			diff := int(firstIn.In(loc).Sub(schedStart).Minutes())
			if diff > grace {
				lateMins = diff
			}
		}
		if eMin, ok := parseHHMMMin(in.Schedule.EndLocal); ok && lastOut != nil {
			schedEnd := dayMidnight.Add(time.Duration(eMin) * time.Minute)
			if in.Schedule.CrossesMidnight {
				schedEnd = schedEnd.Add(24 * time.Hour)
			}
			diff := int(schedEnd.Sub(lastOut.In(loc)).Minutes())
			if diff > in.Schedule.GraceEarlyLeaveMinutes {
				earlyMins = diff
			}
		}
		summary.LateMinutes = lateMins
		summary.EarlyLeaveMins = earlyMins

		halfDayThreshold := in.Schedule.HalfDayThresholdMinutes
		if halfDayThreshold <= 0 && in.Schedule.RequiredMinutes > 0 {
			halfDayThreshold = in.Schedule.RequiredMinutes / 2
		}
		if halfDayThreshold > 0 && workedMins > 0 && workedMins < halfDayThreshold {
			summary.Status = DailyHalfDay
		} else if lateMins > 0 {
			summary.Status = DailyLate
		} else if earlyMins > 0 {
			summary.Status = DailyEarlyLeave
		} else {
			summary.Status = DailyPresent
		}
	}

	hist := make([]CalculationHistoryEntry, len(in.ExistingHist))
	copy(hist, in.ExistingHist)
	reason := strings.TrimSpace(in.Reason)
	if reason == "" {
		reason = "Automated rules engine calculation"
	}
	actor := in.ActorUserID
	if actor == "" {
		actor = "system"
	}
	hist = append(hist, CalculationHistoryEntry{
		Version:       len(hist) + 1,
		Status:        summary.Status,
		WorkedMinutes: summary.WorkedMinutes,
		BreakMinutes:  summary.BreakMinutes,
		OvertimeMins:  summary.OvertimeMinutes,
		Reason:        reason,
		ActorUserID:   actor,
		AtUTC:         in.NowUTC,
	})
	summary.History = hist
	return summary
}
