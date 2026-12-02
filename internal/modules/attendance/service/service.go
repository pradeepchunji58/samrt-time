package service

import (
	"context"
	"errors"
	"math"
	"strings"
	"time"

	"smart-attendance/internal/modules/attendance/domain"
	attEvents "smart-attendance/internal/modules/attendance/events"
	"smart-attendance/internal/modules/attendance/repository"
	gfDomain "smart-attendance/internal/modules/geofence/domain"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/timezone"
	"smart-attendance/internal/platform/uow"
)

type WorkSiteInfo struct {
	ID              string
	Name            string
	Timezone        string
	Latitude        float64
	Longitude       float64
	RadiusMeters    int
	ShiftStartLocal string
	IsRemoteArea    bool
}

type GeofenceEvaluator func(ctx context.Context, zoneID, employeeID, workSiteID string, in gfDomain.GeofenceCheckInput) (gfDomain.GeofenceEvaluation, error)
type ScheduleResolver func(ctx context.Context, employeeID, workSiteID, dateStr string) (domain.ScheduleExpectation, error)

type Service struct {
	repo         repository.AttendanceRepository
	punchSources map[domain.PunchSourceType]domain.PunchSource
	uow          uow.UnitOfWork
	bus          events.Bus
	siteFn       func(ctx context.Context, siteID string) (WorkSiteInfo, error)
	weekendFn    func(ctx context.Context, companyID string) ([]string, error)
	geofenceFn   GeofenceEvaluator
	scheduleFn   ScheduleResolver
	teamFilterFn func(ctx context.Context, actor security.Principal) (map[string]bool, error)
	nowFn        func() time.Time
}

func NewService(
	repo repository.AttendanceRepository,
	unit uow.UnitOfWork,
	bus events.Bus,
	siteFn func(ctx context.Context, siteID string) (WorkSiteInfo, error),
	weekendFn func(ctx context.Context, companyID string) ([]string, error),
) *Service {
	webMobile := domain.WebMobilePunchSource{}
	return &Service{
		repo: repo,
		punchSources: map[domain.PunchSourceType]domain.PunchSource{
			domain.SourceWeb:    webMobile,
			domain.SourceMobile: webMobile,
			domain.SourceManual: webMobile,
		},
		uow:       unit,
		bus:       bus,
		siteFn:    siteFn,
		weekendFn: weekendFn,
		nowFn:     func() time.Time { return time.Now().UTC() },
	}
}

func (s *Service) SetGeofenceEvaluator(fn GeofenceEvaluator) { s.geofenceFn = fn }
func (s *Service) SetScheduleResolver(fn ScheduleResolver)   { s.scheduleFn = fn }
func (s *Service) SetTeamFilter(fn func(ctx context.Context, actor security.Principal) (map[string]bool, error)) {
	s.teamFilterFn = fn
}

type CheckInInput struct {
	EmployeeID     string
	EmployeeName   string
	WorkSiteID     string
	ZoneID         string
	Mode           domain.PunchMode
	Source         domain.PunchSourceType
	Latitude       *float64
	Longitude      *float64
	AccuracyMeters float64
	DeviceID       string
	DeviceTimeUTC  *time.Time
	PhotoBase64    string
	RemoteNote     string
	IdempotencyKey string
}

