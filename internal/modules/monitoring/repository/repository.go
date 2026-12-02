package repository

import (
	"context"
	"time"

	"smart-attendance/internal/modules/monitoring/domain"
)

type MonitoringRepository interface {
	UpsertPresence(ctx context.Context, p domain.EmployeePresence) error
	ListPresences(ctx context.Context) ([]domain.EmployeePresence, error)
	SaveHeartbeat(ctx context.Context, sample domain.LocationSample) error
	PurgeLocationsBefore(ctx context.Context, companyID string, cutoffUTC time.Time) (int, error)
}
