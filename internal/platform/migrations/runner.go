package migrations

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/platform/module"
	"smart-attendance/internal/platform/uow"
	"smart-attendance/internal/platform/version"
)

var ErrMigrationLocked = errors.New("schema migration lock held by another instance")
var ErrChecksumMismatch = errors.New("applied migration checksum mismatch")

type AppliedMigration struct {
	ID             string    `bson:"_id" json:"id"`
	ModuleID       string    `bson:"moduleId" json:"moduleId"`
	Version        string    `bson:"version" json:"version"`
	Checksum       string    `bson:"checksum" json:"checksum"`
	Status         string    `bson:"status" json:"status"`
	ExecutedBy     string    `bson:"executedBy" json:"executedBy"`
	DurationMs     int64     `bson:"durationMs" json:"durationMs"`
	Log            []string  `bson:"log" json:"log"`
	AppliedAtUTC   time.Time `bson:"appliedAtUtc" json:"appliedAtUtc"`
	FinishedAtUTC  time.Time `bson:"finishedAtUtc,omitempty" json:"finishedAtUtc,omitempty"`
	CursorState    string    `bson:"cursorState,omitempty" json:"cursorState,omitempty"`
	ProcessedCount int       `bson:"processedCount,omitempty" json:"processedCount,omitempty"`
	TotalCount     int       `bson:"totalCount,omitempty" json:"totalCount,omitempty"`
}

type SchemaState struct {
	ID                  string    `bson:"_id" json:"id"`
	SchemaVersion       string    `bson:"schemaVersion" json:"schemaVersion"`
	CodeVersionAtUpdate string    `bson:"codeVersionAtUpdate" json:"codeVersionAtUpdate"`
	MaintenanceMode     bool      `bson:"maintenanceMode" json:"maintenanceMode"`
	LastUpdateAtUTC     time.Time `bson:"lastUpdateAtUtc" json:"lastUpdateAtUtc"`
}

type Store interface {
	IsApplied(ctx context.Context, moduleID, version string) (bool, error)
	MarkApplied(ctx context.Context, moduleID, version string) error
	ListApplied(ctx context.Context) ([]AppliedMigration, error)
	AcquireLock(ctx context.Context, lockID, ownerID string, ttl time.Duration) (bool, error)
	ReleaseLock(ctx context.Context, lockID, ownerID string) error
	GetSchemaState(ctx context.Context) (*SchemaState, error)
	SaveSchemaState(ctx context.Context, st SchemaState) error
}

type lockEntry struct {
	ownerID   string
	expiresAt time.Time
}

type MemoryStore struct {
	mu      sync.RWMutex
	applied map[string]AppliedMigration
	locks   map[string]lockEntry
	state   *SchemaState
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		applied: make(map[string]AppliedMigration),
		locks:   make(map[string]lockEntry),
	}
}

func key(moduleID, version string) string { return moduleID + ":" + version }

func (s *MemoryStore) IsApplied(_ context.Context, moduleID, version string) (bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	m, ok := s.applied[key(moduleID, version)]
	return ok && (m.Status == "" || m.Status == "completed"), nil
}

