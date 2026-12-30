# Installation, updates, and local development

## Install

### macOS — Homebrew
```bash
brew install kenotron-ms/tap/chiso
chiso
```

The existing Homebrew formula name remains for upgrades. It installs the canonical
`chiso` command and an upgrade alias for older installations. Linux and source installs provide
the same two commands.

Remote browser login uses the password of the macOS account running Chiso,
verified through OpenDirectory. It also works when Chiso runs as a background
service, without a Touch ID or desktop prompt. When serving through an HTTPS
proxy, set `[server].public_origin` to the public URL and
`[server].behind_reverse_proxy = true`; remote login then stays required even
when the proxy connects over loopback.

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

Inbox and latest-version discovery prefer your signed-in GitHub CLI:
run `gh auth login --hostname github.com` (or connect GitHub in Connections).
Checks use `gh api` when available. If gh is missing, signed out or its credentials
are rejected, public discovery falls back anonymously at most once per hour.
Manual refreshes, concurrent windows and restarts cannot shorten that interval.
Private repository access and label changes still require sign-in. An enabled
Connections account takes precedence over inherited environment credentials;
without it version checks also accept `GH_TOKEN` or `GITHUB_TOKEN`.

Public downloads need no login. Choose a tag on
[Releases](https://github.com/kenotron-ms/chiso/releases), then run:

```bash
bash install.sh --version v0.60.32
# With the piped installer: bash -s -- --version v0.60.32
```

The in-app release check shares a per-user cache, conditional ETags and a rate
budget with Inbox and native Mac discovery. Automatic reads are fresh for 15
minutes; manual checks coalesce for one minute and cannot bypass failure or rate
backoff. Anonymous reads and failed anonymous attempts are cached for one hour,
including installer lookup. Failed lookups retain explicitly last-known data. Tokens stay
in memory and never enter the browser, cache, logs or public asset requests.
Development/`--no-auth` status checks and CI skip release checks. Set
`CHISO_DISABLE_UPDATE_CHECK=1` for other short-lived host instances. See the
[call-site audit and future public static-feed design](../design/github-discovery.md)
for the proposed no-login discovery path; no feed hosting is deployed yet.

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

For restricted networks, see [internal package mirrors and proxies](package-mirrors.md).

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

npm package version checks use `npm --global view <package> version --json`,
inheriting the server process's environment. Like `npm install -g`, these
checks use npm's user and global configuration, including scoped registries,
authentication, certificates and proxies. Project `.npmrc` files do not apply
to global installs or their update checks. To override the registry,
configure npm for the account running the server (or set `npm_config_registry`
in that process's environment). No separate public-registry fallback is used.

To disable agent registry checks, add this to Chiso's `config.toml` before
starting the server:

```toml
[agent_updates]
disabled = true
```

This also applies when refreshing an agent's status in **Settings → AI**.
Installed CLI versions are still inspected locally. File changes take effect on
the next server start.

Version checks run for the selected agent; opening the agent catalog does not
start a background registry scan. For Claude Code, Copilot, OpenCode, Pi and
DeepSeek, failed npm checks log one generic message per package failure streak,
wait one hour, then double the delay on subsequent failures up to 24 hours.
Refreshing their status respects this delay; a successful check resets it.
Codex validates the update target for its installation on explicit refresh.
npm output and registry credentials are not logged.

Chiso does not query PyPI or uv indexes for agent versions. Python package
installation continues through its package manager and its own index settings.
