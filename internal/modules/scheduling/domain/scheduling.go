package domain

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

var (
	ErrShiftNotFound        = errors.New("shift template not found")
	ErrAssignmentNotFound   = errors.New("shift assignment not found")
	ErrSwapNotFound         = errors.New("shift swap request not found")
	ErrInvalidShift         = errors.New("invalid shift configuration")
	ErrInvalidPolicy        = errors.New("invalid scheduling policy")
	ErrInvalidSwap          = errors.New("invalid shift swap request")
)

type ShiftType string

const (
	ShiftFixed              ShiftType = "fixed"
	ShiftFlexible           ShiftType = "flexible"
	ShiftRotating           ShiftType = "rotating"
	ShiftSplit              ShiftType = "split"
	ShiftNightCrossMidnight ShiftType = "night_cross_midnight"
	ShiftRemoteRotation     ShiftType = "remote_rotation"
)

type ShiftSegment struct {
	StartLocal string `json:"startLocal"`
	EndLocal   string `json:"endLocal"`
}

type ShiftTemplate struct {
	ID                       string         `json:"id"`
	CompanyID                string         `json:"companyId"`
	Name                     string         `json:"name"`
	Type                     ShiftType      `json:"type"`
	StartLocal               string         `json:"startLocal"`
	EndLocal                 string         `json:"endLocal"`
	SecondSegment            *ShiftSegment  `json:"secondSegment,omitempty"`
	RequiredDailyMinutes     int            `json:"requiredDailyMinutes"`
	BreakMinutes             int            `json:"breakMinutes"`
	MaxContinuousWorkMinutes int            `json:"maxContinuousWorkMinutes"`
	GraceLateMinutes         int            `json:"graceLateMinutes"`
	GraceEarlyLeaveMinutes   int            `json:"graceEarlyLeaveMinutes"`
	HalfDayThresholdMinutes  int            `json:"halfDayThresholdMinutes"`
	PunchWindowBeforeMinutes int            `json:"punchWindowBeforeMinutes"`
	PunchWindowAfterMinutes  int            `json:"punchWindowAfterMinutes"`
	OvertimeThresholdMinutes int            `json:"overtimeThresholdMinutes"`
	OvertimeMultiplier       float64        `json:"overtimeMultiplier"`
	RotationDaysOn           int            `json:"rotationDaysOn,omitempty"`
	RotationDaysOff          int            `json:"rotationDaysOff,omitempty"`
	RotationWeeksOn          int            `json:"rotationWeeksOn,omitempty"`
	RotationWeeksOff         int            `json:"rotationWeeksOff,omitempty"`
	CreatedAtUTC             time.Time      `json:"createdAtUtc"`
}

type SchedulingPolicy struct {
	ID                        string    `json:"id"`
	CompanyID                 string    `json:"companyId"`
	EffectiveFrom             string    `json:"effectiveFrom"` // YYYY-MM-DD
	StandardDailyHours        float64   `json:"standardDailyHours"`
	StandardWeeklyHours       float64   `json:"standardWeeklyHours"`
	RamadanDailyHours         float64   `json:"ramadanDailyHours"`
	RamadanWeeklyHours        float64   `json:"ramadanWeeklyHours"`
	OvertimeMultiplier        float64   `json:"overtimeMultiplier"`
	MaxContinuousHoursNoBreak float64   `json:"maxContinuousHoursNoBreak"`
	MinBreakMinutes           int       `json:"minBreakMinutes"`
	WeeklyOffDays             []string  `json:"weeklyOffDays"`
	UpdatedAtUTC              time.Time `json:"updatedAtUtc"`
}

type HolidayEntry struct {
	ID         string `json:"id"`
	CompanyID  string `json:"companyId"`
	Date       string `json:"date"` // YYYY-MM-DD
	Name       string `json:"name"`
	WorkSiteID string `json:"workSiteId,omitempty"` // empty means company-wide
	Paid       bool   `json:"paid"`
}

type RamadanSchedule struct {
	ID                 string   `json:"id"`
	CompanyID          string   `json:"companyId"`
	Name               string   `json:"name"`
	StartDate          string   `json:"startDate"` // YYYY-MM-DD
	EndDate            string   `json:"endDate"`   // YYYY-MM-DD
	StartLocal         string   `json:"startLocal"`
	EndLocal           string   `json:"endLocal"`
	EligibleEmployeeIDs []string `json:"eligibleEmployeeIds,omitempty"` // empty = all company employees
	DailyHours         float64  `json:"dailyHours"`
	WeeklyHours        float64  `json:"weeklyHours"`
}

