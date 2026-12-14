# Shared verification Chromium

Use one headless Chromium process with a **fresh nonpersistent BrowserContext for every case**. Contexts isolate cookies, local/session storage, service workers, permissions and routing; tabs within a case intentionally share its context. Backend workspaces, panes and sessiond still need fresh fixtures. This does not replace native Mac, WKWebView, Android, extensions, headed or persistent-profile verification.

From the worktree whose `web/node_modules` contains the pinned Playwright version:

```bash
export CHISO_BROWSER_DIR="$HOME/.cache/chiso-verification/browser"
export CHISO_BROWSER_ARTIFACTS=/home/ken/artifacts/my-work/browser
node web/scripts/browser/control.mjs start
node web/scripts/browser/control.mjs status
```

The starter detaches with only stdin/stdout/stderr, preventing inherited heavy-build `flock` descriptors. Its Node service uses a 128 MiB old heap and 1 MiB semi-space; these are V8 limits, not a total Chromium/RSS cap. Start it outside a heavy-build critical section anyway. Its owner is the operator who starts it; record that owner in Work. Start never replaces an existing service. Defaults: four active cases, two pages per case, FIFO queue of at most 32 waiting cases, five-minute admission timeout, 30-second lease expiry, 60-second no-owner browser recycle. A later case launches a fresh browser generation. `CHISO_BROWSER_CONTEXTS`, `CHISO_BROWSER_PAGES`, `CHISO_BROWSER_IDLE_MS` and `CHISO_BROWSER_LEASE_MS` configure those limits **at service start**. Increase concurrency only after measuring the intended workload.

## Agent CLI

The repository's **Playwright 1.64.1 includes `playwright cli`** and supports `browser.remoteEndpoint`. Use this adapter to keep the service and CLI on the same Playwright major/minor, create a named task session, hold admission across commands, and close that session on script exit:

```bash
node web/scripts/browser/run.mjs --owner work-123 -- bash /home/ken/artifacts/my-work/verify.sh
```

The keeper uses only core HTTP/filesystem modules; it does not load a second Playwright engine. On Node versions with POSIX `execve`, ordinary CLI commands replace their shim process; older versions retain a transient forwarding process. Interactive shell job control is unavailable in the isolated task session. Bash history expansion and saved history are disabled.

Inside `verify.sh`, the adapter supplies `playwright-cli` on PATH:

```bash
set -euo pipefail
playwright-cli open http://127.0.0.1:8313
playwright-cli snapshot
# Inspect real UI, perform the case, capture its affected states.
playwright-cli screenshot
```

For interactive tool use, run the adapter with `-- bash` (startup files are suppressed to preserve the adapter PATH) in an owned command session and send CLI commands to that handle. Exit that shell when finished. Artifacts and the generated private CLI config live in a unique owner directory printed at admission. Use `CHISO_BROWSER_ARTIFACT_DIR` for additional script output. The adapter monitors a 256 MiB task artifact budget and awaits a final size check after task and CLI shutdown (`CHISO_BROWSER_ARTIFACT_MIB` overrides); this is a periodic fail-and-stop guard, not a filesystem quota. Downloads are disabled by default. Keep recordings short and explicitly bound any custom downloads.

The task runs in its own POSIX process group. Lease loss, interruption and budget failure terminate that owned group (TERM, then bounded KILL escalation) and await exit; success also rejects leftover running child commands. The independent browser service is outside that group. Deliberately daemonized custom processes remain the script author's cleanup responsibility; the adapter closes its own named Playwright daemon explicitly.

The wrapper rejects persistent/headed/channel overrides, attachment, global close/kill and extra isolated-context options. One context per lease is the supported contract. The CLI's `initPage` hook enforces the page budget, including popups, and rejects a second context when a page is initialized. Do not create contexts through `run-code`; acquire another lease for an independent case. These are cooperative same-user tools, **not a security sandbox for hostile clients**. Anyone controlling the same OS account can bypass tooling limits or signal its processes.

Installed-tool audit on vela0: global `@playwright/cli` 0.1.25 uses Playwright `1.66.0-alpha-2026-11-18`, so do not attach it to the 1.64 service. Global `agent-browser` 0.27.0 exposes CDP connection, whose default-context ownership does not meet this contract. It is not migrated by this change. Use the repository adapter for shared headless work; retain a bounded dedicated exception for an incompatible tool. Never attach a human browser/profile to this service.

The remaining launcher inventory is explicit: `verify-agent-library-pty.mjs` keeps one dedicated browser in its disposable CI/Docker flow; `verify-codex-update.mjs` keeps one in native CI/DTU installation/update verification; `verify-codex-runtime-identity.mjs` likewise owns one bounded browser per native runtime/lifecycle fixture, with serial host execution under the heavy-build lock and disposable native CI runners; `verify-android-pwa.mjs` attaches to the actual Android emulator through CDP. Those are not migrated to the vela0 pool and must retain their disposable/native boundaries. `verify-runtime-recovery.mjs` receives its caller's page and launches no browser. For agent-browser itself to join this pool, its connector would need fresh-context creation, context selection and scoped detach support, or a matching Playwright-protocol connector; the supported alternative here is the repository CLI.

## Node verification and Storybook

```js
import { withSharedContext } from './web/scripts/browser/client.mjs';

await withSharedContext({ owner: 'work-123', contextOptions: {
  viewport: { width: 1200, height: 800 },
} }, async ({ context, artifactDir, signal }) => {
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:8313');
  // Observe the actual app/sessiond behavior; throw on failure.
  await page.screenshot({ path: `${artifactDir}/final.png` });
});
```

