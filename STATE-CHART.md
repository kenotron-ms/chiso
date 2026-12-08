# Minimal agent-details state chart

The row is the interface. A quiet cached Installed version / Latest version line sits underneath it; before installation, only Latest version is relevant. Unknown metadata is explicit, and this text causes no additional probes. Installation, enabled intent, authentication, runtime, update availability and current operation remain separate internal facts; they are not separate status sections in the modal.

```mermaid
stateDiagram-v2
    [*] --> KnownState: read local registry
    KnownState --> Absent: executable known absent
    KnownState --> InstalledOff: installed / disabled
    KnownState --> InstalledOn: installed / enabled
    Absent --> Installing: Install
    Installing --> InstalledOff: completed + installation confirmed
    Installing --> Absent: failed or cancelled / retain known facts
    InstalledOff --> Enabling: toggle on
    Enabling --> OfficialSignIn: harness needs input
    OfficialSignIn --> Enabling: supported auth completion
    Enabling --> InstalledOn: selected preparation acknowledged
    Enabling --> InstalledOn: observed failure / preserve intent + error
    InstalledOn --> InstalledOff: toggle off / server acknowledgement
    InstalledOff --> Updating: Update available + Update
    InstalledOn --> Updating: Update available + Update
    Updating --> KnownState: completed or failed / preserve intent
    InstalledOff --> Refreshing: refresh icon
    InstalledOn --> Refreshing: refresh icon
    Absent --> Refreshing: refresh icon
    Refreshing --> KnownState: selected result / revision matches
```

`KnownState` is a decision, not a screen. During first discovery, show the actual loading state without falsely declaring absence. A cached Installed/Update fact remains visible during refresh. Update availability replaces the word Installed with the **Update button on that same row**; it does not create a second action row.

| State | Row | Terminal |
|---|---|---|
| Not installed | Install button; refresh at far right; no enable toggle | Hidden |
| Installing | Installing…; spinner; disabled refresh | Visible, long/tall, small font |
| Installed, disabled | Installed; OFF switch; refresh at far right | Hidden |
| Installed, enabled | Installed; ON switch; refresh at far right | Hidden |
| Enabling / starting / loading | Keep known Installed/Update fact; spinner replaces the switch; refresh disabled while its operation is in flight | Visible only when official input is needed |
| Official sign-in required | Installed; spinner while the enable flow awaits official completion | Visible, actual interactive PTY |
| Update available | Update button replaces Installed; keep OFF/ON switch; refresh | Hidden |
| Updating | Updating…; spinner; refresh disabled | Visible, actual interactive PTY |
| Failure | Retain Install or Installed/Update row and enabled intent; short actual error text; refresh | Retain relevant failed operation output when needed |

There are no account/runtime status rows, Setup details disclosure, Check this agent, Start runtime, extra auth/update/install tabs, post-setup activation button, footer actions or explanatory/demo copy inside the modal. The ordinary close control remains. The enable flow owns any selected startup/preparation; use starts a lazy runtime automatically when needed. No separate runtime-start action is required. A harness can remain enabled and stopped-ready after its runtime later stops.

The terminal appears only during install, update or required official setup. On desktop the review prototype uses an 860px modal, a terminal at least 320px high and 10.5px monospace (10px on narrow screens), visibly smaller than the ordinary terminal. Product sizing should respect native scaling and accessibility. It must preserve real PTY input, output, resize and official prompts; the static prototype simulates these transitions and never installs, authenticates or updates anything.

Close dismisses the view while the scoped operation/PTY remains owned and observable. Reopening resumes its actual state; do not restart work or infer success. Interactive cancellation remains the official terminal’s behavior (for example Ctrl-C where supported); keep completed components. No extra Cancel/Retry/Check buttons are introduced. A known error can be inspected/refreshed and repaired through the same Install/Update/enable path. Do not kill running user work to satisfy this UI.

The refresh icon is an explicit selected-agent check, coalesced with any check already running for that agent/revision. It never checks the catalog. Loading replaces the toggle with a spinner, preserving known facts and enabled intent. On outcome, derive the next row from current facts; reject stale results.

Grid dots are independent of the row’s enabled switch: green means actually running, red means an actual known error, fading green means starting/connecting. Enabled-but-stopped has no dot. A runtime that still has protected active work can remain running after disable; show the actual green dot until authoritative stop, without allowing new work. Grayscale/color still reports installation. No bars or legend.
