package service

import (
	"context"
	"math"
	"strings"
	"time"

	"smart-attendance/internal/modules/attendance/domain"
	attEvents "smart-attendance/internal/modules/attendance/events"
	"smart-attendance/internal/modules/attendance/repository"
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

type Service struct {
	repo         repository.AttendanceRepository
	uow          uow.UnitOfWork
	bus          events.Bus
	siteFn       func(ctx context.Context, siteID string) (WorkSiteInfo, error)
	weekendFn    func(ctx context.Context, companyID string) ([]string, error)
}

func NewService(
	repo repository.AttendanceRepository,
	unit uow.UnitOfWork,
	bus events.Bus,
	siteFn func(ctx context.Context, siteID string) (WorkSiteInfo, error),
	weekendFn func(ctx context.Context, companyID string) ([]string, error),
) *Service {
	return &Service{repo: repo, uow: unit, bus: bus, siteFn: siteFn, weekendFn: weekendFn}
}

type CheckInInput struct {
	EmployeeID   string
	EmployeeName string
	WorkSiteID   string
	Mode         domain.PunchMode
	Latitude     *float64
	Longitude    *float64
	RemoteNote   string
}

func (s *Service) CheckIn(ctx context.Context, in CheckInInput) (domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	if _, err := s.repo.FindOpenByEmployee(ctx, in.EmployeeID); err == nil {
		return domain.AttendanceRecord{}, domain.ErrAlreadyCheckedIn
	}
	site, err := s.siteFn(ctx, in.WorkSiteID)
	if err != nil {
		return domain.AttendanceRecord{}, domain.ErrInvalidPunch
	}

	var distPtr *float64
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
		d := haversineMeters(site.Latitude, site.Longitude, *in.Latitude, *in.Longitude)
		distPtr = &d
		if d > float64(site.RadiusMeters) {
			approval = domain.ApprovalPendingReview
		}
	}

	now := time.Now().UTC()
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
	now := time.Now().UTC()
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
	return rec, err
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
	now := time.Now().UTC()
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
	return s.repo.List(ctx, employeeIDFilter)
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
