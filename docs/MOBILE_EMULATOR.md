# Mobile Emulator (`Settings > Mobile Emulator`)

The built-in Mobile Emulator is a **React replica** of the employee mobile screens (`Tasks M2, C4, C5, C6`) wired directly to the live `/api/v1/mobile/*` endpoints for API and business-logic verification before building the Flutter binary. It cannot execute Flutter/Dart code inside the browser.

## 1. Copying the Mobile UI into a Separate Project

All mobile UI code is strictly isolated inside `/src/mobile-ui/` with zero imports from the rest of the web portal (only `react`, `lucide-react`, and internal relative paths).

Copy the entire `/src/mobile-ui/` directory:

- `/src/mobile-ui/index.ts` — public barrel export (`MobileAppReplica`, `MobileApiClient`, `resolveMobileDeepLink`, tokens & types)
- `/src/mobile-ui/types.ts` — mobile screen/session/API types
- `/src/mobile-ui/tokens.ts` — Android (Material 3) & iOS (Cupertino) theme tokens, light/dark colors, and text scaling
- `/src/mobile-ui/strings.ts` — localized English (`en`) and Arabic (`ar` RTL) screen copy
- `/src/mobile-ui/client.ts` — standalone HTTP client with cURL generator and `x-mobile-emulator: 1` header tagging
- `/src/mobile-ui/MobileAppReplica.tsx` — generic Android punch-hole / iOS dynamic-island phone shell, navigation bars, and deep-link router
- `/src/mobile-ui/screens/`:
  - `LoginScreen.tsx`
  - `HomeScreen.tsx`
  - `AttendanceScreen.tsx`
  - `HistoryScreen.tsx`
  - `DocumentsScreen.tsx`
  - `ProfileScreen.tsx`
  - `AppealsScreen.tsx`
  - `NotificationsScreen.tsx`

## 2. Mobile & Emulator API Endpoints

| Purpose | Method & Path | Notes |
| --- | --- | --- |
| Company branding / mobile flags | `GET /api/v1/mobile/config?companyCode=...` | Public discovery |
| Employee mobile login | `POST /api/v1/mobile/auth/login` | Returns Bearer token |
| Logout mobile session | `POST /api/v1/mobile/auth/logout` | Requires Bearer token |
| Profile header & site | `GET /api/v1/mobile/me` | Also `PUT /api/v1/mobile/me/language` |
| Today schedule & summary | `GET /api/v1/mobile/home` | Shift, worked mins, today punches |
| Geofence pre-check | `POST /api/v1/mobile/punch/precheck` | Uses injected test lat/lng/accuracy |
| Check-in / Check-out punch | `POST /api/v1/mobile/punch` | Sends `x-mobile-emulator: 1` & `isEmulator: true` |
| Monthly calendar history | `GET /api/v1/mobile/calendar?month=YYYY-MM` | Daily attendance & totals |
| My Documents & upload | `GET /api/v1/mobile/documents`, `POST /api/v1/mobile/profile/documents` | Streams via `/api/v1/mobile/files/:id` |
| Profile edit & submit | `GET /api/v1/mobile/profile`, `PUT /api/v1/mobile/profile` | Required fields & HR feedback |
| Attendance appeals | `GET /api/v1/mobile/appeals`, `POST /api/v1/mobile/appeals` | Past work-date appeal submission |
| Notifications | `GET /api/v1/mobile/notifications`, `POST /api/v1/mobile/notifications/read` | Unread badge & mark-read |
| Emulator context (Portal) | `GET /api/v1/mobile/emulator/context?companyCode=...` | Requires `mobile_emulator:use` permission |
| DEMO one-click login (Portal) | `POST /api/v1/mobile/emulator/demo-login` | Restricted to `isDemo=true` companies |

## 3. Emulator Safety Controls

- **RBAC (`mobile_emulator:use`)**: Only roles granted `Use mobile emulator` (default: `SuperAdmin` and `CompanyAdmin`) can access `/settings/mobile-emulator` or `/api/v1/mobile/emulator/*`.
- **Test Punch Tagging & Reporting**: Emulator punches carry `source: "emulator"`, `sourceLabel: "Emulator (test)"`, and `isEmulator: true`. They are excluded from attendance reports and payroll calculations unless `allowEmulatorPunches` is enabled on the company (default `true` only for `DEMO`).
- **Mocked Location Guard**: Real mobile punches with `mockedLocation: true` are rejected with HTTP `403 MOCKED_LOCATION_REJECTED`. Emulator-tagged requests allow testing mocked-location risk flags safely.
- **No Browser GPS**: The emulator never accesses `navigator.geolocation`; all coordinates come strictly from the Test Location controls.
