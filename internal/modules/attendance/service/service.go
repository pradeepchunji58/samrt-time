package service

import (
	"context"
	"errors"
	"math"
	"net"
	"slices"
	"sort"
	"strings"
	"time"

	"smart-attendance/internal/modules/attendance/domain"
	attEvents "smart-attendance/internal/modules/attendance/events"
	"smart-attendance/internal/modules/attendance/repository"
	compDomain "smart-attendance/internal/modules/companies/domain"
	gfDomain "smart-attendance/internal/modules/geofence/domain"
	wsDomain "smart-attendance/internal/modules/worksites/domain"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/timezone"
	"smart-attendance/internal/platform/uow"
)

type WorkSiteInfo struct {
	ID                  string
	Name                string
	Timezone            string
	Latitude            float64
	Longitude           float64
	RadiusMeters        int
	ShiftStartLocal     string
	IsRemoteArea        bool
	WebPunchPolicy      wsDomain.WebPunchPolicy
	AllowedNetworkCIDRs []string
}

type GeofenceEvaluator func(ctx context.Context, zoneID, employeeID, workSiteID string, in gfDomain.GeofenceCheckInput) (gfDomain.GeofenceEvaluation, error)
type ScheduleResolver func(ctx context.Context, employeeID, workSiteID, dateStr string) (domain.ScheduleExpectation, error)
type NotificationSender func(companyID, userID, title, titleAr, body, bodyAr, category string)
type WorkflowResolver func(ctx context.Context, companyID string) compDomain.AttendanceWorkflowConfig
type EmployeeCounter func(ctx context.Context, workSiteID string) (activeCount int, photoByUser map[string][2]string)
type SiteCounter func(ctx context.Context) int

type Service struct {
	repo            repository.AttendanceRepository
	punchSources    map[domain.PunchSourceType]domain.PunchSource
	uow             uow.UnitOfWork
	bus             events.Bus
	siteFn          func(ctx context.Context, siteID string) (WorkSiteInfo, error)
	weekendFn       func(ctx context.Context, companyID string) ([]string, error)
	geofenceFn      GeofenceEvaluator
	scheduleFn      ScheduleResolver
	teamFilterFn    func(ctx context.Context, actor security.Principal) (map[string]bool, error)
	notifyFn        NotificationSender
	workflowFn      WorkflowResolver
	employeeCountFn EmployeeCounter
	siteCountFn     SiteCounter
	nowFn           func() time.Time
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
func (s *Service) SetNotificationSender(fn NotificationSender) {
	s.notifyFn = fn
}
func (s *Service) SetWorkflowResolver(fn WorkflowResolver) { s.workflowFn = fn }
func (s *Service) SetOverviewCounters(empFn EmployeeCounter, siteFn SiteCounter) {
	s.employeeCountFn = empFn
	s.siteCountFn = siteFn
}
func (s *Service) SetTeamFilter(fn func(ctx context.Context, actor security.Principal) (map[string]bool, error)) {
	s.teamFilterFn = fn
}

func (s *Service) workflowConfig(ctx context.Context, companyID string) compDomain.AttendanceWorkflowConfig {
	if s.workflowFn != nil {
		cfg := s.workflowFn(ctx, companyID)
		if cfg.ApprovalStages == 1 || cfg.ApprovalStages == 2 {
			if cfg.FieldActivityApprover == "" {
				cfg.FieldActivityApprover = "ProjectManager"
			}
			return cfg
		}
	}
	return compDomain.AttendanceWorkflowConfig{
		ApprovalStages:        2,
		FieldActivityApprover: "ProjectManager",
	}
}

func ipMatchesCIDRs(clientIP string, cidrs []string) bool {
	ipStr := strings.TrimSpace(clientIP)
	if host, _, err := net.SplitHostPort(ipStr); err == nil {
		ipStr = host
	}
	parsedIP := net.ParseIP(ipStr)
	if parsedIP == nil {
		return false
	}
	for _, entry := range cidrs {
		c := strings.TrimSpace(entry)
		if c == "" {
			continue
		}
		if strings.Contains(c, "/") {
			if _, network, err := net.ParseCIDR(c); err == nil && network.Contains(parsedIP) {
				return true
			}
		} else if single := net.ParseIP(c); single != nil && single.Equal(parsedIP) {
			return true
		}
	}
	return false
}

// ValidateWebPunchPolicy enforces per-project web punch policies (Allow, Network CIDR only, or Mobile app required).
func (s *Service) ValidateWebPunchPolicy(site WorkSiteInfo, clientIP string) error {
	switch site.WebPunchPolicy {
	case wsDomain.WebPunchRequireMobileApp:
		return domain.ErrWebPunchBlocked
	case wsDomain.WebPunchAllowNetworkOnly:
		if !ipMatchesCIDRs(clientIP, site.AllowedNetworkCIDRs) {
			return domain.ErrWebPunchBlocked
		}
	}
	return nil
}

type CheckInInput struct {
	EmployeeID     string
	EmployeeName   string
	WorkSiteID     string
	ZoneID         string
	Mode           domain.PunchMode
	Source         domain.PunchSourceType
	ClientIP       string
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

	// Server enforces SourceWeb from web endpoint with zero browser coordinates
	if in.Source == domain.SourceWeb || in.Source == "" {
		in.Source = domain.SourceWeb
		in.Latitude = nil
		in.Longitude = nil
		if werr := s.ValidateWebPunchPolicy(site, in.ClientIP); werr != nil {
			return domain.AttendanceRecord{}, werr
		}
	}

	var distPtr *float64
	var riskFlags []string
	approval := domain.ApprovalAutoVerified
	if in.Source == domain.SourceWeb {
		// Web punch never uses GPS coordinates; remote/site mode follows worksite setup.
		if in.Mode == "" {
			in.Mode = domain.ModeOfficeGeofence
		}
	} else if in.Mode == domain.ModeRemoteNoBiometric || site.IsRemoteArea {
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
		EmployeeName:   in.EmployeeName,
		WorkSiteID:     site.ID,
		WorkSiteName:   site.Name,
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
		Source:         in.Source,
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
			Summary:       "Employee checked in (" + string(rec.Source) + ")",
			OccurredAtUTC: now,
		})
	})
	if err == nil {
		_, _ = s.RecalculateDay(ctx, in.EmployeeID, in.EmployeeName, rawEv.WorkDate, site.ID, site.Timezone, "Check-in punch", in.EmployeeID)
	}
	return rec, err
}

