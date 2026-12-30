# Shared Work and native goals

Ordinary requests run in the current conversation. Work optionally records durable ownership, progress, coordination and dependencies. A native goal optionally authorizes persistent continuation. Agents choose either, both or neither from accepted intent and maintain the bookkeeping; people supply outcomes and decisions rather than administer records.

`create_work_item` defaults to `mode=tracking` in MCP, even with optional `goal_condition` record text. Ownership defaults to the calling chat. Tracking requires no native goal or validator and never schedules, creates a chat, inherits a remote execution preference, consumes scheduler capacity or protects the chat as a dispatched worker. A compact plan helps substantial work but is not required for ordinary records. Keep acceptance, corrections and delivery scope on the record. Complete it with the current revision, finished plan, concrete `outcome`, `evidence` and `status=done`. Resolve agent-recorded waits from authoritative evidence within standing scope; retain human holds, Stop, required decisions and uncertain-input identity.

Goals can run without Work. `update_work_item` with `link_goal=true` records an already applied native goal identity/revision on tracking Work; false unlinks it. Linking does not activate or control the goal. Goal revisions and completion do not rewrite, reopen or close tracking records; closing tracking does not pause a standalone goal. Relink deliberately after a goal revision. The Work view shows its own status separately from optional native state.

Use explicit `mode=scheduled` for an authorized separate execution or dependent handoff. This retains the checked-condition scheduler/native-goal path described below. Existing persisted mode-less records and graphs retain scheduling. Older HTTP requests supplying a goal without mode retain the same compatible behavior; new MCP calls schedule only with explicit `mode=scheduled`. Use that mode with `draft=true` for scheduled drafts. Tracking stays in its current conversation.

The [checked separation contract](../../proofs/work-separation/README.md) defines success around natural-language judgment, proves the native/Work boundaries in Lean and maps them to implementation and real verification. It does not introduce a runtime approval gate.

## Scheduled Work and legacy review

A scheduled Work item contains its checked goal condition and a short execution plan. Filing queues it when project controls and dependencies allow; the scheduler installs the condition as the selected worker's native Chat Goal. A human can explicitly ask for a draft before filing. The scheduling and legacy review paths below apply to scheduled Work, not current-chat tracking.

## Start in a chat

Tell a chat what outcome you want. For example:

> Add project search. Capture this as a Work item, draft a clear stopping
> condition for its worker, and let me review it before anything starts.

For a scheduled request, the chat calls `create_work_item` with `mode=scheduled`, the brief,
acceptance criteria, goal condition, next action, and a compact `plan` with
`plan_protocol`. Each step starts `pending` and has a stable lowercase ID.
The plan describes the major steps and when to report progress; the goal
condition remains the completion contract. The server checks the condition
before filing. If you explicitly ask to review a draft first, the chat uses
`draft=true`; draft revisions stay in Work history until you approve and file
the exact condition.

For a broader request, the chat first describes the smallest integrated outcome.
It uses `create_work_graph` when parts can deliver separately verifiable
capabilities or reusable handoffs. Each node includes its own scope, goal,
evidence, and blocked exit. The final node verifies the integrated outcome
and tracks release. A prerequisite link means the downstream node needs a
specific upstream result. Independent nodes can start as project capacity
allows.

Graph filing validates and saves all nodes together. If a goal check fails,
the chat revises the affected goal and rechecks the graph before submitting.
If delivery is uncertain, replay the same submission with the same
`client_ref` to retrieve the existing items. Work details link to the other
outcomes and show the completion state of each prerequisite.

A goal draft is reachable in two places:

- The creating chat's **View work** action opens the Work detail review sheet.
- The project's Work tab opens that same sheet from the item row.

The sheet shows the brief and acceptance criteria, an attached design preview
for UI Work, the exact goal rendered as safe Markdown with a raw view, the
current revision's goal check, and then the decision. Earlier drafts are
collapsed in history. **Approve only** records your
approval and leaves the item in Draft. **Approve & start** approves that exact
condition and marks the item Ready in one action. If you approved earlier,
**Start work** marks it Ready later. Ask the chat to revise the condition if it
has the wrong outcome or stopping point. A changed draft or substantive Work
brief revokes an unstarted approval. Stale review clicks return 409 and require
a refresh. Agent tools cannot approve the condition or release a human hold.

