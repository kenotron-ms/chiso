# Design verification

2026-12-08 UTC · Chromium through playwright-cli · 1280px desktop and 390px narrow viewport. **66 PASS; 0 FAIL; no required design check blocked.** This verifies the static design prototype, not the unimplemented product or private provider authentication.

Selected imagegen hero, revised details modal and six-frame storyboard were visually inspected. All generated logo approximations were replaced with the official assets documented in ICON-SOURCES.md. The final modal visibly contains one inline Installed + OFF/ON switch, independent Account/Chat runtime facts and the compact Auth/Install/Update terminal. See [hero](images/agent-library.png), [modal](images/agent-details.png), [storyboard](images/storyboard.png), [rendered state sheet](images/preview-state-sheet.png) and [running detail](images/preview-running.png).

Each row below is an actual browser observation. State samples were taken at nine frames ~220ms apart; stable states had zero animations, installing yielded nine distinct grayscale values, connecting yielded nine distinct marker opacities, and the unrelated Claude tile had zero animations throughout. The Known error fixture represents an observed runtime failure in the design model; it does not claim a newly tested product error.

| Check | Result | Evidence |
|---|---|---|
| state-absent | PASS | Codex / Not installed; tile filter grayscale(1); marker hidden, rgb(7, 120, 216); animations 0; distinct gray values 1, opacities 1; unrelated animations 0 |
| state-installed | PASS | Codex / Installed · Disabled; tile filter none; marker hidden, rgb(7, 120, 216); animations 0; distinct gray values 1, opacities 1; unrelated animations 0 |
| state-unauth | PASS | Codex / Enabled · Sign-in needed; tile filter none; marker visible, rgb(106, 138, 170); animations 0; distinct gray values 1, opacities 1; unrelated animations 0 |
| state-ready | PASS | Codex / Enabled · Ready · Stopped; tile filter none; marker visible, rgb(106, 138, 170); animations 0; distinct gray values 1, opacities 1; unrelated animations 0 |
| state-connecting | PASS | Codex / Starting…; tile filter none; marker visible, rgb(7, 120, 216); animations 1; distinct gray values 1, opacities 9; unrelated animations 0 |
| state-running | PASS | Codex / Enabled · Running; tile filter none; marker visible, rgb(7, 120, 216); animations 0; distinct gray values 1, opacities 1; unrelated animations 0 |
| state-error | PASS | Codex / Enabled · Runtime failed; tile filter none; marker visible, rgb(215, 25, 41); animations 0; distinct gray values 1, opacities 1; unrelated animations 0 |
| state-installing | PASS | Codex / Installing…; tile filter grayscale(1); marker hidden, rgb(7, 120, 216); animations 1; distinct gray values 9, opacities 1; unrelated animations 0 |
| reduced-toggle-installing | PASS | Explicit progress label remains |
| reduced-os-installing | PASS | OS preference removes motion |
| reduced-toggle-connecting | PASS | Explicit progress label remains |
| reduced-os-connecting | PASS | OS preference removes motion |
| details-0 | PASS | title: Codex; inlineSwitchCount: 1 |
| setup-disclosure-0 | PASS | Codex |
| close-focus-0 | PASS | Codex |
| details-1 | PASS | title: Claude Code; inlineSwitchCount: 1 |
| setup-disclosure-1 | PASS | Claude Code |
| close-focus-1 | PASS | Claude Code |
| details-2 | PASS | title: Antigravity; inlineSwitchCount: 1 |
| setup-disclosure-2 | PASS | Antigravity |
| close-focus-2 | PASS | Antigravity |
| details-3 | PASS | title: Gemini CLI; inlineSwitchCount: 1 |
| setup-disclosure-3 | PASS | Gemini CLI |
| close-focus-3 | PASS | Gemini CLI |
| details-4 | PASS | title: GitHub Copilot; inlineSwitchCount: 1 |
| setup-disclosure-4 | PASS | GitHub Copilot |
| close-focus-4 | PASS | GitHub Copilot |
| details-5 | PASS | title: OpenCode; inlineSwitchCount: 1 |
| setup-disclosure-5 | PASS | OpenCode |
| close-focus-5 | PASS | OpenCode |
| details-6 | PASS | title: Pi; inlineSwitchCount: 1 |
| setup-disclosure-6 | PASS | Pi |
| close-focus-6 | PASS | Pi |
| details-7 | PASS | title: DeepSeek Harness; inlineSwitchCount: 1 |
| setup-disclosure-7 | PASS | DeepSeek Harness |
| close-focus-7 | PASS | DeepSeek Harness |
| details-8 | PASS | title: Amplifier; inlineSwitchCount: 1 |
| setup-disclosure-8 | PASS | Amplifier |
| close-focus-8 | PASS | Amplifier |
| installed-unauth-disabled | PASS | One inline Installed + OFF switch + Disabled; account and runtime separate |
| single-switch-enable | PASS | Enabled preference changes without claiming authentication |
| single-switch-disable | PASS | Installation retained |
| terminal-mode-install | PASS | Compact official install surface retained |
| terminal-mode-update | PASS | Compact official update surface retained |
| terminal-mode-auth | PASS | Compact official auth surface retained |
| terminal-arrow-choice | PASS | Observed official second choice selected |
| terminal-enter-demo | PASS | Explicit demo selection; no auth side effect |
| terminal-arrow-up | PASS | Returns to first official choice |
| modal-focus-trap | PASS | Native dialog contains Tab focus |
| escape-restore | PASS | Escape restores source tile |
| ready-stopped | PASS | Enabled and signed in without running |
| check-selected | PASS | Selected check demo retains known facts |
| start-settles-running | PASS | Starting fades then resolves to steady Running; no extra activation step |
| failure-survives-disable | PASS | Known error remains while intent changes |
| targeted-retry | PASS | Runtime retry preserves installation/auth/enabled preference |
| filter-installed | PASS | Three local installed entries |
| filter-enabled | PASS | Two persisted enabled preferences |
| filter-all | PASS | Nine metadata entries |
| search-match | PASS | Only Claude Code |
| search-empty | PASS | Explicit no-match state |
| reset | PASS | Resets fixtures/filter/search; ready remains stopped |
| narrow-dialog | PASS | 390px viewport: inline switch and compact terminal reachable |
| no-old-activation-controls | PASS | Superseded controls removed from rendered preview |
| no-interaction-network | PASS | None observed |
| no-script-errors | PASS | None observed |
| gallery-images | PASS | Three selected current images load |

