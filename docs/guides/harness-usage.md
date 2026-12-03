# Harness usage and cost

Muxterm stores native observations in the chat event journal. Input includes cache reads and writes when the receipt supports that normalization. Output includes reasoning when the receipt supports that normalization. Cache and reasoning values are breakdowns. An absent field means the agent did not establish a value. An explicit zero is an observation.

| Harness | Native usage and scope | Cost and billing |
| --- | --- | --- |
| Codex | App Server 0.172.0 sends last-request and cumulative thread counters. Muxterm derives attributed turn totals with cache and reasoning breakdowns. | Estimates are limited to the supported OpenAI API rates and confirmed billing tier. Subscription and custom endpoint turns carry an availability reason. |
| Claude Code | Claude 2.1.330 emits a turn result with input, output, cache reads, cache writes, and optional thinking details. On resume, model usage includes calls from the earlier process. | The SDK's USD result is a cumulative session snapshot with the native cost basis. It can describe list prices. Account charges depend on the authenticated provider. |
| OpenCode | OpenCode 2.4.1 ACP prompt responses report turn input, output, cache and thought tokens. Its input and output counters exclude cache and thought tokens respectively. | ACP context updates can carry cumulative session cost. The observed route reported USD 0. The prompt response did not report an attributable turn charge. |
| Antigravity | Antigravity ACP 1.5.15 reports turn input with cache broken out, and output that includes thought tokens. Context updates report current context use and capacity. | The observed Google route omitted cost on both native turns. |
| Amplifier Unified | Execution nodes provide per-call model, provider, turn identity and token breakdowns. The projection counts each attributable call ID once, including matching delegated calls. | Unified labels available per-call USD as reported or estimated. A turn total requires every attributed call to have USD. |
| Pi | Pi 1.0.2 SDK exposes per-assistant-message tokens and cache breakdowns, with reasoning inside output. | The SDK's numeric estimate does not establish an authoritative tariff or account charge for a configured route. |
| GitHub Copilot | Copilot SDK 1.x exposes per-call assistant usage with optional token breakdowns and BYOK identity. The GitHub route emitted a browser-run receipt with 27,059 input and 5 output tokens. | The native model multiplier uses Copilot billing units. Account quota readings have a separate scope. |
| DeepSeek Harness | DSH SDK 0.2.0-rc.2 is bundled. The isolated browser selected deepseek-official and the runtime required DEEPSEEK_API_KEY before returning a model response. | An attributable USD receipt remains unverified. |

For local and custom OpenAI-compatible endpoints, provider and model identity come from the configured route or native receipt. An OpenAI-compatible response format provides no evidence that public OpenAI rates apply.

ACP context usage can decrease as context is compacted. Its cost includes descendants when the agent reports them. Muxterm stores the latest observed values as snapshots, so repeated values do not add to turn spend. See the [ACP prompt-turn protocol](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v1/prompt-turn.mdx).
