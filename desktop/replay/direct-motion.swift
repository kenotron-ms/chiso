// Visible, unstreamed WKWebView control on the disposable Intel runner.
import AppKit
import WebKit

let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let html = try String(contentsOf: output.appendingPathComponent("direct.html"), encoding: .utf8)
func save(_ name: String, _ object: Any) throws {
    try JSONSerialization.data(withJSONObject: object).write(to: output.appendingPathComponent(name), options: .atomic)
}

final class DirectWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}

final class Probe: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        do {
            try save("source.json", message.body)
            #if DISPLAY_OBSERVER
            observer.finish()
            #endif
            NSApp.terminate(nil)
        } catch { fatalError(error.localizedDescription) }
    }

    @MainActor
    private func bracketWindowCapture(_ view: WKWebView) async throws {
        let sourceWindow = view.window!
        sourceWindow.makeFirstResponder(view)
        var keyLosses = 0
        let token = NotificationCenter.default.addObserver(forName: NSWindow.didResignKeyNotification,
                                                           object: sourceWindow, queue: .main) { _ in keyLosses += 1 }
        defer { NotificationCenter.default.removeObserver(token) }
        _ = try await view.evaluateJavaScript("""
            document.querySelector('#draft').focus();
            window.focusLosses = 0;
            window.addEventListener('blur', () => window.focusLosses++);
            true
            """)
        let read = "({id: window.counter, focused: document.hasFocus(), field: document.activeElement.id, " +
                   "blurs: window.focusLosses, width: innerWidth, height: innerHeight, dpr: devicePixelRatio})"
        let first = try await view.evaluateJavaScript(read)
        try save("window.json", ["window": sourceWindow.windowNumber, "pid": ProcessInfo.processInfo.processIdentifier,
                                 "key": sourceWindow.isKeyWindow, "source": first, "t": Date().timeIntervalSince1970 * 1000])
        let done = output.appendingPathComponent("read-source").path
        let deadline = Date().addingTimeInterval(45)
        while !FileManager.default.fileExists(atPath: done) && Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        let last = try await view.evaluateJavaScript(read)
        try save("source-after.json", ["source": last, "key": sourceWindow.isKeyWindow, "keyLosses": keyLosses,
                                       "t": Date().timeIntervalSince1970 * 1000])
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            #if DISPLAY_OBSERVER
            Task { @MainActor in
                do {
                    try await observer.start(window: window, screen: screen, id: target)
                    // Independent source reads bracket a presample of moving display pixels.
                    let first = try await view.evaluateJavaScript("window.counter")
                    let lo = Date().timeIntervalSince1970 * 1000
                    try await Task.sleep(nanoseconds: 500_000_000)
                    let hi = Date().timeIntervalSince1970 * 1000
                    let last = try await view.evaluateJavaScript("window.counter")
                    try save("bracket.json", ["before": first, "after": last, "lo": lo, "hi": hi])
                } catch {
                    try? save("observer-error.json", ["error": String(describing: error)])
                }
                // Retain source cadence even if screen recording could not start.
                view.evaluateJavaScript("window.armMotion()", completionHandler: nil)
            }
            #else
            if CommandLine.arguments.contains("--preflight") {
                Task { @MainActor in
                    do { try await self.bracketWindowCapture(view) }
                    catch {
                        try? save("source-error.json", ["error": String(describing: error)])
                        exit(1)
                    }
                    NSApp.terminate(nil)
                }
                return
            }
            // Bracket a single compositor read before arming the measured window.
            view.evaluateJavaScript("window.counter") { before, _ in
                let capture = Process()
                capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
                capture.arguments = ["-x", "-o", "-l", String(view.window!.windowNumber),
                                     output.appendingPathComponent("direct.png").path]
                try? capture.run()
                if capture.isRunning { capture.waitUntilExit() }
                view.evaluateJavaScript("window.counter") { after, _ in
                    try? save("sample.json", ["before": before ?? NSNull(), "after": after ?? NSNull(),
                                              "keyWindow": view.window!.isKeyWindow,
                                              "visible": view.window!.occlusionState.contains(.visible)])
                    view.evaluateJavaScript("window.armMotion()")
                }
            }
            #endif
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = Probe()
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
config.userContentController.add(delegate, name: "finished")
let rect = NSRect(x: 0, y: 0, width: 1280, height: 800)
let view = WKWebView(frame: rect, configuration: config)
view.navigationDelegate = delegate
let window = DirectWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = view
#if DISPLAY_OBSERVER
let observer = DisplayObserver()
let target = UInt32(CommandLine.arguments[2])!
func screenID(_ s: NSScreen) -> UInt32 {
    (s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
}
guard let intended = NSScreen.screens.first(where: { screenID($0) == target }) else {
    try save("placement-error.json", ["target": target, "screens": NSScreen.screens.map(screenID)])
    exit(3)
}
window.setFrameOrigin(NSPoint(x: floor(intended.frame.midX - rect.width / 2),
                              y: floor(intended.frame.midY - rect.height / 2)))
#else
window.center()
#endif
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
let screen = window.screen!
#if DISPLAY_OBSERVER
try save("placement.json", ["target":target, "actual":screenID(screen), "screen":NSStringFromRect(screen.frame),
                           "window":NSStringFromRect(window.frame), "scale":screen.backingScaleFactor])
guard screenID(screen) == target, screen.frame.contains(window.frame), screen.backingScaleFactor == 1 else { exit(3) }
let mode = CGDisplayCopyDisplayMode(target)!
#else
let mode = CGDisplayCopyDisplayMode(CGMainDisplayID())!
#endif
try save("display.json", ["pixelWidth": mode.pixelWidth, "pixelHeight": mode.pixelHeight,
                          "logicalWidth": mode.width, "logicalHeight": mode.height,
                          "modeRefreshHz": mode.refreshRate, "screenMaximumFPS": screen.maximumFramesPerSecond,
                          "backingScale": screen.backingScaleFactor, "screenRecordingAccess": CGPreflightScreenCaptureAccess()])
view.loadHTMLString(html, baseURL: nil)
DispatchQueue.main.asyncAfter(deadline: .now() + 65) { exit(2) }
app.run()
