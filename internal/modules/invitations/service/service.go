package service

import (
	"context"
	"encoding/csv"
	"errors"
	"io"
	"strings"
	"time"

	authSvc "smart-attendance/internal/modules/auth/service"
	compDomain "smart-attendance/internal/modules/companies/domain"
	empSvc "smart-attendance/internal/modules/employees/service"
	"smart-attendance/internal/modules/invitations/domain"
	invEvents "smart-attendance/internal/modules/invitations/events"
	"smart-attendance/internal/modules/invitations/repository"
	"smart-attendance/internal/modules/invitations/storage"
	"smart-attendance/internal/platform/crypto"
	"smart-attendance/internal/platform/events"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

const MaxActivationAttempts = 5

type CompanyReader interface {
	GetCompanyOnboardingInfo(ctx context.Context, companyID string) (compDomain.OnboardingConfig, error)
}

type Service struct {
	repo         repository.InvitationRepository
	files        storage.FileStorage
	cipher       *crypto.FieldCipher
	hashKey      []byte
	uow          uow.UnitOfWork
	bus          events.Bus
	auth         *authSvc.Service
	employees    *empSvc.Service
	companyCfgFn func(ctx context.Context, companyID string) (compDomain.OnboardingConfig, error)
	nowFn        func() time.Time
}

func NewService(
	repo repository.InvitationRepository,
	files storage.FileStorage,
	cipher *crypto.FieldCipher,
	hashKey []byte,
	unit uow.UnitOfWork,
	bus events.Bus,
	auth *authSvc.Service,
	employees *empSvc.Service,
	companyCfgFn func(ctx context.Context, companyID string) (compDomain.OnboardingConfig, error),
) *Service {
	return &Service{
		repo:         repo,
		files:        files,
		cipher:       cipher,
		hashKey:      hashKey,
		uow:          unit,
		bus:          bus,
		auth:         auth,
		employees:    employees,
		companyCfgFn: companyCfgFn,
		nowFn:        func() time.Time { return time.Now().UTC() },
	}
}

func (s *Service) SetNowFunc(fn func() time.Time) {
	if fn != nil {
		s.nowFn = fn
	}
}

type CreateInvitationInput struct {
	Email          string                `json:"email"`
	Mobile         string                `json:"mobile"`
	NationalIDType domain.NationalIDType `json:"nationalIdType"`
	NationalID     string                `json:"nationalId"`
	FullName       string                `json:"fullName"`
	Department     string                `json:"department"`
	WorkSiteID     string                `json:"workSiteId"`
	ManagerID      string                `json:"managerId"`
	JoiningDate    string                `json:"joiningDate"`
	TTLHours       int                   `json:"ttlHours"`
}

func (s *Service) CreateInvitation(ctx context.Context, in CreateInvitationInput) (domain.Invitation, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.Invitation{}, err
	}
	emailNorm, err := domain.NormalizeEmail(in.Email)
	if err != nil {
		return domain.Invitation{}, err
	}
	mobileE164, err := domain.NormalizeMobileE164(in.Mobile)
	if err != nil {
		return domain.Invitation{}, err
	}
	nidNorm, err := domain.NormalizeAndValidateNationalID(in.NationalIDType, in.NationalID)
	if err != nil {
		return domain.Invitation{}, err
	}
	nidEnc, err := s.cipher.Encrypt(nidNorm)
	if err != nil {
		return domain.Invitation{}, err
	}
	compHash := domain.ComputeCompositeKeyHash(s.hashKey, cid, emailNorm, mobileE164, nidNorm)
	if _, err := s.repo.FindByCompositeHash(ctx, cid, compHash); err == nil {
		return domain.Invitation{}, domain.ErrDuplicateInvitation
	}
	ttl := in.TTLHours
	if ttl <= 0 {
		ttl = 72
	}
	now := s.nowFn()
	actor, _ := security.PrincipalFromContext(ctx)
	inv := domain.Invitation{
		ID:                  id.MustNewV7(),
		CompanyID:           cid,
		EmailNormalized:     emailNorm,
		MobileE164:          mobileE164,
		NationalIDType:      in.NationalIDType,
		NationalIDEncrypted: nidEnc,
		NationalIDMasked:    crypto.MaskTail(nidNorm, 4),
		CompositeKeyHash:    compHash,
		FullName:            strings.TrimSpace(in.FullName),
		Department:          strings.TrimSpace(in.Department),
		WorkSiteID:          strings.TrimSpace(in.WorkSiteID),
		ManagerID:           strings.TrimSpace(in.ManagerID),
		JoiningDate:         strings.TrimSpace(in.JoiningDate),
		Status:              domain.StatusInvited,
		ExpiresAtUTC:        now.Add(time.Duration(ttl) * time.Hour),
		CreatedBy:           actor.UserID,
		CreatedAtUTC:        now,
		UpdatedAtUTC:        now,
	}
	err = s.uow.Do(ctx, func(txCtx context.Context) error {
		if err := s.repo.CreateInvitation(txCtx, inv); err != nil {
			return err
		}
		return s.bus.Publish(txCtx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          invEvents.EventInvitationCreated,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "invitation",
			TargetID:      inv.ID,
			Summary:       "Invited " + inv.EmailNormalized + " (" + inv.NationalIDMasked + ")",
			OccurredAtUTC: now,
		})
	})
	return inv, err
}

