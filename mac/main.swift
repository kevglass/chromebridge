// Chrome Bridge.app: runs the bridge server and shows its page in a window, with a menu bar item.
import Cocoa
import WebKit

final class App: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    let port = 9333
    var window: NSWindow!, web: WKWebView!, item: NSStatusItem!
    var server: Process?, pipe: Pipe?, timer: Timer?
    var state = "", loaded = false, quitting = false, restarts = 0
    var asked = false, misses = 0, lastReport = ""
    let info = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
    let toggle = NSMenuItem(title: "Connect", action: #selector(toggleConnection), keyEquivalent: "")

    func applicationDidFinishLaunching(_ n: Notification) {
        buildMenus(); buildWindow()
        // "open -g" (how the command line starts the app) must not take the keyboard from the user.
        window.orderFrontRegardless()
        poll { up in if !up { self.startServer() } }
        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in self.poll { _ in } }
    }
    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows: Bool) -> Bool { showWindow(); return false }
    func applicationWillTerminate(_ n: Notification) { quitting = true; server?.terminate() }

    func buildWindow() {
        web = WKWebView(frame: .zero); web.navigationDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1040, height: 640), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Chrome Bridge"; window.contentView = web; window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 480, height: 360); window.center(); window.setFrameAutosaveName("main")
        message("Starting…")
    }
    func buildMenus() {
        let main = NSMenu(), a = NSMenuItem(), e = NSMenuItem(), w = NSMenuItem()
        let am = NSMenu()
        am.addItem(withTitle: "Hide Chrome Bridge", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        am.addItem(withTitle: "Quit Chrome Bridge", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"); a.submenu = am
        let em = NSMenu(title: "Edit")
        em.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x"); em.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        em.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v"); em.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"); e.submenu = em
        let wm = NSMenu(title: "Window"); wm.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w"); w.submenu = wm
        [a, e, w].forEach(main.addItem); NSApp.mainMenu = main

        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        let m = NSMenu(); m.addItem(info); m.addItem(.separator())
        toggle.target = self; m.addItem(toggle)
        let show = NSMenuItem(title: "Show Window", action: #selector(showWindow), keyEquivalent: ""); show.target = self; m.addItem(show)
        m.addItem(.separator()); m.addItem(withTitle: "Quit Chrome Bridge", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        item.menu = m; paint("", 0, "Starting…")
    }
    @objc func showWindow() { window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }

    func startServer() {
        guard let root = Bundle.main.object(forInfoDictionaryKey: "CBProjectDir") as? String else { return }
        let p = Process(), input = Pipe()
        p.executableURL = URL(fileURLWithPath: root + "/bin/run-node.sh")
        p.arguments = [root + "/server/server.mjs", "--with-app"]
        p.standardInput = input   // the server stops when this closes, even if the app crashes
        let logs = NSHomeDirectory() + "/.chromebridge"
        try? FileManager.default.createDirectory(atPath: logs, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        FileManager.default.createFile(atPath: logs + "/app.log", contents: nil, attributes: [.posixPermissions: 0o600])
        if let h = FileHandle(forWritingAtPath: logs + "/app.log") { p.standardOutput = h; p.standardError = h }
        p.terminationHandler = { p in DispatchQueue.main.async { self.serverStopped(p.terminationStatus) } }
        do { try p.run(); server = p; pipe = input } catch { message("Couldn't start the server: \(error.localizedDescription)") }
    }
    func serverStopped(_ code: Int32) {
        server = nil; loaded = false
        if quitting { return }
        if code == 98 { return message("Port \(port) is in use by another program. Stop it, then quit and reopen Chrome Bridge.") }
        if code == 97 { return message("Chrome Bridge needs Node 22 or newer.") }
        restarts += 1
        if restarts > 5 { return message("The server keeps stopping. See ~/.chromebridge/app.log.") }
        message("The server stopped. Restarting…")
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.poll { up in if !up { self.startServer() } } }
    }

    func poll(_ done: @escaping (Bool) -> Void) {
        var r = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/status")!); r.timeoutInterval = 2
        URLSession.shared.dataTask(with: r) { d, _, _ in
            let j = d.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            DispatchQueue.main.async {
                guard let j, j["app"] as? String == "chromebridge", let c = j["chrome"] as? [String: Any] else { self.paint("", 0, "Not running"); return done(false) }
                if !self.loaded { self.loaded = true; self.web.load(URLRequest(url: URL(string: "http://127.0.0.1:\(self.port)/")!)) }
                self.paint(c["state"] as? String ?? "", j["connectedAgents"] as? Int ?? 0, nil)
                self.allowIfAsked(waiting: c["state"] as? String == "awaiting-approval", on: (j["config"] as? [String: Any])?["autoAllow"] as? Bool == true)
                done(true)
            }
        }.resume()
    }
    func paint(_ s: String, _ agents: Int, _ text: String?) {
        state = s
        let titles = ["connected": "Connected to Chrome", "awaiting-approval": "Click Allow in Chrome", "waiting-chrome": "Waiting for Chrome", "disconnected": "Disconnected"]
        let title = text ?? titles[s] ?? s
        let image = NSImage(systemSymbolName: s == "connected" ? "link.circle.fill" : s == "disconnected" || s.isEmpty ? "link.circle" : "exclamationmark.circle", accessibilityDescription: "Chrome Bridge: " + title)
        image?.isTemplate = true
        item.button?.image = image; item.button?.imagePosition = .imageLeft; item.button?.title = agents > 0 ? " \(agents)" : ""; item.button?.toolTip = "Chrome Bridge: " + title
        info.title = title + (agents > 0 ? ", \(agents) agent\(agents == 1 ? "" : "s") connected" : "")
        toggle.title = s == "disconnected" ? "Connect" : s == "connected" ? "Disconnect" : "Stop Trying"; toggle.isHidden = s.isEmpty
    }
    @objc func toggleConnection() { post(state == "disconnected" ? "connect" : "disconnect", "{}") }
    func post(_ path: String, _ body: String) {
        var r = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/" + path)!)
        r.httpMethod = "POST"; r.httpBody = Data(body.utf8); r.setValue("1", forHTTPHeaderField: "x-cb-ui"); r.setValue("http://127.0.0.1:\(port)", forHTTPHeaderField: "Origin")
        URLSession.shared.dataTask(with: r) { _, _, _ in DispatchQueue.main.async { self.poll { _ in } } }.resume()
    }

    // The "Click Allow for me" setting: while the bridge waits on Chrome's prompt, press its Allow button.
    // Called on every poll (2 s), so several prompts are taken one at a time.
    func allowIfAsked(waiting: Bool, on: Bool) {
        guard waiting && on else { misses = 0; lastReport = ""; return }
        let result = ChromePrompt.press()
        if result == .noAccess && !asked { asked = true; ChromePrompt.askForAccess() }   // the system's own box, once per launch
        if result == .notFound { misses += 1; if misses < 4 { return } } else { misses = 0 }   // the prompt takes a moment to show
        // Every press is reported; the same trouble is reported once.
        if result != .pressed && result.rawValue == lastReport { return }
        lastReport = result == .pressed ? "" : result.rawValue
        post("allow", "{\"result\":\"\(result.rawValue)\"}")
    }
    func message(_ s: String) {
        let t = s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        web.loadHTMLString("<meta name=color-scheme content='light dark'><body style='font:15px -apple-system;display:grid;place-items:center;height:90vh'><p>\(t)</p>", baseURL: nil)
    }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { loaded = false }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { loaded = false }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { loaded = false }
}

let app = NSApplication.shared, delegate = App()
app.delegate = delegate; app.setActivationPolicy(.regular); app.run()
