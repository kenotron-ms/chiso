# Native harness goals

The harness owns goal execution, continuation, budgets and completion. Chiso
retains the human condition, authorization revisions, native receipts, Work
history and controls. It does not run an evaluator, send keep-going prompts,
replay uncertain inputs or switch the selected harness to obtain a goal.
Acknowledgement and an armed objective are distinct from observed execution.

## Capability and qualification matrix

This checkpoint covers the eight current New Chat harnesses and retained legacy
Amplifier chats. Versions below identify the interfaces actually examined;
they are not a release allowlist. Qualification records the installed
interfaces and observed behavior, with explicit limits for each runtime.

| Harness and examined version | Native interface | Observed evidence | Limits and remaining qualification |
| --- | --- | --- | --- |
| Codex CLI **0.174.0** | Experimental app-server `thread/goal/get`, `thread/goal/set`, `thread/goal/clear`, goal notifications and native automatic turns. | Real start, active pause, exact paused replacement, human resume/completion, scheduler Work completion and lost-202 same-reference reconciliation. A fresh integrated run wrote its two files in distinct automatic goal turns, reached native complete, and retained one accepted opening input. Actual SDK/server restart preserved the same native ID, condition, revision, completed state and one human transcript row without another turn. A separate active app-server loss recovered the same goal through a new native attachment and a new native turn/tool call that verified its second file, with no new accepted input. Authenticated retained-goal Clear persisted in a fresh native read. | Goal mutation origin is `user` only for verified human control; automation cannot manufacture that provenance. Actual agent-filed scheduled Work sent native `origin: automatic` and completed with owner-recorded plan, outcome and evidence. A full-document cold reload with history held restored the working composer and addressed Stop from the scoped native snapshot before any transcript event loaded. The matching native turn cancelled; a fresh goal completed exact bytes and reload retained one accepted input. In that installed Codex run, the earlier dispatched shell session continued to its deadline after the agent turn cancelled. Turn cancellation does not prove process termination. Native API and counters remain experimental and must be requalified when the runtime changes. |
| Claude Code **2.1.330**, Agent SDK **0.3.284** | Native `/goal`, SDK `active_goal`, and structured command/evaluator transcript records. | Real start/completion, active pause, unchanged condition revision, rejected paused replacement, explicit resume and exact file; native Work observer completion. The pause-epoch repair and an actual SDK/server restart preserved the same native ID, condition and held revision. Ordinary human messaging returned 202 without rearming the goal; explicit Resume reached native completion and the exact file with both human inputs retained. | Pause uses confirmed native clear plus a retained controller condition; explicit reactivation resets native counters. A null `active_goal` cannot prove completion. Installing a different objective while paused is unsupported. The retained native-clear binding was read through the supported SDK transcript rather than inferred from null activity. Cancellation can exceed the RPC deadline and already dispatched tools can finish. A late matching native Pause reconciled its retained receipt without replay or invented freshness; verified Clear released the hold and a fresh goal executed. Pending cancellation is not a confirmed pause. With optional native session-state events omitted, actual message-start fallbacks retained the accepted input identity: two human rows finished in their original turns, followed by native goal completion. A separate running native goal with no ordinary input in flight accepted its matching UI Stop; the old opening-message Stop was rejected. An explicit native Goal Pause then preserved the human condition and hold. |
| GitHub Copilot CLI **1.0.123**, SDK **1.0.28** | Built-in `commands.invoke(goal)`, `autopilotObjective.getState` and native autopilot. An exact native-generated activation prompt or SDK zero-message history continuation is used where required. | Real running-command pause via `/goal off` plus native abort, no file beyond its original deadline, held ordinary messaging, actual SDK/server restart with concurrent goal reads/new input, rejected paused replacement without revision change, and native resume/completion with the exact file and retained human rows. Native Work observer completion also passed. Actual native CLI loss retained the objective and counters but returned a native pause with reason `resumed_session`; explicit human Resume completed its second file. | This runtime has no `/goal clear`; Clear and paused replacement are unsupported. Refocusing the native objective resets its counters. Native `resumed_session` pauses are preserved rather than silently refocused for automatic continuation. Temporary inspection and interactive attachment/disconnection share a native-session lifecycle boundary. Model/tool rounds share one native interaction generation and its matching terminal event. Real acceptance-before-start and start-before-acceptance both retained one input/start/terminal identity and finished their original human rows. A fresh normal native goal completed with one human row and no unfinished turn. No application-authored activation/continuation prompt is substituted; uncertain input is not replayed. |
| Amplifier Unified **0.141.0**, revision `aaea70dc` | Durable native `task.get/create/update/pause/resume/block/complete/receipt`, exact task CAS and native task continuation. The installed runtime also exposes `runtime.control` goal operations. | Real native task pause, same-identity reattachment, resume and completion. A later integrated Work completed autonomously through native `task.complete`; its plan, outcome and evidence were recorded before observer closure, without a human follow-up or application continuation. Completion arriving during an earlier pending native read was observed after release, and reads settled when native task/execution state stopped changing. Actual SDK process loss during a running task registered a unique new attachment/source without changing the native task or condition revision. Native Pause and Resume succeeded while same-attachment MCP configuration rejected because the worker was active; these existing-task controls do not wait for tool setup. | Task pause stops future continuation; this runtime reports `executionSuspensionSupported=false` and frame Pause returns409. Idle resume can arm a task without producing execution. Durable tasks have no Clear operation, and completed-task Resume is unsupported. Active-task objective editing is unavailable until Pause; both Set and proposal approval reject before changing the condition, authorization or control revision, and the Goal pane disables Edit with that explanation. Unrelated runtime-goal controls cannot silently replace the bound task. |
| OpenCode native **2.4.6**, revision `9f376361`; PATH wrapper **1.18.34** | First-party `opencode.goal` evaluator/idle continuation, native command/RPC/event APIs, and ACP metadata. Chiso adds a same-process transport, not a loop. | Actual initial turn plus native continuation, two exact files and completion with no Chiso kickoff. Native pause, real interrupt, clean process shutdown, same-goal reattachment, resume, completion and Clear; integrated Work observer closure. Stored native API-key credentials worked without provider credential environment variables. Deliberate UTF-8 byte splits in both socket directions preserved an exact Unicode objective and filename. | New chats use private native databases because the plugin assumes one server per database. Retained shared-state chats remain interactive and reject new goal controls. Paused replacement is unavailable. Private profiles import the owning account’s stored credentials through the native `auth export`/`auth import` contract; session and goal databases remain isolated. Native deletion resolves the same account/chat private store as launch, with the goal plugin disabled for standalone inventory/deletion. A real scoped purge removed only its selected native session; a second private chat retained its row and replied again. Legacy sessions retain their original storage root. Native default cap is 50 rounds; Resume resets that budget. Initial native watch recovery also handled an actual active reply and terminal/completion notifications in one socket batch without restoring busy/active state. Activation intent is separate from execution ownership: a real rejected Set left ordinary ACP output unduplicated, while a rejected replacement preserved genuine native execution through exact file completion. Native goal Stop addresses its actual execution ID; an old ordinary-prompt Stop returned not-current, while the matching goal execution cancelled and a separate human Pause was confirmed. Abrupt shutdown during streamed tool input is not qualified. |
| DeepSeek Harness **0.2.0-rc.2**, revision `639ed015` | First-party GoalService, goal tool/command and native round driver. A guarded same-process adapter exposes the installed native service through transport. | Actual two-round autonomous execution/completion without a Chiso kickoff. Native paused storage, restart/reattachment and Clear. A fresh integrated Stop case observed real process exit, then the same native ID/condition paused and disarmed; explicit resume completed the exact file. Native Work observer closure and full-reload state-root/draft/history isolation passed. A real provider error followed by explicit native recovery completed the file on the same adapter without retaining a stale failure. Completed-goal Resume returned 422 without changing revisions or receipts, and both Reset controls were disabled. | The installed SDK/ACP public transports omit this goal API. The adapter is pinned to the examined server/owner-map shape and fails explicitly on a different shape. Retained shared-state sessions are not migrated. Completed-goal Resume/Reset is unsupported; set a new goal explicitly. Restart restores history with continuation disarmed. The installed SDK has no native live steering. Text sent during a running turn rejects before runtime changes with a definite not-sent result, and its draft remains available. Cancel/restart steering is not substituted. Two actual autonomous goal rounds retained the native process and completed after a rejected steer and stale Stop. |
| Pi CLI/SDK **1.0.2**, revision `cd32f772` | Ordinary prompt, steer, follow-up and session persistence; no native objective lifecycle was found in the installed API/RPC/commands. | Ordinary native chat replied normally. Goal control returned 422, the Goal pane explained the missing capability, and the scheduler blocked Pi Work without allocating a worker or changing harness. | **`PI_NATIVE_GOALS_MISSING`**: upstream must supply a durable native goal/control/observation mechanism before goal-backed execution can be supported. Follow-up APIs or extension/application loops are not substitutes. |
| Antigravity managed **1.5.15** examined; official separate **1.5.30** qualified | Native ACP `/goal`, physical generation events and a native terminal marker paired with its settled ACP result. | On integrated source, a running command was interrupted through ACP before native goal cancellation. The native cancelled receipt and human hold survived ordinary messaging, reload and actual SDK/server restart with the same identity, condition and revisions, unchanged input/turn counts and no file beyond the original deadline. Explicit Resume completed the exact file. Evidence, rejected held replacement, Clear and a fresh goal preserved their boundaries. Real scheduled Work completed after its owner recorded both plan steps, outcome and exact bytes, with one native goal prompt and no application continuation. | Independent native goal reads are unavailable; durable receipts retain the actual observation time, control binding and settled terminal proof. Native cancellation can wait for already dispatched tools, so pending cancellation is not a confirmed pause. Version 1.5.15 failed full-registry Work updater registration; 1.5.30 succeeded without replacing the installed binary. Compatibility remains capability based. |
| Amplifier retained legacy CLI **2026.12.11-a2d98f4**, core **2.0.2**, pinned loop-live **0.2.0** | Native CLI CommandProcessor `/goal` and loop-live coordinator state/progress/continuation guard. Only the native CLI's exact activation result is admitted. | Native execution succeeded after private dependency/provider recovery; a finite native Work reached achieved and observer closure. Real native pause and completion were observed. The user's installed interpreter was not modified. | Live resume preserves counters. Explicit settled reactivation uses the native CLI and resets counters, so it is restricted to unlimited goals. **`AMPLIFIER_COUNTER_PRESERVING_RESUME_MISSING`** names the missing upstream no-input resume API. Automatic settled resume and paused replacement are unsupported. |

