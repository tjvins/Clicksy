import AppKit
import Foundation
import Observation
import phOSKit
import UserNotifications

/// Crew WhatsApp on this Mac (PRD 3.18): the link state, Send from the talk panel, event-day reminders and check-ins
/// while the Mac is on, and crew replies read every few minutes. The WhatsApp login lives on phOS's gateway; this Mac
/// keeps only its switches, a hashed list of what it sent today, and recent messages in memory
@MainActor
@Observable
final class WhatsAppCenter {
    struct LogEntry: Identifiable, Equatable {
        enum Kind: Equatable { case sent, failed, reply, arrived, missed, cannotSend }
        let id = UUID()
        let time: Date
        let kind: Kind
        let name: String
        let detail: String
    }

    static let replyInterval: TimeInterval = 180
    static let planInterval: TimeInterval = 600
    static let statusInterval: TimeInterval = 300
    static let maxLog = 40

    private let tools: () -> ToolsClient?
    private let isConnected: () -> Bool
    private let defaults = UserDefaults.standard

    var status: WhatsAppStatus?
    var statusError: String?
    var qrImage: NSImage?
    var isLinking = false
    var isUnlinking = false
    var log: [LogEntry] = []

    var remindersOn: Bool { didSet { defaults.set(remindersOn, forKey: "whatsappRemindersOn") } }
    /// Minutes after midnight, studio time
    var reminderMinutes: Int { didSet { defaults.set(reminderMinutes, forKey: "whatsappReminderMinutes") } }
    var checkInsOn: Bool { didSet { defaults.set(checkInsOn, forKey: "whatsappCheckInsOn") } }

    @ObservationIgnored private var ledger: SentLedger
    @ObservationIgnored private var pacer: WhatsAppPacer
    /// Numbers messaged in the last day, so only their replies are read; never written to disk
    @ObservationIgnored private var messaged: [String: (name: String, at: Date)] = [:]
    @ObservationIgnored private var lastReplyCheck: Date?
    /// Where the next reply read starts; moves forward only after a read that covered the whole window
    @ObservationIgnored private var replyCursor: Date?
    /// Replies already shown, so a window read twice shows each once; in memory only
    @ObservationIgnored private var seenReplies: Set<String> = []
    @ObservationIgnored private var lastPlan: (at: Date, plan: EventDayPlan)?
    @ObservationIgnored private var lastStatusCheck: Date?
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var isTicking = false
    @ObservationIgnored private var linking: Task<Void, Never>?
    /// Bumped by reset, so work still running for the disconnected studio changes nothing
    @ObservationIgnored private var generation = 0

    init(tools: @escaping () -> ToolsClient?, isConnected: @escaping () -> Bool) {
        self.tools = tools
        self.isConnected = isConnected
        remindersOn = defaults.bool(forKey: "whatsappRemindersOn")
        reminderMinutes = defaults.object(forKey: "whatsappReminderMinutes") as? Int ?? 8 * 60
        checkInsOn = defaults.object(forKey: "whatsappCheckInsOn") as? Bool ?? true
        ledger = Self.load(SentLedger.self, "whatsappSentLedger") ?? SentLedger()
        pacer = Self.load(WhatsAppPacer.self, "whatsappPacer") ?? WhatsAppPacer()
    }

    var isLinked: Bool { status?.state == .connected }

    func start() {
        let timer = Timer(timeInterval: 60, repeats: true) { [weak self] _ in
            Task { @MainActor in await self?.tick() }
        }
        timer.tolerance = 15
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        Task { await tick() }
    }

    func reset() {
        generation += 1
        linking?.cancel()
        linking = nil
        status = nil
        statusError = nil
        qrImage = nil
        isLinking = false
        log = []
        messaged = [:]
        lastPlan = nil
        lastReplyCheck = nil
        replyCursor = nil
        seenReplies = []
        lastStatusCheck = nil
        ledger = SentLedger()
        defaults.removeObject(forKey: "whatsappSentLedger")
    }

    // MARK: Link

    func refreshStatus() async {
        guard let tools = tools(), isConnected() else { status = nil; return }
        let started = generation
        do {
            let fresh = try await tools.whatsappStatus()
            guard started == generation else { return }
            status = fresh
            statusError = nil
            lastStatusCheck = Date()
        } catch {
            guard started == generation else { return }
            statusError = Self.describe(error)
        }
    }

