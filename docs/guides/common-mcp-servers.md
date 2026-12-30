# Common MCP servers

Configure user MCP servers once in `$XDG_CONFIG_HOME/chiso/mcp.json` (normally
`~/.config/chiso/mcp.json`) on the machine running Chiso. This is Chiso's
**instance** config directory, including when a development instance uses its own
XDG directories. Create the directory and keep the file private (`chmod 600`).

```json
{
  "mcpServers": {
    "agency": {
      "type": "stdio",
      "command": "agency",
      "args": ["mcp", "gateway"],
      "env": { "EXAMPLE_SETTING": "value" },
      "enabled": true
    },
    "my_service": {
      "type": "http",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer replace-me" },
      "enabled": false
    }
  }
}
```

`stdio` requires a command, with optional string arguments and string environment
values. `http` means Streamable HTTP and requires an HTTP(S) URL, with optional
string headers. URL credentials and fragments are rejected; use headers for
authentication. Values are literal: there is no shell evaluation, environment
substitution, or `~` expansion. Use an executable on `PATH` or an absolute path.
The server runs in the chat's working directory. Only configure servers you trust
with that user's files and permissions; this feature is not an OS sandbox.

Names start with a letter and contain up to 64 letters, digits, underscores or
hyphens. `chiso`, `github`, `remote`, `microsoft_personal` and `muxterm_session`
are reserved, regardless of case. Missing `enabled` means enabled. Set it to
`false` to disable an entry, or remove the entry to delete it. Invalid entries
are skipped independently. A malformed file disables common user servers while
leaving Chiso's built-in connectors available. Diagnostics omit configured
commands, URLs, headers and credentials. Only regular files up to 1 MiB are read.

Save the file and open a new chat. No service restart is needed. Existing
connections keep their current processes; reopening a chat after its runtime
is recreated also reads the current configuration. Catalog and memory-only
sessions do not start user servers.

The common configuration is injected into Antigravity, Codex, Claude Code,
OpenCode, Copilot, DeepSeek and Pi. Amplifier Unified receives the common servers
in Chiso's per-chat bundle overlay when same-host session tools are enabled.
The supported ACP attachment path also exposes them through Chiso's existing
loopback HTTP bridge. The connected Unified service must support session tools.

Every common entry uses a Chiso-owned stdio facade, including HTTP entries.
The facade removes all `CHISO_*` and `MUXTERM_*` environment variables before
starting user code, and rejects explicit overrides of those names. Other environment
values follow the harness's normal inheritance rules; entry variables override
inherited values. Credentials
are read from the config file rather than placed in process arguments. HTTP
requests carry the configured headers. A missing executable, failed HTTP
connection or failed initialization produces an empty tool list for that server
instead of preventing chat startup. Initial connection and discovery requests
have an eight-second timeout. Fix the configuration and open a new chat to retry.

Harness-native MCP settings continue to work. **Move a shared entry out of the
harness's native config before adding it here.** Native merge and startup rules
differ: a common definition may replace the same native name, or a harness may
start its native server as well. Chiso does not edit those files or deduplicate
different names pointing to the same command or URL. Disabling a common entry
does not disable an independent native entry.
