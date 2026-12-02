package memory

import (
	"context"
	"sort"
	"sync"

	"smart-attendance/internal/modules/invitations/domain"
	"smart-attendance/internal/platform/tenant"
)

type InvitationRepo struct {
	mu          sync.RWMutex
	invitations map[string]domain.Invitation
	tickets     map[string]domain.ActivationTicket
	submissions map[string]domain.OnboardingSubmission
}

func NewInvitationRepo() *InvitationRepo {
	return &InvitationRepo{
		invitations: make(map[string]domain.Invitation),
		tickets:     make(map[string]domain.ActivationTicket),
		submissions: make(map[string]domain.OnboardingSubmission),
	}
}

func (r *InvitationRepo) CreateInvitation(ctx context.Context, inv domain.Invitation) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	inv.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, existing := range r.invitations {
		if existing.CompanyID == cid && existing.CompositeKeyHash == inv.CompositeKeyHash {
			return domain.ErrDuplicateInvitation
		}
	}
	r.invitations[inv.ID] = inv
	return nil
}

func (r *InvitationRepo) UpdateInvitation(ctx context.Context, inv domain.Invitation) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	existing, ok := r.invitations[inv.ID]
	if !ok || existing.CompanyID != cid {
		return domain.ErrInvitationNotFound
	}
	inv.CompanyID = cid
	r.invitations[inv.ID] = inv
	return nil
}

func (r *InvitationRepo) GetInvitationByID(ctx context.Context, id string) (domain.Invitation, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.Invitation{}, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	inv, ok := r.invitations[id]
	if !ok || inv.CompanyID != cid {
		return domain.Invitation{}, domain.ErrInvitationNotFound
	}
	return inv, nil
}

func (r *InvitationRepo) FindByCompositeHash(_ context.Context, companyID, compositeHash string) (domain.Invitation, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, inv := range r.invitations {
		if inv.CompanyID == companyID && inv.CompositeKeyHash == compositeHash {
			return inv, nil
		}
	}
	return domain.Invitation{}, domain.ErrInvitationNotFound
}

func (r *InvitationRepo) ListInvitations(ctx context.Context, statusFilter string) ([]domain.Invitation, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.Invitation
	for _, inv := range r.invitations {
		if inv.CompanyID != cid {
			continue
		}
		if statusFilter != "" && string(inv.Status) != statusFilter {
			continue
		}
		out = append(out, inv)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAtUTC.After(out[j].CreatedAtUTC)
	})
	return out, nil
}

func (r *InvitationRepo) CreateActivationTicket(_ context.Context, t domain.ActivationTicket) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.tickets[t.ID] = t
	return nil
}

func (r *InvitationRepo) GetLatestActivationForInvitation(_ context.Context, invitationID string) (domain.ActivationTicket, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	var best domain.ActivationTicket
	found := false
	for _, t := range r.tickets {
		if t.InvitationID != invitationID {
			continue
		}
		if !found || t.CreatedAtUTC.After(best.CreatedAtUTC) {
			best = t
			found = true
		}
	}
	if !found {
		return domain.ActivationTicket{}, domain.ErrActivationInvalid
	}
	return best, nil
}

func (r *InvitationRepo) FindActivationByCodeHash(_ context.Context, codeHash string) (domain.ActivationTicket, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, t := range r.tickets {
		if t.CodeHash == codeHash {
			return t, nil
		}
	}
	return domain.ActivationTicket{}, domain.ErrActivationInvalid
}

func (r *InvitationRepo) UpdateActivationTicket(_ context.Context, t domain.ActivationTicket) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.tickets[t.ID]; !ok {
		return domain.ErrActivationInvalid
	}
	r.tickets[t.ID] = t
	return nil
}

func (r *InvitationRepo) UpsertSubmission(ctx context.Context, sub domain.OnboardingSubmission) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	sub.CompanyID = cid
	r.mu.Lock()
	defer r.mu.Unlock()
	r.submissions[sub.InvitationID] = sub
	return nil
}

func (r *InvitationRepo) GetSubmissionByInvitation(ctx context.Context, invitationID string) (domain.OnboardingSubmission, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.OnboardingSubmission{}, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	sub, ok := r.submissions[invitationID]
	if !ok || sub.CompanyID != cid {
		return domain.OnboardingSubmission{}, domain.ErrSubmissionNotFound
	}
	return sub, nil
}

func (r *InvitationRepo) ListSubmissions(ctx context.Context) ([]domain.OnboardingSubmission, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []domain.OnboardingSubmission
	for _, sub := range r.submissions {
		if sub.CompanyID == cid {
			out = append(out, sub)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].UpdatedAtUTC.After(out[j].UpdatedAtUTC)
	})
	return out, nil
}
