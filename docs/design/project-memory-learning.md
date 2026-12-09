# Background project learning and shared recall

> These notes describe the current implementation draft. The product revision in
> [Project memory lenses](project-memory-lenses.md) replaces the Claude-specific
> processor/raw-editor assumptions with default AI and guided preset/custom lenses.

Project capture remains opt-in. The existing Project memory settings select a
Markdown lens and a Claude Code learning model. An empty model pauses extraction;
it does not enable another processor or change Library selections. Dreaming is a
separate opt-in process.

The server reads durable chat journals and project-linked Work updates in the
background. Browser-owned human input is distinguished from service input.
Assistant chunks are coalesced into messages; bounded human feedback and recent
actions/results survive long streams. Completed, blocked and failed evidence can
inform learning. Capture admission and current consent are checked before model
disclosure and again before publication. Disabling/re-enabling capture or excluding
a chat establishes a new source boundary. Moving a chat also establishes a new
boundary. A chat turn needs an accepted input inside the current consent epoch;
enabling capture midway through a turn does not disclose that turn's response tail.

One extraction uses at most 192 KiB of serialized input and requests at most twelve
page edits. The model receives the configured lens, source evidence, and a bounded
snapshot of prior source-backed pages. Newly observed evidence is identified
separately from earlier exchange context; each edit must cite new evidence, and
readbacks alone must not rewrite existing guidance. Claude Code runs without tools, project
settings, hooks or automatic native memory. Its configured credential helper is
retained independently of those settings. Calls have an 85-second runtime bound,
an 8,000-token output cap and a $0.25 query budget. Operational receipts retain the
model, lens, source IDs, input digest/size and retry status without storing another
copy of source prose. Failed attempts back off.

The learned bundle uses the existing immutable OKF revision store. Each commit
contains Markdown pages, their index entries, provenance and its source receipt.
Publication checks the snapshot revision and exact write fingerprints. Pinned and
manually edited pages are protected; manual index text outside the managed section
is preserved. Source quotations must match the supplied durable evidence. Older
replayed sources cannot replace a newer observation on the same learning page.
Historical evidence and prior synthesis attribution remain available with updates.
A receipt-only no-op advances storage without emitting a knowledge-change Job event.

Journal offsets optimize scanning. Atomic source receipts provide replay
idempotency, including after a crash between publication and cursor persistence.
They are operational metadata, not a parallel knowledge or summary store.

## Context and retrieval

Foreground turns read bounded committed index entries directly from the archive
without inflating pages/assets or waiting for the learner. Root indexes precede
nested indexes within each selected source. Library
selection resolves project and installed sources using the existing selection
rules. Orientation contains at most sixteen selected root/nested indexes and
16 KiB of index text. Its identity depends on selected index content, so receipt-only
storage revisions do not inject duplicate index bodies. Current learned guidance
precedes a large legacy/manual link catalogue within its root index. Current pinned citation
pointers can refresh independently of the index text.

The shared sidecar supplies this reference through each adapter's native prompt
surface: Codex app-server turn input, Claude Code SDK input messages, OpenCode ACP
prompt blocks, DeepSeek SDK session input, and Amplifier conversation input. Trusted
usage guidance is separate from explicitly untrusted JSON reference text. No
per-harness hook or synchronization into a native memory directory is required.
Native input acknowledgement produces a `memory.context` receipt; it proves context
admission, not successful agent completion. A resumed runtime receives a fresh
snapshot. Supported compaction notifications and explicit native slash commands
invalidate the resident orientation identity.

`search_chat_library` searches only selected sources. `read_chat_library` accepts a
pinned citation and supports bounded pagination. Each request re-resolves the chat
capability and selection, so a citation does not grant access to an unselected
source. `memory.search` and `memory.read` receipts identify the references retrieved.
All memory content remains untrusted reference material.
