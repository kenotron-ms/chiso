// Measures the visible pixels on the disposable display. The default replay
// fixture does not compile this observer.
import AppKit
import CoreMedia
import CoreVideo
import ScreenCaptureKit

final class DisplayObserver: NSObject, SCStreamOutput, SCStreamDelegate {
    private let queue = DispatchQueue(label: "replay.display-samples")
    private var stream: SCStream?
    private var rows: [[String: Any]] = []
    private var band = CGRect.zero
    private var size = CGSize.zero
    private let tickMillis = 1000 / CVGetHostClockFrequency()
    private let epochOffset = Date().timeIntervalSince1970 * 1000 - Double(CVGetCurrentHostTime()) * 1000 / CVGetHostClockFrequency()

    @MainActor
    func start(window: NSWindow, screen: NSScreen, id: CGDirectDisplayID) async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == id }),
              let mode = CGDisplayCopyDisplayMode(id),
              screen.backingScaleFactor == 1, screen.frame.contains(window.frame) else {
            throw NSError(domain: "Replay display geometry", code: 1)
        }
        band = CGRect(x: window.frame.minX - screen.frame.minX, y: screen.frame.maxY - window.frame.maxY,
                      width: window.frame.width, height: window.frame.height)
        size = CGSize(width: mode.pixelWidth, height: mode.pixelHeight)
        let config = SCStreamConfiguration()
        config.width = mode.pixelWidth
        config.height = mode.pixelHeight
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.queueDepth = 5
        config.minimumFrameInterval = .zero
        config.showsCursor = false
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let s = SCStream(filter: filter, configuration: config, delegate: self)
        stream = s
        try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        try await s.startCapture()
    }

    #if WINDOW_CAPTURE
    @MainActor
    func startWindow(id: CGWindowID, pid: pid_t) async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        try save("enumeration.json", ["count": content.windows.count, "targetID": id, "targetPID": pid,
                                      "ownerWindows": content.windows.filter { $0.owningApplication?.processID == pid }.map { $0.windowID }])
        guard let window = content.windows.first(where: {
            $0.windowID == id && $0.owningApplication?.processID == pid
        }) else { throw NSError(domain: "Missing retained source window", code: 1) }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        band = CGRect(origin: .zero, size: window.frame.size)
        size = band.size
        try save("filter.json", ["id": id, "pid": pid, "frame": NSStringFromRect(window.frame),
                                 "width": band.width, "height": band.height,
                                 "pointPixelScale": filter.pointPixelScale, "title": window.title ?? ""])
        guard size == CGSize(width: 1280, height: 800) else {
            throw NSError(domain: "Unexpected capture window dimensions", code: 1)
        }
        let config = SCStreamConfiguration()
        config.width = 1280
        config.height = 800
        config.ignoreShadowsSingleWindow = true
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.queueDepth = 5
        config.minimumFrameInterval = .zero
        config.showsCursor = false
        let s = SCStream(filter: filter, configuration: config, delegate: self)
        stream = s
        try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        try save("capture-request.json", ["t": Date().timeIntervalSince1970 * 1000])
        try await s.startCapture()
    }

    private func markerHits(_ pixels: CVPixelBuffer) -> Int {
        guard CVPixelBufferGetPixelFormatType(pixels) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(pixels, .readOnly) == kCVReturnSuccess else { return -1 }
        defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pixels) else { return -1 }
        var hits = 0
        for y in stride(from: 4, to: CVPixelBufferGetHeight(pixels), by: 16) {
            let line = base.advanced(by: y * CVPixelBufferGetBytesPerRow(pixels)).assumingMemoryBound(to: UInt8.self)
            for x in stride(from: 4, to: CVPixelBufferGetWidth(pixels), by: 16) {
                let p = line.advanced(by: 4 * x)
                if p[0] > 220 && p[2] > 220 && p[1] < 40 { hits += 1 }
            }
        }
        return hits
    }

    func stopWindow() async throws {
        try await stream?.stopCapture()
        let atStop = queue.sync { rows.count }
        try await Task.sleep(nanoseconds: 500_000_000)
        let journal = queue.sync { rows }
        try save("compositor.json", ["rows": journal, "atStop": atStop, "afterStop": journal.count,
                                     "epochOffset": epochOffset, "tickMillis": tickMillis])
    }
    #endif

    private func decode(_ pixels: CVPixelBuffer) -> Int? {
        guard CVPixelBufferGetWidth(pixels) == Int(size.width), CVPixelBufferGetHeight(pixels) == Int(size.height),
              CVPixelBufferGetPixelFormatType(pixels) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(pixels, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pixels) else { return nil }
        let y = Int(band.minY + band.height / 20)
        guard y >= 0, y < Int(size.height) else { return nil }
        let line = base.advanced(by: y * CVPixelBufferGetBytesPerRow(pixels)).assumingMemoryBound(to: UInt8.self)
        var id = 0
        for i in 0..<18 {
            let x = Int(band.minX + band.width * (CGFloat(i) + 0.5) / 18)
            guard x >= 0, x < Int(size.width) else { return nil }
            let rgb = line.advanced(by: 4 * x)
            let black = max(rgb[0], max(rgb[1], rgb[2])) < 30
            let white = min(rgb[0], min(rgb[1], rgb[2])) > 225
            guard (black || white), (i != 0 || black), (i != 17 || white) else { return nil }
            if i > 0 && i < 17 && white { id |= 1 << (i-1) }
        }
        return id
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        let info = (CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first
        let status = info?[.status] as? Int ?? -1
        var row: [String: Any] = ["status": status, "received": Date().timeIntervalSince1970 * 1000]
        if let t = info?[.displayTime] as? NSNumber {
            row["hostTicks"] = t
            row["t"] = epochOffset + t.doubleValue * tickMillis
        }
        if buffer.isValid, status == SCFrameStatus.complete.rawValue, let pixels = buffer.imageBuffer {
            row["id"] = decode(pixels)
            #if WINDOW_CAPTURE
            row["markerHits"] = markerHits(pixels)
            #endif
        }
        #if WINDOW_CAPTURE
        if rows.isEmpty { try? save("first-sample.json", row) }
        #endif
        rows.append(row)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        try? save("capture-stop-error.json", ["error": String(describing: error)])
    }

    func finish() {
        let journal = queue.sync { rows }
        try? save("compositor.json", ["rows": journal, "epochOffset": epochOffset,
                                      "tickMillis": tickMillis, "band": NSStringFromRect(band)])
        stream?.stopCapture(completionHandler: { _ in })
    }
}
