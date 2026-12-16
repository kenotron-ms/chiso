# SDK chat sidecar

The chiso binary embeds this sidecar, `package.json`, and the exact npm lockfile.
On first use it extracts them to a versioned cache and runs
`npm ci --ignore-scripts` there. Node.js and npm are required;
dependency installation errors stop chat
creation with a clear error. Go starts the sidecar lazily and supervises it
through a versioned NDJSON Unix socket. It uses the existing Codex, Claude, and
GitHub Copilot login state; no credentials are written. The sidecar accepts `start`, `resume`, `send`, `interrupt`,
`capabilities`, and `close` operations. Unsupported service attribution and
busy Codex input return explicit errors.

Codex uses the user's installed `codex` command through its app-server
protocol. Set `MUXTERM_CODEX_COMMAND` to an absolute path before starting chiso
if the command is outside `PATH`. One app-server serves all Codex chats; each native thread receives its
own working directory and MCP configuration. The app-server's
`item/agentMessage/delta` notifications provide live text for the existing SSE
renderer. Native Codex thread IDs still resume chats.

Claude uses the user's `claude` command through the Agent SDK's
`pathToClaudeCodeExecutable` option. The SDK is a small protocol client; its
optional platform packages are installed alongside the Copilot SDK runtime.
Set `MUXTERM_CLAUDE_COMMAND` to an absolute path before starting chiso if the
Claude command is outside `PATH`. Claude uses a finite streaming-input query
per turn: steering remains available during the turn, then the SDK-owned child
exits and a later turn resumes the same native session ID.

The sidecar path defaults to the extracted copy embedded in the binary.
`MUXTERM_SDK_CHAT_SIDECAR` can point to an explicit copy.

## Terminal MCP tools

Chat connectors expose the existing `get_screen`, `send_input`, and `run_command`
tools. `get_screen` returns the real terminal grid and cursor. `send_input` sends
literal `text` and separate named `keys`; `run_command` waits for shell completion.
Use `list_workspaces`, `switch_workspace`, and `list_panes` to select the intended
workspace and pane. Machine routing and pane validation remain in the shared MCP
handlers; an unknown machine never falls back to local execution. Unified's
session attachment remains local-only.

Some harnesses defer MCP tool schemas. A tool missing from the initial prompt is
not evidence that the server omitted it: search the harness's deferred tool
catalog by its exact name, then inspect MCP `tools/list` if it is still absent.
Reconnect the connector after updating the MCP binary to refresh discovery.
OpenCode and Antigravity close their per-chat ACP process when the chat closes;
reopening resumes the saved native conversation with fresh MCP discovery.

## Progress updates and reasoning

Chiso records user-facing progress updates, tool activity, and answers. Codex
`agentMessage` items with phase `commentary` stream as `commentary.delta`, with
their item IDs and completion boundaries preserved. These updates describe what
the assistant is doing and appear in the work timeline.

Classify progress using protocol item types and phase fields. Do not extract or
classify it using regular expressions, headings, or paragraph positions in model
output. Pass commentary text through unchanged; use CSS for preview layout.

Codex reasoning summaries are disabled independently of reasoning effort. Reasoning
items, raw reasoning deltas, Claude thinking blocks, ACP thought chunks, and
Amplifier thinking blocks are excluded from Chiso's event log and browser
stream. Native harness context remains under the harness's control.

Legacy `thinking.delta` events mixed reasoning and commentary without provenance.
History and reconnect streaming omit those events instead of guessing which
sentences were progress updates. Existing log files are not rewritten.

