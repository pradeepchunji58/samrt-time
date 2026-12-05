package mongo

import (
	"context"
	"errors"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/employees/domain"
	"smart-attendance/internal/platform/security"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type employeeDoc struct {
	ID                   string    `bson:"_id"`
	CompanyID            string    `bson:"companyId"`
	UserID               string    `bson:"userId"`
	EmployeeCode         string    `bson:"employeeCode,omitempty"`
	FullName             string    `bson:"fullName"`
	FullNameAR           string    `bson:"fullNameAr,omitempty"`
	Email                string    `bson:"email"`
	JobTitle             string    `bson:"jobTitle,omitempty"`
	PhotoFileID               string     `bson:"photoFileId,omitempty"`
	OriginalPhotoFileID       string     `bson:"originalPhotoFileId,omitempty"`
	ProcessedPhotoFileID      string     `bson:"processedPhotoFileId,omitempty"`
	PhotoStatus               string     `bson:"photoStatus,omitempty"`
	PhotoConsentAcceptedAtUTC *time.Time `bson:"photoConsentAcceptedAtUtc,omitempty"`
	PhotoConsentVersion       string     `bson:"photoConsentVersion,omitempty"`
	Role                      string     `bson:"role"`
	AssignedProjectIDs        []string   `bson:"assignedProjectIds,omitempty"`
	Department                string     `bson:"department"`
	WorkSiteID           string    `bson:"workSiteId"`
	ManagerID            string    `bson:"managerId,omitempty"`
	JoiningDate          string    `bson:"joiningDate,omitempty"`
	ShiftID              string    `bson:"shiftId,omitempty"`
	GeofenceZoneID       string    `bson:"geofenceZoneId,omitempty"`
	NationalIDEncrypted  string    `bson:"nationalIdEncrypted"`
	NationalIDHash       string    `bson:"nationalIdHash"`
	NationalIDMasked     string    `bson:"nationalIdMasked"`
	MobileEncrypted      string    `bson:"mobileEncrypted"`
	MobileHash           string    `bson:"mobileHash"`
	MobileMasked         string    `bson:"mobileMasked"`
	ConsentRecordedAtUTC time.Time `bson:"consentRecordedAtUtc"`
	ConsentVersion       string    `bson:"consentVersion"`
	RetentionUntilUTC    time.Time `bson:"retentionUntilUtc"`
	Active               bool      `bson:"active"`
	CreatedAtUTC         time.Time `bson:"createdAtUtc"`
}

type EmployeeRepo struct {
	col *mongo.Collection
}

func NewEmployeeRepo(db *mongo.Database) *EmployeeRepo {
	return &EmployeeRepo{col: db.Collection("employees")}
}

func (r *EmployeeRepo) EnsureIndexes(ctx context.Context) error {
	_, err := r.col.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "nationalIdHash", Value: 1}}, Options: options.Index().SetUnique(true)},
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "mobileHash", Value: 1}}},
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "userId", Value: 1}}},
	})
	return err
}

func (r *EmployeeRepo) Create(ctx context.Context, e domain.Employee) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.col.InsertOne(ctx, employeeDoc{
		ID:                   e.ID,
		CompanyID:            cid,
		UserID:               e.UserID,
		EmployeeCode:         e.EmployeeCode,
		FullName:             e.FullName,
		FullNameAR:           e.FullNameAR,
		Email:                strings.ToLower(e.Email),
		JobTitle:             e.JobTitle,
		PhotoFileID:               e.PhotoFileID,
		OriginalPhotoFileID:       e.OriginalPhotoFileID,
		ProcessedPhotoFileID:      e.ProcessedPhotoFileID,
		PhotoStatus:               e.PhotoStatus,
		PhotoConsentAcceptedAtUTC: e.PhotoConsentAcceptedAtUTC,
		PhotoConsentVersion:       e.PhotoConsentVersion,
		Role:                      string(e.Role),
		AssignedProjectIDs:        e.AssignedProjectIDs,
		Department:                e.Department,
		WorkSiteID:           e.WorkSiteID,
		ManagerID:            e.ManagerID,
		JoiningDate:          e.JoiningDate,
		ShiftID:              e.ShiftID,
		GeofenceZoneID:       e.GeofenceZoneID,
		NationalIDEncrypted:  e.NationalIDEncrypted,
		NationalIDHash:       e.NationalIDHash,
		NationalIDMasked:     e.NationalIDMasked,
		MobileEncrypted:      e.MobileEncrypted,
		MobileHash:           e.MobileHash,
		MobileMasked:         e.MobileMasked,
		ConsentRecordedAtUTC: e.ConsentRecordedAtUTC,
		ConsentVersion:       e.ConsentVersion,
		RetentionUntilUTC:    e.RetentionUntilUTC,
		Active:               e.Active,
		CreatedAtUTC:         e.CreatedAtUTC,
	})
	if mongo.IsDuplicateKeyError(err) {
		return domain.ErrDuplicatePII
	}
	return err
}

