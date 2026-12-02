package service

import (
	"context"
	"strings"
	"time"

	"smart-attendance/internal/modules/scheduling/domain"
	schEvents "smart-attendance/internal/modules/scheduling/events"
	"smart-attendance/internal/modules/scheduling/repository"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type Service struct {
	repo           repository.SchedulingRepository
	uow            uow.UnitOfWork
	bus            events.Bus
	teamFilterFn   func(ctx context.Context, actor security.Principal) (map[string]bool, error)
	empSiteFn      func(ctx context.Context, userID string) (string, error)
	nowFn          func() time.Time
}

func NewService(
	repo repository.SchedulingRepository,
	unit uow.UnitOfWork,
	bus events.Bus,
	teamFilterFn func(ctx context.Context, actor security.Principal) (map[string]bool, error),
	empSiteFn func(ctx context.Context, userID string) (string, error),
) *Service {
	return &Service{
		repo:         repo,
		uow:          unit,
		bus:          bus,
		teamFilterFn: teamFilterFn,
		empSiteFn:    empSiteFn,
		nowFn:        func() time.Time { return time.Now().UTC() },
	}
}

func (s *Service) GetPolicy(ctx context.Context) (domain.SchedulingPolicy, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.SchedulingPolicy{}, err
	}
	return s.repo.GetLatestPolicy(ctx, cid)
}

func (s *Service) UpdatePolicy(ctx context.Context, in domain.SchedulingPolicy) (domain.SchedulingPolicy, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.SchedulingPolicy{}, err
	}
	if in.StandardDailyHours <= 0 || in.StandardWeeklyHours <= 0 || in.OvertimeMultiplier < 1.0 {
		return domain.SchedulingPolicy{}, domain.ErrInvalidPolicy
	}
	in.ID = "default-" + cid
	in.CompanyID = cid
	in.UpdatedAtUTC = s.nowFn()
	if err := s.repo.UpsertPolicy(ctx, in); err != nil {
		return domain.SchedulingPolicy{}, err
	}
	actor, _ := security.PrincipalFromContext(ctx)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          schEvents.EventPolicyUpdated,
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "scheduling_policy",
		TargetID:      in.ID,
		Summary:       "Updated company scheduling & overtime policy",
		OccurredAtUTC: in.UpdatedAtUTC,
	})
	return in, nil
}

func (s *Service) CreateShift(ctx context.Context, in domain.ShiftTemplate) (domain.ShiftTemplate, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.ShiftTemplate{}, err
	}
	if strings.TrimSpace(in.Name) == "" {
		return domain.ShiftTemplate{}, domain.ErrInvalidShift
	}
	if in.Type == "" {
		in.Type = domain.ShiftFixed
	}
	if in.StartLocal != "" {
		if _, err := domain.ParseHHMM(in.StartLocal); err != nil {
			return domain.ShiftTemplate{}, domain.ErrInvalidShift
		}
	}
	if in.EndLocal != "" {
		if _, err := domain.ParseHHMM(in.EndLocal); err != nil {
			return domain.ShiftTemplate{}, domain.ErrInvalidShift
		}
	}
	in.ID = id.MustNewV7()
	in.CompanyID = cid
	in.CreatedAtUTC = s.nowFn()
	if err := s.repo.CreateShift(ctx, in); err != nil {
		return domain.ShiftTemplate{}, err
	}
	actor, _ := security.PrincipalFromContext(ctx)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          schEvents.EventShiftCreated,
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "shift",
		TargetID:      in.ID,
		Summary:       "Created shift " + in.Name,
		OccurredAtUTC: in.CreatedAtUTC,
	})
	return in, nil
}

func (s *Service) ListShifts(ctx context.Context) ([]domain.ShiftTemplate, error) {
	return s.repo.ListShifts(ctx)
}

type BulkAssignInput struct {
	EmployeeIDs   []string `json:"employeeIds"`
	Department    string   `json:"department"`
	WorkSiteID    string   `json:"workSiteId"`
	ShiftID       string   `json:"shiftId"`
	EffectiveFrom string   `json:"effectiveFrom"`
	EffectiveTo   string   `json:"effectiveTo"`
}

func (s *Service) AssignShift(ctx context.Context, in BulkAssignInput) ([]domain.ShiftAssignment, []string, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, nil, err
	}
	if _, err := s.repo.GetShiftByID(ctx, in.ShiftID); err != nil {
		return nil, nil, err
	}
	if in.EffectiveFrom == "" {
		in.EffectiveFrom = s.nowFn().Format("2006-01-02")
	}
	now := s.nowFn()
	var created []domain.ShiftAssignment
	var warnings []string
	for _, empID := range in.EmployeeIDs {
		existing, _ := s.repo.ListAssignments(ctx, empID)
		for _, ex := range existing {
			if ex.EffectiveFrom == in.EffectiveFrom {
				warnings = append(warnings, "overlapping effective date "+in.EffectiveFrom+" for employee "+empID)
			}
		}
		a := domain.ShiftAssignment{
			ID:            id.MustNewV7(),
			CompanyID:     cid,
			EmployeeID:    empID,
			Department:    in.Department,
			WorkSiteID:    in.WorkSiteID,
			ShiftID:       in.ShiftID,
			EffectiveFrom: in.EffectiveFrom,
			EffectiveTo:   in.EffectiveTo,
			CreatedAtUTC:  now,
		}
		if err := s.repo.UpsertAssignment(ctx, a); err != nil {
			return nil, warnings, err
		}
		created = append(created, a)
	}
	actor, _ := security.PrincipalFromContext(ctx)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          schEvents.EventAssignmentsSaved,
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "shift_assignment",
		TargetID:      in.ShiftID,
		Summary:       "Assigned shift across employees",
		OccurredAtUTC: now,
	})
	return created, warnings, nil
}

