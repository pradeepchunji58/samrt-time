package mongo

import (
	"context"
	"errors"
	"strings"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/attendance/domain"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type AttendanceRepo struct {
	col         *mongo.Collection
	punchCol    *mongo.Collection
	dailyCol    *mongo.Collection
	lockCol     *mongo.Collection
	leaveCol    *mongo.Collection
	fieldActCol *mongo.Collection
}

func NewAttendanceRepo(db *mongo.Database) *AttendanceRepo {
	return &AttendanceRepo{
		col:         db.Collection("attendance_records"),
		punchCol:    db.Collection("raw_punch_events"),
		dailyCol:    db.Collection("attendance_daily_summaries"),
		lockCol:     db.Collection("payroll_month_locks"),
		leaveCol:    db.Collection("attendance_leaves"),
		fieldActCol: db.Collection("field_activity_requests"),
	}
}

func (r *AttendanceRepo) EnsureIndexes(ctx context.Context) error {
	if _, err := r.col.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "checkInUtc", Value: -1}}},
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "employeeId", Value: 1}, {Key: "checkOutUtc", Value: 1}}},
	}); err != nil {
		return err
	}
	if _, err := r.punchCol.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "employeeId", Value: 1}, {Key: "workDate", Value: 1}}},
		{
			Keys:    bson.D{{Key: "companyId", Value: 1}, {Key: "idempotencyKey", Value: 1}},
			Options: options.Index().SetUnique(true).SetPartialFilterExpression(bson.M{"idempotencyKey": bson.M{"$type": "string", "$gt": ""}}),
		},
	}); err != nil {
		return err
	}
	_, err := r.dailyCol.Indexes().CreateOne(ctx, mongo.IndexModel{
		Keys:    bson.D{{Key: "companyId", Value: 1}, {Key: "employeeId", Value: 1}, {Key: "date", Value: 1}},
		Options: options.Index().SetUnique(true),
	})
	return err
}

func (r *AttendanceRepo) Create(ctx context.Context, rec domain.AttendanceRecord) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	rec.CompanyID = cid
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.col.InsertOne(ctx, rec)
	return err
}

func (r *AttendanceRepo) GetByID(ctx context.Context, id string) (domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	var d domain.AttendanceRecord
	err = r.col.FindOne(ctx, bson.M{"_id": id, "companyId": cid}).Decode(&d)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.AttendanceRecord{}, domain.ErrRecordNotFound
	}
	return d, err
}

func (r *AttendanceRepo) FindOpenByEmployee(ctx context.Context, employeeID string) (domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	var d domain.AttendanceRecord
	err = r.col.FindOne(ctx, bson.M{"companyId": cid, "employeeId": employeeID, "checkOutUtc": nil}).Decode(&d)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.AttendanceRecord{}, domain.ErrNoOpenCheckIn
	}
	return d, err
}