## Authority, history and recovery

Native read/control freshness is reserved before request dispatch. Older responses cannot replace newer cached completion or receive invented observation time; initial watch snapshots install before ordered buffered notifications. Native observations are fenced by account/state-root scope, native identity,
attachment source, sequence, control version and current condition. A late
snapshot cannot release a human hold or approve a different filed Work goal.
Proposals and evidence are metadata rather than native controls. Older metadata
increments can be reconciled to their actual native control while retaining the
stored controller fence, condition and history. Late native observations after an actual Set or approval timeout reconcile the original receipt across a native epoch change without adding another condition or control revision. Live Stop attaches without waiting for optional goal observation; its native generation fence remains authoritative. DeepSeek goal controls and input share its runtime-close admission boundary. Clear releases a hold only after
its current native result confirms the operation; failure and reload preserve it. If the acknowledgement was lost, a matching native confirmation may reconcile only the existing current Clear intent. An older Clear cannot release a newer Pause. Native already-empty Clear is idempotent, so an explicit retry can complete without replaying a goal or input.
Native terminal state alone cannot close undocumented Work: its required plan,
outcome and evidence must already be recorded. Worker requests to mark native
Work done are rejected; the native observer owns completion. A reserved, approved Work replacement remains retryable when its final Work save fails after the goal ledger changes. The same reference reconciles the partial write while preserving the human pause and explicit capability checks; no second native control is installed.

