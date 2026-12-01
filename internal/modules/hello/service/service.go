package service

import (
	"context"
	"strings"
	"time"

	"smart-attendance/internal/modules/hello/domain"
	helloEvents "smart-attendance/internal/modules/hello/events"
	"smart-attendance/internal/modules/hello/repository"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type Service struct {
	repo repository.HelloRepository
	uow  uow.UnitOfWork
	bus  events.Bus
}

func NewService(repo repository.HelloRepository, unit uow.UnitOfWork, bus events.Bus) *Service {
	return &Service{repo: repo, uow: unit, bus: bus}
}

func (s *Service) Ping(ctx context.Context, message string) (domain.Greeting, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.Greeting{}, err
	}
	actor, _ := security.PrincipalFromContext(ctx)
	msg := strings.TrimSpace(message)
	if msg == "" {
		msg = "Hello from Smart Attendance"
	}
	g := domain.Greeting{
		ID:           id.MustNewV7(),
		CompanyID:    cid,
		Message:      msg,
		CreatedBy:    actor.FullName,
		CreatedAtUTC: time.Now().UTC(),
	}
	err = s.uow.Do(ctx, func(txCtx context.Context) error {
		if err := s.repo.Create(txCtx, g); err != nil {
			return err
		}
		return s.bus.Publish(txCtx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          helloEvents.EventHelloPinged,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "hello",
			TargetID:      g.ID,
			Summary:       "Hello module ping recorded",
			OccurredAtUTC: g.CreatedAtUTC,
		})
	})
	return g, err
}

func (s *Service) List(ctx context.Context) ([]domain.Greeting, error) {
	return s.repo.List(ctx)
}
