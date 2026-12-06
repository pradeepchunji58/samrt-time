package mongo

import (
	"context"
	"errors"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/companies/domain"
	"smart-attendance/internal/platform/vault"
)

type VaultRepo struct {
	configs *mongo.Collection
	docs    *mongo.Collection
}

func NewVaultRepo(db *mongo.Database) *VaultRepo {
	return &VaultRepo{
		configs: db.Collection("document_vault_configs"),
		docs:    db.Collection("stored_documents"),
	}
}

func (r *VaultRepo) EnsureIndexes(ctx context.Context) error {
	if _, err := r.configs.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{
			Keys:    bson.D{{Key: "companyId", Value: 1}, {Key: "provider", Value: 1}},
			Options: options.Index().SetUnique(true),
		},
	}); err != nil {
		return err
	}
	_, err := r.docs.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "employeeId", Value: 1}}},
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "legacyFileId", Value: 1}}},
	})
	return err
}

func (r *VaultRepo) ListVaultConfigs(ctx context.Context, companyID string) ([]domain.VaultConfigRecord, error) {
	cur, err := r.configs.Find(ctx, bson.M{"companyId": companyID})
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.VaultConfigRecord
	for cur.Next(ctx) {
		var rec domain.VaultConfigRecord
		if err := cur.Decode(&rec); err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, cur.Err()
}

func (r *VaultRepo) GetVaultConfig(ctx context.Context, companyID string, provider vault.Provider) (domain.VaultConfigRecord, error) {
	var rec domain.VaultConfigRecord
	err := r.configs.FindOne(ctx, bson.M{"companyId": companyID, "provider": provider}).Decode(&rec)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.VaultConfigRecord{}, domain.ErrVaultNotFound
	}
	return rec, err
}

func (r *VaultRepo) UpsertVaultConfig(ctx context.Context, rec domain.VaultConfigRecord) error {
	_, err := r.configs.ReplaceOne(
		ctx,
		bson.M{"companyId": rec.CompanyID, "provider": rec.Provider},
		rec,
		options.Replace().SetUpsert(true),
	)
	return err
}

func (r *VaultRepo) DeleteVaultConfig(ctx context.Context, companyID string, provider vault.Provider) error {
	_, err := r.configs.DeleteOne(ctx, bson.M{"companyId": companyID, "provider": provider})
	return err
}

func (r *VaultRepo) CreateStoredDocument(ctx context.Context, doc domain.StoredDocumentRecord) error {
	_, err := r.docs.InsertOne(ctx, doc)
	return err
}

func (r *VaultRepo) ListStoredDocuments(ctx context.Context, companyID string) ([]domain.StoredDocumentRecord, error) {
	cur, err := r.docs.Find(ctx, bson.M{"companyId": companyID}, options.Find().SetSort(bson.D{{Key: "uploadedAtUtc", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.StoredDocumentRecord
	for cur.Next(ctx) {
		var doc domain.StoredDocumentRecord
		if err := cur.Decode(&doc); err != nil {
			return nil, err
		}
		out = append(out, doc)
	}
	return out, cur.Err()
}

func (r *VaultRepo) GetStoredDocumentByID(ctx context.Context, companyID, id string) (domain.StoredDocumentRecord, error) {
	var doc domain.StoredDocumentRecord
	err := r.docs.FindOne(ctx, bson.M{"companyId": companyID, "_id": id}).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.StoredDocumentRecord{}, domain.ErrVaultNotFound
	}
	return doc, err
}

func (r *VaultRepo) GetStoredDocumentByLegacyFileID(ctx context.Context, companyID, legacyID string) (domain.StoredDocumentRecord, error) {
	var doc domain.StoredDocumentRecord
	err := r.docs.FindOne(ctx, bson.M{"companyId": companyID, "legacyFileId": legacyID}).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.StoredDocumentRecord{}, domain.ErrVaultNotFound
	}
	return doc, err
}

func (r *VaultRepo) UpdateStoredDocument(ctx context.Context, doc domain.StoredDocumentRecord) error {
	res, err := r.docs.ReplaceOne(ctx, bson.M{"companyId": doc.CompanyID, "_id": doc.ID}, doc)
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrVaultNotFound
	}
	return nil
}
