package http

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"smart-attendance/internal/modules/hello/service"
	"smart-attendance/internal/platform/httpx"
	"smart-attendance/internal/platform/security"
)

type Handler struct {
	svc *service.Service
}

func NewHandler(svc *service.Service) *Handler {
	return &Handler{svc: svc}
}

func (h *Handler) Register(r chi.Router) {
	r.With(security.RequirePermission("hello:read")).Get("/hello", h.list)
	r.With(security.RequirePermission("hello:write")).Post("/hello/ping", h.ping)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	items, err := h.svc.List(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "HELLO_LIST_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"module": "hello",
		"items":  items,
	})
}

type pingReq struct {
	Message string `json:"message"`
}

func (h *Handler) ping(w http.ResponseWriter, r *http.Request) {
	var req pingReq
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	g, err := h.svc.Ping(r.Context(), req.Message)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "HELLO_PING_FAILED", err.Error())
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, g)
}
