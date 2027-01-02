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
            NSApp.terminate(nil)
        } catch { fatalError(error.localizedDescription) }
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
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
window.center()
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
let screen = window.screen!
let mode = CGDisplayCopyDisplayMode(CGMainDisplayID())!
try save("display.json", ["pixelWidth": mode.pixelWidth, "pixelHeight": mode.pixelHeight,
                          "logicalWidth": mode.width, "logicalHeight": mode.height,
                          "modeRefreshHz": mode.refreshRate, "screenMaximumFPS": screen.maximumFramesPerSecond,
                          "backingScale": screen.backingScaleFactor, "screenRecordingAccess": CGPreflightScreenCaptureAccess()])
view.loadHTMLString(html, baseURL: nil)
DispatchQueue.main.asyncAfter(deadline: .now() + 65) { exit(2) }
app.run()
