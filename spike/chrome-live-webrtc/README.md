# Direct headless tab capture → WebRTC

An isolated comparison against the [Neko room](../neko-room-sleep/) and
[Chrome recording API](../chrome-native-video/) experiments. A separate local
controller tab captures the fixed source tab with `getDisplayMedia`, then sends
its live video track through `RTCPeerConnection`. No recording, MP4 muxing, JPEG
frames, Xorg, window manager, Neko service or audio service participates.

Chrome's test-only automatic tab-selection flag targets the fixture's unique
page title. No fake media device is used. The private controller survives source
page reloads and is never the captured tab. CDP forwards input to the source tab;
logical viewport coordinates are independent of adaptive video resolution.

## Initial VP8 result

On Ultraman (fresh Mac Chrome 159), the live preview delivered **1280×720 at
28 fps using VP8**, with three click-to-visible measurements of **93, 145 and
89 ms**. The selected candidate was the server's Tailscale address over UDP,
with a reported ~6 ms RTC round trip. A local pass measured 81, 80 and 84 ms at
29 decoded fps. These are short fixture measurements, not a capacity estimate
or a guarantee across public/mobile networks.

The comparable Neko Mac preview measured 282, 236 and 246 ms at 25 fps. The
recording API experiment measured ~2.2 seconds due to MP4 fragment batching.
Neko's sleep/agent-lease behavior is more complete; this experiment currently
stops capture only. Full desktop modifier shortcuts and IME are unqualified.

## Input and cursor checks

`verify-input.mjs` verifies real remote Cmd+A, Shift+arrows, Shift+click, drag,
double-click, release outside the picture, pixel/line wheel units and a 300-event
wheel burst. A native Mac wheel check confirmed that Retina pixel deltas must
not be multiplied blindly by DPR; the shared-browser driver needs calibration
when it emulates a different native device scale.

`verify-control.mjs` verifies two differently sized/DPI clients: passive join and
resize leave the source unchanged; passive input and controller impersonation
are rejected; explicit transfer applies the new controller's viewport/DPR;
leaving does not recreate the page or resize it to another viewer.

`verify-cursor.mjs` checks text, link, resize and default cursor shapes, a
spectator pointer, preserved document identity and unchanged focus. Hardware
cursors are applied through the browser's CSS cursor property; screenshots show
the DOM spectator marker, while shape checks verify the native cursor request.
Custom-image cursor URLs and cross-origin frame cursor fidelity remain open.

## Run

Requires Docker/BuildKit, Go matching `go.mod`, Python 3 and curl:

```sh
./run.sh
# Open http://127.0.0.1:18316 and paste the password from its printed file.
./run.sh stop
```

The default media address is loopback. For a private-network preview, set
`CHISO_LIVE_MEDIA_IP` to this host's concrete reachable IPv4 address (for example,
its Tailscale address). The browser client must be able to reach that address.
The room maps only UDP 56100–56110; Chrome's managed `WebRtcUdpPortRange` policy
constrains its candidate ports to the same range. The gateway advertises those
mapped host candidates. HTTP stays on loopback and CDP is not published.

`CHISO_LIVE_ARTIFACTS` chooses an external build/password directory. A temporary
HTTPS reverse proxy can expose the viewer/signaling without changing media
routing. Public internet operation still needs proper ICE/TURN; this experiment
is not that deployment. `PROTOTYPE_PUBLIC_ORIGIN` supports an explicitly trusted
proxy that rewrites the Host header.

## Control, Retina and input

Viewers fit the existing shared frame. **Take control** transfers keyboard/mouse
ownership and applies that client's CSS viewport and `devicePixelRatio`; passive
client resizing never changes the source. The prototype caps CSS dimensions at
1920×1080 and scale at 2×. Controller resize/DPR changes are reported while it
owns control. Source input coordinates stay in CSS pixels. Each login receives
its own opaque client binding, and server-side checks enforce control ownership.

