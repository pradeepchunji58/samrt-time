package mongo

import (
	"context"
	"errors"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/geofence/domain"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type GeofenceRepo struct {
	zoneCol *mongo.Collection
	asgCol  *mongo.Collection
}

func NewGeofenceRepo(db *mongo.Database) *GeofenceRepo {
	return &GeofenceRepo{
		zoneCol: db.Collection("geofence_zones"),
		asgCol:  db.Collection("geofence_assignments"),
	}
}

func (r *GeofenceRepo) EnsureIndexes(ctx context.Context) error {
	if _, err := r.zoneCol.Indexes().CreateOne(ctx, mongo.IndexModel{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "workSiteId", Value: 1}}}); err != nil {
		return err
	}
	_, err := r.asgCol.Indexes().CreateOne(ctx, mongo.IndexModel{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "targetType", Value: 1}, {Key: "targetId", Value: 1}}})
	return err
}

func (r *GeofenceRepo) CreateZone(ctx context.Context, z domain.GeofenceZone) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	z.CompanyID = cid
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.zoneCol.InsertOne(ctx, z)
	return err
}

func (r *GeofenceRepo) GetZoneByID(ctx context.Context, id string) (domain.GeofenceZone, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.GeofenceZone{}, err
	}
	var z domain.GeofenceZone
	err = r.zoneCol.FindOne(ctx, bson.M{"_id": id, "companyId": cid}).Decode(&z)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.GeofenceZone{}, domain.ErrZoneNotFound
	}
	return z, err
}

func (r *GeofenceRepo) ListZones(ctx context.Context, workSiteID string) ([]domain.GeofenceZone, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	filter := bson.M{"companyId": cid}
	if workSiteID != "" {
		filter["workSiteId"] = workSiteID
	}
	cur, err := r.zoneCol.Find(ctx, filter, options.Find().SetSort(bson.D{{Key: "createdAtUtc", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.GeofenceZone
	for cur.Next(ctx) {
		var z domain.GeofenceZone
		if err := cur.Decode(&z); err != nil {
			return nil, err
		}
		out = append(out, z)
	}
	return out, cur.Err()
}

func (r *GeofenceRepo) AssignZone(ctx context.Context, a domain.ZoneAssignment) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	a.CompanyID = cid
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.asgCol.InsertOne(ctx, a)
	return err
}

func (r *GeofenceRepo) ListAssignments(ctx context.Context) ([]domain.ZoneAssignment, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	cur, err := r.asgCol.Find(ctx, bson.M{"companyId": cid})
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.ZoneAssignment
	for cur.Next(ctx) {
		var a domain.ZoneAssignment
		if err := cur.Decode(&a); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, cur.Err()
}
