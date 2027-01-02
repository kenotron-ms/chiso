# Shared browser tabs

Open Browser from chat tools. In the Mac app, choose Local for a native Wails
browser or choose a connected host for its browser. A web client opens the browser
on its Chiso server. The host name and control icon share the address bar.

Click the host control to take control; click it again to release. Other clients
fit the existing frame. Taking control applies that client's available viewport
and device pixel ratio, bounded to 1920×1080 logical pixels and 2× density.
Only the controller can type, scroll, navigate or resize. Switching controller
releases held keys and mouse buttons. Reconnecting never resends uncertain input.

Closing a viewer leaves the source page open. Use Browser options → Close browser
tab to close the source explicitly. Capture stops without viewers; managed
Chromium pages freeze when no viewer or agent is using them. Returning reconnects
to the live page. Process restarts can reload managed URLs using retained profiles;
unsaved in-memory page state does not survive a browser process crash.

## Sources

- **Mac app:** streams Chiso's existing child WKWebView. Keep the app open on the
  source Mac. A remote controller uses the same page, and the source Mac displays
  a fitted preview until local control resumes. AppKit/WebKit compatibility calls
  are guarded and remain a platform maintenance requirement.
- **Headless Linux or Mac CLI server:** requires installed Chrome or Chromium.
  Chiso starts an isolated profile per chat and a headless window per tab using
  inherited DevTools pipes; it never attaches to a human browser profile.
  `CHISO_BROWSER_EXECUTABLE` can select the executable. The Chromium sandbox stays
  enabled by default. `CHISO_BROWSER_NO_SANDBOX=1` is only for an already isolated
  container environment that cannot support it.
- Windows and Android clients can view a supported host. Native source capture
  on Windows and Android is not provided by this implementation.

Streams use the existing authenticated Chiso HTTP/WebSocket connection, including
connected-host SSH routing. No separate public VNC or CDP listener is opened.
The client includes the noVNC renderer, without a desktop toolbar or window-manager
controls. Rich input uses the shared keyboard/pointer adapter. Browser clipboard
permissions and reserved system shortcuts still depend on the viewing browser.
This release does not claim a universal 60fps rate.

## Agent tools

`browser_action` uses the calling chat's source tabs and the selected `machine`.
Its `inspect`, `screenshot`, DOM refs, input and bounded JavaScript evaluation work
with native and managed sources. New background tabs preserve the human's selected
chat. Human control blocks mutating agent actions; inspection remains available.
Reuse `client_ref` only to reconcile an uncertain `new_tab`; page input is never
replayed automatically. External MCP callers without chat identity use the desktop
scope. Page content remains untrusted.

## Native development

On a Mac, run `TMPDIR=/tmp CHISO_NATIVE_DEV=1 make dev-local`, then in another
shell run `TMPDIR=/tmp CHISO_NATIVE_DEV=1 make dev-native`. Both use the supported
isolated dev runtime on 8313 and a separate ChisoDev.app; installed services and
apps remain untouched. A short TMPDIR avoids the macOS Unix socket path limit.
