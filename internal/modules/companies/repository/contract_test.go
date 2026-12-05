package repository_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/companies/adapters/memory"
	mongoadapter "smart-attendance/internal/modules/companies/adapters/mongo"
	"smart-attendance/internal/modules/companies/domain"
	"smart-attendance/internal/modules/companies/repository"
	"smart-attendance/internal/platform/id"
)

func runCompanyRepoContract(t *testing.T, repo repository.CompanyRepository) {
	t.Helper()
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Millisecond)

	c := domain.Company{
		ID:              id.MustNewV7(),
		Name:            "Desert Logistics LLC",
		Slug:            "desert-logistics-" + id.MustNewV7()[:8],
		Code:            "DESRT",
		AppName:         domain.DefaultAppName,
		WorkSiteLabel:   domain.DefaultWorkSiteLabel,
		DefaultTimezone: "Asia/Riyadh",
		WeekendDays:     []string{"FRI", "SAT"},
		RetentionDays:   365,
		EnabledModules:  []string{"companies", "auth", "worksites", "employees", "attendance", "audit"},
		CreatedAtUTC:    now,
		UpdatedAtUTC:    now,
	}
	if err := repo.Create(ctx, c); err != nil {
		t.Fatalf("create failed: %v", err)
	}
	if err := repo.Create(ctx, domain.Company{ID: id.MustNewV7(), Slug: c.Slug}); !errors.Is(err, domain.ErrDuplicateSlug) {
		t.Fatalf("expected ErrDuplicateSlug, got %v", err)
	}
	if err := repo.Create(ctx, domain.Company{ID: id.MustNewV7(), Slug: "other-" + id.MustNewV7()[:8], Code: "desrt"}); !errors.Is(err, domain.ErrDuplicateCode) {
		t.Fatalf("expected ErrDuplicateCode, got %v", err)
	}

	got, err := repo.GetByID(ctx, c.ID)
	if err != nil {
		t.Fatalf("get failed: %v", err)
	}
	if got.Name != c.Name || got.DefaultTimezone != "Asia/Riyadh" {
		t.Fatalf("unexpected company: %+v", got)
	}
	byCode, err := repo.GetByCode(ctx, "desrt")
	if err != nil || byCode.ID != c.ID {
		t.Fatalf("expected case-insensitive GetByCode match, got %+v err=%v", byCode, err)
	}

	got.RetentionDays = 730
	if err := repo.Update(ctx, got); err != nil {
		t.Fatalf("update failed: %v", err)
	}
	updated, err := repo.GetByID(ctx, c.ID)
	if err != nil || updated.RetentionDays != 730 {
		t.Fatalf("expected updated retentionDays=730, got %+v err=%v", updated, err)
	}

	list, err := repo.List(ctx)
	if err != nil || len(list) == 0 {
		t.Fatalf("expected non-empty list, err=%v", err)
	}
}

func TestCompanyRepoContractMemoryAndMongo(t *testing.T) {
	t.Run("memory", func(t *testing.T) {
		runCompanyRepoContract(t, memory.NewCompanyRepo())
	})
	if uri := os.Getenv("MONGODB_URI"); uri != "" {
		t.Run("mongo", func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			client, err := mongo.Connect(ctx, options.Client().ApplyURI(uri))
			if err != nil {
				t.Fatalf("mongo connect failed: %v", err)
			}
			defer func() { _ = client.Disconnect(context.Background()) }()
			db := client.Database("smart_attendance_test_" + id.MustNewV7()[:8])
			defer func() { _ = db.Drop(context.Background()) }()
			repo := mongoadapter.NewCompanyRepo(db)
			if err := repo.EnsureIndexes(ctx); err != nil {
				t.Fatalf("ensure indexes failed: %v", err)
			}
			runCompanyRepoContract(t, repo)
		})
	}
}
