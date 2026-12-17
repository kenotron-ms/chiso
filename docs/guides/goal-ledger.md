# Goals and the shared ledger

Ordinary execution stays in the current conversation. Work optionally tracks durable progress and coordination; goals optionally authorize native persistent continuation. Use either, both, or neither. Agents select and maintain these from accepted intent, without filing each message or asking the human to administer records.

`create_work_item` with `mode=tracking` creates current-chat Work, defaulting ownership to the calling chat. It requires no goal condition/check and never dispatches, installs a goal, consumes scheduler capacity, or blocks chat input. Update acceptance and progress for accepted corrections; close with the current revision, completed plan, concrete outcome and evidence. `link_goal=true` records an already applied native goal identity/revision without controlling it. Goal edits/completion do not rewrite, reopen or close tracking Work; closing tracking does not pause a standalone goal. Relink deliberately after revisions.

Explicit `mode=scheduled` and `create_work_graph` retain checked-goal scheduling, dependency sequencing and native receipt-based completion. Existing persisted records without mode and older requests that supply a goal condition without mode retain this compatible path. New MCP calls default to tracking even with optional condition text; only explicit `mode=scheduled` requests a handoff. HTTP requests with neither mode nor goal also default to tracking. Use `mode=scheduled,draft=true` for scheduled drafts. Resolve/harness selection belongs to scheduled execution; tracking uses the current conversation. A saved tracking record is never scheduling or goal authority.

The composer has a single-line goal status and latest outcome summary. Selecting it opens the Goal utility
tab, which renders the current stop condition as markdown with controls to
edit, refine, pause, resume or reset, and clear it. Edit preloads the current objective. Save and continue applies the change to the same running goal and linked Work; a paused goal stays paused. The original request and earlier revisions remain in history. The `/goal` command sets, inspects,
pauses, resumes, and clears the goal. A human can keep the condition as-is or
ask the goalify skill for a refined draft in the Goal tab, then choose whether
to apply that draft in chat. The activity popup offers a compact joined icon group for Pause/Resume, Reset
and Clear, with accessible names and tooltips. Reset becomes available after the
native goal finishes; Open Goal remains below the group. Reset uses the existing
Resume control to restart the same approved condition; it preserves the condition
revision, receipt history and Work binding. Native counter behavior belongs to the
adapter. Pending or uncertain delivery disables the popup actions until it can be
confirmed or inspected in Goal.
Ordinary messages do not revise the stop condition. Standalone chats need no
operator. The shared ledger mirrors the authenticated native goal and retains its history. Native objective edits, including agent edits, are adopted automatically; no editor or approval step is needed to repair a difference.

## Native capability boundaries

| Adapter | Goal controls | Boundary |
| --- | --- | --- |
| Codex app-server | Experimental native get/set, pause/resume, clear and notifications | Initial set may start native execution. A human `/goal <condition>` retries a blocked goal with active status; other edits do not request active status. Explicit edits continue execution unless the goal is paused; native limits and capability errors remain visible. Native execution, evaluation, and continuation remain Codex-owned. |
| Amplifier Unified | Chiso-owned goals for scheduled Work | The released Unified adapter exposes turn interruption and session reconnect. Chiso controls the Work goal and continuation through its durable ledger. A loopback host with session tools enabled is required to read and update Work. |
| Amplifier loop-live | Coordinator goal mutation and native progress observations | Conditions and revisions are installed in the native loop. Its continuation guard prevents further automatic turns while suspended. A human-directed initial start/resume submits one input; native evaluation/continuation owns subsequent work. |
| Claude Agent SDK | Built-in `/goal` command dispatch and `active_goal` observations | Discover the native command first. A structured `local_command_run` acknowledges dispatch, not achievement or applied condition; native observations establish application. Suspend clears the native goal while retaining the chiso condition. Reactivation is a new native goal with reset counters, not an exact native pause/resume. A null observation cannot distinguish achieved from cleared. |

Unified 0.137.5 provides native goals and saved tasks through its runtime control API. The saved-task API supports revisioned pause, resume, block, and evidence-bearing completion. In an isolated session the Unified agent resumed a task after a human paused it. Scheduled Work uses the Chiso ledger to enforce the human pause across worker turns and reconnects.

