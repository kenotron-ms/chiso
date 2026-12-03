# Codex turn usage

Muxterm stores Codex app-server token counters in the chat event journal. A
thread snapshot is cumulative. A turn snapshot accumulates the requests
attributed to its native turn ID. The app-server can replay the previous
snapshot on resume. That snapshot establishes the baseline for the next turn.
A gap between the cumulative change and the last request leaves the turn
partially measured and its price unavailable.

Output includes reasoning tokens. Input includes cache reads and writes.
Codex 0.172.0 defines a decode default of zero for the cache-write field and
serializes the field even at zero. An older sender can omit the field because
it cannot measure cache writes. For models with separate cache-write rates,
an omitted count leaves cost unavailable. Compaction can change the context
window without resetting cumulative use.

The Meta tab shows an API text-token estimate when the app-server identifies
the built-in OpenAI route with API-key authentication and Standard settings.
Codex 0.172.0 omits Standard from the upstream request, so OpenAI can apply a
project-level default. When the OpenAI project used by Codex is confirmed to
default to Standard, set `MUXTERM_CODEX_OPENAI_PROJECT_TIER=standard` in the
Muxterm server environment. An unconfirmed project tier leaves cost unavailable.
The source and price basis are saved with the estimate. Rates verified
December 2, 2026, in USD per million tokens.

| Model | Input | Cached input | Cache write (30 min) | Output |
| --- | ---: | ---: | ---: | ---: |
| GPT-6.2 Sol | 2.00 | 0.10 | 2.50 | 10.00 |
| GPT-5.4 mini | 0.75 | 0.075 | — | 4.50 |

Sol's long-context rates apply per request above 272,000 input tokens. The
default Responses API cache-write lifetime is 30 minutes. Cache-write rates
replace the ordinary input rate for the written tokens. The estimate covers
text-token charges. Provider-side tool fees, credits, and account adjustments
require billing data.

[Sol model pricing](https://developers.openai.com/api/docs/models/gpt-6.2-sol)
· [Mini model pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini)
· [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)

Codex app-server's public token notifications contain no dollar amount. Codex
0.172.0 has an internal telemetry worker with separate API-key and ChatGPT
workspace endpoints. A query for two completed turns using the configured
project key returned HTTP 404 from the API-key turn-cost endpoint. The
organization costs endpoint returned HTTP 403 with missing
`api.usage.read` scope and exposes aggregate cost buckets. The ChatGPT endpoint
requires a signed-in workspace and returns estimated usage, with visibility
subject to workspace permissions. This run used API-key authentication.
Actual subscription spend cannot be attributed to a turn from these counters.

[Codex telemetry worker](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server/src/turn_cost_worker.rs)
· [ChatGPT estimate client](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/backend-client/src/client/chatgpt_turn_cost.rs)
· [Organization costs API](https://developers.openai.com/api/reference/resources/organization/subresources/costs/methods/list)