Recovery reattaches a qualified existing native runtime and reads its current
state. It does not send a recovery/keep-going input or replay an uncertain
submission. A successful attachment read is not resumed progress. Native gaps,
missing model credentials and unsupported individual controls remain explicit.
Ordinary human text and ordinary drafts remain separate from goal execution.

Historical `muxterm-work` records retain their conditions, revisions, receipts,
Work links, transcript history and human holds. They are not native executors.
Unfinished historical application-owned assignments are held for an explicit
native assignment decision; migration never activates a goal, replaces a
harness, releases a pause or fabricates completion.

## Scope qualification

Integrated full-document reload A→B→A used the same chat ID with two actual
DeepSeek native identities and conditions. Each root retained its own unsent
draft and addressed history. A real delayed A goal response released after B
loaded could not replace B. Accepted input IDs and native execution-turn counts
were unchanged. Same-document hash navigation is not credited as a reload;
unauthenticated hot backend replacement without a new document is not qualified.

A disposable environment used two real PAM/OS accounts under one browser
origin and base path. Actual native Codex paused goals were linked as retained
chat pointers; no goal ledger, lifecycle event, input or progress was seeded.
Chiso independently read the native goals. Foreign-account goal reads and Clear
requests returned 401 in both directions; drafts survived account round trips.
An owned Clear returned 202 and a fresh native process read confirmed no Alpha
goal while Bob's exact goal remained paused. Both real sessiond panes reported
the correct OS user, and 390px Chromium had no horizontal overflow. Native and
Chiso input/turn counts remained zero. This qualifies account/control isolation,
not model execution without credentials. The exact owned environment was
destroyed after verification.

