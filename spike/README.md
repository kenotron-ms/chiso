# Browser streaming experiments

Two isolated, disposable browser prototypes explore different questions. Neither
changes Chiso's production browser, session ownership or installed services.

| Prototype | What it demonstrates | Local result |
| --- | --- | --- |
| [Neko room sleep](neko-room-sleep/) | Minimal WebRTC viewer; stop capture and suspend idle Chromium without losing live state | ~25 decoded fps; 1.14 s wake; sleep preserved identity, form, scroll and JS state |
| [Chrome native video](chrome-native-video/) | Headless native AV1 capture and browser video decoding, without desktop services | ~29 decoded fps; ~2.2 s click-to-visible delay from batched recording output |

The Neko client bundle is ~38.5 KiB, with no upstream React UI. The native video
viewer has no JavaScript dependencies. Native video uses WebSocket/MSE for this
experiment; it does not claim WebRTC transport.

On the Neko synthetic workload, five-sample mean container CPU was 72.97% while
viewed, 22.68% while an unviewed agent kept working, and 0.77% asleep. Sleep still
retained ~251.5 MiB RAM. These are observations on one local server, not capacity
estimates or internet/mobile benchmarks. Native input latency and Neko wake time
measure different things and must not be compared as equivalent latency metrics.

Sleep is conditional on **all viewers and active agent leases**, rather than the
currently selected chat alone. Per-chat/tab provisioning, persistent profiles,
control arbitration and production ICE/TURN are future integration work.
