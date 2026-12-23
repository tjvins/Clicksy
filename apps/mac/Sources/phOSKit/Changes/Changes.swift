import Foundation

/// One cell of a proposal as the owner reads it: `before` is nil for a new row
public struct ProposedCell: Decodable, Sendable, Equatable {
    public let header: String
    public let before: String?
    public let after: String
}

/// What the Worker plans to write (ARCHITECTURE section 4.3); shown on the confirmation card, never edited here
public struct Proposal: Decodable, Sendable, Equatable {
    public enum Action: String, Decodable, Sendable { case create, update, cancel }
    public let id: String
    public let action: Action
    /// nil on a "read as written" tab
    public let entity: String?
    public let spreadsheet: String
    public let tabName: String
    /// nil for a new row, added below the last record
    public let row: Int?
    public let cells: [ProposedCell]
    public let summary: String
    public let warnings: [String]

    /// The card's title in plain words: "Record a payment", "Cancel booking", "Change a row"
    public var title: String {
        let word = entity.map { Self.words[$0] ?? $0.lowercased() } ?? "row"
        let some = "aeiou".contains(word.prefix(1)) ? "an \(word)" : "a \(word)"
        switch action {
        case .create: return entity == "Payment" ? "Record a payment" : "Add \(some)"
        case .update: return "Change \(some)"
        case .cancel: return "Cancel \(word)"
        }
    }

    private static let words = ["Event": "shoot", "TeamMember": "team member", "CrewAssignment": "crew assignment", "Enquiry": "enquiry"]
}

/// A proposal with the tool call that made it: `/v1/changes/apply` plans it again from the same tool and arguments.
/// `sent` is the proposal exactly as the Worker wrote it, sent back untouched so the Worker's comparison sees no difference
public struct ProposedChange: Codable, Sendable, Equatable {
    public let tool: String
    public let args: JSONValue
    public let proposal: Proposal
    let sent: JSONValue

    enum CodingKeys: String, CodingKey { case tool, args, proposal }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        tool = try container.decode(String.self, forKey: .tool)
        args = try container.decode(JSONValue.self, forKey: .args)
        proposal = try container.decode(Proposal.self, forKey: .proposal)
        sent = try container.decode(JSONValue.self, forKey: .proposal)
    }

    init(tool: String, args: JSONValue, sent: JSONValue) throws {
        self.tool = tool
        self.args = args
        self.sent = sent
        proposal = try JSONDecoder().decode(Proposal.self, from: JSONEncoder().encode(sent))
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(tool, forKey: .tool)
        try container.encode(args, forKey: .args)
        try container.encode(sent, forKey: .proposal)
    }
}

/// A change phOS would not plan that the owner can act on by tapping: pick one of several matches, or open the row
public struct ChangeRefusal: Codable, Sendable, Equatable {
    public struct Match: Codable, Sendable, Equatable {
        public let row: Int
        public let label: String
    }

    public let kind: String
    public let message: String
    public let matches: [Match]?
    public let link: URL?

    enum CodingKeys: String, CodingKey { case kind, message, matches, link }

    init(kind: String, message: String, matches: [Match]?, link: URL?) {
        self.kind = kind
        self.message = message
        self.matches = matches
        self.link = link
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        kind = try container.decode(String.self, forKey: .kind)
        message = try container.decode(String.self, forKey: .message)
        matches = try container.decodeIfPresent([Match].self, forKey: .matches)
        link = try container.decodeIfPresent(String.self, forKey: .link).flatMap(sheetLink)
    }

    public var choices: [String] { kind == "ambiguous" ? (matches ?? []).map(\.label) : [] }
}

/// A plan from `/v1/changes/propose` or a ROW_CHANGED reply: a proposal to confirm, or a refusal
public enum ChangePlan: Sendable, Equatable {
    case proposal(JSONValue)
    case refusal(ChangeRefusal)
    /// Refusals the panel has nothing to show for (the model or the message explains them)
    case other(message: String)

    init(_ plan: JSONValue) throws {
        switch plan["kind"]?.string {
        case "proposal": self = .proposal(plan)
        case "ambiguous", "cannot_cancel", "already_on_team": self = .refusal(try JSONDecoder().decode(ChangeRefusal.self, from: JSONEncoder().encode(plan)))
        default: self = .other(message: plan["message"]?.string ?? "phOS could not plan that change")
        }
    }
}

public struct ProposeResponse: Sendable, Equatable {
    public let plan: ChangePlan
    /// Live only: the arguments as the Worker planned them (empty ones dropped), the ones apply must get
    public let args: JSONValue?
    /// Only for Gemini Live: the plan as the model must see it, fenced, a proposal shown as not saved
    public let modelResult: String?
}

public enum ApplyResult: Sendable, Equatable {
    /// `notConfirmed` lists cells the sheet holds differently from what was sent (WRITE_NOT_CONFIRMED)
    case saved(row: Int, link: URL?, warnings: [String], notConfirmed: [String])
    case alreadySaved
    case rowChanged(ChangePlan)
}

extension ApplyResult {
    var isWritten: Bool {
        switch self {
        case .saved, .alreadySaved: true
        case .rowChanged: false
        }
    }

    init(_ reply: JSONValue) throws {
        switch reply["outcome"]?.string {
        case "SAVED", "WRITE_NOT_CONFIRMED":
            guard case .number(let number)? = reply["row"], let row = Int(exactly: number) else { throw ToolsError.malformedResponse("apply: no row") }
            let held = (reply["sheetHolds"]?.array ?? []).compactMap { cell -> String? in
                guard let header = cell["header"]?.string, let holds = cell["holds"]?.string else { return nil }
                return "\(header) shows \(holds)"
            }
            self = .saved(row: row, link: reply["link"]?.string.flatMap(sheetLink),
                          warnings: (reply["warnings"]?.array ?? []).compactMap(\.string), notConfirmed: held)
        case "ALREADY_APPLIED": self = .alreadySaved
        case "ROW_CHANGED":
            guard let plan = reply["plan"] else { throw ToolsError.malformedResponse("apply: ROW_CHANGED without a plan") }
            self = .rowChanged(try ChangePlan(plan))
        default: throw ToolsError.malformedResponse("apply: unknown outcome \(reply["outcome"]?.string ?? "none")")
        }
    }
}

/// Only a Google Sheets page opens from a card; anything else from the service is dropped, never opened
func sheetLink(_ text: String) -> URL? {
    guard let url = URL(string: text), url.scheme == "https", url.host() == "docs.google.com", url.path().hasPrefix("/spreadsheets/") else { return nil }
    return url
}

/// Names of the Worker's change tools (studio-core `CHANGE_TOOLS`); a Live call to one goes to `/v1/changes/propose`
public enum ChangeTools {
    public static let names: Set<String> = [
        "addBooking", "addPayment", "addClient", "addEnquiry", "addEvent", "addTeamMember", "addCrewAssignment", "addTask",
        "updateRecord", "updateStage", "cancelRecord", "addRow", "updateRow",
    ]
}
