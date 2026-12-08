# Agent library: implementation contract

Design handoff, 2026-12-08. Implement on another machine only when Ken assigns it. This package contains no product implementation. Work #33, #34 and #35 remain cancelled; the retained Mac VM/helper remain Ken’s property unchanged. Work #36 owns this design and issue handoff.

## Experience

Use a native App Store/Launchpad-like grid of agent icons. Familiar harness names lead; account context appears in details (Codex / ChatGPT, Claude Code / Claude, Antigravity / Google). The current eight-agent catalog needs no search, filters, Add existing action or visible state legend. Do not render those controls. Gemini CLI is unsupported and excluded. Display only the supported agent icons and names; recovery for an existing external CLI belongs inside that selected agent’s details. Clicking an icon opens details for that harness. Dozens of catalog entries must not cause dozens of subprocess, provider, runtime or registry probes.

`images/agent-library.png` determines grid spacing and icon/dot treatment. `images/agent-details.png` determines the foreground setup hierarchy. `images/storyboard.png` describes the flow; its frames show the same simplified grid and selected-agent details. Use the official assets and explicit fallback identities in ICON-SOURCES.md. The current catalog is Codex, Claude Code, Antigravity, GitHub Copilot, OpenCode, Pi, DeepSeek Harness and Amplifier.

## Separate facts, operation and presentation

Track installation (unknown / absent / present, executable reference and install revision), enabled intent (off / on, persisted), authentication (unknown / pending / verified / failed and config revision), runtime (unknown / stopped / starting / running / failed and runtime revision), and operation (none / inspecting / installing / signing in / updating / starting / repairing). Keep all independent. Ready means known prerequisites permit use; it does not mean a process is running. Do not store credential values in this public state or events.

## Modal: derive controls from state

The exact state chart and transition/operation table are in **STATE-CHART.md**. Implement that minimal interface:

- **Not installed:** Install button and right-aligned refresh icon. The enabled toggle is absent.
- **Installed:** one row, Installed plus OFF/ON switch plus right-aligned refresh icon. There is no extra enabled/activation section.
- **Update available:** the Installed text becomes the Update button on that same row. No extra update action elsewhere.
- **Starting/enabling/loading:** a spinner replaces the switch in its slot. Keep cached installation and enabled intent while the selected operation runs. Restore the switch after authoritative outcome; do not create a second spinner/toggle row.
- **Install/update/official input:** show the longer, small-font interactive terminal automatically. Otherwise keep it hidden. No terminal mode buttons or extra actions.

Remove Account and Chat runtime status rows, Setup details, Check this agent, Start runtime, separate Auth/Install/Update tabs and all demonstration/instructional copy from the modal. Only the appropriate Install/Update/enable action, refresh icon and normal close control remain. Keep independent facts internally; absence of a visible row must not collapse the state model.

The enable action owns selected startup/prerequisite work, including official sign-in when required. No extra post-auth Activate or Start runtime step. A lazy harness can remain enabled/ready/stopped and start automatically on actual use. Disabling gates new use; protected running work follows authoritative session lifecycle policy. Never silently kill user work to make the toggle appear settled.

## Version text

Add one quiet metadata line under the existing action row: **Installed version … · Latest version …**. Use cached selected-agent values; this does not add controls, checks on render or a readiness dependency. Before installation, show only Latest version when available. If metadata is missing, use Installed version unknown / Latest version not checked rather than inventing values or declaring an installation absent. Keep known values visible during loading and on refresh failure. Update the installed version only after confirmed installation/update; derive Update availability from supported compatible version metadata, not a hardcoded comparison in the UI. Registry failure must not disable install/enable or erase known state.

The public preview uses illustrative 1.2.3 / 1.2.4 fixture values, not claims of current vendor releases. Its line is 12px subdued text (subject to native scaling/accessibility). No other modal changes are part of this final revision.

## Icon state and dots

| State | Icon | Top-right dot | Accessible/detail meaning |
|---|---|---|---|
| Not installed, locally established | Grayscale tile | None | Not installed |
| Installed, disabled | Color | None | Installed, enable off |
| Enabled, unauthenticated | Color | None | Official sign-in needed, not a failure merely because setup is pending |
| Enabled, authenticated, stopped-ready | Color | None | Ready when needed; stopped is normal |
| Actually running | Color | Steady green | Running |
| Actual known failure | Preserve installation | Steady red | Name the actual failed layer; preserve installation/auth/enabled intent |
| Installing | Selected tile cycles grayscale ↔ color | None | Installing |
| Starting/connecting | Preserve installation | Selected green dot fades | Starting/connecting |

The dot reports runtime/operation state, not enabled intent. No dot for enabled-but-stopped. Keep names visible, state in accessible/hover/focus descriptions and selected details. There are no bottom bars or visible legend. Unknown/stale health is neutral, never red; unknown installation is not falsely absent. Reduced motion uses a steady icon/static spinner and accessible progress text without cycling. Unrelated and resolved icons do not animate. The original v3 prompts and v4/v5 designs are historical provenance; reviewed v7 supersedes their catalog controls, Gemini CLI, marker language and complicated modal.

## Official setup and operation ownership

Render known local state immediately. Before Install downloads anything, discover/reuse this harness’s known external executable, accounting for GUI PATH. Manual location recovery belongs inside the selected install flow when needed, not in an Add existing catalog action.

