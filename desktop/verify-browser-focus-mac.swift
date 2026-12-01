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
    if attribute(element, kAXRoleAttribute) as? String == (browser ? kAXTextFieldRole : kAXTextAreaRole) {
        let names = [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute]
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

guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else {
    fail("The disposable Mac runner requires Accessibility and keyboard event permissions")
}
guard let app = NSRunningApplication.runningApplications(
    withBundleIdentifier: "io.ampbox.muxterm.desktop").first else {
    fail("Isolated Mac app is not running")
}
let application = AXUIElementCreateApplication(app.processIdentifier)
let args = CommandLine.arguments
switch args[1] {
case "composer", "browser":
    guard let field = findField(application, browser: args[1] == "browser"),
          let position = attribute(field, kAXPositionAttribute),
          let size = attribute(field, kAXSizeAttribute) else {
        fail("Requested field is missing from the Mac accessibility tree")
    }
    var point = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
          AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else {
        fail("Chat composer bounds are unavailable")
    }
    click(CGPoint(x: point.x + min(18, dimensions.width / 2),
                  y: point.y + dimensions.height / 2))
case "type":
    let characters = Array(args[2].utf16)
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) else {
        fail("Could not create Mac keyboard event")
    }
    event.keyboardSetUnicodeString(stringLength: characters.count, unicodeString: characters)
    event.post(tap: .cghidEventTap)
    CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)?.post(tap: .cghidEventTap)
case "left":
    for down in [true, false] {
        CGEvent(keyboardEventSource: nil, virtualKey: 123, keyDown: down)?.post(tap: .cghidEventTap)
    }
case "state":
    guard let composer = findField(application, browser: false) else { fail("Chat composer is missing") }
    let focused = attribute(application, kAXFocusedUIElementAttribute).map { CFEqual($0, composer) } ?? false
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
