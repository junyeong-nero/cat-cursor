import ApplicationServices
import Carbon
import Cocoa
import CoreGraphics
import Foundation
import ServiceManagement
import WebKit

// MARK: - Constants & Catalog

private let appName = "Cat Cursor"
private let bundleId = "com.junyeongnero.catcursor"
private let schemeName = "catcursor"
private let studioWidth: CGFloat = 424
private let studioHeight: CGFloat = 540

private let moveMinIntervalSec: CFAbsoluteTime = 1.0 / 120.0
private let pollIntervalSec: TimeInterval = 1.0 / 120.0
private let fullscreenCheckIntervalSec: TimeInterval = 0.25
private let trustCheckIntervalSec: CFAbsoluteTime = 1.0
private let systemDefinedEventRawValue: UInt32 = 14
private let nxKeyTypeSoundUp = 0
private let nxKeyTypeSoundDown = 1
private let nxKeyTypeMute = 7

private let fullscreenExcludedOwners: Set<String> = [
    "Dock",
    "Window Server",
    "Finder",
    "Wallpaper",
    "Control Center",
    "Notification Center",
    "SystemUIServer",
    "Spotlight",
    "CoreServicesUIAgent",
]

private struct CoatOption {
    let id: String
    let label: String
    let category: String
}

private let coatOptions: [CoatOption] = [
    CoatOption(id: "black", label: "Black Cat", category: "cat"),
    CoatOption(id: "orange", label: "Orange Tabby", category: "cat"),
    CoatOption(id: "tuxedo", label: "Tuxedo", category: "cat"),
    CoatOption(id: "calico", label: "Calico", category: "cat"),
    CoatOption(id: "siamese", label: "Siamese", category: "cat"),
    CoatOption(id: "white", label: "Odd-Eye White", category: "cat"),
    CoatOption(id: "greyTabby", label: "Grey Tabby", category: "cat"),
    CoatOption(id: "british", label: "British Shorthair", category: "cat"),
    CoatOption(id: "ghost", label: "Ghost Cat", category: "cat"),
    CoatOption(id: "capybara", label: "Capybara", category: "friend"),
    CoatOption(id: "shiba", label: "Shiba Inu", category: "friend"),
    CoatOption(id: "corgi", label: "Corgi", category: "friend"),
    CoatOption(id: "panda", label: "Giant Panda", category: "friend"),
    CoatOption(id: "bunny", label: "Lop Bunny", category: "friend"),
    CoatOption(id: "duck", label: "Yellow Duck", category: "friend"),
    CoatOption(id: "redPanda", label: "Red Panda", category: "friend"),
]

private let validCoatIds: Set<String> = Set(coatOptions.map(\.id))

private let accessoryOptions: [(id: String, label: String)] = [
    ("none", "None"),
    ("tangerine", "Tangerine"),
    ("frogHat", "Frog Hat"),
    ("ribbon", "Pink Ribbon"),
    ("bread", "Toast Collar"),
    ("crown", "Golden Crown"),
    ("sprout", "Leaf Sprout"),
]

private let validAccessoryIds: Set<String> = Set(accessoryOptions.map(\.id))

private let sizePresets: [(label: String, scale: Double)] = [
    ("Micro (0.25×)", 0.25),
    ("Tiny (0.45×)", 0.45),
    ("Small (0.7×)", 0.7),
    ("Medium (0.95×)", 0.95),
    ("Large (1.25×)", 1.25),
    ("Jumbo (1.6×)", 1.6),
]

private let volumePresets: [(label: String, volume: Double)] = [
    ("Quiet (20%)", 0.2),
    ("Soft (45%)", 0.45),
    ("Medium (70%)", 0.7),
    ("Loud (100%)", 1.0),
]

private let trickOptions: [(label: String, clip: String)] = [
    ("Meow", "meow"),
    ("Purr 360°", "purr360"),
    ("Spin & Fall", "spinFall"),
    ("Roll", "roll"),
    ("Stretch", "stretch"),
    ("Nap", "lieDown"),
]

private let validClips: Set<String> = [
    "idle", "walk", "run", "sit", "loading", "lieDown", "sleep", "wake",
    "pawLeft", "pawRight", "pawBoth", "spinFall", "purr360", "stretch", "meow", "roll",
]

// MARK: - Settings Persistence

struct DesktopSettings: Codable {
    var coat: String = "black"
    var accessory: String = "none"
    var scale: Double = 0.95
    var soundEnabled: Bool = true
    var volume: Double = 0.45
    var paused: Bool = false
    var hideInFullscreen: Bool = true
    var showHotspotDot: Bool = false
    var debugBones: Bool = false
    var launchAtLogin: Bool = false

    mutating func sanitize() {
        if !validCoatIds.contains(coat) { coat = "black" }
        if !validAccessoryIds.contains(accessory) { accessory = "none" }
        if !scale.isFinite { scale = 0.95 }
        scale = min(2.5, max(0.25, scale))
        if !volume.isFinite { volume = 0.45 }
        volume = min(1.0, max(0.0, volume))
    }

    static func decodeLoose(from dict: [String: Any], base: DesktopSettings = DesktopSettings()) -> DesktopSettings {
        var s = base
        if let v = dict["coat"] as? String { s.coat = v }
        if let v = dict["accessory"] as? String { s.accessory = v }
        if let v = dict["scale"] as? Double { s.scale = v }
        else if let v = dict["scale"] as? NSNumber { s.scale = v.doubleValue }
        if let v = dict["soundEnabled"] as? Bool { s.soundEnabled = v }
        if let v = dict["volume"] as? Double { s.volume = v }
        else if let v = dict["volume"] as? NSNumber { s.volume = v.doubleValue }
        if let v = dict["paused"] as? Bool { s.paused = v }
        if let v = dict["hideInFullscreen"] as? Bool { s.hideInFullscreen = v }
        if let v = dict["showHotspotDot"] as? Bool { s.showHotspotDot = v }
        if let v = dict["debugBones"] as? Bool { s.debugBones = v }
        if let v = dict["launchAtLogin"] as? Bool { s.launchAtLogin = v }
        s.sanitize()
        return s
    }

    func toJSON() -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        if let data = try? encoder.encode(self), let str = String(data: data, encoding: .utf8) {
            return str
        }
        return "{}"
    }
}

private func settingsFileURL() -> URL {
    let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support")
    return appSupport
        .appendingPathComponent(appName, isDirectory: true)
        .appendingPathComponent("cat-cursor-settings.json")
}

private func loadDesktopSettings() -> DesktopSettings {
    let url = settingsFileURL()
    guard let data = try? Data(contentsOf: url),
          let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
        return DesktopSettings()
    }
    return DesktopSettings.decodeLoose(from: raw)
}