func (s *Service) ImportCSV(ctx context.Context, rawCSV string) ([]domain.ImportRowResult, error) {
	reader := csv.NewReader(strings.NewReader(rawCSV))
	headers, err := reader.Read()
	if err != nil {
		return nil, errors.New("CSV header row is required")
	}
	colIdx := make(map[string]int, len(headers))
	for i, h := range headers {
		colIdx[strings.ToLower(strings.TrimSpace(h))] = i
	}
	col := func(row []string, keys ...string) string {
		for _, k := range keys {
			if idx, ok := colIdx[k]; ok && idx < len(row) {
				return strings.TrimSpace(row[idx])
			}
		}
		return ""
	}
	var results []domain.ImportRowResult
	rowNum := 1
	for {
		row, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		rowNum++
		if err != nil {
			results = append(results, domain.ImportRowResult{RowNumber: rowNum, Status: "error", Error: err.Error()})
			continue
		}
		idTypeRaw := col(row, "nationalidtype", "national_id_type", "idtype", "id_type")
		idType := domain.NationalIDType(idTypeRaw)
		switch strings.ToLower(idTypeRaw) {
		case "iqama", "resident":
			idType = domain.IDTypeIqama
		case "saudinationalid", "saudi_national_id", "saudiid", "nationalid":
			idType = domain.IDTypeSaudiNationalID
		case "passport":
			idType = domain.IDTypePassport
		}
		email := col(row, "email")
		mobile := col(row, "mobile", "phone")
		inv, cerr := s.CreateInvitation(ctx, CreateInvitationInput{
			Email:          email,
			Mobile:         mobile,
			NationalIDType: idType,
			NationalID:     col(row, "nationalid", "national_id", "idnumber", "id_number"),
			FullName:       col(row, "fullname", "full_name", "name"),
			Department:     col(row, "department", "dept"),
			WorkSiteID:     col(row, "worksiteid", "work_site_id", "site"),
			ManagerID:      col(row, "managerid", "manager_id", "manager"),
			JoiningDate:    col(row, "joiningdate", "joining_date"),
		})
		if cerr != nil {
			results = append(results, domain.ImportRowResult{RowNumber: rowNum, Email: email, Mobile: mobile, Status: "error", Error: cerr.Error()})
			continue
		}
		results = append(results, domain.ImportRowResult{RowNumber: rowNum, Email: inv.EmailNormalized, Mobile: inv.MobileE164, Status: "imported", ID: inv.ID})
	}
	return results, nil
}

func (s *Service) ListInvitations(ctx context.Context, statusFilter string) ([]domain.Invitation, error) {
	items, err := s.repo.ListInvitations(ctx, statusFilter)
	if err != nil {
		return nil, err
	}
	now := s.nowFn()
	for i := range items {
		if items[i].Status == domain.StatusInvited && now.After(items[i].ExpiresAtUTC) {
			items[i].Status = domain.StatusExpired
		}
	}
	return items, nil
}

type ActivationTicketView struct {
	InvitationID   string    `json:"invitationId"`
	ActivationCode string    `json:"activationCode"`
	ActivationPath string    `json:"activationPath"`
	ExpiresAtUTC   time.Time `json:"expiresAtUtc"`
}

