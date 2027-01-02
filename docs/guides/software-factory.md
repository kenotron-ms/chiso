# Software delivery through native chats

`chiso factory` carries a software request across separate planning, research,
implementation and verification chats. It ships in the Chiso executable and uses
the configured native harness. Each attempt has a stable chat identity. A final
verifier evaluates the clean candidate against every requirement before the run
can complete.

An agent can prepare the contract and start the factory during an ordinary chat.
The person supplies the desired outcome and delivery authority. The agent keeps
the contract, progress and evidence current and returns results to the original
conversation. Questions and small tasks can continue directly in that conversation.

Prepare a worktree and a private JSON contract outside the repository. For example,
a request limited to a local change could use the following contract.

```json
{
  "workspace": "/absolute/path/to/worktree",
  "brief": "Fix the reported browser input regression. Commit the verified change on this branch. Delivery is a local reviewable commit. Keep production untouched.",
  "requirements": [
    "Reproduce the reported input failure against an isolated instance.",
    "Demonstrate typing at all four corners and after resizing in a real browser.",
    "Pass the project checks and commit the change with concrete verification evidence."
  ],
  "harness": "codex",
  "maxAttempts": 16
}
```

The brief carries the accepted scope and delivery contract. For a request that
includes publication, retain the project's required review, merge, release and
artifact checks in the requirements. Existing skills and `AGENTS.md` remain
available to each native chat. The harness uses its normal configured model.

```bash
chiso factory start --spec /absolute/path/contract.json --state /absolute/path/run
chiso factory status --state /absolute/path/run
```

Use `--server http://127.0.0.1:PORT` with a supported isolated development instance.
Otherwise the CLI discovers the current local Chiso runtime and uses its local
authentication token. A saved run pins that endpoint. It never silently moves
to another server after discovery changes.

The controller runs in the invoking process. Keep it in a Chiso terminal while
it works. An interrupted process leaves the saved attempts and native chats
available for inspection. An ordinary transport failure can be observed again
with `run`. Ctrl+C pauses the controller and requires an explicit `resume`.

```bash
chiso factory run --state /absolute/path/run
chiso factory resume --state /absolute/path/run
```

After a planner has recorded an external wait, `resume` asks a fresh planning
attempt to inspect current evidence. The prior wait stays in the history. A
still-missing prerequisite produces another inspectable wait. The pending replan
is durable across controller interruption and does not replay a worker input.

An already dispatched worker may finish while the controller is paused. Stop
that native chat separately when execution itself must stop. A stopped or archived
worker leaves a retained hold. The controller can make one recorded recovery
request in the same failed or uncertain native chat after checking for a human
goal pause. That request requires inspection of prior effects and retains its
own stable input identity. An unconfirmed recovery is preserved for inspection.
A missing admission receipt preserves the reserved identity and
requires reconciliation. Running the controller again never recreates that input.

The state directory contains the contract, chat IDs, prompts and reported evidence.
Keep it private and outside git. The operating system releases the controller lock
after a crash. Only one controller can write a run at a time. Attempt limits include
planning turns and produce an inspectable blocked result when exhausted.
The limit prevents new dispatches. Verification from the final permitted attempt
can still complete the run.

A verifier starts in a fresh chat and checks the commit that was current at dispatch.
It must report a passing observation for every numbered requirement. Changed commits,
dirty source, stale reports, duplicate requirement numbers and missing evidence
prevent completion. A failed requirement goes back to planning so the next action
can repair the candidate or identify missing access.

This first implementation runs attempts sequentially and uses agent reports as
verification records. It does not infer publication from prose or native goal
completion. It does not measure billed model cost, schedule parallel workers,
provide a background daemon, or enforce a hostile-agent filesystem sandbox.
Project policy and actual tool observations remain essential when evaluating results.
