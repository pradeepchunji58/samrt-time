package memory

import (
	"context"
	"sort"
	"sync"

	"smart-attendance/internal/modules/scheduling/domain"
	"smart-attendance/internal/platform/tenant"
)

type SchedulingRepo struct {
	mu          sync.RWMutex
	policies    map[string]domain.SchedulingPolicy
	shifts      map[string]domain.ShiftTemplate
	assignments map[string]domain.ShiftAssignment
	holidays    map[string]domain.HolidayEntry
	ramadan     map[string]domain.RamadanSchedule
	swaps       map[string]domain.ShiftSwapRequest
}

func NewSchedulingRepo() *SchedulingRepo {
	return &SchedulingRepo{
		policies:    make(map[string]domain.SchedulingPolicy),
		shifts:      make(map[string]domain.ShiftTemplate),
		assignments: make(map[string]domain.ShiftAssignment),
		holidays:    make(map[string]domain.HolidayEntry),
		ramadan:     make(map[string]domain.RamadanSchedule),
		swaps:       make(map[string]domain.ShiftSwapRequest),
	}
}

func (r *SchedulingRepo) UpsertPolicy(ctx context.Context, p domain.SchedulingPolicy) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	p.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.policies[cid] = p
	return nil
}

func (r *SchedulingRepo) GetLatestPolicy(_ context.Context, companyID string) (domain.SchedulingPolicy, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if p, ok := r.policies[companyID]; ok {
		return p, nil
	}
	return domain.DefaultPolicy(companyID), nil
}

func (r *SchedulingRepo) CreateShift(ctx context.Context, s domain.ShiftTemplate) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	s.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.shifts[s.ID] = s
	return nil
}

func (r *SchedulingRepo) GetShiftByID(ctx context.Context, id string) (domain.ShiftTemplate, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.ShiftTemplate{}, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	s, ok := r.shifts[id]
	if !ok || s.CompanyID != cid {
		return domain.ShiftTemplate{}, domain.ErrShiftNotFound
	}
	return s, nil
}

func (r *SchedulingRepo) ListShifts(ctx context.Context) ([]domain.ShiftTemplate, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.ShiftTemplate
	for _, s := range r.shifts {
		if s.CompanyID == cid {
			out = append(out, s)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (r *SchedulingRepo) UpsertAssignment(ctx context.Context, a domain.ShiftAssignment) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	a.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.assignments[a.ID] = a
	return nil
}

func (r *SchedulingRepo) ListAssignments(ctx context.Context, employeeID string) ([]domain.ShiftAssignment, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.ShiftAssignment
	for _, a := range r.assignments {
		if a.CompanyID != cid {
			continue
		}
		if employeeID != "" && a.EmployeeID != employeeID {
			continue
		}
		out = append(out, a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].EffectiveFrom > out[j].EffectiveFrom })
	return out, nil
}

func (r *SchedulingRepo) PublishAssignments(ctx context.Context, fromDate, toDate string) (int, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return 0, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	count := 0
	for id, a := range r.assignments {
		if a.CompanyID != cid || a.Published {
			continue
		}
		if (fromDate == "" || a.EffectiveFrom >= fromDate) && (toDate == "" || a.EffectiveFrom <= toDate) {
			a.Published = true
			r.assignments[id] = a
			count++
		}
	}
	return count, nil
}

func (r *SchedulingRepo) CreateHoliday(ctx context.Context, h domain.HolidayEntry) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	h.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.holidays[h.ID] = h
	return nil
}

func (r *SchedulingRepo) ListHolidays(ctx context.Context) ([]domain.HolidayEntry, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.HolidayEntry
	for _, h := range r.holidays {
		if h.CompanyID == cid {
			out = append(out, h)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Date < out[j].Date })
	return out, nil
}

func (r *SchedulingRepo) CreateRamadanSchedule(ctx context.Context, rs domain.RamadanSchedule) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	rs.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ramadan[rs.ID] = rs
	return nil
}

func (r *SchedulingRepo) ListRamadanSchedules(ctx context.Context) ([]domain.RamadanSchedule, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.RamadanSchedule
	for _, rs := range r.ramadan {
		if rs.CompanyID == cid {
			out = append(out, rs)
		}
	}
	return out, nil
}

func (r *SchedulingRepo) CreateSwap(ctx context.Context, s domain.ShiftSwapRequest) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	s.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.swaps[s.ID] = s
	return nil
}

func (r *SchedulingRepo) UpdateSwap(ctx context.Context, s domain.ShiftSwapRequest) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	ex, ok := r.swaps[s.ID]
	if !ok || ex.CompanyID != cid {
		return domain.ErrSwapNotFound
	}
	s.CompanyID = cid
	r.swaps[s.ID] = s
	return nil
}

func (r *SchedulingRepo) GetSwapByID(ctx context.Context, id string) (domain.ShiftSwapRequest, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.ShiftSwapRequest{}, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	s, ok := r.swaps[id]
	if !ok || s.CompanyID != cid {
		return domain.ShiftSwapRequest{}, domain.ErrSwapNotFound
	}
	return s, nil
}

func (r *SchedulingRepo) ListSwaps(ctx context.Context) ([]domain.ShiftSwapRequest, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.ShiftSwapRequest
	for _, s := range r.swaps {
		if s.CompanyID == cid {
			out = append(out, s)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAtUTC.After(out[j].CreatedAtUTC) })
	return out, nil
}