func (s *Service) CheckOut(ctx context.Context, employeeID string, clientIP string) (domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	rec, err := s.repo.FindOpenByEmployee(ctx, employeeID)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	if site, serr := s.siteFn(ctx, rec.WorkSiteID); serr == nil {
		if werr := s.ValidateWebPunchPolicy(site, clientIP); werr != nil {
			return domain.AttendanceRecord{}, werr
		}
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
		EmployeeName:  rec.EmployeeName,
		WorkSiteID:    rec.WorkSiteID,
		WorkSiteName:  rec.WorkSiteName,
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
			Summary:       "Employee checked out (web)",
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
	ClientIP       string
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
	siteName := ""
	if in.WorkSiteID != "" {
		if site, err := s.siteFn(ctx, in.WorkSiteID); err == nil {
			tz = site.Timezone
			siteName = site.Name
			if in.Source == domain.SourceWeb || in.Source == "" {
				if werr := s.ValidateWebPunchPolicy(site, in.ClientIP); werr != nil {
					return domain.RawPunchEvent{}, false, domain.DailySummary{}, werr
				}
			}
		}
	}
	if in.Source == domain.SourceWeb || in.Source == "" {
		in.Source = domain.SourceWeb
		in.Latitude = nil
		in.Longitude = nil
	}
	workDate := workDateInTZ(now, tz)
	if locked, _ := s.repo.IsMonthLocked(ctx, cid, workDate[:7]); locked {
		return domain.RawPunchEvent{}, false, domain.DailySummary{}, domain.ErrMonthLocked
	}
	ev := domain.RawPunchEvent{
		ID:             id.MustNewV7(),
		CompanyID:      cid,
		EmployeeID:     in.EmployeeID,
		EmployeeName:   in.EmployeeName,
		WorkSiteID:     in.WorkSiteID,
		WorkSiteName:   siteName,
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
		Kind:                     "working",
		IsWorkingDay:             true,
		StartLocal:               "08:30",
		EndLocal:                 "17:00",
		RequiredMinutes:          480,
		GraceLateMinutes:         10,
		HalfDayThresholdMinutes:  240,
		OvertimeThresholdMinutes: 480,
	}
	if s.scheduleFn != nil {
		if resolved, rerr := s.scheduleFn(ctx, employeeID, workSiteID, dateStr); rerr == nil {
			sched = resolved
		}
	}
	var existingHist []domain.CalculationHistoryEntry
	var existingState domain.DailyApprovalState
	var lockedDay bool
	var prev domain.DailySummary
	var hasPrev bool
	if prev, hasPrev, _ = s.repo.GetDailySummary(ctx, employeeID, dateStr); hasPrev {
		existingHist = prev.History
		existingState = prev.ApprovalState
		lockedDay = prev.LockedForPayroll
		if workSiteID == "" {
			workSiteID = prev.WorkSiteID
		}
	}
	wsName := ""
	if workSiteID != "" {
		if site, serr := s.siteFn(ctx, workSiteID); serr == nil {
			wsName = site.Name
		}
	}

	var faID string
	var faStatus domain.FieldActivityStatus
	if allFA, err := s.repo.ListFieldActivities(ctx); err == nil {
		for _, fa := range allFA {
			if fa.EmployeeID == employeeID && fa.WorkDate == dateStr {
				faID = fa.ID
				faStatus = fa.Status
				break
			}
		}
	}

	sum := domain.EvaluateDailyAttendance(domain.EngineInput{
		EmployeeID:          employeeID,
		EmployeeName:        employeeName,
		WorkSiteID:          workSiteID,
		WorkSiteName:        wsName,
		Date:                dateStr,
		Timezone:            tz,
		Schedule:            sched,
		OnLeave:             onLeave,
		Punches:             punches,
		DayFinished:         dateStr < workDateInTZ(s.nowFn(), tz),
		ExistingHist:        existingHist,
		ExistingState:       existingState,
		LockedForPayroll:    lockedDay,
		FieldActivityID:     faID,
		FieldActivityStatus: faStatus,
		Reason:              reason,
		ActorUserID:         actorUserID,
		NowUTC:              s.nowFn(),
	})
	sum.CompanyID = cid
	if hasPrev {
		sum.Stage1ApprovedBy = prev.Stage1ApprovedBy
		sum.Stage1ApprovedAtUTC = prev.Stage1ApprovedAtUTC
		sum.Stage2ApprovedBy = prev.Stage2ApprovedBy
		sum.Stage2ApprovedAtUTC = prev.Stage2ApprovedAtUTC
		sum.ReturnComment = prev.ReturnComment
		sum.RejectionReason = prev.RejectionReason
		sum.CorrectionHistory = prev.CorrectionHistory
	}
	if err := s.repo.UpsertDailySummary(ctx, sum); err != nil {
		return domain.DailySummary{}, err
	}
	return sum, nil
}

// --- R7 Approval Workflow & Payroll Locking ---

func (s *Service) canAccessSummary(ctx context.Context, actor security.Principal, sum domain.DailySummary) bool {
	if s.teamFilterFn != nil {
		allowed, err := s.teamFilterFn(ctx, actor)
		if err == nil && allowed != nil && !allowed[sum.EmployeeID] {
			return false
		}
	}
	if allowedSites := security.AllowedProjectMap(actor); len(allowedSites) > 0 && sum.WorkSiteID != "" {
		return allowedSites[sum.WorkSiteID]
	}
	return true
}

func (s *Service) ListDailyApprovals(ctx context.Context, workSiteFilter, monthPrefix, stateFilter string) ([]domain.DailySummary, error) {
	items, err := s.ListDailySummaries(ctx, "", monthPrefix)
	if err != nil {
		return nil, err
	}
	var out []domain.DailySummary
	for _, it := range items {
		if workSiteFilter != "" && it.WorkSiteID != workSiteFilter {
			continue
		}
		if stateFilter != "" && string(it.ApprovalState) != stateFilter {
			continue
		}
		out = append(out, it)
	}
	// R7: Exceptions appear first before clean records
	sort.SliceStable(out, func(i, j int) bool {
		exI := len(out[i].ExceptionFlags) > 0 || out[i].NeedsReview
		exJ := len(out[j].ExceptionFlags) > 0 || out[j].NeedsReview
		if exI != exJ {
			return exI
		}
		if out[i].Date != out[j].Date {
			return out[i].Date > out[j].Date
		}
		return out[i].EmployeeName < out[j].EmployeeName
	})
	return out, nil
}

func (s *Service) ApproveStage1(ctx context.Context, actor security.Principal, employeeID, dateStr string) (domain.DailySummary, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.DailySummary{}, err
	}
	sum, ok, err := s.repo.GetDailySummary(ctx, employeeID, dateStr)
	if err != nil || !ok {
		return domain.DailySummary{}, domain.ErrRecordNotFound
	}
	if !s.canAccessSummary(ctx, actor, sum) {
		return domain.DailySummary{}, errors.New("forbidden: record outside your assigned projects")
	}
	if sum.LockedForPayroll {
		return domain.DailySummary{}, domain.ErrPayrollDayLocked
	}
	now := s.nowFn()
	cfg := s.workflowConfig(ctx, cid)
	sum.Stage1ApprovedBy = actor.UserID
	sum.Stage1ApprovedAtUTC = &now
	sum.ReturnComment = ""
	sum.RejectionReason = ""
	if cfg.ApprovalStages <= 1 {
		sum.ApprovalState = domain.ApprovalStateApprovedByProjectManager
		sum.Stage2ApprovedBy = actor.UserID
		sum.Stage2ApprovedAtUTC = &now
		sum.LockedForPayroll = true
	} else {
		sum.ApprovalState = domain.ApprovalStateApprovedByProjectAdmin
	}
	sum.UpdatedAtUTC = now
	if err := s.repo.UpsertDailySummary(ctx, sum); err != nil {
		return domain.DailySummary{}, err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          "attendance.stage1_approved",
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "attendance_daily",
		TargetID:      sum.ID,
		Summary:       "Stage 1 approved daily attendance -> " + string(sum.ApprovalState),
		OccurredAtUTC: now,
	})
	return sum, nil
}

