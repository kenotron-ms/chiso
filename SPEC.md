# Agent library: implementation contract

Design handoff, 2026-12-08. Implement on another machine only when Ken assigns it. This package contains no product implementation. Work #33, #34 and #35 remain cancelled; the retained Mac VM/helper remain Ken’s property unchanged. Work #36 owns this design and issue handoff.

## Experience

Use a native App Store/Launchpad-like grid of agent icons. Familiar harness names lead; account context appears in details (Codex / ChatGPT, Claude Code / Claude, Antigravity / Google). Search and All / Installed / Enabled filters operate on local metadata. Clicking an icon opens details for that harness. Dozens of catalog entries must not cause dozens of subprocess, provider, runtime or registry probes.

`images/agent-library.png` determines grid spacing and icon/marker treatment. `images/agent-details.png` determines the foreground setup hierarchy. `images/storyboard.png` describes the flow; its outlined cards/sidebar are illustrative, not an alternative grid requirement. Generated symbols are concept assets, not a new production logo system or claims of support for every illustrated catalog entry. Use the project’s approved harness assets and supported catalog in implementation.

## Separate facts, operation and presentation

Track installation (unknown / absent / present, executable reference and install revision), enabled intent (off / on, persisted), authentication (unknown / pending / verified / failed and config revision), runtime (unknown / stopped / starting / running / failed and runtime revision), and operation (none / inspecting / installing / signing in / updating / starting / repairing). Keep all independent. Ready means known prerequisites permit use; it does not mean a process is running. Do not store credential values in this public state or events.

The details modal has **one inline row: Installed, followed by one off/on switch and Disabled/Enabled text**. Off means installed but not enabled for Chiso; on means enabled. This is the sole enabled setting. No second Activate/Activation row, extra toggle, post-setup Activate step or verify-and-activate button. The user may set enabled intent before finishing sign-in; successful authentication keeps that preference. Enabling alone does not assert readiness or start a runtime. A disabled harness stays installed and may stay authenticated. Disabling gates new Chiso use; existing work follows the product’s explicit session lifecycle policy rather than being silently killed.

| Closed state | Icon | Marker | Readable detail |
|---|---|---|---|
| Not installed, locally established | Grayscale tile | None | Not installed |
| Installed and disabled | Color tile | None | Inline Installed + OFF switch + Disabled; account may need sign-in |
| Enabled, unauthenticated | Color | Steady muted blue | Enabled · Sign-in needed; no false runtime claim or red error merely for pending setup |
| Enabled, signed in, ready but stopped | Color | Steady muted blue | Enabled · Ready · Stopped; normal state, never disconnected/error |
| Enabled and running | Color | Steady blue, slightly heavier bar | Enabled · Running; runtime is actually running |
| Actual known failure | Preserve installation color | Steady red attention bar | Name the observed failed layer; preserve installed/auth/enabled facts |
| Installing | Selected tile cycles grayscale ↔ color | No success marker | Installing; settle to observed presence after the operation |
| Starting/connecting | Preserve installation | Selected marker fades | Starting/Connecting; settle to actual observed runtime/connection state |

“Activated” in the original filed goal maps to the single user-facing **Enabled** intent and steady-marker state. It is not a second concept or step. If a disabled harness has a real failed setup, a red attention marker may be shown with explicit Disabled text; red never itself implies enabled. Unknown/stale health is neutral, never a failure. Unknown installation says Not checked / Installation status unavailable rather than falsely Not installed. Filters use local presence and persisted enabled intent, including enabled-but-failed agents.

Reduced motion removes cycling/fading and uses steady explicit progress labels. No stable or unrelated icon animates. Prototype animation durations (1.8s per grayscale/color leg and 1.3s per opacity leg) are design starting points, not measurements. Labels and accessible names carry state independently of color, bar weight or motion.

## Details and compact official terminal

1. Show known local facts immediately and inspect only the selected invalidated/unknown harness. Before downloading, discover/reuse its known external installation, account for GUI PATH differences and offer Choose location. Cheap presence is separate from selected compatibility checks.
2. Keep the single inline Installed + Enabled switch. Show Account and Chat runtime as separate facts beneath it: Not signed in; Signed in / Stopped · Ready when needed; Starting; Running; or a real named failure. Never require a second activation step after auth. New installation defaults disabled until the user changes this single preference.
3. Preserve the small interactive terminal **inside the clicked-agent modal for Auth, Install and Update**. Its modes are scoped views of official operations, not a common OAuth implementation. In the product this is a real sessiond-backed PTY, not a log box: keyboard, arrows/Return, resize, input and official installer/update prompts remain interactive. Closing retains completed components; cancellation reconciles the selected operation handle and never reports false success.
4. Render actual CLI output dynamically. Codex’s observed menu includes ChatGPT, Device Code and another way (API key/provider). Claude includes subscription, Console API billing and third-party platform. The static preview emulates navigating these observed choices; it neither logs in nor executes commands. Product menus must not be hardcoded from the mockup.
5. Antigravity uses supported `agy acp --login`, Google sign-in and the protected authorization-code/full localhost-callback return input. Automatic callback capture is not promised. Never echo/log/save those secrets in recordings, history, events or analytics.
6. Installation, official auth and selected runtime/model/default verification are distinct. Keep enabled intent visible through them. After successful sign-in the agent may remain stopped and ready; start the runtime lazily when actually used or explicitly requested. A real first response is a separate implementation acceptance check, not claimed by this package.
7. Repair only the failed layer: a runtime retry preserves installation, auth and enabled intent; an auth retry does not force reinstall. An update uses this same compact official terminal and is independent of readiness. Closing/reopening details does not reset unrelated tiles or launch a catalog-wide scan.
8. Keyboard focus stays within the modal, and Escape/close restores source-tile focus. Expose explicit status and reduced-motion alternatives. Do not install/remove services or terminate unrelated processes as part of the setup surface.

