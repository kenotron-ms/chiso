<!--
Write for a reviewer with no chat context. Use a specific, outcome-focused title.
Replace prompts with concrete information; keep detail proportional to the diff.
Remove optional sections that add nothing. Link useful issues/designs with enough
context here to stand alone; use "Closes #..." only for an issue this PR resolves.
Do not include agent narration, chat transcripts, progress/handoff chatter, task
bookkeeping or session IDs. Internal Work IDs are not required public context.
Redact secrets/private content; do not use local artifact paths as review evidence.
-->

## Problem and outcome
<!-- Who is affected, what fails or is missing, and what changes for them?
     A small before/after example often explains this best. -->

## How it works
<!-- Explain the mechanism and meaningful decisions/tradeoffs, not a file list.
     Describe relevant API, MCP, event, config or persisted-data contract changes,
     compatibility with existing clients/deployments, and migration needs, if any.
     For a small local change, a sentence is enough. -->

## Verification
<!-- Give exact commands/scenarios and observed results that exercise this change.
     State checks omitted (and why), failures and unverified behavior explicitly.
     Follow AGENTS.md: no new unit tests. Required pre-commit static checks are
     `cd web && npm run check:fast` and `go build ./...`; use `go vet ./...` for
     Go/test-file compile checks. Do not run destructive service tests on the host.
     Features/fixes need real-browser verification with real sessiond via isolated
     `make dev-local` (8313), fresh workspaces and a clean dev stack per AGENTS.md.
     Install/update/service-manager verification belongs in a DTU. Never install,
     restart or mutate production (8311/9090), or hand-roll a host scratch server.
     Template/prose-only changes need schema/link/content validation as applicable;
     they do not require app UI verification or a binary release.
     Paste concise sanitized output or durable evidence; do not just say "passes".
-->

## Interface review (UI changes only)
<!-- Remove this section for non-UI changes. Describe the reused Storybook pattern
     or link the new story. Inventory specialized controls in
     docs/design-system/inventory.md. Report actual results for the items below;
     explain any exception instead of checking an unsupported assertion. -->

- Storybook: show new/changed states and name the reused pattern or new story.
- Styling: use semantic `--ui-*` tokens; lower the baseline for removed legacy
  styling/native controls or document a necessary exception in the inventory.
- Browser evidence: review the final screen in isolated dev-local Chromium with
  real sessiond at wide and phone widths, including affected menus/states. Embed
  final screenshots using durable uploaded or committed image URLs in this PR.
  Refresh them if the UI changes; local paths are insufficient.
- Checks: record `npm run check:fast`, `npm run check:ui`, and
  `npm run build:storybook` from `web/`, plus `go build ./...` from the repo root.

## Reviewer notes (optional)
<!-- Add only material risks, a useful review starting point, rollout/rollback
     needs or intentional scope limits not already explained. Link actual follow-up
     issues for deferred work. Remove this section if there is nothing to add. -->
