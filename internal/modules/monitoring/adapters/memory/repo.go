package memory

import (
	"context"
	"sync"
	"time"

	"smart-attendance/internal/modules/monitoring/domain"
	"smart-attendance/internal/platform/tenant"
)

type MonitoringRepo struct {
	mu        sync.RWMutex
	presences map[string]domain.EmployeePresence
	samples   map[string]domain.LocationSample
}

func NewMonitoringRepo() *MonitoringRepo {
	return &MonitoringRepo{
		presences: make(map[string]domain.EmployeePresence),
		samples:   make(map[string]domain.LocationSample),
	}
}

func (r *MonitoringRepo) UpsertPresence(ctx context.Context, p domain.EmployeePresence) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	p.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.presences[cid+"|"+p.EmployeeID] = p
	return nil
}

func (r *MonitoringRepo) ListPresences(ctx context.Context) ([]domain.EmployeePresence, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.EmployeePresence
	for _, p := range r.presences {
		if p.CompanyID == cid {
			out = append(out, p)
		}
	}
	return out, nil
}

func (r *MonitoringRepo) SaveHeartbeat(ctx context.Context, sample domain.LocationSample) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	sample.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.samples[sample.ID] = sample
	return nil
}

func (r *MonitoringRepo) PurgeLocationsBefore(_ context.Context, companyID string, cutoffUTC time.Time) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	deleted := 0
	for id, s := range r.samples {
		if s.CompanyID == companyID && s.CapturedAtUTC.Before(cutoffUTC) {
			delete(r.samples, id)
			deleted++
		}
	}
	for k, p := range r.presences {
		if p.CompanyID == companyID && p.LastHeartbeatUTC != nil && p.LastHeartbeatUTC.Before(cutoffUTC) {
			p.Latitude = nil
			p.Longitude = nil
			r.presences[k] = p
		}
	}
	return deleted, nil
}
