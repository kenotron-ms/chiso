import AppKit
import ApplicationServices

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else {
        return nil
    }
    return value
}

func findComposer(_ element: AXUIElement, depth: Int = 0) -> AXUIElement? {
    guard depth < 35 else { return nil }
    let role = attribute(element, kAXRoleAttribute) as? String
    if role == kAXTextFieldRole || role == kAXTextAreaRole {
        let names = [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXPlaceholderValueAttribute]
        if names.contains(where: {
            let label = attribute(element, $0) as? String ?? ""
            return label == "Message" || label.hasPrefix("Message ") || label == "Steer running turn"
        }) {
            return element
        }
    }
    for child in attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        if let found = findComposer(child, depth: depth + 1) { return found }
    }
    return nil
}

func hasText(_ element: AXUIElement, title: String, depth: Int = 0) -> Bool {
    guard depth < 35 else { return false }
    if [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].contains(where: {
        let value = attribute(element, $0) as? String ?? ""
        return value == title || value.hasPrefix(title + "\n")
    }) { return true }
    return (attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []).contains {
        hasText($0, title: title, depth: depth + 1)
    }
}

func findButton(_ element: AXUIElement, title: String, depth: Int = 0) -> AXUIElement? {
    guard depth < 35 else { return nil }
    if [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].contains(where: {
        let value = attribute(element, $0) as? String ?? ""
        return value == title || value.hasPrefix(title + "\n")
    }) {
        var actions: CFArray?
        if AXUIElementCopyActionNames(element, &actions) == .success,
           (actions as? [String])?.contains(kAXPressAction) == true {
            return element
        }
    }
    for child in attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        if let button = findButton(child, title: title, depth: depth + 1) { return button }
    }
    return nil
}

func describeFields(_ element: AXUIElement, depth: Int = 0) {
    guard depth < 35 else { return }
    let role = attribute(element, kAXRoleAttribute) as? String ?? ""
    if [kAXWindowRole, "AXWebArea", kAXTextFieldRole, kAXTextAreaRole].contains(role) {
        let labels = [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute]
            .compactMap { attribute(element, $0) as? String }
        let line = "Mac accessibility: \(role) \(labels)\n"
        FileHandle.standardError.write(Data(line.utf8))
    }
    for child in attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        describeFields(child, depth: depth + 1)
    }
}

func findNamedElement(_ element: AXUIElement, title: String, depth: Int = 0) -> AXUIElement? {
    guard depth < 35 else { return nil }
    if [kAXTitleAttribute, kAXDescriptionAttribute].contains(where: { attribute(element, $0) as? String == title }) { return element }
    for child in attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        if let found = findNamedElement(child, title: title, depth: depth + 1) { return found }
    }
    return nil
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func click(_ point: CGPoint) {
    for kind in [CGEventType.leftMouseDown, .leftMouseUp] {
        let event = CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: point, mouseButton: .left)
        event?.setIntegerValueField(.mouseEventClickState, value: 1)
        event?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.05)
    }
}

let args = CommandLine.arguments
if args[1] == "painted-popout" {
    guard let data = FileManager.default.contents(atPath: args[2]),
          let image = NSBitmapImageRep(data: data) else {
        fail("Could not read the native pop-out screenshot")
    }
    // Sample inside the foreground window, away from the native title bar and
    // Dock. A blank WebKit frame cannot contain both the chat surface and text.
    var dark = 0
    var light = 0
    for y in stride(from: image.pixelsHigh * 17 / 100, to: image.pixelsHigh * 85 / 100, by: 4) {
        for x in stride(from: image.pixelsWide * 16 / 100, to: image.pixelsWide * 84 / 100, by: 4) {
            guard let color = image.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB) else { continue }
            if max(color.redComponent, color.greenComponent, color.blueComponent) < 0.45 { dark += 1 }
            if min(color.redComponent, color.greenComponent, color.blueComponent) > 0.6 { light += 1 }
        }
    }
    guard dark > 1000, light > 10 else {
        fail("The native pop-out has not painted the chat surface and controls")
    }
    exit(0)
}
if args[1] == "screenshot" {
    guard let data = FileManager.default.contents(atPath: args[2]),
          let bitmap = NSBitmapImageRep(data: data), bitmap.pixelsWide > 100, bitmap.pixelsHigh > 100 else {
        fail("Browser screenshot has no usable viewport")
    }
    let samples = [0.2, 0.4, 0.6, 0.8]
    for fraction in samples {
        let x = Int(Double(bitmap.pixelsWide) * fraction)
        let y = bitmap.pixelsHigh / 2
        if let color = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB),
           color.blueComponent > 0.65, color.redComponent < 0.23, color.greenComponent < 0.48 {
            exit(0)
        }
    }
    fail("Browser screenshot did not show the background fixture’s blue viewport")
}

guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else {
    fail("The disposable Mac runner requires Accessibility and keyboard event permissions")
}
guard let app = NSRunningApplication.runningApplications(
    withBundleIdentifier: "io.ampbox.muxterm.desktop").first else {
    fail("Isolated Mac app is not running")
}
let application = AXUIElementCreateApplication(app.processIdentifier)
let windows = attribute(application, kAXWindowsAttribute) as? [AXUIElement] ?? []

func composerField() -> AXUIElement? {
    windows.lazy.compactMap { findComposer($0) }.first
}

func browserInputPoint(_ path: String) -> CGPoint? {
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
          let image = NSBitmapImageRep(data: data) else { return nil }
    let display = CGDisplayBounds(CGMainDisplayID())
    let scaleX = display.width / CGFloat(image.pixelsWide)
    let scaleY = display.height / CGFloat(image.pixelsHigh)
    for y in stride(from: 50, to: image.pixelsHigh / 2, by: 2) {
        var matchingStart: Int?
        for x in stride(from: 0, to: image.pixelsWide, by: 2) {
            let color = image.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB)
            let matches = color.map {
                $0.redComponent > 0.92 && (0.76...0.92).contains($0.greenComponent) && $0.blueComponent < 0.29
            } ?? false
            if matches {
                if matchingStart == nil { matchingStart = x }
            } else if let start = matchingStart {
                if CGFloat(x - start) * scaleX > 70 {
                    return CGPoint(x: display.minX + CGFloat(start + (x - start) / 2) * scaleX,
                                   y: display.minY + CGFloat(y + 5) * scaleY)
                }
                matchingStart = nil
            }
        }
    }
    return nil
}

switch args[1] {
case "widen-utility":
    guard let divider = windows.lazy.compactMap({ findNamedElement($0, title: "Resize right drawer") }).first,
          AXUIElementSetAttributeValue(divider, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success else { fail("Utility divider is not keyboard accessible") }
    for _ in 0..<12 {
        for down in [true, false] {
            CGEvent(keyboardEventSource: nil, virtualKey: 123, keyDown: down)?.postToPid(app.processIdentifier)
            Thread.sleep(forTimeInterval: 0.025)
        }
    }
case "card-caret":
    guard args.count >= 4,
          let control = windows.lazy.compactMap({ findButton($0, title: args[3]) }).first,
          let position = attribute(control, kAXPositionAttribute), let size = attribute(control, kAXSizeAttribute),
          let data = FileManager.default.contents(atPath: args[2]), let image = NSBitmapImageRep(data: data) else { fail("Card caret fixture is unavailable") }
    var origin = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &origin), AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else { fail("Card bubble bounds are unavailable") }
    let point = CGPoint(x: origin.x + dimensions.width / 2, y: origin.y + dimensions.height + 14)
    let display = CGDisplayBounds(CGMainDisplayID())
    func color(_ offset: CGFloat) -> NSColor? {
        let x = Int((point.x + offset - display.minX) / display.width * CGFloat(image.pixelsWide))
        let y = Int((point.y - display.minY) / display.height * CGFloat(image.pixelsHigh))
        guard x >= 0, y >= 0, x < image.pixelsWide, y < image.pixelsHigh else { return nil }
        return image.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB)
    }
    guard let ink = color(0), max(ink.redComponent, ink.greenComponent, ink.blueComponent) < 0.4,
          [-24.0, -20.0, 20.0, 24.0].filter({ offset in
              guard let background = color(CGFloat(offset)) else { return false }
              // The approved bubble/card shadows dim the native white page.
              // It must remain distinctly brighter than the caret itself.
              return min(background.redComponent, background.greenComponent, background.blueComponent) > 0.5 &&
                  max(background.redComponent, background.greenComponent, background.blueComponent) - min(background.redComponent, background.greenComponent, background.blueComponent) < 0.05
          }).count >= 3 else { fail("Caret lacks contrast against the shadowed native viewport at \(point)") }
    print("{\"x\":\(point.x),\"y\":\(point.y),\"nativeBackgroundConfirmed\":true}")
