package repository_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/employees/adapters/memory"
	mongoadapter "smart-attendance/internal/modules/employees/adapters/mongo"
	"smart-attendance/internal/modules/employees/domain"
	"smart-attendance/internal/modules/employees/repository"
	"smart-attendance/internal/platform/crypto"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
)

func runEmployeeRepoContract(t *testing.T, repo repository.EmployeeRepository) {
	t.Helper()
	cipher := crypto.NewFieldCipher([]byte("enc-k"), []byte("hash-k"))
	c1 := tenant.WithCompanyID(context.Background(), id.MustNewV7())
	c2 := tenant.WithCompanyID(context.Background(), id.MustNewV7())

	// Missing tenant context must fail
	if _, err := repo.List(context.Background(), "", ""); !errors.Is(err, tenant.ErrMissingCompanyID) {
		t.Fatalf("expected ErrMissingCompanyID, got %v", err)
	}

	nidHash := cipher.SearchHash("1048291042")
	mobHash := cipher.SearchHash("+966501234567")

	emp := domain.Employee{
		ID:                   id.MustNewV7(),
		UserID:               id.MustNewV7(),
		FullName:             "Noura Al-Harbi",
		Email:                "noura@acme.sa",
		Role:                 security.RoleEmployee,
		Department:           "Field Operations",
		WorkSiteID:           id.MustNewV7(),
		NationalIDEncrypted:  "enc1",
		NationalIDHash:       nidHash,
		NationalIDMasked:     "******1042",
		MobileEncrypted:      "enc2",
		MobileHash:           mobHash,
		MobileMasked:         "*********4567",
		ConsentRecordedAtUTC: time.Now().UTC().Truncate(time.Millisecond),
		ConsentVersion:       "v1.0",
		RetentionUntilUTC:    time.Now().UTC().AddDate(1, 0, 0).Truncate(time.Millisecond),
		Active:               true,
		CreatedAtUTC:         time.Now().UTC().Truncate(time.Millisecond),
	}
	if err := repo.Create(c1, emp); err != nil {
		t.Fatalf("create failed: %v", err)
	}
	if err := repo.Create(c1, emp); !errors.Is(err, domain.ErrDuplicatePII) {
		t.Fatalf("expected ErrDuplicatePII on duplicate nationalIdHash, got %v", err)
	}
	found, err := repo.List(c1, nidHash, "1048291042")
	if err != nil || len(found) != 1 {
		t.Fatalf("expected keyed hash search hit, got %d err=%v", len(found), err)
	}
	byUser, err := repo.FindByUserID(c1, emp.UserID)
	if err != nil || byUser.ID != emp.ID {
		t.Fatalf("expected FindByUserID hit, got %v", err)
	}

	// Cross-tenant isolation: Company B cannot read or list Company A employees
	if _, err := repo.GetByID(c2, emp.ID); !errors.Is(err, domain.ErrEmployeeNotFound) {
		t.Fatalf("expected cross-tenant GetByID isolation, got %v", err)
	}
	if _, err := repo.FindByUserID(c2, emp.UserID); !errors.Is(err, domain.ErrEmployeeNotFound) {
		t.Fatalf("expected cross-tenant FindByUserID isolation, got %v", err)
	}
	list2, err := repo.List(c2, nidHash, "1048291042")
	if err != nil || len(list2) != 0 {
		t.Fatalf("expected 0 records for company B, got %d err=%v", len(list2), err)
	}
}

func TestEmployeeRepoContractMemoryAndMongo(t *testing.T) {
	t.Run("memory", func(t *testing.T) {
		runEmployeeRepoContract(t, memory.NewEmployeeRepo())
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
			repo := mongoadapter.NewEmployeeRepo(db)
			if err := repo.EnsureIndexes(ctx); err != nil {
				t.Fatalf("ensure indexes failed: %v", err)
			}
			runEmployeeRepoContract(t, repo)
		})
	}
}
