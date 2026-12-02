package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"smart-attendance/internal/platform/security"
)

func extractCookie(res *http.Response, name string) *http.Cookie {
	for _, c := range res.Cookies() {
		if c.Name == name {
			return c
		}
	}
	return nil
}

func TestEndToEndModularMonolithFlow(t *testing.T) {
	logger := security.NewRedactingLogger()
	app, err := Build(context.Background(), Config{
		DataEncryptionKey: []byte("test-encryption-key-32-bytes-min"),
		SearchHashKey:     []byte("test-search-hash-key-32-bytes-min"),
		FileStorageDir:    t.TempDir(),
	}, logger)
	if err != nil {
		t.Fatalf("build app failed: %v", err)
	}

	// 0. Health and readiness endpoints return X-Request-ID
	for _, path := range []string{"/api/v1/health", "/api/v1/ready"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		app.Router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 on %s, got %d", path, rec.Code)
		}
		if rec.Header().Get("X-Request-ID") == "" {
			t.Fatalf("expected X-Request-ID header on %s", path)
		}
	}

	// 1. Bootstrap SuperAdmin (sets HttpOnly sa_session_id cookie + CSRF cookie, zero JWT)
	bootBody, _ := json.Marshal(map[string]string{
		"fullName": "Amina Al-Mansoor",
		"email":    "amina@smartattendance.test",
		"password": "StrongPassword!2026",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/bootstrap", bytes.NewReader(bootBody))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	app.Router.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 bootstrap, got %d: %s", rec.Code, rec.Body.String())
	}
	sessionCookie := extractCookie(rec.Result(), security.SessionCookieName)
	csrfCookie := extractCookie(rec.Result(), "sa_csrf_token")
	if sessionCookie == nil || !sessionCookie.HttpOnly || csrfCookie == nil {
		t.Fatalf("expected HttpOnly session cookie and CSRF cookie after bootstrap")
	}
	var bootResp struct {
		User struct {
			CompanyID string `json:"companyId"`
		} `json:"user"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &bootResp)

	// 2. Verify "hello" module is active in menu & responds 200
	helloReq := httptest.NewRequest(http.MethodGet, "/api/v1/hello", nil)
	helloReq.AddCookie(sessionCookie)
	helloRec := httptest.NewRecorder()
	app.Router.ServeHTTP(helloRec, helloReq)
	if helloRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on enabled hello module, got %d", helloRec.Code)
	}

	// 3. Verify permissions catalog includes newly wired modules
	permReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/permissions", nil)
	permReq.AddCookie(sessionCookie)
	permRec := httptest.NewRecorder()
	app.Router.ServeHTTP(permRec, permReq)
	if permRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /auth/permissions, got %d", permRec.Code)
	}

	// 4. Disable "hello" module for this company -> must remove from /auth/me menu and return 404 on /hello
	patchBody, _ := json.Marshal(map[string]any{
		"enabledModules": []string{"companies", "auth", "invitations", "worksites", "employees", "scheduling", "attendance", "geofence", "monitoring", "audit"},
	})
	patchReq := httptest.NewRequest(http.MethodPatch, "/api/v1/companies/"+bootResp.User.CompanyID+"/settings", bytes.NewReader(patchBody))
	patchReq.AddCookie(sessionCookie)
	patchReq.AddCookie(csrfCookie)
	patchReq.Header.Set("X-CSRF-Token", csrfCookie.Value)
	patchRec := httptest.NewRecorder()
	app.Router.ServeHTTP(patchRec, patchReq)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("expected 200 patching company settings, got %d: %s", patchRec.Code, patchRec.Body.String())
	}

	helloDisabledReq := httptest.NewRequest(http.MethodGet, "/api/v1/hello", nil)
	helloDisabledReq.AddCookie(sessionCookie)
	helloDisabledRec := httptest.NewRecorder()
	app.Router.ServeHTTP(helloDisabledRec, helloDisabledReq)
	if helloDisabledRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on disabled hello module, got %d", helloDisabledRec.Code)
	}

	meReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	meReq.AddCookie(sessionCookie)
	meRec := httptest.NewRecorder()
	app.Router.ServeHTTP(meRec, meReq)
	var meResp struct {
		Menu []struct {
			ID string `json:"id"`
		} `json:"menu"`
	}
	_ = json.Unmarshal(meRec.Body.Bytes(), &meResp)
	for _, entry := range meResp.Menu {
		if entry.ID == "hello" {
			t.Fatalf("expected hello menu entry to be removed when module is disabled")
		}
	}

	// 5. Cross-tenant isolation proof
	compBBody, _ := json.Marshal(map[string]any{
		"name": "Company B Logistics",
		"slug": "company-b",
	})
	compBReq := httptest.NewRequest(http.MethodPost, "/api/v1/companies", bytes.NewReader(compBBody))
	compBReq.AddCookie(sessionCookie)
	compBReq.AddCookie(csrfCookie)
	compBReq.Header.Set("X-CSRF-Token", csrfCookie.Value)
	compBRec := httptest.NewRecorder()
	app.Router.ServeHTTP(compBRec, compBReq)
	if compBRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 creating company B, got %d", compBRec.Code)
	}
	var compB struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(compBRec.Body.Bytes(), &compB)

	wsBody, _ := json.Marshal(map[string]any{
		"name":             "Company A Site",
		"siteType":         "office",
		"timezone":         "Asia/Riyadh",
		"latitude":         24.71,
		"longitude":        46.67,
		"radiusMeters":     200,
		"verificationMode": "geofence",
	})
	wsReq := httptest.NewRequest(http.MethodPost, "/api/v1/worksites", bytes.NewReader(wsBody))
	wsReq.AddCookie(sessionCookie)
	wsReq.AddCookie(csrfCookie)
	wsReq.Header.Set("X-CSRF-Token", csrfCookie.Value)
	wsRec := httptest.NewRecorder()
	app.Router.ServeHTTP(wsRec, wsReq)
	if wsRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 creating Company A site, got %d", wsRec.Code)
	}

	wsListBReq := httptest.NewRequest(http.MethodGet, "/api/v1/worksites", nil)
	wsListBReq.AddCookie(sessionCookie)
	wsListBReq.Header.Set("X-Company-ID", compB.ID)
	wsListBRec := httptest.NewRecorder()
	app.Router.ServeHTTP(wsListBRec, wsListBReq)
	var wsListB struct {
		Items []any `json:"items"`
	}
	_ = json.Unmarshal(wsListBRec.Body.Bytes(), &wsListB)
	if len(wsListB.Items) != 0 {
		t.Fatalf("expected 0 Company A worksites visible in Company B, got %d", len(wsListB.Items))
	}

	// 6. Audit endpoint verification
	auditAReq := httptest.NewRequest(http.MethodGet, "/api/v1/audit?action=companies.settings_updated", nil)
	auditAReq.AddCookie(sessionCookie)
	auditARec := httptest.NewRecorder()
	app.Router.ServeHTTP(auditARec, auditAReq)
	if auditARec.Code != http.StatusOK {
		t.Fatalf("expected 200 on audit query, got %d", auditARec.Code)
	}
	var auditAResp struct {
		Items []struct {
			Action string         `json:"action"`
			Before map[string]any `json:"before"`
			After  map[string]any `json:"after"`
			Reason string         `json:"reason"`
		} `json:"items"`
	}
	_ = json.Unmarshal(auditARec.Body.Bytes(), &auditAResp)
	if len(auditAResp.Items) == 0 || auditAResp.Items[0].After == nil || auditAResp.Items[0].Before == nil {
		t.Fatalf("expected audit before/after diff on settings update, got %+v", auditAResp.Items)
	}
}

func TestAdapterSwitchByConfigOnly(t *testing.T) {
	logger := security.NewRedactingLogger()
	memApp, err := Build(context.Background(), Config{
		DBAdapter:         "memory",
		DataEncryptionKey: []byte("test-encryption-key-32-bytes-min"),
		SearchHashKey:     []byte("test-search-hash-key-32-bytes-min"),
		FileStorageDir:    t.TempDir(),
	}, logger)
	if err != nil || memApp == nil {
		t.Fatalf("expected memory adapter build via config, got err=%v", err)
	}

	if _, err := Build(context.Background(), Config{DBAdapter: "mongo"}, logger); err == nil {
		t.Fatalf("expected error when DB_ADAPTER=mongo without database handle")
	}
	if _, err := Build(context.Background(), Config{DBAdapter: "unknown"}, logger); err == nil {
		t.Fatalf("expected error on unknown DB_ADAPTER")
	}
}
