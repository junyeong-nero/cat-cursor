import ApplicationServices
import Cocoa
import CoreGraphics
import Foundation

private let moveMinIntervalSec: CFAbsoluteTime = 1.0 / 120.0
private let pollIntervalSec: TimeInterval = 1.0 / 60.0
private let trustCheckIntervalSec: CFAbsoluteTime = 1.0
private let systemDefinedEventRawValue: UInt32 = 14
private let nxKeyTypeSoundUp = 0
private let nxKeyTypeSoundDown = 1
private let nxKeyTypeMute = 7

final class InputHelperRuntime: @unchecked Sendable {
    private let outputLock = NSLock()
    var eventTap: CFMachPort?
    private var runLoopSource: CFRunLoopSource?
    private var pollTimer: DispatchSourceTimer?
    private var lastMoveEmitTime: CFAbsoluteTime = 0
    private var lastTrustCheckTime: CFAbsoluteTime = 0
    private var lastPolledX: Double = .nan
    private var lastPolledY: Double = .nan
    private var trusted: Bool = false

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

    func start() {
        let initialTrust = AXIsProcessTrusted()
        emitStatus(trusted: initialTrust)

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
        stopFallbackPolling()
        teardownEventTap()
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
        if let loc = CGEvent(source: nil)?.location {
            let x = Double(loc.x)
            let y = Double(loc.y)
            if x.isFinite && y.isFinite {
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
