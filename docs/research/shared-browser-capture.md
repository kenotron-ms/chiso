# Capture and input for a shared browser tab

## Candidate at `59a88301`

**Sustained 60 fps failed qualification.** The chat Browser utility missed source frames in three 30-second Linux runs over loopback. A scrolling page numbered every source animation frame in visible pixels. The source viewport, decoded JPEG and fully visible viewer canvas were each 1280 × 800 at DPR 1.

| Run | Source IDs | IDs drawn | Missing | Matched IDs per source second | p95 between canvas changes | Longest hold |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1,799 | 1,664 | 135 | 51–57 | 25.2 ms | 89.7 ms |
| 2 | 1,799 | 1,660 | 139 | 49–56 | 27.0 ms | 88.5 ms |
| 3 | 1,800 | 1,667 | 133 | 53–56 | 25.7 ms | 91.1 ms |

Each run used a fresh chat, managed Chrome 152 tab, sessiond workspace and leased headless Chromium 156 viewer on the same Intel i7-8700K Linux host. The viewer read one counter band per canvas draw, adding a median 0.7 ms of readback in each run. Four seconds of warmup and at least 1.5 seconds of drain surrounded the measured interval. The first run drew one ID out of order, the second drew two, and the third drew none out of order. All three runs had zero repeated IDs within the matched range. Direct rendering of the same page validated the reader against the live counter and three compositor screenshots per run. The headless viewer had no task-owned scanout or camera. Physical refresh rate and presented frame IDs remain unmeasured.

The implementation keeps the live document on its source host. Local and SSH viewers share the owning chat and tab ID with MCP. The earlier functional verification covered passive fit, viewer takeover, editing, resized corner input, cleanup and retained drafts. Two defects remain on this candidate. MCP can close a Chromium tab under human control, and a page-handled 46 CSS-pixel wheel gesture moved only 12 CSS pixels at DPR 2.