The native controls are documented in OpenAI's [App Server item and delta
protocol](https://developers.openai.com/codex/app-server#items) and
[`model_reasoning_summary` configuration](https://developers.openai.com/codex/config-reference).

## GitHub Copilot SDK

Copilot chats use `@github/copilot-sdk` and the user's Copilot login state.
Chiso lists the SDK's models and reasoning choices, resumes native sessions,
streams answers and tool activity, and forwards immediate steering requests.
It registers chiso MCP plus enabled GitHub, Microsoft personal, and remote
connectors. The chiso MCP server receives a per-session origin token.
One SDK client owns the Copilot runtime; archiving a chat disconnects only its
native session. A failed runtime marks accepted work uncertain and requires an
explicit new input to recover it.

## Pi and DeepSeek native SDKs

Pi uses `@earendil-works/pi-coding-agent` in the sidecar. Its own session file
is stored under chiso's data home and resumes by that path. Pi loads its
usual model credentials and project instructions. Chiso registers its MCP
connectors through Pi's SDK extension loader with the chat's origin token, and
uses Pi's native streaming, tool events, model and thinking controls, steering,
and cancellation.

The Pi goal bridge loads locked `pi-goal-x` 0.36.4 through the normal resource
loader, alongside user extensions, using the single Pi 1.10.0 SDK runtime.
The extension owns saved goal state, its scheduler, continuation and completion
audit. Chiso reads the versioned host RPC snapshot and retains its native goal
ID and attachment sequence; it does not generate continuation prompts.
Stop invokes the extension's pause control before aborting the current turn.
An existing human hold is reconciled before releasing the attachment boundary.

Qualification is pending: Pi remains ineligible for scheduled Work until a
real authenticated Pi/browser/sessiond run proves tool execution, autonomous
continuation, scoped MCP and revision-bound Work completion. Headless Clear and
setting a new goal while paused are not supported by this package's host API.
Conditions exceeding its 12,000-character snapshot limit or using normalizing
whitespace, carriage returns or `Verification contract:` syntax are refused
before mutation to retain the exact filed condition. Truncated observations of
goals created outside Chiso are refused too; Stop can still pause their native
scheduler without publishing a shortened condition. These limits require
upstream host-API support rather than an
application-owned goal loop.

OpenCode uses the documented `opencode acp` transport. Each chat owns an
ACP process because OpenCode shares MCP servers across sessions in one process's
directory. The process stops when the chat is archived; the saved session ID
resumes in a new process. ACP supplies model choices, streamed text, tool
activity, turn status, cancellation, and continuation.

OpenCode's first web search asks for a provider through an ACP form. Chiso
offers **Use Exa**, **Disable web search**, and **Not now**. Choosing Exa sends
OpenCode's own provider-selection responses; OpenCode remembers the selection.
The form messages and schemas were verified with OpenCode 2.3.2; if OpenCode
changes them, the adapter cancels the unfamiliar form until it is updated.
Exa's [hosted MCP](https://exa.ai/mcp) works without an API key or separate
subscription and is free at [unspecified rate limits](https://exa.ai/blog/best-web-search-mcp-servers).
Search requires network access. A rate limit means retrying later; a provider
or network error is reported by OpenCode's tool. Chiso does not switch to a
paid provider. An explicit `websearch.provider`, `websearch: false`, or
`websearch` permission rule in the user's OpenCode config remains effective.
See [OpenCode's web search guide](https://opencode.ai/docs/websearch/) for
provider settings and permissions.

DeepSeek uses `@deepseek-ai/dsh-sdk-client` and its same-version bundled `dsh`
runtime with the `sdk` profile. Each chat owns a runtime and a launch patch
that mounts chiso's enabled MCP servers with its origin token. Its durable
session ID survives a chiso restart. The SDK confirms prompt admission and
reports durable assistant and tool events. DeepSeek's SDK has no turn cancel
request, so Stop closes that chat's runtime; a later message resumes its
saved session in a new runtime. The runtime uses DeepSeek's configured provider
credentials. A missing key appears as a failed turn rather than an empty reply.
Steering uses the same runtime boundary, then continues the saved session with
the new instruction.

Both native SDK adapters include enabled GitHub, Microsoft personal, and remote
connectors through the same per-chat MCP capability as the other SDK chats.
Image uploads are passed as native image blocks when the attachment store has
identified a supported raster MIME type.

## Antigravity ACP agents

Google chats use the Antigravity `agy` ACP adapter. Existing
Antigravity SDK chats migrate to ACP when resumed; their recorded history is
preserved. Command presence does not prove that a provider is ready.

Settings → AI shows agent installation and management separately from the
new-chat default. Adapters negotiate their protocol and capabilities at runtime.
Harness release numbers are informational and do not block newer releases or
disable their normal update behavior.

In **Settings → AI**, choose **Google sign-in** or **Detected API key**.
The managed installer makes `agy` available in `~/.local/bin` on Linux and
macOS when it finds no existing `agy` command. Keep that directory on your shell
PATH to run `agy --version` or `agy acp --login` from a fresh terminal.

Google sign-in uses the account associated with a Google AI Pro or Ultra
subscription and runs the supported `agy acp --login` flow in a Chiso-managed,
echo-disabled PTY. Settings shows the Google URL and accepts the one-time code
or localhost callback URL in a password-style field, then passes it directly
to the PTY. The code is not placed in chat or terminal scrollback. The `agy`
CLI stores its own credentials; Chiso does not store the OAuth token. After
the CLI exits successfully, Settings checks ACP chat availability before
showing the connection as ready. The API-key option appears when
`GEMINI_API_KEY` is configured in the server environment or
`~/.amplifier/keys.env`. Its value stays hidden from the browser and it uses a
separate billing path.

The client keeps one ACP process per supported harness and saves each native
ACP session ID. Native session initialization is serialized on a shared
connection; established sessions can run concurrently.
On reconnect it uses `session/resume` where advertised, then `session/load`.
Streaming text, tool activity, cancellation, image prompts, and
advertised model and thinking controls flow into the existing chat UI. ACP chats
receive chiso's local MCP server and enabled GitHub, Microsoft personal, and
remote connector servers. The remote server carries authorized Google tools.

ACP v1 has no general live input method for steering an active prompt. When an
agent advertises the ACP steering extension, chiso sends an injected steer.
Unsupported ACP steering is rejected without cancelling or restarting the prompt.
Antigravity uses its verified concurrent native `session/prompt` correction. Image uploads use their
detected MIME type in ACP image blocks when the agent advertises image prompts;
the filename extension does not determine the type. ACP chats currently use chiso's
existing `approval=never` policy: one-shot agent permission options may be
selected, while requests without one are cancelled. The generic ACP path does
not yet implement chiso goals or voice-mode handoff.

Amplifier runs in the supervised Python sidecar. At startup the sidecar installs
`amplifier-module-loop-live` into its selected Amplifier CLI interpreter on every boot
(see `internal/amplifierchat/sidecar/loop-live-requirements.txt`). An installation failure stops boot.
The sidecar resolves the existing Amplifier CLI settings and fails visibly if
no provider/model is configured. Live inputs are never replayed after a crash;
Go marks interrupted turns uncertain.

## Amplifier Unified connected host

`amplifier-unified` is a separate chat choice from the CLI-backed `amplifier`
adapter. It connects to an already-running Unified host through its version-1
HTTP/SSE client contract. Unified owns execution and session history; closing a
Chiso chat detaches its view without stopping Unified work. The adapter sends
text, streams assistant text, resumes its native session, and forwards Stop and
rename. Chiso steers only the Unified generation observed when the correction
was submitted. The command carries the generation ID and interruption revision
so Unified can reject late corrections after completion or Stop. Unified chooses
live provider steering when available and otherwise tries the next model request
within the same turn. A command receipt confirms admission. The native steering
record reports whether the correction reached a model request. After a lost
receipt, Chiso checks native history by input ID before reporting delivery.
Stop requests target the conversation and Chiso checks the native terminal
outcome to distinguish completion from cancellation.

Open Settings → AI → Amplifier Unified and choose **This computer** to install
and connect the local Unified service. Chiso discovers its owner-only token
automatically. Choose **Existing host** to enter its HTTPS origin and control
token; Chiso stores the token in a private file and never returns it to the
browser. Plain HTTP is accepted only for loopback hosts. The chosen Chiso
project path must also exist on a remote Unified host.

Compatible same-host loopback connections enable **Chiso session tools** by
default, including saved connection files that omit `sessionMcp`. Explicit
`false` remains an opt-out, visible under Settings → AI → Amplifier → Connection
settings. Remote hosts default to disabled and cannot opt into loopback tools.

Chiso uses stock Unified's per-conversation configuration API to mount the
`chiso` stdio MCP server. Unified owns that process across connected-client
reconnects. Its environment contains only instance routing and an owner-only
per-chat capability file path; the Unified owner token never reaches the model.
Chiso rotates that file atomically on reopen, and the connector reads it for
each request. Other harnesses keep their existing connector lifecycles.

Setup preserves the resolved conversation plan, other MCP servers and redacted
provider fields. Unified validates and saves the per-conversation override,
restarts only at its own idle boundary, and verifies readback. Runtime-disabled
modules, a disabled `tool-mcp`, an empty/restricted tools plan and custom `chiso`
servers are preserved with an explicit diagnostic. Future conversation bundle
changes require checking setup again on reopen. This uses supported upstream
APIs and requires no Unified source changes.

Setup removes only the known legacy `muxterm` Smart Tools CLI registration
(installed `muxterm mcp`, environment auth, with no custom environment mapping
beyond the runtime-directory locator). Published bundle aliases and customized
servers remain available. Released legacy ephemeral attachments retire only
through the exact native owner's advertised acknowledgement. Migration waits
for active work and never replays accepted input. Saved history and steering
remain available if setup is refused. A lost configuration acknowledgement is
reconciled against its original request receipt before any further mutation.

A Chiso-owned child receives its own capability file and conversation plan.
Verify actual child tool receipts rather than assuming the parent's tools
imply the child's origin or permissions.

Chiso maintains the embedded adapter against Unified's published client
contract. It rejects unsupported protocol versions explicitly.

The current adapter projects text and turn state. Unified approvals, tool and
worker progress, attachments, provider/model controls, and full historical
transcript paging are not yet mapped into Chiso. Use Unified's own client for
those controls. Accepted sends use stable command IDs and are never replayed
automatically after an uncertain transport result.

Human sends use the existing native adapter admission and accepted-event journal.
Browser Send does not persist submitted payloads/receipts or defer requests behind
settings reads or earlier acknowledgements. Reconnect reads native history without
replaying sends. Human steering uses the normal user bubble and original input ID.
Only unsent composer drafts use draft storage. Opening requests retain their native
creation ID in the current component for status inspection, without persisting a
prompt or scheduling another native submission.