The keyboard normalizer is vendored unchanged from Neko 3.2.0's Apache Guacamole
module. The CDP adapter adds Mac Cmd mapping, modifier cleanup, selection/drag,
release outside the picture, double-click, wheel line/page normalization and
coalescing without dropping scroll distance. Plain-text paste is implemented;
complete clipboard/cut/copy synchronization and IME/touch parity are unqualified.
See `THIRD_PARTY_NOTICES.txt`.

Retina uses a native 2× browser display, a reported logical viewport and capture
constraints sized for that viewport. The sender prefers H.264: in the local
Retina pass, VP8 took roughly 235 ms to encode a frame; H.264 sustained ~29.5 fps
at 2560×1600. The Retina preview uses a four-CPU quota and 4 GiB shared-memory
limit (allocated on demand), rather than the initial two-CPU experiment.
The native Mac pass confirmed Cmd+A, 2560×1600 / 28 fps and 201–245 ms visible
response. These figures describe this richer, higher-resolution preview and
must not be treated as an identical-cost comparison with the earlier VP8 run.

CSS cursor feedback is queried without focusing or resizing the page. The
observer uses an isolated JavaScript world, filters cursor values and never
fetches arbitrary CSS cursor URLs on the client. Spectators see a pointer marker
in source coordinates. For an already running preview, an optional
`PROTOTYPE_CURSOR_PROXY_UPSTREAM=http://127.0.0.1:18880` mode serves the new
viewer/cursor layer while delegating authentication and existing WebSocket
traffic to that loopback preview. It attaches to its private CDP endpoint in the
same network namespace; it does not launch or restart Chromium. A normal fresh
prototype needs no proxy mode.

## Scope

Up to four viewers share one fixture tab and one private producer tab. Browser input, video,
visible latency and capture disconnect/reconnect are checked in real Chromium.
Capture stops when the viewer hides/disconnects; Chromium itself remains alive.
This prototype does not implement the Neko experiment's process suspension.

The pinned Docker base reuses the same Chromium binary, with a separate minimal
policy file. Unused desktop packages remain in the image, but are not started.
Chrome's sandbox is disabled in this disposable fixture container. This is not
a production isolation design, arbitrary-browsing integration or authorization
model for untrusted tenants. Audio, physical-phone touch/IME, Safari, public TURN and browser crash recovery
are not qualified. Standard CSS cursor shapes are supported; custom cursor
images, cross-origin iframe cursor accuracy and native browser menus are not qualified.

## Verify

Set `CHISO_LIVE_FPS=60` at launch to request 60 fps instead of the default 30.
The capture and sender receive the requested rate, and the sender's bitrate
budget scales with rate and source pixels. `verify-fps.mjs` measures what is
actually decoded and presented at 1× and 2×; the requested rate is not a measured
result. The authenticated `/capture-stats` endpoint exposes native media-source
and encoder counters for diagnosing those differences. See the standalone
[`stream-comparison`](../stream-comparison/README.md) experiments for Wolf and VNC.

Use the repository's shared real-browser adapter and a fresh container:

```sh
export CHISO_BROWSER_DIR="$HOME/.cache/chiso-live-verification"
export CHISO_BROWSER_ARTIFACTS="$HOME/artifacts/chrome-live-webrtc/browser"
node web/scripts/browser/control.mjs start
PROTOTYPE_PASSWORD_FILE=/absolute/path/from/launcher/password \
  node spike/chrome-live-webrtc/verify.mjs
# Fresh room per additional pass:
# verify-input.mjs, verify-control.mjs, verify-cursor.mjs
node web/scripts/browser/control.mjs drain
```

Pixel sampling is verification instrumentation, not the video rendering path.
Input acknowledgement and click-to-visible response are distinct measurements.
Visibility is signaled explicitly in headless verification; actual OS visibility
and physical-phone behavior remain unqualified.

References: [Chromium's tab-capture tests](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/browser/media/webrtc/webrtc_getdisplaymedia_browsertest.cc),
[WebRTC UDP range policy](https://chromium.googlesource.com/chromium/src/+/HEAD/components/policy/resources/templates/policy_definitions/Miscellaneous/WebRtcUdpPortRange.yaml).
