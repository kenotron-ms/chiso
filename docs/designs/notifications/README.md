# Shared application notifications

The [generated preview](preview.png) ([prompt](preview-prompt.txt)) is visual exploration of the existing Muxterm shell. The implementation uses semantic application tokens and the user-selected `sonner-web-component` 0.1.4, with an application service for durable delivery, grouping and history.

## Library decision

Evaluated on 2026-12-05 against current primary documentation and published packages:

| Candidate | Fit and limitations | Decision |
| --- | --- | --- |
| [Spectrum Web Components sp-toast](https://opensource.adobe.com/spectrum-web-components/components/toast/) 1.12.6 | Maintained Lit primitive; minimum six-second timeout, action slot and alert semantics. Application would own stack positioning, queue and history. Spectrum styling and separate button/icon packages need token adaptation. Package archive expands to 121,016 bytes before dependencies. | Suitable primitive, but less lifecycle/stack functionality than Web Awesome. |
| [Shoelace sl-alert](https://shoelace.style/components/alert) 2.20.1 | Accessible Lit alert with singleton toast stack, duration and hover pause. Superseded by Web Awesome; starting a new integration on the successor avoids a planned migration. | Prefer successor. |
| [Web Awesome toast](https://webawesome.com/docs/components/toast) 3.15.0 | MIT Core component since 3.11; maintained Lit web components. Native popover top layer, configurable bottom-end placement, slotted safe DOM content, close events, focus/hover pause and reduced motion. Separate polite/assertive live regions. Tree-shaken component imports avoid the full package and theme stylesheet. Application still owns queue bounds, durable receipts, target resolution and history. Full package expands to 20,979,715 bytes; this is not shipped bundle cost. | Evaluated; user subsequently chose Sonner Web Component. |
| React Spectrum / Mantine notifications | Existing React dependency makes an adapter possible, but a second rendering root/provider is unnecessary for this Lit application; durable delivery remains application-owned with either. | No advantage over a maintained native custom element. |

The final explicit user choice is [joshuadavidthomas/sonner-web-component](https://github.com/joshuadavidthomas/sonner-web-component), pinned at 0.1.4 (MIT; zero runtime/peer dependencies). Its package is 170,322 bytes including source maps; a bundled/minified build measures 38,490 bytes (10,205 gzip). This is a young independent Sonner port, not the original React Sonner project. Source inspection found native popover stacks, stable numeric IDs, configurable visible count, safe text API, actions, hover/visibility timer pause, reduced motion and disconnect teardown. The adapter adds keyboard focus pause using `configure({expand:true})`, polite/assertive announcements scoped into an active native modal, durable IDs, error persistence and history. No React root is added.

`sonner-wc` 0.3.0 was also inspected: MIT, zero runtime/peer dependencies, focus/hover pause and observer cleanup, but the final user selection names the other port. Original React Sonner 2.0.8 is mature and compatible with existing React dependencies, but superseded by that explicit selection. These packages do not own multi-window delivery; that remains in the application service.

## Event contract

`appNotifications.publish` accepts a stable ID, typed producer, severity, title/detail and optional object target. Notifications never require desktop permission. `notificationFetch` is the shared application API boundary; inline error feedback preserves context. Server `appNotification` receipts include Work status transitions, harness failures and Inbox deliveries across unselected chats/projects. The authenticated journal feed supports cursor catch-up, stable-ID deduplication and remote routing. UI actions resolve object targets at activation, including current Work ownership.

The host displays at most three desktop notices or one narrow notice; all receipts remain in history. Bursts for the same Work item coalesce while each transition stays retrievable. Errors/warnings require explicit dismissal. Safe DOM insertion avoids interpreting producer text as HTML.

## Producer inventory

Detailed observed receipts, validation output, platform scope and final screenshots are recorded in [PR #758](https://github.com/kenotron-ms/muxterm/pull/758).

| Producer | Common path | Verification receipt |
| --- | --- | --- |
| API response failures | `notificationFetch` | Browser GET and source-save POST failures, one receipt per request |
| Network/offline | Shared fetch boundary and root lifecycle | Browser network interruption and offline-created Work catch-up |
| Local inline errors | `mux-ui-feedback` / `NotificationErrors` | Actual clipboard permission denial, retained inline context, one notice |
| Unhandled exception/rejection | Root browser boundaries | Actual thrown error and rejected promise |
| Terminal/sessiond refusal | Root control-message subscriber | Real unknown-workspace refusal and unchanged authoritative pane/grid |
| Harness error and uncertain runtime | `appendEvent` → `chat.error` | Real invalid-model failure and interrupted task-owned SDK sidecar |
| Work open/active/blocked/review/done/cancelled | `saveWorkLocked` → `work.state` | Each status matched a typed event and stable-ID toast element |
| Chat subscription Inbox | `deliverPending` → `inbox.arrival` | Real cross-chat topic delivery and recipient navigation |
| Saved GitHub Inbox arrivals/errors/recovery | Durable Inbox ledger → shared service | Actual private fixture, GitHub404 and repaired source, correct project/source actions |
| Inbox save/remove/handoff/return/claim failure | Typed document event → shared service | Real UI actions, archived-fixture403, repeated distinct actions and current Work/source targets |

Application request callers use the common verified fetch boundary: app shell/navigation; chat continuation, library, list, meta, purge, visualization and SDK chat; connections; dock; global palette; meetings; memory and project memory; new chat; scheduled jobs; SDK/side-chat settings and utility; skills; settings surface; Work coordination and goal review; AI, chat references, config, voice sessions/settings, meeting-turn settings, PRs, publications, SDK chat store and update service. Type checking and the import audit verify these bindings. Typed Inbox item actions own their richer error receipt through the same service.

## Delivery behavior

Only Work state snapshots coalesce by Work ID; actionable Inbox errors retain their own identity even when they target that Work. Durable server events keep their IDs, and each completed UI action receives one forwarding identity. A browser window retains its app-owned context identity through reload; a pop-out receives a separate identity despite copied session storage. Web Locks serialize shared history/claim changes across windows.

The visible queue is bounded to three desktop notices or one narrow notice. History retains queued and dismissed receipts. Errors/warnings require dismissal, and successful transient notices pause while hovered or keyboard-focused. Object actions resolve the current Work owner or saved project/source. Native-modal announcements remain within the modal's accessible scope while the visual host remains an app-level overlay.

Final platform evidence includes an installed Chrome152 desktop PWA, real Android15/Chrome124 software-keyboard geometry at393CSSpx, light/dark surfaces, reduced motion, native modal announcements and actual chat pop-outs.
