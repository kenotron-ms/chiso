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

## Observed result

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

## Scope

One viewer, one fixture tab and one private producer tab. Browser input, video,
visible latency and capture disconnect/reconnect are checked in real Chromium.
Capture stops when the viewer hides/disconnects; Chromium itself remains alive.
This prototype does not implement the Neko experiment's process suspension.

The pinned Docker base reuses the same Chromium binary, with a separate minimal
policy file. Unused desktop packages remain in the image, but are not started.
Chrome's sandbox is disabled in this disposable fixture container. This is not
a production isolation design, arbitrary-browsing integration or authorization
model for untrusted tenants. Audio, physical-phone touch/IME, Safari, public TURN,
multiple viewers and browser crash recovery are not qualified.

## Verify

Use the repository's shared real-browser adapter and a fresh container:

```sh
export CHISO_BROWSER_DIR="$HOME/.cache/chiso-live-verification"
export CHISO_BROWSER_ARTIFACTS="$HOME/artifacts/chrome-live-webrtc/browser"
node web/scripts/browser/control.mjs start
PROTOTYPE_PASSWORD_FILE=/absolute/path/from/launcher/password \
  node spike/chrome-live-webrtc/verify.mjs
node web/scripts/browser/control.mjs drain
```

Pixel sampling is verification instrumentation, not the video rendering path.
Input acknowledgement and click-to-visible response are distinct measurements.
Visibility is signaled explicitly in headless verification; actual OS visibility
and physical-phone behavior remain unqualified.

References: [Chromium's tab-capture tests](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/browser/media/webrtc/webrtc_getdisplaymedia_browsertest.cc),
[WebRTC UDP range policy](https://chromium.googlesource.com/chromium/src/+/HEAD/components/policy/resources/templates/policy_definitions/Miscellaneous/WebRtcUdpPortRange.yaml).
