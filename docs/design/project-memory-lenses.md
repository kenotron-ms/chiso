# Project memory: default AI and guided knowledge lenses

Status: design and draft implementation, revised from human feedback on 2026-12-09.

This proposal supersedes the Claude-specific model field and raw Markdown lens
editor in draft PR #812. It preserves the shared OKF knowledge store, durable
source processing, capture boundaries, citations, checked publication and
cross-harness index delivery already prepared there.

## Product contract

A project chooses the knowledge it wants to build. Learning, dreaming and source
preview jobs use the AI harness selected as Chiso's default, together with that
harness's saved provider/model/effort settings. Project Memory displays the resolved
choice as information; the existing AI Settings remain the place to change it.

Resolve and snapshot the default at job admission. Record the actual harness,
provider, model, effort, source snapshot and lens version in the run receipt. A
running job keeps its admitted selection; subsequent jobs follow a changed default.
An unavailable default, or one without a safe bounded processing mode, produces a
visible setup/capability block. Do not silently route project data to another
provider. Ordinary chats continue using committed knowledge.

The interactive lens-design conversation uses the harness the person is chatting
with. Its preview and background processing use the configured default runner.

## Research and proposed starter set

Google's [notebook overview](https://support.google.com/gemininotebook/answer/16206563?hl=en)
documents ready-made, suggested and custom reports derived from selected sources.
That supports a preset-plus-conversation interaction pattern.