On the same candidate, Intel Mac CI retained the WKWebView through reattachment with one document load. With the local pane closed it recorded 150 source callbacks and 19 distinct viewer values, including the initial image, in 5.011 seconds. The reconstruction had prior evaluator exposure to the final design. [Native verification artifact](https://github.com/kenotron-ms/chiso/actions/runs/53326449438/artifacts/18477412569)

## Intel Mac display calibration

The hosted Intel runner exposed one distinct mode, 1920 × 1080 at 30 Hz. Fixture `4889f809` added a 1600 × 1000, 60 Hz virtual display and placed the visible 1280 × 800 CSS WKWebView on it at DPR 1. ScreenCaptureKit decoded 18 complete counter samples between two independent source reads. The longest sequence of changing IDs on consecutive 60 Hz refreshes was four. The before and after display configurations matched. [Exact-SHA calibration artifact](https://github.com/kenotron-ms/chiso/actions/runs/53334661995/artifacts/18480662793)

During 30 seconds, the direct page generated 1,726 IDs. The observer matched 931 after drain. Complete frames showed 20–34 distinct IDs per wall second, with a 33.3 ms median change interval, 50.0 ms p95 and 300.0 ms longest hold. There were 724 idle reports and 142 gaps in the observer trace spanning two refresh periods each. Those gaps leave individual missed IDs unattributable. The fixture can identify compositor pixels on this output. Sustained 60 fps remains unqualified even for direct rendering.

### Metal counter control

On the same 1600 × 1000, 60 Hz virtual-display configuration, fixture `3fd33548` drew a 1280 × 800 Metal counter at scale one. In 30 warmed-up seconds the screen-linked renderer submitted 1,033 unique IDs (29–38 per second). ScreenCaptureKit decoded **all 1,033 after drain**. Within the measured wall-clock window it observed 28–38 changes per second, with a 33.3 ms p95 interval and a 133.3 ms longest hold. Every submitted drawable invoked its handler with `presentedTime == 0`. This leaves the precise presentation slots and independent observer coverage at 60 fps unmeasured. The renderer itself supplied too few IDs for sustained 60 fps. The child exited successfully and the original display configuration was restored. [Exact-SHA Metal calibration](https://github.com/kenotron-ms/chiso/actions/runs/53335238563/artifacts/18481590199)

### Single-window capture of the retained tab

The first Intel trial stopped while checking the foreground field. Corrected fixture `855886f0` recorded a trusted b in that field and a focused chat composer containing c after pane closure. The retained WKWebView occupied a non-key 1280 × 800 window at scale one on the 60 Hz virtual output. The separate local window showed all 9,216 pixels of its marker. The ordinary JPEG utility screenshot contained zero marker pixels and decoded counter 392. [First trial](https://github.com/kenotron-ms/chiso/actions/runs/53335948055/artifacts/18481796273) · [Corrected fixture artifact](https://github.com/kenotron-ms/chiso/actions/runs/53337948236/artifacts/18481788512)

**Zero 30-second windows completed.** The standalone ScreenCaptureKit helper exited at the Core Graphics assertion `CGS_REQUIRE_INIT (did_initialize)` before reporting a filter or starting motion recording. Window-capture throughput, marker isolation, viewer presentation and same-draft reconnection remain unmeasured in this trial. The JPEG capture stopped, the browser pool drained, and the runner restored its display configuration. The fixture confirmed exit of the window-owning app after forced termination. The next probe should initialize AppKit in a nonactivating observer and confirm that it can read one known window before building the full candidate.

### Standalone observer preflight

At `ab289e07` the 1280 × 800 direct WKWebView at DPR 1 kept its textarea focused, with zero native key-window losses or DOM blurs. Its counter advanced from 30 to 43. The separate observer reached AppKit on the main thread, then exited when the activation-policy setter returned false. Source and observer exited normally with statuses 0 and 1 respectively. Observer permission, window enumeration and pixel samples were unreached. The runner reported screen-recording access for the source process only. [Exact-SHA artifact](https://github.com/kenotron-ms/chiso/actions/runs/53340146172/artifacts/18482367623)

The corrected observer passed on Intel Mac at `e3412fe1`. Its effective activation policy was already prohibited and it had screen-recording access. The filter selected the focused 1280 × 800 WKWebView at DPR 1. Source reads bracketed IDs 27–214. The observer decoded IDs 107 and 109 at 2.073 s and 2.110 s after the capture request, with 63 distinct IDs in the five-second check. The draft field kept focus with zero blurs or key-window losses. The callback count held at 74 for 500 ms after stop, and both processes exited with status 0. This qualifies the observer for the retained-tab capture experiment. Sustained viewer presentation at 60 fps remains unqualified. [Exact-SHA preflight artifact](https://github.com/kenotron-ms/chiso/actions/runs/53340564875/artifacts/18482342606)

### Retained tab on the 60 Hz virtual display

Fixture `97aa1acb` compared single-window ScreenCaptureKit with the ordinary JPEG utility on the same scrolling WKWebView. With Browser closed, the 1280 × 800 source at DPR 1 generated 1,440 IDs in 30 seconds. ScreenCaptureKit matched 773 after drain, with nine repeat samples. The utility canvas matched 84, with zero repeats. Per wall second the source generated 6–60 IDs, window capture observed 5–31 distinct IDs, and the canvas drew 0–4. Their longest holds were 1.027 s, 1.004 s and 1.417 s respectively. **Sustained 60 fps failed.** Viewer presentation remains unmeasured. An earlier attempt stopped before warmup on an unmapped fixture key. [Measurement artifact](https://github.com/kenotron-ms/chiso/actions/runs/53342810525/artifacts/18484403554) · [Unarmed attempt](https://github.com/kenotron-ms/chiso/actions/runs/53341089601/artifacts/18482888749)

The foreground composer kept focus through capture and detach. All 967 complete capture samples were clear of the foreground marker on the sampled grid. Both capture paths stopped, and reattachment returned the same tab, load marker and draft after one document request. The native app and observer exited cleanly and the original display configuration returned. A capture-only run with JPEG polling paused would isolate its contribution to the source stalls before adding an encoder.

**Pausing JPEG polling restored near-60 Hz source motion in one comparison. Single-window capture still delivered 29–32 distinct IDs per second.** At `978c02ea` the retained WKWebView generated 1,799 IDs in 30 seconds at the same 1280 × 800 and DPR 1. ScreenCaptureKit matched 905, missed 894 and repeated zero. Its p95 change interval fell from 60.14 to 35.23 ms and its longest hold from 1,003.71 to 67.38 ms. These are separate hosted runs, one per condition. Viewer presentation remains unmeasured. [Paused-run artifact](https://github.com/kenotron-ms/chiso/actions/runs/53345303344/artifacts/18485556885)

The producer and native relay agreed on 14 completed requests throughout warmup, measurement and drain. Release and Take control worked during the pause. Request 15 painted a current frame on the same tab. Local focus, sampled marker isolation, last-viewer capture shutdown, retained draft after one document load, process exit and display restoration all passed.

## Intel Mac sustained motion

Intel run 53332031586 exercised the repaired fixture at `895deb0e` on macOS 26.7.3. The visible standalone WKWebView generated 898 IDs in 30 seconds on the runner’s 1920 × 1080, 30 Hz virtual display. A window screenshot decoded ID 39 between source reads 28 and 42. Each closed-pane run used a fresh chat and streamed its retained WKWebView over loopback to the Browser utility. The source, decoded image and canvas measured 1280 × 800 at DPR 1. [Native measurement artifact](https://github.com/kenotron-ms/chiso/actions/runs/53332031586/artifacts/18480067120)

| 30-second run | Source IDs | Distinct IDs drawn | Missing IDs | p95 between canvas changes | Longest hold |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 897 | 105 | 792 | 307.9 ms | 333.9 ms |
| 2 | 900 | 104 | 796 | 307.3 ms | 390.5 ms |
| 3 | 900 | 101 | 799 | 330.1 ms | 377.1 ms |

Every measured second had three or four distinct canvas updates. No matched ID repeated or arrived out of order. **Native streaming failed the 60 fps target.** The headless viewer supplied no compositor feedback identifying presented pixels, so presented-frame counts remain unmeasured.

In each case the other native tab kept typing focus, snapshot requests stopped after the last viewer closed, and a fresh viewer recovered the same tab, marker and draft after one document request. All three browser pools drained. The fixture’s final native quit request timed out in each case. The earlier fixture generated 888 IDs in its visible control. A journal error and a port conflict left it without closed-pane measurements. [Earlier fixture artifact](https://github.com/kenotron-ms/chiso/actions/runs/53329221787/artifacts/18478198457)

## Initial capture comparison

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

## Local chat-owned Chromium tabs

Each chat owns a headless Chromium process with a temporary profile and a private CDP pipe. The process belongs to the chat for the lifetime of the live documents. A viewer can disconnect and discover the same targets again. The protected `GET /api/sdk-chats/{id}/browser` route returns the session ID, host ID, creation capability and live page targets. POST to the same route accepts `new_tab`, `tab_info` and `close_tab` with `hostId: "local-chromium"`. MCP `browser_action` discovers the host with `hosts` and uses the same commands and tab IDs. The server resolves MCP's `self` from its chat capability. Existing native actions use their original local socket.

On Linux dev-local at port 8341, MCP created tab `A24F35EEE898372173E2E7435F953E88`. A leased browser read it from its owning chat, closed the viewer page, opened a new one, and read the identical tab ID and DOM-generated title. The title contained the unsaved textarea value. The source served the document once. A second chat listed zero tabs, got 404 for lookup and close, and got 403 when its capability addressed the first chat's route. Closing the tab from its owner left an empty MCP list. After the idle grace period, neither chat had a running Chromium process. With a missing Chromium executable in a fresh dev-local, discovery returned `canCreate: false` and creation returned 503.

The checks used the dev-local auth configuration, real sessiond, Chiso-issued caller credentials, compiled stdio MCP and real Chromium. An inert SDK inference fixture received the chat credentials. Go build, Go vet and frontend check:fast passed. The next step is to subscribe a fitted viewer to the live target and enforce exclusive control. Remote discovery, the viewer UI and native Mac streaming remain unverified.

## Passive viewing in the chat utility

The Browser tile now opens the chat’s shared Chromium tabs in a web client. Native clients also have a Shared tabs tile. Each viewer connects using the owning chat, host and target ID. One CDP session retains the latest JPEG for all viewers. The UI requests another frame after drawing the previous one. Closing the last viewer stops the screencast and detaches the session while the chat keeps the document.

On port 8341, desktop (1360 × 860) and phone (390 × 844) viewers showed a source-only red-to-green change from one capture. The 780 × 493 source fitted at 506 × 320 and 390 × 246.5 respectively, with zero horizontal overflow. A deliberately stalled subscriber received one red frame and received green on its next request. After the desktop closed, the phone showed blue. Closing the phone drawer produced a successful CDP stop acknowledgement. A fresh viewer and a separately leased Playwright CLI then saw the purple page at the original target ID. The unsaved textarea value persisted and the source served the document once. Addressing the same target through a second chat returned WebSocket close code 1008.

Verification used real sessiond and Chromium with an inert inference fixture and dev-local authentication. Go build, Go vet and frontend check:fast passed. Exclusive control, forwarded input, remote hosts and native Mac capture remain for later slices.

## Exclusive viewer control on local Chromium

Each viewer starts passive. The address bar shows the host and current controller. Take control assigns the tab to that connection immediately. Release or controller disconnect makes the tab available. The server assigns viewer numbers for the lifetime of a capture and broadcasts ownership separately from frames, so a static page can still show a takeover. It checks the sending socket and ownership generation before dispatching a primary click. Ownership changes wait for the admitted press and release to finish.

On isolated dev-local port 8341, MCP created a tab with a button counter and an unsaved textarea. Desktop (1360 × 860) and phone-width (390 × 844) toolbars showed Viewer 1 after desktop acquisition and Viewer 2 after phone takeover. Only the owner saw Release. Both toolbars fitted without horizontal overflow. Passive UI clicks and direct click and release messages from a passive socket left the counter and controller unchanged.

The phone incremented the counter after the former controller disconnected. Explicit release cleared both toolbars. Closing the phone while it held control returned the desktop to No controller. The final disconnect stopped capture. A replacement viewer found the same target and draft, and a separate Playwright CLI lease acquired control and clicked again. The source received six trusted clicks and served the document once. A viewer from a second chat received close code 1008.

Go build, Go vet and frontend check:fast passed. The fixture used dev-local authentication, real sessiond and an inert inference sidecar. This slice covers primary clicks at a fixed source size. Keyboard, composition, selection, wheel, source resize, remote hosts and native Mac input remain open.

## Pointer selection and wheel input

The local Chromium viewer forwards primary pointer down, move and up from the fitted image. The server owns the button state and checks the socket and control generation for every input. Before handing off a held pointer, it cancels native dragging and releases the button outside the viewport. Wheel distances scale with the fitted image. A viewer can still use the earlier single-click message.

Two real viewers at 1360 × 860 and 390 × 844 opened the same MCP-created tab on dev-local port 8341. Dragging selected “Select these exact words” through mouseup. A 120 px viewer wheel delta scrolled the source element from 0 to 185 CSS pixels. Taking control during a drag produced a source pointerup, then a move with zero buttons from the successor. Late messages from the former owner produced zero source events. Reacquiring control also rejected input from that viewer’s earlier generation.

A mouse click and an emulated touch tap each advanced the source counter once. Canceling a touch over the button left the counter unchanged. Loss of pointer capture, explicit release and controller disconnect each cleared the source button. Reattachment retained the tab and draft across three capture starts and stops with one document load. This pass exercised Linux Chromium at a fixed source size. Keyboard, IME, paste, source resizing, remote hosts and native Mac input still need qualification.

## Keyboard editing, paste and composition

Clicking the controlled page focuses a viewer textarea that receives physical keys, clipboard text and IME events. Chromium receives key events, candidate updates and committed text on the existing tab. The server checks the socket and control generation before each edit and clears held keys and unfinished composition during handoff.

On dev-local port 8341, the desktop viewer typed `draft` into an empty source textarea. ArrowLeft moved the caret from 5 to 4. Backspace produced `drat` with the caret at 3. After End, Ctrl+V appended a space, `café`, a newline and `second line`. CDP drove the viewer’s Chromium IME through the candidate `ni` and commit `你`. The source recorded one committed character. When the 390 px viewer took control, Chromium removed an unfinished `pending` candidate. The successor appended `!`. Late input from the displaced socket and its older generation left the draft intact.

A replacement viewer selected the same MCP target with both lines intact. A separately leased Playwright CLI viewer appended `?`. The source served one document across three capture starts and stops. This exercised Linux Chromium with an inert inference fixture, emulated composition and a phone-width viewport. Go build, Go vet and frontend check:fast passed. Physical IME keyboards, remote hosts and native Mac input still need verification.

## Controller viewport and corner input

The controlling viewer measures its content area in CSS pixels. The host checks the socket and control generation, cancels any drag, then resizes the existing Chromium target. Capture restarts on the resized surface so a static page supplies a fresh frame. Pointer input resumes when the painted frame matches the requested size. Passive viewers fit that image independently. Captures above 4096 pixels on either axis scale down proportionally.

On dev-local port 8341, two real Chromium viewers shared one MCP-created tab. Each corner received a trusted source click at the following CSS coordinates.

| Controller | Source viewport | Top left | Top right | Bottom left | Bottom right |
| --- | --- | --- | --- | --- | --- |
| Desktop | 501 × 779 | (1, 1) | (498, 1) | (1, 777) | (498, 777) |
| Resized drawer and window | 526 × 659 | (0, 1) | (524, 1) | (0, 657) | (524, 657) |
| Phone-width viewer after takeover | 390 × 763 | (1, 1) | (388, 1) | (1, 761) | (388, 761) |

After takeover, resizing the passive desktop to 471 × 814 left the source at 390 × 763. The desktop and phone had zero horizontal overflow. Closing both viewers stopped capture. The replacement found the same target ID, document title and typed draft `One live document`. A separately leased Playwright CLI viewer acquired control and hit the lower-right target. The source served one document throughout.

The fresh Linux verification used a real sessiond and an inert inference fixture. It exercised a phone-width Chromium viewport. Real Mac capture and remote-host behavior remain open.

## Creating a tab from the shared browser toolbar

New tab appears when the chat's listing advertises creation. Opening an address sends `new_tab` to the listed host. The viewer selects the returned tab and connects passively. Canceling address entry keeps the current tab selected.

On Linux dev-local port 8341, the desktop opened one URL from an empty toolbar and a second from the populated toolbar. MCP listed both returned IDs under the same chat and host. The 390 px viewer switched between the two pages, showing their distinct green and purple backgrounds with “No controller” in the toolbar. Each URL received one document request. The desktop toolbar measured 501 px and the phone toolbar measured 390 px, with zero horizontal overflow during address entry and viewing.

A rejected FTP address left MCP's list empty. A fresh dev-local instance with a missing Chromium executable reported `canCreate: false`; both browser leases saw “Browser unavailable” with zero New tab buttons in the browser toolbar. These runs used a real sessiond, an inert inference sidecar and the dev-local authentication configuration. Remote hosts and native Mac capture remain unverified.

## Background snapshots on macOS

On a disposable Intel Mac running macOS 26.7.3, the native control socket opened a background WKWebView owned by chat A while chat B was foreground. The existing `type` command entered `Unsaved Mac draft` in an empty textarea. The first JPEG measured 1399 × 899 with center RGB (190, 48, 72). The native `click` command activated the page's Paint button. The next JPEG had center RGB (41, 124, 80) at the same dimensions. Both colors appeared on the first snapshot request.

After 2.11 seconds with no capture requests, a fresh socket connection rediscovered the same chat-scoped tab. Its listing reported no active tab and `visible: false`. The third JPEG matched the green sample. The textarea value and per-load marker matched across all three captures, and the source served the document once. A separate Chromium lease on dev-local port 8341 decoded the three downloaded JPEGs and reproduced all three dimensions and RGB samples. [Mac probe run at e20db61d](https://github.com/kenotron-ms/chiso/actions/runs/53281302400)

This supports pulling snapshots from the existing WKWebView while viewers are subscribed. The next step is to connect that source to the chat viewer and stop polling when its last subscriber leaves. The probe used the native adapter’s selector-based automation. Native controller arbitration, physical input, coordinate mapping after resize and sustained frame cadence still need verification.

## Passive Mac tabs in the shared toolbar

The toolbar lists existing chat-owned WKWebViews under “Mac browser”. MCP and the viewer use the same native tab ID. One capture loop per viewed tab requests a JPEG from the existing view, then waits 250 ms. Viewers share the latest frame and fit it independently. The last disconnect cancels the loop. Native tabs currently show “View only”.

Two shared Chromium leases on Intel macOS 26.7.3 observed the same background WKWebView at 1399 × 899 through dev-local on port 8341. Both saw red (190, 48, 72), then green (41, 124, 80). After the desktop closed, the phone saw blue (68, 104, 188). A second chat's subscription closed with code 1008. After the phone closed, the native socket count held at 13 snapshot requests for 1.8 seconds. A fresh CLI lease reopened the same blue tab. The document served once, its load marker and typed draft matched, and native discovery still reported no selected tab. Server logs recorded two capture starts and stops, one pair for the concurrent viewers and one for reattachment. [Intel Mac run at 22ea1534](https://github.com/kenotron-ms/chiso/actions/runs/53284715294)

In a separate Linux regression pass, the toolbar created two Chromium tabs and MCP listed both. Each loaded once. The 501 px desktop and 390 px phone toolbars had zero horizontal overflow. Go build, Go vet and frontend check:fast passed. These checks used dev-local authentication, an inert inference adapter and emulated phone dimensions. Native viewer control and remote-host discovery remain open.

## First frame from a hidden Chromium tab

On Chrome 152, a fully loaded background tab reproduced the stall at `f5f509b7`. The passive viewer sent its frame request and received its controller state. After 7.8 seconds its canvas was still hidden. The CDP pipe recorded a screencast start, a hidden visibility event and zero frames. A single screenshot request on the same target caused the compositor to emit a screencast frame with its normal input geometry. The shared capture now requests a surface read while Chromium reports the tab hidden, with at least 250 ms between a completed read and the next request. The last viewer disconnect stops both capture operations.

On two fresh dev-local fixtures at port 8341, the first visible canvas sample matched the source background within JPEG rounding, RGB (30, 59, 89). From the Browser click it took 63.5 ms at viewer DPR 1 and 45.9 ms at DPR 2. Reattachment took 39.5 and 54.8 ms respectively from opening the viewer socket. Each document loaded once. Each tab retained its ID across three capture starts and stops, including a separate Playwright CLI viewer. Neither source reported a document visibility change.

The DPR 2 viewer received a 780 × 493 frame from a 780 × 493 CSS source at DPR 1. After takeover it received 526 × 779 pixels for 526 × 779 CSS pixels. High-density source rendering remains open. A separate background tab retained a typed draft through desktop resize, phone takeover and reconnect. All twelve corner clicks reached their labeled targets at 501 × 779, 526 × 659 and 390 × 763. These runs used Linux Chromium, an inert inference adapter and emulated viewer dimensions.

## Controller display density on Chromium

The controller sends its DPR with its CSS viewport size. The server limits each backing surface to 4,194,304 pixels and the requested DPR to 0.5–4. The viewer receives CSS frame geometry separately from the JPEG and maps input through the fitted image rectangle. The source keeps its last CSS layout when the capture session detaches and DPR returns to 1.

During the Linux probe Chromium emitted both 501-wide and 1002-wide screencast metadata for one 501 CSS-pixel pane at DPR 2. A hidden-tab screenshot can temporarily rescale the widget. The adapter sets the backing bounds and display transform together and serializes the surface read with resize. [Chromium screenshot handling](https://raw.githubusercontent.com/chromium/chromium/main/content/browser/devtools/protocol/page_handler.cc) · [Chromium device emulation](https://raw.githubusercontent.com/chromium/chromium/main/content/browser/devtools/protocol/emulation_handler.cc)

On fresh dev-local, the static background tab painted its first visible sample, RGBA (211, 70, 60, 255), 46.6 ms after opening Browser. At 501 × 779 CSS, takeover from DPR 1 to DPR 2 changed the decoded frame from 501 × 779 to 1002 × 1558. Resizing to 390 × 763 CSS produced 780 × 1526. All twelve trusted corner clicks hit their labels within one CSS pixel. The passive desktop fitted the phone-controlled frame at 398.18 × 779 with zero horizontal overflow. A 2048-square request at DPR 20 decoded at 2048 square. A 1500 × 1100 request at DPR 3 decoded at 2390 × 1753.

The source kept its MCP ID, draft, 390 × 763 CSS layout and scroll position through reattachment. Each viewer group released capture, with three starts and stops and one document request including the separate CLI pass. At DPR 2 a 46 CSS-pixel viewer wheel event scrolled the source element by 46 pixels. Chromium exposed a smaller delta of 11.51 to its DOM wheel listener, a limitation for pages that implement custom scrolling. Device densities and phone dimensions were emulated in Linux Chromium.

A second fresh fixture with the source in the foreground painted its first matching pixel in 47.5 ms and passed the same takeover, resize, corner, scroll, budget and reconnect checks.

Go build, Go vet and frontend check:fast passed on the candidate. Android automation assets stayed in place.

## MCP page actions on a toolbar-created Chromium tab

Chromium and the desktop companion share the DOM/ARIA inspection tree, element-ref formatting, typing behavior and bounded evaluation result format. Chromium runs inspection and typing in an isolated JavaScript world. Explicit evaluation runs in the page world. The server orders each admitted action against viewer takeover on that tab. While a viewer holds control, inspection remains available and type and evaluate return HTTP 409.

On two fresh Linux dev-local fixtures, the toolbar and stdio MCP identified the same tab. Inspection returned `e1 textbox "Review draft"`. Typing through that ref changed the empty textarea to `Shared draft · 058dbb` and painted green in the passive viewer. After takeover, both attempted MCP mutations received 409. After release, MCP appended ` ✓` and a second viewer showed the complete draft on blue. Each fixture recorded two input events, one document request and the same load marker across viewer replacement. Another chat received 404 for all three actions.

On the second fixture the viewer sent a takeover while an admitted async evaluation awaited a fixture response. The UI still lacked the Release action 180 ms later. After the response, the evaluation returned the load marker and the toolbar acknowledged takeover. A subsequent same-document URL change expired the old ref. Evaluation accepted a 65,536-byte JSON value, rejected a larger string and a DOM node with structured errors, and ran a body that threw a SyntaxError exactly once.

Both passes used the no-auth dev-local configuration and an inert inference adapter. The independent CLI viewer logged the fixture's existing settings render error. Go build, Go vet and frontend check:fast passed. This Linux slice leaves native viewer control, sustained WKWebView frame cadence and remote hosts open.

The local ARM64 Android development APK contained the same 13,921-byte script at `assets/native/browser-automation.js` as the baseline. The Android Linux image build context included the shared module and its embedded script. APK inspection covered packaging. Android device input and a new Mac run were outside this check.

## Animation and coordinate input on an unselected WKWebView

On Intel macOS 26.7.3, a fresh chat owned one background WKWebView. Its page encoded a requestAnimationFrame counter in black and white bands. Over 5.032 seconds the passive desktop canvas drew 17 snapshots at 1399 × 899. Gaps between draws ranged from 257.3 to 378.7 ms (median 278.3 ms). Every frame decoded to zero. The source reported hidden visibility and zero callbacks. A foreground Linux Chromium control using the same fixture and decoder recorded 300 callbacks and 301 distinct draws in five seconds. [Exact Mac run at 104baada](https://github.com/kenotron-ms/chiso/actions/runs/53289296197)

A build-only probe delivered one AppKit mouse down/up pair directly to the retained WKWebView. The page received trusted mousedown, mouseup and click events at (332, 248) on the labeled button, with one click. The native active ID stayed empty and visibility stayed false. Desktop and phone-width viewers still showed explicit background-color changes. After both viewers left, the snapshot count held at 31 for 1.8 seconds. A fresh CLI lease recovered the same tab, load marker and unsaved draft after one document request. The probe used no-auth dev-local, a fixture inference adapter and emulated phone dimensions. [Downloaded run artifact](https://github.com/kenotron-ms/chiso/actions/runs/53289296197/artifacts/18462741765)

The next Mac experiment should test whether keeping the unselected view attached and drawable behind the foreground surface allows its animation to advance without changing foreground selection or input. End-to-end pointer control from the chat viewer still needs controller arbitration and verification.

## Background-created Chromium tabs at DPR 2

Each managed tab opens in its own headless Chromium window within the chat's existing browser process and profile. This lets two documents paint concurrently while each Chiso viewer keeps its own selection. The source window lives with the document. The screencast runs only while subscribed.

Fresh Linux dev-local fixtures ran the same twelve single-character edits through the chat utility at 512 × 512 CSS pixels, with source and viewer DPR 2 and 1024 × 1024 decoded frames. Each edit arrived exactly once. Timings include input dispatch and sampling the viewer canvas. The first two edits warmed up the path.

| Chrome 152 fixture | Median of last ten (range), ms | Source animation callbacks | Viewer color samples |
| --- | ---: | ---: | ---: |
| Shared source window, f412d00e | 261.1 (27.1–292.1) | 40 | 32 |
| Separate source window | 43.4 (27.0–44.3) | 181 | 165 |
| Separate windows, second tab also viewed | 42.3 (23.6–44.8) | 181 | 165 |

The source animated for three seconds. The viewer counted the initial color and each subsequent change over 3.4 seconds. The two-tab trace recorded 204 screencast frames across the run and zero screenshot requests. Creating the second background tab preserved the first viewer's selected tab and chat. Opening Browser showed the static source pixel before takeover at 90.8, 92.3 and 39.6 ms respectively.

At 440 × 536 CSS pixels, trusted clicks reached (1, 1), (438, 1), (1, 534) and (438, 534) on their labeled targets. Reattachment retained the tab ID, load marker and twelve-character draft after one document request. The measured tab recorded three capture starts and stops including a separate CLI viewer. These fixtures used an inert inference adapter and emulated DPR. Native Mac motion and viewer input remain separate qualification work.

## A drawable WKWebView beneath a focused native tab

On Intel macOS 26.7.3, the qualification build kept the chat-owned WKWebView beneath an equally sized, selected WKWebView in the same window. The source stayed in its original sibling position. Revealing it once produced three animation callbacks in five seconds, then its painted counter held at 8 for 4.89 seconds. The foreground utility sends a native layout every 800 ms, which hid the source again. [Initial Mac run](https://github.com/kenotron-ms/chiso/actions/runs/53292018499)

Keeping the covered view drawable across those layout calls produced 150 source callbacks in 5.002 seconds. The passive chat viewer showed 19 distinct counter values including its initial frame. The 18 subsequent paints all advanced. Gaps between changes ranged from 260.6 to 291.3 ms, with a 264.2 ms median. The selected tab kept its focused field throughout. A macOS key pair sent to the app during capture produced a trusted `b` and changed the field from `a` to `ab` with zero blur events. [Mac run at 7c99d6fe](https://github.com/kenotron-ms/chiso/actions/runs/53293573230)

After the last viewer left, the source reported hidden and the native snapshot count held at 35 over 1.8 seconds. A fresh Playwright CLI lease reopened the same blue tab, with its original load marker and “Shared unsaved Mac draft”. The document loaded once across two capture starts and stops. Go build, Go vet and frontend check:fast passed. [Inspected artifact](https://github.com/kenotron-ms/chiso/actions/runs/53293573230/artifacts/18465310053)

The presentation code is confined to the CI overlay. This establishes source animation with a focused, covering sibling. The current snapshot interval still limits the viewer to roughly four updates per second. A native adapter also needs a drawable presentation when the local user closes or switches the covering pane.

## Native capture with the local Browser pane closed

The shared capture now holds an IPC connection that keeps its existing WKWebView drawable. When the local pane is closed, that view has zero opacity and yields local input. The first Mac run exposed a closed drawer that still reported its retained viewport as visible. The drawer now withdraws its native layout on close. [Initial Mac run](https://github.com/kenotron-ms/chiso/actions/runs/53295995440)

Intel macOS 26.7.3 ran `6cdb41c5` without the CI overlay. The selected native field received a trusted `b` and changed from `a` to `ab` with zero blur events. After the user action closed Browser, the chat composer received `c`. With the pane closed for 5.016 seconds, the unselected source ran 137 animation callbacks. The passive viewer painted 17 distinct counter values including its starting frame. The median gap between changes was 267.1 ms and the longest unchanged interval was 676.7 ms. [Mac qualification](https://github.com/kenotron-ms/chiso/actions/runs/53298263055)

The last disconnect hid the source and the snapshot count held at 48 for 1.8 seconds. A fresh CLI viewer recovered the same blue tab, load marker and unsaved draft with one document request. The native key events were posted by the CI helper. Remote viewer input on Mac remains unqualified. [Inspected artifact](https://github.com/kenotron-ms/chiso/actions/runs/53298263055/artifacts/18467085374)

Go build, Go vet and frontend check:fast passed. The fresh Linux regression painted its static first frame in 41.1 ms, delivered twelve edits once each at DPR 2, hit all four corners after resize and retained its draft across reconnect.

## Exclusive primary clicks on a shared Mac tab

The native adapter owns control of each retained WKWebView. A viewer sends a fitted-frame coordinate and its ownership generation. The adapter checks the capture lease and generation before delivering one AppKit mouse pair to that view. The local tab toolbar can reclaim or release control.

Intel macOS 26.7.3 exercised `a0c285b8`. The desktop viewer targeted (174.67, 226.88) CSS in a 526 × 812 source. The button received one trusted press, release and click at (174, 226). The other native tab retained focus, received a trusted `b` and changed from `a` to `ab` without a blur. Desktop and phone-width toolbars agreed on Viewer 1, Viewer 2, No controller and Mac user, each with zero horizontal overflow. Late clicks, including one from an earlier generation of the same socket, added no events. Closing the displaced desktop left local control intact. [Mac run](https://github.com/kenotron-ms/chiso/actions/runs/53301778864)

After the last viewer closed, snapshot requests held at 87 for 1.8 seconds. A fresh CLI viewer recovered the same tab, load marker and unsaved draft after one document request. The app used an isolated fixture chat matching the dev-local owner ID, emulated phone dimensions and helper-posted local keys. Native viewer dragging, wheel, text entry and viewport resizing remain open. [Inspected artifact](https://github.com/kenotron-ms/chiso/actions/runs/53301778864/artifacts/18466729785)

Go build, Go vet and frontend check:fast passed. On Linux the final static page painted in 39.7 ms. The 512 × 512 CSS pane at DPR 2 decoded to 1024 × 1024, delivered all twelve edits once, and hit four corners after resize. Reattachment preserved the document. The reconstruction trial retains its prior evaluator-exposure limitation.

## Drag and wheel on the retained Mac tab

The native view tracks the held button for one controller generation. Ownership changes release it outside the view. Viewer coordinates and wheel distances scale to the fitted source. On Intel macOS 26.7.3, candidate `64838b1a` selected “Select these exact words” through the desktop viewer. A 96-pixel viewer wheel produced a trusted pixel-mode delta of 101 on `#scrollBody` at (83, 575). The element settled at scrollTop 101. [Mac run](https://github.com/kenotron-ms/chiso/actions/runs/53307300087)

Mid-drag takeover, revoked capture, Release and disconnect each produced a trusted mouseup at (−1, −1). The displaced viewer’s late input left the counter alone. The phone-width successor moved with zero buttons and tapped the counter once at (174, 226). The other native tab kept focus and received the helper’s trusted `b`. Snapshot requests held at 63 over a 1.8-second pause. A fresh CLI viewer recovered the same tab, marker and draft after one load. Phone touch was emulated. [Inspected artifact](https://github.com/kenotron-ms/chiso/actions/runs/53307300087/artifacts/18470425972)

WebKit reported DOM `buttons=0` even during the selecting drag. Cancellation also dispatched a click to an unlabelled target outside the pressed button. Pages that handle their own drags or document-wide clicks can observe both differences. In the Linux regression, Chromium delivered the outside release to a fixture button exactly at the top-left corner and clicked it when the press began there. Ordinary resized corner clicks, Retina rendering and draft retention passed. Go build, Go vet and frontend check:fast passed. Native viewer keyboard and IME remain open.

## Canceling a Chromium press

At `d194723c`, losing capture or transferring control during a top-left press each activated the button once and dispatched one document click. The viewer now checks capture on pointer-up as well as movement. Under the controller lock, the adapter clears Chromium’s pending click, releases frame capture with a no-button move, then sends mouse-up outside the viewport. The reset briefly changes the source’s pointer capabilities. A source media-query listener observed the change and restoration. [Blink mouse-state reset](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/inspector/dev_tools_emulator.cc)

Two fresh Linux dev-local runs delivered zero button activations and zero document clicks for each interruption, including capture loss followed immediately by pointer-up. The successor moved with `buttons=0`, clicked the same corner once and selected “Select these exact words”. Same-origin and cross-origin frame buttons also received zero cancellation clicks. Their cleanup mouse-up landed in the parent document.

Spacing the canvas away from the divider and toolbar on touch-capable viewers let all four emulated taps reach the intended buttons at 512 × 512 and 390 × 735 CSS pixels. The phone toolbar had zero horizontal overflow. Reattachment returned the original tab and load marker after one document request per run. Physical touch and native Mac cancellation remain unqualified by this pass.

### Cancelled Mac viewer presses

The retained WKWebView receives a mouse-up at a reserved off-display screen coordinate when a viewer loses a press. A document-start listener in the isolated content world consumes the resulting marked click before page listeners or default activation. Page handlers still receive the original press and the cleanup mouse-up.

On Intel macOS 26.7.3, candidate `b36c8d46` recorded zero button activations and zero document clicks for each interruption: capture loss before movement, takeover during a drag, Release and disconnect. The former controller's late release added zero source events. The successor's first move had `buttons=0`, its deliberate tap activated the same button once at (174, 226), and its drag selected “Select these exact words”. The separate native field kept focus and the value `ab`. Reattachment retained the tab ID, load marker and unsaved draft across one document request and two capture starts and stops. The phone used emulated touch. The fixture exercised a top-level WKWebView document. [Intel Mac run](https://github.com/kenotron-ms/chiso/actions/runs/53311085321) and [inspected artifact](https://github.com/kenotron-ms/chiso/actions/runs/53311085321/artifacts/18471214559).

The Linux regression also recorded zero activations and zero document clicks for capture loss and takeover, one deliberate activation and all four phone-width corner hits. Go build, Go vet and frontend check:fast passed.

### Editing a retained Mac tab

The controlling viewer sends edits to the existing WKWebView through its AppKit text input client. The control generation scopes both edits and marked text. The Wails window declines first-responder requests from viewer-controlled or capture-only browser views so the local editor keeps receiving keystrokes. This path handles text editing commands. Page-level keyboard shortcuts remain an open input case.

On Intel Mac, candidate `34dc9f9d` typed `draft` into an empty textarea. ArrowLeft moved the caret to 4, Backspace produced `drat` at 3, and End returned it to 4. Pasting from the desktop viewer clipboard produced two lines, “drat café” and “second line”, at caret 21. The Chromium viewer used CDP to compose `ni` at 23 and commit `你` at 22. WebKit reported a trusted composition end. Phone-width takeover removed the next candidate `pending` (29 → 22). The successor appended `!` at 23. Late commits from the former generation left both the value and caret intact. [Intel Mac qualification](https://github.com/kenotron-ms/chiso/actions/runs/53317332797)

The separate native field received a helper-posted `b`, changed from `a` to `ab` and recorded zero blur events. A fresh CLI viewer reattached to the same tab. The load marker and two-line draft ending in `你!` survived, with one document request and two capture starts and stops. The Linux regression and required static checks passed. The phone viewport and IME were emulated. Physical keyboards and IME candidate selection remain unqualified. [Inspected artifact](https://github.com/kenotron-ms/chiso/actions/runs/53317332797/artifacts/18474731356)

### Resizing the retained Mac tab

A capable Mac tab now uses the controlling viewer’s content size. The native adapter checks the viewer, capture lease and control generation before changing the WKWebView frame. Each snapshot carries its view dimensions in points. The viewer waits for matching geometry before sending pointer input. A container fits the same view inside the native pane when the Mac user selects it.

Intel Mac candidate `e7920dd3` delivered trusted clicks to TL, TR, BL and BR at all three measured sizes. Source CSS and decoded pixel dimensions matched in this run. [Native qualification](https://github.com/kenotron-ms/chiso/actions/runs/53320542846)

| Controller | Source and frame | TL | TR | BL | BR |
| --- | --- | --- | --- | --- | --- |
| Desktop | 501 × 779 | 1, 1 | 498, 1 | 1, 777 | 498, 777 |
| Resized desktop | 401 × 649 | 1, 2 | 398, 2 | 1, 647 | 398, 647 |
| Phone-width | 390 × 735 | 2, 2 | 388, 2 | 2, 733 | 388, 733 |

The passive desktop fitted the phone frame at 400.5 × 754.79 in a 400.5 × 794 pane. Its stale 601 × 441 resize left the phone layout intact. The focused native field received the helper-posted `b` with zero blur events. Snapshot requests held at 118 over 1.8 seconds after disconnect. A fresh CLI viewer recovered the same tab, marker and two-line draft ending in `你!` after one document request. During the later local selection and takeover sequence, WebKit also reported an intermediate 390 × 734 layout. The twelve corner measurements cover the three tabled sizes. Phone dimensions were emulated. [Inspected artifact](https://github.com/kenotron-ms/chiso/actions/runs/53320542846/artifacts/18475956238)

The Linux regression decoded 1024 × 1024 at 512 × 512 CSS and DPR 2, delivered twelve edits once each, hit all four resized corners and preserved the draft across reconnect. Go build, Go vet and frontend check:fast passed. Remote host discovery remains open.

### Browser discovery over SSH

At `eebb34a4`, the home browser connected to a disposable Debian SSH peer running the candidate and created a chat there. Reading that chat through the configured SSH route returned HTTP 200 and the peer's project path. Stdio MCP on the peer reported `canCreate: true` for `local-chromium`, created one tab and listed it under the same chat ID. The static document loaded once.

Requesting that chat's browser listing through the same route returned **403 Chat unavailable**. The peer's `chat-connect` helper authenticates forwarded requests with a local bearer. The browser handler admits same-origin human requests or chat-scoped local automation, and rejects this authenticated bridge request. Discovery stopped before the home viewer could obtain a tab ID or request a frame.

After the home browser disconnected the machine, listing returned **409 remote host is not connected**. A fresh Playwright CLI viewer confirmed the same response. Peer MCP still listed the original tab ID. The next change to qualify is read-only discovery through the authenticated SSH chat bridge, preserving machine, chat, browser host and tab identity. Streaming over that route remains unmeasured.

The peer now admits the authenticated human chat bridge to the tab-list GET. The selected SSH machine identifies the peer, and the peer resolves the owning chat and returns its existing browser host and tab IDs. This reuses the browser that holds the live document.

On a fresh dev-local at port 8341 and a disposable Debian peer, stdio MCP created one Chromium tab. The home browser's routed GET returned **200** and matched the complete MCP listing, including `local-chromium`, the chat and tab IDs, and `canCreate: true`. A second peer chat returned an empty list. The scoped home agent's GET and the human browser's command POST returned **403**. The viewer WebSocket failed to open. After disconnect, a separate Playwright CLI lease confirmed **409** while peer MCP still listed the original tab. The document loaded once.

The fixture used pinned-host-key SSH, loopback dev authentication and an inert inference adapter. Go build, Go vet and frontend check:fast passed. A remote viewer relay and remote toolbar creation remain open.

### Viewing a peer tab over SSH

The home server authenticates the viewer and checks its origin before upgrading the tab-specific route. Go’s reverse proxy carries the WebSocket over the existing SSH chat connection. Removing the machine closes its open viewers. The peer owns the tab, capture and controller throughout.

On a fresh Linux dev-local and Debian SSH peer, the home browser negotiated `chiso-browser-control.v2` and drew the first frame in 202.3 ms from socket construction, before takeover. The 780 × 493 frame’s center was RGB (30, 59, 89) for a static (30, 60, 90) source. A second chat received close code 1008. After takeover, peer MCP evaluation returned 409. Disconnect closed the viewer with code 1006 and stopped peer capture. Explicit reconnect drew the same tab in 203.0 ms and recovered its document marker and draft, “SSH unsaved 832b49”. The peer served the document once and logged three capture starts and three stops, including a separate Playwright CLI viewer.

The streaming run used dev-local authentication and an inert inference adapter. In a separate auth-enabled DTU check, a signed-out upgrade returned 401. A valid PAM session reached the disconnected-machine check (409) with the configured origin and received 403 with a different origin. This slice exercised the relay directly from a browser. Remote toolbar selection and creation remain open. The reconstruction has prior evaluator exposure to the final design.

### Existing tabs in an SSH chat

Reuse the shared viewer and address the existing document by machine, chat, browser host and tab. Browserless can embed a page, but its interaction mode belongs to the page’s current link. Neko supports takeover and release at room scope. The SSH peer already arbitrates control for each tab and can keep its document alive after all viewers leave. The toolbar now shows the peer and controller. Remote creation still requires a command route. [Browserless Live URL](https://docs.browserless.io/baas/monitor-sessions/embedding-live-url) · [Neko room control](https://neko.m1k1o.net/docs/v3/api)

On a fresh Linux dev-local and disposable Debian SSH peer, the desktop and phone-width utilities selected the same peer MCP tab. Both sampled RGB (30, 59, 89) from the 780 × 493 passive frame. The toolbars fitted at 501 and 390 CSS pixels with zero horizontal overflow. Both showed Viewer 1 during desktop control. After release, peer MCP read “Written through the SSH viewer”.

Switching both viewers to a second chat stopped capture. A delayed successful listing from the first chat was canceled and the second chat stayed empty. Reopening recovered the same tab, load marker and draft after one document request. Including a separate Playwright CLI viewer, the peer recorded three capture starts and three stops. The run used pinned-key SSH, loopback dev-local authentication, an inert inference adapter and an emulated phone viewport.

### Opening a tab on a connected SSH peer

The toolbar uses the peer's Chromium capability and a separate creation capability negotiated by the SSH chat route. The home server checks the human request and its origin. For a bridged browser command, the peer admits only `new_tab` in the addressed chat.

In two fresh runs, desktop and phone-width viewers opened the same passive 780 × 493 frame and peer-local MCP listed the same tab. Each run produced one tab and one document load. When the fixture discarded the successful creation response, the toolbar recovered the tab with one GET after the single POST. The second chat remained empty. A scoped agent, a mismatched origin and six other POST actions received 403.

The previous read-only peer and a current peer with Chromium unavailable both showed zero New tab buttons. The checks used Linux dev-local, a pinned-key Debian SSH peer, loopback no-auth and emulated phone width. The independent CLI viewer also saw the tab and logged the existing fixture-related chat settings render error.
