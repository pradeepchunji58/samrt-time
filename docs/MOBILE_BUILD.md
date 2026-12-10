# Smart Attendance Android Build & Packaging Guide

This guide describes how to configure `PUBLIC_APP_URL`, sign the release APK with your keystore, and build the distributable `smart-attendance-android-v{version}.zip` package.

---

## 1. Set Your Hosted Production URL (`PUBLIC_APP_URL`)

You can configure the hosted website URL in two ways:
1. **Web Portal (`Settings > Company Profile`)**: Enter the **Hosted Production URL (`PUBLIC_APP_URL`)** and click **Save URL & Build Android ZIP**. This saves the server setting, writes `mobile/app.env`, updates all company QR codes and deep links, and produces the ZIP at `mobile/dist/` & `GET /api/v1/mobile/download`.
2. **Environment / `mobile/app.env`**: Copy `mobile/app.env.example` to `mobile/app.env` and set:
   ```env
   PUBLIC_APP_URL=https://attendance.yourcompany.com
   API_BASE_URL=https://attendance.yourcompany.com
   ```

The Flutter app reads `--dart-define=API_BASE_URL=...` at compile time and connects directly to `/api/v1/mobile/config?company=CODE` without showing an extra Server URL setup screen. For testing only, tapping the company logo **5 times** in **Profile & Settings** opens a developer server URL override dialog.

---

## 2. Create Your Release Keystore (Never Committed)

Generate a signing keystore locally (one-time setup):
```bash
keytool -genkey -v -keystore release-key.jks -keyalg RSA -keysize 2048 -validity 10000 -alias smart-attendance
```

Create `mobile/android/key.properties` (ignored by `.gitignore`):
```properties
storePassword=your_keystore_password
keyPassword=your_key_password
keyAlias=smart-attendance
storeFile=../release-key.jks
```

Verify `mobile/android/app/build.gradle` references `key.properties` for release signing when present.

---

## 3. Build & Zip Locally on Windows (PowerShell)

Run from the repository root:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\package-mobile.ps1 -PublicAppUrl "https://attendance.yourcompany.com"
```

Outputs placed in `mobile/dist/` (and mirrored to `server/downloads/`):
- `smart-attendance-android-v{version}.zip` containing:
  - `smart-attendance-v{version}.apk`
  - `SHA256SUMS.txt`
  - `version.json`
  - `INSTALL_README.md` (English & Arabic installation steps)

---

## 4. Automated CI Packaging (GitHub Actions)

Trigger **Workflow: Build & Package Android APK** (`.github/workflows/mobile-android.yml`) via GitHub Actions `workflow_dispatch` with your hosted URL (or configure repository variable `PUBLIC_APP_URL` + optional signing secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_PASSWORD`, `ANDROID_KEY_ALIAS`).