func (s *Service) IssueActivation(ctx context.Context, invitationID string, ttlHours int) (ActivationTicketView, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return ActivationTicketView{}, err
	}
	inv, err := s.repo.GetInvitationByID(ctx, invitationID)
	if err != nil {
		return ActivationTicketView{}, err
	}
	if inv.Status == domain.StatusRevoked || inv.Status == domain.StatusApproved || inv.Status == domain.StatusRejected {
		return ActivationTicketView{}, domain.ErrInvalidTransition
	}
	now := s.nowFn()
	if prev, err := s.repo.GetLatestActivationForInvitation(ctx, inv.ID); err == nil && prev.UsedAtUTC == nil && prev.InvalidatedUTC == nil {
		prev.InvalidatedUTC = &now
		_ = s.repo.UpdateActivationTicket(ctx, prev)
	}
	if ttlHours <= 0 {
		ttlHours = 48
	}
	rawCode, err := crypto.RandomTokenHex(8)
	if err != nil {
		return ActivationTicketView{}, err
	}
	codeUpper := strings.ToUpper(rawCode[:12])
	ticket := domain.ActivationTicket{
		ID:           id.MustNewV7(),
		CompanyID:    cid,
		InvitationID: inv.ID,
		CodeHash:     crypto.SHA256Hex(codeUpper),
		CodeLast4:    codeUpper[len(codeUpper)-4:],
		MaxAttempts:  MaxActivationAttempts,
		ExpiresAtUTC: now.Add(time.Duration(ttlHours) * time.Hour),
		CreatedAtUTC: now,
	}
	inv.Status = domain.StatusInvited
	inv.ExpiresAtUTC = ticket.ExpiresAtUTC
	inv.ResentCount++
	inv.UpdatedAtUTC = now
	actor, _ := security.PrincipalFromContext(ctx)
	err = s.uow.Do(ctx, func(txCtx context.Context) error {
		if err := s.repo.CreateActivationTicket(txCtx, ticket); err != nil {
			return err
		}
		if err := s.repo.UpdateInvitation(txCtx, inv); err != nil {
			return err
		}
		return s.bus.Publish(txCtx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          invEvents.EventActivationIssued,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "invitation",
			TargetID:      inv.ID,
			Summary:       "Issued single-use activation code for " + inv.EmailNormalized,
			OccurredAtUTC: now,
		})
	})
	if err != nil {
		return ActivationTicketView{}, err
	}
	return ActivationTicketView{
		InvitationID:   inv.ID,
		ActivationCode: codeUpper,
		ActivationPath: "/activate?code=" + codeUpper,
		ExpiresAtUTC:   ticket.ExpiresAtUTC,
	}, nil
}

func (s *Service) RevokeInvitation(ctx context.Context, invitationID string) (domain.Invitation, error) {
	inv, err := s.repo.GetInvitationByID(ctx, invitationID)
	if err != nil {
		return domain.Invitation{}, err
	}
	inv.Status = domain.StatusRevoked
	inv.UpdatedAtUTC = s.nowFn()
	if err := s.repo.UpdateInvitation(ctx, inv); err != nil {
		return domain.Invitation{}, err
	}
	actor, _ := security.PrincipalFromContext(ctx)
	_ = s.bus.Publish(ctx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          invEvents.EventInvitationRevoked,
		CompanyID:     inv.CompanyID,
		ActorUserID:   actor.UserID,
		ActorRole:     string(actor.Role),
		TargetType:    "invitation",
		TargetID:      inv.ID,
		Summary:       "Revoked invitation for " + inv.EmailNormalized,
		OccurredAtUTC: inv.UpdatedAtUTC,
	})
	return inv, nil
}

type VerifyActivationInput struct {
	Code       string `json:"code"`
	Email      string `json:"email"`
	Mobile     string `json:"mobile"`
	NationalID string `json:"nationalId"`
}

type VerifyActivationResult struct {
	RawOnboardingToken string                   `json:"-"`
	Invitation         domain.Invitation        `json:"invitation"`
	CompanyConfig      compDomain.OnboardingConfig `json:"companyConfig"`
}

