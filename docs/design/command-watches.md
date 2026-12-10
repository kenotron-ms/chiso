# Deterministic command watches (version 1)

A command watch is a Jobs record, not an agent prompt. Creation resolves natural
language once into structured configuration. Observation, projection, comparison,
matching, polling and delivery execute Go code and invoke zero models. Alerts are
source-attributed `watch.alert` events, never user input, turn dispatch or goal
changes. Existing saved PR watches and `create_pr_watch` retain their contract.

## Boundaries

- **Observer:** explicit executable and argument vector, in the target conversation's
  project directory on the selected machine. Unix process groups bound descendants
  to the check. Timeout defaults to 15 seconds (1–40), stdout and stderr each default
  to 64 KiB (64 bytes–256 KiB), stdin is closed, and no shell interpolation occurs.
  Shell executables are rejected. An existing reviewed script is an executable,
  not an expression evaluator. Windows command observers are currently unsupported.
- **Projection:** UTF-8 JSON or text, selected RFC 6901 pointers, optional recursive array
  sorting and execution identity pointer. Object key order and JSON whitespace do
  not matter. Decimal forms compare exactly (`1`, `1.0`, and `1e0` are equal),
  without float rounding or expanding exponents. Array order matters unless
  sorting is enabled. Required missing
  projection/identity/predicate fields, JSON null, malformed/trailing JSON,
  invalid UTF-8, overflowing output, timeout and nonzero exit are unknown, preserving the last
  good baseline. `exists` deliberately treats absent/null as false.
- **Predicate:** equality, membership, existence or bounded literal text containment.
  A predicate reads original parsed output, independently of the change projection.
  There is no code evaluation, regular expression or LLM decision.
- **Poll policy:** configured 30–3600 second interval plus up to 5 seconds jitter,
  exponential error backoff up to 480 seconds, 7 days/2,000 checks, at most four
  simultaneous checks and 30 shared observer/provider requests per durable minute.
  PR provider cooldown/Retry-After remains authoritative for the shared budget.
  Check now obeys admission and budgets. Next check and budgets survive restart.
- **Delivery:** journal baseline, transition sequence and immutable alert together,
  then append its deterministic event ID to the target conversation. Retried/lost
  acknowledgements reuse that event ID. Admission rechecks pause, archive and
  revision under the existing Jobs/chat gate. Busy chats receive informational
  events without steering; archived chats defer, purged chats end as undeliverable.

Definitions are immutable after creation; use Jobs to pause/resume, Check now,
rename, inspect history or archive. A completed one-shot cannot resume. A
continuous watch pauses/resumes with its baseline intact. Restart preserves both
baseline and any pending alert. Errors and unchanged output remain quiet.

## Transition semantics

`mode: change` quietly establishes the first successful baseline, then alerts on
each changed projection. Include execution identity in `projection.paths` when
new runs with the same status must count as a change. `mode: match` can alert on
the first already-true observation; `ignoreInitialMatch: true` suppresses that
initial alert. A continuous match re-arms only after a successful false sample or
a different execution identity; a changed timestamp while still true does not
re-alert. An error is unknown and cannot re-arm. Multiple changes between checks
are not reconstructed. Continuous delivery pauses observation while an alert is
pending, preserving every admitted transition until its receipt is durable.

History retains digests, counters, transition sequence, sanitized error categories,
explicit bounded detector checkpoints and alert receipts, not raw command
stdout/stderr or environment dumps. The
executable, arguments and condition definition remain inspectable; **never put
passwords or tokens in arguments or condition values**. Use the existing CLI
credential store. This feature executes the authorized command as the server OS
user; it is not a sandbox and cannot establish that an arbitrary executable is
read-only. Supply commands only within the user's authorized machine/project scope.

## API and MCP

