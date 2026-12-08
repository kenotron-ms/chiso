# Chiso agent-library design handoff

An App Store-like agent grid with distinct installed/enabled/runtime/error states, official harness setup in a details modal, lightweight local synchronization and lazy per-harness live checks. This is a design package for implementation on another machine. No product code, deployment or automatic dispatch is included.

- [Implementation contract](SPEC.md)
- [Selected image gallery](index.html) — download the package to open the HTML gallery locally
- [Motion and details preview](prototype.html) — download this single file and open it in Chromium; all icons are embedded, no server, account or credentials required
- [Actual first-run evidence](FIRST-RUN-EVIDENCE.md)
- [Resettable Linux/Chromium plan and small Mac checklist](TEST-PLAN.md)
- [Design verification and limits](VERIFICATION.md)
- [Official icon sources and fallback identity](ICON-SOURCES.md)
- [Imagegen prompts](IMAGEGEN-PROMPTS.jsonl)

![Selected agent-library hero](images/agent-library.png)

![Reviewed details modal](images/agent-details.png)

![Selected flow storyboard](images/storyboard.png)

The selected outputs originated as imagegen v3 jobs `10-agent-library-v3.png`, `11-agent-detail-v3.png` and `12-library-storyboard-v3.png` using the bundled imagegen CLI, `gpt-image-2`, high quality. Prompt metadata is preserved. The first generic wizard images and ungenerated v2 harness prompts are superseded and excluded.

The final reviewed v4 composites retain the selected imagegen hero and storyboard title treatment, replace all invented glyphs with exact official product/author assets, and render the corrected details panel and storyboard states from the design prototype. The single inline Installed + OFF/ON switch uses Disabled/Enabled wording. Account and runtime facts are separate; signed-in/ready/stopped is normal and differs from running. The compact terminal has Auth / Install / Update modes, preserving the real-PTY contract. No duplicate activation row or mandatory post-auth activation step remains. See ICON-SOURCES.md for shared vendor identities and the explicit DeepSeek vendor fallback.

Original v3 prompts are preserved as generation provenance. Their superseded logo/activation instructions are overridden by SPEC.md and the selected reviewed v4 images. These concepts and the prototype are proposals, never authentication evidence or a guarantee of support for every illustrated catalog entry.

GitHub serves HTML as source/download. This handoff uses immutable public artifact links and a downloadable commit archive, with no Pages deployment. The prototype has a restrictive content policy (`connect-src 'none'`), embedded icon crops and no external scripts/fonts. Its buttons are explicitly demonstrations, including selected checks and runtime retry. It never performs real installations or logins.
