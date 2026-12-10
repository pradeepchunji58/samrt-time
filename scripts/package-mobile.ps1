<#
.SYNOPSIS
    Package the Smart Attendance Android APK, verify signing, generate checksums & version.json, and bundle into mobile/dist/
.DESCRIPTION
    Reads version from mobile/pubspec.yaml and PUBLIC_APP_URL (parameter, env var, or mobile/app.env),
    compiles Flutter release APK with --dart-define=API_BASE_URL=..., generates SHA-256 checksum,
    version.json, and bilingual install notes, and writes smart-attendance-android-v{version}.zip
    to both mobile/dist/ and server/downloads/.
#>

param(
    [string]$PublicAppUrl = $env:PUBLIC_APP_URL,
    [string]$MobileDir = "$PSScriptRoot\..\mobile",
    [switch]$RequireKeystore
)

$ErrorActionPreference = "Stop"

# Fall back to mobile/app.env (written automatically when Web UI saves PUBLIC_APP_URL)
$appEnvPath = Join-Path $MobileDir "app.env"
if (-not $PublicAppUrl -and (Test-Path $appEnvPath)) {
    foreach ($line in Get-Content $appEnvPath) {
        if ($line -match "^\s*PUBLIC_APP_URL\s*=\s*(.+?)\s*$") {
            $PublicAppUrl = $matches[1].Trim('"').Trim("'")
            break
        }
    }
}

if (-not $PublicAppUrl) {
    Write-Error "PUBLIC_APP_URL is required. Pass -PublicAppUrl 'https://your-host', set `$env:PUBLIC_APP_URL, or configure it in Company Settings."
    exit 1
}

$PublicAppUrl = $PublicAppUrl.Trim().TrimEnd('/')
Write-Host "Packaging Smart Attendance Android App for API_BASE_URL: $PublicAppUrl" -ForegroundColor Cyan

Set-Location $MobileDir

if (-not (Test-Path "pubspec.yaml")) {
    Write-Error "pubspec.yaml not found in mobile directory!"
    exit 1
}

# Check release signing configuration (mobile/android/key.properties)
$keyPropsPath = Join-Path $MobileDir "android\key.properties"
if (-not (Test-Path $keyPropsPath)) {
    if ($RequireKeystore) {
        Write-Error "Missing mobile/android/key.properties. See docs/MOBILE_BUILD.md for keytool & signing setup."
        exit 1
    } else {
        Write-Warning "mobile/android/key.properties not found; Gradle will use default signing config. See docs/MOBILE_BUILD.md for release keystore setup."
    }
}

# Read version from pubspec.yaml
$pubspecContent = Get-Content "pubspec.yaml" -Raw
if ($pubspecContent -match "(?m)^version:\s*([0-9]+\.[0-9]+\.[0-9]+)(?:\+([0-9]+))?") {
    $version = $matches[1]
    $buildNumber = if ($matches[2]) { [int]$matches[2] } else { 1 }
} else {
    $version = "1.0.0"
    $buildNumber = 1
}

Write-Host "Detected mobile app version: $version ($buildNumber)" -ForegroundColor Green

# Flutter build
Write-Host "Running flutter clean..." -ForegroundColor Yellow
flutter clean

Write-Host "Running flutter pub get..." -ForegroundColor Yellow
flutter pub get

Write-Host "Building release APK with --dart-define=API_BASE_URL=$PublicAppUrl..." -ForegroundColor Yellow
flutter build apk --release "--dart-define=API_BASE_URL=$PublicAppUrl"

$apkSource = "build\app\outputs\flutter-apk\app-release.apk"
if (-not (Test-Path $apkSource)) {
    $apkSource = "build\app\outputs\apk\release\app-release.apk"
}
if (-not (Test-Path $apkSource)) {
    Write-Error "Release APK build failed or output not found at build\app\outputs\flutter-apk\app-release.apk"
    exit 1
}