type BulkStage1Target struct {
	EmployeeID string `json:"employeeId"`
	Date       string `json:"date"`
}

func (s *Service) BulkApproveStage1(ctx context.Context, actor security.Principal, targets []BulkStage1Target, cleanOnly bool) (int, error) {
	approved := 0
	for _, t := range targets {
		sum, ok, _ := s.repo.GetDailySummary(ctx, t.EmployeeID, t.Date)
		if !ok {
			continue
		}
		if cleanOnly && (len(sum.ExceptionFlags) > 0 || sum.NeedsReview) {
			continue
		}
		if _, err := s.ApproveStage1(ctx, actor, t.EmployeeID, t.Date); err == nil {
			approved++
		}
	}
	return approved, nil
}

func (s *Service) ApproveStage2(ctx context.Context, actor security.Principal, employeeID, dateStr string) (domain.DailySummary, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.DailySummary{}, err
	}
	sum, ok, err := s.repo.GetDailySummary(ctx, employeeID, dateStr)
	if err != nil || !ok {
		return domain.DailySummary{}, domain.ErrRecordNotFound
	}
	if !s.canAccessSummary(ctx, actor, sum) {
		return domain.DailySummary{}, errors.New("forbidden: record outside your assigned projects")
	}
	if sum.LockedForPayroll {
		return domain.DailySummary{}, domain.ErrPayrollDayLocked
	}
	now := s.nowFn()
	sum.ApprovalState = domain.ApprovalStateApprovedByProjectManager
	sum.Stage2ApprovedBy = actor.UserID
	sum.Stage2ApprovedAtUTC = &now
	sum.LockedForPayroll = true
	sum.ReturnComment = ""
	sum.UpdatedAtUTC = now
	if err := s.repo.UpsertDailySummary(ctx, sum); err != nil {
		return domain.DailySummary{}, err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          "attendance.stage2_approved",
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "attendance_daily",
		TargetID:      sum.ID,
		Summary:       "Final Stage 2 approval locked day for payroll",
		OccurredAtUTC: now,
	})
	return sum, nil
}

