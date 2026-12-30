# Chiso

**One workspace for your AI conversations and the tasks you hand off.**

Start a chat with an agent you use, then give separate tasks to other agents as your project grows. Chiso keeps conversations, project files, and task progress together so you can see what’s running and review what’s ready.

[Website](https://chiso.ai/) · [User guide](https://chiso.ai/docs/) · [Set up Chiso](https://chiso.ai/docs/installation.html)

## Why use Chiso?

- **Bring your own agent setup.** Choose a supported harness with its own provider credentials; capabilities vary by runtime. Terminal work needs no AI provider.
- **Return to useful context.** A Go session daemon owns the real PTYs, so browser disconnects and web-server restarts do not end your shells. It restores screen state when you reconnect, including full-screen terminal apps.
- **See the work, not just the chat.** Durable chats, Work criteria, worker dispatch, blockers, and evidence.
- **Take the same workspace with you.** Use the browser or install the PWA on desktop and phone. Connect project machines over SSH through one home Chiso URL when your work spans hosts.

## Get started

**macOS**

```bash
brew install kenotron-ms/tap/chiso
chiso
```

Existing Homebrew installs can upgrade through the previous formula during migration. New installs use `kenotron-ms/tap/chiso`.

**Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/kenotron-ms/chiso/main/install.sh | bash
"$HOME/.local/bin/chiso"
```

The local command opens Chiso in your browser. The Linux installer can also be [downloaded and reviewed before running](docs/guides/installation-and-updates.md#linux); it installs under your home directory without `sudo`.

[Latest CLI downloads](https://github.com/kenotron-ms/chiso/releases/latest): Linux and macOS (amd64/arm64); no Windows binaries.

[App downloads (v0.60.86)](https://github.com/kenotron-ms/chiso/releases/tag/v0.60.86): Apple-silicon Mac app (DMG/ZIP) and ARM64 Android APK.

**Android**

The [Android app](android/README.md) provides an on-device Debian workspace with Node.js, Python, Go, and Git.

AVF on supported phones with one-time development grants; UML on other supported ARM64 devices.

### Choose an agent

Terminal use needs no AI setup. For chats, open **Settings → AI**.

SDK-backed chats require Node.js 22.19+ and npm on the Chiso server.

| Harness | Setup |
| --- | --- |
| Codex | Codex installed; `codex login` |
| Claude Code | Claude Code installed; `claude` to sign in |
| GitHub Copilot, OpenCode | Native harness installation and account/provider setup |
| Antigravity | Install `agy` through Settings; choose Google sign-in or Gemini API key |
| Pi, DeepSeek Harness | SDK integrations with configured provider credentials; chat only, not Work |
| Amplifier | [Unified local service or existing host](sdk-chat/README.md#amplifier-unified-connected-host) |

New Amplifier chats use Unified; existing legacy Amplifier sessions retain their CLI-backed runtime.

[Codex/Unified capabilities](docs/guides/amplifier-unified-parity.md) and [usage reporting](docs/guides/harness-usage.md) depend on the harness and configured route.

### Access and execution

- **Chiso login:** direct loopback access needs no login, except in reverse-proxy mode; remote password login uses the Linux server owner's PAM account.
- **macOS:** local use supported; no macOS password-login backend.
- **Android:** app-private mutual TLS, separate from desktop browser login.
- **SSH Remotes:** project machines with a compatible running Chiso server and noninteractive SSH key access. [Remote setup](docs/guides/remote-projects-and-chats.md).
- **Sandboxes:** saved Resolve execution connections, separate from harness choice and SSH Remotes. [Connection contract](docs/guides/execution-connections-provider-contract.md).

Work uses its selected harness and machine. Resolve runs hosted work, with final verification by the coordinator.

**Forget** removes a saved Sandbox choice without changing existing Work.

See [installation, service mode, and updates](docs/guides/installation-and-updates.md) for deployment options.

## A good first workflow

1. **Start a chat in a project folder.** Choose an agent and ask it to help you plan a small project.
2. **Hand off a task.** Choose a harness with Work support. Request a draft if you want to review before filing; filed Work can dispatch automatically.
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

**Chat in native sessions.** Durable history and resumable harness sessions without a required terminal attachment.

| Harness | Mid-turn steering | Goals |
| --- | --- | --- |
| Codex, GitHub Copilot | Native steering | Native goals; Codex uses its experimental goal API |
| Claude Code | Live SDK input | Native `/goal` |
| Antigravity | Concurrent native correction | Advertised native `/goal` |
| OpenCode | Requires an advertised steering extension | Chiso-managed Work goals |
| Amplifier Unified | Active-generation correction | Chiso-managed Work goals; compatible same-host session tools and bundle required |
| Legacy Amplifier | Native loop-live steering | Native loop-live goals |
| Pi | Native steering | No Work goal lifecycle |
| DeepSeek Harness | Stop before sending another message | No Work goal lifecycle |

[Goal and Work support](docs/guides/work-goal-completion.md) depends on runtime capabilities; OpenCode Work also requires resumable history.

**Keep the project in view.** Projects group chats around a folder; Files offers browsing, search, and previews, with text editing and uploads in local chat contexts.

**Save context beside chat.** Chat-scoped Notes support rich-text editing and autosave where available.

**Build project memory.** Opt-in learning, knowledge sources, and selected Library context for chats; background processing currently requires Codex/OpenAI or Claude/Anthropic.

**Run standing instructions.** [Scheduled jobs](docs/guides/scheduled-jobs-mcp.md) keep versioned instructions and run history, with schedules and Work-event triggers.

**Speak or dictate.** [Voice](docs/guides/voice-providers.md) offers OpenAI-compatible and Gemini Live sessions for supported chats. Gemini Live reads task context; voice task actions use OpenAI GPT-Live. Dictation fills an unsent draft.

**Follow outcomes across the app.** Work tracks criteria, workers, blockers, and evidence; **Watch Work** opts selected items into app-wide floating bubbles.

**Move between machines.** A home Chiso URL can connect to projects and agent sessions on SSH machines while their files, processes, and sign-ins stay there. [Set up remote projects](docs/guides/remote-projects-and-chats.md).

**Connect your other tools.** `chiso mcp` exposes workspace, terminal, file, and other controls to MCP-compatible agents. The macOS app also has a local browser pane that agents can inspect and operate through its native MCP tool. [See agent integration and permission boundaries](docs/guides/agent-integration.md). [Configure common MCP servers across harnesses](docs/guides/common-mcp-servers.md).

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
