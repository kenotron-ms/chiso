# User action gates — Work #276

Audit baseline: `50d5ec496c7dfe7c02d180a8bccdd413b11e225d` (main, 2026-12-14).
This report changes no product behavior and requires no release. References below
identify the baseline files and lines; reproduction and static findings are distinct.

## Ranked corrections

| Rank | Action, source and trigger | Scope and observed result | Smallest correction / ownership |
| --- | --- | --- | --- |
| P0 A | Send, steer, create/resume: [`ensureContext`, `ensureRuntimeLocked`, `ensureAmplifier`](../../internal/server/sdk_chat.go#L946), especially lines 974–983, 1027–1057 and 1186–1194. A semantic config/credential fingerprint changes or becomes unknown while a runtime is busy. [`canDefer`](../../internal/server/agent_runtime_identity.go#L77) permits only executable-only changes. | Any working/starting **non-Amplifier** chat blocks an incompatible admission for every harness in the shared process; Amplifier has its own group. Existing human send/steer returns 409, new-chat ensure returns 422, before native input. Unknown identity also refuses idle input; activity is not required for that branch. **Reproduced by Work275 on this exact revision** with only `model_verbosity` changed; both active browser steer and idle peer send fail. This does not demonstrate an account mismatch. | **Work275 owns the urgent correction**: retain established native account/root/session identity across ordinary config changes; automatically reconcile necessary launch changes. Separate settings freshness from actual ownership. Do not duplicate that fix or defer it for this audit. New-chat and Work selection callers share the ensure path and need the same scoped treatment. |
| P1 B | Update/reinstall: [`handleAgentLibraryAction`](../../internal/server/agent_library.go#L762), [`startLibraryOperation`](../../internal/server/agent_library_operations.go#L199), [`retryLibrarySetup`](../../internal/server/agent_library_recovery.go#L156). `libraryHasActiveChats(id)` or `libraryHasProtectedSetup(id)` is true. | Installation guard is **same harness, all chats**, not all agents. A retained authenticated setup PTY also blocks update even without a model turn (definitions at operations lines 586–606). HTTP409 “Finish active agent work…”; frontend converts this to “This agent is in use” and View active chats/Open active setup at [`renderRecovery`](../../web/src/components/chiso-agent-library.ts#L479). | Follow-up B: permit installation preparation and replacement independently of active sessions; retain running executable generation and recover native sessions automatically. Fence only an actual conflicting installer/setup write. Keep existing command receipts and package ownership checks. Removing only the HTTP check is insufficient: operation and retry paths repeat it. **Active-chat branch reproduced below; authenticated-setup branch is static.** |
| P1 C | Runtime repair/restart: [`handleAgentRuntimeAction`](../../internal/server/agent_runtime.go#L434) lines 440–482. Any active chat or native `runtime-busy` result refuses ordinary stop/restart; unavailable busy inspection gives 502. [`watchAgentInstalls`](../../internal/server/agent_runtime.go#L176) also waits for the entire group to be idle. | Every non-Amplifier harness shares this scope, including a request aimed at an unused different harness. Amplifier is separate. [`action('repair-runtime')`](../../web/src/components/chiso-agent-library.ts#L402) reaches the refusing endpoint; status Refresh is a different operation. Explicit Force restart is available behind confirmation and marks affected inputs uncertain; it does not automatically reattach/recover them (runtime lines 489–550). | Follow-up C: separate native worker refresh from shared bridge lifetime; recover/reattach affected durable sessions automatically without replay. Keep confirmation for deliberately destructive force restart. Do not remove the check and blindly kill all workers. Work275 may remove admission consequences but does not by itself establish this maintenance behavior. **Behavioral evidence below.** |
| P1 D | Cross-chat wait: [`callSDK`](../../internal/server/sdk_chat.go#L1470) holds a shared runtime read lock through native receipt I/O; the runtime action takes its write lock at runtime line 434. Go's waiting writer excludes later readers. A slow input followed by a restart can therefore delay Stop/steer in unrelated chats. [`handleSDKChat`](../../internal/server/sdk_chat.go#L3674) also holds `workSendMu.RLock` through resume/send; [`applySDKWorkUpdate`](../../internal/server/sdk_work.go#L1176) takes the global writer. | **Static concurrency finding**, not a reproduced deadlock: all shared-runtime admissions/controls for the runtime gate; all Work updates and most chat sends for `workSendMu`. Direct human Antigravity text explicitly releases its Work/adapter admission locks before receipt waiting (sdk_chat lines 3825–3834); that exemption does not release `runtimeGate`. Request deadlines bound native I/O, but that is still a possible minutes-long cross-chat stall. Per-chat `adapterLock` separately serializes receipt admission. The install watcher already uses TryLock specifically to avoid this pattern (runtime lines 165–174). | Follow-up D: keep generation/ownership reservation atomic, release shared locks before awaiting receipts, or use a non-waiting lifecycle reservation. Narrow Work transition fences to the owner/target, preserving the peer-input protection race. Verify a held receipt plus concurrent Stop, unrelated send and unrelated Work update. Do not remove serialization without retaining receipt/ownership fences. |
| P2 E | Launch UI: [`ChisoNewChat.send`](../../web/src/components/chiso-new-chat.ts#L717) lines 721–731 requires current start options and a successful catalog; catalog loading/error demands another send. Send rendering at line 857 does not disable every matching early-return condition. `creationUncertain` at line 720 reconciles a previous creation before considering a changed draft. | **Static UI finding**, confined to that new-chat composer/creation receipt. No global active-chat check here. Metadata failure can swallow a click into discovery/retry copy even when explicit harness/model are otherwise valid. An uncertain creation must not be replayed. | Follow-up E: allow explicit valid selection to reach native admission without unrelated catalog freshness; make pending selection state accurately visible. Bind receipt reconciliation to the same creation/target, allowing a separately identified new request without replaying the old one. Preserve missing-harness and invalid selection errors. |
| P2 F | Chat settings: [`select`](../../web/src/components/chiso-sdk-chat-settings.ts#L178), choice/range controls at lines 210, 228, 236 and 297 disable every selection and even bundle/mode reads while `turnBusy`. [`sidecar select`](../../sdk-chat/sidecar.mjs#L786) rejects current-turn changes. | **Static**, same session only. Native limitation exists for mutating a running turn, but it does not establish a need to block read-only bundle/mode lists or future-message preferences. Global agent defaults use [`savePreferences`](../../web/src/components/chiso-agent-library.ts#L290) and have no active-chat check. | Follow-up F: permit read-only catalog operations and stage supported next-message settings. Retain actual native current-turn mutation limits and permission consent. Unified already distinguishes current versus pending configuration; use its returned revisions. |
| P2 G | Update preparation: [`callSDK`](../../internal/server/sdk_chat.go#L1385) rejects **all** SDK operations when `updateUntil` is set, before distinguishing accepted controls. [`saveWorkLocked`](../../internal/server/sdk_work.go#L547) and [`Work graph`](../../internal/server/sdk_work_graph.go#L235) reject writes too. [`beginAutomaticAdmission`](../../internal/server/automatic_update.go#L390) briefly sets this gate before checking active Work. | **Static**, server-wide bounded admission window; not evidence that active chats themselves are forbidden. Ordinary preparation can transiently refuse human controls/Work metadata. `activeUpdateWork` deferring an automatic app replacement is a distinct decision and protects live host sessions. | Follow-up G: narrow the quiescence window to the actual upgrade handoff; preserve accepted Stop/steer and durable Work updates through it. Verify only in the deployment DTU required by AGENTS.md. Never test self-update against the host's live server. |

## Guards to preserve or narrow carefully

| Guard / exact source | Action and actual boundary | Classification |
| --- | --- | --- |
| [`validateNativeAuthWitness`](../../internal/server/agent_runtime_auth.go#L52), root/config recheck in [`sdkRuntimeConfigIdentity`](../../internal/server/agent_runtime_identity.go#L258) | Dispatch witness refuses unavailable/mismatched observed authority; root object/account changes must not silently target another identity. Authority currently incorporates full settings/executable metadata at auth line 157, so a “settings changed” error alone does not prove an account change. | Preserve actual account/root ownership; remove freshness coupling under A/Work275. The 30-second negative cache is an availability observation, not user authorization. |
| [`humanBrowserRequest`](../../internal/server/sdk_chat_goal.go#L27), [`connectionSetupOwner`](../../internal/server/connection_setups.go#L113), authenticated route wrappers | Browser origin/authentication and setup ownership; force restart also requires a human and current instance confirmation. | Genuine request/ownership/consent boundary; preserve. |
| [`handleSDKChat` input validation](../../internal/server/sdk_chat.go#L3608), lines 3695–3718 | Invalid source/side-parent/content/attachments, already-submitted Antigravity ID, exact compose configuration mismatch, stale recovery action. Scope is request/session/ID. The compose digest fences a chosen setting, unlike the whole runtime fingerprint in A. | Preserve source isolation and duplicate protection. For stale ordinary model metadata, reconcile the selection; never silently elevate a permission setting. |
| [`send`](../../web/src/components/chiso-sdk-chat.ts#L3640), [`sendVoiceButton`](../../web/src/components/chiso-sdk-chat.ts#L3899) | Busy text becomes steer. Pending input receipts, background settings loading, recovery state and Stop pending do **not** globally disable subsequent text. Uploading/failed attachments and attachments during a working turn are blocked. Explicit failed/previewed settings can refuse idle send via `sendIssue` (settings line 92). | No general frontend receipt/active-chat lockout found here. Keep no-replay reconciliation; preserve authored drafts. Confirm or discard an explicit failed permission/provider change rather than silently using it. |
| [`stopGeneration` / `stop`](../../web/src/components/chiso-sdk-chat.ts#L3800), [`handleSDKChatInterrupt`](../../internal/server/sdk_chat.go#L3957), accepted-control classification at sdk_chat line 1417 | Same-generation Stop only; duplicate pending Stop is disabled. Stale generation returns `not-current`; missing native activity cannot safely identify the target. Pause/clear/interrupt/answer controls retain an already-running runtime, unlike send. | Preserve generation targeting. A stale browser flag is not native authority; refresh generation automatically. Shared lock delay D remains a separate risk. |
| [`goal control`](../../internal/server/sdk_chat_goal.go#L239), [`resume`](../../internal/server/sdk_chat.go#L1711), interrupted-turn button at chat UI line 3511 | Explicit human pause, approved goal revision and request ownership bound restart/continuation; recovery button is hidden for human-paused goals. | Genuine human-intent boundary. Transport reattachment must preserve a pause and must not infer permission to run another model turn. |
| [`workEligibleLocked`](../../internal/server/sdk_work_scheduler.go#L50), [`handleSDKWorkStart`](../../internal/server/sdk_work_start.go#L186) | Filed goal/readiness, human hold, project pause, dependencies, existing owner/dispatch and per-project parallelism; uncertain dispatch returns retained identity. | Preserve explicit scheduling choices and no duplicate kickoff. No “any chat is active” admission gate here; selection indirectly reaches A/catalog readiness via [`selectWorkConfiguration`](../../internal/server/sdk_work_config.go#L188). |
| [`applySDKWorkUpdate`](../../internal/server/sdk_work.go#L1292), lines 1398 and 1468–1475; [`handleSDKControlSend`](../../internal/server/sdk_chat_control.go#L340) | Expected revision/owner/goal match, pending peer input before protecting an owner, agent-to-protected-owner input policy. Human browser sends are exempt from that agent policy. | Real scoped ownership/uncertain-input boundaries, not evidence of human-message blocking. Our peer-coordination call hit this 403; the Work-comment tool route also returned 404 on the installed server. Keep the distinction from A. |
| [`codexInstallMethod` / `resolveCodexUpdate`](../../internal/server/codex_update.go#L49), library lines 737–744 and 836–845, setup operations lines 487–522 | Unknown installation owner, unsupported host setup, changed update target or setup daemon/operation identity. | Genuine missing capability or exact-operation fence. Do not convert a standalone/custom install into a global npm replacement. This prerequisite was observed during fixture preparation. |

## Native adapter coverage

All nine entries in [`managedChatHarnesses`](../../internal/server/agent_runtime.go#L23)
were traced through shared admission, installation, recovery and frontend controls.
Only the Codex paths below have behavioral reproduction; the rest are source findings,
not claims of authenticated/provider verification.

| Harness | Native input / recovery evidence and limitation |
| --- | --- |
| Codex | [`steer`](../../sdk-chat/codex-stream.mjs#L482) calls native `turn/steer` with thread/turn and exact client message ID, then journals acceptance. Resume uses retained native thread ID. Native implementation exists; A is an app preflight refusal. |
| Claude | [`sidecar send`](../../sdk-chat/sidecar.mjs#L907) requires one unambiguous in-flight input before injecting; native consumption determines acceptance (lines 175–181); finish-before-consumption becomes uncertainty (lines 319–324). Do not label that a global active-chat gate. |
| Copilot | [`steer`](../../sdk-chat/copilot-stream.mjs#L264) refuses pending goal control/admission for this session, then uses native `send({mode:'immediate'})`. Static opportunity: narrow bookkeeping serialization rather than a retry chore; preserve native goal control ordering. |
| Pi | [`send`](../../sdk-chat/pi-stream.mjs#L80) uses native `steer` for a working session and native preflight receipt for a new prompt. No unrelated-session native check. |
| DeepSeek | [`send`](../../sdk-chat/deepseek-stream.mjs#L72) explicitly lacks native steering. [`interrupt`](../../sdk-chat/deepseek-stream.mjs#L166) closes its chat-owned runtime because the SDK lacks cancellation; later input reinitializes it. Code-evidenced capability limit, not reproduced native coverage. |
| OpenCode | [`ACP send`](../../sdk-chat/acp-stream.mjs#L800), especially lines 835–844, requires advertised `_session/steering` and injected result. Absent extension is a genuine current native prerequisite. |
| Antigravity | Same ACP adapter, separate [`steerAntigravity`](../../sdk-chat/acp-stream.mjs#L913), native session/turn fencing and receipt map at lines 807–815; missing acceptance for the same input cannot authorize replay. Legacy migration in host resume is not permission to create a second uncertain input. |
| Amplifier Unified | [`send`](../../sdk-chat/unified-stream.mjs#L752) uses generation/interruption revision for steer, skips normal configuration restoration for it, checks supplied access revisions, and retains command receipts. [`selectExecution`](../../sdk-chat/unified-stream.mjs#L419) exposes native management operations. Remote host auth/availability is a real prerequisite; no hosted Resolve substitution was used. |
| Amplifier (legacy) | Separate supervisor group through host [`ensureAmplifier`](../../internal/server/sdk_chat.go#L1175); same settings-change refusal within that group. Existing supervisor SDK session continuity must be kept; no authenticated Amplifier runtime was exercised by this audit. |

## Behavioral evidence and limits

Messaging: independently inspected Work275's baseline `verification.json`, server log,
browser screenshot and verifier. Baseline source matches this report. Native Codex
0.177.4 reached an owned Responses provider and held a real native turn; changing
only `model_verbosity` caused browser steer ID
`c1d3883d-639f-4fbd-8ff5-957b65226933` and an idle peer send to return
`409 Agent settings changed; refresh when idle`, with normal send `not-sent`.
Native thread `01a276d9-ac67-7af3-954a-84a094b66ceb` and turn
`01a276d9-ac6f-7dc1-aae6-ecd6f42766dc` were captured. The native transport
and sessiond were real; inference timing, credentials and catalog were owned fixtures.
This proves the app gate, not production account access or all-adapter behavior.

Maintenance: a fresh supported `make dev-local` profile on port 38313 used real
sessiond, native Codex 0.177.4, a private state root, an owned Responses provider
and controlled npm offer metadata (0.178.0). The browser's actual **Update** button
returned 409 “Finish active agent work before changing this installation”; its
visible result is [captured here](user-action-gates/update-blocked.png).
The official native payload ran unchanged; only package-layout/offer metadata was
controlled. No installer or tarball download ran. This proves admission refusal,
not safe completion of a future package replacement.

Both Codex restart and unused Pi restart returned 409 naming the same active Codex
chat. These were backend probes from the real browser context, not clicks on a
visible Repair runtime control; its UI mapping is a static trace. The actual
**Check status** control returned 200 while the native thread and turn stayed
unchanged and working. Releasing owned inference completed that same turn.
Native thread: `01a276e9-43b3-7293-aadf-72f0dcfb239a`; turn:
`01a276e9-43da-7850-ac30-c7265ca98e10`. Playwright CLI independently
opened, snapshotted and [captured the running native chat](user-action-gates/native-chat.png),
then closed successfully. This is not a demonstration of automatic runtime
replacement or cross-adapter recovery.

Work275's [PR #876](https://github.com/kenotron-ms/chiso/pull/876) is the separate
Codex correction, still open when inspected. Its final native rollout evidence
was also read: two exact `UserMessage.client_id` values and authored steer texts
were consumed on the same native thread/turn before completion. Other harness
compatibility checks remain unchanged in that PR; A is not globally resolved.

All owned audit servers, sessiond/native transports, CLI contexts and listeners
were stopped and checked absent. The audit-started shared browser service was
gracefully drained with zero leases; its exact browser/service PIDs, descriptor
and lock were checked absent. Production was untouched. Final `check:fast`
passed with zero errors after applying the repository's existing dependency
patches; `go build ./...`, `go vet ./...` and report link/diff checks passed.
Transient logs, machine listings and failed setup attempts remain outside git;
only this report and two final evidence screenshots are committed.

Related active Work read during audit: #275 owns A; #271 owns hosted Resolve
Settings and #272 Docker Sandboxes. B–G are independently actionable scopes above;
they were not silently added to those deliveries. No new implementation Work,
review bot, recurring job, release or production restart was requested.