Filed Work must pass the goal check for its exact current revision. For an
explicit draft, the browser enables approval after that check passes. The check reports actionable findings for missing
outcomes or boundaries, blocked and external-refusal exits, and known goalify
failure patterns. It checks direct conflicts between stated limits and required
actions. The human still judges the condition's meaning. Existing Work records
remain reviewable under their original approval rule.

For new UI Work, set `ui_work=true` on `create_work_item` or use a UI label such
as `ui`, `ux`, or `frontend`. Attach `design_preview` with a `version`, an
openable `artifactUrl`, and `desktopImageUrl` and `phoneImageUrl` for affected
surfaces. Set `affectsDesktop` and `affectsPhone` to name the affected surfaces;
without either flag, both images are required. Missing previews keep approval
unavailable. Non-UI Work has no preview requirement.

The Work tab also has project-level play/pause and a parallelism slider.
Paused projects retain Ready items in the queue. Dependencies must be `done`
before an item is eligible. Older Ready items without an approved goal need a
goal draft and approval before the scheduler can send them to a worker.

## What happens when Work is Ready

Chiso's scheduler creates a new worker chat by default. It reuses a chat only
when that chat completed a direct prerequisite Work item, is ready and goal-free
in the same project, owns no unfinished Work, and its configuration remains
available. A recent chat, similar title, or participant link alone does not
establish useful context. Archived and human-paused chats are excluded. The
scheduler never uses the creating chat as the worker. It reserves a dispatch on
the Work item and creates a new chat without an opening turn if needed. It then
installs the filed or approved condition as that chat's native goal. Only after native acknowledgement and
observation of the exact applied revision does it send the Work ID and
execution instructions. The worker reads the record,
claims it with `update_work_item`, pursues the native goal, and records
step changes, progress, evidence, blockers, and outcome on Work. The goal ledger records the
same condition, its Work filing or approval provenance, native receipt,
and goal progress.

Each new scheduler dispatch creates a fresh worker chat. Completed prerequisites
make dependent Work eligible to run. Existing dispatch recovery uses the chat
recorded on the dispatch.

The scheduler checks the item's harness choice or the configured AI default
against available Work harnesses. The model catalog supplies the default
provider, bundle, model, and reasoning effort. If the chosen harness or settings
are unavailable, the scheduler records a selection failure. The Work activity
timeline records the effective settings and goal mode. Work approval authorizes
the exact filed condition, and native goal installation checks the goal ledger's
`controlVersion`.

A dispatch is `preparing`, `sent`, `claimed`, `uncertain`, or `failed`. A native
control or input whose acknowledgement is uncertain is never silently
replayed. Inspect the linked chat and Work history before calling
`reset_work_dispatch` with the current revision and a reason, then use
`start_work_item` with a new `client_ref` if a retry is appropriate.

## Check in and steer

Open the project's Work tab to see what is in motion, ready, waiting, blocked,
or finished. Filter by label, then open an item for its condition, dependency
links, assigned chat, and activity timeline. Follow the chat link to inspect
its full transcript and native Goal tab. The Work tab surfaces goal drafts,
reviews, blockers needing a human, and uncertain dispatches.

Tell the creating or worker chat what changed. It can update the Work brief,
next action, progress, or blocker and ask you to review a revised goal. A goal
condition cannot be changed after dispatch; steering the running native goal
requires its own human goal control. A human pause remains in force until a
human resumes it.

## Recover Work after accidental archiving

Restoring a chat alone leaves its unfinished Work cancelled. After explicitly
asking to continue the same task in the restored owner chat, use
`restore_archived_work` with the original `work_id`, unchanged `owner_session_id`,
current `expected_revision`, a stable `client_ref`, and a `reason` recording the
recovery request. The corresponding operation is
`POST /api/sdk-work/{id}/restore`, with `clientRef`, `ownerSessionId`,
`expectedRevision`, and `reason`.

