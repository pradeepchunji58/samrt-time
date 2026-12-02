package mongo

import (
	"context"
	"errors"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/scheduling/domain"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type SchedulingRepo struct {
	polCol  *mongo.Collection
	shfCol  *mongo.Collection
	asgCol  *mongo.Collection
	holCol  *mongo.Collection
	ramCol  *mongo.Collection
	swapCol *mongo.Collection
}

func NewSchedulingRepo(db *mongo.Database) *SchedulingRepo {
	return &SchedulingRepo{
		polCol:  db.Collection("scheduling_policies"),
		shfCol:  db.Collection("shift_templates"),
		asgCol:  db.Collection("shift_assignments"),
		holCol:  db.Collection("holidays"),
		ramCol:  db.Collection("ramadan_schedules"),
		swapCol: db.Collection("shift_swaps"),
	}
}

func (r *SchedulingRepo) EnsureIndexes(ctx context.Context) error {
	if _, err := r.shfCol.Indexes().CreateOne(ctx, mongo.IndexModel{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "name", Value: 1}}}); err != nil {
		return err
	}
	if _, err := r.asgCol.Indexes().CreateOne(ctx, mongo.IndexModel{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "employeeId", Value: 1}, {Key: "effectiveFrom", Value: -1}}}); err != nil {
		return err
	}
	_, err := r.holCol.Indexes().CreateOne(ctx, mongo.IndexModel{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "date", Value: 1}}})
	return err
}

func (r *SchedulingRepo) UpsertPolicy(ctx context.Context, p domain.SchedulingPolicy) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	p.CompanyID = cid
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.polCol.ReplaceOne(ctx, bson.M{"companyId": cid}, p, options.Replace().SetUpsert(true))
	return err
}

func (r *SchedulingRepo) GetLatestPolicy(ctx context.Context, companyID string) (domain.SchedulingPolicy, error) {
	var p domain.SchedulingPolicy
	err := r.polCol.FindOne(ctx, bson.M{"companyId": companyID}).Decode(&p)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.DefaultPolicy(companyID), nil
	}
	return p, err
}

func (r *SchedulingRepo) CreateShift(ctx context.Context, s domain.ShiftTemplate) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	s.CompanyID = cid
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.shfCol.InsertOne(ctx, s)
	return err
}

func (r *SchedulingRepo) GetShiftByID(ctx context.Context, id string) (domain.ShiftTemplate, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.ShiftTemplate{}, err
	}
	var s domain.ShiftTemplate
	err = r.shfCol.FindOne(ctx, bson.M{"_id": id, "companyId": cid}).Decode(&s)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.ShiftTemplate{}, domain.ErrShiftNotFound
	}
	return s, err
}

func (r *SchedulingRepo) ListShifts(ctx context.Context) ([]domain.ShiftTemplate, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	cur, err := r.shfCol.Find(ctx, bson.M{"companyId": cid}, options.Find().SetSort(bson.D{{Key: "name", Value: 1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.ShiftTemplate
	for cur.Next(ctx) {
		var s domain.ShiftTemplate
		if err := cur.Decode(&s); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, cur.Err()
}

func (r *SchedulingRepo) UpsertAssignment(ctx context.Context, a domain.ShiftAssignment) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	a.CompanyID = cid
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.asgCol.ReplaceOne(ctx, bson.M{"_id": a.ID, "companyId": cid}, a, options.Replace().SetUpsert(true))
	return err
}

func (r *SchedulingRepo) ListAssignments(ctx context.Context, employeeID string) ([]domain.ShiftAssignment, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	filter := bson.M{"companyId": cid}
	if employeeID != "" {
		filter["employeeId"] = employeeID
	}
	cur, err := r.asgCol.Find(ctx, filter, options.Find().SetSort(bson.D{{Key: "effectiveFrom", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.ShiftAssignment
	for cur.Next(ctx) {
		var a domain.ShiftAssignment
		if err := cur.Decode(&a); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, cur.Err()
}

func (r *SchedulingRepo) PublishAssignments(ctx context.Context, fromDate, toDate string) (int, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return 0, err
	}
	filter := bson.M{"companyId": cid, "published": false}
	if fromDate != "" || toDate != "" {
		rng := bson.M{}
		if fromDate != "" {
			rng["$gte"] = fromDate
		}
		if toDate != "" {
			rng["$lte"] = toDate
		}
		filter["effectiveFrom"] = rng
	}
	res, err := r.asgCol.UpdateMany(ctx, filter, bson.M{"$set": bson.M{"published": true}})
	if err != nil {
		return 0, err
	}
	return int(res.ModifiedCount), nil
}

func (r *SchedulingRepo) CreateHoliday(ctx context.Context, h domain.HolidayEntry) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	h.CompanyID = cid
	_, err = r.holCol.InsertOne(ctx, h)
	return err
}

func (r *SchedulingRepo) ListHolidays(ctx context.Context) ([]domain.HolidayEntry, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	cur, err := r.holCol.Find(ctx, bson.M{"companyId": cid}, options.Find().SetSort(bson.D{{Key: "date", Value: 1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.HolidayEntry
	for cur.Next(ctx) {
		var h domain.HolidayEntry
		if err := cur.Decode(&h); err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, cur.Err()
}

func (r *SchedulingRepo) CreateRamadanSchedule(ctx context.Context, rs domain.RamadanSchedule) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	rs.CompanyID = cid
	_, err = r.ramCol.InsertOne(ctx, rs)
	return err
}

func (r *SchedulingRepo) ListRamadanSchedules(ctx context.Context) ([]domain.RamadanSchedule, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	cur, err := r.ramCol.Find(ctx, bson.M{"companyId": cid})
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.RamadanSchedule
	for cur.Next(ctx) {
		var rs domain.RamadanSchedule
		if err := cur.Decode(&rs); err != nil {
			return nil, err
		}
		out = append(out, rs)
	}
	return out, cur.Err()
}

func (r *SchedulingRepo) CreateSwap(ctx context.Context, s domain.ShiftSwapRequest) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	s.CompanyID = cid
	_, err = r.swapCol.InsertOne(ctx, s)
	return err
}

func (r *SchedulingRepo) UpdateSwap(ctx context.Context, s domain.ShiftSwapRequest) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	res, err := r.swapCol.ReplaceOne(ctx, bson.M{"_id": s.ID, "companyId": cid}, s)
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrSwapNotFound
	}
	return nil
}

func (r *SchedulingRepo) GetSwapByID(ctx context.Context, id string) (domain.ShiftSwapRequest, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.ShiftSwapRequest{}, err
	}
	var s domain.ShiftSwapRequest
	err = r.swapCol.FindOne(ctx, bson.M{"_id": id, "companyId": cid}).Decode(&s)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.ShiftSwapRequest{}, domain.ErrSwapNotFound
	}
	return s, err
}

func (r *SchedulingRepo) ListSwaps(ctx context.Context) ([]domain.ShiftSwapRequest, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	cur, err := r.swapCol.Find(ctx, bson.M{"companyId": cid}, options.Find().SetSort(bson.D{{Key: "createdAtUtc", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.ShiftSwapRequest
	for cur.Next(ctx) {
		var s domain.ShiftSwapRequest
		if err := cur.Decode(&s); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, cur.Err()
}
