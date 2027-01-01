import ApplicationServices
import Cocoa
import CoreGraphics
import Foundation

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

final class InputHelperRuntime: @unchecked Sendable {
    private let outputLock = NSLock()
    var eventTap: CFMachPort?
    private var runLoopSource: CFRunLoopSource?
    private var pollTimer: DispatchSourceTimer?
    private var fullscreenTimer: DispatchSourceTimer?
    private var workspaceObservers: [NSObjectProtocol] = []
    private var lastMoveEmitTime: CFAbsoluteTime = 0
    private var lastTrustCheckTime: CFAbsoluteTime = 0
    private var lastPolledX: Double = .nan
    private var lastPolledY: Double = .nan
    private var lastLeftDown: Bool = false
    private var lastRightDown: Bool = false
    private var lastOtherDown: Bool = false
    private var trusted: Bool = false
    private var fullscreenActive: Bool = false
    private let selfPid: Int32 = getpid()
    private let parentPid: Int32 = getppid()

    func emitJSON(_ line: String) {
        outputLock.lock()
        fputs(line + "\n", stdout)
        fflush(stdout)
        outputLock.unlock()
    }

    func emitStatus(trusted: Bool) {
        self.trusted = trusted
        emitJSON("{\"type\":\"status\",\"trusted\":\(trusted ? "true" : "false")}")
    }

    func emitMove(x: Double, y: Double, throttle: Bool) {
        guard x.isFinite, y.isFinite else { return }
        if throttle {
            let now = CFAbsoluteTimeGetCurrent()
            if now - lastMoveEmitTime < moveMinIntervalSec {
                return
            }
            lastMoveEmitTime = now
        }
        let fx = String(format: "%.1f", x)
        let fy = String(format: "%.1f", y)
        emitJSON("{\"type\":\"move\",\"x\":\(fx),\"y\":\(fy)}")
    }

    func emitDown(button: String, x: Double, y: Double) {
        guard x.isFinite, y.isFinite else { return }
        let fx = String(format: "%.1f", x)
        let fy = String(format: "%.1f", y)
        emitJSON("{\"type\":\"down\",\"button\":\"\(button)\",\"x\":\(fx),\"y\":\(fy)}")
    }

    func emitScroll(dx: Double, dy: Double, x: Double, y: Double) {
        guard dx.isFinite, dy.isFinite, x.isFinite, y.isFinite else { return }
        let fdx = String(format: "%.2f", dx)
        let fdy = String(format: "%.2f", dy)
        let fx = String(format: "%.1f", x)
        let fy = String(format: "%.1f", y)
        emitJSON("{\"type\":\"scroll\",\"dx\":\(fdx),\"dy\":\(fdy),\"x\":\(fx),\"y\":\(fy)}")
    }

    func emitVolumeKey(direction: String) {
        emitJSON("{\"type\":\"volumeKey\",\"direction\":\"\(direction)\"}")
    }

    func emitFullscreen(active: Bool) {
        emitJSON("{\"type\":\"fullscreen\",\"active\":\(active ? "true" : "false")}")
    }

    func start() {
        let initialTrust = AXIsProcessTrusted()
        emitStatus(trusted: initialTrust)
        startFullscreenMonitoring()

        if initialTrust && installEventTap() {
            emitCurrentCursorOnce()
            return
        }

        if initialTrust {
            // Accessibility reported trusted, but tap creation failed; degrade safely to polling.
            emitStatus(trusted: false)
        }
        startFallbackPolling()
    }

    func stop() {
        stopFullscreenMonitoring()
        stopFallbackPolling()
        teardownEventTap()
    }

    private func startFullscreenMonitoring() {
        stopFullscreenMonitoring()

        let nc = NSWorkspace.shared.notificationCenter
        let onSpaceOrAppChange: @Sendable (Notification) -> Void = { [weak self] _ in
            DispatchQueue.main.async {
                self?.checkFullscreenState(forceEmit: false)
            }
        }
        workspaceObservers.append(
            nc.addObserver(
                forName: NSWorkspace.activeSpaceDidChangeNotification,
                object: nil,
                queue: nil,
                using: onSpaceOrAppChange
            )
        )
        workspaceObservers.append(
            nc.addObserver(
                forName: NSWorkspace.didActivateApplicationNotification,
                object: nil,
                queue: nil,
                using: onSpaceOrAppChange
            )
        )

        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(
            deadline: .now() + fullscreenCheckIntervalSec,
            repeating: fullscreenCheckIntervalSec,
            leeway: .milliseconds(40)
        )
        timer.setEventHandler { [weak self] in
            self?.checkFullscreenState(forceEmit: false)
        }
        timer.resume()
        fullscreenTimer = timer

        checkFullscreenState(forceEmit: true)
    }

