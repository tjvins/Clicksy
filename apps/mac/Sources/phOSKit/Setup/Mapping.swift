import Foundation

/// `POST /v1/mapping/suggest` response (ARCHITECTURE section 5)
public struct MappingSuggestionResponse: Codable, Sendable, Equatable {
    public let spreadsheets: [SpreadsheetSuggestion]
    /// "done" when Gemini recognised every tab; "unavailable" when it failed and the suggestions are only header matches; "off" with no AI
    public let recognition: String?

    public var isRecognised: Bool { recognition == "done" }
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
    /// What Gemini recognised at setup: the entity to preselect (nil = not used) and the owner's status words.
    /// Absent when recognition did not run; then the best header-word candidate is preselected
    public let recommended: Recommendation?
}

public struct Recommendation: Codable, Sendable, Equatable {
    public struct StatusWord: Codable, Sendable, Equatable {
        public let field: String
        public let word: String
        public let meaning: String
    }

    public let entity: String?
    public let statusWords: [StatusWord]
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
        /// For a status field, the meanings its words can have
        public let meanings: [String]?
    }

    public let entity: String
    public let suggestions: [Suggestion]
    public let fields: [Field]

    /// Every required field found a header by an exact name match
    public var isConfident: Bool {
        fields.filter(\.required).allSatisfy { field in suggestions.contains { $0.field == field.field && $0.confidence == "high" } }
    }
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
    /// Status words Gemini found for the recommended entity: field -> normalised word -> meaning
    public let recognisedWords: [String: [String: String]]
    public let recommendedEntity: String?
    /// nil = the owner chose not to use this tab
    public var entity: String?
    /// field -> header
    public private(set) var columns: [String: String]
    /// field -> the owner's own word -> what it means; saved so their rows are read with their words
    public private(set) var statusWords: [String: [String: String]]
    public var dateFormat: DateFormat

    public var candidate: EntityCandidate? { candidates.first { $0.entity == entity } }

    /// Required fields with no column; the review cannot be confirmed while any tab has one
    public var unmappedRequired: [String] {
        guard let candidate else { return [] }
        return candidate.fields.filter { $0.required && columns[$0.field] == nil }.map(\.field)
    }

    /// Switching entity replaces the columns with that entity's suggestions; status words apply only to the recognised entity
    public mutating func choose(entity newEntity: String?) {
        entity = newEntity
        columns = Dictionary(uniqueKeysWithValues: (candidate?.suggestions ?? []).map { ($0.field, $0.header) })
        statusWords = newEntity != nil && newEntity == recommendedEntity ? recognisedWords : [:]
    }

    /// Moving a field to another column drops its status words: they described the old column's values
    public mutating func setColumn(_ header: String?, for field: String) {
        guard columns[field] != header else { return }
        columns[field] = header
        statusWords[field] = nil
    }

    public mutating func setMeaning(_ meaning: String, of word: String, for field: String) {
        statusWords[field, default: [:]][word] = meaning
    }
}

public enum MappingReviewError: Error, Equatable, CustomStringConvertible {
    case nothingSelected
    case unmappedRequired(tab: String, fields: [String])