private func saveDesktopSettings(_ settings: DesktopSettings) {
    var safe = settings
    safe.sanitize()
    let url = settingsFileURL()
    let dir = url.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let tmp = url.appendingPathExtension("tmp")
    if let data = (safe.toJSON() + "\n").data(using: .utf8) {
        do {
            try data.write(to: tmp, options: .atomic)
            if FileManager.default.fileExists(atPath: url.path) {
                try FileManager.default.removeItem(at: url)
            }
            try FileManager.default.moveItem(at: tmp, to: url)
        } catch {
            try? data.write(to: url, options: .atomic)
        }
    }
}

// MARK: - Coordinate Conversion (Quartz top-left <-> AppKit bottom-left)

private func primaryDisplayHeight() -> CGFloat {
    if let primary = NSScreen.screens.first(where: { $0.frame.origin == .zero }) {
        return primary.frame.height
    }
    return NSScreen.screens.first?.frame.height ?? 1080
}

private func quartzToAppKit(_ rect: CGRect) -> NSRect {
    let ph = primaryDisplayHeight()
    return NSRect(
        x: rect.origin.x,
        y: ph - rect.origin.y - rect.size.height,
        width: rect.size.width,
        height: rect.size.height
    )
}

private func appKitToQuartz(_ rect: NSRect) -> CGRect {
    let ph = primaryDisplayHeight()
    return CGRect(
        x: rect.origin.x,
        y: ph - rect.origin.y - rect.size.height,
        width: rect.size.width,
        height: rect.size.height
    )
}

private func virtualDesktopQuartzBounds() -> CGRect {
    var displayCount: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &displayCount) == .success, displayCount > 0 else {
        return CGRect(x: 0, y: 0, width: 1280, height: 800)
    }
    var displays = [CGDirectDisplayID](repeating: 0, count: Int(displayCount))
    guard CGGetActiveDisplayList(displayCount, &displays, &displayCount) == .success else {
        return CGRect(x: 0, y: 0, width: 1280, height: 800)
    }
    var unionRect = CGDisplayBounds(displays[0])
    for i in 1..<Int(displayCount) {
        unionRect = unionRect.union(CGDisplayBounds(displays[i]))
    }
    return unionRect.integral
}

private func computeOverlayWindowSize(scale: Double) -> CGFloat {
    let safe = scale.isFinite ? scale : 0.95
    return CGFloat(min(560, max(200, Int((safe * 220.0 + 90.0).rounded()))))
}

// MARK: - Local Asset Scheme Handler (catcursor://app/...)

final class LocalAssetSchemeHandler: NSObject, WKURLSchemeHandler {
    private let rootDir: URL

    init(rootDir: URL) {
        self.rootDir = rootDir.standardizedFileURL
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorBadURL))
            return
        }

        var relPath = url.path
        if relPath.hasPrefix("/") {
            relPath.removeFirst()
        }
        if relPath.isEmpty {
            relPath = "renderer.html"
        }

        let fileURL = rootDir.appendingPathComponent(relPath).standardizedFileURL
        guard fileURL.path.hasPrefix(rootDir.path),
              FileManager.default.fileExists(atPath: fileURL.path),
              let data = try? Data(contentsOf: fileURL)
        else {
            let resp = HTTPURLResponse(
                url: url,
                statusCode: 404,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "text/plain"]
            )!
            urlSchemeTask.didReceive(resp)
            urlSchemeTask.didReceive(Data("Not Found".utf8))
            urlSchemeTask.didFinish()
            return
        }

        let mime = mimeType(for: fileURL.pathExtension.lowercased())
        let headers: [String: String] = [
            "Content-Type": mime,
            "Content-Length": String(data.count),
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
        ]
        let response = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        )!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {}

    private func mimeType(for ext: String) -> String {
        switch ext {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "json": return "application/json; charset=utf-8"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}

private let debugLogEnabled = ProcessInfo.processInfo.environment["CAT_CURSOR_DEBUG"] == "1"

private func debugLog(_ msg: String) {
    if debugLogEnabled {
        fputs("[CatCursor] \(msg)\n", stderr)
        fflush(stderr)
    }
}

// MARK: - Transparent Non-Activating Panels

final class OverlayPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        frameRect
    }
}

final class StudioPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

// MARK: - Preload Bridge Script injected into WKWebView

private let catBridgeUserScriptSource = """
(function() {
  if (window.catDesktop) return;
  const listeners = {
    input: new Set(),
    settings: new Set(),
    bounds: new Set(),
    trick: new Set(),
    meow: new Set(),
  };

  window.__catDispatch = function(channel, payload) {
    const set = listeners[channel];
    if (!set) return;
    set.forEach(function(fn) {
      try { fn(payload); } catch (e) {}
    });
  };

  function post(msg) {
    try {
      window.webkit.messageHandlers.catBridge.postMessage(msg);
    } catch (e) {}
  }

  function syncCall(tag, payload) {
    try {
      const raw = window.prompt(payload === undefined ? tag : (tag + ':' + JSON.stringify(payload)));
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function sub(channel, fn) {
    listeners[channel].add(fn);
    return function() { listeners[channel].delete(fn); };
  }

  window.catDesktop = {
    platform: 'darwin',
    getSettings: function() {
      return Promise.resolve(syncCall('__cat_getSettings'));
    },
    getBounds: function() {
      return Promise.resolve(syncCall('__cat_getBounds'));
    },
    onInput: function(fn) { return sub('input', fn); },
    onSettings: function(fn) { return sub('settings', fn); },
    onBounds: function(fn) { return sub('bounds', fn); },
    onTrick: function(fn) { return sub('trick', fn); },
    onMeow: function(fn) { return sub('meow', fn); },
    setScale: function(scale, commit) {
      post({ type: 'setScale', scale: scale, commit: Boolean(commit) });
    },
    updateSettings: function(patch, commit) {
      post({ type: 'updateSettings', patch: patch, commit: commit !== false });
    },
    triggerTrick: function(clip) {
      post({ type: 'triggerTrick', clip: clip });
    },
    closeSizePopup: function() {
      post({ type: 'closeSizePopup' });
    },
    recenterOverlay: function(x, y, size) {
      return syncCall('__cat_recenter', { x: x, y: y, size: size });
    },
  };

  window.addEventListener('error', function(e) {
    post({ type: 'jsError', message: String(e.message || e.error || 'unknown error') });
  });
})();
"""

// MARK: - Main Application Controller

@MainActor
final class CatCursorApp: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKUIDelegate, WKNavigationDelegate, NSWindowDelegate {
    private var settings: DesktopSettings = loadDesktopSettings()
    private var rendererDistDir: URL!
    private var schemeHandler: LocalAssetSchemeHandler!

    private var statusItem: NSStatusItem!
    private var overlayPanel: OverlayPanel?
    private var overlayWebView: WKWebView?
    private var overlayReady = false

    private var studioPanel: StudioPanel?
    private var studioWebView: WKWebView?
    private var studioReady = false

    private var desktopBounds: CGRect = CGRect(x: 0, y: 0, width: 1280, height: 800)
    private var windowQuartzBounds: CGRect = CGRect(x: 0, y: 0, width: 320, height: 320)

