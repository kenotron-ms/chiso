# Shared verification Chromium

Use one headless Chromium process with a **fresh nonpersistent BrowserContext for every case**. Contexts isolate cookies, local/session storage, service workers, permissions and routing; tabs within a case intentionally share its context. Backend workspaces, panes and sessiond still need fresh fixtures. This does not replace native Mac, WKWebView, Android, extensions, headed or persistent-profile verification.

From the worktree whose `web/node_modules` contains the pinned Playwright version:

```bash
export CHISO_BROWSER_DIR="$HOME/.cache/chiso-verification/browser"
export CHISO_BROWSER_ARTIFACTS=/home/ken/artifacts/my-work/browser
node web/scripts/browser/control.mjs start
node web/scripts/browser/control.mjs status
```

The starter detaches with only stdin/stdout/stderr, preventing inherited heavy-build `flock` descriptors. Start it outside a heavy-build critical section anyway. Its owner is the operator who starts it; record that owner in Work. Start never replaces an existing service. Defaults: two active cases, two pages per case, FIFO queue of at most 32 waiting cases, five-minute admission timeout, 30-second lease expiry, 60-second no-owner browser recycle. A later case launches a fresh browser generation. `CHISO_BROWSER_CONTEXTS`, `CHISO_BROWSER_PAGES`, `CHISO_BROWSER_IDLE_MS` and `CHISO_BROWSER_LEASE_MS` configure those limits **at service start**. Increase concurrency only after measuring the intended workload.

## Agent CLI

The repository's **Playwright 1.64.1 includes `playwright cli`** and supports `browser.remoteEndpoint`. Use this adapter to keep the service and CLI on the same Playwright major/minor, create a named task session, hold admission across commands, and close that session on script exit:

```bash
node web/scripts/browser/run.mjs --owner work-123 -- bash /home/ken/artifacts/my-work/verify.sh
```

Inside `verify.sh`, the adapter supplies `playwright-cli` on PATH:

```bash
set -euo pipefail
playwright-cli open http://127.0.0.1:8313
playwright-cli snapshot
# Inspect real UI, perform the case, capture its affected states.
playwright-cli screenshot
```

For interactive tool use, run the adapter with `-- bash` in an owned command session and send CLI commands to that handle. Exit that shell when finished. Artifacts and the generated private CLI config live in a unique owner directory printed at admission. Use `CHISO_BROWSER_ARTIFACT_DIR` for additional script output. The adapter monitors a 256 MiB task artifact budget (`CHISO_BROWSER_ARTIFACT_MIB` overrides); this is a periodic fail-and-stop guard, not a filesystem quota. Downloads are disabled by default. Keep recordings short and explicitly bound any custom downloads.

The wrapper rejects persistent/headed/channel overrides, attachment, global close/kill and extra isolated-context options. One context per lease is the supported contract. The CLI's `initPage` hook enforces the page budget, including popups, and rejects a second context when a page is initialized. Do not create contexts through `run-code`; acquire another lease for an independent case. These are cooperative same-user tools, **not a security sandbox for hostile clients**. Anyone controlling the same OS account can bypass tooling limits or signal its processes.

Installed-tool audit on vela0: global `@playwright/cli` 0.1.25 uses Playwright `1.66.0-alpha-2026-11-18`, so do not attach it to the 1.64 service. Global `agent-browser` 0.27.0 exposes CDP connection, whose default-context ownership does not meet this contract. It is not migrated by this change. Use the repository adapter for shared headless work; retain a bounded dedicated exception for an incompatible tool. Never attach a human browser/profile to this service.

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

The helper closes the owned context in `finally` and disconnects only its connection. A killed client loses its heartbeat; the service destroys that lease's proxy transport and Playwright reclaims its connection-owned contexts. Browser loss fails every affected client; the tools never replay app mutations or turn a disconnect into a pass. Recovery means a fresh fixture, context and explicit rerun.

`npm --prefix web run capture:storybook-review` uses shared admission by default, with a fresh context per capture. Set `STORYBOOK_URL` and a task-specific absolute `STORYBOOK_REVIEW_DIR` under `/home/ken/artifacts/`. A dedicated exception requires both `CHISO_BROWSER_MODE=dedicated` and `CHISO_BROWSER_DEDICATED_REASON`; the script logs the reason and uses one dedicated root sequentially. Ephemeral single-job GitHub runners declare this exception explicitly. `capture-window-modes.mjs` remains a headed/persistent-profile exception, run one at a time with its owned profile. No implicit dedicated fallback occurs when shared connection/admission fails.

## Ownership, drain and rollback

The descriptor and control token are private files beneath `CHISO_BROWSER_DIR`; listeners bind only loopback with random endpoint/lease paths. Profiles and temporary downloads/videos use its disk-backed `tmp/`, with bounded Chromium disk/media caches. Runtime and artifact paths on tmpfs are rejected. Do not publish the descriptor, configs or endpoint. Keep logs/artifacts outside git.

```bash
node web/scripts/browser/control.mjs status  # active owners, queue, generation, root PID
node web/scripts/browser/control.mjs drain   # reject new/queued cases; let active owners finish
```

After the last owner leaves, the idle timer closes the owned browser and service. Verify `service.json` and `owner.lock` disappear and the recorded service/browser PIDs are absent. Remove that task's runtime directory only after verifying teardown. `SIGTERM` also drains; `SIGINT` is an explicit owner-only emergency stop that fails active leases. Never signal a peer's service or use broad browser/process kills.

After an unclean **service** crash, inspect the recorded PID, command line, process tree and profile path before reclaiming a stale `owner.lock`. Do not delete a lock based only on its age. Stop only identified owned remnants, then remove the stale descriptor/lock and restart. Never retry a potentially accepted app action merely because its acknowledgement was lost; reconcile durable app evidence first.

Rollback: drain, verify teardown, then stop using these adapters. No production config or app release is involved. An intentionally retained service must be explicitly handed to Ken in Work with the exact runtime directory, current PIDs/status and these drain/rollback commands; otherwise tear it down before finishing.

Shared Chromium retains renderer, GPU/utility and per-context memory costs. Compare equivalent workloads using `/proc/*/smaps_rollup` **PSS over the entire owned process tree**, counting browser roots separately from renderer/zygote children. Record cold/warm startup definitions and include the service/controller overhead. Never infer savings from summed RSS or browser-root count alone.
