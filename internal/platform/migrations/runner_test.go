package migrations

import (
	"context"
	"testing"

	"smart-attendance/internal/platform/module"
	"smart-attendance/internal/platform/uow"
)

func TestVersionedMigrationIdempotency(t *testing.T) {
	store := NewMemoryStore()
	runner := NewRunner(store, uow.NoopUnitOfWork{})
	runs := 0
	migs := []module.Migration{
		{
			ID: "001_init",
			Up: func(_ context.Context) error {
				runs++
				return nil
			},
		},
	}

	if err := runner.RunModule(context.Background(), "hello", migs); err != nil {
		t.Fatalf("first run failed: %v", err)
	}
	if err := runner.RunModule(context.Background(), "hello", migs); err != nil {
		t.Fatalf("second run failed: %v", err)
	}
	if runs != 1 {
		t.Fatalf("expected migration to run exactly once, ran %d times", runs)
	}
	applied, err := store.ListApplied(context.Background())
	if err != nil || len(applied) != 1 {
		t.Fatalf("expected 1 applied record, got %d err=%v", len(applied), err)
	}
}
