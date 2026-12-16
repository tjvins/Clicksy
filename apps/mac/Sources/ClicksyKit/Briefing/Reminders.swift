import CryptoKit
import Foundation

/// A desktop reminder card (PRD 3.8: shown, not spoken). `id` names the item, so one item is one reminder a day
public struct Reminder: Sendable, Equatable {
    public enum Kind: String, Sendable, CaseIterable {
        case newBooking, shootTomorrow, paymentOverdue, deliveryApproaching, approvalPending, shootWithoutCrew
    }

    public let kind: Kind
    public let id: String
    public let title: String
    public let body: String
}

/// Turns tool results into reminders. Every figure comes from the result; nothing is recalculated here
public enum ReminderPlanner {
    /// From a getDailyBriefing result: shoot tomorrow, payment overdue, delivery approaching
    public static func reminders(fromBriefing result: JSONValue) -> [Reminder] {
        var reminders: [Reminder] = []
        let tomorrow = result["date"]?.string.flatMap { addingDays(1, to: $0) }
        for event in result["upcomingShoots"]?.array ?? [] where event["date"]?.string == tomorrow {
            let name = clientName(event)
            let detail = [event["type"]?.string, event["start"]?.string, event["venue"]?.string].compactMap { $0 }.joined(separator: " · ")
            reminders.append(Reminder(kind: .shootTomorrow, id: "shoot|\(key(event))|\(event["date"]?.string ?? "")",
                                      title: "Shoot tomorrow: \(name)", body: detail.isEmpty ? "Check the crew and call times" : detail))
        }
        for booking in result["overdue"]?["bookings"]?.array ?? [] {
            guard let overdue = booking["overdue"]?.paise, overdue > 0 else { continue }
            reminders.append(Reminder(kind: .paymentOverdue, id: "overdue|\(key(booking))", title: "Payment overdue: \(clientName(booking))",
                                      body: "\(Rupees.format(paise: overdue)) overdue. Ask Clicksy to draft a reminder"))
        }
        for project in result["deliveriesAtRisk"]?.array ?? [] {
            let promised = project["promisedDate"]?.string.map(displayDate) ?? "soon"
            let isLate = project["isLate"]?.bool == true
            reminders.append(Reminder(kind: .deliveryApproaching, id: "delivery|\(key(project))",
                                      title: "\(isLate ? "Delivery late" : "Delivery due"): \(clientName(project))",
                                      body: isLate ? "Promised \(promised)" : "Promised for \(promised)"))
        }
        return reminders
    }

    /// From a getPendingDeliveries result: albums waiting for approval over 2 weeks
    public static func reminders(fromPendingDeliveries result: JSONValue) -> [Reminder] {
        (result["approvalWaits"]?["overdue"]?.array ?? []).map { project in
            let days = project["waitingDays"]?.paise.map { "\($0) days" } ?? "over 2 weeks"
            return Reminder(kind: .approvalPending, id: "approval|\(key(project))", title: "Approval pending: \(clientName(project))",
                            body: "Album waiting for approval for \(days)")
        }
    }

    /// From a getClashes result: shoots in the 7 days from its `from` date with no one assigned
    public static func reminders(fromClashes result: JSONValue) -> [Reminder] {
        guard let lastDay = result["from"]?.string.flatMap({ addingDays(6, to: $0) }) else { return [] }
        return (result["clashes"]?.array ?? []).compactMap { clash in
            guard clash["kind"]?.string == "no_crew", let event = clash["event"], let date = clash["date"]?.string, date <= lastDay else { return nil }
            return Reminder(kind: .shootWithoutCrew, id: "nocrew|\(key(event))|\(date)", title: "No crew: \(clientName(event))",
                            body: "Shoot on \(displayDate(date)) has no one assigned")
        }
    }

