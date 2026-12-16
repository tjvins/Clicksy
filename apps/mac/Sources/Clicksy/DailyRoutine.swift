import AppKit
import ClicksyKit
import Observation
import UserNotifications

/// Briefing and reminder preferences, kept on this Mac (they only matter where the Mac runs them)
@MainActor
@Observable
final class RoutineSettings {
    private let defaults = UserDefaults.standard

    var briefingTime: BriefingSchedule {
        didSet { defaults.set(try? JSONEncoder().encode(briefingTime), forKey: "briefingTime") }
    }
    var speakBriefing: Bool {
        didSet { defaults.set(speakBriefing, forKey: "speakBriefing") }
    }
    var remindersOn: Bool {
        didSet { defaults.set(remindersOn, forKey: "remindersOn") }
    }
    /// The last background check's failure, shown in the Reminders card; kept apart from the manual sync status
    var lastError: String?

    init() {
        briefingTime = defaults.data(forKey: "briefingTime").flatMap { try? JSONDecoder().decode(BriefingSchedule.self, from: $0) }
            ?? BriefingSchedule()
        speakBriefing = defaults.bool(forKey: "speakBriefing")
        remindersOn = defaults.object(forKey: "remindersOn") as? Bool ?? true
    }
}

/// Runs while the Mac is on (accepted trade-off): the morning briefing at the chosen time and reminders as
/// notifications, one per item per day however often the sheets sync. Every check appends activity rows, so a failed
/// briefing is retried hourly, never every minute
@MainActor
final class DailyRoutine: NSObject, UNUserNotificationCenterDelegate {
    static let retryInterval: TimeInterval = 3600

    let settings = RoutineSettings()
    private let app: AppModel
    private let talk: TalkModel
    private let keychain = KeychainStore(service: "com.clicksy.mac")
    private let openPanel: (_ speakBriefing: Bool) -> Void
    /// Lights the widget's recording dot, unless the talk panel is already open
    private let markWaiting: () -> Void
    private var timer: Timer?
    private var wakeObserver: NSObjectProtocol?
    private var lastReminderCheck: Date?
    private var lastBriefingAttempt: Date?
    private var isRunning = false
    /// Bumped by reset, so a check still running for the disconnected studio records and posts nothing
    private var generation = 0
    private var ledger = DailyRoutine.load(ReminderLedger.self, "reminderLedger") ?? ReminderLedger()
    private var bookingWatch = DailyRoutine.load(BookingWatch.self, "bookingWatch") ?? BookingWatch()
    private var calendar: Calendar { .current }

    init(app: AppModel, talk: TalkModel, openPanel: @escaping (_ speakBriefing: Bool) -> Void, markWaiting: @escaping () -> Void) {
        self.markWaiting = markWaiting
        self.app = app
        self.talk = talk
        self.openPanel = openPanel
        super.init()
    }

