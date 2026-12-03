# Automatic goal-to-Work completion

Audit date: 2026-12-03. The filed Work condition remains the completion contract.
A successful current native goal receipt can finish Work even when its worker
omits a separate report or leaves pending plan steps. Outcome, receipt evidence,
plan reconciliation, and `done` are saved together. Explicit blocked steps,
blockers, review requirements, human holds, cancellation, changed objectives,
and changed owners prevent automatic completion.

| Harness | Completion authority | Isolated browser/sessiond verification |
| --- | --- | --- |
| Copilot | Live `autopilotObjective.getState()` with `completed` | Passed; no worker report, stale plan reconciled; 30 ms observed completion latency. Lost/duplicate events and restart recovery passed. |
| Codex | Live `thread/goal/get` with `complete` | Passed; automatic Work completion; 2.11 s observed latency. |
| Claude | Native transcript's non-sentinel `goal_status.met=true`, bound to the authorized `/goal` command UUID | Passed without a worker report; 39 ms observed latency. Restart recovery and clear-versus-completion fencing passed. A null `active_goal` is insufficient because native errors also clear goals. |
| Antigravity ACP | Revision-scoped native `GOAL_COMPLETE` marker and matching native session/control | Passed, including evidence reporting, recovery after an older evidence update advanced the control counter, and persisted pre-journal marker recovery without resuming the CLI. |
| Legacy Amplifier | Native loop-live `achieved` receipt with session/revision/control attribution | Passed with a supported model/effort configuration. Injected missing report and stale plan recovered in 13.27 s after the verification hold was released, without another model turn. Legacy Work retains this adapter; new Amplifier chats use Unified. |
| OpenCode | Current owner’s revision-bound Work outcome/evidence report, complete plan, and settled successful turn | Passed with the worker leaving Work active; automatic completion followed turn settlement by approximately 1 ms. |
| Amplifier Unified | Muxterm-owned Work contract, as for OpenCode; requires same-host session tools | **Unverified host dependency:** actual workers failed during session mount because the selected bundle did not install the requested ephemeral MCP servers. Session tools were enabled and a per-session Anchors recovery was attempted; no task input executed. Work remained blocked. |
| Pi / DeepSeek | No supported Work goal lifecycle | Ineligible for Work, even when available for ordinary chat. |

Latency values are observations from individual real runs, not guarantees. The
normal reconciliation loop also checks every 15 seconds; runtime operations can
add delay. Detailed receipts, histories, and validation results belong in the PR.

Native completion reads are fenced against concurrent Work revisions, owner and
native-session changes, goal authority changes, new turns, and cancellation.
Real delayed completion responses were exercised against pause, cancellation,
owner replacement, different objectives, and identical-text goal revisions;
none closed Work. Explicit human holds survived restart.

Event-only adapters journal scoped native receipts before fanout. Claude uses
the SDK's transcript reader to recover omitted stream events and waits briefly
for the initial transcript flush without replaying the native command.
Antigravity also retains its original persisted-marker recovery path; legacy
markers without a control version require a single initial acknowledged
activation. Evidence-only updates do not change goal authority. Older evidence
counter increments are accounted for without lowering the ledger's control
version or weakening the final authority check.

A failed native completion read remains retryable and is exposed in Work's
completion diagnostic. A model's final prose or a finished turn alone does not
establish native goal achievement.
