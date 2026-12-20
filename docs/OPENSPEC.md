# OpenSpec Workflow Guide

This repository uses the OpenSpec folder layout under `openspec/` to keep specifications aligned with the codebase without adding any npm dependency to `package.json`.

## Folder Layout

```text
openspec/
  project.md               # Product purpose, stack, architecture, security, naming rules
  AGENTS.md                # Spec-driven workflow followed on every change
  specs/
    <capability>/spec.md   # Current behavior written from the live codebase
  changes/
    .gitkeep               # Active change folders go here (<short-kebab-name>/)
    archive/
      .gitkeep             # Confirmed changes archived as <yyyy-mm-dd>-<name>/
```

Each active change folder contains:
- `proposal.md` — why the change is needed, what changes, and who is affected
- `design.md` — optional technical approach when the implementation needs explanation
- `tasks.md` — numbered implementation checklist
- `specs/<capability>/spec.md` — delta specs using `## ADDED Requirements`, `## MODIFIED Requirements`, and `## REMOVED Requirements`

## Packaging Exclusions

The `openspec/` directory is strictly a development/documentation folder and is excluded from:
- Web deployment zips (`web-app/hrms-full-v*.zip` and `web-app/hrms-static-v*.zip` via `deploy/build-package.mjs`)
- Versioned update bundles (`server/modules/updates.ts` rejects `openspec/` entries)
- Android APK builds and distribution zips (`scripts/package-mobile.ps1` packages only the compiled APK)
- `@fission-ai/openspec` is **not** installed or listed in `package.json`

## Validating Locally with the Official CLI

You can inspect and validate the specs on your own computer without modifying `package.json`:

1. Install the official OpenSpec CLI globally:
   ```bash
   npm install -g @fission-ai/openspec@latest
   ```
2. From the project root, initialize (or refresh) the local CLI metadata without overwriting existing specs:
   ```bash
   openspec init
   ```
3. Validate the specs and any active change folders:
   ```bash
   openspec validate --all
   ```

If any requirement says `TO CONFIRM`, review the live code for that capability and update the spec via a change folder when confirmed.
