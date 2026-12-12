# Native harness goals

Chiso must not implement a goal executor. The harness owns continuation,
completion and native pause semantics. Chiso retains the human condition,
authorization revisions, native receipts, Work history and presentation.
A successful send or accepted control does not prove execution resumed.

## Capability assessment (2026-12-12, qualification in progress)

The current New Chat registry contains eight harnesses; retained Amplifier chats
add a ninth integration. Gemini and Antigravity SDK IDs are historical aliases,
not additional current harnesses. This assessment distinguishes an installed
native mechanism from an end-to-end qualified Chiso integration. A first real browser/sessiond pass confirmed native start/completion for Codex,
Claude, Copilot, OpenCode, DeepSeek and Antigravity. Unified completed after a
distinct human follow-up requested native task completion. **Full lifecycle
qualification and delivery remain incomplete.**

| Harness | Installed version examined | Native mechanism and controls | Boundary still to qualify |
| --- | --- | --- | --- |
| Codex | CLI 0.174.0 | App server `thread/goal/get`, `thread/goal/set`, `thread/goal/clear`; native status, progress and completion notifications. Set changes the objective; pause/resume changes native status. | Real browser start/completion, pause, exact paused replacement, human resume/completion and scheduler-owned Work completion passed. The duplicate original set receipt did not replay. Clear, autonomous continuation and same-thread restart still need final qualification. |
| Claude Code | CLI 2.1.330; Agent SDK 0.3.284 | Native `/goal <condition>`, `/goal`, `/goal clear`; SDK `active_goal` and native transcript evaluator records. The evaluator owns automatic turns. | Suspension clears the native goal; explicit reactivation resets its counters. A null `active_goal` also means failure/clear, so it cannot prove completion. Real browser transcript-backed completion and native clear-as-pause passed. Paused replacement is unsupported. A pause-epoch binding issue found during verification is fixed but awaits a fresh run; recovery remains required. |
| GitHub Copilot | CLI 1.0.123; SDK 1.0.28 | Built-in `commands.invoke(goal)`, `autopilotObjective.getState`, native autopilot. SDK `sendMessages({messages:[]})` runs over existing history without a new message. | Initial native command may return its own agent prompt. Use that exact prompt or the zero-message API; never author a continuation prompt. This runtime lacks `/goal clear`; `/goal off` pauses. Real browser native completion and refocus/resume passed. Pausing an already completed objective did not change native state and was not counted as a pause pass. Paused replacement is unavailable. Active pause, counters, history and restart remain required. |
| Amplifier Unified | 0.141.0; application revision `aaea70dc1a608a80a76b001334bf00daa5b4f4ca` | Native `task.get/create/update/pause/resume/block/complete/receipt`, exact task CAS, durable history and native loop continuation. Also `runtime.control` operations `goals.get/set/clear`. | Implemented native task controls and execution observation. The initial human objective is admitted once; native task continuation owns later turns. Real task pause, same-identity reattachment, resume and completion passed. This installed runtime reports `executionSuspensionSupported=false`; frame Pause returns 409. Native task pause only stops future continuation, and idle task resume may remain armed without running. Clear has no native task operation. Browser/Work qualification remains outstanding. |
| OpenCode | Resolved native CLI **2.4.6**, revision `9f37636147b5426080bb14cac524cca7ca71f116`; PATH wrapper is older 1.18.34 | Built-in `opencode.goal` plugin owns evaluator/idle continuation; native `/goal <objective>/pause/resume/clear`. Structured `opencode.goal.get` RPC and `changed` events; ACP forwards changes in `session_info_update._meta["opencode/goal"]`. | Implemented a same-process transport for the official native command/RPC/event APIs; it never sends `/goal` as model steering text. New chats use separate native databases because the built-in plugin assumes one server per database. Real start, autonomous continuation, completion and clean pause → shutdown → reattach → resume → completion → clear passed. Retained shared-state chats remain interactive but reject native goal control. Native paused installation is unavailable; default cap is 50 rounds and resume resets its budget. An abrupt shutdown during streamed tool input remains an unresolved qualification case. |
| DeepSeek Harness | CLI and packages 0.2.0-rc.2; upstream revision `639ed015397290b3745d163aafe02ffee4aa3f84` | First-party `dsh-goal`, `dsh-goal-round-driver`, `dsh-tool-goal`, `dsh-command-goal`; durable CAS lifecycle and process-local armed/disarmed state. Native gateway contributions expose `goals/get/create/edit/pause/resume/complete/clear`. | The upstream SDK transport exposes only initialize, session/prompt and shutdown, and ACP omits commands. The same-process transport adapter now calls the installed native GoalService and leaves its native round driver unchanged. Real two-round autonomous execution and completion passed without a Chiso kickoff input; paused restart/reattachment and clear also passed. The adapter is pinned to SDK server 0.2.0-rc.2 and checks its session-owner shape. Browser/Work qualification remains outstanding. |
| Pi | CLI and SDK 1.0.2; upstream tag revision `cd32f7725fdbddbaecdff5b1e68491563394e0ca` | Inspected AgentSession API supplies ordinary prompt, steering, follow-up and session persistence; no native objective lifecycle found. | Named blocker `PI_NATIVE_GOALS_MISSING`: upstream must provide a durable goal/control/observation mechanism. Installed AgentSession, SDK/RPC docs and command surfaces expose ordinary turns only. Generic follow-up APIs and extension loops cannot substitute. Chiso rejects goal-backed selection; real browser/scheduler verification remains required. |
| Antigravity | Managed CLI 1.5.15 | Native agy ACP advertises `/goal`; current adapter consumes native lifecycle output and cancellation. | Real API-key native start/activity/completion passed using the managed 1.5.15 binary. Start now waits for actual native activity, and completion requires a final CLI marker paired with native ACP `end_turn`. Historical activation receipts cannot prove a live loop. Pause/clear require cancellation of the exact attached goal prompt. Independent native goal reads remain unavailable; cancel/resume and final browser qualification remain required. |
| Amplifier (retained legacy chats) | CLI `2026.12.11-a2d98f4`, core 2.0.2; Chiso loop-live dependency pinned at `36d242ed2a3a061e2e670779ca646edf85f006be` | Native loop-live coordinator goal state and `orchestrator:goal_progress` with continuation guard; installed CLI implements `/goal`. | The normal CLI interpreter has no loop-live distribution; the adapter requires the pinned native component. A private interpreter now contains that exact 0.2.0 component plus the installed CLI/core for qualification, without modifying the user interpreter. The adapter uses the installed CLI CommandProcessor parser/handler and only its exact activation prompt. Live resume preserves counters; explicit human reactivation through the native CLI resets counters and is limited to unlimited goals. Automatic settled resume remains unsupported: `AMPLIFIER_COUNTER_PRESERVING_RESUME_MISSING` requires an upstream no-input resume API. Paused replacement is unsupported. Native catalog preparation failed to mount the selected provider even after self-healing; available credentials and direct native provider preparation were confirmed. Authorized configuration recovery and full legacy runtime/browser qualification remain pending. |

