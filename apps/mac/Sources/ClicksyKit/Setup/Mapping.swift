import Foundation

/// `POST /v1/mapping/suggest` response (ARCHITECTURE section 5)
public struct MappingSuggestionResponse: Codable, Sendable, Equatable {
    public let spreadsheets: [SpreadsheetSuggestion]
}

public struct SpreadsheetSuggestion: Codable, Sendable, Equatable {
    public let spreadsheetId: String
    public let title: String
    public let tabCount: Int
    public let tabs: [TabSuggestion]
}

public struct TabSuggestion: Codable, Sendable, Equatable {
    public let tab: String
    public let headerRow: Int?
    public let headers: [String]
    public let structureHash: String?
    public let candidates: [EntityCandidate]
}

public struct EntityCandidate: Codable, Sendable, Equatable {
    public struct Suggestion: Codable, Sendable, Equatable {
        public let field: String
        public let header: String
        public let confidence: String
    }

    public struct Field: Codable, Sendable, Equatable {
        public let field: String
        public let required: Bool
        public let type: String
    }

    public let entity: String
    public let suggestions: [Suggestion]
    public let fields: [Field]
}

public enum DateFormat: String, Codable, Sendable, CaseIterable {
    case dayFirst = "DD/MM/YYYY"
    case monthFirst = "MM/DD/YYYY"
    case iso = "YYYY-MM-DD"
}

/// One tab as the owner reviews it: which entity it holds (or skipped) and which header feeds each field
public struct TabReview: Sendable, Equatable, Identifiable {
    public var id: String { "\(spreadsheetId)|\(tab)" }
    public let spreadsheetId: String
    public let spreadsheetTitle: String
    public let tab: String
    public let headerRow: Int?
    public let headers: [String]
    public let structureHash: String?
    public let candidates: [EntityCandidate]
    /// nil = the owner chose not to use this tab
    public var entity: String?
    /// field -> header
    public var columns: [String: String]
    public var dateFormat: DateFormat

    public var candidate: EntityCandidate? { candidates.first { $0.entity == entity } }

    /// Required fields with no column; the review cannot be confirmed while any tab has one
    public var unmappedRequired: [String] {
        guard let candidate else { return [] }
        return candidate.fields.filter { $0.required && columns[$0.field] == nil }.map(\.field)
    }

    /// Switching entity replaces the columns with that entity's suggestions
    public mutating func choose(entity newEntity: String?) {
        entity = newEntity
        columns = Dictionary(uniqueKeysWithValues: (candidate?.suggestions ?? []).map { ($0.field, $0.header) })
    }
}

public enum MappingReviewError: Error, Equatable, CustomStringConvertible {
    case nothingSelected
    case unmappedRequired(tab: String, fields: [String])

    public var description: String {
        switch self {
        case .nothingSelected: "Choose at least one tab for Clicksy to read"
        case .unmappedRequired(let tab, let fields): "\(tab) needs a column for \(fields.joined(separator: ", "))"
        }
    }
}

/// Builds the review from suggestions and turns the owner's choices into `clicksy-mapping.json`
public enum MappingReview {
    /// Each tab starts on its best candidate; tabs with no header row or candidate start skipped
    public static func tabs(from response: MappingSuggestionResponse) -> [TabReview] {
        response.spreadsheets.flatMap { sheet in
            sheet.tabs.map { tab in
                var review = TabReview(spreadsheetId: sheet.spreadsheetId, spreadsheetTitle: sheet.title, tab: tab.tab,
                                       headerRow: tab.headerRow, headers: tab.headers, structureHash: tab.structureHash,
                                       candidates: tab.headerRow == nil ? [] : tab.candidates, entity: nil, columns: [:],
                                       dateFormat: .dayFirst)
                review.choose(entity: review.candidates.first?.entity)
                return review
            }
        }
    }

    /// The profile shape validated by studio-core's `mappingProfileSchema`
    public static func profile(from tabs: [TabReview], timezone: String) throws -> Data {
        let chosen = tabs.filter { $0.entity != nil && $0.headerRow != nil && $0.structureHash != nil }
        guard !chosen.isEmpty else { throw MappingReviewError.nothingSelected }
        if let incomplete = chosen.first(where: { !$0.unmappedRequired.isEmpty }) {
            throw MappingReviewError.unmappedRequired(tab: incomplete.tab, fields: incomplete.unmappedRequired)
        }
        let sheets = chosen.map { tab in
            ProfileSheet(spreadsheetId: tab.spreadsheetId, tab: tab.tab, entity: tab.entity ?? "", headerRow: tab.headerRow ?? 1,
                         columns: tab.columns, dateFormat: tab.dateFormat.rawValue, currency: "INR", structureHash: tab.structureHash ?? "")
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(Profile(version: 1, sheets: sheets, timezone: timezone))
    }

    struct Profile: Encodable {
        let version: Int
        let sheets: [ProfileSheet]
        let timezone: String
    }

    struct ProfileSheet: Encodable {
        let spreadsheetId: String
        let tab: String
        let entity: String
        let headerRow: Int
        let columns: [String: String]
        let dateFormat: String
        let currency: String
        let structureHash: String
    }
}

public let mappingFileName = "clicksy-mapping.json"
public let settingsFileName = "clicksy-settings.json"

/// A file the owner picked in Google Picker; with `drive.file` these are the only files Clicksy can open
public struct PickedFile: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// Settings kept in Drive app data so they survive a reinstall or a second Mac
public struct StudioSettings: Codable, Sendable, Equatable {
    /// `/v1/mapping/suggest` takes at most 10 spreadsheets, so a mapping can never cover more
    public static let maxPickedFiles = 10

    public var version = 1
    public var pickedFiles: [PickedFile] = []
    public var mappingConfirmedAt: Date?

    public init(pickedFiles: [PickedFile] = [], mappingConfirmedAt: Date? = nil) {
        self.pickedFiles = pickedFiles
        self.mappingConfirmedAt = mappingConfirmedAt
    }

    /// Adds newly picked files, keeping earlier ones and never listing a file twice
    public mutating func add(_ files: [PickedFile]) {
        for file in files where !pickedFiles.contains(where: { $0.id == file.id }) { pickedFiles.append(file) }
    }
}

/// Tab names whose headers changed, from a tool result: `needs_remap` answers and the data-quality report's `needsRemap`
public func tabsNeedingRemap(in result: JSONValue) -> [String] {
    let tabs = result["kind"]?.string == "needs_remap" ? result["tabs"] : result["needsRemap"]
    return (tabs?.array ?? []).compactMap { $0["tab"]?.string }
}