These are adapter boundaries, not claims that upstream harnesses lack features.
Claude native command availability does not establish model authentication. A
command may be acknowledged while subsequent execution fails; that is not an
achieved goal. Model prose, quoted commands, and tool output cannot authorize execution or
prove completion. Native structured events, hook decisions, and receipts carry
the protocol state.
A completed turn never proves a goal achieved. Native statuses and event details
are retained verbatim, including blocked, usage/budget limits, and clear. Goal
outcomes appear in the composer status instead of adding transcript status rows.
Native clear is not rollback or proof that the current turn was interrupted.
Clear retains human revisions; explicit resume can recreate the saved condition
as a new native goal. Completed goals likewise require explicit resume.
After Clear, the activity popup retains an Open Goal path to the saved revision
and control history. A confirmed, versioned native Clear also updates the matched
Work goal observation; it does not complete or cancel the Work item.

## Storage and receipts

Chiso owns `sdk-chat/goals.sqlite` beneath its data directory.
The SQLite driver is pure Go, including the CGO-disabled Darwin release builds;
the ledger file format is unchanged.
SQLite stores one versioned JSON document per chat; relational fields are identity and a transactional
compare-and-swap version only. Documents contain requested and native-observed condition revisions,
ownership, requested/applied revisions, human pause holds,
idempotent control receipts, native execution references and observations, and
agent evidence/proposals. Native chat metadata remains a display projection,
not an independent condition editor.
Ordinary chat lifecycle events do not create empty goal records: no-op updates
compare the document before and after the change, including when no row exists.

`controlVersion` guards competing admissions; the storage `version` also changes
with observations. Native status progress does not invalidate a control version. Adopting a different native objective creates a revision with harness/thread provenance and advances the control fence when no command is pending. Reusing a `clientRef` with the same request does not redispatch;
reusing it for different content is rejected. Requests are committed before native
dispatch. An acknowledged receipt and an observed applied revision are distinct.
Applied means the native goal configuration was observed, not that every already
running tool has seen the new condition.

HTTP rejections distinguish invalid requests (400), forbidden controls (403),
missing proposals (404), stale control versions (409), pending native controls
(423), and unavailable ledger storage (503). Storage failures fail closed without
being reported as human authorization decisions.

On restart, pending receipts become uncertain and active state becomes uncertain.
Nothing is replayed. Human pause holds survive restart, including failed or
uncertain native acknowledgements. Reconcile before making another request.
Goal reads and session loads query the native snapshot and adopt its current
objective and state, including legacy mismatched records. A missing snapshot is
reported as unavailable; it is never interpreted as a clear or completion. A
fresh observation is fenced by native thread, adapter attachment, sequence and
the control version captured before a read. Old observations remain history but
cannot update the goal projection or linked Work. Pending native controls retain
their receipts until acknowledgement or failure; observing an agent edit does
not acknowledge a browser request.

For scheduled Work, an adopted condition creates a new linked Work goal revision for the current
owner and dispatch. The original filed condition remains in creation history,
and an attributed Work update records the previous condition and native thread.
Old outcome/evidence bindings cannot complete the adopted revision. Native clear
updates state without completing Work. Completion still requires the current
native receipt and current Work delivery evidence.

## Authority

Authenticated browser requests own condition edits and topology. Local bypass and
development no-auth provenance are labeled explicitly rather than recorded as a
named authenticated human. Native chat capabilities propagate through Codex,
Claude, and Amplifier, including Amplifier replacement sessions.

Agents use `get_chat_goal` (`session_id=self` is supported), `control_chat_goal`,
and `report_goal_evidence`. Mutations use the ledger's `controlVersion` as
`expected_version`. Evidence and proposals are scoped to the caller’s own
goal. Both are inert records, not instructions or notifications to peers.
The owner may request pause or resume of its own authorized revision; only a
human may start it or release a human pause.

### Conversational resume

