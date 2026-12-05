package service

import (
	"context"
	"time"

	"smart-attendance/internal/modules/geofence/domain"
	gfEvents "smart-attendance/internal/modules/geofence/events"
	"smart-attendance/internal/modules/geofence/repository"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type Service struct {
	repo        repository.GeofenceRepository
	mapProvider domain.MapProvider
	uow         uow.UnitOfWork
	bus         events.Bus
	nowFn       func() time.Time
}

func NewService(repo repository.GeofenceRepository, unit uow.UnitOfWork, bus events.Bus) *Service {
	return &Service{
		repo:        repo,
		mapProvider: domain.OpenStreetMapProvider{},
		uow:         unit,
		bus:         bus,
		nowFn:       func() time.Time { return time.Now().UTC() },
	}
}

func (s *Service) MapProviderConfig() map[string]any {
	return map[string]any{
		"id":              s.mapProvider.ID(),
		"tileUrlTemplate": s.mapProvider.TileURLTemplate(),
		"attribution":     s.mapProvider.Attribution(),
		"maxZoom":         s.mapProvider.MaxZoom(),
	}
}

func (s *Service) CreateZone(ctx context.Context, in domain.GeofenceZone) (domain.GeofenceZone, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.GeofenceZone{}, err
	}
	now := s.nowFn()
	if in.Shape == "" {
		if len(in.Polygon) >= 3 {
			in.Shape = domain.ShapePolygon
		} else {
			in.Shape = domain.ShapeCircle
		}
	}
	if in.OutsidePolicy == "" {
		in.OutsidePolicy = domain.OutsideRequireReasonAndApproval
	}
	if in.MaxAccuracyMeters <= 0 {
		in.MaxAccuracyMeters = 150
	}
	if err := in.Validate(now); err != nil {
		return domain.GeofenceZone{}, err
	}
	in.ID = id.MustNewV7()
	in.CompanyID = cid
	in.CreatedAtUTC = now
	if err := s.repo.CreateZone(ctx, in); err != nil {
		return domain.GeofenceZone{}, err
	}
	actor, _ := security.PrincipalFromContext(ctx)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          gfEvents.EventZoneCreated,
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "geofence_zone",
		TargetID:      in.ID,
		Summary:       "Created geofence zone " + in.Name,
		OccurredAtUTC: now,
	})
	return in, nil
}

func (s *Service) ListZones(ctx context.Context, workSiteID string) ([]domain.GeofenceZone, error) {
	zones, err := s.repo.ListZones(ctx, workSiteID)
	if err != nil {
		return nil, err
	}
	var allowedProjects map[string]bool
	if actor, ok := security.PrincipalFromContext(ctx); ok {
		allowedProjects = security.AllowedProjectMap(actor)
	}
	now := s.nowFn()
	active := make([]domain.GeofenceZone, 0, len(zones))
	for _, z := range zones {
		if z.IsTemporary && z.ExpiresAtUTC != nil && z.ExpiresAtUTC.Before(now) {
			continue
		}
		if len(allowedProjects) > 0 && !allowedProjects[z.WorkSiteID] {
			continue
		}
		active = append(active, z)
	}
	return active, nil
}

func (s *Service) AssignZone(ctx context.Context, in domain.ZoneAssignment) (domain.ZoneAssignment, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.ZoneAssignment{}, err
	}
	if _, err := s.repo.GetZoneByID(ctx, in.ZoneID); err != nil {
		return domain.ZoneAssignment{}, err
	}
	in.ID = id.MustNewV7()
	in.CompanyID = cid
	in.CreatedAtUTC = s.nowFn()
	if err := s.repo.AssignZone(ctx, in); err != nil {
		return domain.ZoneAssignment{}, err
	}
	actor, _ := security.PrincipalFromContext(ctx)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          gfEvents.EventZoneAssigned,
		CompanyID:     cid,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "geofence_assignment",
		TargetID:      in.ID,
		Summary:       "Assigned geofence zone to " + in.TargetType + ":" + in.TargetID,
		OccurredAtUTC: in.CreatedAtUTC,
	})
	return in, nil
}

func (s *Service) ListAssignments(ctx context.Context) ([]domain.ZoneAssignment, error) {
	return s.repo.ListAssignments(ctx)
}

// ResolveZoneForPunch finds the highest-priority active zone matching employee > department > site, or explicit zoneID.
func (s *Service) ResolveZoneForPunch(ctx context.Context, zoneID, employeeID, workSiteID string) (domain.GeofenceZone, bool, error) {
	if zoneID != "" {
		z, err := s.repo.GetZoneByID(ctx, zoneID)
		return z, err == nil, err
	}
	zones, err := s.ListZones(ctx, "")
	if err != nil || len(zones) == 0 {
		return domain.GeofenceZone{}, false, err
	}
	zoneMap := make(map[string]domain.GeofenceZone, len(zones))
	for _, z := range zones {
		zoneMap[z.ID] = z
	}
	assignments, _ := s.repo.ListAssignments(ctx)
	for _, priority := range []struct{ typ, id string }{
		{"employee", employeeID},
		{"site", workSiteID},
	} {
		if priority.id == "" {
			continue
		}
		for _, a := range assignments {
			if a.TargetType == priority.typ && a.TargetID == priority.id {
				if z, ok := zoneMap[a.ZoneID]; ok {
					return z, true, nil
				}
			}
		}
	}
	for _, z := range zones {
		if z.WorkSiteID == workSiteID {
			return z, true, nil
		}
	}
	return domain.GeofenceZone{}, false, nil
}

func (s *Service) EvaluateCheck(ctx context.Context, zoneID, employeeID, workSiteID string, in domain.GeofenceCheckInput) (domain.GeofenceEvaluation, error) {
	z, ok, err := s.ResolveZoneForPunch(ctx, zoneID, employeeID, workSiteID)
	if err != nil {
		return domain.GeofenceEvaluation{}, err
	}
	if !ok {
		return domain.GeofenceEvaluation{}, domain.ErrZoneNotFound
	}
	if in.ServerTimeUTC.IsZero() {
		in.ServerTimeUTC = s.nowFn()
	}
	eval := domain.EvaluateGeofenceCheck(z, in)
	if !eval.Inside || len(eval.RiskFlags) > 0 {
		actor, _ := security.PrincipalFromContext(ctx)
		_ = s.bus.Publish(ctx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          gfEvents.EventFraudFlagRaised,
			CompanyID:     z.CompanyID,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "geofence_zone",
			TargetID:      z.ID,
			Summary:       "Geofence check raised risk flags",
			After:         map[string]any{"inside": eval.Inside, "distanceMeters": eval.DistanceMeters, "riskFlags": eval.RiskFlags},
			OccurredAtUTC: in.ServerTimeUTC,
		})
	}
	return eval, nil
}
