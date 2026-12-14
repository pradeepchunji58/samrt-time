WORKSPACE / SMART ATTENDANCE — WEB DEPLOYMENT PACKAGES (web-app/)
=======================================================================

Every build of `npm run package:web` (or "Build web package" in Settings >
System Updates > Deployment) generates TWO zip archives directly inside this
`web-app/` folder (keeping the latest 3 of each):

  1. hrms-full-v{version}.zip     -> Full Node.js 22 app (Frontend + API Server)
  2. hrms-static-v{version}.zip   -> Static-only Frontend for cPanel / Apache


WHICH PACKAGE SHOULD YOU PICK?
------------------------------
- Pick **hrms-full-v{version}.zip** when deploying to **GoDaddy Node.js Hosting**
  (or any Node.js 22 server) where one Node process serves both the frontend UI
  and the `/api` backend on `/` or at a subpath (`BASE_PATH=/hrms/`).
- Pick **hrms-static-v{version}.zip** when hosting the frontend in **cPanel /
  Apache** (for example `https://YOUR-DOMAIN/hrms/`) while the Node.js API
  server (`hrms-full`) runs on a subdomain such as `https://hrms-api.YOUR-DOMAIN`.

> Cookie & CORS note for split hosting (`hrms-static` + API subdomain):
> Keep both hosts under the SAME main domain (e.g. `app.yourdomain.com` and
> `hrms-api.yourdomain.com`), set `ALLOWED_ORIGINS=https://app.yourdomain.com`,
> `COOKIE_DOMAIN=.yourdomain.com`, and `COOKIE_SAMESITE=lax` on the API server.


=======================================================================
ONE-PAGE CHECKLIST A: FULL PACKAGE (hrms-full-v{version}.zip)
=======================================================================
1. [ ] Provision a Node.js 22 slot (GoDaddy Node.js Hosting / Cloud VM) + MySQL,
       PostgreSQL, or MongoDB database.
2. [ ] Upload `hrms-full-v{version}.zip` into your Node app root folder and extract
       so `package.json`, `dist/`, `dist-server/`, and `migrations/` are at root.
3. [ ] Run `npm install --omit=dev` (or click "Install Packages" in GoDaddy;
       if `sharp` fails without C++ tools, run `npm install --omit=dev --omit=optional`).
4. [ ] Configure Environment Variables (template: `deploy/.env.production.example`):
       - `NODE_ENV=production`
       - `PUBLIC_APP_URL=https://YOUR-DOMAIN` (include subpath if `BASE_PATH=/hrms/`)
       - `BASE_PATH=/` (or `/hrms/` if served under a subpath)
       - `SESSION_SECRET`, `ENCRYPTION_KEY`, `SEARCH_HASH_KEY` (64-hex random values)
       - `DB_ADAPTER=mysql|postgres|mongo` + DB credentials (or `DATABASE_URL`)
       - If serving `hrms-static` on another subdomain:
         `ALLOWED_ORIGINS`, `COOKIE_DOMAIN`, `COOKIE_SAMESITE=lax`
5. [ ] Set Node.js version to 22 and Startup File to `dist-server/server.mjs`
       (or Start Command `npm start`, listening automatically on `process.env.PORT`).
6. [ ] Start app -> verify `GET /healthz` returns `200 ok` -> open `/setup`
       (or `BASE_PATH`) to create the first SuperAdmin or verify Login.


=======================================================================
ONE-PAGE CHECKLIST B: STATIC CPANEL PACKAGE (hrms-static-v{version}.zip)
=======================================================================
1. [ ] Deploy and start the API server (`hrms-full`) on your API domain/subdomain
       (e.g. `https://hrms-api.YOUR-DOMAIN`), verify `GET /healthz` is `200 ok`,
       and set `ALLOWED_ORIGINS=https://YOUR-DOMAIN` on that API server.
2. [ ] Build `hrms-static-v{version}.zip` with matching `BASE_PATH` (default `/`
       or `/hrms/`) and `API_BASE_URL` (e.g. `https://hrms-api.YOUR-DOMAIN`).
3. [ ] Open cPanel File Manager -> navigate to `public_html/hrms/` (or
       `public_html/` if `BASE_PATH=/`) -> upload and extract `hrms-static-v{version}.zip`
       so `index.html`, `assets/`, `config.json`, and `.htaccess` sit inside it.
4. [ ] Verify `config.json` contains your live `apiBaseUrl` (and optional
       `defaultCompanyCode`); you can edit `config.json` directly in cPanel any
       time without rebuilding the bundle.
5. [ ] Ensure Apache `mod_rewrite`, `mod_headers`, and `mod_deflate` are active
       so `.htaccess` rewrites deep routes to `index.html` and serves `config.json`
       and `sw.js` with `no-cache`.
6. [ ] Open `https://YOUR-DOMAIN/hrms/` -> verify Login loads, company code auto-fills
       (if set), deep links refresh cleanly, and sign-in succeeds.