func (s *Service) ReturnToProjectAdmin(ctx context.Context, actor security.Principal, employeeID, dateStr, comment string) (domain.DailySummary, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.DailySummary{}, err
	}
	if strings.TrimSpace(comment) == "" {
		return domain.DailySummary{}, domain.ErrReturnCommentRequired
	}
	sum, ok, err := s.repo.GetDailySummary(ctx, employeeID, dateStr)
	if err != nil || !ok {
		return domain.DailySummary{}, domain.ErrRecordNotFound
	}
	if !s.canAccessSummary(ctx, actor, sum) {
		return domain.DailySummary{}, errors.New("forbidden: record outside your assigned projects")
	}
	if sum.LockedForPayroll {
		return domain.DailySummary{}, domain.ErrPayrollDayLocked
	}
	now := s.nowFn()
	sum.ApprovalState = domain.ApprovalStateReturned
	sum.ReturnComment = strings.TrimSpace(comment)
	sum.UpdatedAtUTC = now
	if err := s.repo.UpsertDailySummary(ctx, sum); err != nil {
		return domain.DailySummary{}, err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          "attendance.returned",
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "attendance_daily",
		TargetID:      sum.ID,
		Summary:       "Project Manager returned daily record to Project Admin",
		Reason:        sum.ReturnComment,
		OccurredAtUTC: now,
	})
	return sum, nil
}

func (s *Service) RejectDaily(ctx context.Context, actor security.Principal, employeeID, dateStr, reason string) (domain.DailySummary, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.DailySummary{}, err
	}
	if strings.TrimSpace(reason) == "" {
		return domain.DailySummary{}, domain.ErrRejectReasonRequired
	}
	sum, ok, err := s.repo.GetDailySummary(ctx, employeeID, dateStr)
	if err != nil || !ok {
		return domain.DailySummary{}, domain.ErrRecordNotFound
	}
	if !s.canAccessSummary(ctx, actor, sum) {
		return domain.DailySummary{}, errors.New("forbidden: record outside your assigned projects")
	}
	if sum.LockedForPayroll {
		return domain.DailySummary{}, domain.ErrPayrollDayLocked
	}
	now := s.nowFn()
	sum.ApprovalState = domain.ApprovalStateRejected
	sum.RejectionReason = strings.TrimSpace(reason)
	sum.UpdatedAtUTC = now
	if err := s.repo.UpsertDailySummary(ctx, sum); err != nil {
		return domain.DailySummary{}, err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          "attendance.daily_rejected",
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "attendance_daily",
		TargetID:      sum.ID,
		Summary:       "Rejected daily attendance record",
		Reason:        sum.RejectionReason,
		OccurredAtUTC: now,
	})
	return sum, nil
}

