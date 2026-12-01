package timezone

import (
	"fmt"
	"slices"
	"strings"
	"time"
)

const DefaultTimezone = "Asia/Riyadh"

var DefaultWeekendDays = []string{"FRI", "SAT"}

var validDays = map[string]time.Weekday{
	"SUN": time.Sunday,
	"MON": time.Monday,
	"TUE": time.Tuesday,
	"WED": time.Wednesday,
	"THU": time.Thursday,
	"FRI": time.Friday,
	"SAT": time.Saturday,
}

func ValidateIANA(tz string) (*time.Location, error) {
	if strings.TrimSpace(tz) == "" {
		tz = DefaultTimezone
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return nil, fmt.Errorf("invalid IANA timezone %q: %w", tz, err)
	}
	return loc, nil
}

func NormalizeWeekend(days []string) ([]string, error) {
	if len(days) == 0 {
		return slices.Clone(DefaultWeekendDays), nil
	}
	out := make([]string, 0, len(days))
	for _, d := range days {
		u := strings.ToUpper(strings.TrimSpace(d))
		if _, ok := validDays[u]; !ok {
			return nil, fmt.Errorf("invalid weekday code %q", d)
		}
		if !slices.Contains(out, u) {
			out = append(out, u)
		}
	}
	return out, nil
}

func IsWeekend(utcTime time.Time, ianaTZ string, weekendDays []string) (bool, error) {
	loc, err := ValidateIANA(ianaTZ)
	if err != nil {
		return false, err
	}
	local := utcTime.In(loc)
	wd := local.Weekday()
	for _, code := range weekendDays {
		if target, ok := validDays[strings.ToUpper(code)]; ok && target == wd {
			return true, nil
		}
	}
	return false, nil
}

// IsLate compares a UTC check-in timestamp against a work-site local shift start ("HH:MM").
func IsLate(utcTime time.Time, ianaTZ, shiftStartLocal string, graceMinutes int) (bool, error) {
	loc, err := ValidateIANA(ianaTZ)
	if err != nil {
		return false, err
	}
	local := utcTime.In(loc)
	var hh, mm int
	if _, err := fmt.Sscanf(shiftStartLocal, "%d:%d", &hh, &mm); err != nil {
		return false, fmt.Errorf("invalid shiftStartLocal %q", shiftStartLocal)
	}
	shiftStart := time.Date(local.Year(), local.Month(), local.Day(), hh, mm, 0, 0, loc)
	return local.After(shiftStart.Add(time.Duration(graceMinutes) * time.Minute)), nil
}
