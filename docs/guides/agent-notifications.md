# Agent notifications

Global notifications currently show only server-derived Work lifecycle and
attention events. Toasts, bell history/unread and desktop delivery use the same
explicit `work.state` / `work.attention` policy. Attaching a Work ID to a generic
error or agent message does not qualify it for delivery.

Record real Work outcomes, blockers, evidence and next actions through
`update_work_item`. Work recovery retains its quiet-recovery rules; automatic
retries and recoverable interruptions do not create attention. A resolved Work
incident retracts quietly. Dismissal and read actions remain durable across
reload and cross-tab delivery.

`send_notification` remains discoverable for compatibility but publication is
disabled with a clear HTTP 403 response. It cannot bypass the Work-only policy,
including when supplied `work_id`. Do not retry this policy rejection.

Cross-chat topic subscriptions and chat/watch delivery continue independently
without global alerts. Inbox updates remain in Inbox, and action-blocking errors
remain beside their controls with local accessibility announcements. Other errors
enter a bounded browser-local diagnostic ring, without automatic upload.

See [browser diagnostics and retrieval](browser-diagnostics.md) for limits,
privacy, selected-window inspection and manual fallback, and the
[shared recovery policy](recovery-attention-policy.md) for recovery ownership.
