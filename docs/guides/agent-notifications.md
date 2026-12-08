# Agent notifications

`send_notification` publishes an application notification to Chiso's bell and toast host. It is available from the shared Chiso MCP server, including harnesses that connect to MCP through ACP. It does not send an MCP protocol notification.

Provide `client_ref`, `title` and `severity` (`info`, `success`, `warning`, `error`), plus optional `detail`. Use `work_id` or `chat_id` for an existing object on the originating machine. Omit both for an informational notice. Arbitrary URLs and caller-supplied origin labels are not accepted.

The server derives the originating chat, harness, project and machine from the live chat capability. A standalone MCP client without a chat capability cannot publish. Publish on the chat's own machine; connected app clients aggregate remote journals and preserve machine-scoped navigation.

Titles are limited to 160 bytes, details to 4096 and references to 256. Reuse the exact request and `client_ref` after a lost acknowledgement. The returned `notificationId` and `status: persisted` prove journal persistence, not that a person saw or read the item. Changed content with the same reference is rejected. Separate chats have separate reference namespaces, even when their text matches.

Use notifications for meaningful outcomes and actionable blockers. Follow the existing recovery policy: reconcile lost acknowledgements against durable receipts, attempt authorized recovery, and keep transient retry diagnostics in the chat. Do not wire this tool into automatic transport-error or retry handlers. System recovery incidents keep their own grouping and escalation path.

Cross-chat topic subscriptions deliver durable agent inbox events without app or desktop alerts. Routine progress, goal counters and lifecycle events stay readable through the inbox and its cursors. Work state changes and actionable chat errors keep their source-owned notification paths; fanout to subscribers does not create additional alerts. For a meaningful outcome or blocker outside those paths, deliberately call `send_notification` with useful context and a stable `client_ref`.

Explicit dismissal, including Dismiss all, retains deduplication identities. Replaying the journal or retrying the tool does not resurrect a dismissed item. Automatic toast timeout can retain the bell entry.

The [shared recovery and attention policy](recovery-attention-policy.md) applies to every producer and delivery channel. Offline duration, suspension and retry-budget expiry alone never justify a notice while automatic recovery remains available. Human-action notices name the source and concrete action; successful recovery resolves the incident quietly.