## Lightweight local synchronization

A background worker owns an observable local registry. It stays off the UI thread and publishes versioned per-harness deltas.

- App-owned install/uninstall, enable/disable, selected executable and configuration actions update local facts immediately and enqueue only affected records.
- Observe known installation directories, executable/symlink metadata, enabled/config files and credential-store change notifications where supported. Observe credential *changes*, not secret contents. Normalize paths and map changes to impacted harness IDs.
- Coalesce duplicate filesystem/config events into one dirty set. Reconcile dirty known paths on app resume and a cheap bounded periodic fallback for missed events; begin with a 60-second interval, debounced/bounded local I/O and backoff after access failures. Scan only declared candidate paths or configured selections; never recurse the home directory/catalog package trees.
- Local reconciliation may read metadata, resolve known symlinks and check executable existence/permissions. It must not execute CLI version/auth commands, run a package manager, contact a registry/provider or start a runtime. An existing executable is a presence fact; compatibility remains a selected check.
- Handle atomic replacement, deletion, external installation, stale symlinks, denied access and missed notifications. Preserve last known facts with uncertainty when reads fail. Cheap local work may scale with known path hints; expensive process/network work must not scale with catalog size.

## Scoped checks, invalidation and races

Use one per-harness in-flight coordinator, owned on the server so multiple windows/modal/use paths share it. A check key includes harness ID, executable/install revision, auth/config revision and runtime revision. Keep safe fingerprints or revision IDs, never credential values. Model/default config is included where it affects readiness.

Triggers: selected details when unknown/invalidated, explicit Check for this harness, actual use requiring a valid capability, setup completion, relevant auth/config/executable change, or an actual use failure. A library render, filter, search, page re-entry, unrelated failure or growing the catalog is not a trigger. Do not replace previously known ready UI with a global Checking state.

Coalesce simultaneous selected/open/use/explicit requests for the same key. Bound concurrency across harnesses (start at two), use scoped timeouts/cancellation and report operation progress only where relevant. A config/executable change advances the revision and invalidates only affected capabilities. Discard late results that do not match the latest key; an old success cannot overwrite a newer failure or changed account. Shared-runtime changes invalidate only dependents’ runtime capability, not their installation/auth; deduplicate the underlying shared-runtime check too.

Cache last verified capability with observation time/revision and explicit stale/unknown metadata. An elapsed freshness policy may cause a check on next selected use, never a blanket timer of live checks. Relevant actual failures immediately update that capability and expose repair; unrelated capabilities remain known. Deduplicate/reuse live checks after reconnect. Background retries are bounded, per failed harness and back off; no automatic infinite credential/login loop.

Version/update discovery is a separate explicit or opt-in scheduled feature, not installation truth or a dependency of list rendering. Its network budget, cache/backoff and errors stay separate from readiness. A registry outage cannot make an installed enabled harness disappear.

## Existing behavior motivating this change

Read-only source inspection at `7f38addfb97d4e0b1e119621e8b530a4fff4250c` found `_loadAIConnections()` invokes Antigravity, Unified, availability, version refresh and runtime loads together, with 60-second version and 5-second runtime timers. `codingAgentVersionCache.run` refreshes on startup and every 15 minutes; refresh fans out across its table, may execute `--version`, and may call `npm view` for registry versions. These are source findings, not measured latency or network counts. Refactor the relevant call paths so the new library cannot reintroduce broad probes through a legacy endpoint or startup worker.

## Delivery and acceptance

Official icon identities, vendor fallbacks, primary links and byte hashes are in `ICON-SOURCES.md`. Do not restore generated logo approximations.

The issue includes these artifacts with immutable public links. Download `prototype.html` and open it in Chromium; it embeds its icons and has no external requests/dependencies. GitHub’s raw HTML view is source/download, not a hosted interactive site. Download the full package for the linked image gallery. No GitHub Pages deployment is needed.

Follow `TEST-PLAN.md` for implementation acceptance. Follow `VERIFICATION.md` for what this design actually verified. No product behavior, private authentication or new Mac integration run is claimed by the prototype. Keep cancelled Work cancelled and do not auto-dispatch the issue on this host.
