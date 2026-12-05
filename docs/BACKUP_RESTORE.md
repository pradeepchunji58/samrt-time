# Encrypted Backup & Restore Guide (`docs/BACKUP_RESTORE.md`)

## 1. Archive Format (`SA-BACKUP-V1`)
- Neutral JSON Lines (`.jsonl`) stream containing metadata header (`codeVersion`, `schemaVersion`, `adapter`, `companyIdFilter`), every database collection/table record, and all private uploaded files (profile portraits, ID documents, logos) with per-file SHA-256 checksums.
- Stream is **gzip-compressed**, **encrypted with AES-256-GCM** using `BACKUP_ENCRYPTION_KEY`, and verified with an outer **SHA-256 checksum**.
- When running on MongoDB with `mongodump` available on `PATH`, an optional native `mongodump` archive is recorded alongside the neutral backup.

## 2. Automatic & Manual Backups
- Automatic backups run immediately before **Run Pending Migrations** and Step 2 of **Apply Verified Update**.
- Manual backups can be created for the entire database or scoped to a single tenant (`companyId`) from **Admin > System > Updates** or the CLI.
- Old backups are automatically pruned beyond `BACKUP_RETENTION_COUNT` (default `10`).

## 3. Safe Restore Rules (Dry-Run First)
- Restore always defaults to `dryRun: true`: decrypts, checks outer & file SHA-256 digests, reports exact collection counts, and checks schema compatibility.
- **Schema Compatibility Guard**: Restoring an archive whose `schemaVersion` is newer than the running `codeVersion` is refused.
- **Single-Company Restore**: Passing `--company-id` / choosing a target company restores only records belonging to that tenant without overwriting other companies.

## 4. Backup CLI (`server/cli/backup-cli.ts` & Go `cmd/backup`)
```bash
# Node / TypeScript CLI
npx tsx server/cli/backup-cli.ts backup [--company-id <id>]
npx tsx server/cli/backup-cli.ts list
npx tsx server/cli/backup-cli.ts verify <backupId>
npx tsx server/cli/backup-cli.ts restore <backupId> --dry-run [--company-id <id>]
npx tsx server/cli/backup-cli.ts restore <backupId> --apply [--company-id <id>]
npx tsx server/cli/backup-cli.ts prune --keep 10

# Go CLI
go run ./cmd/backup -action backup -store-dir ./backups
```
