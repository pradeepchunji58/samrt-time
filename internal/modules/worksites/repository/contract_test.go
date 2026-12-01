package repository_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/worksites/adapters/memory"
	mongoadapter "smart-attendance/internal/modules/worksites/adapters/mongo"
	"smart-attendance/internal/modules/worksites/domain"
	"smart-attendance/internal/modules/worksites/repository"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/tenant"
)

func runWorkSiteContract(t *testing.T, repo repository.WorkSiteRepository) {
	t.Helper()
	c1 := tenant.WithCompanyID(context.Background(), id.MustNewV7())
	c2 := tenant.WithCompanyID(context.Background(), id.MustNewV7())

	ws := domain.WorkSite{
		ID:               id.MustNewV7(),
		Name:             "Riyadh HQ",
		SiteType:         domain.SiteOffice,
		Timezone:         "Asia/Riyadh",
		Latitude:         24.7136,
		Longitude:        46.6753,
		RadiusMeters:     250,
		VerificationMode: domain.VerifyGeofence,
		ShiftStartLocal:  "08:30",
		ShiftEndLocal:    "17:00",
		Active:           true,
		CreatedAtUTC:     time.Now().UTC().Truncate(time.Millisecond),
	}
	if err := repo.Create(c1, ws); err != nil {
		t.Fatalf("create failed: %v", err)
	}
	got, err := repo.GetByID(c1, ws.ID)
	if err != nil || got.Name != ws.Name {
		t.Fatalf("getByID failed: %v", err)
	}
	if _, err := repo.GetByID(c2, ws.ID); !errors.Is(err, domain.ErrWorkSiteNotFound) {
		t.Fatalf("expected cross-tenant isolation error, got %v", err)
	}
	list2, err := repo.List(c2)
	if err != nil || len(list2) != 0 {
		t.Fatalf("expected empty list for tenant 2, got %d", len(list2))
	}
}

func TestWorkSiteContractMemoryAndMongo(t *testing.T) {
	t.Run("memory", func(t *testing.T) {
		runWorkSiteContract(t, memory.NewWorkSiteRepo())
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
			repo := mongoadapter.NewWorkSiteRepo(db)
			if err := repo.EnsureIndexes(ctx); err != nil {
				t.Fatalf("ensure indexes failed: %v", err)
			}
			runWorkSiteContract(t, repo)
		})
	}
}
