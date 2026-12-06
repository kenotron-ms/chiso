# Chiso source rename and compatibility boundary

Baseline: `49658356c0c11ad0ff1fd265ef1f3534de16a114` in `kenotron-ms/chiso`.
The source rename is reproducible with [scripts/rename-chiso.py](../scripts/rename-chiso.py).
It renames the Go module and command, application identifiers, frontend custom
elements/classes/tokens/events, SDK packages, Amplifier module and developer paths.
Generic third-party names such as `tmux`, `http.ServeMux` and `xterm` are unchanged.
`cmd/muxterm` remains a source-directory alias to canonical `cmd/chiso` so existing
native build scripts and developer callers continue compiling during migration.

Active Amplifier bundle references use the declared `chiso` namespace, including
`chiso:chiso-expert` and `chiso:context/chiso-awareness.md`. A fresh strict
Amplifier registry reproduced the previous unregistered-namespace failure;
the corrected bundle resolves its expert metadata and awareness context without
registering the legacy namespace. The source transformation reproduces these
references. Legacy published behavior, agent and context paths remain symlinks
to their canonical files for saved source includes and bundle registrations.
These source-path aliases are distinct from saved application links.
The behavior's MCP launcher resolves `chiso` first and uses `muxterm` only when
the canonical command is absent. Existing CLIs refresh saved behavior sources
before their own binary upgrades, so the legacy include must still launch on a
legacy-only installation. The POSIX shell suppresses lookup output and executes
the selected command once; server or authentication failures never retry another
binary. The declared bundle and MCP server names remain Chiso.

Android's `ChisoWebView`, `ChisoChromeClient` and `ChisoSession` are private
construction details, so their types and source filenames use Chiso. The
transformation replaces only those type tokens and their direct references.
The installed `MuxtermCarAppService` component, `MainActivity`, package identity,
stored preferences and native bridges keep their compatibility names. These
private helper moves add three to the deterministic source move count.

## Reproduce the inventory

Run from the renamed checkout; output stays outside the repository:

```sh
python3 scripts/rename-chiso.py \
  --inventory "$HOME/artifacts/chiso-rename/audit" \
  --compare 49658356c0c11ad0ff1fd265ef1f3534de16a114
```

`inventory.json` enumerates every retained case-insensitive `muxterm` occurrence
and branded `Mux*` / `mux-*` occurrence with path, line, column, full source line,
reason and file hash. `namedPaths` includes binary and symlink names. The `before/`
inventory reads Git blobs at the baseline; symlinks are inventoried as link targets.
`dispositions.json` maps each matching baseline file or path to its resulting path,
before/after occurrence counts and a named PASS, FAIL or BLOCKED disposition.
No source category is silently excluded from the inventory.

To reproduce the edits, copy the script into a disposable clean checkout of the
baseline, then run:

```sh
python3 scripts/rename-chiso.py --apply \
  --baseline 49658356c0c11ad0ff1fd265ef1f3534de16a114
```

The script performs case-aware literal/token replacements and explicit Git moves.
It preserves wire and storage contracts below. Build generated web assets with
`cd web && npm ci && npm run build`; generated bundles are not committed.

## Runtime migration handoff to Work #190

These are deliberate compatibility occurrences, not completed migrations. The
inventory provides every exact reader/writer location. The table explains the
old/new names and the migration or alias each contract requires.

