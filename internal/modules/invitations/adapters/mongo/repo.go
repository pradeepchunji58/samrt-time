package mongo

import (
	"context"
	"errors"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/modules/invitations/domain"
	"smart-attendance/internal/platform/tenant"
	"smart-attendance/internal/platform/uow"
)

type InvitationRepo struct {
	invCol *mongo.Collection
	actCol *mongo.Collection
	subCol *mongo.Collection
}

func NewInvitationRepo(db *mongo.Database) *InvitationRepo {
	return &InvitationRepo{
		invCol: db.Collection("invitations"),
		actCol: db.Collection("activation_tickets"),
		subCol: db.Collection("onboarding_submissions"),
	}
}

func (r *InvitationRepo) EnsureIndexes(ctx context.Context) error {
	if _, err := r.invCol.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "compositeKeyHash", Value: 1}}, Options: options.Index().SetUnique(true)},
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "status", Value: 1}}},
	}); err != nil {
		return err
	}
	if _, err := r.actCol.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "codeHash", Value: 1}}, Options: options.Index().SetUnique(true)},
		{Keys: bson.D{{Key: "invitationId", Value: 1}, {Key: "createdAtUtc", Value: -1}}},
	}); err != nil {
		return err
	}
	_, err := r.subCol.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "invitationId", Value: 1}}, Options: options.Index().SetUnique(true)},
	})
	return err
}

func (r *InvitationRepo) CreateInvitation(ctx context.Context, inv domain.Invitation) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	inv.CompanyID = cid
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.invCol.InsertOne(ctx, inv)
	if mongo.IsDuplicateKeyError(err) {
		return domain.ErrDuplicateInvitation
	}
	return err
}

func (r *InvitationRepo) UpdateInvitation(ctx context.Context, inv domain.Invitation) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	inv.CompanyID = cid
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	res, err := r.invCol.ReplaceOne(ctx, bson.M{"_id": inv.ID, "companyId": cid}, inv)
	if err != nil {
		return err
	}
	if res.MatchedCount == 0 {
		return domain.ErrInvitationNotFound
	}
	return nil
}

func (r *InvitationRepo) GetInvitationByID(ctx context.Context, id string) (domain.Invitation, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.Invitation{}, err
	}
	var inv domain.Invitation
	err = r.invCol.FindOne(ctx, bson.M{"_id": id, "companyId": cid}).Decode(&inv)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.Invitation{}, domain.ErrInvitationNotFound
	}
	return inv, err
}

func (r *InvitationRepo) FindByCompositeHash(ctx context.Context, companyID, compositeHash string) (domain.Invitation, error) {
	var inv domain.Invitation
	err := r.invCol.FindOne(ctx, bson.M{"companyId": companyID, "compositeKeyHash": compositeHash}).Decode(&inv)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.Invitation{}, domain.ErrInvitationNotFound
	}
	return inv, err
}

func (r *InvitationRepo) ListInvitations(ctx context.Context, statusFilter string) ([]domain.Invitation, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	filter := bson.M{"companyId": cid}
	if statusFilter != "" {
		filter["status"] = statusFilter
	}
	cur, err := r.invCol.Find(ctx, filter, options.Find().SetSort(bson.D{{Key: "createdAtUtc", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.Invitation
	for cur.Next(ctx) {
		var inv domain.Invitation
		if err := cur.Decode(&inv); err != nil {
			return nil, err
		}
		out = append(out, inv)
	}
	return out, cur.Err()
}

func (r *InvitationRepo) CreateActivationTicket(ctx context.Context, t domain.ActivationTicket) error {
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err := r.actCol.InsertOne(ctx, t)
	return err
}

func (r *InvitationRepo) GetLatestActivationForInvitation(ctx context.Context, invitationID string) (domain.ActivationTicket, error) {
	var t domain.ActivationTicket
	err := r.actCol.FindOne(ctx, bson.M{"invitationId": invitationID}, options.FindOne().SetSort(bson.D{{Key: "createdAtUtc", Value: -1}})).Decode(&t)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.ActivationTicket{}, domain.ErrActivationInvalid
	}
	return t, err
}

func (r *InvitationRepo) FindActivationByCodeHash(ctx context.Context, codeHash string) (domain.ActivationTicket, error) {
	var t domain.ActivationTicket
	err := r.actCol.FindOne(ctx, bson.M{"codeHash": codeHash}).Decode(&t)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.ActivationTicket{}, domain.ErrActivationInvalid
	}
	return t, err
}

func (r *InvitationRepo) UpdateActivationTicket(ctx context.Context, t domain.ActivationTicket) error {
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err := r.actCol.ReplaceOne(ctx, bson.M{"_id": t.ID}, t)
	return err
}

func (r *InvitationRepo) UpsertSubmission(ctx context.Context, sub domain.OnboardingSubmission) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	sub.CompanyID = cid
	sub.UpdatedAtUTC = time.Now().UTC()
	if sess := uow.SessionFromContext(ctx); sess != nil {
		ctx = sess
	}
	_, err = r.subCol.ReplaceOne(
		ctx,
		bson.M{"companyId": cid, "invitationId": sub.InvitationID},
		sub,
		options.Replace().SetUpsert(true),
	)
	return err
}

func (r *InvitationRepo) GetSubmissionByInvitation(ctx context.Context, invitationID string) (domain.OnboardingSubmission, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return domain.OnboardingSubmission{}, err
	}
	var sub domain.OnboardingSubmission
	err = r.subCol.FindOne(ctx, bson.M{"companyId": cid, "invitationId": invitationID}).Decode(&sub)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return domain.OnboardingSubmission{}, domain.ErrSubmissionNotFound
	}
	return sub, err
}

func (r *InvitationRepo) ListSubmissions(ctx context.Context) ([]domain.OnboardingSubmission, error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return nil, err
	}
	cur, err := r.subCol.Find(ctx, bson.M{"companyId": cid}, options.Find().SetSort(bson.D{{Key: "updatedAtUtc", Value: -1}}))
	if err != nil {
		return nil, err
	}
	defer cur.Close(ctx)
	var out []domain.OnboardingSubmission
	for cur.Next(ctx) {
		var sub domain.OnboardingSubmission
		if err := cur.Decode(&sub); err != nil {
			return nil, err
		}
		out = append(out, sub)
	}
	return out, cur.Err()
}
