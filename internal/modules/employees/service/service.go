package service

import (
	"context"
	"strings"
	"time"

	"smart-attendance/internal/modules/employees/domain"
	empEvents "smart-attendance/internal/modules/employees/events"
	"smart-attendance/internal/modules/employees/repository"
	"smart-attendance/internal/platform/crypto"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type Service struct {
	repo            repository.EmployeeRepository
	cipher          *crypto.FieldCipher
	uow             uow.UnitOfWork
	bus             events.Bus
	retentionDaysFn func(ctx context.Context, companyID string) (int, error)
}

func NewService(
	repo repository.EmployeeRepository,
	cipher *crypto.FieldCipher,
	unit uow.UnitOfWork,
	bus events.Bus,
	retentionDaysFn func(ctx context.Context, companyID string) (int, error),
) *Service {
	return &Service{
		repo:            repo,
		cipher:          cipher,
		uow:             unit,
		bus:             bus,
		retentionDaysFn: retentionDaysFn,
	}
}

type CreateInput struct {
	UserID          string
	EmployeeCode    string
	FullName        string
	FullNameAR      string
	Email           string
	Role            security.Role
	Department      string
	WorkSiteID      string
	ManagerID       string
	JoiningDate     string
	ShiftID         string
	GeofenceZoneID  string
	NationalID      string
	Mobile          string
	ConsentAccepted bool
	ConsentVersion  string
}

func (s *Service) Create(ctx context.Context, in CreateInput) (domain.EmployeeDTO, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.EmployeeDTO{}, err
	}
	if !in.ConsentAccepted || strings.TrimSpace(in.FullName) == "" || strings.TrimSpace(in.NationalID) == "" || strings.TrimSpace(in.Mobile) == "" {
		return domain.EmployeeDTO{}, domain.ErrInvalidEmployee
	}
	nidEnc, err := s.cipher.Encrypt(in.NationalID)
	if err != nil {
		return domain.EmployeeDTO{}, err
	}
	mobEnc, err := s.cipher.Encrypt(in.Mobile)
	if err != nil {
		return domain.EmployeeDTO{}, err
	}
	retDays := 365
	if s.retentionDaysFn != nil {
		if days, err := s.retentionDaysFn(ctx, cid); err == nil && days >= 30 {
			retDays = days
		}
	}
	now := time.Now().UTC()
	version := strings.TrimSpace(in.ConsentVersion)
	if version == "" {
		version = "v1.0"
	}
	emp := domain.Employee{
		ID:                   id.MustNewV7(),
		CompanyID:            cid,
		UserID:               in.UserID,
		EmployeeCode:         strings.TrimSpace(in.EmployeeCode),
		FullName:             strings.TrimSpace(in.FullName),
		FullNameAR:           strings.TrimSpace(in.FullNameAR),
		Email:                strings.ToLower(strings.TrimSpace(in.Email)),
		Role:                 in.Role,
		Department:           strings.TrimSpace(in.Department),
		WorkSiteID:           in.WorkSiteID,
		ManagerID:            in.ManagerID,
		JoiningDate:          in.JoiningDate,
		ShiftID:              in.ShiftID,
		GeofenceZoneID:       in.GeofenceZoneID,
		NationalIDEncrypted:  nidEnc,
		NationalIDHash:       s.cipher.SearchHash(in.NationalID),
		NationalIDMasked:     crypto.MaskTail(in.NationalID, 4),
		MobileEncrypted:      mobEnc,
		MobileHash:           s.cipher.SearchHash(in.Mobile),
		MobileMasked:         crypto.MaskTail(in.Mobile, 4),
		ConsentRecordedAtUTC: now,
		ConsentVersion:       version,
		RetentionUntilUTC:    now.AddDate(0, 0, retDays),
		Active:               true,
		CreatedAtUTC:         now,
	}
	err = s.uow.Do(ctx, func(txCtx context.Context) error {
		if err := s.repo.Create(txCtx, emp); err != nil {
			return err
		}
		actor, _ := security.PrincipalFromContext(txCtx)
		return s.bus.Publish(txCtx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          empEvents.EventEmployeeCreated,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "employee",
			TargetID:      emp.ID,
			Summary:       "Onboarded employee with encrypted PII and recorded consent",
			OccurredAtUTC: now,
		})
	})
	return emp.ToDTO(), err
}

func (s *Service) List(ctx context.Context, query string) ([]domain.EmployeeDTO, error) {
	searchHash := ""
	if strings.TrimSpace(query) != "" {
		searchHash = s.cipher.SearchHash(query)
	}
	rows, err := s.repo.List(ctx, searchHash, query)
	if err != nil {
		return nil, err
	}
	actor, hasActor := security.PrincipalFromContext(ctx)
	out := make([]domain.EmployeeDTO, 0, len(rows))
	for _, r := range rows {
		if hasActor && actor.Role == security.RoleManager {
			if r.UserID != actor.UserID && r.ManagerID != actor.UserID {
				continue
			}
		}
		out = append(out, r.ToDTO())
	}
	return out, nil
}

// VisibleTeamUserIDs returns the user IDs visible to the given principal (Manager sees self + direct reports).
func (s *Service) VisibleTeamUserIDs(ctx context.Context, actor security.Principal) (map[string]bool, error) {
	if actor.Role == security.RoleEmployee {
		return map[string]bool{actor.UserID: true}, nil
	}
	if actor.Role != security.RoleManager {
		return nil, nil // nil means unrestricted within company
	}
	rows, err := s.repo.List(ctx, "", "")
	if err != nil {
		return nil, err
	}
	visible := map[string]bool{actor.UserID: true}
	for _, r := range rows {
		if r.ManagerID == actor.UserID {
			visible[r.UserID] = true
		}
	}
	return visible, nil
}

func (s *Service) FindByUserID(ctx context.Context, userID string) (domain.EmployeeDTO, error) {
	e, err := s.repo.FindByUserID(ctx, userID)
	if err != nil {
		return domain.EmployeeDTO{}, err
	}
	return e.ToDTO(), nil
}
