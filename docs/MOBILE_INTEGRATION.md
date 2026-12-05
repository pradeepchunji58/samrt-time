# Mobile API Integration Guide (`/api/v1/mobile`)

This guide documents the mobile REST API integrated into the Smart Attendance server for native employee apps (Flutter Android & iOS) and REST clients.

---

## 1. Authentication Model (No JWT, No Google, No SSO)

- **Credentials**: Employees log in using the exact same credentials as the web portal (`companyCode` + `employeeId` or email + `password`). `companyCode` is optional if the server hostname/URL resolves the tenant company (e.g., subdomain slug) or falls back to the configured default company.
- **Opaque Device Session Tokens**:
  - `POST /api/v1/mobile/auth/login` generates a cryptographically random 32-byte opaque token returned once to the mobile client (`token`).
  - **Only the SHA-256 hash (`tokenHash`)** is stored server-side and linked to the registered `deviceId`, `platform`, `appVersion`, and `sessionKind: "mobile"`.
  - Raw tokens, token hashes, passwords, National IDs, and raw GPS coordinates are never printed in application logs or audit payloads.
- **Long Idle Expiry & Revocation**:
  - Sliding idle expiration: **90 days** (`expiresInSeconds: 7776000`), automatically extended on authenticated requests up to a 365-day absolute limit.
  - **Single-device logout**: `POST /api/v1/mobile/auth/logout` revokes **only** the calling device session (web sessions and other mobile devices remain signed in).
  - **HR / Admin revocation**: HR and Company Admins can list and revoke any employee device session via `GET /api/v1/employees/:employeeId/sessions` and `DELETE /api/v1/employees/:employeeId/sessions/:sessionId`.
- **Forced Password Change**:
  - Accounts flagged with `mustChangePassword: true` receive `mustChangePassword: true` in login and `/me` responses, and all protected endpoints except `/auth/change-password`, `/auth/logout`, `/me`, and `/me/language` return `403 PASSWORD_CHANGE_REQUIRED` until updated via `POST /api/v1/mobile/auth/change-password`.

---

## 2. Endpoint Reference