The helper closes the owned context in `finally`, checks final artifacts after context/browser shutdown and disconnects only its connection. `recordVideo` and `recordHar` output is placed under the owned artifact directory so shutdown flushes count toward the budget. A killed client loses its heartbeat; the service destroys that lease's proxy transport and Playwright reclaims its connection-owned contexts. Before accepting success, the service validates the live lease/generation and performs a bounded native `Browser.getVersion` round trip. Explicit CLI `close` validates and ends the case before its intentional disconnect; start a fresh lease for more CLI work. Browser loss fails every affected client; the tools never replay app mutations or turn a disconnect into a pass. Recovery means a fresh fixture, context and explicit rerun.

`npm --prefix web run capture:storybook-review` uses shared admission by default, with a fresh context per capture. Set `STORYBOOK_URL` and a task-specific absolute `STORYBOOK_REVIEW_DIR` under `/home/ken/artifacts/`. Shared mode creates a unique run subdirectory and prints it, preventing concurrent capture jobs from overwriting one another. Aggregate screenshot output has the same default 256 MiB post-write budget; it can overshoot by one image. A dedicated exception requires both `CHISO_BROWSER_MODE=dedicated` and `CHISO_BROWSER_DEDICATED_REASON`; the script logs the reason and uses one dedicated root sequentially. Ephemeral single-job GitHub runners declare this exception explicitly. `capture-window-modes.mjs` remains a headed/persistent-profile exception, run one at a time with a fresh task-owned profile directory. No implicit dedicated fallback occurs when shared connection/admission fails.

## Ownership, drain and rollback

The descriptor and control token are private files beneath `CHISO_BROWSER_DIR`; listeners bind only loopback with random endpoint/lease paths. Profiles and temporary downloads/videos use its disk-backed `tmp/`, with bounded Chromium disk/media caches. Runtime and artifact paths on tmpfs are rejected. Do not publish the descriptor, configs or endpoint. Keep logs/artifacts outside git.

```bash
node web/scripts/browser/control.mjs status  # active owners, queue, generation, root PID
node web/scripts/browser/control.mjs drain   # reject new/queued cases; let active owners finish
```

Idle recycle closes the browser after the last owner leaves; the lightweight service stays ready. After `drain`, the last owner leaving closes both browser and service. Verify `service.json` and `owner.lock` disappear and the recorded service/browser PIDs are absent. Remove that task's runtime directory only after verifying teardown. `SIGTERM` also drains; `SIGINT` is an explicit owner-only emergency stop that fails active leases. Never signal a peer's service or use broad browser/process kills.

After an unclean **service** crash, inspect the recorded PID, command line, process tree and profile path before reclaiming a stale `owner.lock`. Do not delete a lock based only on its age. Stop only identified owned remnants, then remove the stale descriptor/lock and restart. Never retry a potentially accepted app action merely because its acknowledgement was lost; reconcile durable app evidence first.

Rollback: drain, verify teardown, then stop using these adapters. No production config or app release is involved. An intentionally retained service must be explicitly handed to Ken in Work with the exact runtime directory, current PIDs/status and these drain/rollback commands; otherwise tear it down before finishing.

Shared Chromium retains renderer, GPU/utility and per-context memory costs. Compare equivalent workloads using `/proc/*/smaps_rollup` **PSS over the entire owned process tree**, counting browser roots separately from renderer/zygote children. Record cold/warm startup definitions and include the service/controller overhead. Never infer savings from summed RSS or browser-root count alone.

## Measured limits on vela0

Three equivalent rounds per mode used independent Node API clients, each with one real dev-local terminal/workspace and one storage/service-worker page. Sampling summed the entire owned process-tree PSS every approximately 200 ms from client startup through an eight-second live hold, excluding teardown; shared totals include the service and controller. Both modes used Playwright 1.64.1 and its bundled Chromium headless shell revision 1248 (156.0.8078.4), identical headless/cache options and disk-backed profiles. These are observations on a shared machine, not a general performance promise.

| Workflow / cases | Independent median sampled peak PSS | Shared median sampled peak PSS | Independent batch ready | Shared batch ready |
| --- | ---: | ---: | ---: | ---: |
| Node API / 2 | 581.7 MiB | 641.4 MiB | 2.009 s | 1.919 s |
| Node API / 4 | 1080.3 MiB | 1060.9 MiB | 2.473 s | 2.266 s |
| CLI adapter / 4 | 1550.6 MiB | 1565.5 MiB | 4.435 s | 4.735 s |

At four API clients the observed reduction was **19.3 MiB (1.8%)**, with 207 ms lower median readiness time. At two, shared overhead cost **59.7 MiB (10.3%)**. API four-case sampled peak ranges were 1077.5–1092.1 MiB independent and 1047.7–1063.3 MiB shared. The CLI comparison included its actual keeper, shell, CLI daemons and shared service: it cost **14.8 MiB (1.0%) more** and took 300 ms longer. The CLI path provides compatible ownership and cleanup; it is not a RAM-saving recommendation for this workload. Prefer the Node API for the measured parallel RAM benefit.

Each shared series included one cold browser root and two warm reuse rounds, with the service controller already listening; one-time controller bootstrap is outside the readiness window. Four is a conservative default because the API workload showed a modest benefit while limiting the pool to eight pages (about 1.1 GiB measured total). More cases need a new measurement. Browser roots fell from four to one, but eight renderers remained. Process reuse does not eliminate renderer memory or make every workflow cheaper.
