# Browser streaming experiments

Three isolated, disposable browser prototypes explore different questions. None changes Chiso's production browser, session ownership or installed services.

| Prototype | What it demonstrates | Local result |
| --- | --- | --- |
| [Neko room sleep](neko-room-sleep/) | Minimal WebRTC viewer; stop capture and suspend idle Chromium without losing live state | ~25 fps; 236–282 ms visible response on Mac; ~1.1 s wake; preserved live state |
| [Direct headless WebRTC, initial 1×](chrome-live-webrtc/) | Live tab capture into a WebRTC video track; separate controller tab; no desktop services | 1280×720 at 28 fps; 89–145 ms click-to-visible on the same Mac |
| [Direct headless, Retina/control update](chrome-live-webrtc/) | Controller-owned viewport/DPR, normalized input and cursors | 2560×1600 at 28 fps; 201–245 ms on Mac, with a four-CPU quota |
| [Chrome native video](chrome-native-video/) | Headless native AV1 capture and browser video decoding, without desktop services | ~29 decoded fps; ~2.2 s click-to-visible delay from batched recording output |

The Neko client bundle is ~38.5 KiB, with no upstream React UI. The direct viewer reuses the Apache Guacamole keyboard normalizer bundled with Neko. Native video uses WebSocket/MSE for this
experiment; it does not claim WebRTC transport.

On the Neko synthetic workload, five-sample mean container CPU was 72.97% while
viewed, 22.68% while an unviewed agent kept working, and 0.77% asleep. Sleep still
retained ~251.5 MiB RAM. These are observations on one local server, not capacity
estimates or internet/mobile benchmarks. Native input latency and Neko wake time
measure different things and must not be compared as equivalent latency metrics.

Sleep is conditional on **all viewers and active agent leases**, rather than the
currently selected chat alone. Per-chat/tab provisioning, persistent profiles,
control arbitration and production ICE/TURN are future integration work.

The live Mac previews use the existing Tailscale network for media and HTTPS
for signaling. Public ICE/TURN and physical-phone qualification remain open.
The direct-capture prototype now has explicit control ownership, controller-driven viewport/DPR,
normalized input and standard CSS cursor feedback. Process suspension and
full clipboard/touch/IME parity remain open. Short latency samples do not establish
a production transport selection.
