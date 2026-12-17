import AppKit
import WebKit
import QuartzCore
import SystemConfiguration

final class SearchPanel: NSPanel {
    var onTab: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func sendEvent(_ event: NSEvent) {
        // AppKit consumes Tab for its native key-view loop before WKWebView's
        // document handler on some macOS versions. Complete in the panel first.
        if event.type == .keyDown, event.keyCode == 48,
           event.modifierFlags.intersection([.command, .control, .option, .shift]).isEmpty,
           let onTab { onTab(); return }
        super.sendEvent(event)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        // A nonactivating panel has no foreground app menu. Forward standard editing
        // shortcuts through its responder chain so paste/select-all work immediately.
        let modifiers = event.modifierFlags.intersection([.command, .control, .option, .shift])
        if modifiers == .command || modifiers == [.command, .shift] {
            let actions = ["a": "selectAll:", "c": "copy:", "v": "paste:", "x": "cut:",
                           "z": modifiers.contains(.shift) ? "redo:" : "undo:"]
            if let action = actions[event.charactersIgnoringModifiers?.lowercased() ?? ""] {
                return NSApp.sendAction(Selector(action), to: nil, from: self)
            }
        }
        return super.performKeyEquivalent(with: event)
    }
}

final class SearchHost: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private var panel: SearchPanel!
    private var web: WKWebView!
    private var surface: NSVisualEffectView!
    private var loaded = false
    private var showing = false
    private var pending: [String: Any]?
    private var mouseMonitor: Any?
    private var animationGeneration = 0
    private var targetFrame = NSRect.zero
    private var maximumHeight: CGFloat = 436
    private var panelTop: CGFloat = 0
    private var layoutRequestID = 0
    private var resizeGeneration = 0
    private var queuedShowTime: TimeInterval = 0
    private var activeToken = 0
    private let output = DispatchQueue(label: "ego.search.native-output")
    private let historyQueue = DispatchQueue(label: "ego.search.history-io")
    private let networkQueue = DispatchQueue(label: "ego.search.network", qos: .utility)
    private let nativeMode = CommandLine.arguments.dropFirst().contains { $0.hasPrefix("chrome-extension://") }

    private var recentHistory: [[String: Any]] = []
    private var historyInitializedFromDisk = false
    private var suggestTasks: [URLSessionDataTask] = []
    private var suggestTimer: DispatchWorkItem?
    private var latestSuggestRequestID = 0
    private var suggestSessionCache: URLSession?
    private lazy var fallbackSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 3.0
        cfg.timeoutIntervalForResource = 4.0
        cfg.httpCookieStorage = nil
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: cfg)
    }()
    private var lastProxySignature = ""
    private var lastProxyCheckTime: TimeInterval = -100
    private var proxyRefreshInFlight = false
    private var googleFailUntil: TimeInterval = 0
    private var suggestCache: [String: (items: [String], expires: TimeInterval)] = [:]
    private var suggestCacheOrder: [String] = []
    private let suggestCacheLimit = 128
    private let suggestCacheTTL: TimeInterval = 300

    private func refreshSuggestSessionAsync(force: Bool = false) {
        let now = ProcessInfo.processInfo.systemUptime
        guard !proxyRefreshInFlight, force || (now - lastProxyCheckTime >= 15.0) else { return }
        proxyRefreshInFlight = true
        networkQueue.async { [weak self] in
            var safeProxy: [AnyHashable: Any] = [:]
            if let sysProxies = SCDynamicStoreCopyProxies(nil) as? [String: Any] {
                for k in [
                    kCFNetworkProxiesHTTPEnable as String,
                    kCFNetworkProxiesHTTPProxy as String,
                    kCFNetworkProxiesHTTPPort as String,
                    kCFNetworkProxiesHTTPSEnable as String,
                    kCFNetworkProxiesHTTPSProxy as String,
                    kCFNetworkProxiesHTTPSPort as String,
                    kCFNetworkProxiesSOCKSEnable as String,
                    kCFNetworkProxiesSOCKSProxy as String,
                    kCFNetworkProxiesSOCKSPort as String,
                    kCFNetworkProxiesExceptionsList as String,
                ] {
                    if let v = sysProxies[k] { safeProxy[k] = v }
                }
            }
            // Explicitly omit ProxyAutoConfig / ProxyAutoDiscovery so unresolvable WPAD doesn't stall requests 3s.
            let sig = "\(safeProxy[kCFNetworkProxiesHTTPEnable as String] ?? 0)-\(safeProxy[kCFNetworkProxiesHTTPProxy as String] ?? "")-\(safeProxy[kCFNetworkProxiesHTTPPort as String] ?? 0)-\(safeProxy[kCFNetworkProxiesHTTPSEnable as String] ?? 0)-\(safeProxy[kCFNetworkProxiesHTTPSPort as String] ?? 0)-\(safeProxy[kCFNetworkProxiesSOCKSEnable as String] ?? 0)-\(safeProxy[kCFNetworkProxiesSOCKSPort as String] ?? 0)"
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.proxyRefreshInFlight = false
                self.lastProxyCheckTime = ProcessInfo.processInfo.systemUptime
                if self.suggestSessionCache != nil && sig == self.lastProxySignature {
                    return
                }
                self.suggestSessionCache?.invalidateAndCancel()
                let cfg = URLSessionConfiguration.ephemeral
                cfg.timeoutIntervalForRequest = 3.0
                cfg.timeoutIntervalForResource = 4.0
                cfg.httpCookieStorage = nil
                cfg.urlCache = nil
                cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
                if !safeProxy.isEmpty {
                    cfg.connectionProxyDictionary = safeProxy
                }
                self.suggestSessionCache = URLSession(configuration: cfg)
                self.lastProxySignature = sig
            }
        }
    }

    private func getSuggestSession() -> URLSession {
        refreshSuggestSessionAsync()
        return suggestSessionCache ?? fallbackSession
    }

    private var historyFileURL: URL {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        return appSupport
            .appendingPathComponent("Ego Centered Search", isDirectory: true)
            .appendingPathComponent("recent-history.json")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        loadHistoryAsync()
        refreshSuggestSessionAsync(force: true)

        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(self, name: "ego")
        web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        web.underPageBackgroundColor = .clear

        panel = SearchPanel(contentRect: NSRect(x: 0, y: 0, width: 680, height: 106),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.title = "Ego 居中搜索栏"
        panel.isFloatingPanel = true
        panel.becomesKeyOnlyIfNeeded = false
        panel.level = .floating
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isMovableByWindowBackground = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
        panel.delegate = self
        panel.isReleasedWhenClosed = false
        panel.onTab = { [weak self] in self?.web.evaluateJavaScript("window.completeMode?.()", completionHandler: nil) }

        let effect = NSVisualEffectView()
        surface = effect
        effect.material = .popover
        effect.blendingMode = .behindWindow
        effect.state = .active
        effect.wantsLayer = true
        effect.layer?.cornerRadius = 20
        effect.layer?.cornerCurve = .continuous
        effect.layer?.masksToBounds = true
        effect.layer?.borderWidth = 0.5
        panel.contentView = effect
        updateSurfaceBorder()

        effect.addSubview(web)
        web.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: effect.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: effect.trailingAnchor),
            web.topAnchor.constraint(equalTo: effect.topAnchor),
            web.bottomAnchor.constraint(equalTo: effect.bottomAnchor)
        ])
        guard let html = Bundle.main.url(forResource: "Panel", withExtension: "html") else {
            send(["type": "fatal", "message": "找不到搜索栏界面文件。"])
            NSApp.terminate(nil)
            return
        }
        web.loadFileURL(html, allowingReadAccessTo: html.deletingLastPathComponent())
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(appActivated(_:)),
            name: NSWorkspace.didActivateApplicationNotification, object: nil)

        if nativeMode {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in self?.readMessages() }
        } else {
            // Opening the app directly provides an honest visual preview, without browser access.
            show(["type": "show", "items": [], "window": ["left": 0, "top": 0, "width": 1440, "height": 900]])
        }
    }

    private func updateSurfaceBorder() {
        let isDark = panel.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        surface.layer?.borderColor = isDark
            ? NSColor(srgbRed: 1, green: 0.99, blue: 0.97, alpha: 0.12).cgColor
            : NSColor(srgbRed: 0.13, green: 0.125, blue: 0.11, alpha: 0.12).cgColor
    }

    private func loadHistoryAsync() {
        let fileURL = historyFileURL
        historyQueue.async { [weak self] in
            var cleaned: [[String: Any]] = []
            if let data = try? Data(contentsOf: fileURL),
               let raw = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] {
                for entry in raw {
                    guard let query = entry["query"] as? String,
                          !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                    var item: [String: Any] = ["query": query]
                    if let subtitle = entry["subtitle"] as? String { item["subtitle"] = subtitle }
                    if let mode = entry["mode"] as? String, !mode.isEmpty { item["mode"] = mode }
                    if let ts = entry["ts"] as? Double { item["ts"] = ts }
                    cleaned.append(item)
                    if cleaned.count >= 50 { break }
                }
            }
            DispatchQueue.main.async { [weak self] in
                guard let self, !self.historyInitializedFromDisk else { return }
                self.historyInitializedFromDisk = true
                if self.recentHistory.isEmpty {
                    self.recentHistory = cleaned
                } else {
                    var seen = Set<String>()
                    var merged = self.recentHistory
                    for item in merged {
                        let key = "\((item["mode"] as? String) ?? "")|\((item["query"] as? String ?? "").lowercased())"
                        seen.insert(key)
                    }
                    for item in cleaned where merged.count < 50 {
                        let key = "\((item["mode"] as? String) ?? "")|\((item["query"] as? String ?? "").lowercased())"
                        if seen.insert(key).inserted {
                            merged.append(item)
                        }
                    }
                    self.recentHistory = merged
                }
            }
        }
    }

    private func recordHistory(query: String, subtitle: String?, mode: String?) {
        guard mode != "c" else { return }
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 500 else { return }

        let normalizedQuery = trimmed.lowercased()
        let normalizedMode = (mode?.isEmpty == false) ? mode : nil
        recentHistory.removeAll { existing in
            let eq = (existing["query"] as? String ?? "").lowercased()
            let em = existing["mode"] as? String
            return eq == normalizedQuery && em == normalizedMode
        }

        var entry: [String: Any] = [
            "query": trimmed,
            "subtitle": (subtitle?.isEmpty == false) ? subtitle! : "最近搜索",
            "ts": Date().timeIntervalSince1970,
        ]
        if let normalizedMode {
            entry["mode"] = normalizedMode
        }
        recentHistory.insert(entry, at: 0)
        if recentHistory.count > 50 {
            recentHistory = Array(recentHistory.prefix(50))
        }

        let snapshot = recentHistory
        let fileURL = historyFileURL
        historyQueue.async {
            do {
                try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
                let data = try JSONSerialization.data(withJSONObject: snapshot, options: [])
                try data.write(to: fileURL, options: .atomic)
            } catch {
                // Ignore non-fatal local history write errors.
            }
        }
    }

    private func cancelSuggestions() {
        suggestTimer?.cancel()
        suggestTimer = nil
        for task in suggestTasks {
            task.cancel()
        }
        suggestTasks.removeAll()
    }

    private func cachedSuggestions(for key: String) -> [String]? {
        guard let entry = suggestCache[key] else { return nil }
        let now = ProcessInfo.processInfo.systemUptime
        if entry.expires <= now {
            suggestCache.removeValue(forKey: key)
            suggestCacheOrder.removeAll { $0 == key }
            return nil
        }
        return entry.items
    }

    private func storeCachedSuggestions(_ items: [String], for key: String) {
        guard !items.isEmpty else { return }
        let expires = ProcessInfo.processInfo.systemUptime + suggestCacheTTL
        if suggestCache[key] == nil {
            suggestCacheOrder.append(key)
            if suggestCacheOrder.count > suggestCacheLimit, let oldest = suggestCacheOrder.first {
                suggestCacheOrder.removeFirst()
                suggestCache.removeValue(forKey: oldest)
            }
        }
        suggestCache[key] = (items, expires)
    }

    private func handleSuggest(query: String, mode: String?, requestID: Int) {
        cancelSuggestions()
        latestSuggestRequestID = requestID

        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let activeMode = (mode?.isEmpty == false) ? mode : nil
        let lowered = trimmed.lowercased()

        guard activeMode != "c",
              !trimmed.isEmpty,
              trimmed.count <= 120,
              !lowered.hasPrefix("http://"),
              !lowered.hasPrefix("https://"),
              !lowered.hasPrefix("localhost"),
              !lowered.hasPrefix("chrome://"),
              !lowered.hasPrefix("ego://") else {
            return
        }

        let cacheKey = "\(activeMode ?? "")|\(lowered)"
        let targetToken = activeToken
        if let cached = cachedSuggestions(for: cacheKey) {
            var payload: [String: Any] = [
                "type": "suggest-results",
                "token": targetToken,
                "requestId": requestID,
                "query": query,
                "suggestions": cached,
            ]
            if let activeMode { payload["mode"] = activeMode }
            deliver(payload)
            return
        }

        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&+=?#")
        guard let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: allowed) else { return }

        let session = getSuggestSession()

        if activeMode == "b" {
            guard let url = URL(string: "https://s.search.bilibili.com/main/suggest?term=\(encoded)") else { return }
            let task = session.dataTask(with: url) { [weak self] data, _, error in
                var suggestions: [String] = []
                if error == nil, let data,
                   let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                   let result = root["result"] as? [String: Any],
                   let tags = result["tag"] as? [[String: Any]] {
                    var seen = Set<String>()
                    for tag in tags {
                        if let raw = tag["value"] as? String {
                            let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !clean.isEmpty, seen.insert(clean.lowercased()).inserted {
                                suggestions.append(clean)
                                if suggestions.count >= 6 { break }
                            }
                        }
                    }
                }
                DispatchQueue.main.async {
                    guard let self else { return }
                    if !suggestions.isEmpty {
                        self.storeCachedSuggestions(suggestions, for: cacheKey)
                    }
                    guard self.showing, self.activeToken == targetToken, requestID == self.latestSuggestRequestID else { return }
                    self.deliver([
                        "type": "suggest-results",
                        "token": targetToken,
                        "requestId": requestID,
                        "query": query,
                        "mode": "b",
                        "suggestions": suggestions,
                    ])
                }
            }
            suggestTasks = [task]
            task.resume()
            return
        }

        // Default web search: race Google + Baidu cleanly on ephemeral URLSession.
        var delivered = false
        var googleDone = false
        var baiduFallback: [String]?

        func emitWebSuggestions(_ items: [String]) {
            guard !delivered, self.showing, self.activeToken == targetToken, requestID == self.latestSuggestRequestID else { return }
            delivered = true
            self.suggestTimer?.cancel()
            self.suggestTimer = nil
            for t in self.suggestTasks { t.cancel() }
            self.suggestTasks.removeAll()
            let limited = Array(items.prefix(6))
            self.storeCachedSuggestions(limited, for: cacheKey)
            self.deliver([
                "type": "suggest-results",
                "token": targetToken,
                "requestId": requestID,
                "query": query,
                "suggestions": limited,
            ])
        }

        if let googleURL = URL(string: "https://suggestqueries.google.com/complete/search?client=firefox&hl=zh-CN&q=\(encoded)") {
            let googleTask = session.dataTask(with: googleURL) { [weak self] data, _, error in
                var items: [String] = []
                if error == nil, let data,
                   let arr = (try? JSONSerialization.jsonObject(with: data)) as? [Any], arr.count > 1,
                   let rawList = arr[1] as? [String] {
                    items = rawList.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
                }
                DispatchQueue.main.async {
                    guard let self else { return }
                    if !items.isEmpty {
                        self.googleFailUntil = 0
                    } else {
                        self.googleFailUntil = ProcessInfo.processInfo.systemUptime + 60.0
                    }
                    guard !delivered, self.showing, self.activeToken == targetToken, requestID == self.latestSuggestRequestID else { return }
                    googleDone = true
                    if !items.isEmpty {
                        emitWebSuggestions(items)
                    } else if let fb = baiduFallback, !fb.isEmpty {
                        emitWebSuggestions(fb)
                    }
                }
            }
            suggestTasks.append(googleTask)
            googleTask.resume()
        } else {
            googleDone = true
        }

        if let baiduURL = URL(string: "https://www.baidu.com/sugrec?prod=pc&wd=\(encoded)") {
            let baiduTask = session.dataTask(with: baiduURL) { [weak self] data, _, error in
                var items: [String] = []
                if error == nil, let data,
                   let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                   let list = obj["g"] as? [[String: Any]] {
                    var seen = Set<String>()
                    for row in list {
                        if let q = row["q"] as? String {
                            let clean = q.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !clean.isEmpty, seen.insert(clean.lowercased()).inserted {
                                items.append(clean)
                                if items.count >= 6 { break }
                            }
                        }
                    }
                }
                DispatchQueue.main.async {
                    guard let self, !delivered, self.showing, self.activeToken == targetToken, requestID == self.latestSuggestRequestID else { return }
                    if !items.isEmpty {
                        baiduFallback = items
                        let now = ProcessInfo.processInfo.systemUptime
                        if googleDone || now < self.googleFailUntil {
                            emitWebSuggestions(items)
                        } else {
                            let timer = DispatchWorkItem {
                                emitWebSuggestions(items)
                            }
                            self.suggestTimer?.cancel()
                            self.suggestTimer = timer
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.18, execute: timer)
                        }
                    }
                }
            }
            suggestTasks.append(baiduTask)
            baiduTask.resume()
        }
    }

    private func send(_ message: [String: Any]) {
        guard nativeMode else { return }
        output.async {
            guard let data = try? JSONSerialization.data(withJSONObject: message), data.count < 1_048_576 else { return }
            var length = UInt32(data.count).littleEndian
            var packet = Data(bytes: &length, count: 4)
            packet.append(data)
            do { try FileHandle.standardOutput.write(contentsOf: packet) } catch { /* Browser disconnected. */ }
        }
    }

    private func readExactly(_ count: Int) -> Data? {
        var data = Data()
        while data.count < count {
            guard let chunk = try? FileHandle.standardInput.read(upToCount: count - data.count), !chunk.isEmpty else { return nil }
            data.append(chunk)
        }
        return data
    }

    private func readMessages() {
        while let header = readExactly(4) {
            let size = header.enumerated().reduce(UInt32(0)) { $0 | (UInt32($1.element) << ($1.offset * 8)) }
            guard size > 0, size <= 1_048_576, let data = readExactly(Int(size)),
                  let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { break }
            DispatchQueue.main.async { [weak self] in self?.receive(message) }
        }
        DispatchQueue.main.async { NSApp.terminate(nil) }
    }

    private func receive(_ message: [String: Any]) {
        switch message["type"] as? String {
        case "show":
            activeToken = message["token"] as? Int ?? 0
            show(message)
        case "toggle":
            activeToken = message["token"] as? Int ?? 0
            if showing { hide() } else { show(message) }
        case "dismiss":
            if (message["token"] as? Int) == activeToken { hide() }
        case "results", "error", "chat-chunk":
            if (message["token"] as? Int) == activeToken { deliver(message) }
        default: break
        }
    }

    private func show(_ message: [String: Any]) {
        queuedShowTime = ProcessInfo.processInfo.systemUptime
        cancelSuggestions()
        latestSuggestRequestID = 0
        guard loaded else { pending = message; return }
        updateSurfaceBorder()
        guard let primary = NSScreen.screens.first else { return }
        let window = message["window"] as? [String: Any] ?? [:]
        let left = (window["left"] as? NSNumber)?.doubleValue ?? 0
        let top = (window["top"] as? NSNumber)?.doubleValue ?? 0
        let browserWidth = (window["width"] as? NSNumber)?.doubleValue ?? primary.visibleFrame.width
        let browserHeight = (window["height"] as? NSNumber)?.doubleValue ?? primary.visibleFrame.height
        let browserRect = NSRect(x: left, y: primary.frame.maxY - top - browserHeight, width: browserWidth, height: browserHeight)
        let screen = NSScreen.screens.max { a, b in
            let aa = a.frame.intersection(browserRect), bb = b.frame.intersection(browserRect)
            return aa.width * aa.height < bb.width * bb.height
        } ?? primary
        let usable = screen.visibleFrame
        let width = min(680.0, max(320.0, browserWidth - 64), usable.width - 24)
        maximumHeight = min(640.0, max(106.0, browserHeight - 140), usable.height - 48)
        let height = min(maximumHeight, 106)
        let x = max(usable.minX + 12, min(left + (browserWidth - width) / 2, usable.maxX - width - 12))
        let desiredTop = primary.frame.maxY - top - min(116.0, browserHeight * 0.14)
        let y = max(usable.minY + 16, min(desiredTop - height, usable.maxY - height - 16))
        targetFrame = NSRect(x: x, y: y, width: width, height: height)
        panelTop = targetFrame.maxY
        maximumHeight = min(maximumHeight, panelTop - usable.minY - 16)
        layoutRequestID = 0
        resizeGeneration += 1
        let wasVisible = panel.isVisible
        if !wasVisible {
            panel.alphaValue = 0
        }
        panel.setFrame(targetFrame, display: false)
        showing = true
        animationGeneration += 1
        let generation = animationGeneration
        var shown = message
        shown["type"] = "show"
        shown["history"] = recentHistory
        deliver(shown)
        panel.orderFrontRegardless()
        panel.makeKey()
        panel.makeFirstResponder(web)
        let reduced = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let duration = reduced ? 0.09 : 0.24
        let readyToShow = (ProcessInfo.processInfo.systemUptime - queuedShowTime) * 1000
        let initialScale = wasVisible ? (surface.layer?.presentation()?.value(forKeyPath: "transform.scale") as? Double ?? 0.972) : 0.972
        let startSample: [String: Double] = [
            "ms": readyToShow,
            "alpha": Double(panel.alphaValue),
            "y": Double(panel.frame.minY),
            "scale": initialScale,
        ]
        NSAnimationContext.runAnimationGroup { context in
            context.duration = duration
            context.timingFunction = CAMediaTimingFunction(controlPoints: 0.16, 1, 0.3, 1)
            panel.animator().alphaValue = 1
        } completionHandler: { [weak self] in
            guard let self, generation == self.animationGeneration, self.showing else { return }
            let elapsed = (ProcessInfo.processInfo.systemUptime - self.queuedShowTime) * 1000
            let endSample: [String: Double] = [
                "ms": elapsed,
                "alpha": Double(self.panel.alphaValue),
                "y": Double(self.panel.frame.minY),
                "scale": 1.0,
            ]
            self.send(["type": "presented", "token": self.activeToken, "readyToShowMs": readyToShow,
                       "transitionMs": duration * 1000, "elapsedMs": elapsed,
                       "samples": [startSample, endSample]])
        }
        if !reduced {
            let curve = CAMediaTimingFunction(controlPoints: 0.16, 1, 0.3, 1)
            let reveal = CABasicAnimation(keyPath: "transform.scale")
            reveal.fromValue = initialScale
            reveal.toValue = 1
            reveal.duration = duration
            reveal.timingFunction = curve
            surface.layer?.add(reveal, forKey: "search-reveal")

            let slide = CABasicAnimation(keyPath: "transform.translation.y")
            slide.fromValue = 7
            slide.toValue = 0
            slide.duration = duration
            slide.timingFunction = curve
            surface.layer?.add(slide, forKey: "search-reveal-y")
        }
        if mouseMonitor == nil {
            mouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
                guard let self, !self.panel.frame.contains(NSEvent.mouseLocation) else { return }
                self.hide()
            }
        }
    }

    private func hide() {
        guard showing else { return }
        showing = false
        cancelSuggestions()
        resizeGeneration += 1
        animationGeneration += 1
        let generation = animationGeneration
        if let monitor = mouseMonitor { NSEvent.removeMonitor(monitor); mouseMonitor = nil }
        send(["type": "closed", "token": activeToken])
        NSAnimationContext.runAnimationGroup { context in
            context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0.07 : 0.13
            context.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0, 1, 1)
            panel.animator().alphaValue = 0
        } completionHandler: { [weak self] in
            guard let self, generation == self.animationGeneration, !self.showing else { return }
            self.panel.orderOut(nil)
            self.surface.layer?.removeAnimation(forKey: "search-reveal")
            if !self.nativeMode { NSApp.terminate(nil) }
        }
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            let exit = CABasicAnimation(keyPath: "transform.scale")
            exit.fromValue = surface.layer?.presentation()?.value(forKeyPath: "transform.scale") ?? 1
            exit.toValue = 0.99
            exit.duration = 0.13
            exit.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0, 1, 1)
            exit.fillMode = .forwards
            exit.isRemovedOnCompletion = false
            surface.layer?.add(exit, forKey: "search-reveal")
        }
    }

    @objc private func appActivated(_ note: Notification) {
        guard showing, let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
        if app.bundleIdentifier != "com.citrolabs.ego.lite" && app.processIdentifier != ProcessInfo.processInfo.processIdentifier { hide() }
    }

    func windowDidResignKey(_ notification: Notification) {
        // Nonactivating panels can briefly lose key status during WebKit editing
        // and paste. Outside clicks and application activation own dismissal.
        DispatchQueue.main.async { [weak self] in
            guard let self, self.showing, self.panel.isVisible, !self.panel.isKeyWindow,
                  let app = NSWorkspace.shared.frontmostApplication,
                  app.bundleIdentifier == "com.citrolabs.ego.lite" || app.processIdentifier == ProcessInfo.processInfo.processIdentifier else { return }
            self.panel.makeKey()
        }
    }

    private func resize(to height: Double, token: Int, requestID: Int) {
        guard showing, token == activeToken, requestID >= layoutRequestID, height.isFinite else { return }
        layoutRequestID = requestID
        let bounded = min(maximumHeight, max(106, CGFloat(height)))
        guard abs(targetFrame.height - bounded) > 0.5 else { return }
        targetFrame = NSRect(x: targetFrame.minX, y: panelTop - bounded, width: targetFrame.width, height: bounded)
        resizeGeneration += 1
        let generation = resizeGeneration
        NSAnimationContext.runAnimationGroup { context in
            context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : 0.20
            context.timingFunction = CAMediaTimingFunction(controlPoints: 0.16, 1, 0.3, 1)
            panel.animator().setFrame(targetFrame, display: true)
        } completionHandler: { [weak self] in
            guard let self, self.showing, generation == self.resizeGeneration else { return }
            self.send(["type": "resized", "token": token, "height": self.panel.frame.height, "top": self.panel.frame.maxY])
        }
    }

    private func deliver(_ message: [String: Any]) {
        guard loaded else { return }
        web.callAsyncJavaScript("window.receive(m)", arguments: ["m": message], in: nil, in: .page, completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        // Force initial WebKit layout and native surface creation off the user's
        // critical path. The zero-alpha window never takes keyboard focus.
        panel.alphaValue = 0
        if let screen = NSScreen.screens.first {
            panel.setFrameOrigin(NSPoint(x: screen.visibleFrame.midX - 340, y: screen.visibleFrame.midY - 53))
        }
        panel.orderFrontRegardless()
        panel.displayIfNeeded()
        panel.makeFirstResponder(web)
        web.evaluateJavaScript("document.querySelector('#query').focus(); document.body.offsetHeight") { [weak self] _, _ in
            guard let self else { return }
            self.web.takeSnapshot(with: nil) { [weak self] _, _ in
                guard let self else { return }
                self.panel.orderOut(nil)
                self.send(["type": "ready"])
                if let message = self.pending { self.pending = nil; self.show(message) }
            }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        if type == "layout", let height = body["height"] as? Double, let token = body["token"] as? Int {
            resize(to: height, token: token, requestID: body["requestId"] as? Int ?? 0)
        }
        else if type == "close" { hide() }
        else if type == "copy", let value = body["text"] as? String, value.utf8.count < 1_000_000 {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(value, forType: .string)
        }
        else if type == "suggest", let query = body["query"] as? String {
            let requestID = body["requestId"] as? Int ?? 0
            let mode = body["mode"] as? String
            handleSuggest(query: query, mode: mode, requestID: requestID)
        }
        else if type == "record-history", let query = body["query"] as? String {
            let subtitle = body["subtitle"] as? String
            let mode = body["mode"] as? String
            recordHistory(query: query, subtitle: subtitle, mode: mode)
        }
        else if ["query", "submit", "open-chat", "open-link", "mode-change", "component"].contains(type) {
            var forwarded = body
            forwarded["token"] = activeToken
            send(forwarded)
        }
        else if type == "painted" {
            send(["type": "painted", "token": activeToken, "inputFocused": body["inputFocused"] as? Bool ?? false,
                  "nativePaintMs": (ProcessInfo.processInfo.systemUptime - queuedShowTime) * 1000])
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // This UI never navigates to untrusted content. Browser navigation happens in the extension.
        decisionHandler(navigationAction.request.url?.isFileURL == true ? .allow : .cancel)
    }
}

let application = NSApplication.shared
let delegate = SearchHost()
application.delegate = delegate
application.run()