The owner chat, an authenticated human, or a trusted same-user external tool can
request recovery. Other chats cannot. The operation requires an actual
archive-induced cancellation and a restored owner; it cannot recover deliberately
cancelled Work. It retains the Work identity, dependencies, goal, finished plan
steps, evidence, history, and existing dispatch. Retrying the same request returns
the current record without replaying effects.

Recovery restores the previous blocker when available. Tracking Work needs no
native goal to recover; readiness and Work holds still apply. Scheduled Work
retains its filed-goal and owner-goal checks: human holds and paused, changed, or
unconfirmed owner goals keep recovered Work blocked. Goal controls still require
their existing authorization. Recovery itself never resumes a goal, starts a
turn, or dispatches another worker. Read the recovered Work and owner's
Goal tab before continuing.

## Fields and tools

`createdBy` is immutable provenance; `ownerSessionId` is the current worker.
`reviewerSessionId` and `sessionIds` link other chats. Work also stores title,
brief, source, `acceptanceCriteria`, `nextAction`, project IDs, labels,
`dependsOn`, status, readiness, progress, blocker, outcome, dispatch, revision,
and attributed updates. `waitingOn` is derived from unfinished dependencies.
The goal fields are `goalCondition`, `goalRevision`, `goalCheck`,
`goalApprovedRevision`, and `goalApprovedAt`. New records also carry
`reviewVersion`, `uiWork`, and `designPreview`.

`plan` is a list of stable step IDs, readable titles, and statuses: `pending`,
`in_progress`, `done`, `blocked`, or `skipped`. `planRevision` counts explicit
replans, and `planProtocol` describes update checkpoints. Supply
`plan_protocol` whenever `create_work_item` includes `plan`. The worker uses
one `update_work_item` call with the current `expected_revision` to change one
or more `step_updates` alongside Work status, summary, progress, and next
action. The response includes the current record and owner unread-comment
attention. Report on claim, meaningful milestones, blockers, replans, and
completion. Review comments for required follow-up. Routine unread comments
stay in Activity and preserve the owner’s read cursor when Work closes.
Replanning
sends the full plan and `plan_reason`; changing `plan_protocol` also requires
that explicit replan. New steps start pending and can advance through
`step_updates` in the same call. Activity retains attributed before/after steps. Done or
skipped steps cannot be rewritten, and Work cannot be done while planned steps
remain pending, in progress, or blocked. Older Work without a plan still works.
Resume a blocked step through `in_progress`; `blocked` cannot return to `pending`.
The Work progress count and bar use steps that are not skipped; skipped steps
stay visible in the checklist and get their own count.

For progress reports, send `summary` as one short sentence about the change or
decision (up to 160 characters). Put diagnostics, links, and lists in `text`
as Markdown. The Work timeline shows the summary first and lets a reader open
the full formatted update. Older long reports without a summary get a short
preview; their original text remains available. When a report omits an explicit
`progress` value, its summary becomes the current one-line progress shown at
the top of the Work detail page.

`create_work_item` defaults to tracking in MCP. Use explicit `mode=scheduled` to file checked execution, and add `draft=true` for a requested scheduled draft. `update_work_item` records later changes with `client_ref` and
`expected_revision`. For draft review, the browser's
`POST /api/sdk-work/{id}/goal/approve` accepts the exact condition, both Work
and goal revisions, a stable `clientRef`, and optional `ready:true`. Only a
human browser may call it. `POST /api/sdk-work/{id}/goal/check` records a
revision-bound check after comparing those same exact fields. `list_work_items` and `get_next_work_item` can
filter by project and labels. `get_next_work_item` is a read, not a claim;
items without a filed or approved goal, held or paused items, full projects, and items
with unfinished dependencies are skipped. `start_work_item` requests a manual
handoff when the scheduler is playing. A direct `update_work_item` claim is
accepted only if that chat already has the exact filed or approved native goal applied
and authorized; the ordinary path is the scheduler handoff.

