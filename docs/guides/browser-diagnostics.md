# Browser diagnostics and Work notifications

Global toast, notification history/unread and desktop delivery are reserved for
server-derived `work.state` and `work.attention` events with a Work identity.
Generic errors, Inbox updates, terminal bells and agent messages do not qualify,
even with a Work ID. Terminal pane indicators and chat/watch event delivery remain
available. Failed controls retain their inline alerts and accessibility semantics.

Errors are captured in a browser-local diagnostic ring, including failed fetch
attempts before safe retries, stream disconnects, inline errors, uncaught exceptions
and unhandled rejections. Nothing is automatically
uploaded. Request/response bodies, raw error messages, credentials, prompts and
private file contents are excluded. Records retain timestamp, component/operation,
error classification, templated API route, HTTP status, UUID correlation identity,
repeat count and first/last occurrence. Stack frames contain only source basenames
and line/column numbers; stack message lines and paths are excluded.

The ring keeps at most 250 records and 1,048,576 serialized UTF-8 bytes, each
record at most 8,192 bytes and stack at most 6,000 characters. Equal sanitized
failures within five seconds coalesce, retaining counts and times. Oldest records
rotate first. Up to 250 sanitized captures may be queued; equal pending bursts
coalesce with their full counts, and overflow rotates the oldest queued capture
so the newest errors survive.
IndexedDB stores individually bounded records. One atomic read/write transaction
reads, rotates and replaces the ring, so concurrent tabs cannot overwrite each
other's captures and reload sees a committed snapshot. Storage is scoped by origin,
app base path and the server's opaque OS-account/state-root identity. Offline
captures retain the last confirmed account namespace; changing identity selects a
different namespace and discards the document's previous in-memory view.

Storage denial, open timeout or quota failure leaves a bounded memory ring and
never creates an error notification. A failed commit is not replayed. Reload
restores available persisted storage; memory fallback lasts only for the document
lifetime. Retrieval reports `storageUnavailable` when persistence could not be read;
an empty memory fallback is `unavailable`, not a claim that stored records are empty.

When a human asks to inspect diagnostics, use `browser_diagnostics` with
`action="windows"`. Have the human select the exact connected `window_id`, then
use `inspect` or `export` (optional component, ISO timestamp `after`, limit 1–100).
The tool returns actual local records, capture time, origin, window ID and storage
mode. `empty` means a responding browser has no matching records; `unavailable`
means the selected browser disconnected, timed out or has unconfirmed account
scope. A disconnected window is never replaced by another. The authenticated
same-user local MCP bridge uses the existing app WebSocket and keeps only transient
request/response memory, never a server diagnostic journal. Responses are capped
at 128 KiB of record JSON. `clear` explicitly removes the selected local ring.
Do not poll this tool or retrieve diagnostics speculatively.

If the browser cannot be reached, open its developer console and run:

```js
await window.chisoDiagnostics.inspect({limit: 50})
window.chisoDiagnostics.windowId
JSON.stringify(await window.chisoDiagnostics.inspect({limit: 100}), null, 2)
await window.chisoDiagnostics.clear()
```

The JSON can be copied or saved locally. Share it only when explicitly requested.
Server logs cannot recover a disconnected browser's local records.
