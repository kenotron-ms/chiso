# Recovery and human attention

Weak networks, offline devices, suspended tabs, reconnect and catch-up are normal operating conditions. Automatic recovery produces no toast, bell/history/unread entry, accessibility announcement or desktop notification. Recovery success is quiet too. Keep diagnostic receipts and relevant connection status beside the affected surface.

Elapsed time and retry counts are scheduling inputs. They do not establish that a person can fix a failure. A short retry batch may end while polling, delayed read-only inspection, native reattachment or renewed activity can still recover. Back off without converting these cases to human attention. A failed observation never proves a mutation failed or authorizes replay.

Notify when a concrete human action is necessary: correct credentials, obtain access, approve a required decision, or inspect an interrupted operation whose outcome cannot safely be established automatically. Identify the affected source, explain the gate and name the action. Deduplicate the active incident across retries and windows. Dismissal remains effective for the same incident. A confirming observation quietly resolves it; never send a “reconnected” or “recovered” success notification.

Global delivery currently permits only server-derived Work lifecycle and attention events. Work outcomes and unresolved Work blockers retain their source-owned paths and quiet recovery rules. Inbox arrivals, generic chat/platform errors and deliberate agent messages do not create global notices, even with a Work ID. Cross-chat topic subscriptions remain agent coordination: durable inbox/chat/watch delivery continues without user-facing alerts. Generic MCP `send_notification` publication is disabled. Other errors remain contextual and enter the [bounded browser-local diagnostic ring](browser-diagnostics.md); retrieval occurs only on explicit request.

## Producer inventory

This is the finite verification scope for Work #202. Code inspection identifies paths; runtime evidence is required before marking them PASS.

| Producer | Policy enforcement and required runtime evidence |
| --- | --- |
| Browser fetch and inline error bridge | `app-notifications.ts`, `notification-errors.ts`: transient HTTP/read failures quiet beyond the old 30-second threshold; mutation acknowledgements never replayed; access incidents deduplicated and quietly resolved. |
| App WebSocket / terminal connection | `app.ts`, connection store: disconnect/reconnect status remains scoped; no transport toast; real browser and sessiond reconnect receipts. |
| Chat stream and catalog | Chat component, `sdk-chats.ts`: preserve last confirmed state, reconnect streams and refresh on wake without success notices; real conversation receipts. |
| Inbox provider and delivery | `work_inbox.go`, `work_inbox_events.go`, notification polling: transient provider failures and read delivery outages quiet; meaningful arrivals catch up exactly once. |
| Notification journal delivery | `app-notifications.ts`, `app_notifications.go`: retain cursors across failures, catch up on activity; no recursion or retry alerts. |
| Worker inspection / goal attachment / recovery | Recovery files: transport exhaustion uses bounded batches and delayed retries; authority and replay fences remain effective; real interrupted worker receipts. |
| Toast, bell, history and unread | Shared notification host/store: zero visible/unread recovery notices; one actionable access incident; dismissal and resolution quiet. |
| Desktop / native delivery | Browser desktop forwarding and native bridge: zero automatic-recovery notices, meaningful notices preserved; observe actual platform delivery. |
| MCP notification producer | `tools_notifications.go`, `app_notifications_publish.go`: meaningful outcome arrives with server-derived source; identical client reference returns original receipt without replay. |

Scenario evidence must distinguish actual suspension/sleep from simulated visibility events. If a required platform cannot be exercised, record the exact attempted action and dependency as a named blocker rather than inferring a pass from browser storage or source inspection.