The terminal is a real sessiond-backed PTY in the product. It accepts actual official first-run/install/update input, arrows/Return, resize and ordinary cancellation. The review prototype uses a wide 860px modal, terminal height at least 320px, and 10.5px monospace as visual starting points. It is a simulation, not a product installer or authentication implementation. Never hardcode its sampled CLI output as product auth logic.

Codex’s observed menu includes ChatGPT, Device Code and another way (API key/provider). Claude includes subscription, Console API billing and third-party platform. When Antigravity’s supported `agy acp --login` flow requires a Google authorization code or full localhost callback URL, collect it through protected non-echoing input in the terminal area; Return can submit the existing supported selected-agent return operation. No extra action button or automatic callback capture is promised. Never echo/log/persist codes, callback URLs or credentials in public artifacts, history or analytics.

First installation normally settles installed/off. Repairs retain previously stored enabled intent and completed components. Successful official auth never erases intent or falsely proves a running runtime. Update preserves installation/auth/intent; any active-work restrictions belong to the actual harness/backend lifecycle. Real runtime/model/default verification and a first chat response remain separate implementation acceptance checks.

Close dismisses the view and retains the scoped operation handle and PTY. Reopening observes/resumes the same work. Do not restart a job on timeout, assume success on close, or lose completed installation. Refresh is one explicit selected-agent check, deduplicated by harness/config/operation revision. Failed results report a short actual error and retain known facts; repair uses the same Install/Update/enable flow. No Check/Start/Retry button is added.

## Lightweight local synchronization

A background worker owns an observable local registry. It stays off the UI thread and publishes versioned per-harness deltas.

- App-owned install/uninstall, enable/disable, selected executable and configuration actions update local facts immediately and enqueue only affected records.
- Observe known installation directories, executable/symlink metadata, enabled/config files and credential-store change notifications where supported. Observe credential *changes*, not secret contents. Normalize paths and map changes to impacted harness IDs.
- Coalesce duplicate filesystem/config events into one dirty set. Reconcile dirty known paths on app resume and a cheap bounded periodic fallback for missed events; begin with a 60-second interval, debounced/bounded local I/O and backoff after access failures. Scan only declared candidate paths or configured selections; never recurse the home directory/catalog package trees.
- Local reconciliation may read metadata, resolve known symlinks and check executable existence/permissions. It must not execute CLI version/auth commands, run a package manager, contact a registry/provider or start a runtime. An existing executable is a presence fact; compatibility remains a selected check.
- Handle atomic replacement, deletion, external installation, stale symlinks, denied access and missed notifications. Preserve last known facts with uncertainty when reads fail. Cheap local work may scale with known path hints; expensive process/network work must not scale with catalog size.

## Scoped checks, invalidation and races

Use one per-harness in-flight coordinator, owned on the server so multiple windows/modal/use paths share it. A check key includes harness ID, executable/install revision, auth/config revision and runtime revision. Keep safe fingerprints or revision IDs, never credential values. Model/default config is included where it affects readiness.

Triggers: selected details when unknown/invalidated, explicit Check for this harness, actual use requiring a valid capability, setup completion, relevant auth/config/executable change, or an actual use failure. A library render, page re-entry, unrelated failure or growing a synthetic catalog fixture is not a trigger. Do not replace previously known ready UI with a global Checking state.

Coalesce simultaneous selected/open/use/explicit requests for the same key. Bound concurrency across harnesses (start at two), use scoped timeouts/cancellation and report operation progress only where relevant. A config/executable change advances the revision and invalidates only affected capabilities. Discard late results that do not match the latest key; an old success cannot overwrite a newer failure or changed account. Shared-runtime changes invalidate only dependents’ runtime capability, not their installation/auth; deduplicate the underlying shared-runtime check too.

Cache last verified capability with observation time/revision and explicit stale/unknown metadata. An elapsed freshness policy may cause a check on next selected use, never a blanket timer of live checks. Relevant actual failures immediately update that capability and expose repair; unrelated capabilities remain known. Deduplicate/reuse live checks after reconnect. Background retries are bounded, per failed harness and back off; no automatic infinite credential/login loop.

Version/update discovery is a separate explicit or opt-in scheduled feature, not installation truth or a dependency of list rendering. Its network budget, cache/backoff and errors stay separate from readiness. A registry outage cannot make an installed enabled harness disappear.

## Existing behavior motivating this change

Read-only source inspection at `7f38addfb97d4e0b1e119621e8b530a4fff4250c` found `_loadAIConnections()` invokes Antigravity, Unified, availability, version refresh and runtime loads together, with 60-second version and 5-second runtime timers. `codingAgentVersionCache.run` refreshes on startup and every 15 minutes; refresh fans out across its table, may execute `--version`, and may call `npm view` for registry versions. These are source findings, not measured latency or network counts. Refactor the relevant call paths so the new library cannot reintroduce broad probes through a legacy endpoint or startup worker.

## Delivery and acceptance

Official icon identities, vendor fallbacks, primary links and byte hashes are in `ICON-SOURCES.md`. Do not restore generated logo approximations.

The issue includes these artifacts with immutable public links. Download `prototype.html` and open it in Chromium; it embeds its icons and has no external requests/dependencies. GitHub’s raw HTML view is source/download, not a hosted interactive site. Download the full package for the linked image gallery. No GitHub Pages deployment is needed.

Follow `TEST-PLAN.md` for implementation acceptance. Follow `VERIFICATION.md` for what this design actually verified. No product behavior, private authentication or new Mac integration run is claimed by the prototype. Keep cancelled Work cancelled and do not auto-dispatch the issue on this host.
