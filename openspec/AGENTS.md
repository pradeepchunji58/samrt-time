# OpenSpec Agent Instructions

Follow this workflow on every request in this repository.

## Before Making Changes
1. Read `openspec/project.md`.
2. Read the relevant `openspec/specs/<capability>/spec.md` files for every capability your change will touch.
3. Verify current code behavior before proposing changes; never guess undocumented behavior.

## Change Workflow (New Features or Behavior Changes)
For every new feature or behavior change, create `openspec/changes/<short-kebab-name>/` containing:
- `proposal.md` — why the change is needed, what changes, and who is affected.
- `design.md` — technical approach and trade-offs (only when the approach needs explaining).
- `tasks.md` — a numbered markdown checklist (`1. [ ] ...`).
- `specs/<capability>/spec.md` — delta specs written under:
  - `## ADDED Requirements`
  - `## MODIFIED Requirements`
  - `## REMOVED Requirements`
  Each requirement MUST use `### Requirement: <short name>`, state `The system SHALL ...`, and include at least one `#### Scenario: <short name>` with `- **WHEN**` and `- **THEN**`.

## Execution Rules
- Present a short summary of the proposal and the task list first.
- Implement the tasks and mark them complete (`[x]`) in `openspec/changes/<short-kebab-name>/tasks.md`.
- Pause for user approval before implementing ONLY when the user says `"wait"` or when the change deletes data or changes permissions/RBAC.
- Small fixes (typos, colors, text tweaks) do not need a change folder.

## Archiving Confirmed Changes
When the user confirms the change works:
1. Merge the delta requirements from `openspec/changes/<name>/specs/<capability>/spec.md` into `openspec/specs/<capability>/spec.md`.
2. Move `openspec/changes/<name>/` to `openspec/changes/archive/<yyyy-mm-dd>-<name>/`.

## Packaging & Tooling Rules
- Do NOT install `@fission-ai/openspec` into `package.json`.
- Keep `openspec/` excluded from deployment zips (`web-app/`), versioned update bundles, and the Android build.
- Never include secrets, tokens, or real employee data in any OpenSpec document.