func (r *AttendanceRepo) List(ctx context.Context, employeeIDFilter string) ([]domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	filter := bson.M{"companyId": cid}
	if employeeIDFilter != "" {
		filter["employeeId"] = employeeIDFilter
	}
	cur, err := r.col.Find(ctx, filter, options.Find().SetSort(bson.D{{Key: "checkInUtc", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.AttendanceRecord
	for cur.Next(ctx) {
		var d domain.AttendanceRecord
		if err := cur.Decode(&d); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, cur.Err()
}

func (r *AttendanceRepo) CreateFieldActivity(ctx context.Context, fa domain.FieldActivityRequest) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	fa.CompanyID = cid
	_, err = r.fieldActCol.InsertOne(ctx, fa)
	return err
}

func (r *AttendanceRepo) GetFieldActivity(ctx context.Context, id string) (domain.FieldActivityRequest, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.FieldActivityRequest{}, err
	}
	var out domain.FieldActivityRequest
	err = r.fieldActCol.FindOne(ctx, bson.M{"_id": id, "companyId": cid}).Decode(&out)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.FieldActivityRequest{}, domain.ErrFieldActivityNotFound
	}
	return out, err
}

func (r *AttendanceRepo) ListFieldActivities(ctx context.Context) ([]domain.FieldActivityRequest, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	cur, err := r.fieldActCol.Find(ctx, bson.M{"companyId": cid}, options.Find().SetSort(bson.D{{Key: "createdAtUtc", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.FieldActivityRequest
	for cur.Next(ctx) {
		var fa domain.FieldActivityRequest
		if err := cur.Decode(&fa); err != nil {
			return nil, err
		}
		out = append(out, fa)
	}
	return out, cur.Err()
}

func (r *AttendanceRepo) UpdateFieldActivity(ctx context.Context, fa domain.FieldActivityRequest) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	fa.CompanyID = cid
	res, err := r.fieldActCol.ReplaceOne(ctx, bson.M{"_id": fa.ID, "companyId": cid}, fa)
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrFieldActivityNotFound
	}
	return nil
}

func (r *AttendanceRepo) Update(ctx context.Context, rec domain.AttendanceRecord) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	rec.CompanyID = cid
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	res, err := r.col.ReplaceOne(ctx, bson.M{"_id": rec.ID, "companyId": cid}, rec)
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrRecordNotFound
	}
	return nil
}

func (r *AttendanceRepo) RecordRawPunch(ctx context.Context, p domain.RawPunchEvent) (domain.RawPunchEvent, bool, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.RawPunchEvent{}, false, err
	}
	p.CompanyID = cid
	if strings.TrimSpace(p.IdempotencyKey) != "" {
		var existing domain.RawPunchEvent
		if err := r.punchCol.FindOne(ctx, bson.M{"companyId": cid, "idempotencyKey": p.IdempotencyKey}).Decode(&existing); err == nil {
			return existing, true, nil
		}
	}
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.punchCol.InsertOne(ctx, p)
	if mongo.IsDuplicateKeyError(err) && strings.TrimSpace(p.IdempotencyKey) != "" {
		var existing domain.RawPunchEvent
		if ferr := r.punchCol.FindOne(ctx, bson.M{"companyId": cid, "idempotencyKey": p.IdempotencyKey}).Decode(&existing); ferr == nil {
			return existing, true, nil
		}
	}
	return p, false, err
}

func (r *AttendanceRepo) ListRawPunches(ctx context.Context, employeeID, dateStr string) ([]domain.RawPunchEvent, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	filter := bson.M{"companyId": cid}
	if employeeID != "" {
		filter["employeeId"] = employeeID
	}
	if dateStr != "" {
		filter["workDate"] = dateStr
	}
	cur, err := r.punchCol.Find(ctx, filter, options.Find().SetSort(bson.D{{Key: "serverTimeUtc", Value: 1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.RawPunchEvent
	for cur.Next(ctx) {
		var p domain.RawPunchEvent
		if err := cur.Decode(&p); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, cur.Err()
}

func (r *AttendanceRepo) UpsertDailySummary(ctx context.Context, s domain.DailySummary) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	s.CompanyID = cid
	_, err = r.dailyCol.ReplaceOne(ctx, bson.M{"companyId": cid, "employeeId": s.EmployeeID, "date": s.Date}, s, options.Replace().SetUpsert(true))
	return err
}

func (r *AttendanceRepo) GetDailySummary(ctx context.Context, employeeID, dateStr string) (domain.DailySummary, bool, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.DailySummary{}, false, err
	}
	var s domain.DailySummary
	err = r.dailyCol.FindOne(ctx, bson.M{"companyId": cid, "employeeId": employeeID, "date": dateStr}).Decode(&s)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.DailySummary{}, false, nil
	}
	return s, err == nil, err
}

func (r *AttendanceRepo) ListDailySummaries(ctx context.Context, employeeID, monthPrefix string) ([]domain.DailySummary, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	filter := bson.M{"companyId": cid}
	if employeeID != "" {
		filter["employeeId"] = employeeID
	}
	if monthPrefix != "" {
		filter["date"] = bson.M{"$regex": "^" + monthPrefix}
	}
	cur, err := r.dailyCol.Find(ctx, filter, options.Find().SetSort(bson.D{{Key: "date", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.DailySummary
	for cur.Next(ctx) {
		var s domain.DailySummary
		if err := cur.Decode(&s); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, cur.Err()
}

func (r *AttendanceRepo) SetMonthLock(ctx context.Context, lock domain.MonthLock) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	lock.CompanyID = cid
	_, err = r.lockCol.ReplaceOne(ctx, bson.M{"companyId": cid, "yearMonth": lock.YearMonth}, lock, options.Replace().SetUpsert(true))
	return err
}

func (r *AttendanceRepo) IsMonthLocked(ctx context.Context, companyID, yearMonth string) (bool, error) {
	var l domain.MonthLock
	err := r.lockCol.FindOne(ctx, bson.M{"companyId": companyID, "yearMonth": yearMonth}).Decode(&l)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return false, nil
	}
	return l.Locked, err
}

func (r *AttendanceRepo) ListMonthLocks(ctx context.Context) ([]domain.MonthLock, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	cur, err := r.lockCol.Find(ctx, bson.M{"companyId": cid}, options.Find().SetSort(bson.D{{Key: "yearMonth", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.MonthLock
	for cur.Next(ctx) {
		var l domain.MonthLock
		if err := cur.Decode(&l); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, cur.Err()
}

func (r *AttendanceRepo) CreateLeave(ctx context.Context, l domain.LeaveEntry) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	l.CompanyID = cid
	_, err = r.leaveCol.InsertOne(ctx, l)
	return err
}

func (r *AttendanceRepo) ListLeaves(ctx context.Context, employeeID string) ([]domain.LeaveEntry, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	filter := bson.M{"companyId": cid}
	if employeeID != "" {
		filter["employeeId"] = employeeID
	}
	cur, err := r.leaveCol.Find(ctx, filter)
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.LeaveEntry
	for cur.Next(ctx) {
		var l domain.LeaveEntry
		if err := cur.Decode(&l); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, cur.Err()
}
