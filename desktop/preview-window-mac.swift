import AppKit
import ApplicationServices

guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true" else {
    fatalError("Native preview helper requires a disposable GitHub Actions runner")
}

let args = CommandLine.arguments
if args[1] == "paint" {
    guard let data = FileManager.default.contents(atPath:args[2]), let bitmap = NSBitmapImageRep(data:data) else { fatalError("No native preview capture") }
    let scaleX = Double(bitmap.pixelsWide) / Double(args[7])!
    let scaleY = Double(bitmap.pixelsHigh) / Double(args[8])!
    let left = max(0, Int((Double(args[3])! + 12) * scaleX))
    let top = max(0, Int((Double(args[4])! + 8) * scaleY))
    let right = min(bitmap.pixelsWide, Int((Double(args[3])! + Double(args[5])! - 20) * scaleX))
    let bottom = min(bitmap.pixelsHigh, Int((Double(args[4])! + Double(args[6])! - 8) * scaleY))
    var buckets: [Int:Int] = [:]
    var samples: [(Double,Double,Double)] = []
    if right > left && bottom > top {
        for y in stride(from:top,to:bottom,by:2) {
            for x in stride(from:left,to:right,by:2) {
                guard let color = bitmap.colorAt(x:x,y:y)?.usingColorSpace(.deviceRGB) else { continue }
                let r=Double(color.redComponent), g=Double(color.greenComponent), b=Double(color.blueComponent)
                let bucket = (Int(r*31)<<10) | (Int(g*31)<<5) | Int(b*31)
                buckets[bucket,default:0] += 1
                samples.append((r,g,b))
            }
        }
    }
    let background = buckets.max(by:{$0.value < $1.value})?.key ?? 0
    let r=Double((background>>10)&31)/31, g=Double((background>>5)&31)/31, b=Double(background&31)/31
    let ink = samples.filter { max(abs($0.0-r),abs($0.1-g),abs($0.2-b)) > 0.22 }.count
    let result: [String:Any] = ["inkPixels":ink,"sampledPixels":samples.count,"backgroundBucket":background,
                              "imageWidth":bitmap.pixelsWide,"imageHeight":bitmap.pixelsHigh]
    print(String(data:try! JSONSerialization.data(withJSONObject:result),encoding:.utf8)!)
    exit(0)
}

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