case "open-settings", "show-main":
    let targetLabel = args[1] == "open-settings" ? "Connection and ports…" : "Show Chiso"
    guard let rawBar = attribute(application, kAXMenuBarAttribute) else {
        fail("Native menu bar is unavailable")
    }
    let menuBar = rawBar as! AXUIElement
    var opened = false
    app.activate(options: [.activateIgnoringOtherApps])
    for item in attribute(menuBar, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        _ = AXUIElementPerformAction(item, kAXPressAction as CFString)
        Thread.sleep(forTimeInterval: 0.1)
        if let control = findButton(menuBar, title: targetLabel),
           AXUIElementPerformAction(control, kAXPressAction as CFString) == .success {
            opened = true
            break
        }
        CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: true)?.post(tap: .cghidEventTap)
        CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: false)?.post(tap: .cghidEventTap)
    }
    guard opened else { fail("Native menu item is unavailable: " + targetLabel) }
case "settings-ready":
    guard windows.contains(where: { findButton($0, title: "Open local Chiso") != nil }) else {
        fail("Chiso settings controls have not painted")
    }
case "settings-top":
    guard let window = windows.first(where: { findButton($0, title: "Open local Chiso") != nil }),
          let position = attribute(window, kAXPositionAttribute),
          let size = attribute(window, kAXSizeAttribute) else {
        fail("Settings window bounds are unavailable")
    }
    var point = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
          AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else {
        fail("Settings window bounds could not be read")
    }
    if let scroll = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1,
                            wheel1: 1800, wheel2: 0, wheel3: 0) {
        scroll.location = CGPoint(x: point.x + 20, y: point.y + dimensions.height / 2)
        scroll.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.3)
    }
case "has-text":
    guard windows.contains(where: { hasText($0, title: args[2]) }) else {
        fail("Text is missing from the Mac accessibility tree: " + args[2])
    }
case "press", "has-control", "focus-control":
    guard let control = windows.lazy.compactMap({ findButton($0, title: args[2]) }).first else {
        fail("Control is missing from the Mac accessibility tree: " + args[2])
    }
    if args[1] == "press", AXUIElementPerformAction(control, kAXPressAction as CFString) != .success {
        fail("Could not press control: " + args[2])
    }
    if args[1] == "focus-control", AXUIElementSetAttributeValue(control, kAXFocusedAttribute as CFString, kCFBooleanTrue) != .success {
        fail("Could not focus control: " + args[2])
    }
case "right-click-focused-control":
    guard let window = attribute(application, kAXFocusedWindowAttribute),
          let control = findButton(window as! AXUIElement, title: args[2]),
          let position = attribute(control, kAXPositionAttribute),
          let size = attribute(control, kAXSizeAttribute) else {
        fail("Control bounds are unavailable: " + args[2])
    }
    var point = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
          AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else {
        fail("Could not read control bounds")
    }
    let center = CGPoint(x: point.x + dimensions.width / 2, y: point.y + dimensions.height / 2)
    for kind in [CGEventType.rightMouseDown, .rightMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: center, mouseButton: .right)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.05)
    }
