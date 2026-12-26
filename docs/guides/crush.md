# Crush

Crush runs inside Chiso's Go process. It uses its native backend, provider
implementations, tool loop, SQLite sessions and run-completion events. No
JavaScript adapter or separately installed Crush executable is required.

In **Settings → AI**, save an API key under **Providers**, enable **Crush**,
then choose its model. API-key connections stay on this execution host and are
available to compatible harnesses through their normal provider environment.
Subscription sign-ins remain harness-specific. Existing Anthropic helper keys
use the same credential file; keys are never returned by provider settings.

Crush also reads its own trusted configuration, including custom endpoints.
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
