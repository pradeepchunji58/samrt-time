package mongo

import (
	"context"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/monitoring/domain"
	"smart-attendance/internal/platform/tenant"
)

type MonitoringRepo struct {
	presCol *mongo.Collection
	locCol  *mongo.Collection
}

func NewMonitoringRepo(db *mongo.Database) *MonitoringRepo {
	return &MonitoringRepo{
		presCol: db.Collection("monitoring_presences"),
		locCol:  db.Collection("monitoring_location_samples"),
	}
}

func (r *MonitoringRepo) EnsureIndexes(ctx context.Context) error {
	if _, err := r.presCol.Indexes().CreateOne(ctx, mongo.IndexModel{
		Keys:    bson.D{{Key: "companyId", Value: 1}, {Key: "employeeId", Value: 1}},
		Options: options.Index().SetUnique(true),
	}); err != nil {
		return err
	}
	_, err := r.locCol.Indexes().CreateOne(ctx, mongo.IndexModel{
		Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "capturedAtUtc", Value: 1}},
	})
	return err
}

func (r *MonitoringRepo) UpsertPresence(ctx context.Context, p domain.EmployeePresence) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	p.CompanyID = cid
	_, err = r.presCol.ReplaceOne(ctx, bson.M{"companyId": cid, "employeeId": p.EmployeeID}, p, options.Replace().SetUpsert(true))
	return err
}

func (r *MonitoringRepo) ListPresences(ctx context.Context) ([]domain.EmployeePresence, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	cur, err := r.presCol.Find(ctx, bson.M{"companyId": cid})
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.EmployeePresence
	for cur.Next(ctx) {
		var p domain.EmployeePresence
		if err := cur.Decode(&p); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, cur.Err()
}

func (r *MonitoringRepo) SaveHeartbeat(ctx context.Context, sample domain.LocationSample) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	sample.CompanyID = cid
	_, err = r.locCol.InsertOne(ctx, sample)
	return err
}

func (r *MonitoringRepo) PurgeLocationsBefore(ctx context.Context, companyID string, cutoffUTC time.Time) (int, error) {
	res, err := r.locCol.DeleteMany(ctx, bson.M{"companyId": companyID, "capturedAtUtc": bson.M{"$lt": cutoffUTC}})
	if err != nil {
		return 0, err
	}
	_, _ = r.presCol.UpdateMany(
		ctx,
		bson.M{"companyId": companyID, "lastHeartbeatUtc": bson.M{"$lt": cutoffUTC}},
		bson.M{"$unset": bson.M{"latitude": "", "longitude": ""}},
	)
	return int(res.DeletedCount), nil
}
