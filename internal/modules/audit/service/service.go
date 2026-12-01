package service

import (
	"context"

	"smart-attendance/internal/modules/audit/domain"
	"smart-attendance/internal/modules/audit/repository"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/query"
	"smart-attendance/internal/platform/tenant"
)

type Service struct {
	repo repository.AuditRepository
}

func NewService(repo repository.AuditRepository) *Service {
	return &Service{repo: repo}
}

func (s *Service) HandleEvent(ctx context.Context, ev events.DomainEvent) error {
	if ev.CompanyID == "" {
		return nil
	}
	scoped := tenant.WithCompanyID(ctx, ev.CompanyID)
	return s.repo.Append(scoped, domain.AuditEntry{
		ID:            id.MustNewV7(),
		CompanyID:     ev.CompanyID,
		ActorUserID:   ev.ActorUserID,
		ActorRole:     ev.ActorRole,
		Action:        ev.Name,
		TargetType:    ev.TargetType,
		TargetID:      ev.TargetID,
		Summary:       ev.Summary,
		Before:        ev.Before,
		After:         ev.After,
		Reason:        ev.Reason,
		OccurredAtUTC: ev.OccurredAtUTC,
	})
}

func (s *Service) Query(ctx context.Context, opts query.Options) (query.PageResult[domain.AuditEntry], error) {
	return s.repo.Query(ctx, opts)
}
