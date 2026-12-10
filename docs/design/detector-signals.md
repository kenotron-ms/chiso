# Detector signals and subscribed Jobs

Work #231 extends [command watches](command-watches.md). This document records the
implementation contract; delivery and recovery verification remain required.

## Setup and facts

Generate an owned detector artifact once at setup. Its source, interpreter,
arguments, artifact version and SHA-256 remain inspectable. An explicit code
revision creates a new watch; pause/archive its predecessor. Polling cannot
generate or revise source. Existing watches keep their informational behavior.

Opt in with `definition.delivery: "signals"` or `"signals-and-alert"`, an owned
artifact and `observer.outputContract: "detector.v1"`. The detector's normal
`observation` object contains `signals`, an array that is empty on quiet polls:

```json
{
  "version": 1,
  "observation": {
    "name": "execution-42",
    "status": "Succeeded",
    "signals": [{
      "id": "execution-42:Succeeded",
      "type": "job.execution.succeeded",
      "subject": "aca/job-a/executions/execution-42",
      "data": {"execution": "execution-42", "status": "Succeeded"}
    }]
  },
  "checkpoint": {"lastExecution": "execution-42", "lastStatus": "Succeeded"}
}
```

Candidates contain only `id`, `type`, `subject`, `data`. The ID is a stable
occurrence key: retries of one occurrence reuse it; a new occurrence needs a new
key. A reused key with different contents is an error. Limits are 16 candidates
per observation, 8 KiB per candidate, 128 bytes for IDs/types and 512 for subjects.
Data is non-null JSON with at most 16 nesting levels. Host/control namespaces and extra envelope fields are
rejected. Invalid candidates invalidate the entire observation and checkpoint.
Timeout, provider/auth error and malformed observations cannot satisfy a signal.

Other examples use the same shape:

| Fact | Type | Occurrence key | Data |
| --- | --- | --- | --- |
| Resource changed | `resource.changed` | resource ID + revision | `{"before":"v1","after":"v2"}` |
| Resource appeared | `resource.appeared` | immutable resource ID | `{"name":"artifact.zip"}` |
| ACA execution succeeded | `job.execution.succeeded` | execution ID + status | `{"execution":"run-42","status":"Succeeded"}` |
| ACA execution failed | `job.execution.failed` | execution ID + status | `{"execution":"run-42","status":"Failed"}` |

Observe only authorized resources through existing CLI credentials; these
examples do not name a live Azure resource or authorize mutation.

The host wraps candidates with the CloudEvents 1.0 fields `specversion`, `id`,
`source`, `type`, `subject`, `time`, `datacontenttype`, `data`. It derives event ID
and source from watch/artifact identity and the candidate key, stamps receipt time,
and supplies host-owned detector/job/revision/run/chat/project provenance.
Candidates cannot supply that provenance. The source uses a detector-specific
URN; `specversion` is `"1.0"` as required by the
[CloudEvents 1.0.2 specification](https://github.com/cloudevents/spec/blob/v1.0.2/cloudevents/spec.md).
Accepted events are facts, independent of UI notices or Job reactions. Jobs API inspection metadata (`lastSignalJson` and reaction `eventJson`) preserves the exact encoded event text for browsers without lossless JSON numbers; it is outside the standardized signal envelope.

## Explicit subscription and admission

A normal Job may select a signal trigger instead of a clock or Work trigger. It
subscribes to explicit detector Job IDs, exact types, optional exact subjects and
up to eight structured data predicates. Comparison uses existing JSON-pointer
and exact-number predicate semantics; no expression evaluation or model occurs.
Multiple Jobs may subscribe to the same source. Sources and targets must retain
the same project scope on this machine; a detector cannot trigger its own chat.
Only detector-origin events enter this route, so reactions cannot recursively
publish events by writing agent text.

Create a paired detector paused, configure its follow-up Job subscription, then enable the detector, so setup cannot miss the first observation. Creation/filter revision starts from now unless replay is explicitly selected.
Pause/archive uses existing Job controls. Resume starts from now, retains prior
receipts and never blindly replays missed events. Explicit replay creates a new
subscription identity, making the choice to react again inspectable.

`delivery: "signals"` with no matching subscription only persists facts.
`delivery: "alert"` (the default) preserves informational watch alerts.
`delivery: "signals-and-alert"` also delivers the configured informational
transition alert. None of these polling/notification paths invokes an agent.
A matching enabled Job subscription creates one ordinary pending Job run with
event/subscription provenance and a deterministic run/admission identity. It
waits for the existing scheduler's busy-chat sequencing and selected harness.
External payload is quoted untrusted data following the standing Job instructions;
it grants no tool, goal-control or machine authority.

## Persistence and limits

The successful checkpoint and a bounded host-owned event outbox commit together
in the existing durable watch record. Before another observation, drain that
outbox to immutable event journal records. A crash after either write reuses the
same event identity; never recompute an accepted fact from a fresh observation.
Routing scans the durable facts and admits keyed normal Job runs. A receipt on
disk is authoritative even after ordinary in-memory history pruning.

Use deterministic caps: 2,000 unique retained events per detector, 16 candidates
per check, 64 pending signal runs per target and the existing shared observer
request/concurrency/check/time budgets. A full queue defers routing; a full event
journal stops accepting observations with an explicit capacity state. Do not
drop accepted facts to make room or discard dedup evidence while a subscription
can still replay it. These hard bounds keep the event/dedup journal finite;
archive and explicitly create a new detector to begin another bounded lifetime.
Persist signal records, outboxes and receipts as compact JSON so indentation cannot expand bounded input. Keep records separate from rewritten Job history arrays. Ordinary UI history
remains bounded to recent entries; durable keyed receipts remain available.

Before a harness send, persist dispatch-started state. On lost acknowledgement
or restart, reconcile available durable run/chat receipts. Preserve an uncertain
outcome when delivery cannot be proved; do not retry the send to make an uncertain
result look successful. This provides deduplicated accepted admission, not
globally exactly-once external side effects.

## Required verification

Use fresh isolated dev-local/sessiond/browser fixtures and actual detector
subprocesses, plus callable MCP setup/inspection. Record signal, detector run,
subscription and reaction receipt IDs and actual reaction tool output. Verify
quiet/nonmatching checks yield zero turns; matching and multiple subscriptions;
busy targets; checkpoint/outbox/admission crash boundaries; lost ACK; explicit
replay and source revision; pause/archive races; capacity/storm bounds; PR and
ACA compatibility. Storybook, desktop/phone screenshots and required static
checks precede merge and coordinated release. No new unit tests.
