package query

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
)

type FilterOp string

const (
	OpEq       FilterOp = "eq"
	OpNeq      FilterOp = "neq"
	OpContains FilterOp = "contains"
	OpGte      FilterOp = "gte"
	OpLte      FilterOp = "lte"
	OpIn       FilterOp = "in"
)

type Filter struct {
	Field string
	Op    FilterOp
	Value any
}

type SortDirection string

const (
	SortAsc  SortDirection = "asc"
	SortDesc SortDirection = "desc"
)

type Sort struct {
	Field     string
	Direction SortDirection
}

type CursorPage struct {
	Cursor string
	Limit  int
}

type Options struct {
	Filters []Filter
	Sort    []Sort
	Page    CursorPage
}

type PageResult[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"nextCursor,omitempty"`
	HasMore    bool   `json:"hasMore"`
}

type cursorPayload struct {
	LastID    string `json:"id"`
	SortValue string `json:"sv,omitempty"`
}

const (
	DefaultLimit = 50
	MaxLimit     = 200
)

func NormalizeLimit(limit int) int {
	if limit <= 0 {
		return DefaultLimit
	}
	if limit > MaxLimit {
		return MaxLimit
	}
	return limit
}

func EncodeCursor(lastID, sortValue string) string {
	raw, _ := json.Marshal(cursorPayload{LastID: lastID, SortValue: sortValue})
	return base64.RawURLEncoding.EncodeToString(raw)
}

func DecodeCursor(cursor string) (lastID, sortValue string, err error) {
	if strings.TrimSpace(cursor) == "" {
		return "", "", nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return "", "", errors.New("invalid cursor encoding")
	}
	var p cursorPayload
	if err := json.Unmarshal(raw, &p); err != nil || p.LastID == "" {
		return "", "", errors.New("invalid cursor payload")
	}
	return p.LastID, p.SortValue, nil
}
