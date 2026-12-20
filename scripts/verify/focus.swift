// Dedicated test desktop only. Record process IDs, never window titles or input.
import AppKit

let workspace = NSWorkspace.shared
let phaseFile = CommandLine.arguments[1]
func phase() -> String {
    (try? String(contentsOfFile: phaseFile, encoding: .utf8)) ?? "unknown"
}
func record(_ event: String, _ pid: pid_t) {
    print(event, phase(), pid)
    fflush(stdout)
}
let observer = workspace.notificationCenter.addObserver(
    forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
) { event in
    let app = event.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
    record("activation", app?.processIdentifier ?? 0)
}
record("begin", workspace.frontmostApplication?.processIdentifier ?? 0)
while phase() != "stop" {
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
}
RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.35))
record("end", workspace.frontmostApplication?.processIdentifier ?? 0)
workspace.notificationCenter.removeObserver(observer)
