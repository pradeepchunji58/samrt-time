package memory

import (
	"context"
	"sort"
	"sync"

	"smart-attendance/internal/modules/geofence/domain"
	"smart-attendance/internal/platform/tenant"
)

type GeofenceRepo struct {
	mu          sync.RWMutex
	zones       map[string]domain.GeofenceZone
	assignments map[string]domain.ZoneAssignment
}

func NewGeofenceRepo() *GeofenceRepo {
	return &GeofenceRepo{
		zones:       make(map[string]domain.GeofenceZone),
		assignments: make(map[string]domain.ZoneAssignment),
	}
}

func (r *GeofenceRepo) CreateZone(ctx context.Context, z domain.GeofenceZone) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	z.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.zones[z.ID] = z
	return nil
}

func (r *GeofenceRepo) GetZoneByID(ctx context.Context, id string) (domain.GeofenceZone, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.GeofenceZone{}, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	z, ok := r.zones[id]
	if !ok || z.CompanyID != cid {
		return domain.GeofenceZone{}, domain.ErrZoneNotFound
	}
	return z, nil
}

func (r *GeofenceRepo) ListZones(ctx context.Context, workSiteID string) ([]domain.GeofenceZone, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.GeofenceZone
	for _, z := range r.zones {
		if z.CompanyID != cid {
			continue
		}
		if workSiteID != "" && z.WorkSiteID != workSiteID {
			continue
		}
		out = append(out, z)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAtUTC.After(out[j].CreatedAtUTC) })
	return out, nil
}

func (r *GeofenceRepo) AssignZone(ctx context.Context, a domain.ZoneAssignment) error {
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

func (r *GeofenceRepo) ListAssignments(ctx context.Context) ([]domain.ZoneAssignment, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.ZoneAssignment
	for _, a := range r.assignments {
		if a.CompanyID == cid {
			out = append(out, a)
		}
	}
	return out, nil
}