func (s *Service) CheckIn(ctx context.Context, in CheckInInput) (domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	now := s.nowFn()
	if locked, _ := s.repo.IsMonthLocked(ctx, cid, now.Format("2006-01")); locked {
		return domain.AttendanceRecord{}, domain.ErrMonthLocked
	}
	if _, err := s.repo.FindOpenByEmployee(ctx, in.EmployeeID); err == nil {
		return domain.AttendanceRecord{}, domain.ErrAlreadyCheckedIn
	}
	site, err := s.siteFn(ctx, in.WorkSiteID)
	if err != nil {
		return domain.AttendanceRecord{}, domain.ErrInvalidPunch
	}

	var distPtr *float64
	var riskFlags []string
	approval := domain.ApprovalAutoVerified
	if in.Mode == domain.ModeRemoteNoBiometric || site.IsRemoteArea {
		in.Mode = domain.ModeRemoteNoBiometric
		if strings.TrimSpace(in.RemoteNote) == "" {
			return domain.AttendanceRecord{}, domain.ErrInvalidPunch
		}
		approval = domain.ApprovalPendingReview
		if in.Latitude != nil && in.Longitude != nil {
			d := haversineMeters(site.Latitude, site.Longitude, *in.Latitude, *in.Longitude)
			distPtr = &d
		}
	} else {
		if in.Latitude == nil || in.Longitude == nil {
			return domain.AttendanceRecord{}, domain.ErrInvalidPunch
		}
		if s.geofenceFn != nil {
			eval, gerr := s.geofenceFn(ctx, in.ZoneID, in.EmployeeID, site.ID, gfDomain.GeofenceCheckInput{
				Lat:            *in.Latitude,
				Lng:            *in.Longitude,
				AccuracyMeters: in.AccuracyMeters,
				DeviceID:       in.DeviceID,
				DeviceTimeUTC:  in.DeviceTimeUTC,
				ServerTimeUTC:  now,
				OutsideReason:  in.RemoteNote,
			})
			if gerr == nil {
				distPtr = &eval.DistanceMeters
				riskFlags = eval.RiskFlags
				if !eval.Allowed {
					return domain.AttendanceRecord{}, errors.New(eval.RejectionReason)
				}
				if eval.RequiresApproval || !eval.Inside {
					approval = domain.ApprovalPendingReview
				}
			}
		}
		if distPtr == nil {
			d := haversineMeters(site.Latitude, site.Longitude, *in.Latitude, *in.Longitude)
			distPtr = &d
			if d > float64(site.RadiusMeters) {
				approval = domain.ApprovalPendingReview
				riskFlags = append(riskFlags, "outside_zone")
			}
		}
	}

	wkndDays, _ := s.weekendFn(ctx, cid)
	isWknd, err := timezone.IsWeekend(now, site.Timezone, wkndDays)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	status := domain.StatusOnTime
	if isWknd {
		status = domain.StatusWeekendWork
	} else if late, err := timezone.IsLate(now, site.Timezone, site.ShiftStartLocal, 10); err == nil && late {
		status = domain.StatusLate
	}

	rawEv := domain.RawPunchEvent{
		ID:             id.MustNewV7(),
		CompanyID:      cid,
		EmployeeID:     in.EmployeeID,
		WorkSiteID:     site.ID,
		WorkDate:       workDateInTZ(now, site.Timezone),
		Action:         domain.ActionCheckIn,
		Source:         in.Source,
		ServerTimeUTC:  now,
		DeviceTimeUTC:  in.DeviceTimeUTC,
		Latitude:       in.Latitude,
		Longitude:      in.Longitude,
		AccuracyMeters: in.AccuracyMeters,
		DeviceID:       in.DeviceID,
		PhotoBase64:    in.PhotoBase64,
		Note:           strings.TrimSpace(in.RemoteNote),
		IdempotencyKey: strings.TrimSpace(in.IdempotencyKey),
		RiskFlags:      riskFlags,
		DistanceMeters: distPtr,
	}
	if src, ok := s.punchSources[rawEv.Source]; ok {
		rawEv, _ = src.Normalize(ctx, rawEv)
	}
	_, dedup, err := s.repo.RecordRawPunch(ctx, rawEv)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	if dedup {
		if open, ferr := s.repo.FindOpenByEmployee(ctx, in.EmployeeID); ferr == nil {
			return open, nil
		}
	}

	rec := domain.AttendanceRecord{
		ID:             id.MustNewV7(),
		CompanyID:      cid,
		EmployeeID:     in.EmployeeID,
		EmployeeName:   in.EmployeeName,
		WorkSiteID:     site.ID,
		WorkSiteName:   site.Name,
		SiteTimezone:   site.Timezone,
		CheckInUTC:     now,
		Mode:           in.Mode,
		Status:         status,
		ApprovalStatus: approval,
		DistanceMeters: distPtr,
		RemoteNote:     strings.TrimSpace(in.RemoteNote),
		RiskFlags:      riskFlags,
	}
	err = s.uow.Do(ctx, func(txCtx context.Context) error {
		if err := s.repo.Create(txCtx, rec); err != nil {
			return err
		}
		actor, _ := security.PrincipalFromContext(txCtx)
		return s.bus.Publish(txCtx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          attEvents.EventCheckedIn,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "attendance",
			TargetID:      rec.ID,
			Summary:       "Employee checked in (" + string(rec.Mode) + ")",
			OccurredAtUTC: now,
		})
	})
	if err == nil {
		_, _ = s.RecalculateDay(ctx, in.EmployeeID, in.EmployeeName, rawEv.WorkDate, site.ID, site.Timezone, "Check-in punch", in.EmployeeID)
	}
	return rec, err
}

