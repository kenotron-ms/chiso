// CI-only sidecar for a single retained source window.
import AppKit
import ScreenCaptureKit

let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
func save(_ name: String, _ value: Any) throws {
    try JSONSerialization.data(withJSONObject: value).write(to: output.appendingPathComponent(name), options: .atomic)
}

let manager = FileManager.default
if CommandLine.arguments.count == 4 && CommandLine.arguments[2] == "--quit" {
    let bundle = URL(fileURLWithPath: CommandLine.arguments[3]).resolvingSymlinksInPath().standardizedFileURL
    let apps = NSWorkspace.shared.runningApplications.filter {
        $0.bundleURL?.resolvingSymlinksInPath().standardizedFileURL.path == bundle.path
    }
    guard apps.count == 1 else {
        try save("native-exit.json", ["matchingApps":apps.count])
        exit(1)
    }
    let app = apps[0]
    let pid = app.processIdentifier
    func waitExit(_ seconds: Double) -> Bool {
        let until = Date().addingTimeInterval(seconds)
        while !app.isTerminated && Date() < until {
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        return app.isTerminated
    }
    let requested = app.terminate()
    var forced = false
    if !waitExit(8) { forced = app.forceTerminate() }
    let exited = waitExit(8)
    try save("native-exit.json", ["pid":pid, "bundle":bundle.path, "requested":requested, "forced":forced, "exited":exited])
    exit(exited ? 0 : 1)
}

precondition(Thread.isMainThread)
try save("observer-launch.json", ["pid": ProcessInfo.processInfo.processIdentifier, "mainThread": true])
let app = NSApplication.shared
let initialPolicy = app.activationPolicy()
try save("appkit-init.json", ["policy": initialPolicy.rawValue, "active": app.isActive])
try save("permission.json", ["preflightAccess": CGPreflightScreenCaptureAccess()])
if initialPolicy != .prohibited {
    let switched = app.setActivationPolicy(.prohibited)
    try save("policy-switch.json", ["switched": switched, "policy": app.activationPolicy().rawValue])
}
guard app.activationPolicy() == .prohibited else {
    try save("window-error.json", ["error": "Observer can activate", "policy": app.activationPolicy().rawValue])
    exit(1)
}

Task { @MainActor in
    do {
        try save("appkit.json", ["policy": app.activationPolicy().rawValue, "active": app.isActive,
                                 "screens": NSScreen.screens.count])
        let observer = DisplayObserver()
        let data = try Data(contentsOf: output.appendingPathComponent("window.json"))
        let window = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        try await observer.startWindow(id: (window["window"] as! NSNumber).uint32Value,
                                       pid: (window["pid"] as! NSNumber).int32Value)
        try save("observer-ready.json", ["started": true, "t": Date().timeIntervalSince1970 * 1000])
        let deadline = Date().addingTimeInterval(65)
        let path = output.appendingPathComponent("detached").path
        while !manager.fileExists(atPath: path) && Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        try await observer.stopWindow()
        exit(manager.fileExists(atPath: path) ? 0 : 1)
    } catch {
        try? save("window-error.json", ["error": String(describing: error)])
        exit(1)
    }
}
app.run()
