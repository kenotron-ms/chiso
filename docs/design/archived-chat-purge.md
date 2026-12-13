# Manual archived chat purge

Archived cleanup opens a compact modal with an automatically loaded, durable snapshot of all available archived chats. Search, project, harness and an optional archive-date cutoff narrow the list. Pages contain 25 rows; Select all matching selects the full filtered snapshot across pages and displays its count. Changing a filter clears selection. Empty archived explicitly ignores filters and selects the entire available snapshot on the chosen machine. Archived context menus also open a single-chat confirmation. Both paths use one concise confirmation without a typed phrase. Unknown archive dates remain selectable without an age filter and are excluded when a cutoff is applied; creation/update time is never substituted. Technical cleanup and native-retention details are expandable. The browser records the receipt before confirmation and reloads it to reconcile uncertain acknowledgement. Each processing request handles one chat, rechecking its exact archive generation before claiming it. Restored or re-archived chats are skipped. Unconfirmed cancellation and active/uncertain runtimes are excluded.

Receipts survive browser reload and server restart. A chat is fenced against restoration before cleanup begins. Its record is removed last; a minimal tombstone reconciles a lost response. Failed file operations leave a resumable item. Late archived runtime events cannot recreate a transcript. SQLite goal/observation/objective rows are removed transactionally; reusable pages and physical file size are distinct from logical removal. No VACUUM or forensic-erasure promise is made.

Work stays independent and retains original IDs plus `purgedSessionIds`, rendered as non-navigating purged-chat references. Projects, project/shared memory, shared native stores and active chats are preserved. Exclusive Notes, meeting recordings, inbox, control receipts, continuation context and per-chat adapter artifacts are removed. Attachments are removed only after checking surviving text records, including copied side-chat journals, Work, Notes and memory.

## Harness inventory at implementation

Source: `SDK_HARNESSES` in `web/src/lib/sdk-chats.ts`, sidecar admission in `sdk-chat/sidecar.mjs`, and installed SDK declarations. The eight supported harnesses are Codex, Claude Code, GitHub Copilot, Amplifier Unified, Pi, OpenCode, DeepSeek Harness and Antigravity. Three legacy IDs remain readable: `amplifier`, `gemini`, `antigravity-sdk`. The Muxterm cleanup path is independent of harness and native runtime availability.

| Harness | Native cleanup boundary |
| --- | --- |
| Codex | App-server `thread/archive` then permanent `thread/delete`, reconciled with ID-filtered `thread/list` across both archive states; preserve shared native storage. |
| Claude | SDK `deleteSession(id, {dir})`, verified with `getSessionInfo`; only a recorded Muxterm-created native identity with no other Muxterm references. |
| Copilot | SDK `deleteSession`, verified with `getSessionMetadata`, using Muxterm's dedicated Copilot base directory. |
| Amplifier Unified | Retain native history: `session.deletePreview`/`session.delete` deletes a managed conversation scope and may delete a workspace/children. Muxterm uses an existing project workspace, which the supported API refuses; preserve project data. |
| Pi | Retain native session files, including its namespaced Pi directory: the installed SDK has no permanent-delete API. Remove Muxterm records independently. |
| OpenCode | Supported CLI `session delete --standalone`, reconciled with a complete bounded `session list` (its default is only 100 records); preserve the shared database and project. |
| DeepSeek | Retain native history: no supported deletion adapter; remove only the Muxterm-owned connector patch. |
| Antigravity | Retain native history unless the connected ACP agent advertises the supported deletion capability. Availability follows the agent's capabilities rather than its release number. |
| Legacy Amplifier/Gemini/Antigravity SDK | Retain native history; remove Muxterm-owned records independently. |

A native resume pointer by itself does not prove exclusive ownership. Old records without ownership provenance retain native history. A native failure is reported as retained/uncertain and does not prevent Muxterm cleanup. Additional native segments remain retained. Runtime verification receipts and per-harness PASS/FAIL/BLOCKED results belong in the PR description; this design document is not verification evidence.
