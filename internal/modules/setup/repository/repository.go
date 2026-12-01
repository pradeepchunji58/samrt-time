package repository

import (
	"context"

	"smart-attendance/internal/modules/setup/domain"
)

type DraftRepository interface {
	Get(ctx context.Context, key string) (domain.WizardDraftRecord, bool, error)
	Save(ctx context.Context, rec domain.WizardDraftRecord) error
}