    public var description: String {
        switch self {
        case .nothingSelected: "Choose at least one tab for phOS to read"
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
                let words = Dictionary(grouping: tab.recommended?.statusWords ?? [], by: \.field)
                    .mapValues { Dictionary($0.map { ($0.word, $0.meaning) }, uniquingKeysWith: { first, _ in first }) }
                var review = TabReview(spreadsheetId: sheet.spreadsheetId, spreadsheetTitle: sheet.title, tab: tab.tab,
                                       headerRow: tab.headerRow, headers: tab.headers, structureHash: tab.structureHash,
                                       candidates: tab.headerRow == nil ? [] : tab.candidates, recognisedWords: words,
                                       recommendedEntity: tab.recommended?.entity, entity: nil, columns: [:], statusWords: [:],
                                       dateFormat: .dayFirst)
                // Recognition decides when it ran, including "not used". Without it, a header-word candidate is preselected only
                // when every required field matched a header outright: "Vendor Name" is not a client, so an expenses tab starts unused
                review.choose(entity: tab.recommended.map(\.entity) ?? review.candidates.first(where: \.isConfident)?.entity)
                return review
            }
        }
    }

    /// The profile shape validated by studio-core's `mappingProfileSchema`
    public static func profile(from tabs: [TabReview], documents: [FolderDocument] = [], timezone: String) throws -> Data {
        let chosen = tabs.filter { $0.entity != nil && $0.headerRow != nil && $0.structureHash != nil }
        // A tab with headers but none of the fixed record kinds is still read for general questions (M12)
        let others = tabs.filter { $0.entity == nil && $0.headerRow != nil }.prefix(maxOtherTabs).map { tab in
            OtherTab(spreadsheetId: tab.spreadsheetId, spreadsheetTitle: String(tab.spreadsheetTitle.prefix(200)), tab: tab.tab,
                     headerRow: tab.headerRow ?? 1, dateFormat: tab.dateFormat.rawValue)
        }
        guard !chosen.isEmpty || !others.isEmpty || !documents.isEmpty else { throw MappingReviewError.nothingSelected }
        if let incomplete = chosen.first(where: { !$0.unmappedRequired.isEmpty }) {
            throw MappingReviewError.unmappedRequired(tab: incomplete.spreadsheetTitle, fields: incomplete.unmappedRequired)
        }
        let sheets = chosen.map { tab in
            ProfileSheet(spreadsheetId: tab.spreadsheetId, spreadsheetTitle: String(tab.spreadsheetTitle.prefix(200)), tab: tab.tab, entity: tab.entity ?? "", headerRow: tab.headerRow ?? 1,
                         columns: tab.columns, dateFormat: tab.dateFormat.rawValue, currency: "INR", structureHash: tab.structureHash ?? "",
                         statusWords: tab.statusWords.filter { tab.columns[$0.key] != nil && !$0.value.isEmpty })
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(Profile(version: 1, sheets: sheets, otherTabs: Array(others),
                                          documents: documents.isEmpty ? nil : Array(documents.prefix(maxDocuments)), timezone: timezone))
    }

    /// Setup with no review: the recognised kind of each tab is taken as is. A tab missing a required column is read as
    /// written (M12) instead of blocking setup, so every sheet in the owner's folder can still be asked about
    public static func automaticProfile(from response: MappingSuggestionResponse?, documents: [FolderDocument] = [], timezone: String) throws -> (profile: Data, tabsNotRead: [String]) {
        let tabs = (response.map { self.tabs(from: $0) } ?? []).map { tab in
            var tab = tab
            if !tab.unmappedRequired.isEmpty { tab.choose(entity: nil) }
            return tab
        }
        let others = tabs.filter { $0.entity == nil && $0.headerRow != nil }
        let notRead = others.dropFirst(maxOtherTabs).map { "\($0.spreadsheetTitle) › \($0.tab)" }
        return (try profile(from: tabs, documents: documents, timezone: timezone), notRead)
    }

    /// studio-core's `MAX_OTHER_TABS`
    static let maxOtherTabs = 20

    /// Tells the owner when some tabs set to Other will not be read, rather than leaving them out silently
    public static func otherTabsNote(_ tabs: [TabReview]) -> String? {
        let others = tabs.filter { $0.entity == nil && $0.headerRow != nil }
        guard others.count > maxOtherTabs else { return nil }
        let left = others.dropFirst(maxOtherTabs).map { "\($0.spreadsheetTitle) › \($0.tab)" }
        return "phOS reads up to \(maxOtherTabs) tabs set to Other. Not read: \(left.joined(separator: ", "))"
    }

    /// Only the folder's documents changed: the saved profile keeps its sheets and gets the new document list, so no sheet
    /// is recognised again when the owner edits an older document
    public static func replacingDocuments(in profile: Data, with documents: [FolderDocument]) throws -> Data {
        guard var object = try JSONSerialization.jsonObject(with: profile) as? [String: Any] else { throw MappingReviewError.nothingSelected }
        let kept = documents.prefix(maxDocuments).map { ["id": $0.id, "name": $0.name, "kind": $0.kind] }
        object["documents"] = kept.isEmpty ? nil : kept
        return try JSONSerialization.data(withJSONObject: object, options: .sortedKeys)
    }

    /// The new setup with the phOS Team sheet of the old one (M22), which no folder listing finds. A new setup that already
    /// has one, or an old one that cannot be read, is left as it is
    public static func keepingPhosTeam(from previous: Data?, in profile: Data) throws -> Data {
        guard let previous, let old = try? JSONSerialization.jsonObject(with: previous) as? [String: Any],
              let team = (old["sheets"] as? [[String: Any]])?.first(where: { $0["keptByPhos"] as? Bool == true }),
              var object = try JSONSerialization.jsonObject(with: profile) as? [String: Any] else { return profile }
        var sheets = object["sheets"] as? [[String: Any]] ?? []
        guard !sheets.contains(where: { $0["keptByPhos"] as? Bool == true }) else { return profile }
        // The owner may have moved the Team sheet into the studio folder; it is read once, as phOS's own list
        sheets.removeAll { ($0["spreadsheetId"] as? String) == (team["spreadsheetId"] as? String) }
        sheets.append(team)
        object["sheets"] = sheets
        return try JSONSerialization.data(withJSONObject: object, options: .sortedKeys)
    }

    /// studio-core's `MAX_DOCUMENTS`
    static let maxDocuments = 20

    struct Profile: Encodable {
        let version: Int
        let sheets: [ProfileSheet]
        let otherTabs: [OtherTab]
        let documents: [FolderDocument]?
        let timezone: String
    }

    struct OtherTab: Encodable {
        let spreadsheetId: String
        let spreadsheetTitle: String
        let tab: String
        let headerRow: Int
        let dateFormat: String
    }

    struct ProfileSheet: Encodable {
        let spreadsheetId: String
        /// Labels answers and warnings with the spreadsheet's name, since tab names are often just "Sheet1"
        let spreadsheetTitle: String
        let tab: String
        let entity: String
        let headerRow: Int
        let columns: [String: String]
        let dateFormat: String
        let currency: String
        let structureHash: String
        let statusWords: [String: [String: String]]
    }
}

