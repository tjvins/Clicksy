import CryptoKit
import Foundation

/// The studio's WhatsApp link as the Tools service reports it (PRD 3.18)
public struct WhatsAppStatus: Decodable, Sendable, Equatable {
    public enum State: String, Decodable, Sendable {
        case connected, needsScan = "needs_scan", starting, loggedOut = "logged_out", problem
    }

    /// False until phOS sets up WhatsApp for this studio on request
    public let enabled: Bool
    public let state: State?
    /// Digits only, country code first, when linked
    public let number: String?

    public init(enabled: Bool, state: State?, number: String?) {
        self.enabled = enabled
        self.state = state
        self.number = number
    }
}

/// One event-day reminder or check-in, worked out by the Tools service from the schedule and team tabs
public struct EventDayMessage: Decodable, Sendable, Equatable {
    public struct Recipient: Decodable, Sendable, Equatable {
        public let name: String
        public let number: String
    }

    public enum Kind: String, Decodable, Sendable { case reminder, checkIn = "check_in" }

    public let key: String
    public let kind: Kind
    public let crewName: String
    public let clientName: String
    public let recipient: Recipient?
    public let problem: String?
    /// "HH:MM" for a check-in; nil for reminders and unknown call times
    public let sendAt: String?
    public let text: String

    public init(key: String, kind: Kind, crewName: String, clientName: String, recipient: Recipient?, problem: String?, sendAt: String?, text: String) {
        self.key = key
        self.kind = kind
        self.crewName = crewName
        self.clientName = clientName
        self.recipient = recipient
        self.problem = problem
        self.sendAt = sendAt
        self.text = text
    }
}

public struct EventDayPlan: Decodable, Sendable {
    public let today: String
    public let timezone: String
    public let messages: [EventDayMessage]
}

public struct CrewReply: Decodable, Sendable, Equatable {
    public let number: String
    public let text: String
    /// ISO 8601, when the crew member sent it
    public let time: String
    /// "ok", "done" or "reached"; nil for anything else, which is shown as text and never acted on
    public let word: String?
}

/// Which event-day messages are due now. Reminders go at the owner's chosen time; check-ins at the call time.
/// A message is sent once, and one that could not go (no number, the Mac was off past its time) is listed instead
public enum EventDaySchedule {
    /// A check-in more than this late is not sent any more: the crew is already at work, so it is listed as missed
    public static let checkInGrace: TimeInterval = 2 * 3600

    public struct Decision: Sendable, Equatable {
        public var due: [EventDayMessage] = []
        public var missed: [EventDayMessage] = []
        public var cannotSend: [EventDayMessage] = []
    }

    /// `minutesNow` and `reminderMinutes` are minutes since midnight in the studio's time zone
    public static func decide(_ messages: [EventDayMessage], minutesNow: Int, reminderMinutes: Int, sentKeys: Set<String>,
                              remindersOn: Bool, checkInsOn: Bool) -> Decision {
        var decision = Decision()
        for message in messages where !sentKeys.contains(message.key) {
            let isOn = message.kind == .reminder ? remindersOn : checkInsOn
            guard isOn else { continue }
            guard let at = sendMinutes(message, reminderMinutes: reminderMinutes), minutesNow >= at else { continue }
            if message.recipient == nil {
                decision.cannotSend.append(message)
            } else if message.kind == .checkIn, Double(minutesNow - at) * 60 > checkInGrace {
                decision.missed.append(message)
            } else {
                decision.due.append(message)
            }
        }
        return decision
    }

    static func sendMinutes(_ message: EventDayMessage, reminderMinutes: Int) -> Int? {
        switch message.kind {
        case .reminder: reminderMinutes
        case .checkIn: message.sendAt.flatMap(minutes(of:))
        }
    }

    /// "07:30" as 450
    public static func minutes(of time: String) -> Int? {
        let parts = time.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2, (0..<24).contains(parts[0]), (0..<60).contains(parts[1]) else { return nil }
        return parts[0] * 60 + parts[1]
    }
}

/// Spaces automatic messages out and caps them per day, so bursts never get the studio number banned
public struct WhatsAppPacer: Codable, Sendable, Equatable {
    public static let gap: TimeInterval = 20
    public static let dailyCap = 60

    public private(set) var day: String = ""
    public private(set) var sentToday = 0
    public private(set) var lastSent: Date?

    public init() {}

