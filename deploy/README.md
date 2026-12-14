# GoDaddy Node.js 22 Hosting — Deployment & Update Guide

This guide explains how to build, upload, configure, verify, update, and troubleshoot the **Workspace / Smart Attendance** web application on **GoDaddy Node.js Hosting (Node.js 22)**.

---

## 1. GoDaddy Hosting Plan & Runtime Check

1. Confirm your GoDaddy hosting plan supports **Node.js 22** (see `"engines": { "node": ">=22 <23" }` in `package.json`).
2. Confirm you have one active Node.js application slot plus either:
   - **GoDaddy Managed MySQL** (or external MySQL 8), **or**
   - Your existing cloud **PostgreSQL** or **MongoDB** database.
3. Keep note of GoDaddy's **outbound IP address** (needed later if an external firewall/cloud database uses an IP allow-list).

---

## 2. Build the Dual Production Zip Packages (`hrms-full` + `hrms-static`)

Run the packaging script locally (works on Windows, macOS, Linux, and the AI Studio terminal):

```bash
npm run package:web
```

Or pass a subpath / API server URL for static cPanel deployments:

```bash
BASE_PATH=/hrms/ API_BASE_URL=https://hrms-api.your-domain.com DEFAULT_COMPANY_CODE=TDC npm run package:web
```

What `deploy/build-package.mjs` produces directly inside top-level `web-app/` (retaining the latest 3 of each, beside `web-app/README.txt`):
1. **`web-app/hrms-full-v{version}.zip`** — Full Node.js 22 server + frontend (`dist/`, `dist-server/server.mjs`, `dist-server/migrate.mjs`, `package.json` with `"build"` + `"start"` + `"engines"`, `migrations/`, `public/`, `config.json`, `VERSION`, lockfile).
2. **`web-app/hrms-static-v{version}.zip`** — Static-only frontend bundle for cPanel / Apache (`index.html`, `assets/`, `config.json`, `.htaccess`, `manifest.webmanifest`, `sw.js`, `favicon.ico` — zero server code, zero secrets).

You can also click **Build web package** and download either archive directly inside **Settings > System Updates > Deployment** (SuperAdmin only) without opening a terminal.

Secrets (`.env*`, `*.key`, `*.pem`, `.smart-attendance*`, `mobile/`, `node_modules/`, Go sources, `Dockerfile`, and local DB files) are strictly excluded and cause a hard abort if detected.

---

## 3. Initial Upload & Server Setup on GoDaddy / cPanel

### Option A: GoDaddy Node.js Hosting (`hrms-full-v{version}.zip`)
1. **Upload the ZIP**:
   - Open your GoDaddy Hosting Control Panel -> **File Manager** (or upload via SFTP) into your Node.js app root folder.
   - Upload `web-app/hrms-full-v{version}.zip` and extract it directly into the app root so `package.json`, `dist/`, and `dist-server/` sit at the app root.
2. **Install Production Dependencies**:
   - In the GoDaddy Node.js App panel, click **Install Packages** (or via SSH run `npm install --omit=dev`).
   - Note: `sharp` is optional. If native compilation fails on shared hosting, `npm install --omit=dev --omit=optional` succeeds cleanly and the server falls back to pure-JS image validation without crashing.
3. **Set Entrypoint & Startup Command**:
   - Node.js version: **22**
   - Startup file / Start command: `dist-server/server.mjs` (or `npm start`, which executes `node dist-server/server.mjs`)
   - The server automatically binds `0.0.0.0` on `process.env.PORT` (never a fixed port) and enables Express `trust proxy`.

### Option B: cPanel Static Folder (`hrms-static-v{version}.zip`)
1. Host `hrms-full` on your API subdomain (e.g. `https://hrms-api.your-domain.com`) with `ALLOWED_ORIGINS=https://your-domain.com` and `COOKIE_DOMAIN=.your-domain.com`.
2. Build with `BASE_PATH=/hrms/` and `API_BASE_URL=https://hrms-api.your-domain.com`.
3. Extract `web-app/hrms-static-v{version}.zip` inside `/public_html/hrms/`. Edit `config.json` directly on cPanel anytime if `apiBaseUrl` or `defaultCompanyCode` changes — no rebuild needed.

---

## 4. Configure Environment Variables

In GoDaddy Hosting -> Node.js App -> **Environment Variables**, add the variables documented in [`deploy/.env.production.example`](./.env.production.example):