A clear human instruction such as “Good to go”, “Go ahead”, or “Resume this goal”
can unblock and resume the existing goal without another click. Direct main and
side-chat input is recorded before quoted context is added. Voice uses completed
provider transcription from a browser-started call. The server records the source
chat/input, human provenance, target goal/control revision, Work owner/revision,
current blocker and human hold. The instruction never changes the condition or
starts an unrelated goal. Development no-auth remains labeled as such.

The assistant calls `resume_chat_goal` with the recorded `source_chat_id`,
`input_id`, target `session_id`, `expected_version`, and optional `work_revision`.
The source chat capability must match the recorded human input. The voice tool
has no model-supplied authorization arguments; it uses the latest completed
speech in that call and the same server admission path. An explicit conversational
resume can release a human pause of that same applied revision.

`get_goal_resume_intent` recovers the original input binding. For a receipt read
from a side chat, `get_chat_goal` accepts the same source/input fields with the
target session. A pending receipt is not native acknowledgment. Retries with the
same human input, including a new `client_ref`, return the original receipt and
never dispatch again. Restart makes unfinished admission uncertain rather than
replaying it. Inspect the receipt and current Work before any recovery decision.

Ambiguous targets or several blocked plan steps require clarification. For a
particular plan blocker, “Resume Work #42; <blocked step title> is resolved”
resolves only that step. Other blocked steps and unmet dependencies remain
visible and prevent execution. A changed owner, goal, blocker, hold or control
revision requires a new human instruction. Unrecognized or quoted phrasing
cannot mint authority; the assistant asks for a direct instruction.
Work-installed goals remain tied to that Work. A moved or ended assignment
requires clarification rather than falling back to standalone goal authority.

New MCP tools require an authority audit: `scopedChatTool` currently excludes
known alternative write/topology tools and registers other tools by default.
Keep that exclusion list and the server authority boundary aligned.

## Operational blockers

`record_work_blocker`, `get_work_blockers`, and `resolve_work_blocker` share the
existing Work/goal controls across harnesses. The current owner records a named
blocker generation against an unfinished plan step, the current Work revision,
and goal control version. A dependency names an existing Work prerequisite; a
service names an HTTP(S) health URL whose recovery means HTTP 200. Recording
blocks Work. For native goals the owner then requests an operational agent pause;
managed Work goals stop with Work automatically.

The owner, creator, or a linked participant may resolve that exact generation
with a concrete observation and RFC3339 timestamp. Evidence must follow blocker
recording and be at most five minutes old. The server independently checks the
prerequisite is Done or probes the original health URL without credentials,
redirects, or ambient proxy configuration. A fresh health probe rechecks Work and
goal fences before admission. Stale revisions, changed ownership/objective,
unknown generations, pending admission, and unconfirmed native controls refuse
new execution. Quoted approval text never substitutes for these checks.

Resolution changes only its covered blocker and plan step. Other operational or
plan blockers, unmet dependencies, unrelated Work blocker reasons, `needsHuman`,
human holds, and human pauses continue to prevent execution. The existing
recorded-human-input resume flow releases human controls. Generic agent resume
checks the same bound Work assignment and gates at admission and dispatch; an
agent pause cannot bypass a Work hold, decision, dependency, or blocker. Agents cannot turn an
unclassified Work blocker into a different operational reason.

When every gate permits, one durable resolution receipt precedes the Work
transition to Active and native or managed continuation. `dispatching` is pending,
not acknowledgement. `get_work_blockers` exposes current gates and exact receipts
to participating observers; owners can also inspect `get_chat_goal`. A repeated
generation returns its original receipt, including with a different client
reference. Reusing a client reference for another operation is rejected.
Recurrence increments the blocker generation; an old resolution cannot clear it.

The Work reconciliation loop observes completed prerequisites after idle periods
or restart through the same admission path. Pending controls become uncertain on
restart and are never replayed. Failed/uncertain operational admission projects
an inspection blocker and exact receipt reference onto Work. A late native event
may show the original command was accepted; it does not authorize another send.
Inspect its durable receipt and transcript before using the human resume flow.

## Proposals and changeable policy

