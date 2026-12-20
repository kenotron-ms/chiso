# Chiso Software Factory

Chiso's Software Factory turns accumulated project knowledge, multi-harness compute, and authenticated GitHub sync into an outcome-driven delivery loop with minimal, high-leverage human attention.

## Architecture

### 1. Engagement Surface vs. Factory Engine
- **Engagement Surface:** Humans interact through whatever thread they started (a whim chat, a GitHub issue, or casual post-ship feedback). They see results, shipped artifacts, and genuine taste/product trade-offs—not internal Work-tracker choreography.
- **Self-Prescribed Spikes:** When facing technical or product uncertainty, agents run cheap, time-boxed spikes to prove viability before committing.
- **Delivery Contract (`AGENTS.md`):** Each repository defines its own definition of done in `AGENTS.md`. Chiso itself is pre-alpha and outcome-driven: verified changes proceed through PR, merge, and release.

### 2. Three Activation Triggers (Zero Idle Churn)
1. **Immediate Human Engagement:** Chat or GitHub issue/comment.
2. **Standing GitHub Intake Scan (`internal/server/work_inbox.go`, `internal/githubapi/`):**
   - Automatically discovers GitHub repositories for non-managed local projects (`git remote get-url origin`).
   - Polls on a bounded cadence using `ETag` / `If-None-Match` (`304 Not Modified`) with zero LLM tokens when idle.
   - **Strictly authenticated via `gh` CLI:** Anonymous `api.github.com` fallback is disabled to avoid anonymous rate limits.
   - **Agent-triggerable bidirectional sync:** MCP tools `sync_github_work` and `publish_github_work` let agents pull fresh human intent and publish Work items/results on demand.
3. **Proactive Dreaming Heartbeat (`internal/projectmemory/dream.go`, `internal/server/sdk_memory_dream.go`):**
   - Runs automatically on Chiso's Dreaming cadence and auto-promotes validated memory updates.
   - Consumes both KB pages and structured `sdkWorkOutcomeReceipt` telemetry (harnesses used, duration, handoffs, review bounces, blockers, human interventions).
   - Maintains two dedicated factory pages alongside project memory:
     - `learning/factory-taste-and-routing.md` — observed human taste/judgment preferences and harness/machine routing priors.
     - `learning/factory-opportunities.md` — ranked Suggested Opportunities for non-functional architectural improvements and opportunistic product-vision improvements.

### 3. Universal AHP-Aligned Active-Work Session Transfer
- Aligned with the [Agent Host Protocol (AHP) & ACP](https://microsoft.github.io/agent-host-protocol/guide/ahp-and-acp.html) separation: Chiso (the Host) owns the canonical, agent-agnostic session state tree, while each harness adapter hydrates from Chiso's `ahp-handoff/1` canonical envelope (`sdkHandoffEnvelope`).
- `continue_chat_with_harness` supports **all 8 harnesses** (`codex`, `claude`, `opencode`, `amplifier-unified`, `antigravity`, `copilot`, `pi`, `deepseek`), **active Work & Goal owners** at clean turn boundaries, optional handoff `reason` notes, and **connected SSH remotes** (enabling fluid baton-passing between frontier architects and fast/cheap local silicon such as Qwen on Apple Silicon).