func (s *Service) CheckOut(ctx context.Context, employeeID string) (domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	rec, err := s.repo.FindOpenByEmployee(ctx, employeeID)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	now := s.nowFn()
	if locked, _ := s.repo.IsMonthLocked(ctx, cid, now.Format("2006-01")); locked {
		return domain.AttendanceRecord{}, domain.ErrMonthLocked
	}
	workDate := workDateInTZ(rec.CheckInUTC, rec.SiteTimezone)
	_, _, _ = s.repo.RecordRawPunch(ctx, domain.RawPunchEvent{
		ID:            id.MustNewV7(),
		CompanyID:     cid,
		EmployeeID:    employeeID,
		WorkSiteID:    rec.WorkSiteID,
		WorkDate:      workDate,
		Action:        domain.ActionCheckOut,
		Source:        domain.SourceWeb,
		ServerTimeUTC: now,
	})
	rec.CheckOutUTC = &now
	rec.WorkedMinutes = int(math.Max(1, now.Sub(rec.CheckInUTC).Minutes()))
	rec.Status = domain.StatusCheckedOut
	err = s.uow.Do(ctx, func(txCtx context.Context) error {
		if err := s.repo.Update(txCtx, rec); err != nil {
			return err
		}
		actor, _ := security.PrincipalFromContext(txCtx)
		return s.bus.Publish(txCtx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          attEvents.EventCheckedOut,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "attendance",
			TargetID:      rec.ID,
			Summary:       "Employee checked out",
			OccurredAtUTC: now,
		})
	})
	if err == nil {
		_, _ = s.RecalculateDay(ctx, employeeID, rec.EmployeeName, workDate, rec.WorkSiteID, rec.SiteTimezone, "Check-out punch", employeeID)
	}
	return rec, err
}

type RecordPunchInput struct {
	EmployeeID     string
	EmployeeName   string
	WorkSiteID     string
	Action         domain.PunchAction
	Source         domain.PunchSourceType
	Latitude       *float64
	Longitude      *float64
	AccuracyMeters float64
	DeviceID       string
	DeviceTimeUTC  *time.Time
	Note           string
	IdempotencyKey string
}

func (s *Service) RecordPunch(ctx context.Context, in RecordPunchInput) (domain.RawPunchEvent, bool, domain.DailySummary, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.RawPunchEvent{}, false, domain.DailySummary{}, err
	}
	now := s.nowFn()
	tz := timezone.DefaultTimezone
	if in.WorkSiteID != "" {
		if site, err := s.siteFn(ctx, in.WorkSiteID); err == nil {
			tz = site.Timezone
		}
	}
	workDate := workDateInTZ(now, tz)
	if locked, _ := s.repo.IsMonthLocked(ctx, cid, workDate[:7]); locked {
		return domain.RawPunchEvent{}, false, domain.DailySummary{}, domain.ErrMonthLocked
	}
	ev := domain.RawPunchEvent{
		ID:             id.MustNewV7(),
		CompanyID:      cid,
		EmployeeID:     in.EmployeeID,
		WorkSiteID:     in.WorkSiteID,
		WorkDate:       workDate,
		Action:         in.Action,
		Source:         in.Source,
		ServerTimeUTC:  now,
		DeviceTimeUTC:  in.DeviceTimeUTC,
		Latitude:       in.Latitude,
		Longitude:      in.Longitude,
		AccuracyMeters: in.AccuracyMeters,
		DeviceID:       in.DeviceID,
		Note:           in.Note,
		IdempotencyKey: strings.TrimSpace(in.IdempotencyKey),
	}
	if ev.Source == "" {
		ev.Source = domain.SourceWeb
	}
	saved, dedup, err := s.repo.RecordRawPunch(ctx, ev)
	if err != nil {
		return domain.RawPunchEvent{}, false, domain.DailySummary{}, err
	}
	sum, rerr := s.RecalculateDay(ctx, in.EmployeeID, in.EmployeeName, workDate, in.WorkSiteID, tz, "Raw punch "+string(in.Action), in.EmployeeID)
	return saved, dedup, sum, rerr
}

