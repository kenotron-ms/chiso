# Chiso runtime compatibility and recovery

This phase starts from source PR #762 at
`da9db21d4b8a6b94649effdf70cafc0863840dc9` and preserves the subsequent source
history through `51b19761dbcd38ae75a85e09ae55a05ffb4840dd`, including canonical
bundle references, private Android helper names and refreshed behavior startup
that can still find the legacy command. The baseline native
Browser-tab fix from PR #764, `23d1026e042e7dd0a906f289947a78824fab61b8`,
is also preserved through the source rename. This is a reviewable draft for
Work #191; integrated review, merge and publication remain that node's work.
The PR records the actual DTU/native verification receipts and their scope.

## State directory discovery

Chiso discovers existing installations in place. Fresh installations create
physical `chiso` directories for configuration, data, and cache. Fresh runtime directories use `chiso`. Existing runtime directories are
discovered in place for older socket and hook clients.

| Root | Fresh installation directory |
| --- | --- |
| Configuration | `$XDG_CONFIG_HOME/chiso`, otherwise `~/.config/chiso` |
| Data | `$XDG_DATA_HOME/chiso`, otherwise `~/.local/share/chiso` |
| Cache | `chiso` in the platform's `os.UserCacheDir()` |
| Runtime with XDG | `$XDG_RUNTIME_DIR/chiso` |
| Runtime without XDG | `$TMPDIR/chiso-<uid>` |

During a maintenance window, stop the server, session daemon, and any older
writers, then run `chiso migrate-state` with the service account and its XDG
environment. It renames the actual directories within their existing parent
and removes aliases that point to the corresponding sibling directory.
The command checks for a listening session daemon and current data owners
before moving anything. Each rename is atomic, and rerunning the command
completes a partially finished migration. Older releases that only discover
`muxterm` state require moving the directories back while offline before
rolling back.

Explicit XDG roots take precedence over HOME defaults. Preparation requires
absolute roots, validates ownership and refuses dangling aliases and
independent stores. It serializes Chiso processes with an owned, no-follow
lock file in each base. Read-only discovery does not prepare directories.

A server and a sessiond each hold a separate lifetime lock in the shared data
root before opening stores or restoring snapshots. Sessiond also probes the
legacy socket before initializing state; a running owner is refused. The web
server checks the shared registration before replacing a legacy server's token.
Older binaries cannot honor the new lifetime locks: retain one supervisor,
stop the previous web process during executable replacement, and never manually
launch an old process with a different runtime root against the same data.

## Environment and installed services

Go, Node and the Amplifier reporting hook accept `CHISO_<suffix>` before the
matching `MUXTERM_<suffix>`. An explicitly set canonical value, including empty,
suppresses the legacy value. Each setting then applies its usual empty-value
semantics. Per-instance XDG routing, pane identity and generated origin/bridge
credentials write both spellings where an inherited value must be overridden.
Native Mac override readers and Android Gradle `chisoUrl`, `chisoVersion` and
`chisoVersionCode` also accept their previous spellings as fallback.

Clean Linux installs create `chiso.service` and `chiso-sessiond.service`; legacy
installs retain their existing `muxterm` family. Each generated unit declares the
opposite spelling as a systemd alias, so either command addresses one supervisor.
Independent or mixed service families are refused before installation. Clean
launchd installs use `com.chiso.plist` / label `com.chiso`; existing
`com.muxterm.plist` / label `com.muxterm` remain in use. Independent launch agents
are also refused.

The installer verifies the checksum manifest, stages the executable beside its
destination, publishes `chiso` atomically and supplies `muxterm -> chiso` for
existing units and MCP configurations. It prefers `chiso_<os>_<arch>.tar.gz` and
tries exactly one legacy `muxterm_<os>_<arch>.tar.gz` fallback for older releases.
Existing units are restarted rather than reinstalled by an older rollback
binary. A first-install retry with no unit files still invokes installation.
The updater also accepts a legacy-only release and archive executable after
checking its manifest. The release configuration produces both archive spellings and both executable
names; the legacy Homebrew formula name `muxterm` remains an update contract.
Do not remove legacy archives from the first Chiso release: already installed
Muxterm updaters request them before they can learn the new name.

