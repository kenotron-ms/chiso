# Capture and input for a shared browser tab

Use a CDP screencast for a live Chromium source. A change made by the source alone appeared in the passive viewer within the probe's 500 ms observation window. The on-demand screenshot viewer still showed the previous color at that point and caught up on its next request. Both approaches delivered printable keystrokes and clicks to the source document. [CDP Page](https://chromedevtools.github.io/devtools-protocol/tot/Page/) · [CDP Input](https://chromedevtools.github.io/devtools-protocol/tot/Input/) · [Playwright screenshots](https://playwright.dev/docs/screenshots)

## What ran

Each approach used its own dev-local instance on port 8341, a sessiond-created workspace and a fresh leased Chromium context. A temporary dialog on the source page held an unsaved draft, a color swatch and four corner buttons. A second page painted captured PNGs into a fitted canvas. Viewer keyboard and click events passed through the selected input adapter.

| Observation | CDP screencast and input | Playwright screenshots and input |
| --- | --- | --- |
| Source color changed from red to green | Green at 500 ms | Red at 500 ms, green after request |
| First attachment, PNG frames painted | 18 | 3 explicitly requested |
| Source frame before and after resize | 960 × 600 → 700 × 900 | 960 × 600 → 700 × 900 |
| Click coordinates after resize, clockwise from upper left | (1, 3), (696, 3), (696, 895), (1, 895) | Same four trusted clicks |
| Draft visible in a newly attached viewer | `draft cdp 8341` | `draft pull 8341` |

The 640 × 480 viewer displayed the first frame at 640 × 400. At 390 × 700 the portrait frame occupied about 390 × 501 with a 99 px top margin. Mapping from the painted rectangle to source viewport coordinates reached each marked button. Closing the viewer left one page alive. Reattaching preserved the source document marker, draft and last click. This sampled one local input sequence at device scale factor 1.

## Implementation implications

Keep each source document under its chat and tab identity. Let viewers subscribe to capture independently. Start capture for the first subscriber, bound the number of outstanding frames, and stop it when the last subscriber leaves. The probe acknowledged CDP frames after painting. Include the source viewport size and frame generation with input so the host can reject coordinates from before a resize. Playwright mouse coordinates are in viewport CSS pixels. [Playwright mouse](https://playwright.dev/docs/api/class-mouse)

For hosts with snapshot capture, request one frame at a time while viewers are present and refresh after input. The baseline Mac host already snapshots its live view in `desktop/browser_darwin.go`. A real Mac still needs to demonstrate snapshots while remote control is active, AppKit point conversion at Retina scale, drag selection, wheel, composition and paste, local takeover, and retention of that same WKWebView after detach. [WKWebView snapshot](https://developer.apple.com/documentation/webkit/wkwebview/takesnapshot%28with%3Acompletionhandler%3A%29)

The next implementation step is to bind a capture subscription to the existing chat-owned tab and gate UI and MCP input on the host's current controller. This spike exercised two local pages and a harness input bridge. Cross-host transport, controller arbitration and native Mac behavior remain unverified. The reconstruction started at `51f97048` with prior evaluator exposure to the final design.
