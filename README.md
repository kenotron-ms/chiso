# Chiso agent-library design handoff

An App Store-like agent grid with distinct installed/enabled/runtime/error states, official harness setup in a details modal, lightweight local synchronization and lazy per-harness live checks. This is a design package for implementation on another machine. No product code, deployment or automatic dispatch is included.

- [Implementation contract](SPEC.md)
- [Minimal modal state chart](STATE-CHART.md)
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

The current **reviewed v7** visuals simplify the catalog to eight supported agents. There is no Add existing action, search, filter or visible legend, and Gemini CLI is removed. Bottom bars are replaced by a small top-right **green dot for running** or **red dot for a known failure**; starting/connecting fades that dot. Enabled-but-stopped has no dot. Installation still uses grayscale/color, and the minimal details row shows Install when absent or Installed/Update + switch when present. Loading replaces the switch with a spinner; refresh sits at the right. A quiet line beneath shows cached Installed version and Latest version, with only Latest version before installation. The long, small-font terminal appears only during install/update/required auth. There are no account/runtime status rows, extra controls or instructional copy inside the modal.

The v7 mockups retain the selected imagegen window/storyboard treatment and composite exact official icons and browser-rendered UI. Original v3 generation prompts are historical provenance; SPEC.md and reviewed v7 images supersede their catalog controls, Gemini CLI and marker language. Official icon sources and explicit vendor fallbacks remain in ICON-SOURCES.md. The prototype simulates state and official CLI menu interaction; no real install or login is performed.

GitHub serves HTML as source/download. This handoff uses immutable public artifact links and a downloadable commit archive, with no Pages deployment. The prototype has a restrictive content policy (`connect-src 'none'`), embedded icon crops and no external scripts/fonts. It is a design-only simulation and never performs real installations or logins. Preview controls sit outside the product window; no preview/instructional copy belongs in the product modal.