// VerifyActivation enforces one-time use, attempt cap, expiry, and triple-key hash match with a single generic error.
func (s *Service) VerifyActivation(ctx context.Context, in VerifyActivationInput, deviceLabel, ipAddress string) (VerifyActivationResult, error) {
	cleanCode := strings.ToUpper(strings.TrimSpace(in.Code))
	if cleanCode == "" {
		return VerifyActivationResult{}, domain.ErrActivationInvalid
	}
	ticket, err := s.repo.FindActivationByCodeHash(ctx, crypto.SHA256Hex(cleanCode))
	if err != nil {
		return VerifyActivationResult{}, domain.ErrActivationInvalid
	}
	now := s.nowFn()
	if ticket.UsedAtUTC != nil || ticket.InvalidatedUTC != nil || now.After(ticket.ExpiresAtUTC) {
		return VerifyActivationResult{}, domain.ErrActivationInvalid
	}
	if ticket.Attempts >= ticket.MaxAttempts {
		return VerifyActivationResult{}, domain.ErrActivationLocked
	}
	scopedCtx := tenant.WithCompanyID(ctx, ticket.CompanyID)
	inv, err := s.repo.GetInvitationByID(scopedCtx, ticket.InvitationID)
	if err != nil || inv.Status == domain.StatusRevoked || inv.Status == domain.StatusApproved || inv.Status == domain.StatusRejected {
		return VerifyActivationResult{}, domain.ErrActivationInvalid
	}

	failAttempt := func() (VerifyActivationResult, error) {
		ticket.Attempts++
		_ = s.repo.UpdateActivationTicket(scopedCtx, ticket)
		if ticket.Attempts >= ticket.MaxAttempts {
			return VerifyActivationResult{}, domain.ErrActivationLocked
		}
		return VerifyActivationResult{}, domain.ErrActivationInvalid
	}

	emailNorm, err := domain.NormalizeEmail(in.Email)
	if err != nil {
		return failAttempt()
	}
	mobileE164, err := domain.NormalizeMobileE164(in.Mobile)
	if err != nil {
		return failAttempt()
	}
	nidNorm, err := domain.NormalizeAndValidateNationalID(inv.NationalIDType, in.NationalID)
	if err != nil {
		return failAttempt()
	}
	compHash := domain.ComputeCompositeKeyHash(s.hashKey, inv.CompanyID, emailNorm, mobileE164, nidNorm)
	if compHash != inv.CompositeKeyHash {
		return failAttempt()
	}

	ticket.UsedAtUTC = &now
	_ = s.repo.UpdateActivationTicket(scopedCtx, ticket)
	inv.Status = domain.StatusVerified
	inv.UpdatedAtUTC = now
	_ = s.repo.UpdateInvitation(scopedCtx, inv)

	sub := domain.OnboardingSubmission{
		ID:           id.MustNewV7(),
		CompanyID:    inv.CompanyID,
		InvitationID: inv.ID,
		FullNameEN:   inv.FullName,
		Department:   inv.Department,
		WorkSiteID:   inv.WorkSiteID,
		ManagerID:    inv.ManagerID,
		JoiningDate:  inv.JoiningDate,
		UpdatedAtUTC: now,
	}
	_ = s.repo.UpsertSubmission(scopedCtx, sub)

	rawTok, err := s.auth.IssueOnboardingSession(scopedCtx, inv.CompanyID, inv.ID, inv.EmailNormalized, deviceLabel, ipAddress)
	if err != nil {
		return VerifyActivationResult{}, err
	}
	cfg := compDomain.DefaultOnboardingConfig()
	if s.companyCfgFn != nil {
		if loaded, err := s.companyCfgFn(scopedCtx, inv.CompanyID); err == nil {
			cfg = loaded
		}
	}
	_ = s.bus.Publish(scopedCtx, events.DomainEvent{
		ID:            id.MustNewV7(),
		Name:          invEvents.EventActivationVerified,
		CompanyID:     inv.CompanyID,
		ActorUserID:   "onboarding:" + inv.ID,
		ActorRole:     "Onboarding",
		TargetType:    "invitation",
		TargetID:      inv.ID,
		Summary:       "Employee verified activation keys",
		OccurredAtUTC: now,
	})
	return VerifyActivationResult{
		RawOnboardingToken: rawTok,
		Invitation:         inv,
		CompanyConfig:      cfg,
	}, nil
}

func (s *Service) GetOnboardingFormState(ctx context.Context, invitationID string) (map[string]any, error) {
	inv, err := s.repo.GetInvitationByID(ctx, invitationID)
	if err != nil {
		return nil, err
	}
	sub, err := s.repo.GetSubmissionByInvitation(ctx, invitationID)
	if err != nil {
		sub = domain.OnboardingSubmission{
			ID:           id.MustNewV7(),
			CompanyID:    inv.CompanyID,
			InvitationID: inv.ID,
			FullNameEN:   inv.FullName,
			Department:   inv.Department,
			WorkSiteID:   inv.WorkSiteID,
			ManagerID:    inv.ManagerID,
			JoiningDate:  inv.JoiningDate,
			UpdatedAtUTC: s.nowFn(),
		}
	}
	cfg := compDomain.DefaultOnboardingConfig()
	if s.companyCfgFn != nil {
		if loaded, err := s.companyCfgFn(ctx, inv.CompanyID); err == nil {
			cfg = loaded
		}
	}
	return map[string]any{
		"invitation":    inv,
		"submission":    sub,
		"companyConfig": cfg,
	}, nil
}

