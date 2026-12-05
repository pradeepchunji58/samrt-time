package service

import (
	"context"
	"strings"
	"time"

	"smart-attendance/internal/modules/worksites/domain"
	wsEvents "smart-attendance/internal/modules/worksites/events"
	"smart-attendance/internal/modules/worksites/repository"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/timezone"
	"smart-attendance/internal/platform/uow"
)

type Service struct {
	repo repository.WorkSiteRepository
	uow  uow.UnitOfWork
	bus  events.Bus
}

func NewService(repo repository.WorkSiteRepository, unit uow.UnitOfWork, bus events.Bus) *Service {
	return &Service{repo: repo, uow: unit, bus: bus}
}

type CreateInput struct {
	Name                string
	SiteType            domain.SiteType
	Timezone            string
	Latitude            float64
	Longitude           float64
	RadiusMeters        int
	VerificationMode    domain.VerificationMode
	WebPunchPolicy      domain.WebPunchPolicy
	AllowedNetworkCIDRs []string
	ShiftStartLocal     string
	ShiftEndLocal       string
}

func (s *Service) Create(ctx context.Context, in CreateInput) (domain.WorkSite, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.WorkSite{}, err
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return domain.WorkSite{}, domain.ErrInvalidWorkSite
	}
	tz := strings.TrimSpace(in.Timezone)
	if tz == "" {
		tz = timezone.DefaultTimezone
	}
	if _, err := timezone.ValidateIANA(tz); err != nil {
		return domain.WorkSite{}, domain.ErrInvalidWorkSite
	}
	radius := in.RadiusMeters
	if radius <= 0 {
		radius = 250
	}
	startLocal := strings.TrimSpace(in.ShiftStartLocal)
	if startLocal == "" {
		startLocal = "08:30"
	}
	endLocal := strings.TrimSpace(in.ShiftEndLocal)
	if endLocal == "" {
		endLocal = "17:00"
	}
	webPolicy := in.WebPunchPolicy
	if webPolicy != domain.WebPunchAllow && webPolicy != domain.WebPunchAllowNetworkOnly && webPolicy != domain.WebPunchRequireMobileApp {
		webPolicy = domain.WebPunchAllow
	}
	ws := domain.WorkSite{
		ID:                  id.MustNewV7(),
		CompanyID:           cid,
		Name:                name,
		SiteType:            in.SiteType,
		Timezone:            tz,
		Latitude:            in.Latitude,
		Longitude:           in.Longitude,
		RadiusMeters:        radius,
		VerificationMode:    in.VerificationMode,
		WebPunchPolicy:      webPolicy,
		AllowedNetworkCIDRs: append([]string(nil), in.AllowedNetworkCIDRs...),
		ShiftStartLocal:     startLocal,
		ShiftEndLocal:       endLocal,
		Active:              true,
		CreatedAtUTC:        time.Now().UTC(),
	}
	err = s.uow.Do(ctx, func(txCtx context.Context) error {
		if err := s.repo.Create(txCtx, ws); err != nil {
			return err
		}
		actor, _ := security.PrincipalFromContext(txCtx)
		return s.bus.Publish(txCtx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          wsEvents.EventWorkSiteCreated,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "worksite",
			TargetID:      ws.ID,
			Summary:       "Created work site " + ws.Name,
			OccurredAtUTC: ws.CreatedAtUTC,
		})
	})
	return ws, err
}

func (s *Service) GetByID(ctx context.Context, id string) (domain.WorkSite, error) {
	ws, err := s.repo.GetByID(ctx, id)
	if err != nil {
		return domain.WorkSite{}, err
	}
	if actor, ok := security.PrincipalFromContext(ctx); ok {
		if allowed := security.AllowedProjectMap(actor); allowed != nil && !allowed[ws.ID] {
			return domain.WorkSite{}, domain.ErrWorkSiteNotFound
		}
	}
	return ws, nil
}

func (s *Service) List(ctx context.Context) ([]domain.WorkSite, error) {
	items, err := s.repo.List(ctx)
	if err != nil {
		return nil, err
	}
	if actor, ok := security.PrincipalFromContext(ctx); ok {
		if allowed := security.AllowedProjectMap(actor); allowed != nil {
			filtered := make([]domain.WorkSite, 0, len(items))
			for _, it := range items {
				if allowed[it.ID] {
					filtered = append(filtered, it)
				}
			}
			return filtered, nil
		}
	}
	return items, nil
}

func (s *Service) UpsertByName(ctx context.Context, in CreateInput) (domain.WorkSite, error) {
	sites, err := s.repo.List(ctx)
	if err != nil {
		return domain.WorkSite{}, err
	}
	target := strings.ToLower(strings.TrimSpace(in.Name))
	for _, existing := range sites {
		if strings.ToLower(strings.TrimSpace(existing.Name)) == target {
			return existing, nil
		}
	}
	return s.Create(ctx, in)
}