case "expand-focused-control":
    guard let window = attribute(application, kAXFocusedWindowAttribute),
          let control = findButton(window as! AXUIElement, title: args[2]),
          let expanded = attribute(control, kAXExpandedAttribute) as? Bool else {
        fail("Expandable control is missing from the focused window: " + args[2])
    }
    if !expanded {
        guard AXUIElementPerformAction(control, kAXPressAction as CFString) == .success else {
            fail("Could not expand control: " + args[2])
        }
    }
    guard attribute(control, kAXExpandedAttribute) as? Bool == true else {
        fail("Control has not expanded yet: " + args[2])
    }
case "focused-window-has-control", "close-popout":
    guard let window = attribute(application, kAXFocusedWindowAttribute),
          findButton(window as! AXUIElement, title: args[2]) != nil else {
        fail("Expected control in the focused window: " + args[2])
    }
    if args[1] == "close-popout" {
        guard let button = attribute(window as! AXUIElement, kAXCloseButtonAttribute),
              AXUIElementPerformAction(button as! AXUIElement, kAXPressAction as CFString) == .success else {
            fail("Could not close the pop-out window")
        }
    }
case "window-ready":
    if windows.isEmpty { exit(1) }
case "hide-sidebar":
    if let button = windows.lazy.compactMap({ findButton($0, title: "Hide sidebar") }).first {
        guard AXUIElementPerformAction(button, kAXPressAction as CFString) == .success else {
            fail("Could not hide the sidebar in the isolated Mac app")
        }
    } else if windows.lazy.compactMap({ findButton($0, title: "Show sidebar") }).first == nil {
        // A narrow hosted desktop clips this control from WebKit's AX tree.
        // Use the visible sidebar toggle in the default isolated layout.
        guard let window = windows.first,
              let position = attribute(window, kAXPositionAttribute),
              let size = attribute(window, kAXSizeAttribute) else {
            fail("No native window bounds for the sidebar toggle")
        }
        var origin = CGPoint.zero
        var dimensions = CGSize.zero
        guard AXValueGetValue(position as! AXValue, .cgPoint, &origin),
              AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
              dimensions.width >= 1000 && dimensions.width <= 1050 else {
            fail("Sidebar toggle fallback requires the observed 1024-pixel fixture layout")
        }
        let toggle = CGPoint(x: origin.x + 376, y: origin.y + 22)
        FileHandle.standardError.write(Data("Clicking the visible sidebar toggle at \(toggle)\n".utf8))
        click(toggle)
    }
case "composer-visible":
    guard let composer = composerField(),
          let size = attribute(composer, kAXSizeAttribute) else { exit(1) }
    var dimensions = CGSize.zero
    guard AXValueGetValue(size as! AXValue, .cgSize, &dimensions), dimensions.width > 20 else { exit(1) }
case "browser":
    guard let point = browserInputPoint(args[2]) else {
        fail("The browser input was not located in the isolated Mac screen capture")
    }
    print("Clicking the native browser input at \(point)")
    click(point)
case "browser-point":
    guard let point = browserInputPoint(args[2]) else {
        fail("The native browser input was not located in the screen capture")
    }
    print("{\"x\":\(point.x),\"y\":\(point.y)}")
