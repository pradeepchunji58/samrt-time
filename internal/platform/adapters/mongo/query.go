package mongo

import (
	"fmt"
	"regexp"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/platform/query"
)

// BuildFilter translates neutral query.Filter entries into a tenant-scoped bson.M filter.
func BuildFilter(companyID string, opts query.Options, allowedFields map[string]string) (bson.M, error) {
	filter := bson.M{"companyId": companyID}
	andClauses := make([]bson.M, 0, len(opts.Filters)+1)

	for _, f := range opts.Filters {
		col, ok := allowedFields[f.Field]
		if !ok {
			return nil, fmt.Errorf("unsupported filter field %q", f.Field)
		}
		switch f.Op {
		case query.OpEq:
			andClauses = append(andClauses, bson.M{col: f.Value})
		case query.OpNeq:
			andClauses = append(andClauses, bson.M{col: bson.M{"$ne": f.Value}})
		case query.OpContains:
			escaped := regexp.QuoteMeta(fmt.Sprint(f.Value))
			andClauses = append(andClauses, bson.M{col: bson.M{"$regex": escaped, "$options": "i"}})
		case query.OpGte:
			andClauses = append(andClauses, bson.M{col: bson.M{"$gte": f.Value}})
		case query.OpLte:
			andClauses = append(andClauses, bson.M{col: bson.M{"$lte": f.Value}})
		case query.OpIn:
			andClauses = append(andClauses, bson.M{col: bson.M{"$in": f.Value}})
		default:
			return nil, fmt.Errorf("unsupported filter op %q", f.Op)
		}
	}

	if opts.Page.Cursor != "" {
		lastID, _, err := query.DecodeCursor(opts.Page.Cursor)
		if err != nil {
			return nil, err
		}
		andClauses = append(andClauses, bson.M{"_id": bson.M{"$lt": lastID}})
	}

	if len(andClauses) > 0 {
		filter["$and"] = andClauses
	}
	return filter, nil
}

// BuildFindOptions translates neutral sort & cursor page limit into MongoDB find options.
func BuildFindOptions(opts query.Options, allowedFields map[string]string, defaultSort bson.D) *options.FindOptions {
	limit := int64(query.NormalizeLimit(opts.Page.Limit) + 1)
	sortDoc := bson.D{}
	for _, s := range opts.Sort {
		if col, ok := allowedFields[s.Field]; ok {
			dir := 1
			if s.Direction == query.SortDesc {
				dir = -1
			}
			sortDoc = append(sortDoc, bson.E{Key: col, Value: dir})
		}
	}
	if len(sortDoc) == 0 {
		sortDoc = defaultSort
	}
	return options.Find().SetSort(sortDoc).SetLimit(limit)
}
