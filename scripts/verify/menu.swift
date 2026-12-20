// Read the target process's menu without opening it or changing focus.
import ApplicationServices
import Foundation

func attribute(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(node, key as CFString, &value) == .success else { return nil }
    return value
}
func children(_ node: AXUIElement) -> [AXUIElement] {
    attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
}
guard let pid = pid_t(CommandLine.arguments[1]), pid > 0,
      let bar = attribute(AXUIElementCreateApplication(pid), kAXMenuBarAttribute) else { exit(1) }
var node = bar as! AXUIElement
for label in ["显示", "主题"] {
    let matches = children(node).filter { attribute($0, kAXTitleAttribute) as? String == label }
    guard matches.count == 1, let menu = children(matches[0]).first else { exit(2) }
    node = menu
}
let items = children(node).map { item in
    ["role": attribute(item, kAXRoleAttribute) as? String ?? "",
     "label": attribute(item, kAXTitleAttribute) as? String ?? "",
     "value": (attribute(item, kAXMenuItemMarkCharAttribute) as? String ?? "").isEmpty ? "0" : "1"]
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: items))