func (s *Service) CorrectLockedDay(ctx context.Context, actor security.Principal, employeeID, dateStr string, newWorkedMins *int, newState domain.DailyApprovalState, reason string) (domain.DailySummary, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.DailySummary{}, err
	}
	cleanReason := strings.TrimSpace(reason)
	if cleanReason == "" {
		return domain.DailySummary{}, domain.ErrCorrectionReasonRequired
	}
	sum, ok, err := s.repo.GetDailySummary(ctx, employeeID, dateStr)
	if err != nil || !ok {
		return domain.DailySummary{}, domain.ErrRecordNotFound
	}
	if !s.canAccessSummary(ctx, actor, sum) {
		return domain.DailySummary{}, errors.New("forbidden: record outside your assigned projects")
	}
	now := s.nowFn()
	prevState := sum.ApprovalState
	prevMins := sum.WorkedMinutes
	if newWorkedMins != nil && *newWorkedMins >= 0 {
		sum.WorkedMinutes = *newWorkedMins
	}
	if newState != "" {
		sum.ApprovalState = newState
	}
	sum.CorrectionHistory = append(sum.CorrectionHistory, domain.DailyCorrectionEntry{
		ID:            id.MustNewV7(),
		ActorUserID:   actor.UserID,
		ActorName:     actor.FullName,
		ActorRole:     string(actor.Role),
		Reason:        cleanReason,
		PreviousState: prevState,
		NewState:      sum.ApprovalState,
		PreviousMins:  prevMins,
		NewMins:       sum.WorkedMinutes,
		AtUTC:         now,
	})
	sum.UpdatedAtUTC = now
	if err := s.repo.UpsertDailySummary(ctx, sum); err != nil {
		return domain.DailySummary{}, err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          "attendance.locked_day_corrected",
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "attendance_daily",
		TargetID:      sum.ID,
		Summary:       "Reasoned correction applied to payroll-locked attendance day",
		Reason:        cleanReason,
		Before:        map[string]any{"state": prevState, "workedMinutes": prevMins},
		After:         map[string]any{"state": sum.ApprovalState, "workedMinutes": sum.WorkedMinutes},
		OccurredAtUTC: now,
	})
	return sum, nil
}

// --- R7 Field Activity ---

type SubmitFieldActivityInput struct {
	EmployeeID     string
	EmployeeName   string
	WorkSiteID     string
	WorkSiteName   string
	WorkDate       string
	PunchID        string
	Source         domain.PunchSourceType
	Category       domain.FieldActivityCategory
	Comment        string
	AttachmentID   string
	AttachmentName string
	Latitude       *float64
	Longitude      *float64
	DistanceMeters float64
}

func (s *Service) SubmitFieldActivity(ctx context.Context, in SubmitFieldActivityInput) (domain.FieldActivityRequest, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.FieldActivityRequest{}, err
	}
	if strings.TrimSpace(string(in.Category)) == "" || strings.TrimSpace(in.Comment) == "" {
		return domain.FieldActivityRequest{}, domain.ErrFieldActivityRequired
	}
	cfg := s.workflowConfig(ctx, cid)
	now := s.nowFn()
	fa := domain.FieldActivityRequest{
		ID:             id.MustNewV7(),
		CompanyID:      cid,
		EmployeeID:     in.EmployeeID,
		EmployeeName:   in.EmployeeName,
		WorkSiteID:     in.WorkSiteID,
		WorkSiteName:   in.WorkSiteName,
		WorkDate:       in.WorkDate,
		PunchID:        in.PunchID,
		Source:         in.Source,
		Category:       in.Category,
		Comment:        strings.TrimSpace(in.Comment),
		AttachmentID:   in.AttachmentID,
		AttachmentName: in.AttachmentName,
		Latitude:       in.Latitude,
		Longitude:      in.Longitude,
		DistanceMeters: in.DistanceMeters,
		ApproverRole:   cfg.FieldActivityApprover,
		Status:         domain.FieldStatusPending,
		CreatedAtUTC:   now,
	}
	if err := s.repo.CreateFieldActivity(ctx, fa); err != nil {
		return domain.FieldActivityRequest{}, err
	}
	if s.notifyFn != nil {
		s.notifyFn(cid, in.EmployeeID,
			"Field activity submitted",
			"تم إرسال طلب نشاط ميداني",
			string(fa.Category)+": awaiting approval",
			string(fa.Category)+": بانتظار الموافقة",
			"punch",
		)
	}
	_, _ = s.RecalculateDay(ctx, in.EmployeeID, in.EmployeeName, in.WorkDate, in.WorkSiteID, "", "Field activity submitted", in.EmployeeID)
	return fa, nil
}