Proposing and approving are separate typed operations. An agent proposal is an
inert receipt. A human may approve the exact condition and start it, or approve
it for a later human start. Ordinary discussion does not grant execution authority;
conversational resume uses the scoped direct-human receipt described above.
Human approval with “Approve and start” releases a human pause. Agents may
resume their own pause of an already authorized revision, but restarting a
finished goal requires a human start.

Claude's native goal tools run under the harness's own controls. Chiso observes
the resulting native condition instead of intercepting it to demand an additional
approval. Chiso proposals remain inert until explicitly applied; authenticated
native observations already describe the active goal.

Agent sends require a server-issued sender capability. Explicit side and voice
handoffs to the main chat remain available. Goal controls require the owner
chat's capability, a recorded conversational resume from its source chat, or a human browser; only humans set conditions and start
approved revisions.

This is an application authority boundary, **not OS isolation**. A harness with
an unrestricted shell under the same OS user can read capability files, forge
HTTP headers, invoke other local binaries, or automate a browser outside chiso.
No same-user filesystem or shell sandbox is claimed.

## Observation storage and backfill

Goal documents retain the current state and version. For new and migrated goals,
the ledger stores each observation in `goal_observations` with a one-based sequence
within its chat. The goal API still returns observations in that order.

After starting the upgraded server, use its matching binary with the explicit
path to the ledger database. Each invocation copies at most 128 observations
for one chat or verifies and cuts over one chat. Repeat until the command
reports that no legacy goals remain.

```sh
chiso goal-observations-backfill /path/to/goals.sqlite
```

Legacy writes continue to append to the embedded array while the chat is being
backfilled. A cutover compares the full ordered source against the copied rows
under a SQLite write transaction. It strips the embedded array and records the
migrated marker in that transaction without advancing the goal version. The next
append uses the row representation. Startup performs no backfill or compaction.

### Compact objective text

New sequenced observations reference immutable, chat-scoped objective text.
The normalized and native raw fields share a reference when their text matches.
The API expands both fields in sequence order. These records are observation
content and confer no approval. Goal revisions and approval receipts keep
their existing representation.

After completing any embedded-observation backfill, run the following command
against the ledger with the upgraded binary. Repeat until it reports
`compacted=0`.

```sh
chiso goal-objectives-backfill /path/to/goals.sqlite
```

Each invocation moves up to 128 rows in one transaction. Readers accept both
row formats, and the backfill can run alongside the upgraded server. After an
interruption, run the same command to continue. SQLite can reuse freed pages,
so the file may stay the same size. Startup does not run the backfill.

### Downgrade boundary

Once the upgraded server creates a goal or a backfill cuts over a legacy goal,
an older binary cannot read its row-backed observations. A pre-upgrade backup
also omits any observations accepted since it was taken.

The recovery SQL below applies to databases from before compact objective
storage. Once a compact observation exists, preserve a consistent backup and
use a compact-aware binary to read it. An older binary will omit compact
observations, and the SQL below cannot reconstruct them.

For downgrade, stop writers in the environment being recovered and take a
consistent SQLite backup of the current database, including committed WAL
transactions. Keep that backup intact and run the following on a separate
recovery copy. The sequence check must return zero rows. SQLite 3.45 or later
supports the ordered JSON aggregate used here.

```sql
BEGIN IMMEDIATE;
SELECT o.chat_id
FROM goal_observations AS o
JOIN goal_observation_migrations AS m USING (chat_id)
WHERE m.migrated = 1
GROUP BY o.chat_id
HAVING min(o.sequence) <> 1 OR max(o.sequence) <> count(*);

UPDATE goals
SET document = json_set(document, '$.observations', json((
    SELECT json_group_array(json(o.payload) ORDER BY o.sequence)
    FROM goal_observations AS o WHERE o.chat_id = goals.chat_id
)))
WHERE chat_id IN (SELECT chat_id FROM goal_observation_migrations WHERE migrated = 1);
DROP TABLE goal_observations;
DROP TABLE goal_observation_migrations;
COMMIT;
PRAGMA integrity_check;
```

Compare every recovered goal's version, state and ordered observation payloads
with the backup before giving the copy to the older binary. Partially backfilled
goals already contain their full history in the embedded array.
