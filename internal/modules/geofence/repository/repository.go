package repository

import (
	"context"

	"smart-attendance/internal/modules/geofence/domain"
)

type GeofenceRepository interface {
	CreateZone(ctx context.Context, z domain.GeofenceZone) error
	GetZoneByID(ctx context.Context, id string) (domain.GeofenceZone, error)
	ListZones(ctx context.Context, workSiteID string) ([]domain.GeofenceZone, error)
	AssignZone(ctx context.Context, a domain.ZoneAssignment) error
	ListAssignments(ctx context.Context) ([]domain.ZoneAssignment, error)
}
