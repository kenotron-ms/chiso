# Amplifier Unified and Codex chat coverage

This matrix describes the Muxterm integration with released Amplifier Unified
0.137.5 and compares the user-facing paths with Codex. The linked pull requests
contain the feature verification and observed limitations.

| Capability | Codex in Muxterm | Amplifier Unified in Muxterm | Evidence |
| --- | --- | --- | --- |
| Start, resume, and switch harnesses | Start or resume a Codex chat, or continue an existing Muxterm chat with Codex | Start or resume Unified and continue an existing Muxterm chat with Unified when the host and bundle are available | [Fresh, resumed, and switched chat receipts](https://github.com/kenotron-ms/muxterm/pull/711) |
| Files and images | Send supported attachments from the composer | Send a selected file or pasted image, including attachment-only turns. Attachments survive reload | [Attachment browser evidence](https://github.com/kenotron-ms/muxterm/pull/709) |
| Mid-turn input and Stop | Steer or stop a running Codex turn | Steer the active turn generation, keep rejected input in the draft, and retain attributed Stop after reload | [Steering, Stop, and retry verification](https://github.com/kenotron-ms/muxterm/pull/710) |
| Questions and approvals | Answer requests from the native Codex runtime | Answer or dismiss native questions and respond to supported approval actions. Requests without supported actions remain visible | [Live question and approval receipts](https://github.com/kenotron-ms/muxterm/pull/705) |
| Observed usage | Usage appears where supported by the runtime | Activity and Chat Meta display reported token usage and cost when available | [Runtime receipt and browser reconciliation](https://github.com/kenotron-ms/muxterm/pull/706) |
| Execution settings | Codex exposes its own model and execution choices | Unified exposes registered bundles and runtime-supported modes. Available choices depend on the selected runtime | [Settings and live bundle change](https://github.com/kenotron-ms/muxterm/pull/707) |
| Scoped Muxterm tools | Muxterm supplies tools under the session's access policy | A compatible bundle and authenticated loopback host can call scoped session tools. An external host must be able to reach the tool endpoint | [Tool, reconnect, and prerequisite verification](https://github.com/kenotron-ms/muxterm/pull/711) |
| Goals and scheduled Work | Codex can run native goals and scheduled Work | Scheduled Work uses the Muxterm goal ledger, which preserves human pause authority across reload and restart | [Scheduled Work and goal authority verification](https://github.com/kenotron-ms/muxterm/pull/708) |

Unified advertises actions through its authenticated catalog. Discovery gives
action schemas. The runtime, connected identity, and selected bundle determine
which actions the session can actually invoke. The [paired Unified host
revision](https://github.com/microsoft/amplifier-unified/tree/b9e30ef8c77620eec26c0b546fbd041e71abf149)
and [web client revision](https://github.com/microsoft/amplifier-client-web/tree/deea1466dfce1664b0fea3377885319bbaf4c5e8)
document the implementation behind the inspected catalog.

## Integrated browser example

A new Amplifier chat received a selected text file and a pasted image on the
same turn. Unified returned “Cedar Lantern 8417” from the file and “Violet
Harbor 3296” from the image. Reloading the same chat retained the reply and
both attachments on desktop and in a 390 × 844 viewport.
[Desktop capture](../verification/amplifier-parity/integrated-desktop.png) ·
[Phone capture](../verification/amplifier-parity/integrated-phone.png)

From the same chat, **Continue with another harness** switched to Codex.
The chat URL stayed the same and Codex used the previous turn to recover the
document phrase. [Harness continuation capture](../verification/amplifier-parity/integrated-switch.png)
