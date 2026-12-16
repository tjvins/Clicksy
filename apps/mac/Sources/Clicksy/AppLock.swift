import AppKit
import ClicksyKit
import CoreGraphics
import LocalAuthentication
import Observation

/// Touch ID (or the Mac password) before the talk panel or Settings open, once the Mac was idle or its screen locked
@MainActor
@Observable
final class AppLock {
    var isRequired = UserDefaults.standard.bool(forKey: LockAfterIdle.requiredKey) {
        didSet { UserDefaults.standard.set(isRequired, forKey: LockAfterIdle.requiredKey) }
    }
    var lockAfter = LockAfterIdle.current() {
        didSet { UserDefaults.standard.set(lockAfter.rawValue, forKey: LockAfterIdle.defaultsKey) }
    }
    private(set) var isLocked: Bool
    var lastError: String?
    /// Closes what shows studio data (talk panel, Settings) the moment the app locks
    var onLock: (() -> Void)?
    /// True while the owner is talking to Clicksy: voice gives no keyboard or mouse events, so it must not count as idle
    var isInUse: () -> Bool = { false }
    private var pendingUnlock: Task<Bool, Never>?

    private var timer: Timer?
    private var observers: [NSObjectProtocol] = []

    init() {
        isLocked = UserDefaults.standard.bool(forKey: LockAfterIdle.requiredKey)
    }

    func start() {
        timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.checkIdle() }
        }
        let lockNow: @Sendable (Notification) -> Void = { [weak self] _ in MainActor.assumeIsolated { self?.lock() } }
        observers.append(NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.screensDidSleepNotification, object: nil, queue: .main, using: lockNow))
        observers.append(DistributedNotificationCenter.default().addObserver(forName: .init("com.apple.screenIsLocked"), object: nil, queue: .main, using: lockNow))
    }

    /// True when the app may open; asks for Touch ID or the Mac password when locked
    /// Callers arriving while the prompt is up share it instead of opening a second one
    func unlock() async -> Bool {
        guard isRequired, isLocked else { return true }
        if let pendingUnlock { return await pendingUnlock.value }
        let task = Task { await authenticate(reason: "unlock Clicksy") }
        pendingUnlock = task
        let isAllowed = await task.value
        pendingUnlock = nil
        if isAllowed { isLocked = false }
        return isAllowed
    }

    /// With the lock on, every change to the owner's sheets is confirmed with Touch ID or the Mac password as well
    func authorizeChange() async -> Bool {
        guard isRequired else { return true }
        return await authenticate(reason: "save this change to your sheet")
    }

    /// Turning the lock on is confirmed with Touch ID, so an owner never sets a lock this Mac cannot open
    func setRequired(_ required: Bool) async {
        guard required != isRequired else { return }
        guard await authenticate(reason: required ? "turn on the Clicksy lock" : "turn off the Clicksy lock") else { return }
        isRequired = required
        isLocked = false
    }

    func lock() {
        guard isRequired, !isLocked else { return }
        isLocked = true
        onLock?()
    }

    private func checkIdle() {
        guard !isInUse() else { return }
        // Seconds since any keyboard, mouse or trackpad event in this login session; needs no Accessibility permission
        let anyEvent = CGEventType(rawValue: ~0)!
        let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anyEvent)
        if lockAfter.shouldLock(idleSeconds: idle) { lock() }
    }

    private func authenticate(reason: String) async -> Bool {
        let context = LAContext()
        var policyError: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &policyError) else {
            lastError = "This Mac can't check Touch ID or its password: \(policyError?.localizedDescription ?? "unknown reason")"
            return false
        }
        do {
            let isAllowed = try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
            lastError = nil
            return isAllowed
        } catch let error as LAError where [.userCancel, .appCancel, .systemCancel].contains(error.code) {
            return false
        } catch {
            lastError = "Clicksy couldn't check your identity: \(error.localizedDescription)"
            return false
        }
    }
}
