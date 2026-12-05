# Release Tooling, Schema Diff & AI Studio Handoff (`docs/RELEASE_GUIDE.md`)

## 1. Schema Diff (`scripts/schema-diff.ts`)
Compare two JSON schema snapshots and generate numbered `up`/`down`/`dryRun` migration skeletons plus expand-then-contract warnings:
```bash
npx tsx scripts/schema-diff.ts \
  --from schema-v1.0.0.json \
  --to schema-v1.1.0.json \
  --version 1.1.0 \
  --out-dir ./migrations
```

## 2. Building a Signed Release (`make release` / `scripts/release.ts`)
```bash
RELEASE_PRIVATE_KEY_FILE=/secure/offline-ed25519-private.pem \
  make release VERSION=1.1.0
```
Outputs under `releases/v<VERSION>/`:
- `manifest.json` (Ed25519 signed metadata, base version range, SHA-256 digests, release notes, feature flags)
- `app-bundle.json`
- `migration-pack.json`
- `CHECKLIST.md`

> **Key Safety**: Never commit private signing keys into the repository or container environment. Only `RELEASE_SIGNING_PUBLIC_KEY` lives on the server.

## 3. Release Verification Checklist
- [ ] `VERSION` incremented strictly in semantic `MAJOR.MINOR.PATCH` format.
- [ ] Every schema change has a new numbered migration with working `up`, `down`, and `dryRun`.
- [ ] Old migrations were **never** edited after shipping (checksum protection).
- [ ] Code works cleanly on the N-1 schema version for safe rollback.
- [ ] `./scripts/ci.sh` passed cleanly (typecheck, build, server/mobile/system tests).
- [ ] `docs/STATE.md` updated with version, migrations, feature flags, and release notes.

## 4. End-of-Session Prompt Template for Future AI Studio Changes
```text
Before finishing this feature/change:
1. Bump /VERSION appropriately (MAJOR.MINOR.PATCH) following expand-then-contract rules.
2. Add a numbered idempotent migration (with up, down, and dryRun) without editing any old migration.
3. Gate new user-facing features behind a per-company feature flag toggleable by SuperAdmin.
4. Keep all state externalized outside the container disk.
5. Update docs/STATE.md and api/openapi.yaml, run bash scripts/ci.sh, and end your reply with:
   - Updated version number
   - Migration files created
   - Release notes
   - Confirmation that docs/STATE.md is updated.
```