Deployments stage the upload on the remote filesystem, serialize publication,
retain the existing system-service family, and install a separate sessiond unit.
They explicitly set HOME and preserve the old `/.config/muxterm` and
`/.local/share/muxterm` roots when upgrading that historical root-service layout.
`CHISO_SERVICE_SCOPE=system` selects the system manager for subsequent updates.
A direct systemd child uses the configured deployed instance rather than creating
an ephemeral alternate-port instance. Dev and native local launchers clear that
marker. Existing sessiond is left running during a deploy; its update restart
remains subject to the existing restore-capability gate.

SSH discovery and the terminal/chat bridges look up `chiso` first, then
`muxterm` only when the canonical command is absent. An explicit remote binary
path remains pinned. Execution failures are reported directly rather than
silently retrying a different command; protocol streams contain no lookup output.

A system sessiond holds `.system-sessiond-runtime` in its shared data directory
under an exclusive lifetime lock. Read-only CLI, SSH transport and MCP clients
first use their own runtime socket. If absent, a normal Linux login runtime
(`/run/user/<uid>`) or an unset runtime may discover the live system daemon
through that same-data receipt. The receipt must be private, regular and owned
by the current UID; the destination runtime must also be private and owned.
Custom `XDG_RUNTIME_DIR` values never fall back, and a receipt without its live
lock is ignored. This avoids moving system sockets into a login directory that
can disappear at logout. Server/daemon writers retain their own runtime and
lifetime data fences; discovery does not authorize another writer. A historical
root deployment that uses `/.config` / `/.local/share` continues using those
roots. Explicit CLI use against that store requires the same
`XDG_CONFIG_HOME=/.config XDG_DATA_HOME=/.local/share` settings as its units;
no independent root-account store is silently selected or merged.

HTTP requests accept both `X-Chiso-` and `X-Muxterm-` versions of `Agent`,
`Origin`, `Remote-Chat`, `Remote-Origin-Chat`, `Chat-Attachment`,
`Connection-Request` and `Guest-Lease`. Conflicting or repeated values are
rejected before authorization; legacy names are removed before proxy authority
is rewritten. Trusted outgoing MCP/SSH requests emit both names, and memory
metadata exposes both `Memory-Digest` / `Memory-Revision` spellings. These aliases
support an older CLI, sidecar, remote server or already open browser tab.

## Identities intentionally retained

| Exact compatibility identity | Reason |
| --- | --- |
| Browser `muxterm.*`, `muxterm-chat-*`, `muxterm:notifications:*`, `mux-*` storage keys | Preserve drafts, cached history, selections, preferences and notification receipts, including rollback writes. The source inventory lists each occurrence. |
| Goal mode `muxterm-work`, native-ID salt `muxterm-amplifier-unified-v1:` | Keep Work ownership, pause state and native conversation IDs unchanged. |
| Unified MCP attachment name `muxterm_session` | Retains native `mcp_muxterm_session_*` tool identifiers for transcript/resume compatibility. The attachment descriptor, URL and credentials remain transient; its HTTP server advertises Chiso. This is distinct from the cookie spelling below. |
| OAuth clients `muxterm-web`, `muxterm-mcp`; cookies `muxterm_session`, `muxterm_pkce` and existing connector state cookies | Existing sessions and callbacks keep their identities. |
| `muxterm:` references, GitHub `muxterm:work` / `muxterm:claimed` labels | Historical transcripts and external issue ownership remain discoverable. |
| `muxterm-agent`, `hooks-muxterm-session` hook entry-point alias, `modules/hooks-muxterm-session -> hooks-chiso-session` source alias | Existing external driver distribution, cached source subdirectories and hook launchers still resolve. |
| `__muxtermDesktop*`, `muxtermNative`, `muxterm.desktop:`, `muxterm-native`, `muxterm-mac-*`, `muxtermCompanionToken`, `muxtermDesktopVersion`, `window.__muxterm` | Installed native bridge contracts; the terminal observation hook also exposes `window.__chiso`. |
| Android diagnostic tags `muxterm`, `muxterm-notify`, `muxterm-car` | Keep the documented `adb logcat` filter usable across legacy and Chiso upgrades; these are observability names, separate from installed components and private implementation classes. |
| PWA manifest `id=/`, `start_url=/`, `scope=/`; `/sw.js` and scope `/` | Preserve installation and update identity on the existing origin. Browser origin changes cannot transfer site storage or login cookies automatically. |
| Mac bundle ID `io.ampbox.muxterm.desktop`; `Muxterm.app`, `muxterm`, `muxterm-server`, `Muxterm.icns`; release `Muxterm-<version>-macos-arm64.zip` / `.dmg`; `muxterm-desktop` settings/runtime directory | Preserve the installed app, updater archive validation, embedded executable lookup and local settings. Display names and menus say Chiso. Signing identity must remain the existing release identity. |
| Android namespace/application ID `io.ampbox.muxterm`, `.MainActivity`, `.VoiceSessionService`, `.notify.FleetWatchService`, `.car.MuxtermCarAppService`; keystore alias `muxterm-android`; preferences `muxterm_wrapper`, channels `voice`, `lanes_blocked`, `lanes_finished`, `lanes_watch`; actions `io.ampbox.muxterm.VOICE_STOP`, `io.ampbox.muxterm.VOICE_USER_STOP`, `io.ampbox.muxterm.WATCH_STOP`; preference `lane_alerts` and default `https://muxterm.ampbox.io` | Preserve in-place upgrades, app data, permissions, saved hosts, notification preferences and server continuity. Display labels say Chiso. The existing release signing certificate is required. |

