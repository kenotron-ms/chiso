# CPU-only browser streaming comparisons

Standalone experiments for choosing a browser-room transport. These do not add
streaming to the Chiso app or select its production default.

| Path | Browser capture | Client transport | Client input/rendering |
| --- | --- | --- | --- |
| Direct | Chromium live tab track | WebRTC H.264 | Existing `chrome-live-webrtc` spike |
| Wolf | Private software Wayland compositor + x264 | Moonlight-Web WebRTC or encoded-video WebSocket | Upstream Moonlight-Web |
| KasmVNC | Private Xkasmvnc display | Authenticated TLS WebSocket, changed JPEG/WebP regions | Upstream KasmVNC client |

Docker is the deployment boundary for these experiments. No host display,
GPU, input devices, Docker socket, host network or installed Chiso service is
used. Wolf runs Chromium through its process runner. Its software pipeline
explicitly converts RGBx to I420; the pinned image's default x264 configuration
otherwise produces an empty conversion stage and no usable video.

The browsers use `--no-sandbox` in these disposable fixture containers. Tenant
isolation for arbitrary browsing is outside this experiment.

The two desktop images reuse upstream clients so their existing keyboard,
pointer, cursor, clipboard and rendering behavior can be evaluated. Their full
interfaces are comparison tools, not a proposal for Chiso's browser pane.

The VNC browser is an undecorated maximized app window. It fills the display
without starting Chrome's F11 fullscreen mode, whose exit button can reveal a
desktop title bar. Leaving fullscreen later returns to the same borderless
maximized surface. `verify-window.mjs` checks actual X11 frame bounds, fullscreen
entry/exit, viewer resize, and retained document/draft in a separate room.

## Start

Run from this directory on an amd64 Docker server:

```sh
./run.sh kasm
SPIKE_MEDIA_IP=YOUR_SERVER_IPV4 ./run.sh wolf
```

Each command downloads a checksum-verified release, builds a container, creates
temporary credentials outside the checkout, and prints its loopback address
and password-file location. Both upstream clients use the username `viewer`.
Wolf is paired through the normal client PIN exchange and local Wolf API;
certificate checks retain their defaults.

Kasm's origin requires TLS and HTTP Basic authentication. Its inner RFB
connection runs inside that authenticated WebSocket; no raw VNC port is
published. Its generated certificate is for `localhost`. When publishing a
temporary HTTPS preview, verify that origin using the generated certificate as
the origin CA. The `cmd/proxy` helper provides a loopback-only, certificate-verified
bridge for local browser measurements; it preserves native authentication.

Useful launch variables:

- `SPIKE_NAME`, `SPIKE_PORT`, `SPIKE_ARTIFACTS`: separate room identity and files.
- `SPIKE_MEDIA_IP`, `SPIKE_UDP_BASE`: Wolf's advertised address and eleven UDP ports.
- `SPIKE_DPR`, `SPIKE_WIDTH`, `SPIKE_HEIGHT`: Kasm's source scale and display size.
- `SPIKE_PASSWORD_FILE`: reuse an existing disposable room password.

For the verified Kasm 2× arrangement, launch with `SPIKE_DPR=2`,
`SPIKE_WIDTH=2560`, `SPIKE_HEIGHT=1440`. Open its client with:

```text
/?video_quality=10&framerate=60&framerate_image_mode=60&framerate_streaming_mode=60&enable_hidpi=true&resize=remote&max_video_resolution_x=2560&max_video_resolution_y=1440
```

`video_quality=10` selects the native custom preset. Setting only the server
frame rate leaves the default client preset requesting 24 fps. The 2× source
was checked for a 1280×720 CSS viewport, DPR 2, and 2560×1440 transmitted pixels.
Wolf's Wayland scaling does not follow the same mapping; its `SPIKE_DPR=2` setting
alone is not a qualified Retina mode.

For Wolf, choose Chromium, then use its settings to compare WebRTC and WebSocket
transport, a custom 1280×720 size, and 60 fps. The WebSocket mode carries encoded
video through HTTPS and does not require browser-side UDP connectivity.

Use `../chrome-live-webrtc/run.sh` for the direct path. `CHISO_LIVE_FPS=60`
requests 60 fps; it is not proof of delivered frame rate. The optional
`Dockerfile.direct-matched` runs that same gateway on Wolf's Chromium package
to check the browser-version difference.

Stop the named room when finished:

```sh
./run.sh kasm stop
./run.sh wolf stop
```

## Verification and limits

`../chrome-live-webrtc/verify-fps.mjs` uses the shared Linux browser adapter and
records decoded frames, presentation callbacks, drops and visible click response
at 1× and 2×. `cmd/inspect` reads the fixed fixture through private CDP without
publishing a debugging port.

`verify-mac.mjs` is a bounded native-Mac exception. It launches a separate Chrome
profile, runs cases sequentially, then closes that browser. It takes a private
JSON file containing `cases` and an `output` directory. Each case supplies
`name`, `kind` (`direct`, `wolf`, `kasm`), `url`, `password`, and optional `dpr`,
`width`, `height`, `transport`, `testKeyboard`. Never commit that file. It records
eight-second frame samples, three visible clicks, screenshots, and an optional
pixel check of Mac Cmd+A selection. It does not access the system clipboard.

Detailed measured results and final screenshots belong in the PR. Decoded video
frames, presentation callbacks and VNC paints are different measurements. These
short text-page samples do not establish video playback, scrolling capacity,
multi-room capacity, physical display latency, Safari, phone IME, multi-viewer
ownership, crash recovery or production Internet traversal. Source browsers in
the pinned packages also differ: direct/Kasm use Chromium 155; Wolf uses Fedora's
Chromium 159. The direct matched-version experiment did not reach 60 fps either.

Video composition uses the `presentedFrames` metadata counter, rather than
counting callback invocations: callbacks can miss intervening compositor
submissions. See [the API metadata definition](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback#presentedframes).

Wolf and VNC sleep/wake policies are not implemented here. Their native state
must not be discarded merely because a viewer disappears. The existing Neko
sleep spike remains the separate process-suspension reference.

Upstream references: [Wolf](https://github.com/games-on-whales/wolf),
[Moonlight-Web v3.1.1](https://github.com/MrCreativ3001/moonlight-web-stream/releases/tag/v3.1.1),
[KasmVNC v1.5.2](https://github.com/kasmtech/KasmVNC/releases/tag/v1.5.2).
