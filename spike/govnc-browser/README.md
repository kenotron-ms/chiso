# Embedded GoVNC browser spike

GoVNC runs inside the Go host process. A separately launched, managed Chromium
provides JPEG frames through CDP. GoVNC sends those frames as Tight JPEG without
decoding/re-encoding them. The browser viewer embeds noVNC's client core with a
small Chiso-style navigation shell. No Kasm server, X server, window manager or
WebRTC service runs in this path. The pinned Docker base contains unused desktop
packages; a native host needs the Go binary, viewer files and Chrome.

The hands-on trial accepted both the Linux-hosted and Mac-hosted versions as
the direction for a Chiso-owned browser service. This standalone spike records
the baseline; application integration remains separate work.

## Run the isolated Linux room

Install the repository's web dependencies, then:

```sh
spike/govnc-browser/run.sh
# Viewer: http://127.0.0.1:18335/
# Use the printed password-file location, or append #key=<password>.
```

Artifacts, generated credentials, the client bundle and executable stay outside
the checkout. The launcher verifies the noVNC archive checksum and pins GoVNC by
module version/Go checksum. `CHISO_GOVNC_NAME`, `CHISO_GOVNC_PORT`, and
`CHISO_GOVNC_ARTIFACTS` isolate additional rooms. Use a new artifact directory.

```sh
spike/govnc-browser/run.sh stop
```

The Go host has a four-hour lifetime and uses a temporary Chrome profile. Never
attach this experiment to a human browser profile. Published previews require
HTTPS; RFB and control WebSockets require the room authentication and an opaque
viewer binding. The RFB transport uses application authentication rather than
an exposed raw VNC listener. Chrome debugging remains loopback-only.

## Input modes

The viewer's options menu selects:

- **Standard VNC:** noVNC keyboard/pointer events, GoVNC session hooks, and a
  small CDP input adapter. Scroll uses RFB wheel-button steps.
- **Mac shortcuts & smooth scrolling:** the existing Chiso/Guacamole input
  adapter supplies modifier-aware selection, drag/release behavior and
  coalesced pixel/line/page wheel input over a separate authenticated control
  socket. A read-only CSS cursor observer supplies native keyword cursor shapes.

Both modes share the same noVNC renderer and capture path. Input and viewport
updates require control ownership on the server. Passive viewers fit the current
frame. Ownership transfer releases prior held input. Source document and draft
survive viewer departure, reconnect and viewport changes.

The Mac capture host also needs native editing commands alongside CDP key events.
`mac_commands.go` adapts Playwright 1.64.1's established bindings. This is browser
input-adapter work, not functionality supplied by GoVNC itself.

## Native Mac host

Cross-build the standalone binary with `CGO_ENABLED=0 GOOS=darwin GOARCH=arm64`
and copy it with the generated `public/` directory to a private temporary folder
on the Mac. Run with:

```sh
PROTOTYPE_PUBLIC_DIR=/absolute/private/folder/public \
PROTOTYPE_PASSWORD=<generated-room-password> \
PROTOTYPE_PORT=18901 PROTOTYPE_CDP_PORT=9338 \
  /absolute/private/folder/gateway-darwin
```

It launches the installed Google Chrome with a separate temporary profile in
headless mode. It does not capture the personal browser window or require a
desktop-screen capture backend. Browser capture/input is CDP-specific in this
spike. A real native-window backend remains separate work.

The same Go source cross-compiles for Windows, but Windows runtime/capture has
not been qualified; its Chrome executable must be configured explicitly through
`PROTOTYPE_CHROMIUM`. GoVNC portability does not establish capture/input parity.

## Verification and measured limits

Use the shared real-browser adapter on Linux:

```sh
node web/scripts/browser/control.mjs start
PROTOTYPE_PASSWORD_FILE=/absolute/path/password \
  node spike/govnc-browser/verify.mjs
node web/scripts/browser/control.mjs drain
```

It checks real rendering, typed effects, selection, dragging, scrolling,
keyword cursor feedback, visible click response, passive viewers and viewport
ownership. `verify-native-mac.mjs` is the bounded native-Mac viewer exception;
its private JSON config supplies `url`, `password`, and `output`. Config files,
logs and result JSON are never committed. Each viewer uses a fresh profile.

The first Linux 2× samples received about 33 JPEG updates/s with approximately
250–280 ms local visible responses. A native Mac host and native Mac loopback
viewer received about 57 updates/s with 85–143 ms visible responses. These short
text-page samples use different hardware and are not a capacity comparison.
Capture JPEG payload alone was about 27–39 Mbps at 2×; transmitted bytes depend
on viewer consumption. This full-frame path differs materially from Kasm's
changed-region rendering.

In the tested standard-input path, a small DOM wheel delta accumulated without
moving the page and Mac Cmd+A did not select source text. The enhanced path
preserved the actual wheel delta, selected text, dragged, and showed an I-beam.
Playwright's requested wheel distance at 2× differed from its emitted DOM delta;
verification compares the actual DOM event with the source scroll effect.

NoVNC's asynchronous `flip` can be called twice for one update. The diagnostic
counter records received JPEG image rectangles, not flip calls or physical
display presentations. A bounded Blob-decoding experiment did not clearly
improve the Linux result and was not retained.

Clipboard interoperability, IME/touch, browser-native context menus and dialogs,
file transfer, custom cursor images, browser zoom, sustained scrolling/video,
native window capture and production recovery remain unqualified. The host stops
CDP capture when no RFB viewers remain; it does not freeze or destroy Chromium.
Agent leases and deeper sleep are not implemented. The prototype browser runs
with `--no-sandbox` inside its dedicated fixture environment.

Dependencies and licenses are in `THIRD_PARTY_NOTICES.txt`.
