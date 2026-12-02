package service

import (
	"bytes"
	"context"
	"encoding/csv"
	"fmt"
	"strings"
	"time"

	attDomain "smart-attendance/internal/modules/attendance/domain"
	empDomain "smart-attendance/internal/modules/employees/domain"
	"smart-attendance/internal/modules/monitoring/domain"
	"smart-attendance/internal/modules/monitoring/realtime"
	"smart-attendance/internal/modules/monitoring/repository"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
)

type Service struct {
	repo            repository.MonitoringRepository
	publisher       realtime.RealtimePublisher
	bus             events.Bus
	employeesFn     func(ctx context.Context) ([]empDomain.EmployeeDTO, error)
	attendanceFn    func(ctx context.Context) ([]attDomain.AttendanceRecord, error)
	teamFilterFn    func(ctx context.Context, actor security.Principal) (map[string]bool, error)
	retentionDaysFn func(ctx context.Context, companyID string) (int, error)
	nowFn           func() time.Time
}

func NewService(
	repo repository.MonitoringRepository,
	publisher realtime.RealtimePublisher,
	bus events.Bus,
	employeesFn func(ctx context.Context) ([]empDomain.EmployeeDTO, error),
	attendanceFn func(ctx context.Context) ([]attDomain.AttendanceRecord, error),
	teamFilterFn func(ctx context.Context, actor security.Principal) (map[string]bool, error),
	retentionDaysFn func(ctx context.Context, companyID string) (int, error),
) *Service {
	return &Service{
		repo:            repo,
		publisher:       publisher,
		bus:             bus,
		employeesFn:     employeesFn,
		attendanceFn:    attendanceFn,
		teamFilterFn:    teamFilterFn,
		retentionDaysFn: retentionDaysFn,
		nowFn:           func() time.Time { return time.Now().UTC() },
	}
}

func (s *Service) Subscribe(companyID string) (chan realtime.Event, func()) {
	return s.publisher.Subscribe(companyID)
}

func (s *Service) Snapshot(ctx context.Context, workSiteFilter, bucketFilter string) (domain.MonitoringSnapshot, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.MonitoringSnapshot{}, err
	}
	presences, err := s.repo.ListPresences(ctx)
	if err != nil {
		return domain.MonitoringSnapshot{}, err
	}
	if len(presences) == 0 && s.employeesFn != nil {
		if rebuilt, rerr := s.RebuildFromEvents(ctx); rerr == nil {
			presences = rebuilt.Employees
		}
	}

	actor, hasActor := security.PrincipalFromContext(ctx)
	var allowed map[string]bool
	if hasActor && s.teamFilterFn != nil {
		allowed, _ = s.teamFilterFn(ctx, actor)
	}

	filtered := make([]domain.EmployeePresence, 0, len(presences))
	for _, p := range presences {
		if allowed != nil && !allowed[p.EmployeeID] {
			continue
		}
		if workSiteFilter != "" && p.WorkSiteID != workSiteFilter {
			continue
		}
		if bucketFilter != "" && string(p.Bucket) != bucketFilter {
			continue
		}
		filtered = append(filtered, p)
	}
	return domain.MonitoringSnapshot{
		CompanyID:      cid,
		GeneratedAtUTC: s.nowFn(),
		Counts:         domain.ComputeCounts(filtered),
		Employees:      filtered,
	}, nil
}

func (s *Service) RecordHeartbeat(ctx context.Context, in domain.LocationHeartbeatInput) (domain.LocationSample, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.LocationSample{}, err
	}
	if in.NowUTC.IsZero() {
		in.NowUTC = s.nowFn()
	}
	sample, err := domain.BuildHeartbeatSample(cid, id.MustNewV7(), in)
	if err != nil {
		return domain.LocationSample{}, err
	}
	if err := s.repo.SaveHeartbeat(ctx, sample); err != nil {
		return domain.LocationSample{}, err
	}

	bucket := domain.BucketOnSite
	var riskFlags []string
	if !in.InsideZone {
		bucket = domain.BucketOutsideZone
		riskFlags = []string{"outside_zone"}
	}
	pres := domain.EmployeePresence{
		CompanyID:        cid,
		EmployeeID:       in.EmployeeID,
		EmployeeName:     in.EmployeeName,
		WorkSiteID:       in.WorkSiteID,
		Bucket:           bucket,
		OnShift:          true,
		CheckedIn:        true,
		ConsentAccepted:  true,
		Latitude:         &in.Latitude,
		Longitude:        &in.Longitude,
		AccuracyMeters:   in.AccuracyMeters,
		LastHeartbeatUTC: &in.NowUTC,
		InsideZone:       in.InsideZone,
		RiskFlags:        riskFlags,
	}
	_ = s.repo.UpsertPresence(ctx, pres)
	s.publisher.Publish(realtime.Event{
		Type:      "monitoring.heartbeat",
		CompanyID: cid,
		Payload:   pres,
	})
	return sample, nil
}