func (r *EmployeeRepo) GetByID(ctx context.Context, id string) (domain.Employee, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.Employee{}, err
	}
	var d employeeDoc
	err = r.col.FindOne(ctx, bson.M{"_id": id, "companyId": cid}).Decode(&d)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.Employee{}, domain.ErrEmployeeNotFound
	}
	if err != nil {
		return domain.Employee{}, err
	}
	return toDomain(d), nil
}

func (r *EmployeeRepo) FindByUserID(ctx context.Context, userID string) (domain.Employee, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.Employee{}, err
	}
	var d employeeDoc
	err = r.col.FindOne(ctx, bson.M{"userId": userID, "companyId": cid}).Decode(&d)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.Employee{}, domain.ErrEmployeeNotFound
	}
	if err != nil {
		return domain.Employee{}, err
	}
	return toDomain(d), nil
}

func (r *EmployeeRepo) List(ctx context.Context, searchHash string, textQuery string) ([]domain.Employee, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	filter := bson.M{"companyId": cid}
	if strings.TrimSpace(textQuery) != "" {
		filter["$or"] = bson.A{
			bson.M{"nationalIdHash": searchHash},
			bson.M{"mobileHash": searchHash},
			bson.M{"fullName": bson.M{"$regex": textQuery, "$options": "i"}},
			bson.M{"department": bson.M{"$regex": textQuery, "$options": "i"}},
		}
	}
	cur, err := r.col.Find(ctx, filter, options.Find().SetSort(bson.D{{Key: "createdAtUtc", Value: 1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.Employee
	for cur.Next(ctx) {
		var d employeeDoc
		if err := cur.Decode(&d); err != nil {
			return nil, err
		}
		out = append(out, toDomain(d))
	}
	return out, cur.Err()
}

func (r *EmployeeRepo) UpdateProfile(ctx context.Context, e domain.Employee) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	res, err := r.col.UpdateOne(ctx, bson.M{"_id": e.ID, "companyId": cid}, bson.M{
		"$set": bson.M{
			"fullName":                  e.FullName,
			"fullNameAr":                e.FullNameAR,
			"department":                e.Department,
			"jobTitle":                  e.JobTitle,
			"photoFileId":               e.PhotoFileID,
			"originalPhotoFileId":       e.OriginalPhotoFileID,
			"processedPhotoFileId":      e.ProcessedPhotoFileID,
			"photoStatus":               e.PhotoStatus,
			"photoConsentAcceptedAtUtc": e.PhotoConsentAcceptedAtUTC,
			"photoConsentVersion":       e.PhotoConsentVersion,
			"assignedProjectIds":        e.AssignedProjectIDs,
			"mobileEncrypted":           e.MobileEncrypted,
			"mobileHash":      e.MobileHash,
			"mobileMasked":    e.MobileMasked,
		},
	})
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrEmployeeNotFound
	}
	return nil
}

func toDomain(d employeeDoc) domain.Employee {
	return domain.Employee{
		ID:                   d.ID,
		CompanyID:            d.CompanyID,
		UserID:               d.UserID,
		EmployeeCode:         d.EmployeeCode,
		FullName:             d.FullName,
		FullNameAR:           d.FullNameAR,
		Email:                d.Email,
		JobTitle:             d.JobTitle,
		PhotoFileID:               d.PhotoFileID,
		OriginalPhotoFileID:       d.OriginalPhotoFileID,
		ProcessedPhotoFileID:      d.ProcessedPhotoFileID,
		PhotoStatus:               d.PhotoStatus,
		PhotoConsentAcceptedAtUTC: d.PhotoConsentAcceptedAtUTC,
		PhotoConsentVersion:       d.PhotoConsentVersion,
		Role:                      security.Role(d.Role),
		AssignedProjectIDs:        append([]string(nil), d.AssignedProjectIDs...),
		Department:                d.Department,
		WorkSiteID:           d.WorkSiteID,
		ManagerID:            d.ManagerID,
		JoiningDate:          d.JoiningDate,
		ShiftID:              d.ShiftID,
		GeofenceZoneID:       d.GeofenceZoneID,
		NationalIDEncrypted:  d.NationalIDEncrypted,
		NationalIDHash:       d.NationalIDHash,
		NationalIDMasked:     d.NationalIDMasked,
		MobileEncrypted:      d.MobileEncrypted,
		MobileHash:           d.MobileHash,
		MobileMasked:         d.MobileMasked,
		ConsentRecordedAtUTC: d.ConsentRecordedAtUTC,
		ConsentVersion:       d.ConsentVersion,
		RetentionUntilUTC:    d.RetentionUntilUTC,
		Active:               d.Active,
		CreatedAtUTC:         d.CreatedAtUTC,
	}
}