func (s *MemoryStore) MarkApplied(_ context.Context, moduleID, version string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := key(moduleID, version)
	now := time.Now().UTC()
	sum := sha256.Sum256([]byte(k))
	s.applied[k] = AppliedMigration{
		ID:            k,
		ModuleID:      moduleID,
		Version:       version,
		Checksum:      hex.EncodeToString(sum[:]),
		Status:        "completed",
		ExecutedBy:    "system",
		AppliedAtUTC:  now,
		FinishedAtUTC: now,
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

func (s *MemoryStore) AcquireLock(_ context.Context, lockID, ownerID string, ttl time.Duration) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	if cur, ok := s.locks[lockID]; ok && cur.ownerID != ownerID && cur.expiresAt.After(now) {
		return false, nil
	}
	s.locks[lockID] = lockEntry{ownerID: ownerID, expiresAt: now.Add(ttl)}
	return true, nil
}

func (s *MemoryStore) ReleaseLock(_ context.Context, lockID, ownerID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if cur, ok := s.locks[lockID]; ok && cur.ownerID == ownerID {
		delete(s.locks, lockID)
	}
	return nil
}

func (s *MemoryStore) GetSchemaState(_ context.Context) (*SchemaState, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.state == nil {
		return nil, nil
	}
	cp := *s.state
	return &cp, nil
}

func (s *MemoryStore) SaveSchemaState(_ context.Context, st SchemaState) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if st.ID == "" {
		st.ID = "global"
	}
	if st.SchemaVersion == "" {
		st.SchemaVersion = version.BaselineSchemaVersion
	}
	s.state = &st
	return nil
}

type MongoStore struct {
	col   *mongo.Collection
	locks *mongo.Collection
	state *mongo.Collection
}

func NewMongoStore(db *mongo.Database) *MongoStore {
	return &MongoStore{
		col:   db.Collection("schema_migrations"),
		locks: db.Collection("schema_locks"),
		state: db.Collection("schema_state"),
	}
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
	now := time.Now().UTC()
	k := key(moduleID, version)
	sum := sha256.Sum256([]byte(k))
	_, err := s.col.InsertOne(ctx, AppliedMigration{
		ID:            k,
		ModuleID:      moduleID,
		Version:       version,
		Checksum:      hex.EncodeToString(sum[:]),
		Status:        "completed",
		ExecutedBy:    "system",
		AppliedAtUTC:  now,
		FinishedAtUTC: now,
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

func (s *MongoStore) AcquireLock(ctx context.Context, lockID, ownerID string, ttl time.Duration) (bool, error) {
	now := time.Now().UTC()
	var existing struct {
		OwnerID   string    `bson:"ownerId"`
		ExpiresAt time.Time `bson:"expiresAtUtc"`
	}
	err := s.locks.FindOne(ctx, bson.M{"_id": lockID}).Decode(&existing)
	if err == nil && existing.OwnerID != ownerID && existing.ExpiresAt.After(now) {
		return false, nil
	}
	_, err = s.locks.ReplaceOne(ctx, bson.M{"_id": lockID}, bson.M{
		"_id":           lockID,
		"ownerId":       ownerID,
		"acquiredAtUtc": now,
		"expiresAtUtc":  now.Add(ttl),
	}, options.Replace().SetUpsert(true))
	return err == nil, err
}

func (s *MongoStore) ReleaseLock(ctx context.Context, lockID, ownerID string) error {
	_, err := s.locks.DeleteOne(ctx, bson.M{"_id": lockID, "ownerId": ownerID})
	return err
}

func (s *MongoStore) GetSchemaState(ctx context.Context) (*SchemaState, error) {
	var st SchemaState
	if err := s.state.FindOne(ctx, bson.M{"_id": "global"}).Decode(&st); err != nil {
		if errors.Is(err, mongo.ErrNoDocuments) {
			return nil, nil
		}
		return nil, err
	}
	return &st, nil
}

func (s *MongoStore) SaveSchemaState(ctx context.Context, st SchemaState) error {
	if st.ID == "" {
		st.ID = "global"
	}
	_, err := s.state.ReplaceOne(ctx, bson.M{"_id": st.ID}, st, options.Replace().SetUpsert(true))
	return err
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
	locked, err := r.store.AcquireLock(ctx, "schema_migrations_lock", fmt.Sprintf("go-runner-%s", moduleID), 5*time.Minute)
	if err != nil {
		return err
	}
	if !locked {
		return ErrMigrationLocked
	}
	defer func() { _ = r.store.ReleaseLock(ctx, "schema_migrations_lock", fmt.Sprintf("go-runner-%s", moduleID)) }()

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