All paths are relative to `/api/v1/mobile`. Protected endpoints require `Authorization: Bearer <opaque-token>`.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/config` | Public | Verify pasted server URL / QR code: returns `companyName`, `companyNameAr`, `logoUrl`, `supportedLanguages` (`["en","ar"]`), `minimumAppVersion`. Accepts optional `?companyCode=` or `X-Company-Code`. |
| `POST` | `/auth/login` | Public (rate-limited) | Log in with `companyCode?`, `employeeId`, `password`, `deviceId`, `deviceLabel`, `platform`, `appVersion`. |
| `POST` | `/auth/logout` | Bearer | Revoke only the calling device session. |
| `POST` | `/auth/change-password` | Bearer | Change temporary/current password against company `signInPolicy`. |
| `GET` | `/me` | Bearer | Returns `photoUrl`, `nameEn`, `nameAr`, `designation`, `department`, `site`, `employeeId`, `languagePreference`, `mustChangePassword`. |
| `PUT` | `/me/language` | Bearer | Persist `"en"` or `"ar"` language preference. |
| `GET` | `/home` | Bearer | Today's local date, assigned shift, `scheduledCheckIn`, `scheduledCheckOut`, status (`On time`, `Late`, `Early`, `Absent`, `Leave`, `Holiday`, `Weekly off`), `actualPunches`, and `zoneStatus`. |
| `GET` | `/calendar?month=YYYY-MM` | Bearer | Per-day `status`, `firstIn`, `lastOut`, `workedMinutes`, plus month `totals` (`present`, `absent`, `late`, `leave`, `holiday`). |
| `GET` | `/zones` | Bearer | Assigned work site and active geofence zones for today (`shape`, `centerLat`, `centerLng`, `radiusMeters`, `vertices`, `entryRule`, `accuracyLimitMeters`). |
| `POST` | `/punch/precheck` | Bearer | Non-mutating check of `latitude`, `longitude`, `accuracy` returning `inside`, `outside`, `distanceToNearestEdgeMeters`, `accuracyOk`, `allowed`, `reasonRequired`, `fieldActivityRequired`, `fieldActivityCategories`, and `message`. |
| `POST` | `/punch` | Bearer | Server-authoritative punch (`type`: `check-in` or `check-out`, `latitude`, `longitude`, `accuracy`, `deviceTime`, `deviceId`, `mockedLocation`, `idempotencyKey`, `fieldActivityCategory?`, `fieldActivityComment?`, `fieldActivityAttachmentName?`, `fieldActivityAttachmentDataUrl?`). |
| `GET` | `/notifications` | Bearer | List user notifications and `unreadCount`. |
| `POST` | `/notifications/read` | Bearer | Mark specific `ids` or `all: true` notifications as read. |
| `POST` | `/notifications/push-token` | Bearer | Register/update `pushToken`, `deviceId`, `platform`, `appVersion` on the active mobile session. |
| `GET` | `/profile` | Bearer | Configurable `requiredFields`, `requiredDocuments`, `photoSettings`, `photoStatus`, current `fields`, `customFields`, `documents`, `submissionStatus`, and `hrComments`. |
| `PUT` | `/profile` | Bearer | Save draft (`submit: false`) or submit (`submit: true`) profile changes into the HR approval workflow. |
| `POST` | `/profile/photo` | Bearer | Standard R6 automatic profile photo pipeline (`previewOnly`, `consentAccepted`, `adjustments: { zoom, offsetX, offsetY, rotationDeg, brightness }`) returning quality checks, before/after preview, and 600x750 white-background processed portrait (or `"photo needs review"` placeholder). |
| `POST` | `/profile/photo/reprocess` | Bearer | Reprocess employee's saved original private photo with adjusted zoom/pan/rotation/brightness. |
| `POST` | `/profile/documents` | Bearer | Upload private profile photo or required ID document (allowed MIME types: `image/jpeg`, `image/png`, `image/webp`, `application/pdf`; max **5 MB**). |
| `GET` | `/files/:fileId` | Bearer | Download private profile photo or document (original photo restricted strictly to employee + HR/Admin; processed portrait tenant/project-scoped; `placeholder` returns placeholder SVG). |

---

## 3. Server-Authoritative Geofence & Punch Semantics

1. **Precheck vs Punch**: `POST /punch/precheck` computes distance and eligibility without creating punches or audit logs. `POST /punch` is the sole authority:
   - Evaluates circle or polygon geometry, GPS accuracy threshold (`accuracyLimitMeters`), and entry rules (`block`, `allow_and_flag`, `require_reason_and_approval`).
   - Detects risk flags: `mocked_location_signal`, `impossible_travel_speed`, `clock_difference` (> 5 min skew), `new_device`, `low_accuracy`, and `outside_zone`.
   - **Field Activity Requests**: Outside-zone punches with `fieldActivityCategory` (`Field visit`, `Government office`, `Client site`, `Other`), comment, and optional attachment automatically create a review item for the configured approver (`ProjectManager` default) and notify both the employee and approver(s).
   - **Idempotency**: Duplicate requests sharing `idempotencyKey` replay the saved punch and current `dayRecord` with `deduplicated: true`.
   - **Responses**:
     - `201` `{ status: "accepted" }` — verified inside zone with zero risk flags.
     - `201` `{ status: "flagged" }` — recorded for review (`outside_zone` under `allow_and_flag`, outside with valid reason under `require_reason_and_approval`, or risk flag raised).
     - `422` `{ status: "reason-required" }` — outside `require_reason_and_approval` zone with missing/too-short reason.
     - `403` `{ status: "rejected" }` — outside `block` zone or blocked on low accuracy; **still logged to the immutable audit trail** (`attendance.mobile_punch_rejected`) and sends a notification.
   - Accepted/flagged punches update the immutable raw punch log, primary attendance records, daily attendance rules engine, daily workflow approval queue, and live monitoring headcount snapshot.

---

## 4. Quick End-to-End `curl` Walkthrough

```bash
# 1. Verify server URL & company branding
curl -s "http://localhost:3000/api/v1/mobile/config?companyCode=DEMO"

