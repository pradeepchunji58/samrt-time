package service

import (
	"context"
	"slices"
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
	UserID               string
	EmployeeCode         string
	FullName             string
	FullNameAR           string
	Email                string
	JobTitle             string
	PhotoFileID          string
	OriginalPhotoFileID  string
	ProcessedPhotoFileID string
	PhotoStatus          string
	Role                 security.Role
	AssignedProjectIDs   []string
	Department           string
	WorkSiteID           string
	ManagerID            string
	JoiningDate          string
	ShiftID              string
	GeofenceZoneID       string
	NationalID           string
	Mobile               string
	ConsentAccepted      bool
	ConsentVersion       string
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
	assigned := cleanProjectIDs(in.AssignedProjectIDs, in.WorkSiteID, in.Role)
	emp := domain.Employee{
		ID:                   id.MustNewV7(),
		CompanyID:            cid,
		UserID:               in.UserID,
		EmployeeCode:         strings.TrimSpace(in.EmployeeCode),
		FullName:             strings.TrimSpace(in.FullName),
		FullNameAR:           strings.TrimSpace(in.FullNameAR),
		Email:                strings.ToLower(strings.TrimSpace(in.Email)),
		JobTitle:             strings.TrimSpace(in.JobTitle),
		PhotoFileID:          strings.TrimSpace(in.PhotoFileID),
		OriginalPhotoFileID:  strings.TrimSpace(in.OriginalPhotoFileID),
		ProcessedPhotoFileID: strings.TrimSpace(in.ProcessedPhotoFileID),
		PhotoStatus:          strings.TrimSpace(in.PhotoStatus),
		Role:                 in.Role,
		AssignedProjectIDs:   assigned,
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

func cleanProjectIDs(ids []string, workSiteID string, role security.Role) []string {
	out := make([]string, 0, len(ids)+1)
	for _, id := range ids {
		trimmed := strings.TrimSpace(id)
		if trimmed != "" && !slices.Contains(out, trimmed) {
			out = append(out, trimmed)
		}
	}
	if len(out) == 0 && strings.TrimSpace(workSiteID) != "" && security.IsProjectScopedRole(role) {
		out = append(out, strings.TrimSpace(workSiteID))
	}
	return out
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
	allowedProjects := security.AllowedProjectMap(actor)
	out := make([]domain.EmployeeDTO, 0, len(rows))
	for _, r := range rows {
		if hasActor && actor.Role == security.RoleEmployee && r.UserID != actor.UserID {
			continue
		}
		if hasActor && security.IsProjectScopedRole(actor.Role) {
			if len(allowedProjects) > 0 {
				if r.UserID != actor.UserID && !allowedProjects[r.WorkSiteID] {
					continue
				}
			} else if r.UserID != actor.UserID && r.ManagerID != actor.UserID {
				continue
			}
		}
		out = append(out, r.ToDTO())
	}
	return out, nil
}

// VisibleTeamUserIDs returns the user IDs visible to the given principal (project-scoped for ProjectAdmin/ProjectManager/Manager).
func (s *Service) VisibleTeamUserIDs(ctx context.Context, actor security.Principal) (map[string]bool, error) {
	if actor.Role == security.RoleEmployee {
		return map[string]bool{actor.UserID: true}, nil
	}
	if !security.IsProjectScopedRole(actor.Role) {
		return nil, nil // nil means unrestricted within company
	}
	rows, err := s.repo.List(ctx, "", "")
	if err != nil {
		return nil, err
	}
	allowedProjects := security.AllowedProjectMap(actor)
	visible := map[string]bool{actor.UserID: true}
	for _, r := range rows {
		if len(allowedProjects) > 0 {
			if allowedProjects[r.WorkSiteID] {
				visible[r.UserID] = true
			}
		} else if r.ManagerID == actor.UserID {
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

type UpdateProfileInput struct {
	FullName                  string
	FullNameAR                string
	Mobile                    string
	Department                string
	JobTitle                  string
	PhotoFileID               string
	OriginalPhotoFileID       string
	ProcessedPhotoFileID      string
	PhotoStatus               string
	PhotoConsentAcceptedAtUTC *time.Time
	PhotoConsentVersion       string
	AssignedProjectIDs        []string
	HasAssignedProjects       bool
}

func (s *Service) UpdateProfile(ctx context.Context, userID string, in UpdateProfileInput) (domain.EmployeeDTO, error) {
	e, err := s.repo.FindByUserID(ctx, userID)
	if err != nil {
		return domain.EmployeeDTO{}, err
	}
	if strings.TrimSpace(in.FullName) != "" {
		e.FullName = strings.TrimSpace(in.FullName)
	}
	if strings.TrimSpace(in.FullNameAR) != "" {
		e.FullNameAR = strings.TrimSpace(in.FullNameAR)
	}
	if strings.TrimSpace(in.Department) != "" {
		e.Department = strings.TrimSpace(in.Department)
	}
	if strings.TrimSpace(in.JobTitle) != "" {
		e.JobTitle = strings.TrimSpace(in.JobTitle)
	}
	if strings.TrimSpace(in.PhotoFileID) != "" {
		e.PhotoFileID = strings.TrimSpace(in.PhotoFileID)
	}
	if strings.TrimSpace(in.OriginalPhotoFileID) != "" {
		e.OriginalPhotoFileID = strings.TrimSpace(in.OriginalPhotoFileID)
	}
	if strings.TrimSpace(in.ProcessedPhotoFileID) != "" {
		e.ProcessedPhotoFileID = strings.TrimSpace(in.ProcessedPhotoFileID)
		e.PhotoFileID = e.ProcessedPhotoFileID
	}
	if strings.TrimSpace(in.PhotoStatus) != "" {
		e.PhotoStatus = strings.TrimSpace(in.PhotoStatus)
	}
	if in.PhotoConsentAcceptedAtUTC != nil {
		e.PhotoConsentAcceptedAtUTC = in.PhotoConsentAcceptedAtUTC
	}
	if strings.TrimSpace(in.PhotoConsentVersion) != "" {
		e.PhotoConsentVersion = strings.TrimSpace(in.PhotoConsentVersion)
	}
	if in.HasAssignedProjects {
		e.AssignedProjectIDs = append([]string(nil), in.AssignedProjectIDs...)
	}
	if strings.TrimSpace(in.Mobile) != "" {
		mobEnc, err := s.cipher.Encrypt(in.Mobile)
		if err != nil {
			return domain.EmployeeDTO{}, err
		}
		e.MobileEncrypted = mobEnc
		e.MobileHash = s.cipher.SearchHash(in.Mobile)
		e.MobileMasked = crypto.MaskTail(in.Mobile, 4)
	}
	if err := s.repo.UpdateProfile(ctx, e); err != nil {
		return domain.EmployeeDTO{}, err
	}
	return e.ToDTO(), nil
}