| Variable | Required | Purpose |
| --- | --- | --- |
| `NODE_ENV` | Yes | Set to `production` |
| `PUBLIC_APP_URL` | Yes | Public `https://` URL where browsers and mobile clients connect |
| `SESSION_SECRET` | Yes | 64-char random hex string for session/cookie security |
| `ENCRYPTION_KEY` | Yes | 64-char random hex string (AES-256 key for encrypted DB/SMTP/Vault secrets) |
| `SEARCH_HASH_KEY` | Yes | 64-char random hex string for deterministic hashed lookups |
| `DB_ADAPTER` | Yes | `mysql`, `postgres`, or `mongo` |
| `MYSQL_HOST` / `MYSQL_PORT` / `MYSQL_DATABASE` / `MYSQL_USER` / `MYSQL_PASSWORD` / `MYSQL_TLS` | If MySQL | GoDaddy Managed MySQL (or external MySQL) credentials; or provide `DATABASE_URL=mysql://...` |
| `POSTGRES_HOST` / `POSTGRES_PORT` / `POSTGRES_DATABASE` / `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_TLS` | If Postgres | Cloud PostgreSQL credentials; or provide `DATABASE_URL=postgres://...` |
| `REDIS_URL` | Optional | Managed Redis URI if available (safe fallback if omitted) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_SECURE` | Recommended | Default SMTP settings for password resets and notifications |
| `REQUIRE_AUTH` | Yes | Set to `true` in production |
| `COOKIE_SECURE` | Yes | Set to `true` behind HTTPS |
| `ENABLE_SETUP_WIZARD` | First boot | `true` on initial empty database; locks automatically after creating the first SuperAdmin |

> **Important Security Warning on File Persistence & `public/assets`**:
> Anything that must survive redeployments (company data, attendance, employee uploads, backups, and release metadata) **must** live in your Database or the **Document Vault**. Local container/app folders can be wiped on restart or redeploy. Only place intentionally public static branding inside `public/assets` — **every file in `public/assets` is directly reachable by anyone on the internet without authentication**.

---

## 5. Start, Verify Preview & Complete First-Run Setup

1. Restart the Node.js app from GoDaddy Control Panel.
2. Open the GoDaddy preview URL:
   - Check `GET https://<preview-url>/healthz` -> verify HTTP `200`, `version`, `database.connected: true`, and `database.schemaVersion`.
   - Open `https://<preview-url>/` -> on a brand-new empty database, migrations and baseline schema record automatically, and the **First-Run Setup Wizard** opens so you can create the first **SuperAdmin** securely (using the one-time setup token printed to server logs, or set `SETUP_TOKEN` in env vars).
   - You can also manage or switch between GoDaddy Managed MySQL and your external cloud database anytime from **Settings -> Data Connections**.

---

## 6. Domain, SSL & Post-SSL Checklist

Once your custom domain and SSL certificate are active on GoDaddy:

1. Update `PUBLIC_APP_URL` in GoDaddy Environment Variables to your final `https://yourdomain.com` URL and restart the app.
2. Verify **System -> Updates -> Deployment** displays the updated `PUBLIC_APP_URL`, App Version, Node Version, Database Engine, and Build Date.
3. If you use external integrations (e.g., Google Drive / OneDrive Document Vault callbacks or OAuth), update authorized redirect URIs to `https://yourdomain.com/...`.
4. Rebuild or point the Android mobile client (`mobile/`) to the new `PUBLIC_APP_URL`.
5. If connecting from GoDaddy Node.js to an external database or Redis host (e.g., Supabase, Neon, RDS, MongoDB Atlas), add **GoDaddy's outbound IP address** to that database's IP allow-list.

---

## 7. Updating & Rolling Back

### Deploying a New Version
1. Create an encrypted backup in **Admin -> System -> Updates** first.
2. Locally run `npm run package:web` after bumping `"version"` in `package.json` and `VERSION`.
3. Upload and extract the new `workspace-web-v{newVersion}-{date}.zip` over the app folder (keep your GoDaddy Environment Variables unchanged).
4. Run `npm install --omit=dev` if dependencies changed, then restart the Node.js process.
5. Because your existing database already has an older schema baseline, the app starts safely in **Maintenance Mode** (Task D5d): sign in as **SuperAdmin** and click **Run migrations** in **System -> Updates** (or run `npm run migrate -- up` via SSH) to apply pending migrations cleanly and exit maintenance mode.

### Rolling Back
1. Open **Admin -> System -> Updates -> Rollback** (within the N-1 window) or restore the pre-update encrypted backup if needed.
2. Re-extract the previous release zip and restart the Node.js process.

---

## 8. Troubleshooting

| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| **Install / Build failed (`sharp` / `node-gyp`)** | Shared hosting lacks C++ build tools for native image addons | Run `npm install --omit=dev --omit=optional`; `sharp` is optional and the server uses pure-JS validation fallback cleanly. |
| **502 Bad Gateway** | Process crashed on startup, wrong startup file, or server ignored `process.env.PORT` | Check Node version is **22**, startup entrypoint is `dist-server/server.mjs`, inspect GoDaddy stderr logs, and verify `/healthz`. |
| **Cannot reach database (`DB_UNREACHABLE`)** | Wrong MySQL/Postgres credentials, TLS mismatch, or external DB firewall | Verify `MYSQL_*` / `POSTGRES_*` / `DATABASE_URL`, set `MYSQL_TLS` / `POSTGRES_TLS` properly, and allow-list GoDaddy's outbound IP on external cloud DBs. |
| **Missing environment variable / Login cookie rejected** | `SESSION_SECRET`, `ENCRYPTION_KEY`, or `PUBLIC_APP_URL` unset or mismatched | Verify all required variables in GoDaddy Panel, ensure `COOKIE_SECURE=true` only over HTTPS, and restart Node.js app after saving env vars. |
| **Wrong port in logs or EADDRINUSE** | `PORT` variable misconfigured in custom environment | Remove any hardcoded port override and let GoDaddy inject `process.env.PORT`. Never bind a fixed port in `.env`. |