case "click-control", "drag-control", "control-point", "hover-exit-input":
    guard let control = windows.lazy.compactMap({ findButton($0, title: args[2]) }).first,
          let position = attribute(control, kAXPositionAttribute),
          let size = attribute(control, kAXSizeAttribute) else {
        fail("Control bounds are unavailable: " + args[2])
    }
    var origin = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &origin),
          AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else {
        fail("Control bounds could not be read: " + args[2])
    }
    let start = CGPoint(x: origin.x + dimensions.width / 2, y: origin.y + dimensions.height / 2)
    if args[1] == "hover-exit-input" {
        CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.22)
        if args.count > 3 {
            let capture = Process()
            capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            capture.arguments = ["-x", args[3]]
            try capture.run(); capture.waitUntilExit()
            guard capture.terminationStatus == 0 else { fail("Hover screenshot failed") }
        }
        CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: start.x - 80, y: start.y), mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.22)
        // One pixel outside the resting circle, inside its hovered footprint.
        let target = CGPoint(x: start.x + dimensions.width / 2 + 1, y: start.y)
        click(target)
        print("{\"exitToClickMs\":220,\"x\":\(target.x),\"y\":\(target.y)}")
    } else if args[1] == "control-point" {
        print("{\"x\":\(start.x),\"y\":\(start.y)}")
    } else if args[1] == "click-control" {
        click(start)
    } else {
        guard args.count >= 5, let x = Double(args[3]), let y = Double(args[4]) else {
            fail("drag-control requires a label and a screen point")
        }
        let target = CGPoint(x: CGFloat(x), y: CGFloat(y))
        CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left)?.post(tap: .cghidEventTap)
        for step in 1...16 {
            let fraction = CGFloat(step) / 16
            let point = CGPoint(x: start.x + (target.x - start.x) * fraction, y: start.y + (target.y - start.y) * fraction)
            CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
            Thread.sleep(forTimeInterval: 0.025)
        }
        CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: target, mouseButton: .left)?.post(tap: .cghidEventTap)
    }
case "resize-main":
    guard args.count >= 4, let width = Double(args[2]), let height = Double(args[3]),
          let window = windows.first(where: { (attribute($0, kAXTitleAttribute) as? String) == "Chiso" }),
          let value = attribute(window, kAXSizeAttribute) else { fail("Main window size is unavailable") }
    var original = CGSize.zero
    guard AXValueGetValue(value as! AXValue, .cgSize, &original) else { fail("Main window size could not be read") }
    var size = CGSize(width: width, height: height)
    guard AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!) == .success else { fail("Main window resize refused") }
    let data = try JSONSerialization.data(withJSONObject: ["width": original.width, "height": original.height])
    FileHandle.standardOutput.write(data)
case "command-w":
    _ = app.activate(options: [])
    for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 13, keyDown: down) else { fail("Could not create close shortcut") }
        event.flags = .maskCommand
        event.postToPid(app.processIdentifier)
        Thread.sleep(forTimeInterval: 0.05)
    }
case "click-point":
    guard args.count >= 4, let x = Double(args[2]), let y = Double(args[3]) else { fail("A screen point is required") }
    click(CGPoint(x: CGFloat(x), y: CGFloat(y)))
case "backspace", "arrow-down":
    let key: CGKeyCode = args[1] == "backspace" ? 51 : 125
    for down in [true, false] {
        CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down)?.postToPid(app.processIdentifier)
        Thread.sleep(forTimeInterval: 0.04)
    }
case "focus-ring":
    guard args.count >= 4,
          let control = windows.lazy.compactMap({ findButton($0, title: args[3]) }).first,
          let position = attribute(control, kAXPositionAttribute), let size = attribute(control, kAXSizeAttribute),
          let data = FileManager.default.contents(atPath: args[2]), let image = NSBitmapImageRep(data: data) else { fail("Focus ring fixture is unavailable") }
    var origin = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &origin), AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else { fail("Focus bounds are unavailable") }
    let display = CGDisplayBounds(CGMainDisplayID())
    let center = CGPoint(x: origin.x + dimensions.width / 2, y: origin.y + dimensions.height / 2)
    var colored = 0
    var ringPoint: CGPoint?
    for direction in 0..<16 {
        let angle = Double(direction) * 2 * Double.pi / 16
        for step in 0...32 {
            let radius = Double(min(dimensions.width, dimensions.height)) * (0.32 + Double(step) * 0.48 / 32)
            let point = CGPoint(x: center.x + CGFloat(cos(angle) * radius), y: center.y + CGFloat(sin(angle) * radius))
            let x = Int((point.x-display.minX) / display.width * CGFloat(image.pixelsWide))
            let y = Int((point.y-display.minY) / display.height * CGFloat(image.pixelsHigh))
            guard x >= 0, y >= 0, x < image.pixelsWide, y < image.pixelsHigh,
                  let color = image.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB) else { continue }
            let channels = [color.redComponent, color.greenComponent, color.blueComponent]
            if channels.max()! > 0.4 && channels.max()! - channels.min()! > 0.08 {
                colored += 1
                if direction == 0 { ringPoint = point }
                break
            }
        }
    }
    guard colored >= 12, let point = ringPoint else { fail("Keyboard ring obscured: \(colored)/16 directions") }
    print("{\"directions\":\(colored),\"x\":\(point.x),\"y\":\(point.y)}")
