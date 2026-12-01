package mongo

import (
	"context"
	"errors"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/setup/domain"
)

type DraftRepo struct {
	coll *mongo.Collection
}

func NewDraftRepo(db *mongo.Database) *DraftRepo {
	return &DraftRepo{coll: db.Collection("wizard_drafts")}
}

type draftDoc struct {
	ID           string                    `bson:"_id"`
	Payload      domain.WizardDraftPayload `bson:"payload"`
	UpdatedAtUTC time.Time                 `bson:"updatedAtUtc"`
}

func (r *DraftRepo) Get(ctx context.Context, key string) (domain.WizardDraftRecord, bool, error) {
	var doc draftDoc
	err := r.coll.FindOne(ctx, bson.M{"_id": key}).Decode(&doc)
	if err != nil {
		if errors.Is(err, mongo.ErrNoDocuments) {
			return domain.WizardDraftRecord{}, false, nil
		}
		return domain.WizardDraftRecord{}, false, err
	}
	return domain.WizardDraftRecord{
		Key:          doc.ID,
		Payload:      doc.Payload,
		UpdatedAtUTC: doc.UpdatedAtUTC,
	}, true, nil
}

func (r *DraftRepo) Save(ctx context.Context, rec domain.WizardDraftRecord) error {
	_, err := r.coll.ReplaceOne(
		ctx,
		bson.M{"_id": rec.Key},
		draftDoc{ID: rec.Key, Payload: rec.Payload, UpdatedAtUTC: rec.UpdatedAtUTC},
		options.Replace().SetUpsert(true),
	)
	return err
}
