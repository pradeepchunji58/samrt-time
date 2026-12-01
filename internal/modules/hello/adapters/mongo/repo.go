package mongo

import (
	"context"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/hello/domain"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type greetingDoc struct {
	ID           string    `bson:"_id"`
	CompanyID    string    `bson:"companyId"`
	Message      string    `bson:"message"`
	CreatedBy    string    `bson:"createdBy"`
	CreatedAtUTC time.Time `bson:"createdAtUtc"`
}

type HelloRepo struct {
	col *mongo.Collection
}

func NewHelloRepo(db *mongo.Database) *HelloRepo {
	return &HelloRepo{col: db.Collection("hello_greetings")}
}

func (r *HelloRepo) EnsureIndexes(ctx context.Context) error {
	_, err := r.col.Indexes().CreateOne(ctx, mongo.IndexModel{
		Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "createdAtUtc", Value: -1}},
	})
	return err
}

func (r *HelloRepo) Create(ctx context.Context, g domain.Greeting) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.col.InsertOne(ctx, greetingDoc{
		ID:           g.ID,
		CompanyID:    cid,
		Message:      g.Message,
		CreatedBy:    g.CreatedBy,
		CreatedAtUTC: g.CreatedAtUTC,
	})
	return err
}

func (r *HelloRepo) List(ctx context.Context) ([]domain.Greeting, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	cur, err := r.col.Find(ctx, bson.M{"companyId": cid}, options.Find().SetSort(bson.D{{Key: "createdAtUtc", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.Greeting
	for cur.Next(ctx) {
		var d greetingDoc
		if err := cur.Decode(&d); err != nil {
			return nil, err
		}
		out = append(out, domain.Greeting{
			ID:           d.ID,
			CompanyID:    d.CompanyID,
			Message:      d.Message,
			CreatedBy:    d.CreatedBy,
			CreatedAtUTC: d.CreatedAtUTC,
		})
	}
	return out, cur.Err()
}