func (s *Service) RecalculateDay(ctx context.Context, employeeID, employeeName, dateStr, workSiteID, tz, reason, actorUserID string) (domain.DailySummary, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.DailySummary{}, err
	}
	if len(dateStr) >= 7 {
		if locked, _ := s.repo.IsMonthLocked(ctx, cid, dateStr[:7]); locked {
			return domain.DailySummary{}, domain.ErrMonthLocked
		}
	}
	if tz == "" {
		tz = timezone.DefaultTimezone
	}
	punches, err := s.repo.ListRawPunches(ctx, employeeID, dateStr)
	if err != nil {
		return domain.DailySummary{}, err
	}
	leaves, _ := s.repo.ListLeaves(ctx, employeeID)
	onLeave := false
	for _, l := range leaves {
		if dateStr >= l.StartDate && dateStr <= l.EndDate {
			onLeave = true
			break
		}
	}
	sched := domain.ScheduleExpectation{
		Kind:                    "working",
		IsWorkingDay:            true,
		StartLocal:              "08:30",
		EndLocal:                "17:00",
		RequiredMinutes:         480,
		GraceLateMinutes:        10,
		HalfDayThresholdMinutes: 240,
		OvertimeThresholdMinutes: 480,
	}
	if s.scheduleFn != nil {
		if resolved, rerr := s.scheduleFn(ctx, employeeID, workSiteID, dateStr); rerr == nil {
			sched = resolved
		}
	}
	var existingHist []domain.CalculationHistoryEntry
	if prev, ok, _ := s.repo.GetDailySummary(ctx, employeeID, dateStr); ok {
		existingHist = prev.History
	}
	sum := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID:   employeeID,
		EmployeeName: employeeName,
		Date:         dateStr,
		Timezone:     tz,
		Schedule:     sched,
		OnLeave:      onLeave,
		Punches:      punches,
		DayFinished:  dateStr < workDateInTZ(s.nowFn(), tz),
		ExistingHist: existingHist,
		Reason:       reason,
		ActorUserID:  actorUserID,
		NowUTC:       s.nowFn(),
	})
	sum.CompanyID = cid
	if err := s.repo.UpsertDailySummary(ctx, sum); err != nil {
		return domain.DailySummary{}, err
	}
	return sum, nil
}

func (s *Service) AutoCloseMissedPunches(ctx context.Context, cutoffHours int) (int, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return 0, err
	}
	if cutoffHours <= 0 {
		cutoffHours = 14
	}
	records, err := s.repo.List(ctx, "")
	if err != nil {
		return 0, err
	}
	now := s.nowFn()
	closed := 0
	for _, rec := range records {
		if rec.CheckOutUTC != nil {
			continue
		}
		if now.Sub(rec.CheckInUTC) >= time.Duration(cutoffHours)*time.Hour {
			closeAt := rec.CheckInUTC.Add(8 * time.Hour)
			rec.CheckOutUTC = &closeAt
			rec.AutoClosed = true
			rec.WorkedMinutes = 480
			rec.ApprovalStatus = domain.ApprovalPendingReview
			rec.Status = domain.StatusCheckedOut
			if err := s.repo.Update(ctx, rec); err == nil {
				closed++
				_ = s.bus.Publish(ctx, events.DomainEvent{
					ID:            id.MustNewV7(),
					Name:          attEvents.EventMissedPunchAutoClose,
					CompanyID:     cid,
					ActorUserID:   "system",
					ActorRole:     "System",
					TargetType:    "attendance",
					TargetID:      rec.ID,
					Summary:       "Auto-closed open punch after cutoff for review",
					OccurredAtUTC: now,
				})
			}
		}
	}
	return closed, nil
}

