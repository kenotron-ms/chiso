# Conversation, Work and native goal contract

Success means that an agent interprets accepted natural-language intent and uses judgment to choose ordinary execution, optional durable Work tracking, optional native goal continuation, or both. The agent maintains appropriate records and lifecycle changes within that intent. The human supplies outcomes, corrections and genuine decisions rather than administering forms or ledger states. No keyword rule, per-message record creation, mandatory goal, substitute harness or Chiso continuation loop implements this selection.

| Judgment | Result |
| --- | --- |
| Conversation | Continue the bounded request in the same chat; neither record is required. |
| Work | Record durable ownership, progress, handoffs or dependencies without a goal or dispatch. |
| Goal | Use authorized persistent continuation through the actual native capability without requiring Work. |
| Both | Select each deliberately; an optional link records the applied native identity/revision without coupling lifecycle. |

`fromLanguage` takes an arbitrary `judge : String → Choice`. The proofs cover every result that function can choose. They do **not** claim to prove what every human utterance means or that an agent's judgment is always correct. `Authority` summarizes authenticated accepted intent, continuation scope, actual capability and unresolved decisions; it does not require a fresh human lifecycle approval. Admitted coordination operations already passed ownership and scope checks. `scope` abstracts accepted effect boundaries, not a new runtime field or policy engine.

## Checked guarantees

The 30 theorems in [WorkSeparation.lean](WorkSeparation.lean) establish:

- Any finite trace of tracking creation, correction, linkage, completion and recovery observation preserves the native goal, human Stop, accepted input log, native goal continuation counter and dispatch log.
- All four judgment choices are possible. Work-only cannot start a goal; goal-only cannot file Work; ordinary conversation requires neither. Missing accepted intent or native capability cannot activate a goal.
- Tracking cannot dispatch, shadow a scheduled `assigned` lookup or become a worker-recovery target. Metadata correction preserves owner, mode and accepted effect scope.
- Tracking completion cannot complete a goal; independent native goal completion cannot finish tracking Work. Optional links confer no execution authority.
- Human Stop and unresolved decisions block operational resume. Recovery retains native binding and input identity and manufactures no Chiso continuation input. Reusing an existing input reference cannot replay it; a fresh input is admissible independently of goal state or Stop.
- The offline finish audit requires all ten evidence classes at their relevant source revisions: proofs, source correspondence, real native/browser behavior, static checks, CI, screenshots, merge, publication, verified release assets and fixture cleanup. Empty or stale evidence cannot establish completion. This audit is not a runtime admission gate.

Native execution itself remains native-owned. `nativeGoalContinuation` is an observed autonomous native goal transition; metadata/recovery cannot manufacture it. Scheduled Work's existing bound completion and legacy managed adapters are outside this model's native separation theorem, and remain subject to their existing receipt contracts. The prior WorkGoalBond proposal is not imported because mandatory Work/goal coupling is not this contract.

## Source correspondence and observed evidence

This is a checked model, not compiler-verified Go or TypeScript. The correspondence below is a reviewed obligation; it is not assumed as a custom Lean axiom. Runtime observations and the final PR/release receipts close the remaining implementation and delivery obligations.

| Formal boundary | Implemented boundary | Real verification |
| --- | --- | --- |
| `enact` / `fromLanguage` | `conversationWorkInstructions` in `sdk_work_start.go`; MCP `create_work_item` mode default in `tools_work.go`; coordination skill | Plain natural-language requests produced ordinary neither, durable tracking-only, native goal-only and deliberately linked both. The native goal was created by the harness from the accepted request without a goal form/command; a later request added tracking while preserving its identity/revision. A native tool call omitting mode and supplying condition text also completed same-chat tracking without a validator, goal or dispatch. |
| `coordinate` / trace noninterference | Tracking branch in `handleSDKWork` / `applySDKWorkUpdate`; `workGoalMatches` and `linkGoalWorkLocked` exclude tracking | Work created/updated/completed with no goal; a deliberate link and correction preserved a human-paused native goal; linked Work completed independently. |
| `assigned` / `recoveryOwner` | `handleSDKWorkItem` excludes tracking from `assigned`; `workRecoveryChat` returns no worker for tracking; scheduler eligibility/capacity/failure classification exclude it | One scheduled native assignment stayed unambiguous with two owned tracking siblings and completed. An actual interrupted native tool retained its original thread and single accepted input through isolated restart; tracking stayed active without worker-recovery authority fields. |
| No dispatched-worker authority from tracking | `protectedWorkOwnerLocked` and `workParentChatsLocked` exclude tracking | Tracking ownership transferred between two ordinary native chats; the authorized peer message was admitted without creating a goal or dispatch. |
| Independent native goal observation | `syncGoalWorkScopeLocked` and `workGoalResultLocked` exclude tracking; `linkedGoal` is informational | Standalone native goal ran without Work; native pause and identity persisted separately from tracking completion. |
| Stop, recovery and input identities | Existing scoped blocker/goal/input receipt paths; no new input or native loop is introduced by tracking | Scheduled dependency sequencing and real HTTP 503→200 recovery resumed the same native goal after a server probe. Lost acknowledgement reconciled the original input with one acceptance. A human browser answer resolved an agent-recorded decision without another gate. |
| `finished` / evidence revision checks | Coordinator acceptance and PR/release verification, outside product runtime | Required checks and final screenshots are in [PR #897](https://github.com/kenotron-ms/chiso/pull/897). Completion additionally requires its actual merge and a published release with successful required jobs and verified assets. |

An authentic receipt, revision/hash match and behavior coverage must justify each evidence fact. A Boolean in this model cannot establish that GitHub published a release, that browser behavior worked, or that the chosen statement captures the user's meaning. Final acceptance therefore combines the proved contract, this source mapping and concrete current evidence. Relevant unchanged-source results can be reused; unrelated old green checks cannot substitute for changed behavior.

## Reproduce

The package pins `leanprover/lean4:v4.36.0`, imports only its standard library, and has no external Lake dependencies. With Elan installed:

```sh
cd proofs/work-separation
lake build
lake env leanchecker WorkSeparation
python3 check.py
```

`check.py` rechecks the source and audits **every** theorem using `#print axioms`. It rejects warnings, missing audits and any axiom outside `propext`, `Classical.choice` and `Quot.sound`; this excludes placeholders, custom assumptions and native-evaluation axioms. The bundled checker also rechecks the compiled environment. The pinned CI workflow performs the same build, checker and audit. It adds no application unit tests or external review service.

Method: Lean's official [proof-validation guidance](https://lean-lang.org/doc/reference/4.36.0/ValidatingProofs/) distinguishes proof validity from statement meaning and documents environment rechecking; its [axiom reference](https://lean-lang.org/doc/reference/4.36.0/Axioms/) explains the transitive assumption audit. The [official Lean CI action](https://github.com/leanprover/lean-action/tree/ba3fdfe5c4476c925da13bf11a005ddb47e47aee) is pinned by commit.