case "escape":
    for down in [true, false] {
        CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: down)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.05)
    }
case "composer":
    guard let field = composerField(),
          let position = attribute(field, kAXPositionAttribute),
          let size = attribute(field, kAXSizeAttribute) else {
        FileHandle.standardError.write(Data("Mac accessibility windows: \(windows.count)\n".utf8))
        windows.forEach { describeFields($0) }
        fail("Requested field has no accessible bounds in the isolated Mac app")
    }
    var point = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
          AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else {
        fail("Chat composer bounds are unavailable")
    }
    _ = app.activate(options: [])
    if AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success {
        break
    }
    click(CGPoint(x: point.x + min(18, dimensions.width / 2),
                  y: point.y + dimensions.height / 2))
case "type":
    // Use ordinary macOS keyboard events, including Shift, for the fixture
    // text. Unicode injection does not exercise WebKit's key event path.
    let keyCodes: [Character: CGKeyCode] = [
        "a": 0, "b": 11, "c": 8, "z": 6, "m": 46, "n": 45, "u": 32, "l": 37, "!": 18,
    ]
    for character in args[2] {
        guard let keyCode = keyCodes[Character(character.lowercased())] else {
            fail("Unmapped fixture key: " + String(character))
        }
        let shift = character.isUppercase || character == "!"
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: down) else {
                fail("Could not create Mac keyboard event")
            }
            if shift { event.flags = .maskShift }
            event.postToPid(app.processIdentifier)
            Thread.sleep(forTimeInterval: 0.04)
        }
    }
case "caret":
    guard let composer = composerField(),
          let offset = Int(args[2]) else { fail("Chat composer or caret offset is missing") }
    var range = CFRange(location: offset, length: 0)
    if let value = AXValueCreate(.cfRange, &range),
       AXUIElementSetAttributeValue(composer, kAXSelectedTextRangeAttribute as CFString, value) == .success {
        break
    }
    for down in [true, false] {
        CGEvent(keyboardEventSource: nil, virtualKey: 123, keyDown: down)?.postToPid(app.processIdentifier)
        Thread.sleep(forTimeInterval: 0.04)
    }
case "state", "focused-composer-state":
    let field: AXUIElement?
    if args[1] == "focused-composer-state" {
        field = attribute(application, kAXFocusedWindowAttribute).flatMap {
            findComposer($0 as! AXUIElement)
        }
    } else {
        field = composerField()
    }
    guard let composer = field else { fail("Chat composer is missing") }
    let focused = (attribute(composer, kAXFocusedAttribute) as? Bool) ??
        (attribute(application, kAXFocusedUIElementAttribute).map { CFEqual($0, composer) } ?? false)
    let value = attribute(composer, kAXValueAttribute) as? String ?? ""
    var selection = CFRange(location: -1, length: -1)
    if let range = attribute(composer, kAXSelectedTextRangeAttribute) {
        AXValueGetValue(range as! AXValue, .cfRange, &selection)
    }
    let data = try JSONSerialization.data(withJSONObject: [
        "focused": focused, "draft": value, "caret": selection.location, "selection": selection.length,
    ])
    FileHandle.standardOutput.write(data)
default:
    fail("Unknown Mac verification command")
}