func (s *Service) ListFieldActivities(ctx context.Context, statusFilter string) ([]domain.FieldActivityRequest, error) {
	items, err := s.repo.ListFieldActivities(ctx)
	if err != nil {
		return nil, err
	}
	actor, hasActor := security.PrincipalFromContext(ctx)
	var allowed map[string]bool
	if hasActor && s.teamFilterFn != nil {
		allowed, _ = s.teamFilterFn(ctx, actor)
	}
	var allowedSites map[string]bool
	if hasActor {
		allowedSites = security.AllowedProjectMap(actor)
	}
	out := make([]domain.FieldActivityRequest, 0, len(items))
	for _, fa := range items {
		if statusFilter != "" && string(fa.Status) != statusFilter {
			continue
		}
		if allowed != nil && !allowed[fa.EmployeeID] {
			continue
		}
		if len(allowedSites) > 0 && fa.WorkSiteID != "" && !allowedSites[fa.WorkSiteID] {
			continue
		}
		out = append(out, fa)
	}
	return out, nil
}

func (s *Service) ReviewFieldActivity(ctx context.Context, actor security.Principal, idStr string, approve bool, comment string) (domain.FieldActivityRequest, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.FieldActivityRequest{}, err
	}
	fa, err := s.repo.GetFieldActivity(ctx, idStr)
	if err != nil {
		return domain.FieldActivityRequest{}, err
	}
	if allowedSites := security.AllowedProjectMap(actor); len(allowedSites) > 0 && fa.WorkSiteID != "" && !allowedSites[fa.WorkSiteID] {
		return domain.FieldActivityRequest{}, errors.New("forbidden: field activity outside assigned projects")
	}
	now := s.nowFn()
	if approve {
		fa.Status = domain.FieldStatusApproved
	} else {
		fa.Status = domain.FieldStatusRejected
	}
	fa.ReviewedBy = actor.UserID
	fa.ReviewedByName = actor.FullName
	fa.ReviewComment = strings.TrimSpace(comment)
	fa.ReviewedAtUTC = &now
	if err := s.repo.UpdateFieldActivity(ctx, fa); err != nil {
		return domain.FieldActivityRequest{}, err
	}
	if s.notifyFn != nil {
		title := "Field activity " + string(fa.Status)
		titleAr := "تم تحديث طلب النشاط الميداني"
		s.notifyFn(cid, fa.EmployeeID, title, titleAr, string(fa.Category)+" — "+string(fa.Status), string(fa.Category)+" — "+string(fa.Status), "punch")
	}
	_, _ = s.RecalculateDay(ctx, fa.EmployeeID, fa.EmployeeName, fa.WorkDate, fa.WorkSiteID, "", "Field activity "+string(fa.Status), actor.UserID)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          "attendance.field_activity_reviewed",
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "field_activity",
		TargetID:      fa.ID,
		Summary:       "Field activity marked " + string(fa.Status),
		Reason:        fa.ReviewComment,
		OccurredAtUTC: now,
	})
	return fa, nil
}

// --- R9 Attendance Overview ---

type OverviewResult struct {
	Tiles         domain.OverviewTileCounts `json:"tiles"`
	RecentPunches []domain.RecentPunchCard  `json:"recentPunches"`
}

