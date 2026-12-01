package repository_test

import (
	"context"
	"os"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/audit/adapters/memory"
	mongoadapter "smart-attendance/internal/modules/audit/adapters/mongo"
	"smart-attendance/internal/modules/audit/domain"
	"smart-attendance/internal/modules/audit/repository"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/query"
	"smart-attendance/internal/platform/tenant"
)

func runAuditContract(t *testing.T, repo repository.AuditRepository) {
	t.Helper()
	cidA := id.MustNewV7()
	cidB := id.MustNewV7()
	ctxA := tenant.WithCompanyID(context.Background(), cidA)
	ctxB := tenant.WithCompanyID(context.Background(), cidB)

	// Missing tenant context must fail
	if _, err := repo.Query(context.Background(), query.Options{}); err == nil {
		t.Fatalf("expected missing tenant error")
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	for i := 0; i < 3; i++ {
		err := repo.Append(ctxA, domain.AuditEntry{
			ID:            id.MustNewV7(),
			CompanyID:     cidA,
			ActorUserID:   "user-a",
			ActorRole:     "CompanyAdmin",
			Action:        "companies.settings_updated",
			TargetType:    "company",
			TargetID:      cidA,
			Summary:       "Updated retention",
			Before:        map[string]any{"retentionDays": 365},
			After:         map[string]any{"retentionDays": 730},
			Reason:        "Compliance policy update",
			OccurredAtUTC: now.Add(time.Duration(i) * time.Second),
		})
		if err != nil {
			t.Fatalf("append A failed: %v", err)
		}
	}

	// Cursor pagination across Company A
	page1, err := repo.Query(ctxA, query.Options{Page: query.CursorPage{Limit: 2}})
	if err != nil || len(page1.Items) != 2 || !page1.HasMore || page1.NextCursor == "" {
		t.Fatalf("expected page1 with 2 items and nextCursor, got %+v err=%v", page1, err)
	}
	if page1.Items[0].Reason != "Compliance policy update" || page1.Items[0].After["retentionDays"] == nil {
		t.Fatalf("expected before/after/reason preserved, got %+v", page1.Items[0])
	}
	page2, err := repo.Query(ctxA, query.Options{Page: query.CursorPage{Cursor: page1.NextCursor, Limit: 2}})
	if err != nil || len(page2.Items) != 1 || page2.HasMore {
		t.Fatalf("expected page2 with 1 remaining item, got %+v err=%v", page2, err)
	}

	// Company B cannot see Company A audit records
	resB, err := repo.Query(ctxB, query.Options{})
	if err != nil || len(resB.Items) != 0 {
		t.Fatalf("expected 0 audit records for company B, got %d err=%v", len(resB.Items), err)
	}
}

func TestAuditContractMemoryAndMongo(t *testing.T) {
	t.Run("memory", func(t *testing.T) {
		runAuditContract(t, memory.NewAuditRepo())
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
			repo := mongoadapter.NewAuditRepo(db)
			if err := repo.EnsureIndexes(ctx); err != nil {
				t.Fatalf("ensure indexes failed: %v", err)
			}
			runAuditContract(t, repo)
		})
	}
}