type ShiftAssignment struct {
	ID            string    `json:"id"`
	CompanyID     string    `json:"companyId"`
	EmployeeID    string    `json:"employeeId"`
	Department    string    `json:"department,omitempty"`
	WorkSiteID    string    `json:"workSiteId,omitempty"`
	ShiftID       string    `json:"shiftId"`
	EffectiveFrom string    `json:"effectiveFrom"` // YYYY-MM-DD
	EffectiveTo   string    `json:"effectiveTo,omitempty"`
	Published     bool      `json:"published"`
	CreatedAtUTC  time.Time `json:"createdAtUtc"`
}

type SwapStatus string

const (
	SwapPending  SwapStatus = "Pending"
	SwapApproved SwapStatus = "Approved"
	SwapRejected SwapStatus = "Rejected"
)

type ShiftSwapRequest struct {
	ID                 string     `json:"id"`
	CompanyID          string     `json:"companyId"`
	RequesterUserID    string     `json:"requesterUserId"`
	TargetUserID       string     `json:"targetUserId"`
	Date               string     `json:"date"` // YYYY-MM-DD
	RequesterShiftID   string     `json:"requesterShiftId"`
	TargetShiftID      string     `json:"targetShiftId"`
	Reason             string     `json:"reason"`
	Status             SwapStatus `json:"status"`
	ReviewedBy         string     `json:"reviewedBy,omitempty"`
	ReviewedAtUTC      *time.Time `json:"reviewedAtUtc,omitempty"`
	CreatedAtUTC       time.Time  `json:"createdAtUtc"`
}

type ResolvedSchedule struct {
	EmployeeID               string    `json:"employeeId"`
	Date                     string    `json:"date"`
	Kind                     string    `json:"kind"` // working | holiday | weekly_off | rotation_off | ramadan | unassigned
	IsWorkingDay             bool      `json:"isWorkingDay"`
	IsHoliday                bool      `json:"isHoliday"`
	HolidayName              string    `json:"holidayName,omitempty"`
	IsWeeklyOff              bool      `json:"isWeeklyOff"`
	IsRamadan                bool      `json:"isRamadan"`
	IsSwapApplied            bool      `json:"isSwapApplied"`
	ShiftID                  string    `json:"shiftId,omitempty"`
	ShiftName                string    `json:"shiftName,omitempty"`
	ShiftType                ShiftType `json:"shiftType,omitempty"`
	StartLocal               string    `json:"startLocal,omitempty"`
	EndLocal                 string    `json:"endLocal,omitempty"`
	CrossesMidnight          bool      `json:"crossesMidnight"`
	RequiredMinutes          int       `json:"requiredMinutes"`
	BreakMinutes             int       `json:"breakMinutes"`
	MaxContinuousWorkMinutes int       `json:"maxContinuousWorkMinutes"`
	GraceLateMinutes         int       `json:"graceLateMinutes"`
	GraceEarlyLeaveMinutes   int       `json:"graceEarlyLeaveMinutes"`
	HalfDayThresholdMinutes  int       `json:"halfDayThresholdMinutes"`
	OvertimeThresholdMinutes int       `json:"overtimeThresholdMinutes"`
	OvertimeMultiplier       float64   `json:"overtimeMultiplier"`
}

func DefaultPolicy(companyID string) SchedulingPolicy {
	return SchedulingPolicy{
		ID:                        "default-" + companyID,
		CompanyID:                 companyID,
		EffectiveFrom:             "2025-01-01",
		StandardDailyHours:        8,
		StandardWeeklyHours:       48,
		RamadanDailyHours:         6,
		RamadanWeeklyHours:        36,
		OvertimeMultiplier:        1.5,
		MaxContinuousHoursNoBreak: 5,
		MinBreakMinutes:           30,
		WeeklyOffDays:             []string{"FRI", "SAT"},
		UpdatedAtUTC:              time.Now().UTC(),
	}
}

func ParseHHMM(hhmm string) (int, error) {
	parts := strings.Split(strings.TrimSpace(hhmm), ":")
	if len(parts) != 2 {
		return 0, fmt.Errorf("invalid HH:MM time %q", hhmm)
	}
	var h, m int
	if _, err := fmt.Sscanf(parts[0]+":"+parts[1], "%d:%d", &h, &m); err != nil {
		return 0, err
	}
	if h < 0 || h > 23 || m < 0 || m > 59 {
		return 0, fmt.Errorf("time out of range %q", hhmm)
	}
	return h*60 + m, nil
}