    /// Starts linking and shows the QR until the studio phone scans it, for up to three minutes
    func link() {
        guard let tools = tools(), !isLinking else { return }
        isLinking = true
        statusError = nil
        let started = generation
        linking = Task {
            defer { if started == generation { isLinking = false; qrImage = nil } }
            do {
                try await tools.whatsappStartLinking()
                let deadline = Date().addingTimeInterval(180)
                while Date() < deadline, !Task.isCancelled, started == generation {
                    let fresh = try await tools.whatsappStatus()
                    status = fresh
                    if fresh.state == .connected { return }
                    if let qr = try await tools.whatsappQR() { qrImage = Self.image(fromDataURL: qr) }
                    try await Task.sleep(for: .seconds(3))
                }
                if started == generation, !isLinked { statusError = "The QR code expired. Tap Link studio number to get a new one" }
            } catch is CancellationError {
                return
            } catch {
                if started == generation { statusError = Self.describe(error) }
            }
        }
    }

    func cancelLinking() {
        linking?.cancel()
        isLinking = false
        qrImage = nil
    }

    func unlink() async {
        guard let tools = tools(), !isUnlinking else { return }
        isUnlinking = true
        defer { isUnlinking = false }
        do {
            try await tools.whatsappUnlink()
            messaged = [:]
            await refreshStatus()
        } catch {
            statusError = Self.describe(error)
        }
    }

    /// Disconnect and Remove all data unlink the studio number first, while the Google sign-in still works.
    /// Returns a warning for the owner when the number could not be unlinked
    func unlinkBeforeDisconnect() async -> String? {
        guard let tools = tools(), isConnected() else { return nil }
        do {
            guard try await tools.whatsappStatus().enabled else { return nil }
            try await tools.whatsappUnlink()
            return nil
        } catch {
            return "phOS couldn't unlink the studio WhatsApp number. Remove phOS from Linked devices on the studio phone"
        }
    }

    // MARK: Send

    /// The owner tapped Send on a previewed message; returns the error to show on the card, or nil when sent
    func send(_ draft: CrewMessageDraft) async -> String? {
        guard let tools = tools() else { return "Connect Google Drive in Settings first" }
        do {
            try await tools.sendWhatsApp(number: draft.number, text: draft.text)
            noteSent(name: draft.name, number: draft.number, detail: firstLine(draft.text))
            return nil
        } catch {
            let message = Self.describe(error)
            addLog(.failed, name: draft.name, detail: message)
            return message
        }
    }

    private func noteSent(name: String, number: String, detail: String) {
        messaged[number] = (name, Date())
        addLog(.sent, name: name, detail: detail)
    }

    // MARK: Background

    func tick() async {
        guard !isTicking, isConnected(), tools() != nil else { return }
        isTicking = true
        defer { isTicking = false }
        if lastStatusCheck.map({ Date().timeIntervalSince($0) > Self.statusInterval }) ?? true { await refreshStatus() }
        guard isLinked else { return }
        await sendEventDayMessages()
        await readReplies()
    }

    private func sendEventDayMessages() async {
        guard remindersOn || checkInsOn, let tools = tools() else { return }
        let started = generation
        do {
            let plan: EventDayPlan
            if let cached = lastPlan, Date().timeIntervalSince(cached.at) < Self.planInterval, cached.plan.today == studioToday(cached.plan.timezone) {
                plan = cached.plan
            } else {
                plan = try await tools.whatsappToday()
                lastPlan = (Date(), plan)
            }
            guard started == generation else { return }
            let decision = EventDaySchedule.decide(plan.messages, minutesNow: minutesNow(in: plan.timezone), reminderMinutes: reminderMinutes,
                                                   sentKeys: ledger.sentKeys(among: plan.messages, today: plan.today),
                                                   remindersOn: remindersOn, checkInsOn: checkInsOn)
            for message in decision.cannotSend {
                record(message.key, today: plan.today)
                addLog(.cannotSend, name: message.crewName, detail: "\(kindWord(message)) not sent: \(problemWord(message.problem))")
            }
            for message in decision.missed {
                record(message.key, today: plan.today)
                addLog(.missed, name: message.crewName, detail: "\(kindWord(message)) missed: the Mac was off or asleep at the call time")
            }
            // One message a tick keeps sends at least a minute apart; the pacer also caps the day
            guard let next = decision.due.first, let recipient = next.recipient, pacer.canSend(now: Date(), today: plan.today) else { return }
            do {
                try await tools.sendWhatsApp(number: recipient.number, text: next.text)
                guard started == generation else { return }
                record(next.key, today: plan.today)
                pacer.recordSend(now: Date(), today: plan.today)
                Self.save(pacer, "whatsappPacer")
                noteSent(name: recipient.name, number: recipient.number, detail: "\(kindWord(next)) for \(next.clientName)")
            } catch {
                addLog(.failed, name: recipient.name, detail: "\(kindWord(next)) not sent: \(Self.describe(error)). phOS will try again")
            }
        } catch {
            statusError = Self.describe(error)
        }
    }

