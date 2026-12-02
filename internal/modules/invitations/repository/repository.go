package repository

import (
	"context"

	"smart-attendance/internal/modules/invitations/domain"
)

type InvitationRepository interface {
	CreateInvitation(ctx context.Context, inv domain.Invitation) error
	UpdateInvitation(ctx context.Context, inv domain.Invitation) error
	GetInvitationByID(ctx context.Context, id string) (domain.Invitation, error)
	FindByCompositeHash(ctx context.Context, companyID, compositeHash string) (domain.Invitation, error)
	ListInvitations(ctx context.Context, statusFilter string) ([]domain.Invitation, error)

	CreateActivationTicket(ctx context.Context, t domain.ActivationTicket) error
	GetLatestActivationForInvitation(ctx context.Context, invitationID string) (domain.ActivationTicket, error)
	FindActivationByCodeHash(ctx context.Context, codeHash string) (domain.ActivationTicket, error)
	UpdateActivationTicket(ctx context.Context, t domain.ActivationTicket) error

	UpsertSubmission(ctx context.Context, sub domain.OnboardingSubmission) error
	GetSubmissionByInvitation(ctx context.Context, invitationID string) (domain.OnboardingSubmission, error)
	ListSubmissions(ctx context.Context) ([]domain.OnboardingSubmission, error)
}