func (s *Service) RebuildFromEvents(ctx context.Context) (domain.MonitoringSnapshot, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.MonitoringSnapshot{}, err
	}
	var emps []empDomain.EmployeeDTO
	if s.employeesFn != nil {
		emps, _ = s.employeesFn(ctx)
	}
	var recs []attDomain.AttendanceRecord
	if s.attendanceFn != nil {
		recs, _ = s.attendanceFn(ctx)
	}

	latestByEmp := make(map[string]attDomain.AttendanceRecord)
	for _, r := range recs {
		prev, ok := latestByEmp[r.EmployeeID]
		if !ok || r.CheckInUTC.After(prev.CheckInUTC) {
			latestByEmp[r.EmployeeID] = r
		}
	}

	presences := make([]domain.EmployeePresence, 0, len(emps))
	for _, e := range emps {
		bucket := domain.BucketOffDuty
		checkedIn := false
		onShift := false
		insideZone := true
		var riskFlags []string
		wsID := e.WorkSiteID
		wsName := ""
		if rec, ok := latestByEmp[e.UserID]; ok {
			wsID = rec.WorkSiteID
			wsName = rec.WorkSiteName
			riskFlags = rec.RiskFlags
			if rec.CheckOutUTC == nil {
				checkedIn = true
				onShift = true
				if rec.Mode == attDomain.ModeRemoteNoBiometric {
					bucket = domain.BucketCheckedInRemote
				} else if rec.ApprovalStatus == attDomain.ApprovalPendingReview {
					bucket = domain.BucketFlagged
					insideZone = false
				} else if rec.Status == attDomain.StatusLate {
					bucket = domain.BucketLate
				} else {
					bucket = domain.BucketOnSite
				}
			} else {
				bucket = domain.BucketOffDuty
			}
		}
		p := domain.EmployeePresence{
			CompanyID:       cid,
			EmployeeID:      e.UserID,
			EmployeeName:    e.FullName,
			Department:      e.Department,
			WorkSiteID:      wsID,
			WorkSiteName:    wsName,
			Bucket:          bucket,
			OnShift:         onShift,
			CheckedIn:       checkedIn,
			ConsentAccepted: e.ConsentVersion != "",
			RiskFlags:       riskFlags,
			InsideZone:      insideZone,
		}
		_ = s.repo.UpsertPresence(ctx, p)
		presences = append(presences, p)
	}
	snap := domain.MonitoringSnapshot{
		CompanyID:      cid,
		GeneratedAtUTC: s.nowFn(),
		Counts:         domain.ComputeCounts(presences),
		Employees:      presences,
	}
	s.publisher.Publish(realtime.Event{
		Type:      "monitoring.snapshot_rebuilt",
		CompanyID: cid,
		Payload:   snap.Counts,
	})
	return snap, nil
}

func (s *Service) EmergencyRollCallCSV(ctx context.Context, workSiteID string) ([]byte, []domain.EmployeePresence, error) {
	snap, err := s.Snapshot(ctx, workSiteID, "")
	if err != nil {
		return nil, nil, err
	}
	var onSite []domain.EmployeePresence
	for _, e := range snap.Employees {
		if e.CheckedIn {
			onSite = append(onSite, e)
		}
	}
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	_ = w.Write([]string{"EmployeeID", "EmployeeName", "Department", "WorkSite", "Status", "LastHeartbeatUTC", "Flags"})
	for _, e := range onSite {
		hb := ""
		if e.LastHeartbeatUTC != nil {
			hb = e.LastHeartbeatUTC.Format(time.RFC3339)
		}
		_ = w.Write([]string{e.EmployeeID, e.EmployeeName, e.Department, e.WorkSiteName, string(e.Bucket), hb, strings.Join(e.RiskFlags, ";")})
	}
	w.Flush()
	return buf.Bytes(), onSite, nil
}

func (s *Service) PurgeOldLocations(ctx context.Context, overrideDays int) (int, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return 0, err
	}
	days := overrideDays
	if days <= 0 && s.retentionDaysFn != nil {
		if d, err := s.retentionDaysFn(ctx, cid); err == nil && d > 0 {
			days = d
		}
	}
	if days <= 0 {
		days = 30
	}
	cutoff := s.nowFn().AddDate(0, 0, -days)
	deleted, err := s.repo.PurgeLocationsBefore(ctx, cid, cutoff)
	if err != nil {
		return 0, err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          "monitoring.locations_purged",
		CompanyID:     cid,
		ActorUserID:   "system",
		ActorRole:     "System",
		TargetType:    "monitoring_locations",
		TargetID:      cid,
		Summary:       fmt.Sprintf("Purged %d location samples older than %d days", deleted, days),
		OccurredAtUTC: s.nowFn(),
	})
	return deleted, nil
}