func (s *Service) BuildOverview(ctx context.Context, projectID string) (OverviewResult, error) {
	records, err := s.List(ctx, "")
	if err != nil {
		return OverviewResult{}, err
	}
	now := s.nowFn()
	todayStr := now.UTC().Format("2006-01-02")

	var checkedIn, checkedOut, pendingReviews int
	var empPhotos map[string][2]string
	activeEmps := 0
	if s.employeeCountFn != nil {
		activeEmps, empPhotos = s.employeeCountFn(ctx, projectID)
	}
	siteCount := 0
	if s.siteCountFn != nil {
		siteCount = s.siteCountFn(ctx)
	}

	var recent []domain.RecentPunchCard
	for _, rec := range records {
		if projectID != "" && rec.WorkSiteID != projectID {
			continue
		}
		if rec.ApprovalStatus == domain.ApprovalPendingReview {
			pendingReviews++
		}
		if rec.CheckInUTC.UTC().Format("2006-01-02") == todayStr {
			if rec.CheckOutUTC == nil {
				checkedIn++
			} else {
				checkedOut++
			}
		}
		photoMeta := empPhotos[rec.EmployeeID]
		src := rec.Source
		if src == "" {
			src = domain.SourceWeb
		}
		// Add check-out card if checked out, plus check-in card
		if rec.CheckOutUTC != nil {
			recent = append(recent, domain.RecentPunchCard{
				ID:             rec.ID + ":out",
				EmployeeID:     rec.EmployeeID,
				EmployeeName:   rec.EmployeeName,
				PhotoURL:       photoMeta[0],
				PhotoStatus:    photoMeta[1],
				Action:         domain.ActionCheckOut,
				TimeUTC:        *rec.CheckOutUTC,
				TimeLocal:      rec.CheckOutUTC.UTC().Format("15:04"),
				WorkSiteID:     rec.WorkSiteID,
				WorkSiteName:   rec.WorkSiteName,
				Source:         src,
				Status:         string(rec.Status),
				ApprovalStatus: string(rec.ApprovalStatus),
			})
		}
		recent = append(recent, domain.RecentPunchCard{
			ID:             rec.ID + ":in",
			EmployeeID:     rec.EmployeeID,
			EmployeeName:   rec.EmployeeName,
			PhotoURL:       photoMeta[0],
			PhotoStatus:    photoMeta[1],
			Action:         domain.ActionCheckIn,
			TimeUTC:        rec.CheckInUTC,
			TimeLocal:      rec.CheckInUTC.UTC().Format("15:04"),
			WorkSiteID:     rec.WorkSiteID,
			WorkSiteName:   rec.WorkSiteName,
			Source:         src,
			Status:         string(rec.Status),
			ApprovalStatus: string(rec.ApprovalStatus),
		})
	}
	if fas, err := s.ListFieldActivities(ctx, string(domain.FieldStatusPending)); err == nil {
		for _, fa := range fas {
			if projectID == "" || fa.WorkSiteID == projectID {
				pendingReviews++
			}
		}
	}
	sort.Slice(recent, func(i, j int) bool {
		return recent[i].TimeUTC.After(recent[j].TimeUTC)
	})
	if len(recent) > 25 {
		recent = recent[:25]
	}
	return OverviewResult{
		Tiles: domain.OverviewTileCounts{
			CheckedInToday:       checkedIn,
			CheckedOutToday:      checkedOut,
			PendingRemoteReviews: pendingReviews,
			ActiveEmployees:      activeEmps,
			ConfiguredSites:      siteCount,
		},
		RecentPunches: recent,
	}, nil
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
	if ok {
		var allowed map[string]bool
		if s.teamFilterFn != nil {
			allowed, _ = s.teamFilterFn(ctx, actor)
		}
		allowedSites := security.AllowedProjectMap(actor)
		if allowed != nil || len(allowedSites) > 0 {
			filtered := make([]domain.DailySummary, 0, len(items))
			for _, it := range items {
				if allowed != nil && !allowed[it.EmployeeID] {
					continue
				}
				if len(allowedSites) > 0 && it.WorkSiteID != "" && !allowedSites[it.WorkSiteID] {
					continue
				}
				filtered = append(filtered, it)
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
	actor, _ := security.PrincipalFromContext(ctx)
	if allowedSites := security.AllowedProjectMap(actor); len(allowedSites) > 0 && !allowedSites[rec.WorkSiteID] {
		return domain.AttendanceRecord{}, errors.New("forbidden: attendance record outside your assigned projects")
	}
	prevApproval := string(rec.ApprovalStatus)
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
	if ok {
		var allowed map[string]bool
		if s.teamFilterFn != nil {
			allowed, _ = s.teamFilterFn(ctx, actor)
		}
		allowedSites := security.AllowedProjectMap(actor)
		if allowed != nil || len(allowedSites) > 0 {
			filtered := make([]domain.AttendanceRecord, 0, len(items))
			for _, it := range items {
				if allowed != nil && !allowed[it.EmployeeID] {
					continue
				}
				if len(allowedSites) > 0 && !allowedSites[it.WorkSiteID] {
					continue
				}
				filtered = append(filtered, it)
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

func (s *Service) ListRawPunches(ctx context.Context, employeeID, dateStr string) ([]domain.RawPunchEvent, error) {
	return s.repo.ListRawPunches(ctx, employeeID, dateStr)
}

func (s *Service) ListLeaves(ctx context.Context, employeeID string) ([]domain.LeaveEntry, error) {
	return s.repo.ListLeaves(ctx, employeeID)
}

func (s *Service) IsMonthLocked(ctx context.Context, companyID, yearMonth string) (bool, error) {
	return s.repo.IsMonthLocked(ctx, companyID, yearMonth)
}

type MobilePunchInput struct {
	EmployeeID     string
	EmployeeName   string
	WorkSiteID     string
	WorkSiteName   string
	SiteTimezone   string
	Action         domain.PunchAction
	Latitude       *float64
	Longitude      *float64
	AccuracyMeters float64
	DeviceID       string
	DeviceTimeUTC  *time.Time
	Reason         string
	IdempotencyKey string
	Inside         bool
	DistanceMeters float64
	RiskFlags      []string
	NeedsReview    bool
}

// RecordMobilePunch saves an immutable raw punch, syncs AttendanceRecord, and runs the rules engine.
func (s *Service) RecordMobilePunch(ctx context.Context, in MobilePunchInput) (domain.RawPunchEvent, bool, domain.DailySummary, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.RawPunchEvent{}, false, domain.DailySummary{}, err
	}
	now := s.nowFn()
	tz := in.SiteTimezone
	if tz == "" {
		tz = timezone.DefaultTimezone
	}
	workDate := workDateInTZ(now, tz)
	if locked, _ := s.repo.IsMonthLocked(ctx, cid, workDate[:7]); locked {
		return domain.RawPunchEvent{}, false, domain.DailySummary{}, domain.ErrMonthLocked
	}
	insideCopy := in.Inside
	distCopy := in.DistanceMeters
	rawEv := domain.RawPunchEvent{
		ID:             id.MustNewV7(),
		CompanyID:      cid,
		EmployeeID:     in.EmployeeID,
		EmployeeName:   in.EmployeeName,
		WorkSiteID:     in.WorkSiteID,
		WorkSiteName:   in.WorkSiteName,
		WorkDate:       workDate,
		Action:         in.Action,
		Source:         domain.SourceMobile,
		ServerTimeUTC:  now,
		DeviceTimeUTC:  in.DeviceTimeUTC,
		Latitude:       in.Latitude,
		Longitude:      in.Longitude,
		AccuracyMeters: in.AccuracyMeters,
		DeviceID:       strings.TrimSpace(in.DeviceID),
		Note:           strings.TrimSpace(in.Reason),
		IdempotencyKey: strings.TrimSpace(in.IdempotencyKey),
		RiskFlags:      in.RiskFlags,
		GeofenceInside: &insideCopy,
		DistanceMeters: &distCopy,
	}
	if src, ok := s.punchSources[domain.SourceMobile]; ok {
		rawEv, _ = src.Normalize(ctx, rawEv)
	}
	saved, dedup, err := s.repo.RecordRawPunch(ctx, rawEv)
	if err != nil {
		return domain.RawPunchEvent{}, false, domain.DailySummary{}, err
	}
	if !dedup {
		if in.Action == domain.ActionCheckIn {
			if _, ferr := s.repo.FindOpenByEmployee(ctx, in.EmployeeID); ferr != nil {
				approval := domain.ApprovalAutoVerified
				mode := domain.ModeOfficeGeofence
				if in.NeedsReview || !in.Inside {
					approval = domain.ApprovalPendingReview
				}
				if !in.Inside {
					mode = domain.ModeRemoteNoBiometric
				}
				rec := domain.AttendanceRecord{
					ID:             id.MustNewV7(),
					CompanyID:      cid,
					EmployeeID:     in.EmployeeID,
					EmployeeName:   in.EmployeeName,
					WorkSiteID:     in.WorkSiteID,
					WorkSiteName:   in.WorkSiteName,
					SiteTimezone:   tz,
					CheckInUTC:     now,
					Mode:           mode,
					Source:         domain.SourceMobile,
					Status:         domain.StatusOnTime,
					ApprovalStatus: approval,
					DistanceMeters: &distCopy,
					RemoteNote:     strings.TrimSpace(in.Reason),
					RiskFlags:      in.RiskFlags,
				}
				_ = s.repo.Create(ctx, rec)
			}
		} else if in.Action == domain.ActionCheckOut {
			if open, ferr := s.repo.FindOpenByEmployee(ctx, in.EmployeeID); ferr == nil {
				open.CheckOutUTC = &now
				open.WorkedMinutes = int(math.Max(1, now.Sub(open.CheckInUTC).Minutes()))
				open.Status = domain.StatusCheckedOut
				if !in.Inside {
					open.ApprovalStatus = domain.ApprovalPendingReview
					if !slices.Contains(open.RiskFlags, "checkout_outside_zone") {
						open.RiskFlags = append(open.RiskFlags, "checkout_outside_zone")
					}
				}
				_ = s.repo.Update(ctx, open)
			}
		}
		actor, _ := security.PrincipalFromContext(ctx)
		_ = s.bus.Publish(ctx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          attEvents.EventPunchRecorded,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "mobile_punch",
			TargetID:      saved.ID,
			Summary:       "Mobile punch recorded (" + string(in.Action) + ")",
			After:         map[string]any{"action": string(in.Action), "inside": in.Inside, "distanceMeters": in.DistanceMeters, "riskFlags": in.RiskFlags},
			OccurredAtUTC: now,
		})
	}
	sum, rerr := s.RecalculateDay(ctx, in.EmployeeID, in.EmployeeName, workDate, in.WorkSiteID, tz, "Mobile punch "+string(in.Action), in.EmployeeID)
	return saved, dedup, sum, rerr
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
