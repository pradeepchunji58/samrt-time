package memory

import (
	"context"
	"sort"
	"sync"

	"smart-attendance/internal/modules/attendance/domain"
	"smart-attendance/internal/platform/tenant"
)

type AttendanceRepo struct {
	mu    sync.RWMutex
	items map[string]domain.AttendanceRecord
}

func NewAttendanceRepo() *AttendanceRepo {
	return &AttendanceRepo{items: make(map[string]domain.AttendanceRecord)}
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