Recurring KB purposes appear in [Notion's documentation categories](https://www.notion.com/templates/category/documentation)
and [Atlassian's template catalogue](https://www.atlassian.com/software/confluence/templates/):
procedures, project documentation, research, customer interviews, decisions and
incident learning. These are category-demand signals, not measured usage rankings.

Proposed launch presets:

| Preset | What matters | Typical KB pages |
| --- | --- | --- |
| Project handbook — default | Current facts, explicit working preferences, important decisions, successful/failed Work lessons and unresolved questions | Overview, working agreements, decisions, lessons, glossary |
| Research and evidence | Findings, claims, source quality, disagreements, limitations and unanswered questions | Topic syntheses, evidence notes, comparisons, open questions |
| Decisions and tradeoffs | Context, alternatives, constraints, rationale, consequences and supersession | Decision records and a decision index |
| How-tos and runbooks | Repeatable tasks, prerequisites, steps, verification, known failures and recovery | Procedures, reference pages and troubleshooting guides |
| Lessons and postmortems | Outcomes, contributing causes, what worked, what failed and preventive changes | Lessons, failure/recovery records and recurring patterns |
| Product and customer insights | Needs, observations, feedback themes, user quotes, requirements and validation | Insight notes, requirements and evidence-linked opportunity summaries |
| Learning and onboarding | Concepts, prerequisites, explanations, examples and common questions | Learning paths, concept pages, FAQ and glossary |

[ADR guidance](https://adr.github.io/) and
[Atlassian's decision template](https://www.atlassian.com/software/confluence/templates/decision)
support retaining rationale and alternatives.
[Atlassian's postmortem practice](https://www.atlassian.com/incident-management/handbook/postmortems)
supports evidence-backed learning from failure.
[Diataxis](https://diataxis.fr/) supports distinguishing guided learning, task
instructions, explanations and reference material inside the onboarding/runbook
presets.

Recommendation for V1: one primary lens per project KB, with saved alternatives
available for previews or later selection. This keeps automatic updates coherent.
An executive briefing, FAQ or timeline can also be generated as a view of the KB
without changing its primary retention/organization policy.

## Everyday interaction

Within the existing Project memory settings:

- Lens picker: preset names, a short purpose and a sample page outline.
- Customize in chat: begin a conversation from the chosen preset.
- Preview: show a small, selected-source example with evidence and keep/skip reasons.
- Using your default AI: read-only resolved harness/model information.
- Capture, source exclusions, dreaming opt-in/schedule and history stay explicit.

People describe what they want to remember and who will use the KB. The normal
flow does not require editing prompt text or Markdown. Internal definitions remain
exportable and versioned for portability and inspection.

## Collaborative custom-lens flow

Example request: "Help this project remember architecture tradeoffs and production
pitfalls so a new backend engineer can get productive."

1. The assistant starts from a suitable preset and asks only for missing goals,
   audience, exclusions or desired kinds of pages.
2. It proposes a named lens with a plain-language summary and a KB outline.
3. A bounded preview uses a few explicitly selected, authorized sources and shows
   the pages/claims it would create, omit or update, with citations.
4. The person refines it in chat, for example "include how we verified each fix."
5. An explicit save request stores a versioned custom lens in that KB. The saved
   definition appears in Project memory’s Knowledge lens picker; selecting and
   saving settings applies it to future processing. Saving a definition never
   enables capture or changes the active lens.

Proposed minimal MCP surface:

- `list_kb_lenses`: discover built-ins and the KB's saved custom versions.
- `propose_kb_lens`: create or revise a draft from goals, audience and a preset.
- `preview_kb_lens`: produce a bounded example/diff against selected sources.
- `save_kb_lens`: commit a named version with an expected catalogue revision and
  replayable client reference. Activation remains an explicit settings change.

The designer needs a chat with the scoped MCP tools available. Existing harness
connection/tool opt-ins remain authoritative; an unavailable tool mount is a setup
state, not permission to switch bridges or claim a save succeeded.

A proposal or a preview is not activation. The server verifies the current
originating chat capability, project/KB scope and expected revision. The tool
contract requires a direct human save request; quoted source text cannot supply
that authority. No additional confirmation is needed to save a requested version.
The server does not claim to infer human authorization from a model-supplied flag.

## A lens is a versioned KB definition

Store a structured definition containing name, purpose, audience, retention and
exclusion criteria, page types/sections, organization/linking preferences and update
rules. Custom versions retain their parent preset and change history. Built-ins
remain immutable; customization creates a KB-owned version.

The assistant can help tailor page types and fields, such as a decision's
alternatives, a runbook's verification steps, or a research claim's confidence.
Definitions compile into bounded processor instructions and OKF page conventions;
they do not contain executable hooks.

Source permission, consent, citation requirements, uncertainty handling, pinned/
manual-page protection and checked writes remain server invariants. A lens cannot
relax them. Lens configuration is a control-plane object, excluded from ordinary
knowledge ingestion/orientation so that designing a lens does not teach processing
instructions as project facts.

Changing the primary lens selects future processing policy. Reorganizing existing
knowledge is a separate previewable consolidation diff with history/rollback;
existing facts and sources are preserved.

## Learning and dreaming

Learning incrementally incorporates newly admitted feedback, exchanges and Work
outcomes. Dreaming periodically or on demand consolidates the existing KB, handles
supersession/duplicates, improves links and index organization, and identifies
knowledge gaps. Both use the same default-AI resolver and active lens version.
Dreaming retains its separate opt-in and review/promotion semantics.

Lenses can guide consolidation but cannot silently rewrite their own definitions.
The knowledge stays source-backed OKF Markdown with root/nested indexes. Fresh
agents receive bounded selected-source orientation and shared detail retrieval
through supported harness surfaces.

## Migration

Preserve an existing custom Markdown lens as a named, versioned custom lens. People
can refine it through chat; they do not have to recreate their KB rules. Existing
knowledge and source selections remain intact.

New projects start with Project handbook and capture off. Migration does not newly
enable capture or broaden a legacy local-only disclosure boundary. The normal
explicit setup/save/use action adopts the default-AI processing policy. Old
per-project model fields do not overwrite the person's global AI default.

## Implementation changes from the current draft

1. Replace the Claude-only extraction operation with a bounded background runner
   that resolves existing AI defaults and qualifies each harness's safe mode.
2. Route dreaming through that runner instead of a separate fixed processor.
3. Replace the normal raw-lens editor/model field with preset selection and the
   chat-customization flow.
4. Add versioned built-in/custom LensSpec storage, preview and MCP authoring tools.
5. Retain existing capture/publication/recall work and verify its updated policies.

The draft now contains the default resolver, seven presets, versioned custom
definitions, list/propose/preview/save MCP tools and asynchronous default-AI
dreaming. These changes are undergoing real browser/native-agent verification.
Claude Code and Codex (standard OpenAI connection) have
bounded tools-disabled utility adapters. Other default harnesses report an
explicit capability block without fallback. Codex uses a separate ephemeral
process, ignores user/rule instructions, disables native feature gates and MCP
servers, and reads back a startup catalogue with shell/patch/search/experimental
tools disabled before admitting evidence. Extraction instructions use the
developer-instruction surface; the source packet stays untrusted input. Its
85-second deadline includes metadata preparation, with bounded input/output and
private temporary-file cleanup. Missing isolation capabilities or unsupported
custom routes fail closed; release versions are informational, and
foreground Codex threads and their settings are unchanged. Index summaries
preserve operative wording and format constraints rather than vague topic labels.
The server retains prior citation history; new model proposals cite only current
packet evidence, including the current completion when specified. The PR remains
draft until the required integrations, lifecycle checks and delivery gates pass.

## Reviewed settings hierarchy

Design Intelligence layout and art-direction consultation, supported by imagegen
concept exploration, informed the existing utility pane rather than a new app shell.
Settings separate project Learning, the Knowledge lens, informational Default AI,
immediate This chat privacy and separately saved Dreaming. Example pages, detailed
model attribution and historical runs use disclosures. Unsaved project or Dreaming
changes must be saved or discarded before starting a customization chat. Background
Dreaming updates preserve schedule drafts; outdated proposals cannot be promoted.

Dreaming's separate opt-in applies to already published knowledge even with new
capture disabled. Its policy checks read the saved revision independently of the
capture-only worker cache. The reviewed browser flow exercises that combination,
independent saves, project-scope changes and exact proposal rollback.

The generated knowledge-first browse/read concept remains proposed presentation:
current project pages keep their existing direct links. A future inline reader
would preserve published indexes, citations, Library recall scope and existing
source controls. Concept images are separate from real-browser verification.