func weekdayCode(wd time.Weekday) string {
	switch wd {
	case time.Sunday:
		return "SUN"
	case time.Monday:
		return "MON"
	case time.Tuesday:
		return "TUE"
	case time.Wednesday:
		return "WED"
	case time.Thursday:
		return "THU"
	case time.Friday:
		return "FRI"
	case time.Saturday:
		return "SAT"
	default:
		return ""
	}
}

// ResolveEmployeeSchedule deterministically computes the effective schedule for any employee on a given YYYY-MM-DD date.
func ResolveEmployeeSchedule(
	employeeID string,
	workSiteID string,
	dateStr string,
	policy SchedulingPolicy,
	shifts map[string]ShiftTemplate,
	assignments []ShiftAssignment,
	holidays []HolidayEntry,
	ramadan []RamadanSchedule,
	swaps []ShiftSwapRequest,
) (ResolvedSchedule, error) {
	dt, err := time.Parse("2006-01-02", dateStr)
	if err != nil {
		return ResolvedSchedule{}, fmt.Errorf("invalid date %q: %w", dateStr, err)
	}

	// 1. Holidays override working shifts (site-specific or company-wide).
	for _, h := range holidays {
		if h.Date == dateStr && (h.WorkSiteID == "" || h.WorkSiteID == workSiteID) {
			return ResolvedSchedule{
				EmployeeID:         employeeID,
				Date:               dateStr,
				Kind:               "holiday",
				IsHoliday:          true,
				HolidayName:        h.Name,
				OvertimeMultiplier: policy.OvertimeMultiplier,
			}, nil
		}
	}

	// 2. Find active assignment with latest EffectiveFrom <= dateStr.
	var active *ShiftAssignment
	for i := range assignments {
		a := assignments[i]
		if a.EmployeeID != employeeID {
			continue
		}
		if a.EffectiveFrom > dateStr {
			continue
		}
		if a.EffectiveTo != "" && dateStr > a.EffectiveTo {
			continue
		}
		if active == nil || a.EffectiveFrom > active.EffectiveFrom || (a.EffectiveFrom == active.EffectiveFrom && a.CreatedAtUTC.After(active.CreatedAtUTC)) {
			copyA := a
			active = &copyA
		}
	}

	// 3. Apply approved shift swaps for the exact date.
	swappedShiftID := ""
	swapApplied := false
	for _, sw := range swaps {
		if sw.Status != SwapApproved || sw.Date != dateStr {
			continue
		}
		if sw.RequesterUserID == employeeID && sw.TargetShiftID != "" {
			swappedShiftID = sw.TargetShiftID
			swapApplied = true
			break
		}
		if sw.TargetUserID == employeeID && sw.RequesterShiftID != "" {
			swappedShiftID = sw.RequesterShiftID
			swapApplied = true
			break
		}
	}

	// 4. Weekly off check (skip weekly off if an approved swap explicitly gave them a shift, or if on remote_rotation active duty).
	dayCode := weekdayCode(dt.Weekday())
	isWeeklyOff := false
	for _, off := range policy.WeeklyOffDays {
		if strings.EqualFold(strings.TrimSpace(off), dayCode) {
			isWeeklyOff = true
			break
		}
	}

	shiftID := swappedShiftID
	if shiftID == "" && active != nil {
		shiftID = active.ShiftID
	}
	if shiftID == "" {
		if isWeeklyOff {
			return ResolvedSchedule{EmployeeID: employeeID, Date: dateStr, Kind: "weekly_off", IsWeeklyOff: true, OvertimeMultiplier: policy.OvertimeMultiplier}, nil
		}
		return ResolvedSchedule{EmployeeID: employeeID, Date: dateStr, Kind: "unassigned", OvertimeMultiplier: policy.OvertimeMultiplier}, nil
	}

	tpl, ok := shifts[shiftID]
	if !ok {
		return ResolvedSchedule{}, ErrShiftNotFound
	}

	// 5. Remote-site or rotating shift N-on / M-off cycle math (does not pause on weekends when remote rotation uses weeks on/off).
	if tpl.Type == ShiftRemoteRotation && active != nil && tpl.RotationWeeksOn > 0 {
		startDt, err := time.Parse("2006-01-02", active.EffectiveFrom)
		if err == nil {
			daysSince := int(dt.Sub(startDt).Hours() / 24)
			if daysSince < 0 {
				daysSince = 0
			}
			onDays := tpl.RotationWeeksOn * 7
			offDays := tpl.RotationWeeksOff * 7
			cycle := onDays + offDays
			if cycle > 0 && (daysSince%cycle) >= onDays {
				return ResolvedSchedule{
					EmployeeID:         employeeID,
					Date:               dateStr,
					Kind:               "rotation_off",
					ShiftID:            tpl.ID,
					ShiftName:          tpl.Name,
					ShiftType:          tpl.Type,
					OvertimeMultiplier: policy.OvertimeMultiplier,
				}, nil
			}
		}
	} else if tpl.Type == ShiftRotating && active != nil && tpl.RotationDaysOn > 0 {
		startDt, err := time.Parse("2006-01-02", active.EffectiveFrom)
		if err == nil {
			daysSince := int(dt.Sub(startDt).Hours() / 24)
			cycle := tpl.RotationDaysOn + tpl.RotationDaysOff
			if cycle > 0 && (daysSince%cycle) >= tpl.RotationDaysOn {
				return ResolvedSchedule{
					EmployeeID:         employeeID,
					Date:               dateStr,
					Kind:               "rotation_off",
					ShiftID:            tpl.ID,
					ShiftName:          tpl.Name,
					ShiftType:          tpl.Type,
					OvertimeMultiplier: policy.OvertimeMultiplier,
				}, nil
			}
		}
	} else if isWeeklyOff && !swapApplied {
		return ResolvedSchedule{
			EmployeeID:         employeeID,
			Date:               dateStr,
			Kind:               "weekly_off",
			IsWeeklyOff:        true,
			ShiftID:            tpl.ID,
			ShiftName:          tpl.Name,
			ShiftType:          tpl.Type,
			OvertimeMultiplier: policy.OvertimeMultiplier,
		}, nil
	}

	startLocal := tpl.StartLocal
	endLocal := tpl.EndLocal
	requiredMin := tpl.RequiredDailyMinutes
	if requiredMin <= 0 {
		requiredMin = int(policy.StandardDailyHours * 60)
	}
	breakMin := tpl.BreakMinutes
	if breakMin <= 0 {
		breakMin = policy.MinBreakMinutes
	}
	maxCont := tpl.MaxContinuousWorkMinutes
	if maxCont <= 0 {
		maxCont = int(policy.MaxContinuousHoursNoBreak * 60)
	}
	otMult := tpl.OvertimeMultiplier
	if otMult <= 0 {
		otMult = policy.OvertimeMultiplier
	}
	otThresh := tpl.OvertimeThresholdMinutes
	if otThresh <= 0 {
		otThresh = requiredMin
	}

	// 6. Check Ramadan reduction schedule eligibility.
	isRamadan := false
	kind := "working"
	for _, r := range ramadan {
		if dateStr >= r.StartDate && dateStr <= r.EndDate {
			eligible := len(r.EligibleEmployeeIDs) == 0
			for _, eid := range r.EligibleEmployeeIDs {
				if eid == employeeID {
					eligible = true
					break
				}
			}
			if eligible {
				isRamadan = true
				kind = "ramadan"
				if strings.TrimSpace(r.StartLocal) != "" {
					startLocal = r.StartLocal
				}
				if strings.TrimSpace(r.EndLocal) != "" {
					endLocal = r.EndLocal
				}
				ramHours := r.DailyHours
				if ramHours <= 0 {
					ramHours = policy.RamadanDailyHours
				}
				if ramHours <= 0 {
					ramHours = 6
				}
				requiredMin = int(ramHours * 60)
				otThresh = requiredMin
				break
			}
		}
	}

	sMin, sErr := ParseHHMM(startLocal)
	eMin, eErr := ParseHHMM(endLocal)
	crossMidnight := tpl.Type == ShiftNightCrossMidnight || (sErr == nil && eErr == nil && eMin <= sMin)

	halfDay := tpl.HalfDayThresholdMinutes
	if halfDay <= 0 {
		halfDay = requiredMin / 2
	}

	return ResolvedSchedule{
		EmployeeID:               employeeID,
		Date:                     dateStr,
		Kind:                     kind,
		IsWorkingDay:             true,
		IsRamadan:                isRamadan,
		IsSwapApplied:            swapApplied,
		ShiftID:                  tpl.ID,
		ShiftName:                tpl.Name,
		ShiftType:                tpl.Type,
		StartLocal:               startLocal,
		EndLocal:                 endLocal,
		CrossesMidnight:          crossMidnight,
		RequiredMinutes:          requiredMin,
		BreakMinutes:             breakMin,
		MaxContinuousWorkMinutes: maxCont,
		GraceLateMinutes:         tpl.GraceLateMinutes,
		GraceEarlyLeaveMinutes:   tpl.GraceEarlyLeaveMinutes,
		HalfDayThresholdMinutes:  halfDay,
		OvertimeThresholdMinutes: otThresh,
		OvertimeMultiplier:       otMult,
	}, nil
}
