# Installation, updates, and local development

## Install

### macOS — Homebrew
```bash
brew install kenotron-ms/tap/muxterm
chiso
```

The existing Homebrew formula name remains for upgrades. It installs the canonical
`chiso` command and the legacy `muxterm` alias. Linux and source installs provide
the same two commands.

### Linux

```bash
curl -fsSL https://raw.githubusercontent.com/kenotron-ms/chiso/main/install.sh | bash
```

Or review first:
```bash
curl -fsSL https://raw.githubusercontent.com/kenotron-ms/chiso/main/install.sh -o install.sh
less install.sh
bash install.sh
```

**No sudo required.** The binary installs to `~/.local/bin` and PATH is configured automatically.

Terminal and workspace features work without an AI provider. AI setup is optional:

| Conversation | First-time setup |
| --- | --- |
| Amplifier chats | [Install Amplifier](https://github.com/microsoft/amplifier-app-cli#installation), run `amplifier init` to choose a provider and model, then restart chiso. If you choose Ollama, start its server and pull a model first. |
| Codex chats | Install Node.js and npm, install Codex, then run `codex login` in a terminal. |
| Claude Code chats | Install Node.js and npm, install Claude Code, then run `claude` in a terminal to sign in. |

The Anthropic key in chiso's Settings → AI is separate from those logins.

**To run as a background service** (persists across reboots):
```bash
chiso install
# Optionally, to keep running even when logged out:
sudo loginctl enable-linger $USER
```

**To upgrade:**
```bash
curl -fsSL https://raw.githubusercontent.com/kenotron-ms/chiso/main/install.sh | bash
chiso install  # restarts the service with the new binary
```

The in-app release check shares a cache across chiso processes under the
same user (`~/.cache/chiso/github-release.json` on Linux). Automatic checks
use a 24-hour cache when anonymous and a 15-minute cache when the enabled
GitHub connection supplies a token. An explicit check is available in About.
Expired entries are revalidated with GitHub's ETag, and requests pause until
the reported reset when the API rate limit is exhausted. `GITHUB_TOKEN` (or
`GH_TOKEN`) in the server environment also uses an authenticated GitHub budget;
tokens are never written to the cache. GitHub only guarantees that an unchanged
`304` response is free of primary-rate-limit cost when authenticated; an
unauthenticated `304` can still spend the shared IP budget. Development builds,
`--no-auth` servers, `make dev` and `make dev-local` instances, and CI jobs skip
release checks. Set `CHISO_DISABLE_UPDATE_CHECK=1` for other short-lived instances.

### Published platforms

CLI archives support Linux amd64/arm64 and macOS amd64/arm64. The native Mac app supports Apple silicon; Android has a signed APK. Windows binaries are not published. Assets are attached to each [GitHub Release](https://github.com/kenotron-ms/chiso/releases).

Existing installations keep their data directories and installed service family.
Chiso also accepts the previous `MUXTERM_` environment names. See
[upgrade compatibility and recovery](../chiso-runtime-migration.md) before
changing an existing installation.

## Build and run from source

```bash
# Build
make build

# Run locally (opens browser, connects to local sessiond)
./bin/chiso

# Run as a service (remote access, with token auth)
./bin/chiso serve --addr 0.0.0.0:8080

# Install as a system service (survives reboots)
./bin/chiso install

# Push to a remote server
./bin/chiso deploy user@myserver.com
```

## Requirements

- **Go** 1.24.2+ (the module selects toolchain 1.24.4)
- **Node.js** 22+ (required by current chat sidecar dependencies)

## Development

```bash
# Build everything (frontend + Go binary)
make build

# Build frontend only
cd web && npm install && npm run build

# Fast frontend checks (lint + types, no build)
cd web && npm run check:fast

# Run the isolated development stack at http://127.0.0.1:8313
make dev-local
```

Development instances share a separate cache at `~/.cache/chiso-dev`. Set
`CHISO_DEV_CACHE_HOME` to use another disk-backed location. Runtime, data and
configuration directories remain separate for each instance. Keep large SDK
installs and build caches out of RAM-backed temporary directories; fresh
verification runtimes should reuse the development cache.

Before running tests or browser verification on a machine with chiso installed, read [AGENTS.md](../../AGENTS.md). Some service tests operate on real user services. Do not use production ports `8311` or `9090` for verification.

## Agent package update checks

Agent version checks use `npm view <package> version --json`, inheriting the
server process's working directory and environment. npm resolves
`npm_config_registry`, project, user and global `.npmrc` settings, scoped
registries, authentication, certificates and proxies. To override the registry,
configure npm for the account running the server (or set `npm_config_registry`
in that process's environment). No separate public-registry fallback is used.

To disable agent registry checks, add this to Chiso's `config.toml` before
starting the server:

```toml
[agent_updates]
disabled = true
```

This also applies to **Refresh agent scan**. Installed CLI versions are still
inspected locally. File changes take effect on the next server start.

Successful checks run every 15 minutes. A failed package check logs one generic
message per failure streak, waits one hour, then doubles the delay on subsequent
failures up to 24 hours. Refreshing the scan respects this delay. A successful
check resets the delay. npm output and registry credentials are not logged.

Chiso does not query PyPI or uv indexes for agent versions. Python package
installation continues through its package manager and its own index settings.
