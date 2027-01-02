// Standalone renderer for calibrating the display observer on hosted Mac CI.
import AppKit
import CoreVideo
import Metal
import QuartzCore

let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
func save(_ name: String, _ value: Any) throws {
    try JSONSerialization.data(withJSONObject: value).write(to: output.appendingPathComponent(name), options: .atomic)
}

func failure(_ stage: String) -> NSError {
    NSError(domain: "Replay Metal", code: 1, userInfo: [NSLocalizedDescriptionKey: stage])
}

let shader = """
#include <metal_stdlib>
using namespace metal;
vertex float4 triangle(uint i [[vertex_id]]) {
    const float2 vertices[] = {float2(-1,-1), float2(3,-1), float2(-1,3)};
    return float4(vertices[i], 0, 1);
}
fragment float4 counter(float4 pos [[position]], constant uint& id [[buffer(0)]]) {
    uint band = uint(pos.x * 18 / 1280);
    bool white = band == 17 || (band > 0 && ((id >> (band - 1)) & 1));
    return float4(float3(white ? 1.0 : 0.0), 1);
}
"""

final class PresentationJournal {
    private var events: [[String: Any]] = []
    private let lock = NSLock()
    func record(_ id: UInt32, _ drawable: MTLDrawable) {
        let row: [String: Any] = ["id": id, "presentedTime": drawable.presentedTime, "arrival": CACurrentMediaTime()]
        lock.lock()
        events.append(row)
        lock.unlock()
    }
    func snapshot() -> [[String: Any]] {
        lock.lock()
        defer { lock.unlock() }
        return events
    }
}

final class Renderer: NSObject {
    let surface = CAMetalLayer()
    let journal = PresentationJournal()
    let queue: MTLCommandQueue
    let pipeline: MTLRenderPipelineState
    var rows: [[String: Any]] = []
    var nextID: UInt32 = 1

    init(device: MTLDevice) throws {
        guard let commands = device.makeCommandQueue() else { throw failure("command queue unavailable") }
        queue = commands
        let library = try device.makeLibrary(source: shader, options: nil)
        let desc = MTLRenderPipelineDescriptor()
        desc.vertexFunction = library.makeFunction(name: "triangle")
        desc.fragmentFunction = library.makeFunction(name: "counter")
        desc.colorAttachments[0].pixelFormat = .bgra8Unorm
        pipeline = try device.makeRenderPipelineState(descriptor: desc)
        super.init()
        surface.device = device
        surface.pixelFormat = .bgra8Unorm
        surface.contentsScale = 1
        surface.displaySyncEnabled = true
    }

    @objc func draw(_ link: CADisplayLink) {
        autoreleasepool {
            var row: [String: Any] = ["callback": CACurrentMediaTime(), "timestamp": link.timestamp,
                                      "target": link.targetTimestamp]
            defer { rows.append(row) }
            guard let drawable = surface.nextDrawable(), let buffer = queue.makeCommandBuffer() else { return }
            let pass = MTLRenderPassDescriptor()
            pass.colorAttachments[0].texture = drawable.texture
            pass.colorAttachments[0].loadAction = .dontCare
            pass.colorAttachments[0].storeAction = .store
            guard let encoder = buffer.makeRenderCommandEncoder(descriptor: pass) else { return }
            let id = nextID
            nextID += 1
            var value = id
            encoder.setRenderPipelineState(pipeline)
            encoder.setFragmentBytes(&value, length: MemoryLayout<UInt32>.size, index: 0)
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
            encoder.endEncoding()
            drawable.addPresentedHandler { [journal] in journal.record(id, $0) }
            buffer.present(drawable)
            row["id"] = id
            row["submit"] = CACurrentMediaTime()
            buffer.commit()
        }
    }
}

func screenID(_ screen: NSScreen) -> UInt32 {
    (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let target = UInt32(CommandLine.arguments[2])!
let observer = DisplayObserver()

@MainActor
func measure() async throws {
    guard let screen = NSScreen.screens.first(where: { screenID($0) == target }),
          let mode = CGDisplayCopyDisplayMode(target),
          mode.pixelWidth == 1600, mode.pixelHeight == 1000, abs(mode.refreshRate - 60) < 0.5,
          let device = MTLCreateSystemDefaultDevice() else { throw failure("60 Hz screen or Metal device unavailable") }
    let renderer = try Renderer(device: device)
    let rect = NSRect(x: 0, y: 0, width: 1280, height: 800)
    let view = NSView(frame: rect)
    view.layer = renderer.surface
    view.wantsLayer = true
    let window = NSWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
    window.contentView = view
    window.setFrameOrigin(NSPoint(x: floor(screen.frame.midX - rect.midX), y: floor(screen.frame.midY - rect.midY)))
    window.orderFrontRegardless()
    renderer.surface.drawableSize = rect.size
    guard let actual = window.screen, screenID(actual) == target, screen.frame.contains(window.frame),
          window.backingScaleFactor == 1, view.bounds == rect else { throw failure("window placement") }
    try save("placement.json", ["actual": screenID(actual), "window": NSStringFromRect(window.frame),
                               "output": NSStringFromRect(screen.frame), "modeHz": mode.refreshRate,
                               "drawable": NSStringFromSize(renderer.surface.drawableSize),
                               "scale": window.backingScaleFactor, "device": device.name])
    var observing = false
    do {
        try await observer.start(window: window, screen: screen, id: target)
        observing = true
    } catch {
        try save("observer-error.json", ["error": String(describing: error)])
    }
    let link = screen.displayLink(target: renderer, selector: #selector(Renderer.draw(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 60, preferred: 60)
    let clockPair = [CACurrentMediaTime(), Double(CVGetCurrentHostTime()) / CVGetHostClockFrequency(), CACurrentMediaTime()]
    let start = CACurrentMediaTime() + 4
    link.add(to: .main, forMode: .common)
    try await Task.sleep(nanoseconds: 34_500_000_000)
    link.invalidate()
    try await Task.sleep(nanoseconds: 2_000_000_000)
    let feedback = renderer.journal.snapshot()
    try save("metal.json", ["start": start, "end": start + 30, "clockPair": clockPair,
                            "rows": renderer.rows, "feedback": feedback, "saved": CACurrentMediaTime()])
    if observing { observer.finish() }
    window.orderOut(nil)
}
Task { @MainActor in
    do {
        try await measure()
        NSApp.terminate(nil)
    } catch {
        try? save("renderer-error.json", ["error": error.localizedDescription])
        exit(1)
    }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 65) { exit(2) }
app.run()