public let mappingFileName = "clicksy-mapping.json"
public let settingsFileName = "clicksy-settings.json"

/// A Drive file or folder, by id and name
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
    public var version = 1
    /// The folder the owner chose; every Google Sheet in it is read
    public var folder: PickedFile?
    /// The sheets the last setup read from the folder
    public var pickedFiles: [PickedFile] = []
    /// Files in the folder that were not read (not Google Sheets, or over the limit)
    public var skippedFiles: [SkippedFile]?
    /// Word files, Google Docs, PDFs and text files in the folder, read when a question needs them (M18)
    public var documents: [FolderDocument]?
    /// Tabs past studio-core's limit of 20 read-as-written tabs, named so a missing tab is never a silent gap
    public var tabsNotRead: [String]?
    public var mappingConfirmedAt: Date?

    public init(folder: PickedFile? = nil, pickedFiles: [PickedFile] = [], mappingConfirmedAt: Date? = nil) {
        self.folder = folder
        self.pickedFiles = pickedFiles
        self.mappingConfirmedAt = mappingConfirmedAt
    }

    /// phOS reads at most 10 sheets. Sheets the last setup read stay while they are in the folder, and free places go to the
    /// most recently changed, so editing an old sheet never pushes out one that was being read
    public func sheetsToRead(from folderSheets: [PickedFile]) -> (read: [PickedFile], skipped: [SkippedFile]) {
        let kept = folderSheets.filter { sheet in pickedFiles.contains { $0.id == sheet.id } }.prefix(Self.maxSheets)
        let added = folderSheets.filter { sheet in !kept.contains(sheet) }.prefix(Self.maxSheets - kept.count)
        let read = Array(kept) + Array(added)
        let skipped = folderSheets.filter { !read.contains($0) }.map { SkippedFile(id: $0.id, name: $0.name, reason: "over_limit") }
        return (read, skipped)
    }

    /// `/v1/mapping/suggest` takes at most 10 spreadsheets
    public static let maxSheets = 10

    /// The folder's sheets or documents differ from what the last setup read: added, removed or never set up
    public func needsSetup(for sheets: [PickedFile], documents folderDocuments: [FolderDocument] = []) -> Bool {
        mappingConfirmedAt == nil || Set(sheets.map(\.id)) != Set(pickedFiles.map(\.id))
            || Set(folderDocuments.map(\.id)) != Set((documents ?? []).map(\.id))
    }
}

/// `POST /v1/mapping/folder-sheets` response
public struct FolderSheetsResponse: Codable, Sendable, Equatable {
    public let folder: PickedFile
    public let sheets: [PickedFile]
    public let documents: [FolderDocument]
    public let skipped: [SkippedFile]

    enum CodingKeys: String, CodingKey { case folder, sheets, documents, skipped }

    /// A service from before documents (M18) sends none; its sheets still set up
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        folder = try container.decode(PickedFile.self, forKey: .folder)
        sheets = try container.decode([PickedFile].self, forKey: .sheets)
        documents = try container.decodeIfPresent([FolderDocument].self, forKey: .documents) ?? []
        skipped = try container.decode([SkippedFile].self, forKey: .skipped)
    }
}

/// A document in the studio folder; `kind` is "google_doc", "word", "pdf" or "text"
public struct FolderDocument: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let name: String
    public let kind: String

    public init(id: String, name: String, kind: String) {
        self.id = id
        self.name = name
        self.kind = kind
    }
}

public struct SkippedFile: Codable, Sendable, Equatable, Hashable {
    public let id: String
    public let name: String
    /// "not_google_sheet" or "over_limit"
    public let reason: String

    public init(id: String, name: String, reason: String) {
        self.id = id
        self.name = name
        self.reason = reason
    }

    public var note: String {
        switch reason {
        case "over_limit": "\(name): phOS reads up to 10 sheets, so this one is left out"
        case "documents_over_limit": "\(name): phOS reads the 20 newest documents, so this one is left out"
        case "old_word": "\(name): open it in Word and save it as .docx so phOS can read it"
        default: "\(name): open it in Google Sheets and save it as a Google Sheet so phOS can read it"
        }
    }
}

/// Tab names whose headers changed, from a tool result: `needs_remap` answers and the data-quality report's `needsRemap`
public func tabsNeedingRemap(in result: JSONValue) -> [String] {
    let tabs = result["kind"]?.string == "needs_remap" ? result["tabs"] : result["needsRemap"]
    return (tabs?.array ?? []).compactMap { $0["tab"]?.string }
}
