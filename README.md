# Chiso

**One workspace for your AI conversations and the tasks you hand off.**

Start a chat with an agent you use, then give separate tasks to other agents as your project grows. Chiso keeps conversations, project files, and task progress together so you can see what’s running and review what’s ready.

[Website](https://chiso.ai/) · [User guide](https://chiso.ai/docs/) · [Set up Chiso](https://chiso.ai/docs/installation.html)

<p align="center">
  <img src="docs/marketing/work-digest.png" alt="Chiso's Work summary showing tasks in progress and items ready for review" width="800">
</p>

## Why use Chiso?

- **Bring your own agent setup.** Choose a supported harness with its own provider credentials; capabilities vary by runtime. Terminal work needs no AI provider.
- **Return to useful context.** A Go session daemon owns the real PTYs, so browser disconnects and web-server restarts do not end your shells. It restores screen state when you reconnect, including full-screen terminal apps.
- **See the work, not just the chat.** Durable chats, Work criteria, worker dispatch, blockers, and evidence.
- **Take the same workspace with you.** Use the browser or install the PWA on desktop and phone. Connect project machines over SSH through one home Chiso URL when your work spans hosts.

## Get started

**macOS**

```bash
brew install kenotron-ms/tap/muxterm
chiso
```

The Homebrew formula keeps its existing name for upgrades; `muxterm` remains a compatibility alias.

**Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/kenotron-ms/chiso/main/install.sh | bash
"$HOME/.local/bin/chiso"
```

The local command opens Chiso in your browser. The Linux installer can also be [downloaded and reviewed before running](docs/guides/installation-and-updates.md#linux); it installs under your home directory without `sudo`.

[Latest CLI downloads](https://github.com/kenotron-ms/chiso/releases/latest): Linux and macOS (amd64/arm64); no Windows binaries.

[App downloads (v0.60.85)](https://github.com/kenotron-ms/chiso/releases/tag/v0.60.85): Apple-silicon Mac app (DMG/ZIP) and ARM64 Android APK.

**Android**

The [Android app](android/README.md) provides an on-device Debian workspace with Node.js, Python, Go, and Git.

AVF on supported phones with one-time development grants; UML on other supported ARM64 devices.

### Choose an agent

Terminal use needs no AI setup. For chats, open **Settings → AI**.

SDK-backed chats need Node.js and npm on the Chiso server; Node.js 22 LTS recommended.

| Harness | Setup |
| --- | --- |
| Codex | Codex installed; `codex login` |
| Claude Code | Claude Code installed; `claude` to sign in |
| GitHub Copilot, Antigravity, OpenCode | Native harness installation and account/provider setup |
| Pi, DeepSeek Harness | SDK integrations with configured provider credentials; chat only, not Work |
| Amplifier | [Unified local service or existing host](sdk-chat/README.md#amplifier-unified-connected-host); not the legacy `amplifier init` path |

[Chat capabilities](docs/guides/amplifier-unified-parity.md) and [usage reporting](docs/guides/harness-usage.md) depend on the harness and configured route.

### Access and execution

- **Chiso login:** direct loopback access needs no login, except in reverse-proxy mode; remote password login uses the Linux server owner's PAM account.
- **macOS:** local use supported; no macOS password-login backend.
- **Android:** app-private mutual TLS, separate from desktop browser login.
- **SSH Remotes:** project machines with a compatible running Chiso server and noninteractive SSH key access. [Remote setup](docs/guides/remote-projects-and-chats.md).
- **Sandboxes:** saved Resolve execution connections, separate from harness choice and SSH Remotes. [Connection contract](docs/guides/execution-connections-provider-contract.md).

Native Work execution is the default, not a universal isolation guarantee; hosted Resolve results still require coordinator acceptance.

**Forget** removes a saved Sandbox choice without changing existing Work.

See [installation, service mode, and updates](docs/guides/installation-and-updates.md) for deployment options.

## A good first workflow

1. **Start a chat in a project folder.** Choose an agent and ask it to help you plan a small project.
2. **Hand off a task.** Request a draft Work item for review before filing; filed Work can queue automatically.
3. **Check the result.** Use Work to see who’s working on what and which tasks need your review. Open the worker’s chat or browse the project files to see the details.

| When you want to… | Use |
| --- | --- |
| Run commands or a full-screen terminal app | **Terminal** — persistent real PTYs and flexible panes |
| Work with your coding agent | **Chats** — native harness sessions and their history |
| Delegate and follow an outcome | **Work** — durable criteria, dispatch, progress, and evidence |
| Inspect the project alongside a session | **Files** — browse, search, and preview without leaving the workspace |
| Repeat standing instructions | **Scheduled jobs** — versioned instructions and run history |

## What you can do

**Keep terminals alive.** Named workspaces and resizable splits are backed by a standalone session daemon. Reconnection replays a cell-grid screen snapshot instead of relying on a raw byte stream, so tools such as vim and htop return at the current window size. The browser UI runs on Lit, dockview, and xterm.js.

**Work across harnesses.** Durable chats and history without a required terminal attachment. [Work completion support](docs/guides/work-goal-completion.md) varies by harness.

**Keep the project in view.** The Files pane can browse and preview files beside a terminal or chat.

**Move between machines.** A home Chiso URL can connect to projects and agent sessions on SSH machines while their files, processes, and sign-ins stay there. [Set up remote projects](docs/guides/remote-projects-and-chats.md).

**Connect your other tools.** `chiso mcp` exposes workspace, terminal, file, and other controls to MCP-compatible agents. The macOS app also has a local browser pane that agents can inspect and operate through its native MCP tool. [See agent integration and permission boundaries](docs/guides/agent-integration.md).

<details>
<summary>See Terminal and Files side by side</summary>

<img src="docs/verification/single-terminal/file-preview.png" alt="Browser capture of a persistent terminal beside a file preview" width="900">

</details>

## How it works

```text
Browser / PWA / client
       ↕ WebSocket
Chiso Go server — chats, Work, files, and web UI
       ↕ Unix socket
sessiond — real PTYs, screen state, and workspace lifecycle
       ↕
your shells
```

Chiso is self-hosted. The server handles the web UI, authentication, and chat coordination; `sessiond` owns terminal state independently of the browser and HTTP server. Agent harnesses use their own installed tooling and credentials. See [the architecture](ARCHITECTURE.md), [vision](VISION.md), and [documentation map](docs/README.md).

## Build and contribute

From source, `make build` produces the embedded web UI and Go binary. For isolated local development use `make dev-local`; it serves on `127.0.0.1:8313`. See [development setup](docs/guides/installation-and-updates.md#development) and read [AGENTS.md](AGENTS.md) before running verification on a machine with Chiso installed.

[Storybook](https://chiso.ai/storybook/) documents the interface components for contributors.

Chiso is [MIT licensed](LICENSE).
