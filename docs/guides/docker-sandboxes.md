# Docker sandboxes

Settings → Sandboxes → Add connection accepts an existing local Docker context,
a worker image, an explicit network/credential choice and bounded resources.
It never installs or reconfigures an engine or pulls an image. Save resolves the
engine identity and image ID; Check invokes the actual native goal method in a
credential-free, network-free container. This provider currently supports Codex
native goals; other harnesses return an unsupported state without host fallback.

A saved connection's controls are immutable. Save another connection to change
them. Rename and Forget retain the original binding for existing Work. Project
defaults affect newly filed Work; item overrides keep their own connection ID.
Admission freezes the exact goal, source, model and container identity before
effects. Native/Resolve snapshots retain their existing contracts.

## Worker image contract

`tools/docker-sandbox/Dockerfile` builds the worker using an explicit existing
base containing Node.js, Git and the shell required by the selected runtime.
Supply the pinned Codex distribution's `codex`, `codex-code-mode-host` and
`codex-exec-server`, plus `sdk-chat/{sandbox-worker,codex-stream,agent-command,
instance-xdg}.mjs`, in a private minimal build context. Record the base ID, Codex
version/hashes and resulting image ID. Do not put credentials in this context.
The runtime uses the shared `CodexStream` adapter and its actual native goal API;
there is no prompt continuation loop. The image uses UID/GID 1001.

## Execution boundary

- Source is an explicit project repository and immutable Git revision, transferred
  with `git archive`; no `.git`, ignored files, untracked files or host bind mounts.
  This version accepts regular files/directories within a 12 MiB archive bound.
- The sole selected credential is the existing Codex API key. It travels over
  stdin into container tmpfs; no credential is placed in image layers, command
  arguments, Docker environment metadata, Work, logs or returned run receipts.
  Other login modes and host configuration are not copied.
  A private credential identity freezes the selected API binding; an account/key
  change refuses new execution on that saved connection. Already admitted jobs
  and their receipt/return/cleanup operations do not require another credential.
- Network is explicitly none or a task-owned bridge with outbound access.
  Outbound access permits the selected model endpoint and ordinary bridge egress;
  it is not a destination allowlist. No ports are published. Host networking,
  privileged mode, host home mounts and the Docker socket are unavailable.
- Root is read-only; only task-owned workspace/state volumes and bounded tmpfs
  are writable. CPU, memory, PID and wall-clock limits are mandatory. Docker's
  local volume storage remains subject to the existing engine's disk policy.
- The container owns its deadline, including the credential handoff gap. Detached
  start and signal-isolated attach prevent coordinator exit from cancelling it.
  An explicit Work cancellation records a durable cancel intent and cleans the
  original resources. It never launches a replacement.

## Receipts, return and cleanup

`run_docker_work` supports submit, observe, receive, cancel, cleanup and verify.
Use the original Work/run after a lost acknowledgement. The private journal and
resource labels retain request digest, engine/image identity, owner and exact
container ID. An unknown create/start remains uncertain; absence of a response
never authorizes another job. Pending resource admissions require reconciliation.

Receive accepts only declared regular output files (16 files maximum, 8 MiB per
file), into a new private app-owned directory, and records observed SHA-256 hashes.
Reusing a completed receipt verifies those same files. Independent caller review
and evidence remain required after native completion. The shared Work completion
gate requires an actual return, independent verification and verified cleanup.
Confirmed terminal workers can also return useful files after a blocked or failed
native run. Retrieval alone never accepts that result: the caller must verify the
complete filed outcome. Docker lifecycle/exit code, native state and reported
outcome remain separate from receipt and caller verification; acceptance never
rewrites a native blocked/failed report as native success.

Cleanup inspects ownership before removal, then independently lists containers,
networks and volumes by the immutable run digest. Failure retains a named Work
owner and cleanup action; it cannot be reported as clean. Local run journals and
returns are retained Work evidence. Images are connection-owned inputs; this
provider does not delete operator images or prune the daemon.