    func start() {
        UNUserNotificationCenter.current().delegate = self
        let timer = Timer(timeInterval: 60, repeats: true) { [weak self] _ in
            Task { @MainActor in await self?.tick() }
        }
        timer.tolerance = 20
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in await self?.tick() }
        }
        Task { await tick() }
    }

    /// Forgets what was learned about the disconnected studio, including the key its reminder ids were made with
    func reset() {
        generation += 1
        ledger = ReminderLedger()
        bookingWatch = BookingWatch()
        lastReminderCheck = nil
        lastBriefingAttempt = nil
        settings.lastError = nil
        for key in ["reminderLedger", "bookingWatch", "lastBriefingRun"] { UserDefaults.standard.removeObject(forKey: key) }
        do { try IDHasher.forget(in: keychain) } catch { settings.lastError = "Clicksy couldn't remove its reminder key: \(error)" }
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
    }

    private func tick() async {
        guard app.isConnected, !isRunning else { return }
        isRunning = true
        defer { isRunning = false }
        let now = Date()
        let lastRun = UserDefaults.standard.object(forKey: "lastBriefingRun") as? Date
        let briefingDue = settings.briefingTime.isDue(now: now, lastRun: lastRun, calendar: calendar)
        if briefingDue, isPast(lastBriefingAttempt, by: Self.retryInterval, from: now) {
            await runBriefing(at: now)
        } else if isPast(lastReminderCheck, by: Self.retryInterval, from: now) {
            await checkReminders()
        }
    }

    private func isPast(_ date: Date?, by interval: TimeInterval, from now: Date) -> Bool {
        date.map { now.timeIntervalSince($0) >= interval } ?? true
    }

    /// One getDailyBriefing serves the card, the spoken summary and the reminders
    private func runBriefing(at now: Date) async {
        lastBriefingAttempt = now
        let started = generation
        guard let response = await talk.refreshBriefing(), started == generation else { return }
        UserDefaults.standard.set(now, forKey: "lastBriefingRun")
        await postBriefingCard(BriefingPresenter.present(response.result))
        if settings.speakBriefing { openPanel(true) }
        await checkReminders(briefing: response)
    }

    /// After Reload Google Data (with the briefing it just fetched) and hourly
    func checkReminders(briefing given: ToolResponse? = nil) async {
        guard app.isConnected, settings.remindersOn, let tools = app.tools else { return }
        lastReminderCheck = Date()
        let started = generation
        do {
            let briefing = if let given { given } else { try await tools.runTool("getDailyBriefing") }
            let upcoming = try await tools.runTool("getUpcomingBookings", input: ["days": .number(90)])
            // These two only add approval and no-crew reminders; when one fails the others still go out and the next hourly check retries it
            let deliveries = try? await tools.runTool("getPendingDeliveries")
            let clashes = try? await tools.runTool("getClashes")
            guard started == generation, app.isConnected else { return }
            app.noteResult(briefing.result)
            let hasher = try IDHasher.stored(in: keychain)
            var reminders = ReminderPlanner.reminders(fromBriefing: briefing.result)
            if let deliveries { reminders += ReminderPlanner.reminders(fromPendingDeliveries: deliveries.result) }
            if let clashes { reminders += ReminderPlanner.reminders(fromClashes: clashes.result) }
            reminders += ReminderPlanner.newBookings(fromUpcoming: upcoming.result, seen: &bookingWatch, hasher: hasher)
            save(bookingWatch, "bookingWatch")
            try await notify(reminders, hasher: hasher, generation: started)
            settings.lastError = nil
        } catch {
            guard started == generation else { return }
            if let error = error as? ToolsError { app.noteError(error) }
            settings.lastError = "Last reminder check failed: \(ErrorCopy(error).message). Clicksy tries again within the hour"
        }
    }

    private func notify(_ reminders: [Reminder], hasher: IDHasher, generation started: Int) async throws {
        guard !reminders.isEmpty, await allowNotifications() else { return }
        let today = calendarDay(Date(), calendar: calendar)
        for reminder in ledger.unshown(reminders, today: today, hasher: hasher) {
            let content = UNMutableNotificationContent()
            content.title = reminder.title
            content.body = reminder.body
            content.threadIdentifier = reminder.kind.rawValue
            content.categoryIdentifier = "reminder"
            try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
            guard started == generation else { return }
            markWaiting()
            ledger.markShown(reminder, today: today, hasher: hasher)
            save(ledger, "reminderLedger")
        }
    }

    /// The card's figures stay in the panel; the notification itself names no client or amount, since it can show on
    /// a locked screen
    private func postBriefingCard(_ display: BriefingDisplay) async {
        guard await allowNotifications() else { return }
        let content = UNMutableNotificationContent()
        content.title = "Your briefing is ready"
        content.body = "Click to see upcoming shoots, payments and deliveries"
        content.categoryIdentifier = "briefing"
        do {
            try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "briefing", content: content, trigger: nil))
            markWaiting()
        } catch {
            settings.lastError = "Clicksy couldn't show the briefing card: \(error.localizedDescription)"
        }
    }

    private func allowNotifications() async -> Bool {
        let center = UNUserNotificationCenter.current()
        switch await center.notificationSettings().authorizationStatus {
        case .authorized, .provisional: return true
        case .denied:
            settings.lastError = "Notifications are off for Clicksy. Turn them on in System Settings > Notifications"
            return false
        default:
            do {
                return try await center.requestAuthorization(options: [.alert, .sound])
            } catch {
                settings.lastError = "Clicksy couldn't ask to show notifications: \(error.localizedDescription)"
                return false
            }
        }
    }

    private func save<Value: Encodable>(_ value: Value, _ key: String) {
        UserDefaults.standard.set(try? JSONEncoder().encode(value), forKey: key)
    }

    private static func load<Value: Decodable>(_ type: Value.Type, _ key: String) -> Value? {
        UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(type, from: $0) }
    }

    /// Any card opens the talk panel, where the briefing and the conversation are; nothing is fetched again for it
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        await MainActor.run { if app.isConnected { openPanel(false) } }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async
        -> UNNotificationPresentationOptions {
        [.banner, .list]
    }
}
