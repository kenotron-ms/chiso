# chiso architecture

This is the current system overview. For exact message fields and behavior, read the linked protocol and source files. Dated plans under `docs/plans/` and `docs/designs/` record how features were developed; they are not a second current specification.

## Process and data flow

```text
Browser (Lit, dockview, xterm.js)
    │ HTTP, WebSocket, WebRTC voice
    ▼
Go HTTP server (auth, APIs, browser relay, Mission Control)
    │ local Unix socket or remote sessiond transport
    ▼
sessiond (workspaces, PTYs, VT state, agent sessions)
    │ PTYs and shell processes
    ▼
Shells and terminal programs
```

The browser is a view and input client. The HTTP server authenticates clients, serves the app, relays terminal traffic, and owns server-side conversation services. Sessiond owns terminal and workspace state independently of browser tabs and HTTP server restarts. A pane is a real PTY; sessiond keeps a VT buffer for reconnect replay and sidebar previews. See [`internal/sessiond/`](internal/sessiond/) and [`web/src/lib/terminal-registry.ts`](web/src/lib/terminal-registry.ts).

## State ownership

| State or decision | Owner | Browser role |
| --- | --- | --- |
| Workspace and pane registry, PTYs, terminal screen | sessiond | Render broadcasts and snapshots; send intents and input |
| Pane activity and permission to close a pane or workspace | sessiond | Show risk and confirmation UI; wait for authoritative outcome |
| Agent session lifecycle and fleet records | sessiond, from native harness hooks | Subscribe and present records; attach a terminal when available |
| Mission Control conversation, FIFO, approvals, persisted history | Go COS relay/supervisor and native Amplifier SessionStore | Compose turns, display events, retain drafts |
| Browser layout and focus presentation | Browser, within daemon ownership rules | Render panes and report focus/size when appropriate |

Sessiond assesses pane activity from the current root-process generation, authenticated shell lifecycle, and foreground PTY process group. Browser text, titles, and input timing are not activity authority. Close controls send intents; the daemon decides whether closure proceeds or needs confirmation. See [`internal/sessiond/close.go`](internal/sessiond/close.go) and [`web/src/types.ts`](web/src/types.ts).

## Terminal protocol

The browser uses one WebSocket per tab to the Go server. The server relays the sessiond protocol over a daemon connection. Sessiond frames have a four-byte big-endian length, a one-byte kind, and a payload. Control payloads are JSON; pane data carries a four-byte little-endian pane ID followed by terminal bytes. The exact vocabulary and field shapes live in [`internal/sessiond/protocol.go`](internal/sessiond/protocol.go) and [`web/src/types.ts`](web/src/types.ts). The [client protocol](docs/chiso-client-protocol.md) describes additional client behavior.

On attach, the daemon sends a composition and screen replay before live pane output. The browser's terminal registry settles replay into xterm.js before treating a pane as ready. Sessiond answers terminal cursor-position (`CSI 6n`) and background-color (`OSC 11;?`) queries from its VT buffer; browser parser hooks consume those exact queries to avoid duplicate replies. See [`web/src/lib/terminal-registry.ts`](web/src/lib/terminal-registry.ts).

## Agent sessions and conversations

`chiso claude`, `chiso codex`, and `chiso amplifier` install invocation-scoped native hooks. Those reports enter sessiond's durable fleet. A valid agent session can exist without a workspace or pane; a terminal is an optional attachment. Raw vendor launches are outside guaranteed fleet reporting. The [session-state protocol](docs/session-state-protocol.md) defines the reporting contract.

Chats have individual durable records, transcripts and goal ledgers under the instance's SDK chat data directory. The Go host coordinates the installed harness adapters and Work records; the Node sidecar supports SDK/ACP harnesses, and the Python Amplifier adapter owns its native session connection. Terminal attachments remain optional. See [`internal/server/sdk_chat.go`](internal/server/sdk_chat.go), [`sdk-chat/`](sdk-chat/) and [`internal/amplifierchat/`](internal/amplifierchat/).

Voice Mode attaches a temporary provider session to an existing chat through protected `/api/sdk-chats/{id}/voice/` routes. The SDK event log remains the conversation across reconnects. One-shot dictation fills a draft without sending it. See [`internal/server/sdk_voice.go`](internal/server/sdk_voice.go) and [`internal/voice/`](internal/voice/).

## Development and verification

`make dev-local` runs an isolated development stack on `127.0.0.1:8313`, with its own binary, runtime, data, and chat state. Production ports `8311` and `9090` are off limits for state-changing verification. Deployment, service installation, reverse-proxy, and upgrade paths require a Digital Twin Universe. Follow [AGENTS.md](AGENTS.md) before running the app or any tests.

Static checks are `go build ./...` and `cd web && npm run check:fast`. Browser behavior requires a real browser and real dev-local sessiond; static checks alone do not prove it.