`create_command_watch` accepts `client_ref`, `chat_id`, optional `name`/`enabled`
and `definition`; the HTTP equivalent is `POST /api/sdk-command-watches` with
camel-case `clientRef` and `chatId`. The definition uses camel-case keys below.
Use `list_jobs`, `get_job`, `update_job(enabled=...)`, `run_job`, `archive_job`
for both watch types. Stable creation/check client references reconcile retries.
The machine selector chooses execution location; the browser's Jobs page executes
on its connected server. The server's OS user and existing CLI login supply the
credential context, not the human's browser Azure identity.

MCP and Jobs preserve condition JSON number literals without float conversion.
The returned `conditionValueJson` string keeps inspection lossless even in
clients whose ordinary JSON number representation has limited precision.

```json
{
  "clientRef": "build-state-watch-1",
  "chatId": "EXISTING_CHAT_ID",
  "name": "Build state",
  "definition": {
    "version": 1,
    "observer": {"executable": "/usr/local/bin/build-status", "args": ["--json"], "timeoutSeconds": 15, "maxOutputBytes": 65536},
    "projection": {"format": "json", "paths": ["/name", "/status"], "identityPath": "/name"},
    "mode": "match",
    "predicate": {"op": "in", "path": "/status", "values": ["Succeeded", "Failed"]},
    "continuous": true,
    "ignoreInitialMatch": true,
    "intervalSeconds": 30
  }
}
```

See [Azure Container Apps Job recipes](../guides/aca-command-watches.md) for pinned
executions, latest execution selection, explicit subscriptions and access limits.

## Owned generated detectors

Setup may generate detector code once. Include `artifact` in the versioned
definition with `name`, positive integer `version`, `source` (1–16 KiB), and
optional `sha256`. The host computes the digest and rejects a supplied mismatch.
Use an explicit interpreter in `observer.executable`, such as `python3`, and
exactly one literal `{{artifact}}` argument. The host substitutes its owned file,
not output from a preceding command. Source, version and digest stay inspectable
in Jobs; the artifact is stored privately and checked against both saved source
and digest before each execution. Updating code requires a new watch definition;
pause/archive the prior version. No code is generated or revised during checks.

For stateful detectors set `observer.outputContract` to `detector.v1` and JSON
format. The process reads one JSON value from stdin:

```json
{"version":1,"checkpoint":null}
```

It writes one JSON value to stdout:

```json
{"version":1,"observation":{"name":"run-42","status":"Running"},"checkpoint":{"lastExecution":"run-42"}}
```

Projection and predicate pointers address `observation`. Checkpoints are bounded
to 4 KiB and commit atomically with the successful baseline. On timeout, malformed
envelopes, unsupported versions, missing observations, oversized checkpoints,
invalid projections or lifecycle cancellation, the previous checkpoint remains
unchanged. Restart supplies that last durable checkpoint. A failed detector must
exit nonzero; it must not encode network/auth errors as a satisfied observation.
Checkpoints and code must not contain credentials. Raw stdout/stderr is discarded.

Example setup source for an intentionally simple deterministic detector:

```python
import json, sys
request = json.load(sys.stdin)
previous = request.get("checkpoint") or {"checks": 0}
# Replace this observation with an authorized, bounded read-only observation.
print(json.dumps({"version": 1,
    "observation": {"status": "Running"},
    "checkpoint": {"checks": previous["checks"] + 1}}))
```

Definition excerpt: `observer: {executable: "python3", args: ["{{artifact}}"],
outputContract: "detector.v1"}`, `artifact: {name: "detector.py", version: 1,
source: "...reviewed source..."}`. Normal command observers keep stdin closed and
write ordinary JSON/text without an envelope.

Work #231 owns standardized emitted signals and explicit Job reactions. Candidate
signal data may be represented as JSON inside `observation`; it is untrusted data,
not host event authority. This version hashes/projects it like any other data and
only delivers configured informational `watch.alert` transitions. The future
signal layer must derive provenance, event identity, dedup and CloudEvents-compatible
envelopes at the host boundary. No script output can wake an agent, alter goals,
create a global notification or choose another executable through this contract.
