# Reviewed v7 design verification

2026-12-08 UTC · Chromium through playwright-cli · 1280px desktop and 390px narrow. **67 PASS; 0 FAIL; no required design check blocked.** This verifies the design prototype, not product implementation or private provider authentication. Prior v4–v6 observations are superseded by this current pass.

The only final UI addition is one quiet cached Installed version / Latest version line beneath the existing controls. Before installation it shows only Latest version. Fixture numbers 1.2.3 / 1.2.4 are illustrative, not live vendor release claims. Unknown metadata is explicit; refresh preserves cached values and successful update changes the installed value. No new controls, probes or explanatory UI copy.

Visually inspected the selected grid, versioned Install/Installed/Update states, long smaller-font terminal and refreshed storyboard. The eight-agent grid and minimal modal remain unchanged in structure. Evidence: [modal states](images/modal-states.png), [installed](images/agent-installed.png), [update available](images/agent-update-available.png), [installing](images/agent-installing.png), [grid](images/agent-library.png), [storyboard](images/storyboard.png).

Each row is an actual browser observation. Motion uses nine sampled frames; stable icons do not animate. No interaction network requests or script errors.

| Check | Result | Evidence |
|---|---|---|
| catalog-eight-agents | PASS | Eight supported agents |
| gemini-removed | PASS | Unsupported Gemini CLI absent |
| no-search | PASS | No search |
| no-filters | PASS | No catalog filters |
| no-add-existing | PASS | No Add existing action |
| no-legend | PASS | No visible legend |
| quiet-version-line | PASS | font: 12; text: Installed version 1.2.3 · Latest version 1.2.3 |
| absent-latest-only | PASS | No fabricated installed version before installation |
| update-versions-compare | PASS | Cached installed and latest versions shown together under the same row |
| updated-version-confirmed | PASS | Successful update changes the installed version, retaining the minimal row |
| unknown-versions-explicit | PASS | Unknown metadata does not assert absence or a new release |
| refresh-keeps-cached-versions | PASS | Loading retains cached text; no extra check or status section |
| state-absent | PASS | Codex, Not installed. Open details; icon grayscale(1); dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 0, spinners 0, terminal False |
| state-installed | PASS | Codex, Disabled · Sign-in needed. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 1, spinners 0, terminal False |
| state-ready | PASS | Codex, Enabled · Ready. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 1, spinners 0, terminal False |
| state-auth | PASS | Codex, Sign-in needed. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 0, spinners 1, terminal True |
| state-starting | PASS | Codex, Starting. Open details; icon none; dot visible / rgb(27, 157, 87); gray values 1, opacity values 9; switches 0, spinners 1, terminal False |
| dot-top-right-starting | PASS | Circular 15px dot overlapping upper-right icon corner |
| state-running | PASS | Codex, Enabled · Running. Open details; icon none; dot visible / rgb(27, 157, 87); gray values 1, opacity values 1; switches 1, spinners 0, terminal False |
| dot-top-right-running | PASS | Circular 15px dot overlapping upper-right icon corner |
| state-error | PASS | Codex, Could not start agent.. Open details; icon none; dot visible / rgb(215, 25, 41); gray values 1, opacity values 1; switches 1, spinners 0, terminal False |
| dot-top-right-error | PASS | Circular 15px dot overlapping upper-right icon corner |
| state-installing | PASS | Codex, Installing. Open details; icon grayscale(1); dot hidden / rgb(27, 157, 87); gray values 9, opacity values 1; switches 0, spinners 1, terminal True |
| state-update | PASS | Codex, Enabled · Ready. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 1, spinners 0, terminal False |
| state-updating | PASS | Codex, Updating. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 0, spinners 1, terminal True |
| state-refreshing | PASS | Codex, Refreshing. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 0, spinners 1, terminal False |
| absent-install-only | PASS | Install and refresh; no enable switch or terminal |
| install-settles-installed-off | PASS | Install -> terminal/spinner -> Installed + OFF switch; version appears only after confirmation |
| enable-needs-auth | PASS | Enable owns first-run input; spinner replaces switch |
| official-menu-arrow | PASS | Observed official second choice |
| official-menu-return | PASS | Continues selected official flow without claiming auth success |
| disable-keeps-install | PASS | No uninstall or extra action |
| enable-start-settles-on | PASS | Switch -> spinner during actual startup -> ON switch and green dot |
| refresh-selected-preserves-intent | PASS | Refresh icon at far right; loading spinner replaces switch, then retains known intent/runtime |
| error-retained-until-repair | PASS | Disable preserves known failure; enable retries only the selected runtime and clears it after success |
| update-replaces-installed | PASS | Same row; no separate update section |
| update-preserves-enabled | PASS | Update -> terminal/spinner -> Installed with prior intent |
| open-details-0 | PASS | Codex |
| close-focus-0 | PASS | Returns focus to selected tile |
| open-details-1 | PASS | Claude Code |
| close-focus-1 | PASS | Returns focus to selected tile |
| open-details-2 | PASS | Antigravity |
| close-focus-2 | PASS | Returns focus to selected tile |
| open-details-3 | PASS | GitHub Copilot |
| close-focus-3 | PASS | Returns focus to selected tile |
| open-details-4 | PASS | OpenCode |
| close-focus-4 | PASS | Returns focus to selected tile |
| open-details-5 | PASS | Pi |
| close-focus-5 | PASS | Returns focus to selected tile |
| open-details-6 | PASS | DeepSeek Harness |
| close-focus-6 | PASS | Returns focus to selected tile |
| open-details-7 | PASS | Amplifier |
| close-focus-7 | PASS | Returns focus to selected tile |
| modal-tab-loop | PASS | Focus wraps within modal |
| escape-restores-focus | PASS | Escape dismisses and restores tile focus |
| long-small-font-terminal | PASS | height: 320; width: 802; font: 10.5 |
| no-removed-modal-controls | PASS | No Check/Start/Setup disclosure or terminal-mode buttons during operation |
| no-modal-explainers | PASS | Only the actual operation/terminal content, no explanatory prototype copy |
| no-account-runtime-rows | PASS | Account/runtime status rows removed |
| reduced-motion-install | PASS | Static install icon and spinner with accessible progress status |
| os-reduced-motion | PASS | System preference removes cyclic motion |
| independent-operations | PASS | Codex install and Claude refresh complete independently; selected title/facts stay Claude |
| close-reopen-retains-auth | PASS | Same pending official setup remains; close is not success or restart |
| narrow-modal-terminal | PASS | 390px viewport; terminal stays inside modal at smaller type |
| reset-eight-agents | PASS | Reset restores current catalog and initial facts |
| no-interaction-network | PASS | None observed |
| no-script-errors | PASS | None observed |

Independent operations, close/reopen, known-error retention until repair, refresh, official menu navigation, focus/Escape, reduced motion and the narrow layout all passed. The preview is self-contained and simulates operations only. Real PTY integration, local synchronization/probe budgets, source/config races, Mac packaging and private sign-in/first response remain separate implementation checks in TEST-PLAN.md; no new VM or host Chiso/sessiond mutation occurred.

Static source checks before artifact-only publication: `go build ./...` passed. `npm run check:fast` passed with zero errors (existing lint warnings) in a disposable source copy using a snapshot of the current dependencies plus the two missing exact pinned packages, verified against lockfile integrity. The working checkout’s source and dependencies were unchanged. A full clean `npm ci` attempt hit a feed-proxy Vite tarball 404; direct npm retry hit ENOTCONN. Recovery used the existing dependency snapshot, mirrored pinned popover package and content-addressed cached pinned sonner package. This is a completed type/lint check, not a claim that clean dependency installation was verified.
