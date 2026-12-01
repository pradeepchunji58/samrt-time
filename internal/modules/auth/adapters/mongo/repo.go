package mongo

import (
	"context"
	"errors"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/auth/domain"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/uow"
)

type userDoc struct {
	ID           string    `bson:"_id"`
	CompanyID    string    `bson:"companyId"`
	Email        string    `bson:"email"`
	FullName     string    `bson:"fullName"`
	PasswordHash string    `bson:"passwordHash"`
	Role         string    `bson:"role"`
	Active       bool      `bson:"active"`
	CreatedAtUTC time.Time `bson:"createdAtUtc"`
}

type refreshDoc struct {
	ID           string     `bson:"_id"`
	FamilyID     string     `bson:"familyId"`
	UserID       string     `bson:"userId"`
	CompanyID    string     `bson:"companyId"`
	TokenHash    string     `bson:"tokenHash"`
	ExpiresAtUTC time.Time  `bson:"expiresAtUtc"`
	RevokedAtUTC *time.Time `bson:"revokedAtUtc,omitempty"`
	CreatedAtUTC time.Time  `bson:"createdAtUtc"`
}

type AuthRepo struct {
	users  *mongo.Collection
	tokens *mongo.Collection
}

func NewAuthRepo(db *mongo.Database) *AuthRepo {
	return &AuthRepo{
		users:  db.Collection("users"),
		tokens: db.Collection("refresh_tokens"),
	}
}

func (r *AuthRepo) EnsureIndexes(ctx context.Context) error {
	if _, err := r.users.Indexes().CreateOne(ctx, mongo.IndexModel{
		Keys:    bson.D{{Key: "email", Value: 1}},
		Options: options.Index().SetUnique(true),
	}); err != nil {
		return err
	}
	_, err := r.tokens.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "tokenHash", Value: 1}}, Options: options.Index().SetUnique(true)},
		{Keys: bson.D{{Key: "familyId", Value: 1}}},
	})
	return err
}

func (r *AuthRepo) CountAll(ctx context.Context) (int64, error) {
	return r.users.CountDocuments(ctx, bson.M{})
}

func (r *AuthRepo) Create(ctx context.Context, u domain.User) error {
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	doc := userDoc{
		ID:           u.ID,
		CompanyID:    u.CompanyID,
		Email:        strings.ToLower(strings.TrimSpace(u.Email)),
		FullName:     u.FullName,
		PasswordHash: u.PasswordHash,
		Role:         string(u.Role),
		Active:       u.Active,
		CreatedAtUTC: u.CreatedAtUTC,
	}
	_, err := r.users.InsertOne(ctx, doc)
	if mongo.IsDuplicateKeyError(err) {
		return domain.ErrUserExists
	}
	return err
}

func (r *AuthRepo) FindByEmail(ctx context.Context, email string) (domain.User, error) {
	var doc userDoc
	err := r.users.FindOne(ctx, bson.M{"email": strings.ToLower(strings.TrimSpace(email))}).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.User{}, domain.ErrInvalidCredentials
	}
	if err != nil {
		return domain.User{}, err
	}
	return toUser(doc), nil
}

func (r *AuthRepo) FindByID(ctx context.Context, id string) (domain.User, error) {
	var doc userDoc
	err := r.users.FindOne(ctx, bson.M{"_id": id}).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.User{}, domain.ErrInvalidCredentials
	}
	if err != nil {
		return domain.User{}, err
	}
	return toUser(doc), nil
}

func (r *AuthRepo) Save(ctx context.Context, t domain.RefreshToken) error {
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err := r.tokens.InsertOne(ctx, refreshDoc{
		ID:           t.ID,
		FamilyID:     t.FamilyID,
		UserID:       t.UserID,
		CompanyID:    t.CompanyID,
		TokenHash:    t.TokenHash,
		ExpiresAtUTC: t.ExpiresAtUTC,
		RevokedAtUTC: t.RevokedAtUTC,
		CreatedAtUTC: t.CreatedAtUTC,
	})
	return err
}

func (r *AuthRepo) FindByHash(ctx context.Context, tokenHash string) (domain.RefreshToken, error) {
	var d refreshDoc
	err := r.tokens.FindOne(ctx, bson.M{"tokenHash": tokenHash}).Decode(&d)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.RefreshToken{}, domain.ErrRefreshTokenInvalid
	}
	if err != nil {
		return domain.RefreshToken{}, err
	}
	return domain.RefreshToken{
		ID:           d.ID,
		FamilyID:     d.FamilyID,
		UserID:       d.UserID,
		CompanyID:    d.CompanyID,
		TokenHash:    d.TokenHash,
		ExpiresAtUTC: d.ExpiresAtUTC,
		RevokedAtUTC: d.RevokedAtUTC,
		CreatedAtUTC: d.CreatedAtUTC,
	}, nil
}

func (r *AuthRepo) RevokeByID(ctx context.Context, id string) error {
	now := time.Now().UTC()
	_, err := r.tokens.UpdateOne(ctx, bson.M{"_id": id}, bson.M{"$set": bson.M{"revokedAtUtc": now}})
	return err
}

func (r *AuthRepo) RevokeFamily(ctx context.Context, familyID string) error {
	now := time.Now().UTC()
	_, err := r.tokens.UpdateMany(ctx, bson.M{"familyId": familyID, "revokedAtUtc": nil}, bson.M{"$set": bson.M{"revokedAtUtc": now}})
	return err
}

func toUser(d userDoc) domain.User {
	return domain.User{
		ID:           d.ID,
		CompanyID:    d.CompanyID,
		Email:        d.Email,
		FullName:     d.FullName,
		PasswordHash: d.PasswordHash,
		Role:         security.Role(d.Role),
		Active:       d.Active,
		CreatedAtUTC: d.CreatedAtUTC,
	}
}
