import Foundation

/// How long the talk panel transcript is kept on this Mac (PRD 3.12)
public enum HistoryRetention: String, CaseIterable, Codable, Sendable {
    case forever, month, week, day, none

    public static let defaultsKey = "historyRetention"

    public var title: String {
        switch self {
        case .forever: "Until I clear it"
        case .month: "30 days"
        case .week: "7 days"
        case .day: "1 day"
        case .none: "Don't keep history"
        }
    }

    /// Nil keeps everything; zero keeps nothing past the open panel
    public var maxAge: TimeInterval? {
        switch self {
        case .forever: nil
        case .month: 30 * 86_400
        case .week: 7 * 86_400
        case .day: 86_400
        case .none: 0
        }
    }

    public static func current(_ defaults: UserDefaults = .standard) -> HistoryRetention {
        defaults.string(forKey: defaultsKey).flatMap(HistoryRetention.init(rawValue:)) ?? .month
    }
}

/// When the app locks behind Touch ID (or the Mac password) once the Mac has been idle
public enum LockAfterIdle: Int, CaseIterable, Codable, Sendable {
    case oneMinute = 60, fiveMinutes = 300, fifteenMinutes = 900, oneHour = 3600

    public static let defaultsKey = "lockAfterIdle"
    public static let requiredKey = "touchIDRequired"

    public var title: String {
        switch self {
        case .oneMinute: "1 minute"
        case .fiveMinutes: "5 minutes"
        case .fifteenMinutes: "15 minutes"
        case .oneHour: "1 hour"
        }
    }

    public static func current(_ defaults: UserDefaults = .standard) -> LockAfterIdle {
        LockAfterIdle(rawValue: defaults.integer(forKey: defaultsKey)) ?? .fiveMinutes
    }

    public func shouldLock(idleSeconds: TimeInterval) -> Bool { idleSeconds >= TimeInterval(rawValue) }
}

/// Everything Clicksy keeps on this Mac: the Keychain service, the Application Support folder and its preferences
public struct ThisMacData: Sendable {
    public let keychain: KeychainStore
    public let folder: URL
    public let defaultsSuite: String

    public init(keychain: KeychainStore, folder: URL, defaultsSuite: String) {
        self.keychain = keychain
        self.folder = folder
        self.defaultsSuite = defaultsSuite
    }

    public static func folder() throws -> URL {
        try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appending(path: "Clicksy", directoryHint: .isDirectory)
    }

    /// Removes the cache and its key, the refresh token, every other Keychain item and all preferences
    public func remove() throws {
        if FileManager.default.fileExists(atPath: folder.path) { try FileManager.default.removeItem(at: folder) }
        try keychain.deleteAll()
        UserDefaults.standard.removePersistentDomain(forName: defaultsSuite)
        UserDefaults(suiteName: defaultsSuite)?.removePersistentDomain(forName: defaultsSuite)
    }

    public func isEmpty() throws -> Bool {
        let preferences = UserDefaults.standard.persistentDomain(forName: defaultsSuite) ?? [:]
        return try !FileManager.default.fileExists(atPath: folder.path) && keychain.isEmpty() && preferences.isEmpty
    }
}

/// Error codes and correlation ids from this run, for "Report a problem". It holds no questions, answers or names
public struct ProblemLog: Sendable, Equatable {
    public struct Entry: Sendable, Equatable {
        public let at: Date
        public let area: String
        public let code: String
        public let correlationId: String?
    }

    static let capacity = 50
    public private(set) var entries: [Entry] = []

    public init() {}

    public mutating func record(_ error: Error, area: String, at: Date = Date()) {
        let (code, correlationId): (String, String?) = switch error {
        case let error as ToolsError:
            if case .service(_, _, _, let id) = error { (error.code, id) } else { (error.code, nil) }
        default: (String(describing: type(of: error)), nil)
        }
        entries.append(Entry(at: at, area: area, code: code, correlationId: correlationId))
        if entries.count > Self.capacity { entries.removeFirst(entries.count - Self.capacity) }
    }

    public func report(appVersion: String, macOS: String, voiceMode: String, isConnected: Bool, now: Date = Date()) -> String {
        let time = Date.ISO8601FormatStyle()
        var lines = [
            "Clicksy problem report",
            "Created: \(now.formatted(time))",
            "App version: \(appVersion)",
            "macOS: \(macOS)",
            "Voice mode: \(voiceMode)",
            "Google Drive: \(isConnected ? "connected" : "not connected")",
            "",
            "Recent errors (code and correlation id only; no questions, answers or studio data):",
        ]
        if entries.isEmpty { lines.append("None") }
        lines += entries.map { "\($0.at.formatted(time))  \($0.area)  \($0.code)\($0.correlationId.map { "  id \($0)" } ?? "")" }
        return lines.joined(separator: "\n") + "\n"
    }
}
