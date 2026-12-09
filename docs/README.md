# Documentation map

Start with the current guides:

| Document | Purpose |
| --- | --- |
| [README](../README.md) | Install, quick start, and user-facing features |
| [Vision](../VISION.md) | Product direction and promises |
| [Architecture](../ARCHITECTURE.md) | Current components and authority boundaries |
| [Interface design](../DESIGN.md) | Current surfaces, theme, and interaction rules |
| [AGENTS.md](../AGENTS.md) | Repository safety and verification rules |
| [Installation and updates](guides/installation-and-updates.md) | Platform setup, services, updates, and local development |
| [Remote projects](guides/remote-projects-and-chats.md) | Connect project machines and their chats |
| [Agent integration](guides/agent-integration.md) | MCP setup, native session reporting, and lane approvals |
| [Amplifier Unified and Codex coverage](guides/amplifier-unified-parity.md) | Compare chat capabilities, prerequisites, and verification evidence |
| [Automatic goal-to-Work completion](guides/work-goal-completion.md) | Harness completion contracts, verified recovery, and runtime prerequisites |
| [Feedback through MCP](guides/feedback-mcp.md) | File structured GitHub feedback, reconcile retries, and configure Inbox labels |
| [ACA command watches](guides/aca-command-watches.md) | Deterministic command observers, pinned and latest Azure Job executions |
| [Scheduled jobs through MCP](guides/scheduled-jobs-mcp.md) | Job tools, machine routing, and safe retries |

## Contracts and decisions

- [Sessiond wire protocol](../internal/sessiond/protocol.go) and [browser types](../web/src/types.ts) are the current message vocabulary. [Client protocol](chiso-client-protocol.md) documents client-specific behavior.
- [Session-state protocol](session-state-protocol.md) describes agent hook reporting.
- [Decisions](decisions/) record durable choices, including Operator and voice ownership.
- [Designs](designs/) are dated feature designs. Check their status and current code before following an implementation proposal.

## History and research

[`plans/`](plans/) contains implementation plans and earlier architecture proposals. These are historical records and may contain commands or assumptions that are unsafe on a machine with a live chiso. [`research/`](research/) contains investigations. [`verification/`](verification/) preserves existing release and feature evidence. Do not treat these directories as current setup instructions.

The active [browser verification skill](../.amplifier/skills/chiso-verify/SKILL.md) uses `make dev-local` on port `8313`, following [AGENTS.md](../AGENTS.md). Production ports `8311` and `9090` are not test targets.