## Versioned primary evidence

- [OpenCode 2.4.6 native goal implementation](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/core/src/plugin/goal.ts),
  [RPC schema](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/schema/src/goal.ts),
  [ACP goal metadata](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/cli/src/acp/sessions.ts).
- [Unified installed revision task controller](https://github.com/microsoft/amplifier-unified/blob/aaea70dc1a608a80a76b001334bf00daa5b4f4ca/amplifier_web/task_continuity.py),
  [runtime controls](https://github.com/microsoft/amplifier-unified/blob/aaea70dc1a608a80a76b001334bf00daa5b4f4ca/amplifier_web/runtime_controls.py),
  [native conversation actions](https://github.com/microsoft/amplifier-unified/blob/aaea70dc1a608a80a76b001334bf00daa5b4f4ca/amplifier_web/service.py).
- [DeepSeek installed goal service](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/packages/goal/goal/README.md),
  [native round driver](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/packages/goal/goal-round-driver/README.md),
  [SDK protocol](https://github.com/deepseek-ai/deepseek-harness/tree/639ed015397290b3745d163aafe02ffee4aa3f84/packages/sdk/protocol).
- [Pi installed version source](https://github.com/earendil-works/pi/tree/cd32f7725fdbddbaecdff5b1e68491563394e0ca/packages/coding-agent).
- [Claude native goal semantics](https://code.claude.com/docs/en/goal), plus the installed SDK's `SDKActiveGoalMessage` declaration. Documentation is rolling; installed versions are listed above.
- [Amplifier installed CLI revision](https://github.com/microsoft/amplifier-app-cli/tree/a2d98f4358f23bcd5ddcab5e268b2650f173f95d),
  [pinned loop-live implementation](https://github.com/microsoft/amplifier-module-loop-live/tree/36d242ed2a3a061e2e670779ca646edf85f006be).

The installed Copilot generated RPC declarations are primary evidence for
`sendMessages`, `commands.invoke` and `autopilotObjective.getState`. The installed Codex 0.174.0 experimental protocol export confirms goal get/set/clear, status and `origin: "user" | "automatic"`; missing provenance supplies no user authorization. Antigravity advertised commands, all native runtime
receipts and durable final browser evidence remain required before publication.

## Retained application-owned goals

`muxterm-work` is a historical mode, not a native executor. Retained records keep
their conditions, revisions, owners, input receipts and transcript history.
No migration activates a native goal, replaces a selected harness, releases a
human pause, interrupts an existing turn or fabricates completion. The scheduler
holds unfinished application-owned assignments with an explicit blocker. An
operator must inspect existing effects and explicitly authorize a native
assignment before execution can resume. Historical terminal Work stays intact.

## Verification and delivery status

Implementation and qualification are in progress. Required native/browser
lifecycle evidence, unsupported scheduler behavior, account/project/state-root
isolation, final screenshots, Storybook checks, review, merge and coordinated
release remain outstanding. Static checks alone do not qualify a harness.

## Installed native runtime observations so far

These are real native-runtime checks through the adapter, not browser/sessiond
qualification. The final PR must include the remaining end-to-end evidence.

- Unified 0.141.0 created task `eeb08112-3b0d-4845-b40e-755c05d1bcbe` in
  native session `d1ccbfc1-f995-8d81-866c-0dd42df0063f`, observed it working,
  reattached and read native revision 2 as completed. Its expected marker file
  was written. A fresh fixture then passed task pause → reattach paused →
  task resume → completed. All three inspected execution fixtures completed;
  each native history contains exactly one original objective input.
- Unified's selected native runtime advertised frame suspension as unsupported
  and returned HTTP 409. The adapter now checks that capability and uses native
  task pause otherwise. It does not claim that the in-flight turn stopped.
- DeepSeek 0.2.0-rc.2 completed a real two-round fixture on its installed
  `openai` route with `gpt-5.4-mini`: native round 1 wrote the first file and
  native round 2 wrote the second and completed the goal. No Chiso initial
  prompt or continuation was sent. Native create-paused, process restart,
  same-goal recovery with activation disarmed, and native clear also passed.
  A Boomer-provider attempt disarmed without creating the files, and its nested
  model catalog rejected `gpt-6.1-sol`; neither failure counted as success.
- The DeepSeek adapter adds only transport. It uses the exported native SDK
  server and public GoalService/AgentRegistry APIs. Session opening bridges the
  source-pinned SDK server's existing owner map and open method, guarded at
  startup. This coupling must be requalified before changing that SDK version.
- New Unified identities include Chiso's account/state-root namespace and
  project. New DeepSeek state is stored under that namespace and chat identity;
  native credentials remain at the user's configured native credential source.
  Retained DeepSeek sessions keep their old state and reject new native goal
  control rather than silently migrating history. A real native check reused
  one Chiso chat ID in two namespaces, retained distinct native identities and
  paused objectives, and restored namespace A without observing B's condition.
  This does not replace the required real-browser account/project checks.

## Additional native transport evidence

OpenCode 2.4.6 passed real native start and completion, then an initial turn plus
one built-in native continuation (`rounds=1`) created the two requested files
and completed the goal. No Chiso kickoff or keep-going input was sent. A clean
native pause, actual parent/server termination, reattachment with the same goal
identity, resume, completion and clear passed. The adapter waits for those owned
processes to exit before reusing their runtime. A separate abrupt shutdown while
tool input was streaming resumed to a native active state but did not complete
inside the observation window. That fixture was explicitly cleared and stopped;
it is not counted as a passing interrupted-restart qualification.

The native plugin's startup source explicitly assumes one server per database.
New Chiso sessions therefore use private native data/state roots, while retained
shared-state sessions keep their identities and history and reject new native
goal controls. Existing provider configuration and explicit selection stay in
place; missing credentials on a private native profile remain an honest setup
gate. Ordinary chat remains available when the goal transport/version is not
qualified. The transport package carries only native commands, reads and event
subscriptions, not evaluator logic or continuation prompts.

Antigravity's real managed CLI 1.5.15 run produced native activity, wrote and
verified its fixture file, emitted the final `GOAL_COMPLETE` marker, and settled
the original ACP prompt with `end_turn`. The adapter now requires both signals,
correlated to the original goal control input. Inline text alone cannot complete
Work, and old marker-only records remain history without automatic completion.
The native command stays first and exact rather than receiving an inbox/context
prefix that could turn it into an ordinary prompt. Primary references:
[CLI command reference](https://antigravity.google/docs/cli/reference/),
[the exact release](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.15).

All native transport events now carry their immutable account/state-root scope;
the server rejects events from another scope before storing them. Cached native
sessions reject commands from a different scope rather than reusing that handle.
Amplifier's new native transcripts and all new event-only goal receipts are also
scoped. Retained stores and records are not deleted or silently migrated.

## First integrated browser/sessiond observations

The isolated Make instance on 8313 used a fresh real browser and its own
sessiond built from this worktree. Codex, Claude, Copilot, DeepSeek, OpenCode
and Antigravity each executed a native goal, wrote the requested fixture file
and produced authoritative native completion. Codex also preserved a human
pause while installing its next exact objective, then resumed and completed it.
A repeated original set client reference retained one receipt and control
revision without another execution. A scheduler-owned Codex Work created a
fresh worker, observed native execution and reached done with the verified file.

Pi's ordinary chat replied normally. Goal control returned 422, its real Goal
pane explained the missing native lifecycle, and the scheduler blocked filed
Pi Work with no worker identity and no harness fallback. This verifies the
unsupported path; it does not supply the missing upstream capability.

Unified's first execution wrote and verified its file but left the durable task
active while idle. Chiso exposed awaiting native observation. A separate human
follow-up explicitly requested native task.complete, which then completed the
durable task. This is not autonomous completion without human input.

Native paused-objective installation is supported only where a real native
store/control can retain that exact non-running objective. Claude, Copilot,
legacy Amplifier, Antigravity and OpenCode reject paused replacement before
changing the filed condition. Native pause/clear semantics remain available
where supported; a cancellation receipt cannot stand in for installing a
different objective. A changed native objective without explicit human Work
scope approval blocks Work while preserving its filed condition and revisions.

The first pass found a Claude pause epoch being treated as a new condition
revision. The control-binding fix, final restart/uncertainty/steering checks,
retained and browser scope cases, Storybook and durable PR screenshots remain
required. Detailed local outputs are intentionally outside the repository.
