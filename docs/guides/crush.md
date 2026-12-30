# Crush

Crush runs inside Chiso's Go process. It uses its native backend, provider
implementations, tool loop, SQLite sessions and run-completion events. No
JavaScript adapter or separately installed Crush executable is required.

In **Settings → AI**, save an API key under **Providers**, enable **Crush**,
then choose its model. API-key connections stay on this execution host and are
available to compatible harnesses through their normal provider environment.
Subscription sign-ins remain harness-specific. Existing Anthropic helper keys
use the same credential file; keys are never returned by provider settings.

### Named connections

Under **Settings → AI → Providers**, choose **Add connection**. Use a unique
name so you can distinguish the same model on two accounts. The existing
provider key stays in place.

- Choose **API key** for an additional key. Select the provider and optionally
  enter model IDs separated by commas. Leaving this field empty uses the
  bundled provider list.
- Choose **Custom endpoint** for a local server or gateway. Pick OpenAI Responses,
  OpenAI Chat Completions or Anthropic Messages. Enter a base URL and one or
  more model IDs. For example, use `http://localhost:1234/v1` with Chat
  Completions. Localhost refers to the host running the harness. If your
  server requires no key, leave it empty. Chiso supplies a nonsecret
  placeholder to prevent fallback to environment credentials.
- Choose **Subscription** for a separate Crush sign-in with ChatGPT, GitHub
  Copilot, Grok or Charm Hyper. Save the connection and sign in. Pick the
  named model in a new chat or fork. Disconnect before removing an account.

Crush, Pi and OpenCode read named API connections on the execution host.
Configure phone and Termux connections separately. Open a new chat to
refresh a running harness's provider list. Subscription credentials stay
with Crush. Existing projects can still use native provider settings.

### Amplifier Unified

Under **Settings → AI → Amplifier**, choose **Manage Unified providers**.
Chiso asks the connected Unified host for its available connections and
models. Add a connection, refresh models, save the provider default or
remove a connection. These changes use Unified's global scope. Unified
owns its credentials and model discovery. Complete provider-specific
sign-in in Unified. Chiso's default for new chats is a separate selection.

## Native configuration

Crush also reads its own trusted configuration, including custom endpoints.
The Mac app preserves native Crush config and data paths before isolating its
own storage; explicit `CRUSH_GLOBAL_CONFIG` and `CRUSH_GLOBAL_DATA` paths win.
Status identifies the bundled backend revision independently of a CLI install.
Chiso's selected model is provider-qualified. The configured API credentials
are projected into private Crush-owned state and refreshed before a new input;
changing keys does not replay an input or reset native history.

Chiso's enabled MCP connections and per-chat origin identity are attached to
each foreground native session. Background learning uses an isolated native
Crush agent with only the proposal tool. Native persistent goals and live
steering are not advertised; new messages use Crush's native queue.

The integration pins the upstream revision in `native/crush/go.mod`. Upstream
implementation packages are internal; the small facade is Chiso-maintained and
is not an upstream embedding API. Upgrade the pin deliberately and retain
`native/crush/upstream-LICENSE.md` with distributed builds.

Shared provider setup covers single-key providers with fixed endpoints.
Endpoint-specific account configuration remains native Crush configuration.

Cross-harness history import into Crush is not available yet. Ordinary branches
use Chiso’s existing quoted-history flow.