func (s *Service) ListAssignments(ctx context.Context, employeeID string) ([]domain.ShiftAssignment, error) {
	items, err := s.repo.ListAssignments(ctx, employeeID)
	if err != nil {
		return nil, err
	}
	actor, ok := security.PrincipalFromContext(ctx)
	if ok && s.teamFilterFn != nil {
		allowed, err := s.teamFilterFn(ctx, actor)
		if err == nil && allowed != nil {
			filtered := make([]domain.ShiftAssignment, 0, len(items))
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

func (s *Service) PublishRoster(ctx context.Context, fromDate, toDate string) (int, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return 0, err
	}
	count, err := s.repo.PublishAssignments(ctx, fromDate, toDate)
	if err != nil {
		return 0, err
	}
	actor, _ := security.PrincipalFromContext(ctx)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          schEvents.EventRosterPublished,
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "roster",
		TargetID:      fromDate + ".." + toDate,
		Summary:       "Published team roster assignments",
		OccurredAtUTC: s.nowFn(),
	})
	return count, nil
}

func (s *Service) CreateHoliday(ctx context.Context, in domain.HolidayEntry) (domain.HolidayEntry, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.HolidayEntry{}, err
	}
	in.ID = id.MustNewV7()
	in.CompanyID = cid
	return in, s.repo.CreateHoliday(ctx, in)
}

func (s *Service) ListHolidays(ctx context.Context) ([]domain.HolidayEntry, error) {
	return s.repo.ListHolidays(ctx)
}

func (s *Service) CreateRamadanSchedule(ctx context.Context, in domain.RamadanSchedule) (domain.RamadanSchedule, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.RamadanSchedule{}, err
	}
	in.ID = id.MustNewV7()
	in.CompanyID = cid
	return in, s.repo.CreateRamadanSchedule(ctx, in)
}

func (s *Service) ListRamadanSchedules(ctx context.Context) ([]domain.RamadanSchedule, error) {
	return s.repo.ListRamadanSchedules(ctx)
}

func (s *Service) RequestSwap(ctx context.Context, req domain.ShiftSwapRequest) (domain.ShiftSwapRequest, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.ShiftSwapRequest{}, err
	}
	if req.RequesterUserID == "" || req.TargetUserID == "" || req.Date == "" {
		return domain.ShiftSwapRequest{}, domain.ErrInvalidSwap
	}
	req.ID = id.MustNewV7()
	req.CompanyID = cid
	req.Status = domain.SwapPending
	req.CreatedAtUTC = s.nowFn()
	if err := s.repo.CreateSwap(ctx, req); err != nil {
		return domain.ShiftSwapRequest{}, err
	}
	actor, _ := security.PrincipalFromContext(ctx)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          schEvents.EventSwapRequested,
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "shift_swap",
		TargetID:      req.ID,
		Summary:       "Requested shift swap for " + req.Date,
		OccurredAtUTC: req.CreatedAtUTC,
	})
	return req, nil
}

func (s *Service) ReviewSwap(ctx context.Context, swapID string, approve bool) (domain.ShiftSwapRequest, error) {
	sw, err := s.repo.GetSwapByID(ctx, swapID)
	if err != nil {
		return domain.ShiftSwapRequest{}, err
	}
	actor, _ := security.PrincipalFromContext(ctx)
	now := s.nowFn()
	if approve {
		sw.Status = domain.SwapApproved
	} else {
		sw.Status = domain.SwapRejected
	}
	sw.ReviewedBy = actor.UserID
	sw.ReviewedAtUTC = &now
	if err := s.repo.UpdateSwap(ctx, sw); err != nil {
		return domain.ShiftSwapRequest{}, err
	}
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          schEvents.EventSwapReviewed,
		CompanyID:     sw.CompanyID,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "shift_swap",
		TargetID:      sw.ID,
		Summary:       "Reviewed shift swap: " + string(sw.Status),
		OccurredAtUTC: now,
	})
	return sw, nil
}

func (s *Service) ListSwaps(ctx context.Context) ([]domain.ShiftSwapRequest, error) {
	return s.repo.ListSwaps(ctx)
}

func (s *Service) ResolveForEmployee(ctx context.Context, employeeID, workSiteID, dateStr string) (domain.ResolvedSchedule, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.ResolvedSchedule{}, err
	}
	if workSiteID == "" && s.empSiteFn != nil {
		if siteID, err := s.empSiteFn(ctx, employeeID); err == nil {
			workSiteID = siteID
		}
	}
	pol, err := s.repo.GetLatestPolicy(ctx, cid)
	if err != nil {
		return domain.ResolvedSchedule{}, err
	}
	shiftList, err := s.repo.ListShifts(ctx)
	if err != nil {
		return domain.ResolvedSchedule{}, err
	}
	shiftMap := make(map[string]domain.ShiftTemplate, len(shiftList))
	for _, sh := range shiftList {
		shiftMap[sh.ID] = sh
	}
	assignments, err := s.repo.ListAssignments(ctx, employeeID)
	if err != nil {
		return domain.ResolvedSchedule{}, err
	}
	holidays, err := s.repo.ListHolidays(ctx)
	if err != nil {
		return domain.ResolvedSchedule{}, err
	}
	ramadan, err := s.repo.ListRamadanSchedules(ctx)
	if err != nil {
		return domain.ResolvedSchedule{}, err
	}
	swaps, err := s.repo.ListSwaps(ctx)
	if err != nil {
		return domain.ResolvedSchedule{}, err
	}
	return domain.ResolveEmployeeSchedule(employeeID, workSiteID, dateStr, pol, shiftMap, assignments, holidays, ramadan, swaps)
}