Each Work mutation is idempotent by `client_ref`; revision fences prevent a
stale assignment or approval from silently replacing newer work. Sparse
`work.goal.proposed` and `work.attention` notices reach the relevant chat;
ordinary Work updates remain on the record and in topic subscriptions rather
than flooding the main transcript.


## Delegate implementation to Amplifier Resolve

Open the project's Work list and choose **Work settings → Run new Work with →
Amplifier Resolve**. The choice saves immediately and uses the project's linked
Resolve configuration. Choosing **Chiso** keeps future Work local. Switching back
to Resolve reuses the connection; it does not repeat setup.

New Work, graph nodes and Inbox intake snapshot the choice. Existing drafted,
queued and running items keep theirs. An individual Work can choose Chiso or
Amplifier Resolve in its Execution tab before dispatch.

Connection details and publication/merge policy belong to the project and the
requested Work. Chiso does not present upload, publication or merge permission
switches. Only an actual missing connection or another blocker needs a question.

Work tagged to several projects inherits their preference when the effective
selections agree. Conflicting defaults require an explicit per-item execution
choice. A filing retry retains its original snapshot even if those defaults
later disagree.

When Resolve is selected, **Resolve project** lists member projects from the linked
service. Loading or a listing failure preserves the configured selection. The
project chat can read the same catalog with `get_project_resolve_projects`.

You can also tell a chat to make Resolve the project's preference. It reads
`get_project_work_settings`, then uses `set_project_work_execution` with the current
version. A one-off delegation request changes only that Work, not the project.

Work can use `execution.target: "resolve"` independently of its `harness`.
The harness selects the local coordinator; the Resolve smart-tool owns hosted
preparation, submission, observation, questions and receiving. The coordinator
reviews and verifies the returned work against the filed condition before normal
Work completion. Projects without a saved preference and existing items without an execution selection retain native execution.

When filing scheduled Work with `create_work_item` (or a `create_work_graph` node), include `mode=scheduled` on the item and the execution selection:

```json
"execution": {
  "target": "resolve",
  "service": "my-configured-service",
  "allowed": ["submit", "upload"]
}
```

Configure hosted services in Settings → Sandboxes. Chiso installs the pinned
canonical API client in an app-managed environment without the local Agent extra.
Existing canonical aliases can be imported; a legacy operator-selected
`CHISO_RESOLVE_PYTHON` remains supported. `get_resolve_readiness` checks local
client availability; it does not establish service
credentials or model access. Work uses its reserved private state directory for receipts;
the app imports only the selected service's public binding metadata there without
copying bearer credentials or changing existing bindings. Client installation is
an explicit Settings action; Chiso never deploys a Resolve service. Work uses
deterministic hosted Goal delegation without a local preparation model. A missing client,
service, credential or required choice is recorded as a Work blocker. Coordination
supports Codex, Claude, Copilot, OpenCode and Amplifier Unified. An unsupported
selected coordinator blocks visibly without falling back to local implementation.

`allowed` is the effect ceiling, not a service grant. `submit` is required;
`upload` permits sending selected source files. Add `publish` only for authorized
publication and both `publish` and `merge` for authorized merge. Repository access,
immutable source revision and service policy still apply. Optional `projectId`
preserves a caller-selected Resolve project; otherwise the smart-tool handles
ordinary default selection. Authentication is configured privately; never put
credentials in Work, source archives or tool requests.

Before dispatch, open the Work item's Execution tab and choose **Change execution**
to select **Chiso** or **Amplifier Resolve** using the linked project configuration.
Save the selection before making the Work eligible to run. Execution freezes
at dispatch. Work's normal project pause, dependency and parallelism controls still
apply. The local coordinator occupies its ordinary Work slot while hosted work runs.

