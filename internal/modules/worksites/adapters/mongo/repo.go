package mongo

import (
	"context"
	"errors"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/worksites/domain"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type workSiteDoc struct {
	ID               string    `bson:"_id"`
	CompanyID        string    `bson:"companyId"`
	Name             string    `bson:"name"`
	SiteType         string    `bson:"siteType"`
	Timezone         string    `bson:"timezone"`
	Latitude         float64   `bson:"latitude"`
	Longitude        float64   `bson:"longitude"`
	RadiusMeters     int       `bson:"radiusMeters"`
	VerificationMode string    `bson:"verificationMode"`
	ShiftStartLocal  string    `bson:"shiftStartLocal"`
	ShiftEndLocal    string    `bson:"shiftEndLocal"`
	Active           bool      `bson:"active"`
	CreatedAtUTC     time.Time `bson:"createdAtUtc"`
}

type WorkSiteRepo struct {
	col *mongo.Collection
}

func NewWorkSiteRepo(db *mongo.Database) *WorkSiteRepo {
	return &WorkSiteRepo{col: db.Collection("worksites")}
}

func (r *WorkSiteRepo) EnsureIndexes(ctx context.Context) error {
	_, err := r.col.Indexes().CreateOne(ctx, mongo.IndexModel{
		Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "name", Value: 1}},
	})
	return err
}

func (r *WorkSiteRepo) Create(ctx context.Context, ws domain.WorkSite) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.col.InsertOne(ctx, workSiteDoc{
		ID:               ws.ID,
		CompanyID:        cid,
		Name:             ws.Name,
		SiteType:         string(ws.SiteType),
		Timezone:         ws.Timezone,
		Latitude:         ws.Latitude,
		Longitude:        ws.Longitude,
		RadiusMeters:     ws.RadiusMeters,
		VerificationMode: string(ws.VerificationMode),
		ShiftStartLocal:  ws.ShiftStartLocal,
		ShiftEndLocal:    ws.ShiftEndLocal,
		Active:           ws.Active,
		CreatedAtUTC:     ws.CreatedAtUTC,
	})
	return err
}

func (r *WorkSiteRepo) GetByID(ctx context.Context, id string) (domain.WorkSite, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.WorkSite{}, err
	}
	var doc workSiteDoc
	err = r.col.FindOne(ctx, bson.M{"_id": id, "companyId": cid}).Decode(&doc)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.WorkSite{}, domain.ErrWorkSiteNotFound
	}
	if err != nil {
		return domain.WorkSite{}, err
	}
	return toDomain(doc), nil
}

func (r *WorkSiteRepo) List(ctx context.Context) ([]domain.WorkSite, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	cur, err := r.col.Find(ctx, bson.M{"companyId": cid}, options.Find().SetSort(bson.D{{Key: "createdAtUtc", Value: 1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.WorkSite
	for cur.Next(ctx) {
		var d workSiteDoc
		if err := cur.Decode(&d); err != nil {
			return nil, err
		}
		out = append(out, toDomain(d))
	}
	return out, cur.Err()
}

func toDomain(d workSiteDoc) domain.WorkSite {
	return domain.WorkSite{
		ID:               d.ID,
		CompanyID:        d.CompanyID,
		Name:             d.Name,
		SiteType:         domain.SiteType(d.SiteType),
		Timezone:         d.Timezone,
		Latitude:         d.Latitude,
		Longitude:        d.Longitude,
		RadiusMeters:     d.RadiusMeters,
		VerificationMode: domain.VerificationMode(d.VerificationMode),
		ShiftStartLocal:  d.ShiftStartLocal,
		ShiftEndLocal:    d.ShiftEndLocal,
		Active:           d.Active,
		CreatedAtUTC:     d.CreatedAtUTC,
	}
}
