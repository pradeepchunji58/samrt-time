package repository_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/hello/adapters/memory"
	mongoadapter "smart-attendance/internal/modules/hello/adapters/mongo"
	"smart-attendance/internal/modules/hello/domain"
	"smart-attendance/internal/modules/hello/repository"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/tenant"
)

func runHelloRepoContract(t *testing.T, repo repository.HelloRepository) {
	t.Helper()
	c1 := tenant.WithCompanyID(context.Background(), id.MustNewV7())
	c2 := tenant.WithCompanyID(context.Background(), id.MustNewV7())

	if _, err := repo.List(context.Background()); !errors.Is(err, tenant.ErrMissingCompanyID) {
		t.Fatalf("expected ErrMissingCompanyID, got %v", err)
	}

	err := repo.Create(c1, domain.Greeting{
		ID:           id.MustNewV7(),
		Message:      "Hello from Riyadh",
		CreatedBy:    "Amina",
		CreatedAtUTC: time.Now().UTC().Truncate(time.Millisecond),
	})
	if err != nil {
		t.Fatalf("create failed: %v", err)
	}
	list1, err := repo.List(c1)
	if err != nil || len(list1) != 1 {
		t.Fatalf("expected 1 greeting for tenant 1, got %d err=%v", len(list1), err)
	}
	list2, err := repo.List(c2)
	if err != nil || len(list2) != 0 {
		t.Fatalf("expected 0 greetings for tenant 2, got %d err=%v", len(list2), err)
	}
}

func TestHelloRepoContractMemoryAndMongo(t *testing.T) {
	t.Run("memory", func(t *testing.T) {
		runHelloRepoContract(t, memory.NewHelloRepo())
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
			repo := mongoadapter.NewHelloRepo(db)
			if err := repo.EnsureIndexes(ctx); err != nil {
				t.Fatalf("ensure indexes failed: %v", err)
			}
			runHelloRepoContract(t, repo)
		})
	}
}
