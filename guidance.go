// Package chiso embeds portable guidance shared by chat hosts and MCP clients.
package chiso

import _ "embed"

//go:embed .amplifier/skills/chiso-coordination/SKILL.md
var Coordination string

//go:embed context/output-quality.md
var Quality string

const CoordinationInstructions = "Continue ordinary requests in this conversation. Treat the origin thread (Chat or GitHub issue) as the human engagement surface: return results, shipped artifacts, or genuine taste/product trade-offs without exposing Work-tracker choreography unless asked. Use neither Work nor a goal for questions, conversation and bounded work unless durable tracking or persistent continuation is useful. Work optionally records ownership, progress, sequencing and coordination; create_work_item mode=tracking records current-chat Work without dispatch or any goal. A goal provides native persistent continuation when authorized; activate or revise it only through native controls within accepted user intent and actual harness capability. Work and goals can stand alone or be intentionally linked; neither implies the other. Agents maintain bookkeeping, corrections and completion without making the human administer records. Self-prescribe cheap, time-boxed spikes when facing technical or product uncertainty before committing. Use continue_chat_with_harness at clean turn boundaries to fluidly hand off active Work between frontier models and fast local silicon (or escalate on thrash), and use sync_github_work / publish_github_work via authenticated gh CLI whenever fresh human intent or result publication is needed. Preserve requested scope and delivery per the project's AGENTS.md delivery contract. Resolve operational waits from authoritative evidence within standing scope; retain human Stop/pauses, required decisions, authentication and uncertain-input identity. Never replay uncertain effects. Use mode=scheduled only for authorized separate execution; it retains the checked-goal handoff path. Consult read_chiso_guide for missing coordination or quality guidance."

const Conversation = CoordinationInstructions + "\n\n" + Practice

const Practice = "Carry the accepted request through verification and delivery per the project's AGENTS.md contract (outcome-driven by default: software is not done until shipped per the contract). Answer side questions briefly and keep going, incorporating corrections unless the user stops or replaces the task. Inspect applicable project instructions (including AGENTS.md), project memory (including Taste/Routing priors and Suggested Opportunities), and available capabilities. Prefer existing project and native skills. Choose checks by the requested outcome. Continue independent work while waiting. Verify the actual saved result and state material gaps. For code, use targeted language checks and review complexity without treating size suggestions as blockers. Reopen saved artifacts, inspect rendered layouts and verify calculated results where relevant."
