# One-shot GitHub PR watches

A watch is a Jobs record with a structured `watch` definition and a target chat,
not standing instructions for an agent. `create_pr_watch` translates a request
such as “tell me when this PR is green” into a GitHub URL, target chat and the
explicit `required_checks_success` condition. Creation requires a retry key.
No target was supplied for Work #223; development creates isolated fixtures only.

## Condition

Read GitHub's current PR head, required status contexts from branch protection
and effective branch rules, and current-head check/status rollup. Every required
context must exist and report SUCCESS; neutral/skipped are deliberately not
success for this strict condition. At least one required context must exist.
Pending, failure, cancelled, missing, unknown and no-required-checks stay distinct
and quiet. Incomplete pagination, malformed responses and ambiguous permissions
are unknown, never green. Closed/merged PRs stop with an actionable terminal
result, without describing them as green. A fresh read must confirm the same head
and successful condition before journaling an alert. A newer head supersedes the
old observation. An alert describes the immutable observed head and time, not a
promise that the PR will remain green.

## Polling and budgets

Use the existing one-second scheduler wakeup; perform provider HTTP work outside
the Jobs lock. A watch has only one in-flight check. Persist observations,
attempt/request counts and next-check time. Start at 30 seconds, back off
unchanged pending/failure to at most 5 minutes, and retry network/5xx failures
with jitter to at most 15 minutes. Honor Retry-After and rate-limit reset even
when they exceed that backoff cap. Share a persisted provider request gate across
all watches (30 requests per persisted 60-second window); Check now obeys that gate too. Limit a
watch’s provider polling to 7 days/2,000 checks; exhaustion stops an unmatched watch.
An already journaled alert finishes delivery without more provider reads, including
after a lost acknowledgement at the limit. Pause/archive still stop delivery.
A human can create a new watch to continue polling.
Use conditional GET for effective branch rules; GraphQL has no conditional-read
contract, so each current-head check is fresh. Cache validators and bodies
together. HTTP requests time out; neither retries nor pending results emit chat,
bell or toast events. No model runs during checks.

## Delivery and lifecycle

Before delivery, persist one journal entry containing watch ID, source URL,
condition, observed head/results/time, deterministic event ID and target chat.
Append a distinct `watch.alert` event, never `input.accepted`, using that event ID
as the durable deduplication key. Mark delivery complete only after the append is
synced. A lost acknowledgement rechecks the journal rather than appending again.
Restart resumes persisted due work and unfinished delivery. Busy chats receive
the informational event without steering, waking an agent, changing goals or
interrupting the current turn. Archived targets hold delivery until restored;
purged targets terminate as undeliverable in Jobs without recreating a chat.
The one-shot watch ends after successful delivery. Pause/archive wins under the
Jobs admission lock and prevents subsequent checks/delivery; already issued HTTP
reads may finish but their results cannot deliver after lifecycle admission ends.
Ordinary scheduled jobs retain their existing agent dispatch path.

Jobs uses the shared #222 pause/resume, Check now, History and Archive controls;
watch rows show source, explicit condition, last observation and next check.
Source links and names are server constructed; external text is untrusted data.
A watch alert is visually source attributed and never counted as a user turn.
An optional future bounded model could explain observations or propose semantic
conditions, but cannot decide mechanical truth or grant delivery/goal authority.

## Verification contract

Use real dev-local/sessiond, a browser and callable MCP against controlled HTTP
provider transitions. Record HTTP and agent input counts for pending→green,
failure→green, superseded heads, duplicate checks, restart/lost acknowledgement,
rate/offline recovery, busy/archived/purged targets and pause/archive races.
Read one real authorized GitHub PR when credentials permit, without creating a
live watch. Capture final desktop/phone UI and Storybook states; embed durable
images in the PR. Build, vet and web static checks precede merge and a release
coordinated with active owners. Production services remain untouched.