func (s *Service) SetMonthLock(ctx context.Context, yearMonth string, locked bool) (domain.MonthLock, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.MonthLock{}, err
	}
	actor, _ := security.PrincipalFromContext(ctx)
	lock := domain.MonthLock{
		ID:          cid + ":" + yearMonth,
		CompanyID:   cid,
		YearMonth:   yearMonth,
		Locked:      locked,
		LockedBy:    actor.UserID,
		LockedAtUTC: s.nowFn(),
	}
	if err := s.repo.SetMonthLock(ctx, lock); err != nil {
		return domain.MonthLock{}, err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          attEvents.EventMonthLockChanged,
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "payroll_month",
		TargetID:      yearMonth,
		Summary:       "Payroll month lock updated",
		After:         map[string]any{"locked": locked},
		OccurredAtUTC: lock.LockedAtUTC,
	})
	return lock, nil
}

func (s *Service) ListMonthLocks(ctx context.Context) ([]domain.MonthLock, error) {
	return s.repo.ListMonthLocks(ctx)
}

func (s *Service) ListDailySummaries(ctx context.Context, employeeID, monthPrefix string) ([]domain.DailySummary, error) {
	items, err := s.repo.ListDailySummaries(ctx, employeeID, monthPrefix)
	if err != nil {
		return nil, err
	}
	actor, ok := security.PrincipalFromContext(ctx)
	if ok && s.teamFilterFn != nil {
		allowed, err := s.teamFilterFn(ctx, actor)
		if err == nil && allowed != nil {
			filtered := make([]domain.DailySummary, 0, len(items))
			for _, it := range items {
				if allowed[it.EmployeeID] {
					filtered = append(filtered, it)
				}
			}
			return filtered, nil
		}
	}
	return items, nil
}

func (s *Service) Review(ctx context.Context, recordID string, approve bool) (domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	rec, err := s.repo.GetByID(ctx, recordID)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	prevApproval := string(rec.ApprovalStatus)
	actor, _ := security.PrincipalFromContext(ctx)
	now := s.nowFn()
	if approve {
		rec.ApprovalStatus = domain.ApprovalApproved
	} else {
		rec.ApprovalStatus = domain.ApprovalRejected
	}
	rec.ReviewedBy = actor.UserID
	rec.ReviewedAtUTC = &now
	err = s.uow.Do(ctx, func(txCtx context.Context) error {
		if err := s.repo.Update(txCtx, rec); err != nil {
			return err
		}
		return s.bus.Publish(txCtx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          attEvents.EventReviewed,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "attendance",
			TargetID:      rec.ID,
			Summary:       "Attendance review: " + string(rec.ApprovalStatus),
			Before:        map[string]any{"approvalStatus": prevApproval},
			After:         map[string]any{"approvalStatus": string(rec.ApprovalStatus)},
			Reason:        "Supervisor remote attendance verification",
			OccurredAtUTC: now,
		})
	})
	return rec, err
}

func (s *Service) List(ctx context.Context, employeeIDFilter string) ([]domain.AttendanceRecord, error) {
	items, err := s.repo.List(ctx, employeeIDFilter)
	if err != nil {
		return nil, err
	}
	actor, ok := security.PrincipalFromContext(ctx)
	if ok && s.teamFilterFn != nil {
		allowed, err := s.teamFilterFn(ctx, actor)
		if err == nil && allowed != nil {
			filtered := make([]domain.AttendanceRecord, 0, len(items))
			for _, it := range items {
				if allowed[it.EmployeeID] {
					filtered = append(filtered, it)
				}
			}
			return filtered, nil
		}
	}
	return items, nil
}

func (s *Service) MissedPunchReminders(ctx context.Context) ([]domain.AttendanceRecord, error) {
	items, err := s.List(ctx, "")
	if err != nil {
		return nil, err
	}
	var open []domain.AttendanceRecord
	for _, it := range items {
		if it.CheckOutUTC == nil {
			open = append(open, it)
		}
	}
	return open, nil
}

func workDateInTZ(ts time.Time, tz string) string {
	loc, err := time.LoadLocation(tz)
	if err != nil {
		loc = time.UTC
	}
	return ts.In(loc).Format("2006-01-02")
}

func haversineMeters(lat1, lon1, lat2, lon2 float64) float64 {
	const earthRadiusM = 6371000.0
	dLat := (lat2 - lat1) * math.Pi / 180.0
	dLon := (lon2 - lon1) * math.Pi / 180.0
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(lat1*math.Pi/180.0)*math.Cos(lat2*math.Pi/180.0)*
			math.Sin(dLon/2)*math.Sin(dLon/2)
	return earthRadiusM * 2 * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
}
