package memory

import (
	"context"
	"strings"
	"sync"

	"smart-attendance/internal/modules/employees/domain"
	"smart-attendance/internal/platform/tenant"
)

type EmployeeRepo struct {
	mu    sync.RWMutex
	items map[string]domain.Employee
}

func NewEmployeeRepo() *EmployeeRepo {
	return &EmployeeRepo{items: make(map[string]domain.Employee)}
}

func (r *EmployeeRepo) Create(ctx context.Context, e domain.Employee) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	e.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, existing := range r.items {
		if existing.CompanyID == cid && (existing.NationalIDHash == e.NationalIDHash || existing.Email == e.Email) {
			return domain.ErrDuplicatePII
		}
	}
	r.items[e.ID] = e
	return nil
}

func (r *EmployeeRepo) GetByID(ctx context.Context, id string) (domain.Employee, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.Employee{}, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	e, ok := r.items[id]
	if !ok || e.CompanyID != cid {
		return domain.Employee{}, domain.ErrEmployeeNotFound
	}
	return e, nil
}

func (r *EmployeeRepo) FindByUserID(ctx context.Context, userID string) (domain.Employee, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.Employee{}, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, e := range r.items {
		if e.CompanyID == cid && e.UserID == userID {
			return e, nil
		}
	}
	return domain.Employee{}, domain.ErrEmployeeNotFound
}

func (r *EmployeeRepo) List(ctx context.Context, searchHash string, textQuery string) ([]domain.Employee, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	q := strings.ToLower(strings.TrimSpace(textQuery))
	var out []domain.Employee
	for _, e := range r.items {
		if e.CompanyID != cid {
			continue
		}
		if q == "" {
			out = append(out, e)
			continue
		}
		if e.NationalIDHash == searchHash || e.MobileHash == searchHash ||
			strings.Contains(strings.ToLower(e.FullName), q) ||
			strings.Contains(strings.ToLower(e.Department), q) ||
			strings.Contains(strings.ToLower(e.Email), q) {
			out = append(out, e)
		}
	}
	return out, nil
}

func (r *EmployeeRepo) UpdateProfile(ctx context.Context, e domain.Employee) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	cur, ok := r.items[e.ID]
	if !ok || cur.CompanyID != cid {
		return domain.ErrEmployeeNotFound
	}
	cur.FullName = e.FullName
	cur.FullNameAR = e.FullNameAR
	cur.Department = e.Department
	cur.JobTitle = e.JobTitle
	cur.PhotoFileID = e.PhotoFileID
	cur.OriginalPhotoFileID = e.OriginalPhotoFileID
	cur.ProcessedPhotoFileID = e.ProcessedPhotoFileID
	cur.PhotoStatus = e.PhotoStatus
	cur.PhotoConsentAcceptedAtUTC = e.PhotoConsentAcceptedAtUTC
	cur.PhotoConsentVersion = e.PhotoConsentVersion
	cur.AssignedProjectIDs = append([]string(nil), e.AssignedProjectIDs...)
	cur.MobileEncrypted = e.MobileEncrypted
	cur.MobileHash = e.MobileHash
	cur.MobileMasked = e.MobileMasked
	r.items[e.ID] = cur
	return nil
}