    private func stopFullscreenMonitoring() {
        if let timer = fullscreenTimer {
            timer.cancel()
            fullscreenTimer = nil
        }
        if !workspaceObservers.isEmpty {
            let nc = NSWorkspace.shared.notificationCenter
            for observer in workspaceObservers {
                nc.removeObserver(observer)
            }
            workspaceObservers.removeAll()
        }
    }

    private func checkFullscreenState(forceEmit: Bool) {
        let nowFullscreen = detectFullscreenOnCursorDisplay()
        if forceEmit || nowFullscreen != fullscreenActive {
            fullscreenActive = nowFullscreen
            emitFullscreen(active: nowFullscreen)
        }
    }

    private func activeDisplayBoundsAndCursor() -> (CGRect, CGPoint)? {
        let cursor = CGEvent(source: nil)?.location ?? .zero
        var displayCount: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &displayCount) == .success, displayCount > 0 else {
            return nil
        }
        var displays = [CGDirectDisplayID](repeating: 0, count: Int(displayCount))
        guard CGGetActiveDisplayList(displayCount, &displays, &displayCount) == .success else {
            return nil
        }
        for i in 0..<Int(displayCount) {
            let bounds = CGDisplayBounds(displays[i])
            if bounds.contains(cursor) {
                return (bounds, cursor)
            }
        }
        return (CGDisplayBounds(displays[0]), cursor)
    }

    private func detectFullscreenOnCursorDisplay() -> Bool {
        guard let (screenBounds, cursor) = activeDisplayBoundsAndCursor() else {
            return false
        }
        guard let rawList = CGWindowListCopyWindowInfo(
            [.optionOnScreenOnly, .excludeDesktopElements],
            kCGNullWindowID
        ) as? [[String: Any]] else {
            return false
        }

        // First check whether the system menu bar (layer 24) is visible on this display.
        var menuBarPresent = false
        for info in rawList {
            let layer = info[kCGWindowLayer as String] as? Int ?? -1
            guard layer == 24 else { continue }
            guard let boundsDict = info[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: boundsDict)
            else {
                continue
            }
            let sameScreen =
                abs(rect.minX - screenBounds.minX) <= 4
                && rect.width >= screenBounds.width - 8
                && rect.minY >= screenBounds.minY - 4
                && rect.minY <= screenBounds.minY + 4
                && rect.height >= 18
                && rect.height <= 64
            if sameScreen {
                menuBarPresent = true
                break
            }
        }

        let cursorNearTopReveal = (cursor.y - screenBounds.minY) <= 52

        for info in rawList {
            let layer = info[kCGWindowLayer as String] as? Int ?? -1
            guard layer >= 0 && layer <= 25 else { continue }

            let ownerPid = info[kCGWindowOwnerPID as String] as? Int32 ?? 0
            if ownerPid == selfPid || ownerPid == parentPid {
                continue
            }
            let ownerName = info[kCGWindowOwnerName as String] as? String ?? ""
            if fullscreenExcludedOwners.contains(ownerName) {
                continue
            }
            let alpha = info[kCGWindowAlpha as String] as? Double ?? 1.0
            if alpha < 0.05 {
                continue
            }
            guard let boundsDict = info[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: boundsDict)
            else {
                continue
            }
            guard rect.width >= screenBounds.width - 2 else { continue }
            guard abs(rect.minX - screenBounds.minX) <= 2 else { continue }

            // Case 1: Borderless / video / game fullscreen covering the entire physical display.
            let coversEntireDisplay =
                abs(rect.minY - screenBounds.minY) <= 2
                && rect.height >= screenBounds.height - 2
            if coversEntireDisplay {
                return true
            }

            // Case 2: macOS Native Fullscreen Space (including notched MacBooks where the app
            // fills from just below the notch all the way to the bottom edge with no menu bar).
            let fillsFromNotchToBottom =
                layer == 0
                && rect.minY <= screenBounds.minY + 44
                && rect.maxY >= screenBounds.maxY - 2
            if fillsFromNotchToBottom && (!menuBarPresent || (fullscreenActive && cursorNearTopReveal)) {
                return true
            }
        }

        return false
    }

    private func emitCurrentCursorOnce() {
        if let loc = CGEvent(source: nil)?.location {
            emitMove(x: Double(loc.x), y: Double(loc.y), throttle: false)
        }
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
            callback: inputEventTapCallback,
            userInfo: userInfo
        ) else {
            return false
        }

        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)

        self.eventTap = tap
        self.runLoopSource = source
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
        timer.schedule(
            deadline: .now(),
            repeating: pollIntervalSec,
            leeway: .milliseconds(2)
        )
        timer.setEventHandler { [weak self] in
            self?.handlePollTick()
        }
        timer.resume()
        pollTimer = timer
    }

    private func stopFallbackPolling() {
        if let timer = pollTimer {
            timer.cancel()
            pollTimer = nil
        }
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
                let changed =
                    lastPolledX.isNaN
                    || abs(x - lastPolledX) >= 0.25
                    || abs(y - lastPolledY) >= 0.25
                if changed {
                    lastPolledX = x
                    lastPolledY = y
                    emitMove(x: x, y: y, throttle: false)
                }
            }
        }

        // Fallback mouse button edge detection (works even without Accessibility / CGEventTap!)
        let mask = NSEvent.pressedMouseButtons
        let leftDown =
            ((mask & (1 << 0)) != 0)
            || CGEventSource.buttonState(.combinedSessionState, button: .left)
        let rightDown =
            ((mask & (1 << 1)) != 0)
            || CGEventSource.buttonState(.combinedSessionState, button: .right)
        let otherDown =
            ((mask & (1 << 2)) != 0)
            || CGEventSource.buttonState(.combinedSessionState, button: .center)

        if leftDown && !lastLeftDown {
            emitDown(button: "left", x: curX, y: curY)
        }
        if rightDown && !lastRightDown {
            emitDown(button: "right", x: curX, y: curY)
        }
        if otherDown && !lastOtherDown {
            emitDown(button: "other", x: curX, y: curY)
        }
        lastLeftDown = leftDown
        lastRightDown = rightDown
        lastOtherDown = otherDown

        let now = CFAbsoluteTimeGetCurrent()
        if now - lastTrustCheckTime >= trustCheckIntervalSec {
            lastTrustCheckTime = now
            let nowTrusted = AXIsProcessTrusted()
            if nowTrusted && !trusted {
                if installEventTap() {
                    stopFallbackPolling()
                    emitStatus(trusted: true)
                }
            }
        }
    }

    func handleEvent(type: CGEventType, event: CGEvent) {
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
        else {
            return
        }
        let data1 = nsEvent.data1
        let keyCode = (data1 & 0xFFFF_0000) >> 16
        let keyFlags = data1 & 0x0000_FFFF
        let keyState = (keyFlags & 0xFF00) >> 8
        let isKeyDown = (keyState == 0x0A)
        guard isKeyDown else { return }

        switch keyCode {
        case nxKeyTypeSoundUp:
            emitVolumeKey(direction: "up")
        case nxKeyTypeSoundDown:
            emitVolumeKey(direction: "down")
        case nxKeyTypeMute:
            emitVolumeKey(direction: "mute")
        default:
            break
        }
    }
}

