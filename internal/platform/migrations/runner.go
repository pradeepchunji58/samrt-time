package migrations

import (
	"context"
	"fmt"
	"sync"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/platform/module"
	"smart-attendance/internal/platform/uow"
)

type AppliedMigration struct {
	ID           string    `bson:"_id"`
	ModuleID     string    `bson:"moduleId"`
	Version      string    `bson:"version"`
	AppliedAtUTC time.Time `bson:"appliedAtUtc"`
}

type Store interface {
	IsApplied(ctx context.Context, moduleID, version string) (bool, error)
	MarkApplied(ctx context.Context, moduleID, version string) error
	ListApplied(ctx context.Context) ([]AppliedMigration, error)
}

type MemoryStore struct {
	mu      sync.RWMutex
	applied map[string]AppliedMigration
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{applied: make(map[string]AppliedMigration)}
}

func key(moduleID, version string) string { return moduleID + ":" + version }

func (s *MemoryStore) IsApplied(_ context.Context, moduleID, version string) (bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	_, ok := s.applied[key(moduleID, version)]
	return ok, nil
}

func (s *MemoryStore) MarkApplied(_ context.Context, moduleID, version string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := key(moduleID, version)
	s.applied[k] = AppliedMigration{
		ID:           k,
		ModuleID:     moduleID,
		Version:      version,
		AppliedAtUTC: time.Now().UTC(),
	}
	return nil
}

func (s *MemoryStore) ListApplied(_ context.Context) ([]AppliedMigration, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]AppliedMigration, 0, len(s.applied))
	for _, m := range s.applied {
		out = append(out, m)
	}
	return out, nil
}

type MongoStore struct {
	col *mongo.Collection
}

func NewMongoStore(db *mongo.Database) *MongoStore {
	return &MongoStore{col: db.Collection("schema_migrations")}
}

func (s *MongoStore) EnsureIndexes(ctx context.Context) error {
	_, err := s.col.Indexes().CreateOne(ctx, mongo.IndexModel{
		Keys:    bson.D{{Key: "moduleId", Value: 1}, {Key: "version", Value: 1}},
		Options: options.Index().SetUnique(true),
	})
	return err
}

func (s *MongoStore) IsApplied(ctx context.Context, moduleID, version string) (bool, error) {
	count, err := s.col.CountDocuments(ctx, bson.M{"moduleId": moduleID, "version": version})
	return count > 0, err
}

func (s *MongoStore) MarkApplied(ctx context.Context, moduleID, version string) error {
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err := s.col.InsertOne(ctx, AppliedMigration{
		ID:           key(moduleID, version),
		ModuleID:     moduleID,
		Version:      version,
		AppliedAtUTC: time.Now().UTC(),
	})
	if mongo.IsDuplicateKeyError(err) {
		return nil
	}
	return err
}

func (s *MongoStore) ListApplied(ctx context.Context) ([]AppliedMigration, error) {
	cur, err := s.col.Find(ctx, bson.M{}, options.Find().SetSort(bson.D{{Key: "appliedAtUtc", Value: 1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []AppliedMigration
	for cur.Next(ctx) {
		var m AppliedMigration
		if err := cur.Decode(&m); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, cur.Err()
}

// Runner applies versioned module migrations idempotently in module dependency order.
type Runner struct {
	store Store
	uow   uow.UnitOfWork
}

func NewRunner(store Store, unit uow.UnitOfWork) *Runner {
	return &Runner{store: store, uow: unit}
}

func (r *Runner) RunModule(ctx context.Context, moduleID string, migs []module.Migration) error {
	for _, mig := range migs {
		applied, err := r.store.IsApplied(ctx, moduleID, mig.ID)
		if err != nil {
			return fmt.Errorf("check migration %s/%s: %w", moduleID, mig.ID, err)
		}
		if applied {
			continue
		}
		if err := r.uow.Do(ctx, func(txCtx context.Context) error {
			if err := mig.Up(txCtx); err != nil {
				return err
			}
			return r.store.MarkApplied(txCtx, moduleID, mig.ID)
		}); err != nil {
			return fmt.Errorf("apply migration %s/%s: %w", moduleID, mig.ID, err)
		}
	}
	return nil
}