$distDir = Join-Path $MobileDir "dist"
if (-not (Test-Path $distDir)) {
    New-Item -ItemType Directory -Path $distDir | Out-Null
}

$stageDir = Join-Path $distDir "_stage"
if (Test-Path $stageDir) {
    Remove-Item $stageDir -Recurse -Force
}
New-Item -ItemType Directory -Path $stageDir | Out-Null

$apkName = "smart-attendance-v$version.apk"
$apkStageDest = Join-Path $stageDir $apkName
$apkDistDest = Join-Path $distDir $apkName
Copy-Item $apkSource $apkStageDest -Force
Copy-Item $apkSource $apkDistDest -Force

$sha256 = (Get-FileHash -Path $apkStageDest -Algorithm SHA256).Hash.ToLower()
"$sha256  $apkName" | Out-File -FilePath (Join-Path $stageDir "SHA256SUMS.txt") -Encoding ascii
"$sha256  $apkName" | Out-File -FilePath (Join-Path $distDir "SHA256SUMS.txt") -Encoding ascii

$dateUtc = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$dateShort = $dateUtc.Substring(0, 10)
$apkSize = (Get-Item $apkStageDest).Length

$versionJsonObj = [PSCustomObject]@{
    appName               = "Smart Attendance"
    version               = $version
    buildNumber           = $buildNumber
    date                  = $dateShort
    builtAtUtc            = $dateUtc
    minimumAndroidVersion = "6.0 (API 23)"
    minimumAppVersion     = $version
    publicAppUrl          = $PublicAppUrl
    apiBaseUrl            = $PublicAppUrl
    downloadEndpoint      = "$PublicAppUrl/api/v1/mobile/download"
    apkFileName           = $apkName
    apkIncluded           = $true
    apkSizeBytes          = $apkSize
    apkSha256             = $sha256
}
$versionJsonObj | ConvertTo-Json -Depth 5 | Out-File -FilePath (Join-Path $stageDir "version.json") -Encoding utf8
$versionJsonObj | ConvertTo-Json -Depth 5 | Out-File -FilePath (Join-Path $distDir "version.json") -Encoding utf8

$readmeContent = @"
# Smart Attendance Android Package (v$version+$buildNumber)

- Built At (UTC): $dateUtc
- Hosted Server URL: $PublicAppUrl
- Minimum Android: 6.0 (API 23)
- APK SHA-256: $sha256

## Install Instructions (English)
1. Extract this ZIP archive.
2. Open $apkName on your Android device and allow installing from this source if prompted.
3. Open Smart Attendance, enter your Company Code, Employee ID (or email/username), and password.

## تعليمات التثبيت (العربية)
1. قم بفك ضغط هذا الملف.
2. افتح ملف $apkName على جهاز الأندرويد وفعّل السماح بالتثبيت من هذا المصدر عند الطلب.
3. افتح التطبيق وأدخل رمز الشركة والرقم الوظيفي (أو البريد الإلكتروني) وكلمة المرور.
"@
$readmeContent | Out-File -FilePath (Join-Path $stageDir "INSTALL_README.md") -Encoding utf8

$zipName = "smart-attendance-android-v$version.zip"
$zipPath = Join-Path $distDir $zipName
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $zipPath)
Remove-Item $stageDir -Recurse -Force

$zipSha256 = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLower()
"$zipSha256  $zipName`n$sha256  $apkName" | Out-File -FilePath (Join-Path $distDir "SHA256SUMS.txt") -Encoding ascii

# Mirror to server/downloads/ for GET /api/v1/mobile/download
$serverDownloadDir = "$PSScriptRoot\..\server\downloads"
if (-not (Test-Path $serverDownloadDir)) {
    New-Item -ItemType Directory -Path $serverDownloadDir | Out-Null
}
Copy-Item $zipPath (Join-Path $serverDownloadDir $zipName) -Force

Write-Host "Successfully packaged Android app to mobile/dist/$zipName (SHA-256: $zipSha256)" -ForegroundColor Green