    private func readReplies() async {
        let dayAgo = Date().addingTimeInterval(-86_400)
        messaged = messaged.filter { $0.value.at > dayAgo }
        guard !messaged.isEmpty, let tools = tools() else { return }
        if let last = lastReplyCheck, Date().timeIntervalSince(last) < Self.replyInterval { return }
        let since = replyCursor ?? messaged.values.map(\.at).min() ?? dayAgo
        let started = generation
        let readAt = Date()
        do {
            let (replies, complete) = try await tools.whatsappReplies(since: since, numbers: Array(messaged.keys))
            guard started == generation else { return }
            lastReplyCheck = readAt
            // A minute back, so a reply stored by the gateway just as this read ran is read next time
            if complete { replyCursor = readAt.addingTimeInterval(-60) }
            for reply in replies.reversed() where seenReplies.insert("\(reply.number)|\(reply.time)|\(reply.text)").inserted {
                let name = messaged[reply.number]?.name ?? displayWhatsAppNumber(reply.number)
                if reply.word == "reached" {
                    addLog(.arrived, name: name, detail: "Reached")
                    notifyArrival(name)
                } else {
                    addLog(.reply, name: name, detail: reply.word.map { $0 == "ok" ? "OK" : "Done" } ?? "\u{201C}\(reply.text)\u{201D}")
                }
            }
        } catch {
            statusError = Self.describe(error)
        }
    }

    private func notifyArrival(_ name: String) {
        let content = UNMutableNotificationContent()
        content.title = "\(name) reached"
        content.body = "Replied on WhatsApp"
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }

    // MARK: Helpers

    private func record(_ key: String, today: String) {
        ledger.record(key, today: today)
        Self.save(ledger, "whatsappSentLedger")
    }

    private func addLog(_ kind: LogEntry.Kind, name: String, detail: String) {
        log.insert(LogEntry(time: Date(), kind: kind, name: name, detail: detail), at: 0)
        if log.count > Self.maxLog { log.removeLast(log.count - Self.maxLog) }
    }

    private func kindWord(_ message: EventDayMessage) -> String {
        message.kind == .reminder ? "Event-day reminder" : "Check-in"
    }

    private func problemWord(_ problem: String?) -> String {
        switch problem {
        case "no_phone": "no phone number on your team list"
        case "ambiguous": "two people on your team list share this name"
        default: "not on your team list"
        }
    }

    private func firstLine(_ text: String) -> String {
        String(text.split(separator: "\n").first ?? Substring(text))
    }

    private func studioCalendar(_ timezone: String) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: timezone) ?? .current
        return calendar
    }

    private func studioToday(_ timezone: String) -> String {
        let parts = studioCalendar(timezone).dateComponents([.year, .month, .day], from: Date())
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    private func minutesNow(in timezone: String) -> Int {
        let parts = studioCalendar(timezone).dateComponents([.hour, .minute], from: Date())
        return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
    }

    static func describe(_ error: Error) -> String {
        if let error = error as? ToolsError, case .service(_, _, let message, _) = error { return message }
        return (error as? ToolsError)?.description ?? "\(error)"
    }

    static func image(fromDataURL url: String) -> NSImage? {
        let prefix = "data:image/png;base64,"
        guard url.hasPrefix(prefix), let data = Data(base64Encoded: String(url.dropFirst(prefix.count))) else { return nil }
        return NSImage(data: data)
    }

    private static func load<T: Decodable>(_ type: T.Type, _ key: String) -> T? {
        UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }

    private static func save<T: Encodable>(_ value: T, _ key: String) {
        UserDefaults.standard.set(try? JSONEncoder().encode(value), forKey: key)
    }
}