func (s *Service) SaveOnboardingDraft(ctx context.Context, invitationID string, patch domain.OnboardingSubmission, submit bool) (domain.OnboardingSubmission, domain.Invitation, error) {
	inv, err := s.repo.GetInvitationByID(ctx, invitationID)
	if err != nil {
		return domain.OnboardingSubmission{}, domain.Invitation{}, err
	}
	if inv.Status == domain.StatusRevoked || inv.Status == domain.StatusApproved || inv.Status == domain.StatusRejected {
		return domain.OnboardingSubmission{}, domain.Invitation{}, domain.ErrInvalidTransition
	}
	existing, err := s.repo.GetSubmissionByInvitation(ctx, invitationID)
	if err != nil {
		existing = domain.OnboardingSubmission{
			ID:           id.MustNewV7(),
			CompanyID:    inv.CompanyID,
			InvitationID: inv.ID,
		}
	}
	now := s.nowFn()
	if patch.ConsentAccepted && existing.ConsentAtUTC == nil {
		existing.ConsentAccepted = true
		existing.ConsentAtUTC = &now
	}
	if strings.TrimSpace(patch.FullNameEN) != "" {
		existing.FullNameEN = strings.TrimSpace(patch.FullNameEN)
	}
	if strings.TrimSpace(patch.FullNameAR) != "" {
		existing.FullNameAR = strings.TrimSpace(patch.FullNameAR)
	}
	if strings.TrimSpace(patch.Nationality) != "" {
		existing.Nationality = strings.TrimSpace(patch.Nationality)
	}
	if strings.TrimSpace(patch.DateOfBirth) != "" {
		existing.DateOfBirth = strings.TrimSpace(patch.DateOfBirth)
	}
	if strings.TrimSpace(patch.Gender) != "" {
		existing.Gender = strings.TrimSpace(patch.Gender)
	}
	if strings.TrimSpace(patch.Address) != "" {
		existing.Address = strings.TrimSpace(patch.Address)
	}
	if strings.TrimSpace(patch.Department) != "" {
		existing.Department = strings.TrimSpace(patch.Department)
	}
	if strings.TrimSpace(patch.JobTitle) != "" {
		existing.JobTitle = strings.TrimSpace(patch.JobTitle)
	}
	if strings.TrimSpace(patch.WorkSiteID) != "" {
		existing.WorkSiteID = strings.TrimSpace(patch.WorkSiteID)
	}
	if strings.TrimSpace(patch.ManagerID) != "" {
		existing.ManagerID = strings.TrimSpace(patch.ManagerID)
	}
	if strings.TrimSpace(patch.JoiningDate) != "" {
		existing.JoiningDate = strings.TrimSpace(patch.JoiningDate)
	}
	if strings.TrimSpace(patch.EmergencyContact.Name) != "" || strings.TrimSpace(patch.EmergencyContact.Phone) != "" {
		existing.EmergencyContact = patch.EmergencyContact
	}
	if patch.CustomFields != nil {
		existing.CustomFields = patch.CustomFields
	}
	if patch.PhotoFile != nil {
		existing.PhotoFile = patch.PhotoFile
	}
	if patch.IDDocumentFile != nil {
		existing.IDDocumentFile = patch.IDDocumentFile
	}
	existing.UpdatedAtUTC = now
	if submit {
		if !existing.ConsentAccepted || strings.TrimSpace(existing.FullNameEN) == "" {
			return domain.OnboardingSubmission{}, domain.Invitation{}, errors.New("consent and English full name are required before submission")
		}
		existing.SubmittedAtUTC = &now
		inv.Status = domain.StatusSubmitted
		inv.UpdatedAtUTC = now
		if err := s.repo.UpdateInvitation(ctx, inv); err != nil {
			return domain.OnboardingSubmission{}, domain.Invitation{}, err
		}
		_ = s.bus.Publish(ctx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          invEvents.EventOnboardingSubmitted,
			CompanyID:     inv.CompanyID,
			ActorUserID:   "onboarding:" + inv.ID,
			ActorRole:     "Onboarding",
			TargetType:    "invitation",
			TargetID:      inv.ID,
			Summary:       "Submitted onboarding application for HR review",
			OccurredAtUTC: now,
		})
	}
	if err := s.repo.UpsertSubmission(ctx, existing); err != nil {
		return domain.OnboardingSubmission{}, domain.Invitation{}, err
	}
	return existing, inv, nil
}