| Contract and source | Retained identity → candidate canonical identity | Reader/writer/caller and required handling |
| --- | --- | --- |
| [Configuration](../internal/config/path.go), [snapshot](../internal/sessiond/snapshot.go), SDK hosts and sidecars | XDG `muxterm/` → `chiso/` | Go, Node and Python read/write config, chats, Work, journals, credentials and native resume pointers. Migrate atomically or keep the shared root; prevent split stores. |
| [Daemon discovery](../internal/sessiond/spawn.go), [Python hook](../modules/hooks-chiso-session/amplifier_module_hooks_chiso_session/state.py) | runtime `muxterm/`, fallback `muxterm-<uid>` → Chiso equivalents | CLI/MCP/helpers and sessiond share sockets, server URL, token and hook ingress. Readers/writers must move together without connecting to another instance. |
| [SDK host](../internal/server/sdk_chat.go), [instance environment](../sdk-chat/instance-xdg.mjs) | `MUXTERM_*` → `CHISO_*` | Existing shells, provider overrides and native launchers supply these variables. Add canonical reads/writes with explicit old-name fallback before removing aliases. Both old/new sandbox path prefixes are recognized now. |
| [Browser app](../web/src/app.ts), chat/utility components, notifications and theme libraries | `muxterm.*`, `muxterm-chat-*`, `muxterm:notifications:*`, notification window identity, `mux-*`, `muxDebug` → Chiso keys | Browser reads/writes drafts, cached transcripts, utility tabs, selected workspace, notification receipts/cursors, palette and appearance. Preserve or migrate each key without overwriting newer values. |
| [Work goals](../internal/server/sdk_chat_goal.go) | serialized mode `muxterm-work` → `chiso-work` | Scheduler, completion, reconciliation and goal ledger all read/write this mode. Existing goals must keep ownership and pause state. |
| [Unified native IDs](../sdk-chat/unified-stream.mjs) | hash salt `muxterm-amplifier-unified-v1:` → retain | The salt derives native session IDs from app IDs. Changing it starts different native conversations. Keep it immutable or store a durable mapping. |
| [References](../internal/mcp/references.go), [markdown routing](../web/src/lib/markdown-view.ts) | `muxterm:` links → accept both schemes | MCP emits references stored in transcripts/Work. Browser readers must accept historical links before writers switch. GitHub `muxterm:work` / `muxterm:claimed` labels also remain compatible. |
| [OAuth IDs](../internal/authserver/clientstore.go), server auth middleware | `muxterm-web`, `muxterm-mcp`, `muxterm_session`, OAuth state cookie names → alias/migrate | Browser, OAuth server and connector bridges share these identities. Existing login sessions and callbacks must remain valid. |
| [Native bridge](../desktop/bridge.go), [browser exports](../desktop/assets/browser.js), [Mac integration](../web/src/lib/mac-app.ts) | `__muxtermDesktop*`, `__muxtermChatPopout`, `__muxtermOpenChatPopout`, `muxterm-folder-chosen`, browser/update events → versioned aliases | Native Go/JS exports these callbacks/events; chat, utility and folder-picker components read them. Keep both sides compatible. In particular, Open in main app must call the native callback rather than browser-navigation fallback. The readiness probe and injected stylesheet accept Chiso and legacy roots; drag selectors consume Chiso DOM names. |
| [Android bridge](../android/app/src/main/java/io/ampbox/muxterm/MainActivity.kt) | `muxtermNative`, `muxterm-native` → versioned aliases | Kotlin exports these currently native-only names. Preserve callers outside the frontend before replacing them; the source wire audit does not invent frontend readers for unused exports. |
| [Terminal observation](../web/src/lib/terminal-registry.ts) | `window.__muxterm` → `window.__chiso` | Verification clients can use either hook; both reference the same object. |
| [Service manager](../internal/service/install.go), [update](../internal/update/apply.go), deploy/remote transport | `muxterm.service`, `muxterm-sessiond.service`, `com.muxterm*`, deployed binaries → coordinated migration | Install, deploy, self-update, remote discovery and native packaging must agree. Verify in a DTU; never execute these paths against the live host. |
| [Amplifier module](../modules/hooks-chiso-session/pyproject.toml), [driver defaults](../internal/config/config.go) | old module source paths, `hooks-muxterm-session`, `muxterm-agent` → Chiso equivalents | Canonical hook package/source names change here and the old hook entry-point key remains an alias. Previously cached source URLs and installed launcher commands need migration aliases. |

## Remaining delivery categories

Historical design documents, plans, verification evidence, copyright attribution
and the operator's exact live-service safety instructions retain their original
names. Current documentation, marketing, CI and release artifacts are owned by
Work #191; native client identities and installation compatibility are owned by
Work #190. Their inventory dispositions are explicitly BLOCKED by the owning
phase, rather than counted as completed application renames. The source PR must
be integrated with those phases before release automation runs.
References to deferred documents retain their actual tracked filenames, including
`docs/muxterm-client-protocol.md`, until the documentation phase moves them.

`visualResiduals` also names the inherited **M monogram** still drawn by
`web/public/icons/icon.svg` and `icon-maskable.svg` as `BLOCKED-app-monogram`.
Changing an accessible label does not change that visible mark. Work #191 must
resolve the Chiso mark and refresh affected generated artwork and final branding
screenshots; native icon packaging remains with Work #190.