Detailed commands, native IDs, source fingerprints, final screenshots, actual
results and remaining limitations belong in the PR. Verification logs and state
inventories stay outside the repository. Requalify affected native contracts
after upstream runtime changes; successful command admission alone does not
establish execution or completion.

## Versioned primary evidence

- Codex 0.174.0 installed experimental protocol export and actual app-server
  requests/responses; Copilot 1.0.28 installed generated RPC declarations for
  `commands.invoke`, `autopilotObjective.getState` and `sendMessages`.
- [Claude native goal semantics](https://code.claude.com/docs/en/goal) and the
  installed 0.3.284 SDK `SDKActiveGoalMessage` declaration. The documentation is
  rolling; the examined CLI/SDK versions are listed above.
- [OpenCode native goal implementation](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/core/src/plugin/goal.ts),
  [RPC schema](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/schema/src/goal.ts),
  [ACP metadata](https://github.com/anomalyco/opencode/blob/9f37636147b5426080bb14cac524cca7ca71f116/packages/cli/src/acp/sessions.ts).
- [Unified native task controller](https://github.com/microsoft/amplifier-unified/blob/aaea70dc1a608a80a76b001334bf00daa5b4f4ca/amplifier_web/task_continuity.py),
  [runtime controls](https://github.com/microsoft/amplifier-unified/blob/aaea70dc1a608a80a76b001334bf00daa5b4f4ca/amplifier_web/runtime_controls.py),
  [native conversation actions](https://github.com/microsoft/amplifier-unified/blob/aaea70dc1a608a80a76b001334bf00daa5b4f4ca/amplifier_web/service.py).
- [DeepSeek goal service](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/packages/goal/goal/README.md),
  [native round driver](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/packages/goal/goal-round-driver/README.md),
  [SDK protocol](https://github.com/deepseek-ai/deepseek-harness/tree/639ed015397290b3745d163aafe02ffee4aa3f84/packages/sdk/protocol).
- [Pi examined source](https://github.com/earendil-works/pi/tree/cd32f7725fdbddbaecdff5b1e68491563394e0ca/packages/coding-agent).
- [Antigravity goal cancellation](https://antigravity.google/docs/commands/goal/),
  [ACP cancellation](https://antigravity.google/docs/ide/extensions/acp/), and
  [examined 1.5.15 release](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.15),
  and [qualified 1.5.30 release](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.30).
  ACP cancellation alone is a turn operation, not proof of goal disarm.
- [Legacy Amplifier CLI](https://github.com/microsoft/amplifier-app-cli/tree/a2d98f4358f23bcd5ddcab5e268b2650f173f95d)
  and [pinned loop-live implementation](https://github.com/microsoft/amplifier-module-loop-live/tree/36d242ed2a3a061e2e670779ca646edf85f006be).

Antigravity persisted-Clear recovery was also verified after dropping the real successful Clear response and live observations through the actual RPC deadline. Goal GET recovered the nested settled native receipt and released only the matching current human Clear hold. A newer human Pause remained held; only a subsequent explicit Clear released it. No native control or input was replayed.

The OpenCode initial watch subscribes before its native goal read. A real native active read was held inside that transport while completion arrived; releasing its original result retained complete/idle state and the exact goal file. For Unified, approving a different replacement and starting it in one action while the current goal is held is explicitly unsupported: HTTP 422 preserves the proposal, condition/control revisions, receipts, native paused task and human hold. Approve the replacement while paused, then explicitly Resume the saved native task.

DeepSeek native edit preserves phase and activation. An explicitly started replacement now resumes a disarmed edited goal using its new native revision; an already armed edit receives no extra Resume. Fresh real native browser/sessiond cases confirmed both exact files and completion, stable goal identities, edit-plus-resume versus edit-only revision increments, and one accepted opening input each.