func (s *Service) UploadOnboardingFile(ctx context.Context, invitationID, kind, fileName, contentType string, data []byte) (domain.UploadedFileMeta, error) {
	inv, err := s.repo.GetInvitationByID(ctx, invitationID)
	if err != nil {
		return domain.UploadedFileMeta{}, err
	}
	stored, err := s.files.SavePrivate(ctx, inv.CompanyID, inv.ID, fileName, contentType, data)
	if err != nil {
		return domain.UploadedFileMeta{}, err
	}
	meta := domain.UploadedFileMeta{
		FileID:      stored.FileID,
		FileName:    fileName,
		ContentType: stored.ContentType,
		SizeBytes:   stored.SizeBytes,
	}
	sub, err := s.repo.GetSubmissionByInvitation(ctx, invitationID)
	if err == nil {
		if kind == "photo" {
			sub.PhotoFile = &meta
		} else {
			sub.IDDocumentFile = &meta
		}
		_ = s.repo.UpsertSubmission(ctx, sub)
	}
	return meta, nil
}

func (s *Service) OpenPrivateFile(ctx context.Context, fileID string) (io.ReadCloser, storage.StoredObject, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, storage.StoredObject{}, err
	}
	return s.files.OpenPrivate(ctx, cid, fileID)
}

type ApprovalQueueItem struct {
	Invitation domain.Invitation           `json:"invitation"`
	Submission domain.OnboardingSubmission `json:"submission"`
}

func (s *Service) ListApprovalQueue(ctx context.Context) ([]ApprovalQueueItem, error) {
	invs, err := s.repo.ListInvitations(ctx, "")
	if err != nil {
		return nil, err
	}
	subs, err := s.repo.ListSubmissions(ctx)
	if err != nil {
		return nil, err
	}
	subMap := make(map[string]domain.OnboardingSubmission, len(subs))
	for _, sub := range subs {
		subMap[sub.InvitationID] = sub
	}
	var queue []ApprovalQueueItem
	for _, inv := range invs {
		if inv.Status == domain.StatusSubmitted || inv.Status == domain.StatusChangesRequested || inv.Status == domain.StatusApproved || inv.Status == domain.StatusRejected {
			queue = append(queue, ApprovalQueueItem{
				Invitation: inv,
				Submission: subMap[inv.ID],
			})
		}
	}
	return queue, nil
}

type ReviewDecisionInput struct {
	Decision       string `json:"decision"` // approve | reject | request_changes
	Comment        string `json:"comment"`
	EmployeeCode   string `json:"employeeCode"`
	WorkSiteID     string `json:"workSiteId"`
	ShiftID        string `json:"shiftId"`
	GeofenceZoneID string `json:"geofenceZoneId"`
}

type ReviewResult struct {
	Invitation        domain.Invitation `json:"invitation"`
	EmployeeID        string            `json:"employeeId,omitempty"`
	EmployeeCode      string            `json:"employeeCode,omitempty"`
	TemporaryPassword string            `json:"temporaryPassword,omitempty"`
}