# 2. Log in with web portal employee account
TOKEN=$(curl -s -X POST "http://localhost:3000/api/v1/mobile/auth/login" \
  -H "Content-Type: application/json" \
  -d '{
    "companyCode": "DEMO",
    "employeeId": "EMP-001",
    "password": "<employee-password>",
    "deviceId": "pixel-9-001",
    "deviceLabel": "Pixel 9",
    "platform": "android"
  }' | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.token)")

# 3. Inspect today's home state and zones
curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/mobile/home"
curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/mobile/zones"

# 4. Precheck & authoritative check-in inside Riyadh Olaya HQ
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"latitude":24.7136,"longitude":46.6753,"accuracy":9}' \
  "http://localhost:3000/api/v1/mobile/punch/precheck"

curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "type": "check-in",
    "latitude": 24.7136,
    "longitude": 46.6753,
    "accuracy": 9,
    "deviceTime": "2026-12-02T05:30:00Z",
    "deviceId": "pixel-9-001",
    "mockedLocation": false,
    "idempotencyKey": "demo-mobile-001"
  }' \
  "http://localhost:3000/api/v1/mobile/punch"

# 5. Read monthly calendar and revoke only this device session
curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/mobile/calendar?month=2026-12"
curl -s -X POST -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/mobile/auth/logout"
```

---

## 5. Web Admin Onboarding, Standard Photo Pipeline & Approval Workflows

- **Company QR Code & Server URL (`CompanySettingsPage`)**: Renders a theme-tokenized inline SVG QR matrix encoding `${origin}/api/v1/mobile/config?companyCode=<CODE>` alongside a copyable URL and company code for employees, plus configurable `photoSettings` (`chinCropRatio`, `requireHrApproval`) and `attendanceWorkflow` (`approvalStages` 1 or 2, `fieldActivityApprover`).
- **Standard Portrait Pipeline (`EmployeesPage` & `PhotoPipelineModal`)**: Processes uploads (<= 2 MB) to 600 x 750 px on `#FFFFFF` behind `ImageProcessor` (`rembg` Compose sidecar with `SharpMatteProcessor` fallback, zero paid API keys), displays non-facial-recognition consent, and manages `"Photo needs review"` / `"Pending HR approval"`.
- **Daily Approvals & Field Activities (`AttendancePage`)**: Supports project-scoped Stage 1 (`ProjectAdmin`), bulk approve clean, Stage 2 (`ProjectManager`) period approval & payroll locking, return/reject, reasoned post-lock audit corrections, and Field Activity request review.

---

## 6. Flutter Employee Mobile App (`/mobile`)

- **Framework**: Flutter (Dart `>=3.3.0 <4.0.0` with null safety), light-theme-only (`ThemeMode.light`) with white surfaces, thin grey borders, green Today highlights, blue Swipe to Check In, red Swipe to Check Out & Logout, and full English / Arabic RTL localization (`lib/l10n/`).
- **Location Policy (R9)**: Both Check In and Check Out display a short `"Turn on location"` confirmation dialog before requesting OS location permission, capture a single high-accuracy fix (`LocationAccuracy.best`) without continuous tracking, and provide `"Test my location"` (`/punch/precheck`) on Home and Zones screens.
- **Standard Portrait Studio (R6)**: Header and Profile render consistent 4:5 white-background portraits (or `"Photo needs review"` placeholder fallback). Employees can retake with a face-guide overlay, zoom, move, rotate, adjust brightness, preview before/after, and resubmit.
- **Security**: Opaque device token stored strictly in Keychain / Android Keystore (`flutter_secure_storage`); optional biometric/PIN app lock hash stored securely on device; no JWT, Google Sign-In, or SSO.
- **Navigation**: `ServerUrlScreen` -> `LoginScreen` (and `ForcePasswordScreen` if flagged) -> `MainShell` (`HomeScreen`, `ZonesScreen`, `CalendarScreen`, `ProfileScreen`, plus `NotificationsScreen`).


