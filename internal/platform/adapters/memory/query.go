package memory

import (
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"smart-attendance/internal/platform/query"
)

type FieldAccessor[T any] func(item T, field string) (any, bool)

func Apply[T any](items []T, opts query.Options, accessor FieldAccessor[T], idOf func(T) string) (query.PageResult[T], error) {
	filtered := make([]T, 0, len(items))
	for _, it := range items {
		if matchesAll(it, opts.Filters, accessor) {
			filtered = append(filtered, it)
		}
	}

	if len(opts.Sort) > 0 {
		sort.SliceStable(filtered, func(i, j int) bool {
			for _, s := range opts.Sort {
				vi, _ := accessor(filtered[i], s.Field)
				vj, _ := accessor(filtered[j], s.Field)
				cmp := compareValues(vi, vj)
				if cmp == 0 {
					continue
				}
				if s.Direction == query.SortDesc {
					return cmp > 0
				}
				return cmp < 0
			}
			return idOf(filtered[i]) < idOf(filtered[j])
		})
	}

	limit := query.NormalizeLimit(opts.Page.Limit)
	startIdx := 0
	if opts.Page.Cursor != "" {
		lastID, _, err := query.DecodeCursor(opts.Page.Cursor)
		if err != nil {
			return query.PageResult[T]{}, err
		}
		found := false
		for i, it := range filtered {
			if idOf(it) == lastID {
				startIdx = i + 1
				found = true
				break
			}
		}
		if !found {
			startIdx = len(filtered)
		}
	}

	if startIdx >= len(filtered) {
		return query.PageResult[T]{Items: []T{}, HasMore: false}, nil
	}
	endIdx := startIdx + limit
	hasMore := endIdx < len(filtered)
	if endIdx > len(filtered) {
		endIdx = len(filtered)
	}
	pageItems := slices.Clone(filtered[startIdx:endIdx])
	nextCursor := ""
	if hasMore && len(pageItems) > 0 {
		nextCursor = query.EncodeCursor(idOf(pageItems[len(pageItems)-1]), "")
	}
	return query.PageResult[T]{
		Items:      pageItems,
		NextCursor: nextCursor,
		HasMore:    hasMore,
	}, nil
}

func matchesAll[T any](item T, filters []query.Filter, accessor FieldAccessor[T]) bool {
	for _, f := range filters {
		val, ok := accessor(item, f.Field)
		if !ok {
			return false
		}
		switch f.Op {
		case query.OpEq:
			if fmt.Sprint(val) != fmt.Sprint(f.Value) {
				return false
			}
		case query.OpNeq:
			if fmt.Sprint(val) == fmt.Sprint(f.Value) {
				return false
			}
		case query.OpContains:
			if !strings.Contains(strings.ToLower(fmt.Sprint(val)), strings.ToLower(fmt.Sprint(f.Value))) {
				return false
			}
		case query.OpGte:
			if compareValues(val, f.Value) < 0 {
				return false
			}
		case query.OpLte:
			if compareValues(val, f.Value) > 0 {
				return false
			}
		case query.OpIn:
			list, ok := f.Value.([]string)
			if !ok || !slices.Contains(list, fmt.Sprint(val)) {
				return false
			}
		}
	}
	return true
}

func compareValues(a, b any) int {
	switch va := a.(type) {
	case time.Time:
		vb, ok := b.(time.Time)
		if !ok {
			return strings.Compare(va.Format(time.RFC3339Nano), fmt.Sprint(b))
		}
		if va.Before(vb) {
			return -1
		}
		if va.After(vb) {
			return 1
		}
		return 0
	case int:
		if vb, ok := b.(int); ok {
			if va < vb {
				return -1
			}
			if va > vb {
				return 1
			}
			return 0
		}
	}
	return strings.Compare(fmt.Sprint(a), fmt.Sprint(b))
}
