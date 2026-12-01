import AppKit
import ApplicationServices

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else {
        return nil
    }
    return value
}

func findField(_ element: AXUIElement, browser: Bool, depth: Int = 0) -> AXUIElement? {
    guard depth < 35 else { return nil }
    let role = attribute(element, kAXRoleAttribute) as? String
    if role == kAXTextFieldRole || role == kAXTextAreaRole {
        let names = [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXPlaceholderValueAttribute]
        if names.contains(where: {
            let label = attribute(element, $0) as? String ?? ""
            if browser { return label == "Name" }
            return label == "Message" || label.hasPrefix("Message ") || label == "Steer running turn"
        }) {
            return element
        }
    }
    for child in attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        if let found = findField(child, browser: browser, depth: depth + 1) { return found }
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

func findControl(_ element: AXUIElement, label: String, depth: Int = 0) -> AXUIElement? {
    guard depth < 35 else { return nil }
    let role = attribute(element, kAXRoleAttribute) as? String
    if [kAXButtonRole, kAXRadioButtonRole].contains(role ?? ""),
       [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].contains(where: {
           let value = attribute(element, $0) as? String ?? ""
           return value == label || value.hasPrefix(label + "\n")
       }) {
        return element
    }
    for child in attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        if let found = findControl(child, label: label, depth: depth + 1) { return found }
    }
    return nil
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func click(_ point: CGPoint) {
    for kind in [CGEventType.leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: point,
                mouseButton: .left)?.post(tap: .cghidEventTap)
    }
}

let args = CommandLine.arguments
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

func field(browser: Bool) -> AXUIElement? {
    windows.lazy.compactMap { findField($0, browser: browser) }.first
}

switch args[1] {
case "press", "has-control":
    guard let control = windows.lazy.compactMap({ findControl($0, label: args[2]) }).first else {
        fail("Control is missing from the Mac accessibility tree: " + args[2])
    }
    if args[1] == "press", AXUIElementPerformAction(control, kAXPressAction as CFString) != .success {
        fail("Could not press control: " + args[2])
    }
case "composer", "browser":
    guard let field = field(browser: args[1] == "browser"),
          let position = attribute(field, kAXPositionAttribute),
          let size = attribute(field, kAXSizeAttribute) else {
        FileHandle.standardError.write(Data("Mac accessibility windows: \(windows.count)\n".utf8))
        windows.forEach { describeFields($0) }
        fail("Requested field is missing from the Mac accessibility tree")
    }
    var point = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
          AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else {
        fail("Chat composer bounds are unavailable")
    }
    if args[1] == "composer" {
        _ = app.activate(options: [.activateIgnoringOtherApps])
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
        }
    }
case "left":
    for down in [true, false] {
        CGEvent(keyboardEventSource: nil, virtualKey: 123, keyDown: down)?.postToPid(app.processIdentifier)
    }
case "state":
    guard let composer = field(browser: false) else { fail("Chat composer is missing") }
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