The prototype’s first browser pass exposed modal focus restoration/Tab-wrap failures after the grid rerendered. The preview was repaired and the complete final pass above rechecked all 66 interactions. Earlier observations are superseded, not represented as passing evidence.

The browser blocked `file:` navigation in this automation environment, so verification used a static Python loopback file server only. No Chiso/sessiond process was started, stopped or mutated. The final prototype is a self-contained HTML file intended to open locally after download; remote download integrity is checked separately at handoff. Transient local observations and raw audit files are excluded from the published package.

Official private login and a real first response were not performed: the retained audit stopped at the human credential gate. Existing safe first-run excerpts establish menu/PTY requirements, not successful auth. Product local-sync, process/network budgets, revision races, real PTY integration and Mac packaging are future acceptance checks in TEST-PLAN.md, not inferred passes from this design prototype.

Static source checks before artifact-only publication: `go build ./...` passed. `npm run check:fast` passed with zero errors (existing lint warnings) in a disposable source copy using a snapshot of the current dependencies plus the two missing exact pinned packages, verified against lockfile integrity. The working checkout’s source and dependencies were unchanged. A full clean `npm ci` attempt hit a feed-proxy Vite tarball 404; direct npm retry hit ENOTCONN. Recovery used the existing dependency snapshot, mirrored pinned popover package and content-addressed cached pinned sonner package. This is a completed type/lint check, not a claim that clean dependency installation was verified.
