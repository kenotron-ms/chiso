# Chrome native video spike

A hands-on experiment with `Page.startScreenRecording`: headless Chromium encodes
AV1, a Go gateway forwards complete fragmented MP4 segments over WebSocket, and
the client uses Media Source Extensions and its video decoder. Input uses a
separate WebSocket/CDP connection. No JPEG frames, canvas rendering, X server,
window manager, audio service or Neko process participates in this path.

**Result:** Chromium 155 produced approximately two-second fragments. In the
local integration pass, decoded video ran at 29 fps, but click-to-visible latency
was 2.19–2.22 seconds. Input acknowledgement is a separate measurement, displayed
in the toolbar; it does not measure visible response. This recording API is not
currently a good interactive-stream source in the tested configuration.

This is **WebSocket + MSE, not WebRTC**. It isolates Chrome's new encoding and the
client's video decoding. Converting the same two-second batches to WebRTC would
still inherit capture latency. No production transport choice is implied.

## Run

Requires Docker with BuildKit, Go matching `go.mod`, Python 3 and curl. Start from
this directory:

```sh
./run.sh
# Open http://127.0.0.1:18315 and paste the password from the printed file.
./run.sh stop
```

The launcher builds an isolated image and binds one TCP port to loopback. Set
`CHISO_NATIVE_ARTIFACTS` to choose an external build/password directory. Passwords
and generated artifacts must stay outside the checkout. The service exits after
two hours; run `./run.sh stop` to remove its container afterwards.

The Docker base is the pinned Chromium image already used by the Neko comparison.
Its inherited supervisor entrypoint is replaced: only the gateway and headless
Chromium run. Unused desktop packages remain **in the image**; image size has not
been optimized. Chrome's sandbox is disabled in this disposable fixture container;
this is not a production isolation design.

## Try

Type in the draft, click Flash and scroll. Notice the difference between the
input acknowledgement and when the video changes. Switching away disconnects
capture; returning starts a new recording of the same live page. This saves
encoding/network work; it **does not freeze Chromium**. The separate
[Neko sleep prototype](../neko-room-sleep/) verifies that lifecycle.

Only one viewer and one controlled local page are supported. The reset button
reloads that fixture. Arbitrary browsing, audio, physical-phone touch/IME,
Safari/AV1 compatibility, multiple viewers and Chiso chat integration are not
qualified. Keyboard and mouse work in the verified desktop Chromium client.

A reverse proxy can strip a path prefix because asset and WebSocket URLs are
relative. For an authenticated Chiso tunnel, set `PROTOTYPE_PUBLIC_ORIGIN` to its
exact HTTPS origin before launching; the demo returns a short-lived-in-process
transport token so forwarding still works when the proxy strips cookies.
Keep that origin explicit. The gateway's token expires when its process exits.
Never expose Chrome's private debugging port.

## Verify

Uses the repository's real shared Playwright browser and a fresh prototype:

```sh
export CHISO_BROWSER_DIR="$HOME/.cache/chiso-native-verification"
export CHISO_BROWSER_ARTIFACTS="$HOME/artifacts/chrome-native-video/browser"
node web/scripts/browser/control.mjs start
PROTOTYPE_PASSWORD_FILE=/absolute/path/from/launcher/password \
  node spike/chrome-native-video/verify.mjs
node web/scripts/browser/control.mjs drain
```

The pass checks native video decode, actual typing, three pixel-observed
click-to-visible measurements, capture disconnect/reconnect and preserved page
identity/draft. The pixel sampler is verification instrumentation only, not the
video rendering path. Visibility is signaled explicitly in headless verification;
actual operating-system/background visibility behavior remains unqualified.
The narrow-layout screenshot does not qualify a physical phone.

References: [CDP Page.startScreenRecording](https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-startScreenRecording),
[Chrome capture implementation](https://github.com/paulirish/chrome-capture).
