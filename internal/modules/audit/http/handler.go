package http

import (
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/modules/audit/service"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/query"
	"smart-attendance/internal/platform/security"
)

type Handler struct {
	svc *service.Service
}

func NewHandler(svc *service.Service) *Handler {
	return &Handler{svc: svc}
}

func (h *Handler) Register(r chi.Router) {
	r.With(security.RequirePermission("audit:read")).Get("/audit", h.list)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	opts := query.Options{
		Page: query.CursorPage{
			Cursor: r.URL.Query().Get("cursor"),
			Limit:  limit,
		},
	}
	if action := r.URL.Query().Get("action"); action != "" {
		opts.Filters = append(opts.Filters, query.Filter{Field: "action", Op: query.OpEq, Value: action})
	}
	res, err := h.svc.Query(r.Context(), opts)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "QUERY_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, res)
}
