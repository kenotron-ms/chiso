# File Chiso feedback through MCP

When a user asks an agent to file feedback, call `file_feedback` through the
shared Chiso MCP connection. `chiso_feedback` and `muxterm_feedback` are aliases
with the same schema, implementation and receipt identity. Saved clients whose
MCP connection is named `muxterm` can keep that connection name and executable
compatibility alias; connection names only affect the client-side tool prefix.
No second confirmation is required for an explicitly requested issue filing.

```json
{
  "client_ref": "feedback-sidebar-scroll-20261207",
  "kind": "bug",
  "title": "Sidebar loses scroll position after reconnect",
  "summary": "The user reports losing their place in a long chat list after reconnecting.",
  "impact": "They must find the previously selected chat again.",
  "observed": "The sidebar returns to the top.",
  "expected": "Keep the selected chat and its scroll position visible.",
  "acceptance_checks": [
    "After a reconnect, the selected chat remains visible at its previous scroll position."
  ]
}
```

Use `kind: "feature"` for a request. Required fields are `client_ref`, `kind`,
`title`, `summary` and a nonempty list of concrete `acceptance_checks`. Optional
fields are `impact`, `observed`, `expected`, `reproduction` (ordered strings),
`environment`, `design_suggestions`, `links` and `attachments` (HTTPS URLs).
The issue renderer marks missing details as unknown; never invent steps,
versions, impact or facts. Proposed designs have a separate section. Review the
fields for relevance and user intent, and omit private transcript material and
credentials. Obvious credential patterns and credential-bearing URLs are rejected
without echoing their contents. This check is not a substitute for selecting safe
content.

The destination defaults to `kenotron-ms/chiso`. Override **both** `owner` and
`repo` for an explicitly chosen destination or disposable verification repository.
The destination must already have `chiso:work`, and the connected GitHub account
must be allowed to create issues and apply that label. The tool reuses the
selected GitHub account in Connections; it does not accept a token.

Publish user-provided files using existing `publish_file` or supported durable
upload paths, respecting their public visibility and lifetime, then pass the
resulting links in `attachments`. The feedback tool does not upload local files
or copy a conversation automatically. Prefer durable URLs for issue evidence;
an expiring or revoked publication will cease to work in the issue.

A successful receipt includes `status: "published"`, `number`, `url`, `title`
and the actual `labels`. Preserve the receipt and reuse the exact `client_ref`
and input after a timeout. Reusing the ref with changed content is rejected.
A receipt is saved before issue creation, and an uncertain create is reconciled
against GitHub's issue collection using a marker in the body. It is never
blindly replayed. If `status` remains `uncertain`, inspect the issue and receipt
and retry the original request to reconcile; do not switch refs to bypass it.
Explicit authentication, permission, validation and rate-limit rejections can
be retried with the same ref after the reported problem is resolved. The tool
returns only safe diagnostics, not raw GitHub responses or credentials.

## Inbox compatibility

New Work publications and feedback use `chiso:work`. New saved Inbox sources
default to this label. Existing source filters are retained exactly, so legacy
repositories can keep a `muxterm:work` source or configure a second source next
to `chiso:work`. A comma-separated GitHub label filter is an **AND**, not an OR.
The `sync_github_work` compatibility lookup explicitly queries both labels and
deduplicates by provider-global issue ID. Inbox admission uses that same issue
identity across overlapping sources and projects, retaining one canonical Work
record and preserving the issue's actual Work labels.