func (s *Service) ReviewOnboarding(ctx context.Context, invitationID string, in ReviewDecisionInput) (ReviewResult, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return ReviewResult{}, err
	}
	inv, err := s.repo.GetInvitationByID(ctx, invitationID)
	if err != nil {
		return ReviewResult{}, err
	}
	sub, err := s.repo.GetSubmissionByInvitation(ctx, invitationID)
	if err != nil {
		return ReviewResult{}, err
	}
	actor, _ := security.PrincipalFromContext(ctx)
	now := s.nowFn()
	sub.ReviewerComment = strings.TrimSpace(in.Comment)
	sub.ReviewedBy = actor.UserID
	sub.ReviewedAtUTC = &now

	switch in.Decision {
	case "request_changes":
		inv.Status = domain.StatusChangesRequested
		inv.UpdatedAtUTC = now
		_ = s.repo.UpdateInvitation(ctx, inv)
		_ = s.repo.UpsertSubmission(ctx, sub)
		_ = s.bus.Publish(ctx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          invEvents.EventOnboardingChangesReq,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "invitation",
			TargetID:      inv.ID,
			Summary:       "Requested onboarding changes: " + sub.ReviewerComment,
			OccurredAtUTC: now,
		})
		return ReviewResult{Invitation: inv}, nil

	case "reject":
		inv.Status = domain.StatusRejected
		inv.UpdatedAtUTC = now
		_ = s.repo.UpdateInvitation(ctx, inv)
		_ = s.repo.UpsertSubmission(ctx, sub)
		_ = s.bus.Publish(ctx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          invEvents.EventOnboardingRejected,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "invitation",
			TargetID:      inv.ID,
			Summary:       "Rejected onboarding application",
			OccurredAtUTC: now,
		})
		return ReviewResult{Invitation: inv}, nil

	case "approve":
		if inv.Status == domain.StatusApproved {
			return ReviewResult{}, domain.ErrInvalidTransition
		}
		empCode := strings.TrimSpace(in.EmployeeCode)
		if empCode == "" {
			cfg := compDomain.DefaultOnboardingConfig()
			if s.companyCfgFn != nil {
				if loaded, err := s.companyCfgFn(ctx, cid); err == nil {
					cfg = loaded
				}
			}
			existingEmps, _ := s.employees.List(ctx, "")
			empCode = domain.FormatEmployeeCode(cfg.EmployeeIDFormat, len(existingEmps)+1, now)
		}
		tempPwd, err := crypto.GenerateTemporaryPassword()
		if err != nil {
			return ReviewResult{}, err
		}
		nidPlain, err := s.cipher.Decrypt(inv.NationalIDEncrypted)
		if err != nil {
			return ReviewResult{}, err
		}
		u, err := s.auth.RegisterUser(ctx, cid, empCode, sub.FullNameEN, inv.EmailNormalized, tempPwd, security.RoleEmployee, true)
		if err != nil {
			return ReviewResult{}, err
		}
		workSiteID := in.WorkSiteID
		if workSiteID == "" {
			workSiteID = sub.WorkSiteID
		}
		if workSiteID == "" {
			workSiteID = inv.WorkSiteID
		}
		managerID := sub.ManagerID
		if managerID == "" {
			managerID = inv.ManagerID
		}
		joiningDate := sub.JoiningDate
		if joiningDate == "" {
			joiningDate = inv.JoiningDate
		}
		dept := sub.Department
		if dept == "" {
			dept = inv.Department
		}
		empDTO, err := s.employees.Create(ctx, empSvc.CreateInput{
			UserID:          u.ID,
			EmployeeCode:    empCode,
			FullName:        sub.FullNameEN,
			FullNameAR:      sub.FullNameAR,
			Email:           inv.EmailNormalized,
			Role:            security.RoleEmployee,
			Department:      dept,
			WorkSiteID:      workSiteID,
			ManagerID:       managerID,
			JoiningDate:     joiningDate,
			ShiftID:         in.ShiftID,
			GeofenceZoneID:  in.GeofenceZoneID,
			NationalID:      nidPlain,
			Mobile:          inv.MobileE164,
			ConsentAccepted: sub.ConsentAccepted,
			ConsentVersion:  "v1.0",
		})
		if err != nil {
			return ReviewResult{}, err
		}
		inv.Status = domain.StatusApproved
		inv.UpdatedAtUTC = now
		_ = s.repo.UpdateInvitation(ctx, inv)
		_ = s.repo.UpsertSubmission(ctx, sub)
		_ = s.bus.Publish(ctx, events.DomainEvent{
			ID:            id.MustNewV7(),
			Name:          invEvents.EventOnboardingApproved,
			CompanyID:     cid,
			ActorUserID:   actor.UserID,
			ActorRole:     string(actor.Role),
			TargetType:    "employee",
			TargetID:      empDTO.ID,
			Summary:       "Approved onboarding and provisioned employee " + empCode,
			OccurredAtUTC: now,
		})
		return ReviewResult{
			Invitation:        inv,
			EmployeeID:        empDTO.ID,
			EmployeeCode:      empCode,
			TemporaryPassword: tempPwd,
		}, nil
	default:
		return ReviewResult{}, errors.New("decision must be approve, reject, or request_changes")
	}
}
