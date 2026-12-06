# Smart Attendance Platform (v1.5.0)

Multi-tenant workforce attendance, geofencing, shift scheduling, employee onboarding, RBAC, and configurable per-company Document Vault platform.

---

## Architecture Overview

- **Frontend**: React + TypeScript + Vite (`src/`), bilingual EN/AR with RTL support and token-driven light/dark themes.
- **Preview & Full-Stack Server**: Express + TypeScript (`server.ts`, `server/`) supporting Memory, MongoDB, and MySQL storage adapters.
- **Go Modular Monolith Reference**: Production domain services and HTTP handlers under `cmd/` and `internal/`.

---

## Per-Company Document Vault (`v1.5.0`)

Each company can independently choose where newly uploaded employee documents and profile photos are stored:

1. **Built-in storage** (`builtin`, default) — server-managed tenant storage.
2. **Cloudflare R2** (`r2`) — S3-compatible object storage signed with AWS SigV4 (`region = "auto"`, path-style addressing).
3. **Google Drive** (`google_drive`) — Google Workspace Shared Drive accessed via Service Account RS256 JWT (`supportsAllDrives=true`).
4. **Microsoft OneDrive** (`onedrive`) — Microsoft 365 / SharePoint document library via Entra ID `client_credentials` + Microsoft Graph API.

### Key Design Guarantees
- **Tenant Isolation**: Vault settings are scoped strictly by `companyId` and editable only by `SuperAdmin` or the company's own `CompanyAdmin` when `featureFlags.documentVault` is enabled.
- **No Silent Fallback**: If a company's active external provider is unreachable or rejects credentials during upload, the upload fails loudly with a clear error instead of silently falling back to local disk.
- **Non-Breaking Provider Switching**: Switching active providers only routes *new* uploads. Every stored document records its own `provider` and `providerRef`, so existing files remain downloadable seamlessly.
- **Encrypted Credentials at Rest**: All provider secrets (`accessKeyId`, `secretAccessKey`, Google `serviceAccountJson`, Entra `clientSecret`) are encrypted in the database using AES-256-GCM authenticated encryption with key versioning and rotation support.
- **Upload Security**: Enforces a 2 MB size cap, extension + MIME allowlist (`application/pdf`, `image/jpeg`, `image/png`, `image/webp`; image-only for profile photos), magic-byte signature verification, executable rejection, and sanitized tenant-scoped object keys (`{COMPANY_CODE}/{employeeId}/{docType}/{fileId}-{sanitizedName}`).

---

## Master Key Configuration & Key Rotation

Set the master encryption key in your environment (never commit real secrets to version control):

```bash
# Generate a 256-bit (32-byte) hex key
openssl rand -hex 32
```

Add to `.env`:

```env
DOCUMENT_VAULT_MASTER_KEY=<64-hex-chars-or-32-byte-base64>
DOCUMENT_VAULT_ACTIVE_KEY_VERSION=v1
```

### Rotating Master Keys (`v1` -> `v2`)
1. Generate a new 32-byte key (`v2`) and supply a JSON key ring containing both keys:
   ```env
   DOCUMENT_VAULT_MASTER_KEYS={"v1":"<old-64-hex-key>","v2":"<new-64-hex-key>"}
   DOCUMENT_VAULT_ACTIVE_KEY_VERSION=v2
   ```
2. Existing records encrypted with `v1` continue decrypting seamlessly while newly saved or rotated blobs use `v2` via `VaultSecretCipher.rotateBlob()`.
3. Once all stored blobs are re-encrypted to `v2`, `v1` can be retired from `DOCUMENT_VAULT_MASTER_KEYS`.

---

## Operator Setup Guides for External Storage Providers

### 1. Cloudflare R2 Setup
1. Log in to the **Cloudflare Dashboard** → **R2 Object Storage** → **Create bucket** (e.g., `smart-attendance-docs`).
2. Go to **Manage R2 API Tokens** → **Create API Token**.
3. Grant **Object Read & Write** permission (scoped to your target bucket or account).
4. Copy:
   - **Account ID** (from the R2 overview sidebar)
   - **Bucket Name**
   - **Access Key ID** and **Secret Access Key**
5. In Smart Attendance, open **Settings > Document Vault**, select **Cloudflare R2**, enter these values (plus optional **Custom Endpoint** or **Folder / Key Prefix**), click **Save Credentials**, run **Test Connection**, and then click **Make This the Active Provider**.

---

### 2. Google Drive (Shared Drive + Service Account) Setup
Service Accounts do not have personal My Drive storage quota, so a **Google Workspace Shared Drive** is required:
1. Open **Google Cloud Console**, select or create a project, and enable the **Google Drive API**.
2. Go to **IAM & Admin → Service Accounts** → **Create Service Account**.
3. Open the newly created Service Account → **Keys** → **Add Key → Create new key → JSON**, and download the `.json` key file.
4. Open **Google Drive** → **Shared drives**, create or select your target Shared Drive, click **Manage members**, and add the Service Account's `client_email` as **Content manager** (or **Manager**).
5. Copy the **Shared Drive ID** from the Shared Drive URL (`https://drive.google.com/drive/folders/<SHARED_DRIVE_ID>`).
6. In Smart Attendance, go to **Settings > Document Vault**, select **Google Drive**, enter the **Shared Drive ID** (and optional **Root Folder ID** inside that drive), upload or paste the Service Account `.json`, save, test the connection, and activate.

---

### 3. Microsoft OneDrive (Microsoft 365 Entra ID + Graph API) Setup
1. Sign in to the **Microsoft Entra admin center** (`entra.microsoft.com`) as a Global or Application Administrator.
2. Navigate to **Identity → Applications → App registrations → New registration**.
   - Name: `Smart Attendance Document Vault`
   - Supported account types: **Accounts in this organizational directory only (Single tenant)**
3. Record the **Directory (tenant) ID** and **Application (client) ID**.
4. Go to **Certificates & secrets → Client secrets → New client secret**, copy the secret **Value** immediately (and note its expiry date for rotation).
5. Go to **API permissions → Add a permission → Microsoft Graph → Application permissions**:
   - Add **`Files.ReadWrite.All`** (or **`Sites.ReadWrite.All`** if scoping to a specific SharePoint document library).
   - Click **Grant admin consent for \<Tenant\>** (status must show a green checkmark).
6. Obtain your target **Drive ID** (via Graph Explorer `GET /v1.0/drives` or `GET /v1.0/sites/{siteId}/drives`) or provide **SharePoint Site ID** + **Document Library Name**.
7. In Smart Attendance, open **Settings > Document Vault**, select **Microsoft OneDrive**, fill in Tenant ID, Client ID, Client Secret, Drive ID (or Site ID + Library Name), and optional Root Folder Path, then Save, Test Connection, and Activate.
