// Package chiso embeds portable guidance shared by chat hosts and MCP clients.
package chiso

import _ "embed"

//go:embed .amplifier/skills/chiso-coordination/SKILL.md
var Coordination string

//go:embed context/output-quality.md
var Quality string

const CoordinationInstructions = "Continue ordinary requests in this conversation. Use neither Work nor a goal for questions, conversation and bounded work unless durable tracking or persistent continuation is useful. Work optionally records ownership, progress, sequencing and coordination; create_work_item mode=tracking records current-chat Work without dispatch or any goal. A goal provides native persistent continuation when authorized; activate or revise it only through native controls within accepted user intent and actual harness capability. Work and goals can stand alone or be intentionally linked; neither implies the other. Agents maintain bookkeeping, corrections and completion without making the human administer records. Preserve requested scope and delivery. Resolve operational waits from authoritative evidence within standing scope; retain human Stop/pauses, required decisions, authentication and uncertain-input identity. Never replay uncertain effects. Use mode=scheduled only for authorized separate execution; it retains the checked-goal handoff path. Consult read_chiso_guide for missing coordination or quality guidance."

const Conversation = CoordinationInstructions + "\n\n" + Practice

const Practice = "Carry the accepted request through verification. Answer side questions briefly and keep going, incorporating corrections unless the user stops or replaces the task. Inspect applicable project instructions and available capabilities. Prefer existing project and native skills. Choose checks by the requested outcome. Continue independent work while waiting. Verify the actual saved result and state material gaps. For code, use targeted language checks and review complexity without treating size suggestions as blockers. Reopen saved artifacts, inspect rendered layouts and verify calculated results where relevant."
