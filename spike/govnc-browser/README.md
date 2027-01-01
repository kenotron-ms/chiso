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
spike. The native WKWebView harness below is a separate source mode.

The same Go source cross-compiles for Windows, but Windows runtime/capture has
not been qualified; its Chrome executable must be configured explicitly through
`PROTOTYPE_CHROMIUM`. GoVNC portability does not establish capture/input parity.

## Native Wails/WKWebView source

The optional Mac harness streams a real child `WKWebView` inside a separate
Wails app, matching Chiso's native tab arrangement. It starts no Chromium and
does not attach to the installed Chiso app. Both source and peer views use a
nonpersistent website data store. This qualifies the native source mechanism;
the installed application's tab registry, remote routing and MCP integration
are not changed by the spike.

On a Mac with the repository's web dependencies, Go and Xcode command-line
tools installed:

```sh
PROTOTYPE_WK_EXPERIMENTAL=1 spike/govnc-browser/run-wails-mac.sh
# Native app + loopback viewer at http://127.0.0.1:18902/
# Use the generated password file. Ctrl+C closes only this private app.
```

`CHISO_GOVNC_ARTIFACTS` selects a fresh absolute artifact directory and
`CHISO_GOVNC_PORT` changes the HTTP port. The build uses `wails.go.mod` and the
`wails_spike` tag, leaving the ordinary Chromium module/build independent of
Wails. The native host exits after two hours. The launcher runs in the foreground
and does not install an app, register a service or start a Chiso server.

The host's **Source tab** and **Peer tab** buttons select native views. Remote
viewers always target the source. While the peer is selected and someone views
the source, that same source view moves into an offscreen parking window; its
document is not recreated. Hiding the view itself pauses WebKit animation, so
an actively streamed source remains unhidden. No viewers stops snapshots and
restores ordinary local view placement. This is capture sleep, not process sleep.

The experimental flag enables guarded private WebKit selectors for window
occlusion detection and device scale. In the bounded ultraman probe, public
`inactiveSchedulingPolicy = none` alone did not keep animation running; disabling
occlusion detection did, provided the view remained in an ordered-in window and
unhidden. The flag defaults off, and this dependency is not a production API
commitment. OS upgrades, minimized/locked sessions, display sleep and App Store
distribution remain unqualified.

Remote input is delivered to this view's AppKit responder chain with `NSEvent`
and native editing commands, without posting global system input. The native
app's **Take control** releases the remote lease. A local event monitor gates
native source input while a remote viewer controls it; it does not intercept
other apps. The prototype's authenticated `/fixture-host` route exercises the
real Wails shell buttons during verification and is absent from normal builds.

```sh
PROTOTYPE_URL=http://127.0.0.1:18339/ \
PROTOTYPE_PASSWORD_FILE=/absolute/path/password \
  node spike/govnc-browser/verify-wails.mjs
```

Use an SSH forward from 18339 to the isolated Mac's loopback 18902 for this
Linux shared-browser check. It verifies native typing, Select All, Shift/drag
selection, pixel scrolling, keyword cursors, animation while the peer is selected,
controller resize, local takeover, same-document reattachment and capture sleep.
It also retakes control at the previous dimensions after native layout restoration
to catch stale cached metrics. `verify-native-mac.mjs` accepts `nativeWails: true`
in its private configuration to run a native Mac viewer against this source.

Native wheel events must carry the remote pointer's window coordinates, window
association, explicit modifiers and timestamp. A delta-only CGEvent defaults to
the Mac's hardware cursor and a nil window: top-level page scrolling may work,
while Chiso's nested panes receive the wheel at the wrong position. The adapter
uses Chromium's established coordinate conversion and a private AppKit window
association, caught as an unconfirmed input if unavailable. This adds an AppKit
compatibility dependency to the experimental native harness.

`verify-native-scroll.mjs` checks independent vertical/horizontal panes, a shadow
root and a same-origin iframe at 1×/2×, including the parked background source.
Only the pane under the pointer moves; the page and peer panes stay fixed. Its
authenticated `/fixture-scroll` observer returns bounded geometry and wheel
receipts without page text or input values. A separate live check against
`https://ken.ampbox.io` reproduced a wheel aimed at (191,378) arriving at (658,719)
with no pane movement; the corrected event arrived at (191,378) and moved the
target pane by the actual emitted 180 px delta.

A short native Mac loopback check at 2560×1440 received about 60 JPEG updates/s,
with 89, 91 and 92 ms visible responses in enhanced input mode. The Linux shared
viewer over the SSH forward received about 35 updates/s with 187, 178 and 127 ms
visible responses. These differ in client hardware and connection; received JPEG
updates are not physical display presentations or sustained-load qualification.
The enhanced Mac path selected with Cmd+A and preserved a 45 px wheel delta;
standard VNC input did neither in this fixture.

This fixture retains the source view and profile only for the lifetime of its
private app. General multi-tab capture, native dialogs, clipboard/IME/touch,
production crash recovery and headless agent leases remain follow-up work.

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
general native-window capture and production recovery remain unqualified. The host stops
CDP capture when no RFB viewers remain; it does not freeze or destroy Chromium.
Agent leases and deeper sleep are not implemented. The prototype browser runs
with `--no-sandbox` inside its dedicated fixture environment.

Dependencies and licenses are in `THIRD_PARTY_NOTICES.txt`.
