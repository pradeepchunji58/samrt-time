package repository_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/auth/adapters/memory"
	mongoadapter "smart-attendance/internal/modules/auth/adapters/mongo"
	"smart-attendance/internal/modules/auth/domain"
	"smart-attendance/internal/modules/auth/repository"
	"smart-attendance/internal/platform/id"
	"smart-attendance/internal/platform/security"
)

func runAuthRepoContract(t *testing.T, users repository.UserRepository, tokens repository.RefreshTokenRepository) {
	t.Helper()
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Millisecond)

	u := domain.User{
		ID:           id.MustNewV7(),
		CompanyID:    id.MustNewV7(),
		Email:        "Admin@Example.com",
		FullName:     "Admin User",
		PasswordHash: "hash",
		Role:         security.RoleSuperAdmin,
		Active:       true,
		CreatedAtUTC: now,
	}
	if err := users.Create(ctx, u); err != nil {
		t.Fatalf("create user failed: %v", err)
	}
	if err := users.Create(ctx, u); !errors.Is(err, domain.ErrUserExists) {
		t.Fatalf("expected ErrUserExists, got %v", err)
	}
	cnt, err := users.CountAll(ctx)
	if err != nil || cnt < 1 {
		t.Fatalf("expected count >= 1, got %d err=%v", cnt, err)
	}
	got, err := users.FindByEmail(ctx, "admin@example.com")
	if err != nil || got.ID != u.ID {
		t.Fatalf("find by email failed: %v", err)
	}
	byID, err := users.FindByID(ctx, u.ID)
	if err != nil || byID.Email != "admin@example.com" {
		t.Fatalf("find by id failed: %v", err)
	}

	fam := id.MustNewV7()
	tok := domain.RefreshToken{
		ID:           id.MustNewV7(),
		FamilyID:     fam,
		UserID:       u.ID,
		CompanyID:    u.CompanyID,
		TokenHash:    "abc123-" + id.MustNewV7()[:8],
		ExpiresAtUTC: now.Add(time.Hour),
		CreatedAtUTC: now,
	}
	if err := tokens.Save(ctx, tok); err != nil {
		t.Fatalf("save token failed: %v", err)
	}
	if err := tokens.RevokeFamily(ctx, fam); err != nil {
		t.Fatalf("revoke family failed: %v", err)
	}
	loaded, err := tokens.FindByHash(ctx, tok.TokenHash)
	if err != nil || loaded.RevokedAtUTC == nil {
		t.Fatalf("expected token to be revoked, err=%v", err)
	}
}

func TestAuthRepoContractMemoryAndMongo(t *testing.T) {
	t.Run("memory", func(t *testing.T) {
		repo := memory.NewAuthRepo()
		runAuthRepoContract(t, repo, repo)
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
			repo := mongoadapter.NewAuthRepo(db)
			if err := repo.EnsureIndexes(ctx); err != nil {
				t.Fatalf("ensure indexes failed: %v", err)
			}
			runAuthRepoContract(t, repo, repo)
		})
	}
}