    // Native input & fullscreen monitoring
    fileprivate var eventTap: CFMachPort?
    private var runLoopSource: CFRunLoopSource?
    private var pollTimer: DispatchSourceTimer?
    private var fullscreenTimer: DispatchSourceTimer?
    private var workspaceObservers: [NSObjectProtocol] = []
    private var screenObserver: NSObjectProtocol?
    private var lastMoveEmitTime: CFAbsoluteTime = 0
    private var lastTrustCheckTime: CFAbsoluteTime = 0
    private var lastPolledX: Double = .nan
    private var lastPolledY: Double = .nan
    private var lastLeftDown = false
    private var lastRightDown = false
    private var lastOtherDown = false
    private var accessibilityTrusted = false
    private var fullscreenActive = false
    private let selfPid: Int32 = getpid()

    // Global Carbon HotKeys (work without Accessibility permission!)
    private var hotKeyRefs: [EventHotKeyRef] = []
    private var hotKeyHandlerRef: EventHandlerRef?

    // MARK: Lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Single-instance check
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
        if running.count > 1 {
            NSApp.terminate(nil)
            return
        }

        NSApp.setActivationPolicy(.accessory)

        rendererDistDir = resolveRendererDistDir()
        schemeHandler = LocalAssetSchemeHandler(rootDir: rendererDistDir)

        desktopBounds = virtualDesktopQuartzBounds()
        applyLoginItemSetting(settings.launchAtLogin)

        setupStatusItem()
        setupOverlayWindow()
        installGlobalHotKeys()
        startInputAndFullscreenMonitoring()

        screenObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.handleDisplayChange()
            }
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        stopMonitoring()
        unregisterGlobalHotKeys()
        if let obs = screenObserver {
            NotificationCenter.default.removeObserver(obs)
        }
        closeStudioPopup()
    }

    private func resolveRendererDistDir() -> URL {
        if let resURL = Bundle.main.resourceURL {
            let packaged = resURL.appendingPathComponent("renderer-dist", isDirectory: true)
            if FileManager.default.fileExists(atPath: packaged.appendingPathComponent("renderer.html").path) {
                return packaged
            }
        }
        let devFallback = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent("renderer-dist", isDirectory: true)
        return devFallback
    }

    // MARK: WebView Configuration

    private func makeWebViewConfiguration() -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.setURLSchemeHandler(schemeHandler, forURLScheme: schemeName)

        let ucc = WKUserContentController()
        let userScript = WKUserScript(
            source: catBridgeUserScriptSource,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        ucc.addUserScript(userScript)
        ucc.add(self, name: "catBridge")
        config.userContentController = ucc
        return config
    }

    // MARK: Floating Compact Sprite Overlay Window

    private func setupOverlayWindow() {
        let winSize = computeOverlayWindowSize(scale: settings.scale)
        let cursor = CGEvent(source: nil)?.location ?? CGPoint(x: desktopBounds.midX, y: desktopBounds.midY)
        let initialQuartz = CGRect(
            x: (cursor.x - winSize * 0.5).rounded(),
            y: (cursor.y - winSize * 0.5).rounded(),
            width: winSize,
            height: winSize
        )
        let initialAppKit = quartzToAppKit(initialQuartz)

        let panel = OverlayPanel(
            contentRect: initialAppKit,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.isMovable = false
        panel.hidesOnDeactivate = false
        panel.level = .screenSaver
        panel.collectionBehavior = [
            .canJoinAllSpaces,
            .fullScreenAuxiliary,
            .stationary,
            .ignoresCycle,
        ]

        let webView = WKWebView(frame: NSRect(origin: .zero, size: initialAppKit.size), configuration: makeWebViewConfiguration())
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        webView.uiDelegate = self
        webView.navigationDelegate = self

        panel.contentView = webView
        panel.orderFrontRegardless()

        overlayPanel = panel
        overlayWebView = webView
        windowQuartzBounds = appKitToQuartz(panel.frame)

        if let url = URL(string: "\(schemeName)://app/renderer.html") {
            webView.load(URLRequest(url: url))
        }
    }

    private func handleDisplayChange() {
        desktopBounds = virtualDesktopQuartzBounds()
        if let panel = overlayPanel {
            windowQuartzBounds = appKitToQuartz(panel.frame)
        }
        pushBoundsToOverlay()
    }

    private func combinedBoundsJSON() -> String {
        let d = desktopBounds
        let w = windowQuartzBounds
        return """
        {"x":\(Int(d.origin.x.rounded())),"y":\(Int(d.origin.y.rounded())),"width":\(max(1, Int(d.size.width.rounded()))),"height":\(max(1, Int(d.size.height.rounded()))),"window":{"x":\(Int(w.origin.x.rounded())),"y":\(Int(w.origin.y.rounded())),"width":\(max(1, Int(w.size.width.rounded()))),"height":\(max(1, Int(w.size.height.rounded())))}}
        """
    }

    private func windowBoundsJSON() -> String {
        let w = windowQuartzBounds
        return """
        {"x":\(Int(w.origin.x.rounded())),"y":\(Int(w.origin.y.rounded())),"width":\(max(1, Int(w.size.width.rounded()))),"height":\(max(1, Int(w.size.height.rounded())))}
        """
    }

    private func recenterOverlayWindow(targetQuartzX: CGFloat, targetQuartzY: CGFloat, size: CGFloat) -> String {
        guard let panel = overlayPanel else {
            return windowBoundsJSON()
        }
        let clampedSize = min(600, max(200, size.rounded()))
        let targetQuartz = CGRect(
            x: targetQuartzX.rounded(),
            y: targetQuartzY.rounded(),
            width: clampedSize,
            height: clampedSize
        )
        let targetAppKit = quartzToAppKit(targetQuartz)
        let curFrame = panel.frame

        if abs(curFrame.size.width - clampedSize) > 0.5 || abs(curFrame.size.height - clampedSize) > 0.5 {
            panel.setFrame(targetAppKit, display: false, animate: false)
        } else if abs(curFrame.origin.x - targetAppKit.origin.x) > 0.5 || abs(curFrame.origin.y - targetAppKit.origin.y) > 0.5 {
            // Pure origin shift avoids backing IOSurface reallocation.
            panel.setFrameOrigin(targetAppKit.origin)
        }

        windowQuartzBounds = appKitToQuartz(panel.frame)
        return windowBoundsJSON()
    }

    // MARK: Companion Studio Popup (Destroyed immediately on close -> 0MB idle RAM!)

    private func toggleStudioPopup() {
        if studioPanel != nil {
            closeStudioPopup()
            return
        }
        openStudioPopup()
    }

    private func openStudioPopup() {
        closeStudioPopup()

        let cursor = CGEvent(source: nil)?.location ?? CGPoint(x: desktopBounds.midX, y: desktopBounds.midY)
        let targetScreen = NSScreen.screens.first(where: {
            appKitToQuartz($0.frame).contains(cursor)
        }) ?? NSScreen.main ?? NSScreen.screens.first

        let workAreaQuartz = targetScreen.map { appKitToQuartz($0.visibleFrame) }
            ?? CGRect(x: 0, y: 30, width: 1280, height: 770)

        var targetX = workAreaQuartz.maxX - studioWidth - 18
        var targetY = workAreaQuartz.minY + 10

        if let btnWindow = statusItem.button?.window {
            let btnQuartz = appKitToQuartz(btnWindow.frame)
            if btnQuartz.width > 0 && btnQuartz.height > 0 {
                targetX = (btnQuartz.midX - studioWidth * 0.5).rounded()
                targetY = btnQuartz.maxY + 6
            }
        }

        let clampedX = max(workAreaQuartz.minX + 8, min(workAreaQuartz.maxX - studioWidth - 8, targetX))
        let clampedY = max(workAreaQuartz.minY + 8, min(workAreaQuartz.maxY - studioHeight - 8, targetY))
        let frameAppKit = quartzToAppKit(CGRect(x: clampedX, y: clampedY, width: studioWidth, height: studioHeight))

        let panel = StudioPanel(
            contentRect: frameAppKit,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .popUpMenu
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        panel.delegate = self

        let webView = WKWebView(frame: NSRect(origin: .zero, size: frameAppKit.size), configuration: makeWebViewConfiguration())
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        webView.uiDelegate = self
        webView.navigationDelegate = self

        panel.contentView = webView
        studioPanel = panel
        studioWebView = webView
        studioReady = false

        if let url = URL(string: "\(schemeName)://app/size-popup.html") {
            webView.load(URLRequest(url: url))
        }

        NSApp.activate(ignoringOtherApps: true)
        panel.makeKeyAndOrderFront(nil)
    }

    private func closeStudioPopup() {
        guard let panel = studioPanel else { return }
        studioPanel = nil
        studioReady = false

        if let wv = studioWebView {
            wv.stopLoading()
            wv.configuration.userContentController.removeScriptMessageHandler(forName: "catBridge")
            wv.navigationDelegate = nil
            wv.uiDelegate = nil
            wv.removeFromSuperview()
            studioWebView = nil
        }

        panel.delegate = nil
        panel.orderOut(nil)
        panel.close()

        saveDesktopSettings(settings)
        rebuildMenu()
    }

    func windowDidResignKey(_ notification: Notification) {
        if let win = notification.object as? NSWindow, win === studioPanel {
            closeStudioPopup()
        }
    }

    // MARK: WKNavigationDelegate / WKUIDelegate / WKScriptMessageHandler

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        debugLog("didFinish url=\(webView.url?.absoluteString ?? "nil")")
        if webView === overlayWebView {
            overlayReady = true
            pushBoundsToOverlay()
            pushSettingsToOverlay()
            pushInputToOverlay("{\"type\":\"fullscreen\",\"active\":\(fullscreenActive ? "true" : "false")}")
            emitCurrentCursorOnce()
        } else if webView === studioWebView {
            studioReady = true
            pushSettingsToStudio()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        debugLog("didFail: \(error.localizedDescription)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        debugLog("didFailProvisional: \(error.localizedDescription)")
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        if prompt == "__cat_getSettings" {
            debugLog("prompt getSettings")
            completionHandler(settings.toJSON())
            return
        }
        if prompt == "__cat_getBounds" {
            desktopBounds = virtualDesktopQuartzBounds()
            if let panel = overlayPanel {
                windowQuartzBounds = appKitToQuartz(panel.frame)
            }
            debugLog("prompt getBounds -> \(combinedBoundsJSON())")
            completionHandler(combinedBoundsJSON())
            return
        }
        if prompt.hasPrefix("__cat_recenter:") {
            let jsonPart = String(prompt.dropFirst("__cat_recenter:".count))
            if let data = jsonPart.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let x = (obj["x"] as? NSNumber)?.doubleValue,
               let y = (obj["y"] as? NSNumber)?.doubleValue,
               let size = (obj["size"] as? NSNumber)?.doubleValue,
               x.isFinite, y.isFinite, size.isFinite
            {
                let res = recenterOverlayWindow(targetQuartzX: CGFloat(x), targetQuartzY: CGFloat(y), size: CGFloat(size))
                debugLog("prompt recenter(\(Int(x)),\(Int(y)),\(Int(size))) -> \(res)")
                completionHandler(res)
                return
            }
            completionHandler(windowBoundsJSON())
            return
        }
        completionHandler(nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "catBridge",
              let body = message.body as? [String: Any],
              let type = body["type"] as? String
        else {
            return
        }

        switch type {
        case "setScale":
            if let num = body["scale"] as? NSNumber {
                let commit = (body["commit"] as? Bool) ?? false
                settings.scale = num.doubleValue
                settings.sanitize()
                if commit {
                    saveDesktopSettings(settings)
                    rebuildMenu()
                    pushSettingsToStudio()
                }
                pushSettingsToOverlay()
            }

        case "updateSettings":
            if let patch = body["patch"] as? [String: Any] {
                let commit = (body["commit"] as? Bool) ?? true
                let prevLogin = settings.launchAtLogin
                settings = DesktopSettings.decodeLoose(from: patch, base: settings)
                if settings.launchAtLogin != prevLogin {
                    applyLoginItemSetting(settings.launchAtLogin)
                }
                if commit {
                    saveDesktopSettings(settings)
                    rebuildMenu()
                    pushSettingsToStudio()
                }
                pushSettingsToOverlay()
            }

        case "triggerTrick":
            if let clip = body["clip"] as? String, validClips.contains(clip) {
                triggerTrick(clip)
            }

        case "closeSizePopup":
            closeStudioPopup()

        case "jsError":
            if let msg = body["message"] as? String {
                fputs("[CatCursor JS Error] \(msg)\n", stderr)
            }

        default:
            break
        }
    }

    // MARK: JS Dispatch Helpers

    private func dispatchJS(_ webView: WKWebView?, ready: Bool, channel: String, jsonPayload: String) {
        guard ready, let wv = webView else { return }
        wv.evaluateJavaScript("window.__catDispatch&&window.__catDispatch('\(channel)',\(jsonPayload));", completionHandler: nil)
    }

    private func pushInputToOverlay(_ jsonPayload: String) {
        dispatchJS(overlayWebView, ready: overlayReady, channel: "input", jsonPayload: jsonPayload)
    }

    private func pushSettingsToOverlay() {
        dispatchJS(overlayWebView, ready: overlayReady, channel: "settings", jsonPayload: settings.toJSON())
    }

    private func pushSettingsToStudio() {
        dispatchJS(studioWebView, ready: studioReady, channel: "settings", jsonPayload: settings.toJSON())
    }

    private func pushBoundsToOverlay() {
        dispatchJS(overlayWebView, ready: overlayReady, channel: "bounds", jsonPayload: combinedBoundsJSON())
    }

    private func applySettingsUpdate(_ mutate: (inout DesktopSettings) -> Void) {
        let prevLogin = settings.launchAtLogin
        mutate(&settings)
        settings.sanitize()
        saveDesktopSettings(settings)
        if settings.launchAtLogin != prevLogin {
            applyLoginItemSetting(settings.launchAtLogin)
        }
        pushSettingsToOverlay()
        pushSettingsToStudio()
        rebuildMenu()
    }

    private func triggerTrick(_ clip: String) {
        if settings.paused {
            applySettingsUpdate { $0.paused = false }
        }
        if clip == "meow" {
            dispatchJS(overlayWebView, ready: overlayReady, channel: "meow", jsonPayload: "0.95")
        } else {
            dispatchJS(overlayWebView, ready: overlayReady, channel: "trick", jsonPayload: "\"\(clip)\"")
        }
    }

    private func cycleCoat() {
        guard let idx = coatOptions.firstIndex(where: { $0.id == settings.coat }) else { return }
        let next = coatOptions[(idx + 1) % coatOptions.count].id
        applySettingsUpdate { $0.coat = next }
    }

    // MARK: Login Item (macOS 13+ native SMAppService)

    private func applyLoginItemSetting(_ enabled: Bool) {
        if #available(macOS 13.0, *) {
            do {
                if enabled {
                    if SMAppService.mainApp.status != .enabled {
                        try SMAppService.mainApp.register()
                    }
                } else {
                    if SMAppService.mainApp.status == .enabled {
                        try SMAppService.mainApp.unregister()
                    }
                }
            } catch {
                // Ignore if launched outside /Applications or blocked by policy.
            }
        }
    }

    // MARK: Menu Bar Status Item

    private func setupStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = statusItem.button {
            button.image = createCatTrayImage()
            button.toolTip = appName
        }
        rebuildMenu()
    }

    private func createCatTrayImage() -> NSImage {
        let size = NSSize(width: 18, height: 18)
        let img = NSImage(size: size, flipped: true) { rect in
            NSColor.black.setFill()
            NSColor.black.setStroke()

            // Ears
            let leftEar = NSBezierPath()
            leftEar.move(to: NSPoint(x: 3.2, y: 8.2))
            leftEar.line(to: NSPoint(x: 4.1, y: 2.2))
            leftEar.line(to: NSPoint(x: 7.8, y: 5.5))
            leftEar.close()
            leftEar.fill()

            let rightEar = NSBezierPath()
            rightEar.move(to: NSPoint(x: 14.8, y: 8.2))
            rightEar.line(to: NSPoint(x: 13.9, y: 2.2))
            rightEar.line(to: NSPoint(x: 10.2, y: 5.5))
            rightEar.close()
            rightEar.fill()

            // Round chonky head
            let head = NSBezierPath(ovalIn: NSRect(x: 2.2, y: 4.4, width: 13.6, height: 11.4))
            head.fill()

            // Cutout eyes
            NSGraphicsContext.current?.compositingOperation = .clear
            NSBezierPath(ovalIn: NSRect(x: 5.0, y: 8.4, width: 2.7, height: 2.7)).fill()
            NSBezierPath(ovalIn: NSRect(x: 10.3, y: 8.4, width: 2.7, height: 2.7)).fill()
            NSGraphicsContext.current?.compositingOperation = .sourceOver
            return true
        }
        img.isTemplate = true
        return img
    }

    private func rebuildMenu() {
        let menu = NSMenu()

        let studioItem = NSMenuItem(
            title: "Customize Companion & Size…",
            action: #selector(menuOpenStudio),
            keyEquivalent: "k"
        )
        studioItem.keyEquivalentModifierMask = [.command, .shift]
        studioItem.target = self
        menu.addItem(studioItem)
        menu.addItem(.separator())

        let pauseItem = NSMenuItem(
            title: settings.paused ? "Resume Companion" : "Pause Companion",
            action: #selector(menuTogglePause),
            keyEquivalent: "p"
        )
        pauseItem.keyEquivalentModifierMask = [.command, .shift]
        pauseItem.target = self
        menu.addItem(pauseItem)

        let fsItem = NSMenuItem(
            title: "Auto-Hide in Fullscreen",
            action: #selector(menuToggleHideFullscreen),
            keyEquivalent: ""
        )
        fsItem.state = settings.hideInFullscreen ? .on : .off
        fsItem.target = self
        menu.addItem(fsItem)
        menu.addItem(.separator())

        // Cats submenu
        let catsMenu = NSMenu()
        for opt in coatOptions where opt.category == "cat" {
            let item = NSMenuItem(title: opt.label, action: #selector(menuSelectCoat(_:)), keyEquivalent: "")
            item.representedObject = opt.id
            item.state = settings.coat == opt.id ? .on : .off
            item.target = self
            catsMenu.addItem(item)
        }
        let catsParent = NSMenuItem(title: "Cats", action: nil, keyEquivalent: "")
        catsParent.submenu = catsMenu
        menu.addItem(catsParent)

        // Friends submenu
        let friendsMenu = NSMenu()
        for opt in coatOptions where opt.category == "friend" {
            let item = NSMenuItem(title: opt.label, action: #selector(menuSelectCoat(_:)), keyEquivalent: "")
            item.representedObject = opt.id
            item.state = settings.coat == opt.id ? .on : .off
            item.target = self
            friendsMenu.addItem(item)
        }
        let friendsParent = NSMenuItem(title: "Animal Friends", action: nil, keyEquivalent: "")
        friendsParent.submenu = friendsMenu
        menu.addItem(friendsParent)

        // Hats submenu
        let hatsMenu = NSMenu()
        for opt in accessoryOptions {
            let item = NSMenuItem(title: opt.label, action: #selector(menuSelectAccessory(_:)), keyEquivalent: "")
            item.representedObject = opt.id
            item.state = settings.accessory == opt.id ? .on : .off
            item.target = self
            hatsMenu.addItem(item)
        }
        let hatsParent = NSMenuItem(title: "Hat / Accessory", action: nil, keyEquivalent: "")
        hatsParent.submenu = hatsMenu
        menu.addItem(hatsParent)

        // Size submenu
        let sizeMenu = NSMenu()
        let openStudioFromSize = NSMenuItem(
            title: String(format: "Open Companion Studio… (%.2f×)", settings.scale),
            action: #selector(menuOpenStudio),
            keyEquivalent: "s"
        )
        openStudioFromSize.keyEquivalentModifierMask = [.command, .shift]
        openStudioFromSize.target = self
        sizeMenu.addItem(openStudioFromSize)
        sizeMenu.addItem(.separator())
        for opt in sizePresets {
            let item = NSMenuItem(title: opt.label, action: #selector(menuSelectScale(_:)), keyEquivalent: "")
            item.representedObject = NSNumber(value: opt.scale)
            item.state = abs(settings.scale - opt.scale) < 0.04 ? .on : .off
            item.target = self
            sizeMenu.addItem(item)
        }
        let sizeParent = NSMenuItem(title: String(format: "Size (%.2f×)", settings.scale), action: nil, keyEquivalent: "")
        sizeParent.submenu = sizeMenu
        menu.addItem(sizeParent)

        menu.addItem(.separator())

        let soundItem = NSMenuItem(title: "Sound Effects", action: #selector(menuToggleSound), keyEquivalent: "")
        soundItem.state = settings.soundEnabled ? .on : .off
        soundItem.target = self
        menu.addItem(soundItem)

        let volMenu = NSMenu()
        for opt in volumePresets {
            let item = NSMenuItem(title: opt.label, action: #selector(menuSelectVolume(_:)), keyEquivalent: "")
            item.representedObject = NSNumber(value: opt.volume)
            item.state = abs(settings.volume - opt.volume) < 0.08 ? .on : .off
            item.target = self
            volMenu.addItem(item)
        }
        let volParent = NSMenuItem(title: "Volume", action: nil, keyEquivalent: "")
        volParent.submenu = volMenu
        menu.addItem(volParent)

        menu.addItem(.separator())

        let dotItem = NSMenuItem(title: "Show Pointer Dot", action: #selector(menuToggleDot), keyEquivalent: "")
        dotItem.state = settings.showHotspotDot ? .on : .off
        dotItem.target = self
        menu.addItem(dotItem)

        let bonesItem = NSMenuItem(title: "Show Skeleton Bones", action: #selector(menuToggleBones), keyEquivalent: "")
        bonesItem.state = settings.debugBones ? .on : .off
        bonesItem.target = self
        menu.addItem(bonesItem)

        let trickMenu = NSMenu()
        for opt in trickOptions {
            let item = NSMenuItem(
                title: opt.label,
                action: #selector(menuTriggerTrick(_:)),
                keyEquivalent: opt.clip == "meow" ? "m" : ""
            )
            if opt.clip == "meow" {
                item.keyEquivalentModifierMask = [.command, .shift]
            }
            item.representedObject = opt.clip
            item.target = self
            trickMenu.addItem(item)
        }
        let trickParent = NSMenuItem(title: "Trigger Trick", action: nil, keyEquivalent: "")
        trickParent.submenu = trickMenu
        menu.addItem(trickParent)

        menu.addItem(.separator())

        let axItem = NSMenuItem(
            title: accessibilityTrusted
                ? "Accessibility: Granted (Scroll & Keys Active)"
                : "Accessibility: Optional — Enable for Scroll Roll…",
            action: #selector(menuOpenAccessibility),
            keyEquivalent: ""
        )
        axItem.target = self
        menu.addItem(axItem)

        menu.addItem(.separator())

        let loginItem = NSMenuItem(title: "Launch at Login", action: #selector(menuToggleLogin), keyEquivalent: "")
        loginItem.state = settings.launchAtLogin ? .on : .off
        loginItem.target = self
        menu.addItem(loginItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "Quit Cat Cursor", action: #selector(menuQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
        statusItem.button?.toolTip = settings.paused ? "\(appName) (Paused)" : appName
    }

    @objc private func menuOpenStudio() { toggleStudioPopup() }
    @objc private func menuTogglePause() { applySettingsUpdate { $0.paused.toggle() } }
    @objc private func menuToggleHideFullscreen() { applySettingsUpdate { $0.hideInFullscreen.toggle() } }
    @objc private func menuToggleSound() { applySettingsUpdate { $0.soundEnabled.toggle() } }
    @objc private func menuToggleDot() { applySettingsUpdate { $0.showHotspotDot.toggle() } }
    @objc private func menuToggleBones() { applySettingsUpdate { $0.debugBones.toggle() } }
    @objc private func menuToggleLogin() { applySettingsUpdate { $0.launchAtLogin.toggle() } }
    @objc private func menuQuit() { NSApp.terminate(nil) }

    @objc private func menuSelectCoat(_ sender: NSMenuItem) {
        guard let coat = sender.representedObject as? String else { return }
        applySettingsUpdate { s in
            if coat == "capybara" && s.accessory == "none" {
                s.accessory = "tangerine"
            }
            s.coat = coat
        }
    }

    @objc private func menuSelectAccessory(_ sender: NSMenuItem) {
        guard let acc = sender.representedObject as? String else { return }
        applySettingsUpdate { $0.accessory = acc }
    }

    @objc private func menuSelectScale(_ sender: NSMenuItem) {
        guard let num = sender.representedObject as? NSNumber else { return }
        applySettingsUpdate { $0.scale = num.doubleValue }
    }

    @objc private func menuSelectVolume(_ sender: NSMenuItem) {
        guard let num = sender.representedObject as? NSNumber else { return }
        applySettingsUpdate { s in
            s.volume = num.doubleValue
            s.soundEnabled = true
        }
    }

    @objc private func menuTriggerTrick(_ sender: NSMenuItem) {
        guard let clip = sender.representedObject as? String else { return }
        triggerTrick(clip)
    }

    @objc private func menuOpenAccessibility() {
        let promptKey = "AXTrustedCheckOptionPrompt" as CFString
        let opts = [promptKey: kCFBooleanTrue!] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(opts)
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }

    // MARK: Carbon Global Hotkeys (works without Accessibility permission)

    private func installGlobalHotKeys() {
        var eventSpec = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        let userData = Unmanaged.passUnretained(self).toOpaque()
        InstallEventHandler(
            GetApplicationEventTarget(),
            globalHotKeyCallback,
            1,
            &eventSpec,
            userData,
            &hotKeyHandlerRef
        )

        let modifiers = UInt32(cmdKey | shiftKey)
        let bindings: [(UInt32, UInt32)] = [
            (1, UInt32(kVK_ANSI_K)), // Cmd+Shift+K -> Studio
            (2, UInt32(kVK_ANSI_S)), // Cmd+Shift+S -> Studio
            (3, UInt32(kVK_ANSI_M)), // Cmd+Shift+M -> Meow
            (4, UInt32(kVK_ANSI_P)), // Cmd+Shift+P -> Pause
            (5, UInt32(kVK_ANSI_C)), // Cmd+Shift+C -> Cycle Coat
        ]
        for (id, keyCode) in bindings {
            var ref: EventHotKeyRef?
            let hkId = EventHotKeyID(signature: OSType(0x4341_5443), id: id)
            if RegisterEventHotKey(keyCode, modifiers, hkId, GetApplicationEventTarget(), 0, &ref) == noErr,
               let ref
            {
                hotKeyRefs.append(ref)
            }
        }
    }

    private func unregisterGlobalHotKeys() {
        for ref in hotKeyRefs {
            UnregisterEventHotKey(ref)
        }
        hotKeyRefs.removeAll()
        if let handler = hotKeyHandlerRef {
            RemoveEventHandler(handler)
            hotKeyHandlerRef = nil
        }
    }

    fileprivate func handleHotKey(id: UInt32) {
        switch id {
        case 1, 2: toggleStudioPopup()
        case 3: triggerTrick("meow")
        case 4: applySettingsUpdate { $0.paused.toggle() }
        case 5: cycleCoat()
        default: break
        }
    }

    // MARK: Unified Input & Fullscreen Monitoring (Single Process!)

    private func startInputAndFullscreenMonitoring() {
        startFullscreenMonitoring()

        let trusted = AXIsProcessTrusted()
        accessibilityTrusted = trusted
        rebuildMenu()

        if trusted && installEventTap() {
            emitCurrentCursorOnce()
            return
        }

        accessibilityTrusted = false
        rebuildMenu()
        startFallbackPolling()
    }

    private func stopMonitoring() {
        stopFullscreenMonitoring()
        stopFallbackPolling()
        teardownEventTap()
    }

    private func emitCurrentCursorOnce() {
        if let loc = CGEvent(source: nil)?.location {
            emitMove(x: Double(loc.x), y: Double(loc.y), throttle: false)
        }
    }

    private func emitMove(x: Double, y: Double, throttle: Bool) {
        guard x.isFinite, y.isFinite else { return }
        if throttle {
            let now = CFAbsoluteTimeGetCurrent()
            if now - lastMoveEmitTime < moveMinIntervalSec { return }
            lastMoveEmitTime = now
        }
        pushInputToOverlay(String(format: "{\"type\":\"move\",\"x\":%.1f,\"y\":%.1f}", x, y))
    }

    private func emitDown(button: String, x: Double, y: Double) {
        guard x.isFinite, y.isFinite else { return }
        pushInputToOverlay(String(format: "{\"type\":\"down\",\"button\":\"%@\",\"x\":%.1f,\"y\":%.1f}", button, x, y))
    }

    private func emitScroll(dx: Double, dy: Double, x: Double, y: Double) {
        guard dx.isFinite, dy.isFinite, x.isFinite, y.isFinite else { return }
        pushInputToOverlay(String(format: "{\"type\":\"scroll\",\"dx\":%.2f,\"dy\":%.2f,\"x\":%.1f,\"y\":%.1f}", dx, dy, x, y))
    }

    private func emitVolumeKey(direction: String) {
        pushInputToOverlay("{\"type\":\"volumeKey\",\"direction\":\"\(direction)\"}")
    }

    private func installEventTap() -> Bool {
        teardownEventTap()

        let eventTypes: [UInt32] = [
            CGEventType.mouseMoved.rawValue,
            CGEventType.leftMouseDragged.rawValue,
            CGEventType.rightMouseDragged.rawValue,
            CGEventType.otherMouseDragged.rawValue,
            CGEventType.leftMouseDown.rawValue,
            CGEventType.rightMouseDown.rawValue,
            CGEventType.otherMouseDown.rawValue,
            CGEventType.scrollWheel.rawValue,
            systemDefinedEventRawValue,
        ]
        var mask: CGEventMask = 0
        for rawType in eventTypes {
            mask |= (CGEventMask(1) << CGEventMask(rawType))
        }

        let userInfo = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .listenOnly,
            eventsOfInterest: mask,
            callback: nativeEventTapCallback,
            userInfo: userInfo
        ) else {
            return false
        }

        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        eventTap = tap
        runLoopSource = source
        return true
    }

    private func teardownEventTap() {
        if let tap = eventTap {
            CGEvent.tapEnable(tap: tap, enable: false)
            CFMachPortInvalidate(tap)
            eventTap = nil
        }
        if let source = runLoopSource {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes)
            runLoopSource = nil
        }
    }

    private func startFallbackPolling() {
        stopFallbackPolling()
        lastTrustCheckTime = CFAbsoluteTimeGetCurrent()

        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now(), repeating: pollIntervalSec, leeway: .milliseconds(2))
        timer.setEventHandler { [weak self] in
            MainActor.assumeIsolated {
                self?.handlePollTick()
            }
        }
        timer.resume()
        pollTimer = timer
    }

    private func stopFallbackPolling() {
        pollTimer?.cancel()
        pollTimer = nil
    }

    private func handlePollTick() {
        var curX = lastPolledX.isNaN ? 0.0 : lastPolledX
        var curY = lastPolledY.isNaN ? 0.0 : lastPolledY
        if let loc = CGEvent(source: nil)?.location {
            let x = Double(loc.x)
            let y = Double(loc.y)
            if x.isFinite && y.isFinite {
                curX = x
                curY = y
                let changed = lastPolledX.isNaN || abs(x - lastPolledX) >= 0.25 || abs(y - lastPolledY) >= 0.25
                if changed {
                    lastPolledX = x
                    lastPolledY = y
                    emitMove(x: x, y: y, throttle: false)
                }
            }
        }

        // Permissionless 120Hz mouse click edge detection
        let mask = NSEvent.pressedMouseButtons
        let leftDown = ((mask & (1 << 0)) != 0) || CGEventSource.buttonState(.combinedSessionState, button: .left)
        let rightDown = ((mask & (1 << 1)) != 0) || CGEventSource.buttonState(.combinedSessionState, button: .right)
        let otherDown = ((mask & (1 << 2)) != 0) || CGEventSource.buttonState(.combinedSessionState, button: .center)

        if leftDown && !lastLeftDown { emitDown(button: "left", x: curX, y: curY) }
        if rightDown && !lastRightDown { emitDown(button: "right", x: curX, y: curY) }
        if otherDown && !lastOtherDown { emitDown(button: "other", x: curX, y: curY) }
        lastLeftDown = leftDown
        lastRightDown = rightDown
        lastOtherDown = otherDown

        let now = CFAbsoluteTimeGetCurrent()
        if now - lastTrustCheckTime >= trustCheckIntervalSec {
            lastTrustCheckTime = now
            let nowTrusted = AXIsProcessTrusted()
            if nowTrusted && !accessibilityTrusted {
                if installEventTap() {
                    stopFallbackPolling()
                    accessibilityTrusted = true
                    rebuildMenu()
                }
            }
        }
    }

    fileprivate func handleCGEvent(type: CGEventType, event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap = eventTap {
                CGEvent.tapEnable(tap: tap, enable: true)
            }
            return
        }

        switch type {
        case .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged:
            let loc = event.location
            emitMove(x: Double(loc.x), y: Double(loc.y), throttle: true)
        case .leftMouseDown:
            let loc = event.location
            emitDown(button: "left", x: Double(loc.x), y: Double(loc.y))
        case .rightMouseDown:
            let loc = event.location
            emitDown(button: "right", x: Double(loc.x), y: Double(loc.y))
        case .otherMouseDown:
            let loc = event.location
            emitDown(button: "other", x: Double(loc.x), y: Double(loc.y))
        case .scrollWheel:
            let loc = event.location
            var dy = Double(event.getIntegerValueField(.scrollWheelEventPointDeltaAxis1))
            var dx = Double(event.getIntegerValueField(.scrollWheelEventPointDeltaAxis2))
            if dx == 0 && dy == 0 {
                dy = Double(event.getIntegerValueField(.scrollWheelEventDeltaAxis1)) * 10.0
                dx = Double(event.getIntegerValueField(.scrollWheelEventDeltaAxis2)) * 10.0
            }
            if dx != 0 || dy != 0 {
                emitScroll(dx: dx, dy: dy, x: Double(loc.x), y: Double(loc.y))
            }
        default:
            if type.rawValue == systemDefinedEventRawValue {
                handleSystemDefined(event: event)
            }
        }
    }

    private func handleSystemDefined(event: CGEvent) {
        guard let nsEvent = NSEvent(cgEvent: event),
              nsEvent.type == .systemDefined,
              nsEvent.subtype.rawValue == 8
        else { return }
        let data1 = nsEvent.data1
        let keyCode = (data1 & 0xFFFF_0000) >> 16
        let keyFlags = data1 & 0x0000_FFFF
        let keyState = (keyFlags & 0xFF00) >> 8
        guard keyState == 0x0A else { return }

        switch keyCode {
        case nxKeyTypeSoundUp: emitVolumeKey(direction: "up")
        case nxKeyTypeSoundDown: emitVolumeKey(direction: "down")
        case nxKeyTypeMute: emitVolumeKey(direction: "mute")
        default: break
        }
    }

    // MARK: Fullscreen Detection (Multi-monitor + Notched MacBook + Borderless)

    private func startFullscreenMonitoring() {
        stopFullscreenMonitoring()

        let nc = NSWorkspace.shared.notificationCenter
        let onChange: @Sendable (Notification) -> Void = { [weak self] _ in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    self?.checkFullscreenState(forceEmit: false)
                }
            }
        }
        workspaceObservers.append(
            nc.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: nil, using: onChange)
        )
        workspaceObservers.append(
            nc.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: nil, using: onChange)
        )

        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + fullscreenCheckIntervalSec, repeating: fullscreenCheckIntervalSec, leeway: .milliseconds(40))
        timer.setEventHandler { [weak self] in
            MainActor.assumeIsolated {
                self?.checkFullscreenState(forceEmit: false)
            }
        }
        timer.resume()
        fullscreenTimer = timer

        checkFullscreenState(forceEmit: true)
    }

    private func stopFullscreenMonitoring() {
        fullscreenTimer?.cancel()
        fullscreenTimer = nil
        if !workspaceObservers.isEmpty {
            let nc = NSWorkspace.shared.notificationCenter
            for obs in workspaceObservers { nc.removeObserver(obs) }
            workspaceObservers.removeAll()
        }
    }

    private func checkFullscreenState(forceEmit: Bool) {
        let nowFullscreen = detectFullscreenOnCursorDisplay()
        if forceEmit || nowFullscreen != fullscreenActive {
            fullscreenActive = nowFullscreen
            pushInputToOverlay("{\"type\":\"fullscreen\",\"active\":\(nowFullscreen ? "true" : "false")}")
        }
    }

    private func activeDisplayBoundsAndCursor() -> (CGRect, CGPoint)? {
        let cursor = CGEvent(source: nil)?.location ?? .zero
        var displayCount: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &displayCount) == .success, displayCount > 0 else { return nil }
        var displays = [CGDirectDisplayID](repeating: 0, count: Int(displayCount))
        guard CGGetActiveDisplayList(displayCount, &displays, &displayCount) == .success else { return nil }
        for i in 0..<Int(displayCount) {
            let bounds = CGDisplayBounds(displays[i])
            if bounds.contains(cursor) {
                return (bounds, cursor)
            }
        }
        return (CGDisplayBounds(displays[0]), cursor)
    }

    private func detectFullscreenOnCursorDisplay() -> Bool {
        guard let (screenBounds, cursor) = activeDisplayBoundsAndCursor() else { return false }
        guard let rawList = CGWindowListCopyWindowInfo(
            [.optionOnScreenOnly, .excludeDesktopElements],
            kCGNullWindowID
        ) as? [[String: Any]] else {
            return false
        }

        var menuBarPresent = false
        for info in rawList {
            let layer = info[kCGWindowLayer as String] as? Int ?? -1
            guard layer == 24 else { continue }
            guard let boundsDict = info[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: boundsDict)
            else { continue }
            if abs(rect.minX - screenBounds.minX) <= 4
                && rect.width >= screenBounds.width - 8
                && rect.minY >= screenBounds.minY - 4
                && rect.minY <= screenBounds.minY + 4
                && rect.height >= 18
                && rect.height <= 64
            {
                menuBarPresent = true
                break
            }
        }

        let cursorNearTopReveal = (cursor.y - screenBounds.minY) <= 52

        for info in rawList {
            let layer = info[kCGWindowLayer as String] as? Int ?? -1
            guard layer >= 0 && layer <= 25 else { continue }

            let ownerPid = info[kCGWindowOwnerPID as String] as? Int32 ?? 0
            if ownerPid == selfPid { continue }

            let ownerName = info[kCGWindowOwnerName as String] as? String ?? ""
            if fullscreenExcludedOwners.contains(ownerName) { continue }

            let alpha = info[kCGWindowAlpha as String] as? Double ?? 1.0
            if alpha < 0.05 { continue }

            guard let boundsDict = info[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: boundsDict)
            else { continue }

            guard rect.width >= screenBounds.width - 2 else { continue }
            guard abs(rect.minX - screenBounds.minX) <= 2 else { continue }

            let coversEntireDisplay = abs(rect.minY - screenBounds.minY) <= 2 && rect.height >= screenBounds.height - 2
            if coversEntireDisplay {
                return true
            }

            let fillsFromNotchToBottom = layer == 0 && rect.minY <= screenBounds.minY + 44 && rect.maxY >= screenBounds.maxY - 2
            if fillsFromNotchToBottom && (!menuBarPresent || (fullscreenActive && cursorNearTopReveal)) {
                return true
            }
        }
        return false
    }
}

// MARK: - C-Interop Callbacks

private func nativeEventTapCallback(
    proxy: CGEventTapProxy,
    type: CGEventType,
    event: CGEvent,
    userInfo: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
    if let userInfo {
        let app = Unmanaged<CatCursorApp>.fromOpaque(userInfo).takeUnretainedValue()
        MainActor.assumeIsolated {
            app.handleCGEvent(type: type, event: event)
        }
    }
    return Unmanaged.passUnretained(event)
}

private func globalHotKeyCallback(
    nextHandler: EventHandlerCallRef?,
    event: EventRef?,
    userData: UnsafeMutableRawPointer?
) -> OSStatus {
    guard let event, let userData else { return noErr }
    var hotKeyID = EventHotKeyID()
    let status = GetEventParameter(
        event,
        EventParamName(kEventParamDirectObject),
        EventParamType(typeEventHotKeyID),
        nil,
        MemoryLayout<EventHotKeyID>.size,
        nil,
        &hotKeyID
    )
    if status == noErr {
        let app = Unmanaged<CatCursorApp>.fromOpaque(userData).takeUnretainedValue()
        MainActor.assumeIsolated {
            app.handleHotKey(id: hotKeyID.id)
        }
    }
    return noErr
}

// MARK: - Entry Point

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = CatCursorApp()
    app.delegate = delegate
    app.run()
}
