# Automatic goal-to-Work completion

This audit describes scheduled Work and its native receipt-based completion. Current-chat `mode=tracking` Work supports every ordinary chat harness without a goal and completes independently with verified outcome/evidence; an optional goal link does not couple lifecycle. See [the current Work model](work-ledger.md).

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
| Amplifier Unified | Chiso-owned Work contract, as for OpenCode; requires same-host session tools and a root bundle mounting compatible `tool-mcp` | Passed with a workspace-scoped MCP-enabled root. Worker retained active status after its bound outcome/evidence report; Work automatically finished about 1.7 ms after turn settlement. Reload retained exactly one completion update. |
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

Unified's original startup rejection was a configuration failure, before any task
input executed: the selected root did not mount `tool-mcp`. Advertising HTTP MCP
support and enabling Chiso's session-tools setting do not install that module.
The remaining run was verified using the supported workspace-only bundle default
with a disposable root that included the existing Work profile and a compatible
MCP module. The live mount plan and actual session-tool calls confirmed the
attachment. The workspace override was cleared afterward; app/shared defaults
and live services were unchanged. No runtime code changed for this recovery;
the verified completion implementation is included in v0.52.267.