    public func canSend(now: Date, today: String) -> Bool {
        let count = day == today ? sentToday : 0
        guard count < Self.dailyCap else { return false }
        guard let lastSent else { return true }
        return now.timeIntervalSince(lastSent) >= Self.gap
    }

    public mutating func recordSend(now: Date, today: String) {
        if day != today { day = today; sentToday = 0 }
        sentToday += 1
        lastSent = now
    }
}

/// Keys of event-day messages already sent, kept on this Mac as hashes so no crew or client name is stored
public struct SentLedger: Codable, Sendable, Equatable {
    private var day: String = ""
    private var hashes: Set<String> = []

    public init() {}

    public func contains(_ key: String, today: String) -> Bool {
        day == today && hashes.contains(Self.hash(key))
    }

    public mutating func record(_ key: String, today: String) {
        if day != today { day = today; hashes = [] }
        hashes.insert(Self.hash(key))
    }

    public func sentKeys(among messages: [EventDayMessage], today: String) -> Set<String> {
        Set(messages.map(\.key).filter { contains($0, today: today) })
    }

    static func hash(_ key: String) -> String {
        SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

/// "919876543210" as "+91 98765 43210"; other countries as "+<digits>"
public func displayWhatsAppNumber(_ digits: String) -> String {
    guard digits.hasPrefix("91"), digits.count == 12 else { return "+\(digits)" }
    let national = digits.dropFirst(2)
    return "+91 \(national.prefix(5)) \(national.suffix(5))"
}

/// The studio's WhatsApp connection as the owner entered it in Settings > Integrations (M21): the studio number and the
/// connection ID and key phOS sent them. Kept only in this Mac's Keychain and sent with each WhatsApp call; the key is
/// limited to that one connection, so holding it is what lets this studio use it
public struct WhatsAppConnection: Codable, Sendable, Equatable {
    public enum Field: Error, Sendable, Equatable { case number, session, key }

    /// Digits only, country code first
    public let number: String
    public let session: String
    public let key: String

    static let keychainAccount = "whatsappConnection"

    /// Trims what was pasted and checks its shape; the field to fix when one is wrong
    public static func make(number: String, session: String, key: String) -> Result<WhatsAppConnection, Field> {
        guard let digits = normalizeWhatsAppNumber(number) else { return .failure(.number) }
        let id = session.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard UUID(uuidString: id) != nil else { return .failure(.session) }
        let secret = key.trimmingCharacters(in: .whitespacesAndNewlines)
        // Empty for phOS's demo connection, whose key phOS keeps on its side
        if secret.isEmpty { return .success(WhatsAppConnection(number: digits, session: id, key: "")) }
        guard secret.count >= 8, secret.count <= 512, secret.unicodeScalars.allSatisfy({ (0x21...0x7E).contains($0.value) }) else { return .failure(.key) }
        return .success(WhatsAppConnection(number: digits, session: id, key: secret))
    }

    public var headers: [String: String] { key.isEmpty ? ["X-WhatsApp-Session": session] : ["X-WhatsApp-Session": session, "X-WhatsApp-Key": key] }

    public static func load(from keychain: KeychainStore) throws -> WhatsAppConnection? {
        try keychain.data(for: keychainAccount).map { try JSONDecoder().decode(WhatsAppConnection.self, from: $0) }
    }

    public func save(to keychain: KeychainStore) throws {
        try keychain.set(JSONEncoder().encode(self), for: Self.keychainAccount)
    }

    public static func remove(from keychain: KeychainStore) throws {
        try keychain.delete(keychainAccount)
    }
}

/// "+91 98765 43210", "098765 43210" and "9876543210" as "919876543210"; nil when it cannot be a WhatsApp number.
/// A 10-digit number is an Indian mobile, so 91 is added rather than letting it reach another country
public func normalizeWhatsAppNumber(_ text: String) -> String? {
    let allowed = CharacterSet(charactersIn: "0123456789+-() ")
    guard text.unicodeScalars.allSatisfy(allowed.contains) else { return nil }
    var digits = text.filter(\.isNumber)
    if digits.count == 11, digits.hasPrefix("0") { digits.removeFirst() }
    if digits.count == 10, let first = digits.first, "6789".contains(first) { return "91" + digits }
    guard (11...15).contains(digits.count), !digits.hasPrefix("0") else { return nil }
    return digits
}
