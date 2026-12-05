# Smart Attendance Employee Mobile App (Flutter)

Cross-platform Flutter mobile client (Android & iOS, Dart null-safe) connecting directly to the Smart Attendance `/api/v1/mobile` API without JWT, Google Sign-In, or SSO.

## Features

- **Server URL & QR Onboarding (`ServerUrlScreen`)**: Paste the company server URL or scan the QR code from the Web Admin **Company Profile** page (`/config` verification with company name, logo, supported languages, and minimum version check).
- **Persistent Opaque Device Sessions (`LoginScreen`, `SecureSessionStore`)**: Logs in with company code (optional) + Employee ID + password, handles forced first-login password changes, stores the opaque session token encrypted in iOS Keychain / Android Keystore, opens straight to Home on subsequent launches, and supports optional Biometric + PIN app lock (`AppLockScreen`).
- **Home (`HomeScreen`)**: Avatar, localized name & designation, unread notification badge, green Today summary card (date, assigned shift, schedule, status, worked hours, zone status, punches), and Blue **Swipe to Check In** / Red **Swipe to Check Out** GPS punch slider with server-authoritative geofence verification and reason prompt dialog.
- **Zones (`ZonesScreen`)**: Visual circle & polygon geofence diagram (`CustomPaint`), zone entry rules/accuracy limits, and non-mutating **Check Current Location (Precheck)**.
- **Calendar (`CalendarScreen`)**: Monthly breakdown (`Present`, `Absent`, `Late`, `Leave`, `Holiday`), green Today highlight, and tap-to-inspect `firstIn`, `lastOut`, and `workedMinutes`.
- **Profile & Settings (`ProfileScreen`)**: Dynamic required fields and document uploads (MIME + 5 MB validation), HR submission status & comments timeline, English/Arabic RTL switcher synced via `PUT /me/language`, optional app lock toggle, and Red single-device **Log Out**.

## Running Locally

```bash
cd mobile
flutter pub get
flutter test
flutter run
```