The server origin is not automatically switched to `chiso.ai`. Existing saved
origins continue to work. The shared Chiso artwork decision and regenerated
native/PWA icons belong to Work #191; the inherited M monogram is not a completed
visual rename.

## Safe recovery and verification

1. Preserve the shared directory targets and aliases when changing executable
   versions. Never restore a copied pre-upgrade store over later writes.
2. If the migration reports independent roots, stop the installation's writers
   in an isolated rehearsal, preserve both stores, and reconcile the actual
   records explicitly. Do not choose a directory merely by modification time.
3. Keep the installed supervisor family, including its aliases. If installation
   or deployment stops partway through, inspect its named unit files and staged
   upload path, resolve the reported conflict, and retry. No release or merge is
   authorized by this phase. For older system-deployment binaries whose updater
   used the user manager, retry through deployment or the correct system manager.
4. Rehearse legacy upgrade, clean install, configuration/credential lookup,
   chat/Work/goal/attachment continuity, mixed-root refusal, canonical/legacy env
   precedence, concurrent daemon refusal, corrupt-download refusal, rollback,
   post-rollback writes and retry in fresh production-shaped DTUs with a real
   sessiond and browser. Include both user-service install and SSH system deploy.
5. Rehearse signed Mac and Android upgrades from the existing signed apps and a
   same-origin installed-PWA update. An unsigned/debug build cannot prove release
   signing continuity. Capture final screenshots for each available platform.

The draft PR carries concrete results and named PASS, FAIL or BLOCKED records
from the actual deployment, signed-platform and browser rehearsals. Go/web
static checks establish compilation and types; use the DTU/native receipts to
assess installation, state continuity and recovery. The Android fixture keeps
its published signing identity and WebView provider while controlling external
first-boot service updates inside the disposable emulator. It uses the supported
nonblinking-cursor preference for accessibility observation; actual native
keyboard input must still produce exact sessiond output. These local-host
checks do not establish external Google or model-provider connectivity.

### Agent memory on Linux

On a systemd installation with cgroup v2, Chiso runs the shared Node chat runtime, the Python Amplifier chat runtime, and explicitly launched agent panes in sibling scopes under `chiso-agents.slice`. Tool commands and background builds inherit their agent's scope. A plain terminal stays with sessiond. Running `chiso codex`, `chiso claude`, or `chiso amplifier` from that terminal also enters an agent scope. Commands started directly from an ordinary shell follow the shell's cgroup.

The installed slice starts reclaiming memory at 20% of system memory and limits the combined agent workloads to 25%. On a 32 GiB machine those thresholds are 6.4 GiB and 8 GiB. The kernel can kill a process in the slice when it cannot reclaim enough memory. Chats sharing a runtime can be interrupted if the kernel selects that runtime. The web server and session daemon have separate memory accounting. Their units use `OOMPolicy=continue` so a child OOM alone does not trigger a service restart. System-wide memory exhaustion can still affect either daemon.

Use `systemd-cgls --user-unit chiso-agents.slice` to inspect a user installation. To change its budget, use `systemctl --user set-property chiso-agents.slice MemoryHigh=6G MemoryMax=8G` with limits suitable for the machine. For a system installation, omit `--user`. A binary-only upgrade that retains older unit files applies the same default thresholds per new scope. Refreshing the installed units applies the shared budget. Existing processes keep their original cgroups.