private func inputEventTapCallback(
    proxy: CGEventTapProxy,
    type: CGEventType,
    event: CGEvent,
    userInfo: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
    if let userInfo {
        let runtime = Unmanaged<InputHelperRuntime>.fromOpaque(userInfo).takeUnretainedValue()
        runtime.handleEvent(type: type, event: event)
    }
    return Unmanaged.passUnretained(event)
}

private func installShutdownHandlers(runtime: InputHelperRuntime) -> [DispatchSourceSignal] {
    let shutdown: @Sendable () -> Void = {
        DispatchQueue.main.async {
            runtime.stop()
            CFRunLoopStop(CFRunLoopGetMain())
        }
    }

    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)

    let sigTerm = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    sigTerm.setEventHandler(handler: shutdown)
    sigTerm.resume()

    let sigInt = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
    sigInt.setEventHandler(handler: shutdown)
    sigInt.resume()

    // Watch stdin for EOF so the helper exits cleanly when the parent Electron process closes.
    DispatchQueue.global(qos: .utility).async {
        var buffer = [UInt8](repeating: 0, count: 64)
        while true {
            let bytesRead = read(STDIN_FILENO, &buffer, buffer.count)
            if bytesRead == 0 {
                shutdown()
                break
            }
            if bytesRead < 0 {
                if errno == EINTR {
                    continue
                }
                shutdown()
                break
            }
        }
    }

    return [sigTerm, sigInt]
}

let helperRuntime = InputHelperRuntime()
let signalSources = installShutdownHandlers(runtime: helperRuntime)
withExtendedLifetime(signalSources) {
    helperRuntime.start()
    CFRunLoopRun()
    helperRuntime.stop()
}
exit(0)
