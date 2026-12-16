# Scheduled jobs through MCP

Scheduled jobs have standing instructions, schedule or event triggers, and a stable run history. They are separate from sessiond triggers (`list_triggers` and related tools).

The MCP server exposes these tools:

| Tool | Action |
| --- | --- |
| `list_jobs` | List unarchived jobs and their latest run on one machine |
| `get_job` | Read one job definition and state |
| `create_job` | Create an agent job for an existing Chat |
| `create_pr_watch` | Watch a GitHub PR and deliver one informational alert |
| `update_job` | Edit a job, including `enabled` for pause and resume |
| `archive_job` | Permanently archive a job while keeping its chat and history |
| `run_job` | Start one manual run |
| `list_job_runs` | List recent runs for one job |
| `get_job_run` | Read a run's status, summary, and log |

All nine tools accept `machine`. Omit it or use `local` for this server. For a remote, use a connected machine ID from `list_machines` (a unique connected name also works). An unknown or disconnected machine fails; the action is never redirected to local. The tools use the authenticated Jobs API and the same scoped Chat agent boundary as other Chat and Work tools. A Chat-owned MCP process needs its live Chat capability. Remote requests also require an authorized originating Chat and an active remote connection.

Create a Chat with `spawn_chat` or choose an existing Chat from `list_chat_sessions`. A Chat can own one agent job and receive multiple PR watches. For `create_job`, supply `chat_id`, `name`, `brief`, and a stable `client_ref`, plus a five-field cron `schedule`, a `work_trigger`, or both. `timezone` is an IANA zone and defaults to UTC. A Work trigger has `events` (`review`, `blocked`, or `done`) and optional `project_ids` and `labels`. The server validates these fields and reports invalid definitions or busy Chats as errors.

For an uncertain create or manual run response, retry with the **same** `client_ref` and request. A matching create returns the original job; a matching manual run returns the recorded run, even after it finishes. Reusing a reference for a different creation or run is an error. The Jobs screen also retains a retry reference for each uncertain manual run.

`create_job` and `update_job` accept `session_mode="reuse"` (the default, including old records) or `session_mode="fresh"`. The Jobs editor calls these **Same chat** and **New chat each run**. The saved mode applies to manual, scheduled and event runs. A run retains its admitted mode and standing instructions if the Job is edited while it runs.

Fresh runs create a separate native conversation with the configuration chat's project, folders, harness, settings, library sources and authorization ancestry. They receive the standing instructions and triggering event, without a copied transcript, native goal or continuation. The existing sidecar serves these sessions. Run details link to the execution chat; new conversations appear beneath the configuration chat as side chats. Job history and chat history remain available after archiving the Job. A failed or uncertain dispatch remains linked to its reserved run and is never automatically replayed.

`update_job` changes only supplied fields. Set `enabled=false` to pause future scheduled and Work event fires, and `enabled=true` to resume them. Pause does not cancel a run already in progress; `run_job` can still start a manual run while a job is paused. Set `schedule=""` to remove cron scheduling when a Work trigger remains. Set `clear_work_trigger=true` to remove Work events when a cron schedule remains. An identical Work trigger edit preserves its event cursor. Changing a trigger definition or resuming it starts its cursor at the current time.

`run_job` returns a run receipt when the run is queued. Read `get_job_run` for the eventual outcome; admission alone does not mean the Chat completed the work. `list_job_runs` returns up to 300 recent runs per job, newest first. A retained manual run with a retry reference remains retrievable by its ID and reference after it ages out of that list.

`archive_job` takes `job_id` and is idempotent: repeat it, or read `get_job`, to resolve a lost acknowledgement. Archival is permanent; `update_job` and new `run_job` calls are refused. Default `list_jobs` and REST `GET /api/sdk-jobs` exclude archived jobs, including from UI counts. Explicitly pass `include_archived=true` to list historical jobs. Direct job and run reads remain available, and retrying an already recorded manual `client_ref` returns that receipt without starting work.

Archive commits against the same per-job gate used for final agent dispatch. If archive wins, cron, manual, Work and knowledge runs cannot send, and pending/queued runs are recorded as skipped. A send that wins the gate may finish (or retain an uncertain outcome); archiving never cancels or deletes its Chat. Restart preserves the archive marker and never retries an uncertain send.


## One-shot PR watches

For “tell me when this PR is green”, call `create_pr_watch` with a stable
`client_ref`, an existing target `chat_id` and
`pr_url="https://github.com/owner/repository/pull/42"`. Its explicit condition is
`required_checks_success`: at least one required check must exist and every
current-head required check must report SUCCESS. Missing, neutral, skipped,
cancelled, failed, pending and inaccessible evidence never count as success.
Closed or merged PRs stop quietly with their own result. No live watch is created
until a target PR is supplied.

The watch appears in Jobs with its source, condition, latest observation and next
check. Use `get_job`, `update_job(enabled=false/true)`, `run_job` (Check now), and
`archive_job` for the same lifecycle controls as other jobs. A paused watch must
be resumed before checking; a delivered one-shot cannot be resumed. Definition
and target are immutable; create a new watch to change them. Name remains editable.

Checks use HTTP directly and never start agent turns. Shared request budgets,
conditional branch-rule reads and bounded backoff apply to Check now too. After
7 days or 2,000 checks an unmatched watch stops; create a new watch to continue
polling. Already accepted alerts can finish delivery without more provider reads. Successful delivery appends one
`watch.alert` event attributed to GitHub, with the observed head, source URL,
condition and durable receipt. It does not send human input, steer a busy chat
or change a goal. Archived target chats hold the alert; purged targets become
undeliverable without recreating a chat. Pending results and recoverable errors
stay in Jobs without bell, toast or chat-history noise.


The server reads `GH_TOKEN`, then `GITHUB_TOKEN`, then the local GitHub CLI
credential (`gh auth token --hostname github.com`). Use `gh auth login` on the
server if it has no GitHub credential. Credentials stay outside watch records.
A watch needs access to the PR, check results and effective branch rules;
ambiguous or refused reads never become green.

## Detector signals

Use `create_command_watch` with an owned `detector.v1` artifact and explicit
`definition.delivery: "signals"` to persist standardized external facts. Set up a
selected reacting Job with `create_job(signal_trigger=...)`; no subscription
means no agent turns. Inspect facts with `list_detector_signals` and reaction
receipts with `get_job_run`. The [detector signal recipe](detector-signals.md)
includes setup, exact filters, from-now/replay behavior and bounded recovery.
