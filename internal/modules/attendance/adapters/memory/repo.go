package memory

import (
	"context"
	"sort"
	"strings"
	"sync"

	"smart-attendance/internal/modules/attendance/domain"
	"smart-attendance/internal/platform/tenant"
)

type AttendanceRepo struct {
	mu              sync.RWMutex
	items           map[string]domain.AttendanceRecord
	punches         map[string]domain.RawPunchEvent
	idemIdx         map[string]string
	daily           map[string]domain.DailySummary
	locks           map[string]domain.MonthLock
	leaves          map[string]domain.LeaveEntry
	fieldActivities map[string]domain.FieldActivityRequest
}

func NewAttendanceRepo() *AttendanceRepo {
	return &AttendanceRepo{
		items:           make(map[string]domain.AttendanceRecord),
		punches:         make(map[string]domain.RawPunchEvent),
		idemIdx:         make(map[string]string),
		daily:           make(map[string]domain.DailySummary),
		locks:           make(map[string]domain.MonthLock),
		leaves:          make(map[string]domain.LeaveEntry),
		fieldActivities: make(map[string]domain.FieldActivityRequest),
	}
}

func (r *AttendanceRepo) Create(ctx context.Context, rec domain.AttendanceRecord) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	rec.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.items[rec.ID] = rec
	return nil
}

func (r *AttendanceRepo) GetByID(ctx context.Context, id string) (domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	rec, ok := r.items[id]
	if !ok || rec.CompanyID != cid {
		return domain.AttendanceRecord{}, domain.ErrRecordNotFound
	}
	return rec, nil
}

func (r *AttendanceRepo) FindOpenByEmployee(ctx context.Context, employeeID string) (domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, rec := range r.items {
		if rec.CompanyID == cid && rec.EmployeeID == employeeID && rec.CheckOutUTC == nil {
			return rec, nil
		}
	}
	return domain.AttendanceRecord{}, domain.ErrNoOpenCheckIn
}

func (r *AttendanceRepo) List(ctx context.Context, employeeIDFilter string) ([]domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.AttendanceRecord
	for _, rec := range r.items {
		if rec.CompanyID != cid {
			continue
		}
		if employeeIDFilter != "" && rec.EmployeeID != employeeIDFilter {
			continue
		}
		out = append(out, rec)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CheckInUTC.After(out[j].CheckInUTC)
	})
	return out, nil
}

func (r *AttendanceRepo) CreateFieldActivity(ctx context.Context, fa domain.FieldActivityRequest) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	fa.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.fieldActivities[fa.ID] = fa
	return nil
}

func (r *AttendanceRepo) GetFieldActivity(ctx context.Context, id string) (domain.FieldActivityRequest, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.FieldActivityRequest{}, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	fa, ok := r.fieldActivities[id]
	if !ok || fa.CompanyID != cid {
		return domain.FieldActivityRequest{}, domain.ErrFieldActivityNotFound
	}
	return fa, nil
}

func (r *AttendanceRepo) ListFieldActivities(ctx context.Context) ([]domain.FieldActivityRequest, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.FieldActivityRequest
	for _, fa := range r.fieldActivities {
		if fa.CompanyID == cid {
			out = append(out, fa)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAtUTC.After(out[j].CreatedAtUTC) })
	return out, nil
}

func (r *AttendanceRepo) UpdateFieldActivity(ctx context.Context, fa domain.FieldActivityRequest) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	cur, ok := r.fieldActivities[fa.ID]
	if !ok || cur.CompanyID != cid {
		return domain.ErrFieldActivityNotFound
	}
	fa.CompanyID = cid
	r.fieldActivities[fa.ID] = fa
	return nil
}

func (r *AttendanceRepo) Update(ctx context.Context, rec domain.AttendanceRecord) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	existing, ok := r.items[rec.ID]
	if !ok || existing.CompanyID != cid {
		return domain.ErrRecordNotFound
	}
	rec.CompanyID = cid
	r.items[rec.ID] = rec
	return nil
}

func (r *AttendanceRepo) RecordRawPunch(ctx context.Context, p domain.RawPunchEvent) (domain.RawPunchEvent, bool, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.RawPunchEvent{}, false, err
	}
	p.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	if strings.TrimSpace(p.IdempotencyKey) != "" {
		k := cid + "|" + p.IdempotencyKey
		if existingID, ok := r.idemIdx[k]; ok {
			return r.punches[existingID], true, nil
		}
		r.idemIdx[k] = p.ID
	}
	r.punches[p.ID] = p
	return p, false, nil
}

func (r *AttendanceRepo) ListRawPunches(ctx context.Context, employeeID, dateStr string) ([]domain.RawPunchEvent, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.RawPunchEvent
	for _, p := range r.punches {
		if p.CompanyID != cid {
			continue
		}
		if employeeID != "" && p.EmployeeID != employeeID {
			continue
		}
		if dateStr != "" && p.WorkDate != dateStr {
			continue
		}
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ServerTimeUTC.Before(out[j].ServerTimeUTC) })
	return out, nil
}

func (r *AttendanceRepo) UpsertDailySummary(ctx context.Context, s domain.DailySummary) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	s.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.daily[cid+"|"+s.EmployeeID+"|"+s.Date] = s
	return nil
}

func (r *AttendanceRepo) GetDailySummary(ctx context.Context, employeeID, dateStr string) (domain.DailySummary, bool, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.DailySummary{}, false, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	s, ok := r.daily[cid+"|"+employeeID+"|"+dateStr]
	return s, ok, nil
}

func (r *AttendanceRepo) ListDailySummaries(ctx context.Context, employeeID, monthPrefix string) ([]domain.DailySummary, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.DailySummary
	for _, s := range r.daily {
		if s.CompanyID != cid {
			continue
		}
		if employeeID != "" && s.EmployeeID != employeeID {
			continue
		}
		if monthPrefix != "" && !strings.HasPrefix(s.Date, monthPrefix) {
			continue
		}
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Date > out[j].Date })
	return out, nil
}

func (r *AttendanceRepo) SetMonthLock(ctx context.Context, lock domain.MonthLock) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	lock.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.locks[cid+"|"+lock.YearMonth] = lock
	return nil
}

func (r *AttendanceRepo) IsMonthLocked(_ context.Context, companyID, yearMonth string) (bool, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	l, ok := r.locks[companyID+"|"+yearMonth]
	return ok && l.Locked, nil
}

func (r *AttendanceRepo) ListMonthLocks(ctx context.Context) ([]domain.MonthLock, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.MonthLock
	for _, l := range r.locks {
		if l.CompanyID == cid {
			out = append(out, l)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].YearMonth > out[j].YearMonth })
	return out, nil
}

func (r *AttendanceRepo) CreateLeave(ctx context.Context, l domain.LeaveEntry) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	l.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.leaves[l.ID] = l
	return nil
}

func (r *AttendanceRepo) ListLeaves(ctx context.Context, employeeID string) ([]domain.LeaveEntry, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.LeaveEntry
	for _, l := range r.leaves {
		if l.CompanyID != cid {
			continue
		}
		if employeeID != "" && l.EmployeeID != employeeID {
			continue
		}
		out = append(out, l)
	}
	return out, nil
}
