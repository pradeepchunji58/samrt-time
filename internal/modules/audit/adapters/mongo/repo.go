package mongo

import (
	"context"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"

	"smart-attendance/internal/modules/audit/domain"
	mongoquery "smart-attendance/internal/platform/adapters/mongo"
	"smart-attendance/internal/platform/query"
	"smart-attendance/internal/platform/tenant"
)

type auditDoc struct {
	ID            string         `bson:"_id"`
	CompanyID     string         `bson:"companyId"`
	ActorUserID   string         `bson:"actorUserId"`
	ActorRole     string         `bson:"actorRole"`
	Action        string         `bson:"action"`
	TargetType    string         `bson:"targetType"`
	TargetID      string         `bson:"targetId"`
	Summary       string         `bson:"summary"`
	Before        map[string]any `bson:"before,omitempty"`
	After         map[string]any `bson:"after,omitempty"`
	Reason        string         `bson:"reason,omitempty"`
	OccurredAtUTC time.Time      `bson:"occurredAtUtc"`
}

var allowedAuditFields = map[string]string{
	"id":            "_id",
	"action":        "action",
	"targetType":    "targetType",
	"actorUserId":   "actorUserId",
	"occurredAtUtc": "occurredAtUtc",
}

type AuditRepo struct {
	col *mongo.Collection
}

func NewAuditRepo(db *mongo.Database) *AuditRepo {
	return &AuditRepo{col: db.Collection("audit_logs")}
}

func (r *AuditRepo) EnsureIndexes(ctx context.Context) error {
	_, err := r.col.Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "occurredAtUtc", Value: -1}, {Key: "_id", Value: -1}}},
		{Keys: bson.D{{Key: "companyId", Value: 1}, {Key: "action", Value: 1}}},
	})
	return err
}

func (r *AuditRepo) Append(ctx context.Context, entry domain.AuditEntry) error {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return err
	}
	_, err = r.col.InsertOne(ctx, auditDoc{
		ID:            entry.ID,
		CompanyID:     cid,
		ActorUserID:   entry.ActorUserID,
		ActorRole:     entry.ActorRole,
		Action:        entry.Action,
		TargetType:    entry.TargetType,
		TargetID:      entry.TargetID,
		Summary:       entry.Summary,
		Before:        entry.Before,
		After:         entry.After,
		Reason:        entry.Reason,
		OccurredAtUTC: entry.OccurredAtUTC,
	})
	return err
}

func (r *AuditRepo) Query(ctx context.Context, opts query.Options) (query.PageResult[domain.AuditEntry], error) {
	cid, err := tenant.RequireCompanyID(ctx)
	if err != nil {
		return query.PageResult[domain.AuditEntry]{}, err
	}
	filter, err := mongoquery.BuildFilter(cid, opts, allowedAuditFields)
	if err != nil {
		return query.PageResult[domain.AuditEntry]{}, err
	}
	limit := query.NormalizeLimit(opts.Page.Limit)
	findOpts := mongoquery.BuildFindOptions(opts, allowedAuditFields, bson.D{{Key: "occurredAtUtc", Value: -1}, {Key: "_id", Value: -1}})

	cur, err := r.col.Find(ctx, filter, findOpts)
	if err != nil {
		return query.PageResult[domain.AuditEntry]{}, err
	}
	defer cur.Close(ctx)

	items := make([]domain.AuditEntry, 0, limit)
	for cur.Next(ctx) {
		var d auditDoc
		if err := cur.Decode(&d); err != nil {
			return query.PageResult[domain.AuditEntry]{}, err
		}
		items = append(items, domain.AuditEntry{
			ID:            d.ID,
			CompanyID:     d.CompanyID,
			ActorUserID:   d.ActorUserID,
			ActorRole:     d.ActorRole,
			Action:        d.Action,
			TargetType:    d.TargetType,
			TargetID:      d.TargetID,
			Summary:       d.Summary,
			Before:        d.Before,
			After:         d.After,
			Reason:        d.Reason,
			OccurredAtUTC: d.OccurredAtUTC,
		})
	}
	if err := cur.Err(); err != nil {
		return query.PageResult[domain.AuditEntry]{}, err
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	nextCursor := ""
	if hasMore && len(items) > 0 {
		nextCursor = query.EncodeCursor(items[len(items)-1].ID, "")
	}
	return query.PageResult[domain.AuditEntry]{
		Items:      items,
		NextCursor: nextCursor,
		HasMore:    hasMore,
	}, nil
}
