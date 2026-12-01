package repository_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/attendance/adapters/memory"
	mongoadapter "smart-attendance/internal/modules/attendance/adapters/mongo"
	"smart-attendance/internal/modules/attendance/domain"
	"smart-attendance/internal/modules/attendance/repository"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/tenant"
)

func runAttendanceRepoContract(t *testing.T, repo repository.AttendanceRepository) {
	t.Helper()
	c1 := tenant.WithCompanyID(context.Background(), id.MustNewV7())
	c2 := tenant.WithCompanyID(context.Background(), id.MustNewV7())

	// Missing tenant context must fail
	if _, err := repo.List(context.Background(), ""); !errors.Is(err, tenant.ErrMissingCompanyID) {
		t.Fatalf("expected ErrMissingCompanyID, got %v", err)
	}

	empID := id.MustNewV7()
	now := time.Now().UTC().Truncate(time.Millisecond)
	rec := domain.AttendanceRecord{
		ID:             id.MustNewV7(),
		EmployeeID:     empID,
		EmployeeName:   "Tariq Al-Qahtani",
		WorkSiteID:     id.MustNewV7(),
		WorkSiteName:   "Shaybah Field Camp",
		SiteTimezone:   "Asia/Riyadh",
		CheckInUTC:     now,
		Mode:           domain.ModeRemoteNoBiometric,
		Status:         domain.StatusOnTime,
		ApprovalStatus: domain.ApprovalPendingReview,
		RemoteNote:     "No biometric terminal at remote pumping station B",
	}
	if err := repo.Create(c1, rec); err != nil {
		t.Fatalf("create failed: %v", err)
	}
	open, err := repo.FindOpenByEmployee(c1, empID)
	if err != nil || open.ID != rec.ID {
		t.Fatalf("expected open record, err=%v", err)
	}

	// Cross-tenant isolation: Company B cannot read, find open, update, or list Company A attendance
	if _, err := repo.GetByID(c2, rec.ID); !errors.Is(err, domain.ErrRecordNotFound) {
		t.Fatalf("expected cross-tenant GetByID isolation, got %v", err)
	}
	if _, err := repo.FindOpenByEmployee(c2, empID); !errors.Is(err, domain.ErrNoOpenCheckIn) {
		t.Fatalf("expected cross-tenant FindOpenByEmployee isolation, got %v", err)
	}
	if err := repo.Update(c2, rec); !errors.Is(err, domain.ErrRecordNotFound) {
		t.Fatalf("expected cross-tenant Update isolation, got %v", err)
	}
	list2, err := repo.List(c2, "")
	if err != nil || len(list2) != 0 {
		t.Fatalf("expected 0 records for company B, got %d err=%v", len(list2), err)
	}

	// Update check-out for Company A
	outTime := now.Add(8 * time.Hour)
	open.CheckOutUTC = &outTime
	open.WorkedMinutes = 480
	open.Status = domain.StatusCheckedOut
	if err := repo.Update(c1, open); err != nil {
		t.Fatalf("update failed: %v", err)
	}
	if _, err := repo.FindOpenByEmployee(c1, empID); !errors.Is(err, domain.ErrNoOpenCheckIn) {
		t.Fatalf("expected no open check-in after check-out, got %v", err)
	}
}

func TestAttendanceRepoContractMemoryAndMongo(t *testing.T) {
	t.Run("memory", func(t *testing.T) {
		runAttendanceRepoContract(t, memory.NewAttendanceRepo())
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
			repo := mongoadapter.NewAttendanceRepo(db)
			if err := repo.EnsureIndexes(ctx); err != nil {
				t.Fatalf("ensure indexes failed: %v", err)
			}
			runAttendanceRepoContract(t, repo)
		})
	}
}
