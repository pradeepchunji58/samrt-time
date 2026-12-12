<#
.SYNOPSIS
    Package the Smart Attendance Android APK into an APK-only distribution ZIP in mobile/dist/
.DESCRIPTION
    Reads version from mobile/pubspec.yaml and PUBLIC_APP_URL (parameter, env var, mobile/app.env,
    or default https://tdc-work.ai.studio), compiles the Flutter release APK with
    --dart-define=API_BASE_URL=..., and creates smart-attendance-android-v{version}.zip containing
    ONLY smart-attendance-v{version}.apk (no checksum, version, or README files inside).
#>

param(
    [string]$PublicAppUrl = $env:PUBLIC_APP_URL,
    [string]$MobileDir = "$PSScriptRoot\..\mobile",
    [switch]$RequireKeystore
)

$ErrorActionPreference = "Stop"
$DefaultPublicAppUrl = "https://tdc-work.ai.studio"

# Fall back to mobile/app.env, then default PUBLIC_APP_URL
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
    $PublicAppUrl = $DefaultPublicAppUrl
}

$PublicAppUrl = $PublicAppUrl.Trim().TrimEnd('/')
Write-Host "Packaging Smart Attendance Android APK for API_BASE_URL: $PublicAppUrl" -ForegroundColor Cyan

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

# Stage ONLY the APK file inside the ZIP archive
$apkName = "smart-attendance-v$version.apk"
$apkStageDest = Join-Path $stageDir $apkName
Copy-Item $apkSource $apkStageDest -Force

$zipName = "smart-attendance-android-v$version.zip"
$zipPath = Join-Path $distDir $zipName
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $zipPath)
Remove-Item $stageDir -Recurse -Force

$dateUtc = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$zipSizeBytes = (Get-Item $zipPath).Length
$zipSha256 = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLower()

Write-Host "Successfully built APK-only archive: mobile/dist/$zipName" -ForegroundColor Green
Write-Host "  Entry inside ZIP : $apkName"
Write-Host "  Version          : $version"
Write-Host "  Date (UTC)       : $dateUtc"
Write-Host "  Size (bytes)     : $zipSizeBytes"
Write-Host "  ZIP SHA-256      : $zipSha256"
Write-Host "Next: Upload mobile/dist/$zipName in Settings > Mobile Application (or place in public/downloads/ as fallback)." -ForegroundColor Cyan
