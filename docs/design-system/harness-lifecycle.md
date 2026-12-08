# Harness lifecycle and recovery

Installation, enabled intent, authentication, readiness, runtime activity and
version metadata are separate facts. The server owns them; opening the library
does not launch every harness. A selected detail or explicit action may do work.

```mermaid
stateDiagram-v2
    [*] --> Inspecting
    Inspecting --> Absent: executable confirmed missing
    Inspecting --> Disabled: installed, intent off
    Inspecting --> Checking: installed, intent on
    Inspecting --> Unconfirmed: access or metadata unavailable
    Unconfirmed --> Inspecting: Check again
    Absent --> Installing: Install / choose default
    Installing --> Disabled: plain install confirmed
    Installing --> Enabling: default request, install confirmed
    Installing --> SetupFailed: command failed or cancelled
    Disabled --> Enabling: enable / choose default
    Enabling --> Checking: intent persisted
    Checking --> SignIn: supported official input required
    SignIn --> Checking: actual credential evidence
    Checking --> Ready: selected discovery succeeds
    Checking --> NeedsAttention: startup, provider or model failure
    Ready --> Running: actual use
    Running --> Ready: turn or runtime stops normally
    Ready --> Disabled: disable future use
    Running --> Disabled: disable future use, keep accepted work
    Ready --> Updating: Update / Reinstall, protected work checked
    Updating --> Checking: executable and exit confirmed
    Updating --> SetupFailed: command failed or cancelled
    SetupFailed --> Installing: Retry install
    SetupFailed --> Updating: Retry update / Reinstall
    SetupFailed --> Enabling: Finish setup
    NeedsAttention --> Checking: Check again / Retry models
    NeedsAttention --> Enabling: Finish setup
    NeedsAttention --> Checking: Repair runtime, only when idle
    Installing --> OutcomeUnknown: connection or acknowledgement lost
    Updating --> OutcomeUnknown: connection or acknowledgement lost
    SignIn --> OutcomeUnknown: connection or acknowledgement lost
    OutcomeUnknown --> Checking: observe retained receipt or credential evidence
    OutcomeUnknown --> SignIn: reconnect to same live setup
    OutcomeUnknown --> SetupFailed: authoritative failed outcome
    OutcomeUnknown --> Installing: explicit retry, command proven never dispatched
```

A pending default is an independent retained request. It drives install and
enablement, then commits only after the selected setup settles. Failure retains
the previous default. Closing a modal or losing a response never replays a command.

## Recovery contract

| Observed condition | User-facing next step | Boundary |
| --- | --- | --- |
| Not installed | **Install** | Existing selected installer in a real PTY. |
| Installed, disabled | Enable switch | Preserve accepted work and saved preferences. |
| Sign-in or first-run input needed | **Finish setup** / retained terminal | Supported provider flow; no invented account wizard or inferred auth success. |
| Failed/cancelled install | **Retry install**, **View output** | A fresh operation only after known failure; retain the failed output. |
| Failed update or damaged executable | **Retry update** / **Reinstall**, **View output** | Check protected native/SDK work before changing executable files. |
| Selected runtime/model discovery fails | **Check again**; **Finish setup** when auth is needed | Retry only this harness; keep other agents and explicit model selections. |
| Required runtime component missing or runtime stopped | **Repair runtime** | Reuse guarded idle-runtime restart and verified dependency preparation; no force restart. |
| Model list unavailable or saved model invalid | **Retry models** / choose an available model | Advertised model/effort choices remain authoritative; no substitute model. |
| Saving preferences/default fails | **Try again** / **Check status** | Reconcile uncertain acknowledgements; never show a saved/default state before persistence. |
| Setup connection/acknowledgement uncertain | **Check status**, reconnect/view retained setup | Same operation and daemon generation; never start a second installer to resolve uncertainty. |
| File/config access denied, disk full, malformed config | **Check again** after the external condition is corrected | Preserve known facts; no automatic chmod, config overwrite or service restart. |
| Network/registry unavailable | **Try again** / selected refresh | Version lookup failure does not revoke an installed, usable agent. |
| Protected work blocks repair/update | **Check again** after finishing the active work | Server authority checks again at admission; never interrupt work to make settings appear healthy. |
| App connection unavailable | **Reconnect** | Retain known metadata and pending operations; do not replay mutations. |

Use one compact recovery panel in the selected detail: clear title, one short
explanation and a primary action, with secondary output/repair actions only when
appropriate. Keep actual diagnostics available without making raw errors the
only recovery interface. Healthy and ordinary disabled states need no warning.

Thinking uses the selected model's advertised effort order and count: one meter
segment per provider choice, an empty automatic baseline, no invented levels.

Failed setup output is a bounded memory-only terminal view (64 KiB per current
operation), not an additional credential log. It is available during the server
session; the durable exit outcome remains after restart. Live setup stays owned
by sessiond and reconnects to the same operation and daemon generation. Output
views cannot send input or resize a live pane.

Normal model refreshes keep cached controls in place. Loading feedback does not
add a layout row, and the Thinking slot reserves its space so routine form
updates do not resize or recenter the dialog.
