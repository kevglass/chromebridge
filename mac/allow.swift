// Presses a button in Chrome's "Allow remote debugging?" prompt, through macOS Accessibility.
// The app this runs in needs Accessibility access (System Settings > Privacy & Security > Accessibility).
import Cocoa
import ApplicationServices

enum ChromePrompt {
    enum Result: String { case pressed, noAccess = "no-access", notFound = "not-found" }

    static func attr(_ e: AXUIElement, _ name: String) -> AnyObject? {
        var v: AnyObject?
        return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
    }
    static func buttons(_ e: AXUIElement, _ depth: Int = 0, into found: inout [String: AXUIElement]) {
        if depth > 10 { return }
        if attr(e, "AXRole") as? String == "AXButton", let t = attr(e, "AXTitle") as? String { found[t] = e }
        for c in attr(e, "AXChildren") as? [AXUIElement] ?? [] { buttons(c, depth + 1, into: &found) }
    }
    // The prompt and nothing else: a sheet holding exactly these three buttons (English Chrome).
    static func promptButtons(_ window: AXUIElement) -> [String: AXUIElement]? {
        guard attr(window, "AXRole") as? String == "AXSheet" else { return nil }
        var b: [String: AXUIElement] = [:]
        buttons(window, into: &b)
        return b["Allow"] != nil && b["Cancel"] != nil && b["Turn off in settings"] != nil ? b : nil
    }

    // Chrome leaves the prompt out of its window list. It is the focused window when it is the newest thing in Chrome;
    // otherwise it is found by looking under each small Chrome window on screen.
    static func find() -> [[String: AXUIElement]] {
        var out: [[String: AXUIElement]] = [], seen: [AXUIElement] = []
        let onScreen = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
        for chrome in NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome") {
            let app = AXUIElementCreateApplication(chrome.processIdentifier)
            AXUIElementSetMessagingTimeout(app, 1)   // a busy Chrome must not hang this app
            var candidates: [AXUIElement] = []
            if let f = attr(app, "AXFocusedWindow") { candidates.append(f as! AXUIElement) }
            for w in onScreen where w[kCGWindowOwnerPID as String] as? pid_t == chrome.processIdentifier && w[kCGWindowLayer as String] as? Int == 0 {
                guard let b = w[kCGWindowBounds as String] as? [String: CGFloat], let x = b["X"], let y = b["Y"], let wd = b["Width"], let ht = b["Height"], wd < 700, ht < 500 else { continue }
                var hit: AXUIElement?
                guard AXUIElementCopyElementAtPosition(app, Float(x + wd / 2), Float(y + 16), &hit) == .success, var e = hit else { continue }
                for _ in 0..<12 {   // climb to the window the element is in
                    if attr(e, "AXRole") as? String == "AXSheet" { break }
                    guard let p = attr(e, "AXParent") else { break }
                    e = p as! AXUIElement
                }
                candidates.append(e)
            }
            for c in candidates where !seen.contains(where: { CFEqual($0, c) }) {
                seen.append(c)
                if let b = promptButtons(c) { out.append(b) }
            }
        }
        return out
    }

    // Presses the named button in one prompt. More than one prompt up: the next call takes the next.
    static func press(_ title: String = "Allow") -> Result {
        guard AXIsProcessTrusted() else { return .noAccess }
        guard let button = find().first?[title] else { return .notFound }
        return AXUIElementPerformAction(button, "AXPress" as CFString) == .success ? .pressed : .notFound
    }

    // Shows the system's "would like to control this computer" box, which also adds the app to the Accessibility list.
    static func askForAccess() {
        _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
    }
}