    /// YYYY-MM-DD plus whole days, counted on the calendar so no time zone can shift the date
    private static func addingDays(_ days: Int, to date: String) -> String? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let parts = date.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, let start = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])),
              let end = calendar.date(byAdding: .day, value: days, to: start) else { return nil }
        return calendarDay(end, calendar: calendar)
    }

    /// From a getUpcomingBookings result: confirmed bookings not seen before. The first look only records what exists,
    /// so installing Clicksy does not announce every booking as new
    public static func newBookings(fromUpcoming result: JSONValue, seen: inout BookingWatch, hasher: IDHasher) -> [Reminder] {
        let confirmed = (result["events"]?.array ?? []).filter { $0["bookingStatus"]?.string == "confirmed" }
        var byKey: [String: JSONValue] = [:]
        for event in confirmed {
            let bookingKey = bookingIdentity(event)
            if byKey[bookingKey] == nil { byKey[bookingKey] = event }
        }
        let fresh = seen.record(Set(byKey.keys), hasher: hasher)
        return fresh.sorted().compactMap { bookingKey in
            guard let event = byKey[bookingKey] else { return nil }
            let detail = [event["type"]?.string, event["date"]?.string.map(displayDate)].compactMap { $0 }.joined(separator: " · ")
            return Reminder(kind: .newBooking, id: "booking|\(bookingKey)", title: "New booking: \(clientName(event))", body: detail)
        }
    }

    private static func clientName(_ item: JSONValue) -> String {
        item["clientName"]?.string ?? item["name"]?.string ?? "a client"
    }

    /// The Worker's booking key, else the ref; with neither, a repeat client's second booking still differs by date and type
    private static func bookingIdentity(_ event: JSONValue) -> String {
        if let bookingKey = event["bookingKey"]?.string ?? event["bookingRef"]?.string { return bookingKey }
        return [clientName(event).lowercased(), event["date"]?.string ?? "", event["type"]?.string ?? ""].joined(separator: "|")
    }

    /// Booking ref when the sheet has one, else the client name
    private static func key(_ item: JSONValue) -> String {
        item["bookingRef"]?.string ?? item["bookingKey"]?.string ?? clientName(item).lowercased()
    }
}

/// Stored ids are HMACs under a per-install key kept in the Keychain, so the preferences file reveals no client
/// names, even to someone hashing a list of likely names
public struct IDHasher: Sendable {
    static let keyAccount = "reminder-id-key"
    let key: SymmetricKey

    public init(key: SymmetricKey) {
        self.key = key
    }

    /// The install's key, created on first use
    public static func stored(in keychain: KeychainStore) throws -> IDHasher {
        if let data = try keychain.data(for: keyAccount) { return IDHasher(key: SymmetricKey(data: data)) }
        let key = SymmetricKey(size: .bits256)
        try keychain.set(key.withUnsafeBytes { Data($0) }, for: keyAccount)
        return IDHasher(key: key)
    }

    public static func forget(in keychain: KeychainStore) throws {
        try keychain.delete(keyAccount)
    }

    func id(_ text: String) -> String {
        Data(HMAC<SHA256>.authenticationCode(for: Data(text.utf8), using: key)).prefix(16).map { String(format: "%02x", $0) }.joined()
    }
}

/// Confirmed bookings already seen, for "new booking" reminders
public struct BookingWatch: Codable, Sendable, Equatable {
    private var seen: Set<String> = []
    private var hasBaseline = false

    public init() {}

    /// Returns the keys not seen before (none on the first call) and remembers them all
    mutating func record(_ keys: Set<String>, hasher: IDHasher) -> Set<String> {
        let hashed = Dictionary(uniqueKeysWithValues: keys.map { ($0, hasher.id($0)) })
        let fresh: Set<String> = hasBaseline ? keys.filter { !seen.contains(hashed[$0] ?? "") } : []
        seen.formUnion(hashed.values)
        hasBaseline = true
        return fresh
    }
}

/// One reminder per item per day (M5 exit criterion), however often the sheets sync
public struct ReminderLedger: Codable, Sendable, Equatable {
    private var day = ""
    private var shown: Set<String> = []

    public init() {}

    /// The reminders not yet shown today, each listed once. A new day starts a fresh ledger
    public mutating func unshown(_ reminders: [Reminder], today: String, hasher: IDHasher) -> [Reminder] {
        if day != today {
            day = today
            shown = []
        }
        var seen = Set<String>()
        return reminders.filter { reminder in
            let id = hasher.id(reminder.id)
            return !shown.contains(id) && seen.insert(id).inserted
        }
    }

    /// Recorded only once the notification was posted, so a failed post is tried again on the next check
    public mutating func markShown(_ reminder: Reminder, today: String, hasher: IDHasher) {
        if day != today {
            day = today
            shown = []
        }
        shown.insert(hasher.id(reminder.id))
    }
}

/// YYYY-MM-DD for the ledger's day, in the Mac's time zone
public func calendarDay(_ date: Date, calendar: Calendar) -> String {
    let parts = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
}
