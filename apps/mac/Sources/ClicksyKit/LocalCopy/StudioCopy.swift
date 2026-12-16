import Foundation

/// The owner's mapped tabs as last read from Google, kept encrypted on this Mac so Full Jarvis answers without the
/// internet (M10). Google's replies are kept as text, so no cell value is re-typed before studio-core reads it
public struct StudioCopy: Codable, Sendable, Equatable {
    public struct Spreadsheet: Codable, Sendable, Equatable {
        public let spreadsheetId: String
        public let tabs: [String]
        /// Drive's last-change time when this was read; nil when Drive gave none, which forces the next re-read
        public let modifiedTime: String?
        /// Google's batchGet reply for `tabs`, in order
        public let batchGet: String

        public init(spreadsheetId: String, tabs: [String], modifiedTime: String?, batchGet: String) {
            self.spreadsheetId = spreadsheetId
            self.tabs = tabs
            self.modifiedTime = modifiedTime
            self.batchGet = batchGet
        }
    }

    /// The mapping file's text, as studio-core validated it
    public let mapping: String
    public let spreadsheets: [Spreadsheet]
    public let updatedAt: Date

    public init(mapping: String, spreadsheets: [Spreadsheet], updatedAt: Date) {
        self.mapping = mapping
        self.spreadsheets = spreadsheets
        self.updatedAt = updatedAt
    }

    /// A copy older than this shows "Data may be out of date" (DESIGN section 4)
    public static let staleAfter: TimeInterval = 24 * 60 * 60

    public func isStale(at now: Date) -> Bool { now.timeIntervalSince(updatedAt) > Self.staleAfter }

    /// What studio-core's `loadCopy` takes. The mapping and batchGet texts are already JSON and are placed as they are
    func engineInput() throws -> String {
        let spreadsheetsJSON = try spreadsheets.map { sheet in
            "{\"spreadsheetId\":\(try Self.quoted(sheet.spreadsheetId)),\"tabs\":\(try Self.quoted(sheet.tabs)),\"batchGet\":\(sheet.batchGet)}"
        }
        return "{\"profile\":\(mapping),\"spreadsheets\":[\(spreadsheetsJSON.joined(separator: ","))]}"
    }

    private static func quoted<Value: Encodable>(_ value: Value) throws -> String {
        String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
    }
}

/// Whether the owner allowed the encrypted copy (the setup step and the Privacy & Security switch). Unset until asked
public enum LocalCopyConsent: String, Sendable {
    case on, off

    public static let defaultsKey = "localCopyConsent"

    public static func current(_ defaults: UserDefaults = .standard) -> LocalCopyConsent? {
        defaults.string(forKey: defaultsKey).flatMap(LocalCopyConsent.init(rawValue:))
    }

    public func save(_ defaults: UserDefaults = .standard) {
        defaults.set(rawValue, forKey: Self.defaultsKey)
    }
}