Dispatch reserves `resolveRun.operationId` and a private `stateDirectory` before
starting the coordinator. The owner calls `run_resolve_work`, then polls the returned
ID with `read_resolve_work_operation`. These use the canonical Python library's
`Resolve` and `surface.invoke`; the CLI is a thin adapter over that same surface.
Chiso retains private invocation requests and responses and never automatically
retries a lost acknowledgement. Repeating a `client_ref` returns its original
invocation. A server restart without a durable response leaves it uncertain.
The exact complete returned `InstanceRef`, explicit source revision, local model,
service/project and effects remain bound to the original submission. The owner
can record independent observations through `update_work_item`, but cannot replace
the app-owned invocation scope. Receipt-safe continuation uses that same private state,
including after a Chiso restart or coordinator recovery; an uncertain create must
be inspected rather than submitted under a new identity. Hosted goal scope cannot
be replaced in place; file new Work for a different outcome.

Deterministic preflight preserves the complete filed condition as
`original_intent` and includes it verbatim in the hosted condition, with an explicit
execution boundary and pinned source. The hosted worker owns the repository work,
deliverable contents and hosted checks. The local coordinator owns Chiso APIs,
private caller receipts, canonical retrieval, caller-local file delivery and
independent acceptance. The boundary does not omit deliverables or grant effects.
Hosted success alone leaves Work incomplete until the coordinator verifies every
filed acceptance and delivery requirement. Existing frozen requests retain their
original condition and receipt ancestry; this boundary does not rewrite them.

For a lost acknowledgement, call `run_resolve_work` with capability `recover` and
`arguments: {"call_id": "ORIGINAL_INVOCATION_ID"}`. Recovery reads the exact
submission/answer receipt. For continuation or receiving, it uses the canonical
tool's retained request with the original answers, model, scope and destination.
Receiving verifies existing files and its receipt without overwriting them.
A missing or unknown receipt never establishes remote absence or authorizes a
replacement create. If the original call is still running, keep polling its ID.

For repository-backed deterministic preflight, supply the immutable
`source.repository`/`source.revision` and an explicit `source.base_ref`, plus
hosted `inputs.repo_url`. Chiso supplies a `repository_access` request for that
repository, base ref and SHA, a distinct operation-owned head ref, platform route
and `contents:read`. This requests access; the service independently checks its
actual repository grants. Read-only Work selects `delivery_mode: "handback"`.
Alternatively supply `repository_access` explicitly with repository, base_ref,
base_sha, head_ref, route and permissions. Chiso preserves it, checks it against
the pinned source, and requires publication scope for any write request.
`repo_url` uses singular access; pinned multi-repository workspaces keep their
explicit plural access envelope. Archive handback keeps the completed-upload
receipt path and needs no repository access request.

Missing or inconsistent repository inputs fail client validation before invocation
admission or submission freezing. Correct those inputs and preflight again;
this is not a service authorization denial. Retained older preflights are also
checked at submit. An already frozen historical failure still needs canonical
receipt evidence bound to its original operation before recovery can advance.
Neither the error message nor source inspection substitutes for that receipt;
`operation_missing` stays unresolved and does not authorize a new create.

The Execution tab separates coordinator-reported lifecycle/outcome, actually received
files and caller verification. **Read Resolve response** shows the client outcome,
exact questions/issues and full canonical response without starting another call.
The received destination is app-owned. Coordinator observations must retain it;
completion also checks that it matches the destination recorded by receiving.
Older app records without that destination must recover their canonical receipt
before independent acceptance can close Work.
The owner brings exact pending questions into its
chat, recording the blocker and next action on Work. A comment is context, not new
submission, publication, merge or answer authority. Hosted completion is not Work
completion. The coordinator records `phase: "verified"`, a concrete `verification`
account and evidence only after an actual app-received return and independent
acceptance checks pass; both ordinary and automatic completion enforce that gate.
Human **Mark complete** remains an
explicit decision that claims no additional verification.

Both `answer` and `continue-submit-goal` require `answer_authorized: true` for the
human-authorized answers to those exact retained questions. Source, service, model
and permitted effects cannot be broadened by a clarification. Preparation model
settings accept only provider, model and an optional bounded timeout; credentials
remain in the provider's private configuration.

Pausing, archiving or closing a coordinator does **not** cancel an admitted hosted
job. Inspect the same retained remote reference before any further action. Chiso
does not supply remote cancellation or recurring enrollment through this selection.
