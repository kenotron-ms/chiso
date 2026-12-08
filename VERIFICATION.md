# Reviewed v6 design verification

2026-12-08 UTC · Chromium through playwright-cli · 1280px desktop and 390px narrow. **61 PASS; 0 FAIL; no required design check blocked.** This is verification of the design prototype, not product implementation or private provider auth. Prior v4/v5 observations and screenshots are superseded by this current record.

Visually inspected the simplified eight-agent grid, minimal Install modal, long small-font operation terminal, Installed/Update row and spinner variants, and current six-frame storyboard. Gemini CLI, Add existing, search, filters, legend and bars are absent. The modal has no Account/runtime rows, Setup details, Check/Start controls, terminal-mode tabs or instructional/demo text. Actual official source icons and explicit vendor fallbacks are retained.

Evidence: [grid](images/agent-library.png), [Install modal](images/agent-details.png), [modal state sheet](images/modal-states.png), [installing terminal](images/agent-installing.png), [Installed row](images/agent-installed.png), [Update row](images/agent-update-available.png), [storyboard](images/storyboard.png), [rendered tile states](images/preview-state-sheet.png), [state chart](STATE-CHART.md). The self-contained prototype embeds its assets, simulates all operations, and performs no real installs/logins/updates.

Each row below records an actual browser observation. Motion samples use nine frames ~220ms apart. Installing has nine distinct grayscale values; starting has nine dot opacities. Stable icons stay still; starting/loading replaces the enable switch with a spinner.

| Check | Result | Evidence |
|---|---|---|
| catalog-eight-agents | PASS | Eight supported agents |
| gemini-removed | PASS | Unsupported Gemini CLI absent |
| no-search | PASS | No search |
| no-filters | PASS | No catalog filters |
| no-add-existing | PASS | No Add existing action |
| no-legend | PASS | No visible legend |
| state-absent | PASS | Codex, Not installed. Open details; icon grayscale(1); dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 0, spinners 0, terminal False |
| state-installed | PASS | Codex, Disabled · Sign-in needed. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 1, spinners 0, terminal False |
| state-ready | PASS | Codex, Enabled · Ready. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 1, spinners 0, terminal False |
| state-auth | PASS | Codex, Sign-in needed. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 0, spinners 1, terminal True |
| state-starting | PASS | Codex, Starting. Open details; icon none; dot visible / rgb(27, 157, 87); gray values 1, opacity values 9; switches 0, spinners 1, terminal False |
| dot-top-right-starting | PASS | Circular 15px dot overlapping upper-right icon corner |
| state-running | PASS | Codex, Enabled · Running. Open details; icon none; dot visible / rgb(27, 157, 87); gray values 1, opacity values 1; switches 1, spinners 0, terminal False |
| dot-top-right-running | PASS | Circular 15px dot overlapping upper-right icon corner |
| state-error | PASS | Codex, Could not start agent. Open details; icon none; dot visible / rgb(215, 25, 41); gray values 1, opacity values 1; switches 1, spinners 0, terminal False |
| dot-top-right-error | PASS | Circular 15px dot overlapping upper-right icon corner |
| state-installing | PASS | Codex, Installing. Open details; icon grayscale(1); dot hidden / rgb(27, 157, 87); gray values 9, opacity values 1; switches 0, spinners 1, terminal True |
| state-update | PASS | Codex, Enabled · Ready. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 1, spinners 0, terminal False |
| state-updating | PASS | Codex, Updating. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 0, spinners 1, terminal True |
| state-refreshing | PASS | Codex, Refreshing. Open details; icon none; dot hidden / rgb(27, 157, 87); gray values 1, opacity values 1; switches 0, spinners 1, terminal False |
| absent-install-only | PASS | Install and refresh; no enable switch or terminal |
| install-settles-installed-off | PASS | Install -> terminal/spinner -> Installed + OFF switch |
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

No script errors or interaction network requests occurred. Operations on different harnesses completed independently; closing/reopening retained the pending official setup rather than claiming success. Source, filesystem, provider/network budgets, real PTY integration and Mac packaging remain implementation acceptance checks in TEST-PLAN.md. The historical first-run excerpts establish actual menu/PTY requirements; no private auth completion or first live response is claimed. No new VM run or host Chiso/sessiond mutation occurred.

Static source checks before artifact-only publication: `go build ./...` passed. `npm run check:fast` passed with zero errors (existing lint warnings) in a disposable source copy using a snapshot of the current dependencies plus the two missing exact pinned packages, verified against lockfile integrity. The working checkout’s source and dependencies were unchanged. A full clean `npm ci` attempt hit a feed-proxy Vite tarball 404; direct npm retry hit ENOTCONN. Recovery used the existing dependency snapshot, mirrored pinned popover package and content-addressed cached pinned sonner package. This is a completed type/lint check, not a claim that clean dependency installation was verified.
