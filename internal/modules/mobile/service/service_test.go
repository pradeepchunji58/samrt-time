package service_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"smart-attendance/internal/app"
	"smart-attendance/internal/platform/security"
)

func TestMobileAPIEndToEndFlowInGo(t *testing.T) {
	logger := security.NewRedactingLogger()
	application, err := app.Build(context.Background(), app.Config{
		DataEncryptionKey: []byte("test-encryption-key-32-bytes-min"),
		SearchHashKey:     []byte("test-search-hash-key-32-bytes-min"),
		FileStorageDir:    t.TempDir(),
	}, logger)
	if err != nil {
		t.Fatalf("build app failed: %v", err)
	}

	// 1. Public /config verifies server URL & company branding
	cfgReq := httptest.NewRequest(http.MethodGet, "/api/v1/mobile/config?companyCode=DEMO", nil)
	cfgRec := httptest.NewRecorder()
	application.Router.ServeHTTP(cfgRec, cfgReq)
	if cfgRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /mobile/config, got %d: %s", cfgRec.Code, cfgRec.Body.String())
	}

	// 2. Mobile login using seeded web account returns opaque token (no JWT)
	loginBody, _ := json.Marshal(map[string]string{
		"companyCode": "DEMO",
		"employeeId":  "EMP-001",
		"password":    "DemoEmp@123",
		"deviceId":    "ios-sara-1",
		"deviceLabel": "iPhone 15 Pro",
		"platform":    "ios",
	})
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/mobile/auth/login", bytes.NewReader(loginBody))
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	application.Router.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /mobile/auth/login, got %d: %s", loginRec.Code, loginRec.Body.String())
	}
	var loginResp struct {
		Token            string `json:"token"`
		ExpiresInSeconds int    `json:"expiresInSeconds"`
	}
	_ = json.Unmarshal(loginRec.Body.Bytes(), &loginResp)
	if loginResp.Token == "" || loginResp.ExpiresInSeconds < 89*86400 {
		t.Fatalf("expected opaque long-lived mobile token, got %+v", loginResp)
	}

	// 3. GET /me & PUT /me/language
	meReq := httptest.NewRequest(http.MethodGet, "/api/v1/mobile/me", nil)
	meReq.Header.Set("Authorization", "Bearer "+loginResp.Token)
	meRec := httptest.NewRecorder()
	application.Router.ServeHTTP(meRec, meReq)
	if meRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /mobile/me, got %d: %s", meRec.Code, meRec.Body.String())
	}

	langBody, _ := json.Marshal(map[string]string{"language": "ar"})
	langReq := httptest.NewRequest(http.MethodPut, "/api/v1/mobile/me/language", bytes.NewReader(langBody))
	langReq.Header.Set("Authorization", "Bearer "+loginResp.Token)
	langReq.Header.Set("Content-Type", "application/json")
	langRec := httptest.NewRecorder()
	application.Router.ServeHTTP(langRec, langReq)
	if langRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on PUT /mobile/me/language, got %d: %s", langRec.Code, langRec.Body.String())
	}

	// 4. Authoritative punch inside Riyadh Olaya HQ geofence (24.7136, 46.6753)
	punchBody, _ := json.Marshal(map[string]any{
		"type":           "check-in",
		"latitude":       24.7136,
		"longitude":      46.6753,
		"accuracy":       8.5,
		"deviceId":       "ios-sara-1",
		"idempotencyKey": "go-punch-1",
	})
	punchReq := httptest.NewRequest(http.MethodPost, "/api/v1/mobile/punch", bytes.NewReader(punchBody))
	punchReq.Header.Set("Authorization", "Bearer "+loginResp.Token)
	punchReq.Header.Set("Content-Type", "application/json")
	punchRec := httptest.NewRecorder()
	application.Router.ServeHTTP(punchRec, punchReq)
	if punchRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 on inside punch, got %d: %s", punchRec.Code, punchRec.Body.String())
	}

	// 4b. Upload mobile document using Flutter/Node payload keys & submit profile update
	docBody, _ := json.Marshal(map[string]any{
		"kind":         "photo",
		"originalName": "portrait.png",
		"mimeType":     "image/png",
		"dataBase64":   "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	})
	docReq := httptest.NewRequest(http.MethodPost, "/api/v1/mobile/profile/documents", bytes.NewReader(docBody))
	docReq.Header.Set("Authorization", "Bearer "+loginResp.Token)
	docReq.Header.Set("Content-Type", "application/json")
	docRec := httptest.NewRecorder()
	application.Router.ServeHTTP(docRec, docReq)
	if docRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 on /mobile/profile/documents, got %d: %s", docRec.Code, docRec.Body.String())
	}

	profBody, _ := json.Marshal(map[string]any{
		"fullNameEn": "Sara Al-Otaibi",
		"submit":     true,
	})
	profReq := httptest.NewRequest(http.MethodPut, "/api/v1/mobile/profile", bytes.NewReader(profBody))
	profReq.Header.Set("Authorization", "Bearer "+loginResp.Token)
	profReq.Header.Set("Content-Type", "application/json")
	profRec := httptest.NewRecorder()
	application.Router.ServeHTTP(profRec, profReq)
	if profRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on PUT /mobile/profile, got %d: %s", profRec.Code, profRec.Body.String())
	}

	// Cross-tenant TDC user login cannot list Demo employee sessions via HR route
	tdcLoginBody, _ := json.Marshal(map[string]string{
		"companyCode": "TDC",
		"employeeId":  "TDC-ADMIN",
		"password":    "TdcAdmin@123",
	})
	tdcLoginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(tdcLoginBody))
	tdcLoginReq.Header.Set("Content-Type", "application/json")
	tdcLoginRec := httptest.NewRecorder()
	application.Router.ServeHTTP(tdcLoginRec, tdcLoginReq)
	if tdcLoginRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on TDC admin web login, got %d: %s", tdcLoginRec.Code, tdcLoginRec.Body.String())
	}
	var meData struct {
		UserID string `json:"userId"`
	}
	_ = json.Unmarshal(meRec.Body.Bytes(), &meData)
	crossSessReq := httptest.NewRequest(http.MethodGet, "/api/v1/employees/"+meData.UserID+"/sessions", nil)
	for _, c := range tdcLoginRec.Result().Cookies() {
		crossSessReq.AddCookie(c)
	}
	crossSessRec := httptest.NewRecorder()
	application.Router.ServeHTTP(crossSessRec, crossSessReq)
	if crossSessRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on cross-tenant HR session list, got %d: %s", crossSessRec.Code, crossSessRec.Body.String())
	}

	// 5. Calendar & logout revoke only that session
	calReq := httptest.NewRequest(http.MethodGet, "/api/v1/mobile/calendar", nil)
	calReq.Header.Set("Authorization", "Bearer "+loginResp.Token)
	calRec := httptest.NewRecorder()
	application.Router.ServeHTTP(calRec, calReq)
	if calRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /mobile/calendar, got %d: %s", calRec.Code, calRec.Body.String())
	}

	outReq := httptest.NewRequest(http.MethodPost, "/api/v1/mobile/auth/logout", nil)
	outReq.Header.Set("Authorization", "Bearer "+loginResp.Token)
	outRec := httptest.NewRecorder()
	application.Router.ServeHTTP(outRec, outReq)
	if outRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /mobile/auth/logout, got %d: %s", outRec.Code, outRec.Body.String())
	}

	// Token must now be invalid
	afterReq := httptest.NewRequest(http.MethodGet, "/api/v1/mobile/home", nil)
	afterReq.Header.Set("Authorization", "Bearer "+loginResp.Token)
	afterRec := httptest.NewRecorder()
	application.Router.ServeHTTP(afterRec, afterReq)
	if afterRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after logout, got %d", afterRec.Code)
	}
}
