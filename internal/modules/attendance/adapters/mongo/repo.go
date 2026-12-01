package mongo

import (
	"context"
	"errors"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/attendance/domain"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type attendanceDoc struct {
	ID             string     `bson:"_id"`
	CompanyID      string     `bson:"companyId"`
	EmployeeID     string     `bson:"employeeId"`
	EmployeeName   string     `bson:"employeeName"`
	WorkSiteID     string     `bson:"workSiteId"`
	WorkSiteName   string     `bson:"workSiteName"`
	SiteTimezone   string     `bson:"siteTimezone"`
	CheckInUTC     time.Time  `bson:"checkInUtc"`
	CheckOutUTC    *time.Time `bson:"checkOutUtc,omitempty"`
	Mode           string     `bson:"mode"`
	Status         string     `bson:"status"`
	ApprovalStatus string     `bson:"approvalStatus"`
	DistanceMeters *float64   `bson:"distanceMeters,omitempty"`
	RemoteNote     string     `bson:"remoteNote"`
	WorkedMinutes  int        `bson:"workedMinutes"`
	ReviewedBy     string     `bson:"reviewedBy,omitempty"`
	ReviewedAtUTC  *time.Time `bson:"reviewedAtUtc,omitempty"`
}

type AttendanceRepo struct {
	col *mongo.Collection
}

func NewAttendanceRepo(db *mongo.Database) *AttendanceRepo {
	return &AttendanceRepo{col: db.Collection("attendance_records")}
}

func (r *AttendanceRepo) EnsureIndexes(ctx context.Context) error {
	_, err := r.col.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "checkInUtc", Value: -1}}},
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "employeeId", Value: 1}, {Key: "checkOutUtc", Value: 1}}},
	})
	return err
}

func (r *AttendanceRepo) Create(ctx context.Context, rec domain.AttendanceRecord) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.col.InsertOne(ctx, toDoc(cid, rec))
	return err
}

func (r *AttendanceRepo) GetByID(ctx context.Context, id string) (domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	var d attendanceDoc
	err = r.col.FindOne(ctx, bson.M{"_id": id, "companyId": cid}).Decode(&d)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.AttendanceRecord{}, domain.ErrRecordNotFound
	}
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	return toDomain(d), nil
}

func (r *AttendanceRepo) FindOpenByEmployee(ctx context.Context, employeeID string) (domain.AttendanceRecord, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	var d attendanceDoc
	err = r.col.FindOne(ctx, bson.M{"companyId": cid, "employeeId": employeeID, "checkOutUtc": nil}).Decode(&d)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.AttendanceRecord{}, domain.ErrNoOpenCheckIn
	}
	if err != nil {
		return domain.AttendanceRecord{}, err
	}
	return toDomain(d), nil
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
		var d attendanceDoc
		if err := cur.Decode(&d); err != nil {
			return nil, err
		}
		out = append(out, toDomain(d))
	}
	return out, cur.Err()
}

func (r *AttendanceRepo) Update(ctx context.Context, rec domain.AttendanceRecord) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	res, err := r.col.ReplaceOne(ctx, bson.M{"_id": rec.ID, "companyId": cid}, toDoc(cid, rec))
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrRecordNotFound
	}
	return nil
}

func toDoc(cid string, r domain.AttendanceRecord) attendanceDoc {
	return attendanceDoc{
		ID:             r.ID,
		CompanyID:      cid,
		EmployeeID:     r.EmployeeID,
		EmployeeName:   r.EmployeeName,
		WorkSiteID:     r.WorkSiteID,
		WorkSiteName:   r.WorkSiteName,
		SiteTimezone:   r.SiteTimezone,
		CheckInUTC:     r.CheckInUTC,
		CheckOutUTC:    r.CheckOutUTC,
		Mode:           string(r.Mode),
		Status:         string(r.Status),
		ApprovalStatus: string(r.ApprovalStatus),
		DistanceMeters: r.DistanceMeters,
		RemoteNote:     r.RemoteNote,
		WorkedMinutes:  r.WorkedMinutes,
		ReviewedBy:     r.ReviewedBy,
		ReviewedAtUTC:  r.ReviewedAtUTC,
	}
}

func toDomain(d attendanceDoc) domain.AttendanceRecord {
	return domain.AttendanceRecord{
		ID:             d.ID,
		CompanyID:      d.CompanyID,
		EmployeeID:     d.EmployeeID,
		EmployeeName:   d.EmployeeName,
		WorkSiteID:     d.WorkSiteID,
		WorkSiteName:   d.WorkSiteName,
		SiteTimezone:   d.SiteTimezone,
		CheckInUTC:     d.CheckInUTC,
		CheckOutUTC:    d.CheckOutUTC,
		Mode:           domain.PunchMode(d.Mode),
		Status:         domain.AttendanceStatus(d.Status),
		ApprovalStatus: domain.ApprovalStatus(d.ApprovalStatus),
		DistanceMeters: d.DistanceMeters,
		RemoteNote:     d.RemoteNote,
		WorkedMinutes:  d.WorkedMinutes,
		ReviewedBy:     d.ReviewedBy,
		ReviewedAtUTC:  d.ReviewedAtUTC,
	}
}
