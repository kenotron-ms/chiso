import AppKit
import ApplicationServices

let args = CommandLine.arguments
if args[1] == "wide-display" || args[1] == "display-info" {
    let display = CGMainDisplayID()
    let modes = CGDisplayCopyAllDisplayModes(display, nil) as? [CGDisplayMode] ?? []
    let candidates = modes.filter { $0.width >= 1600 && $0.width <= 2560 && $0.height >= 900 && $0.height <= 1600 }
    var result: [String: Any] = ["modes":modes.map { ["width":$0.width,"height":$0.height] }]
    if args[1] == "wide-display", let mode = candidates.sorted(by: { $0.width > $1.width }).first {
        var configuration: CGDisplayConfigRef?
        let begin = CGBeginDisplayConfiguration(&configuration)
        result["beginModeResult"] = begin.rawValue
        if begin == .success {
            let configure = CGConfigureDisplayWithDisplayMode(configuration, display, mode, nil)
            result["configureModeResult"] = configure.rawValue
            if configure == .success {
                // The helper exits before the app starts; keep the mode for
                // this disposable runner's login session, not just this PID.
                result["setModeResult"] = CGCompleteDisplayConfiguration(configuration, .forSession).rawValue
            } else {
                CGCancelDisplayConfiguration(configuration)
            }
        }
    }
    result["width"] = CGDisplayPixelsWide(display)
    result["height"] = CGDisplayPixelsHigh(display)
    print(String(data:try! JSONSerialization.data(withJSONObject:result), encoding:.utf8)!)
    exit(0)
}

guard AXIsProcessTrusted(), CGPreflightPostEventAccess(),
      let app = NSRunningApplication.runningApplications(withBundleIdentifier: "io.ampbox.muxterm.desktop").first else {
    fatalError("Disposable Mac preview observation needs the app and Accessibility permission")
}
let application = AXUIElementCreateApplication(app.processIdentifier)
var value: CFTypeRef?
AXUIElementCopyAttributeValue(application, kAXWindowsAttribute as CFString, &value)
let accessibilityWindows = value as? [AXUIElement] ?? []
guard let window = accessibilityWindows.first(where: {
    var title: CFTypeRef?
    AXUIElementCopyAttributeValue($0, kAXTitleAttribute as CFString, &title)
    return (title as? String)?.lowercased() == "chiso"
}) else { fatalError("No native Chiso main window") }
if args[1] == "resize" {
    var size = CGSize(width: Double(args[2])!, height: Double(args[3])!)
    let result = AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!)
    guard result == .success else { fatalError("Window resize refused: \(result)") }
}
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
guard let info = windows.first(where: { ($0[kCGWindowOwnerPID as String] as? Int32) == app.processIdentifier && ($0[kCGWindowLayer as String] as? Int) == 0 }),
      let bounds = info[kCGWindowBounds as String] as? [String: Double],
      let id = info[kCGWindowNumber as String] as? Int else { fatalError("No on-screen native window") }
if args[1] == "drag" {
    _ = app.activate(options: [])
    let start = CGPoint(x: bounds["X"]! + Double(args[2])!, y: bounds["Y"]! + Double(args[3])!)
    let end = CGPoint(x: bounds["X"]! + Double(args[4])!, y: start.y)
    CGEvent(mouseEventSource:nil, mouseType:.mouseMoved, mouseCursorPosition:start, mouseButton:.left)?.post(tap:.cghidEventTap)
    CGEvent(mouseEventSource:nil, mouseType:.leftMouseDown, mouseCursorPosition:start, mouseButton:.left)?.post(tap:.cghidEventTap)
    for step in 1...12 {
        let point = CGPoint(x:start.x + (end.x - start.x) * Double(step) / 12, y:start.y)
        CGEvent(mouseEventSource:nil, mouseType:.leftMouseDragged, mouseCursorPosition:point, mouseButton:.left)?.post(tap:.cghidEventTap)
        Thread.sleep(forTimeInterval:0.02)
    }
    CGEvent(mouseEventSource:nil, mouseType:.leftMouseUp, mouseCursorPosition:end, mouseButton:.left)?.post(tap:.cghidEventTap)
}
if args[1] == "type-text" {
    _ = app.activate(options: [])
    AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    for unit in args[2].utf16 {
        var character = unit
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource:nil, virtualKey:0, keyDown:down) else { fatalError("No keyboard event") }
            event.keyboardSetUnicodeString(stringLength:1, unicodeString:&character)
            event.postToPid(app.processIdentifier)
        }
        Thread.sleep(forTimeInterval:0.015)
    }
}
let result: [String: Any] = ["windowID":id, "bounds":bounds]
print(String(data:try! JSONSerialization.data(withJSONObject:result), encoding:.utf8)!)
