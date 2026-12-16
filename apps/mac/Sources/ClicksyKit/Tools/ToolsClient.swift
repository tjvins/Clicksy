import Foundation

public enum ToolsError: Error, Equatable, CustomStringConvertible {
    case notConnected
    case offline
    case service(status: Int, code: String, message: String, correlationId: String?)
    case malformedResponse(String)

    public var code: String {
        switch self {
        case .notConnected: "NOT_CONNECTED"
        case .offline: "OFFLINE"
        case .service(_, let code, _, _): code
        case .malformedResponse: "MALFORMED_RESPONSE"
        }
    }

    /// The owner must review the mapping before answers from those sheets come back
    public var needsMappingReview: Bool {
        ["MAPPING_MISSING", "MAPPING_INVALID", "SHEET_STRUCTURE_CHANGED"].contains(code)
    }

    public var description: String {
        switch self {
        case .notConnected: "Connect Google Drive in Settings > Integrations"
        case .offline: "You're offline. Showing what Clicksy last knew"
        case .service(_, let code, let message, let correlationId):
            "\(message) (\(code)\(correlationId.map { ", id \($0)" } ?? ""))"
        case .malformedResponse(let detail): "Clicksy's service sent an unexpected reply: \(detail)"
        }
    }
}

/// Calls the Clicksy Tools service with the owner's Google ID token (identity) and access token (Drive reads)
public struct ToolsClient: Sendable {
    let baseURL: URL
    let account: GoogleAccount
    let session: URLSession

    public init(baseURL: URL, account: GoogleAccount, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.account = account
        self.session = session
    }

    public func suggestMapping(spreadsheetIds: [String]) async throws -> MappingSuggestionResponse {
        try await post("v1/mapping/suggest", body: ["spreadsheetIds": spreadsheetIds])
    }

    public func ask(question: String, turns: [AskTurn]) async throws -> AskResponse {
        try await post("v1/ask", body: AskRequest(question: question, turns: turns))
    }

    /// `liveNonce` marks a call relayed from a Gemini Live session; the reply then carries `modelResult`
    public func runTool(_ name: String, input: [String: JSONValue] = [:], liveNonce: String? = nil) async throws -> ToolResponse {
        try await post("v1/tools/\(name)", body: input, headers: liveNonce.map { ["X-Clicksy-Live-Nonce": $0] } ?? [:])
    }

    public func liveToken() async throws -> LiveGrant {
        try await post("v1/live/token", body: [String: String]())
    }

    /// Full Jarvis: rules, fence nonce and tool declarations for the on-device model; the Worker calls no AI for it
    public func jarvisSession() async throws -> JarvisSession {
        try await post("v1/jarvis/session", body: [String: String]())
    }

    /// Records the sign-out cutoff: ID tokens and MCP grants issued before now are refused from the next request
    public func signOutEverywhere() async throws {
        struct Reply: Decodable { let signedOut: Bool }
        let reply: Reply = try await post("v1/account/sign-out-everywhere", body: [String: String]())
        guard reply.signedOut else { throw ToolsError.malformedResponse("sign-out was not recorded") }
    }

    private func post<Body: Encodable, Reply: Decodable>(_ path: String, body: Body, headers: [String: String] = [:]) async throws -> Reply {
        let tokens = try await account.currentTokens()
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = "POST"
        request.timeoutInterval = 30
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(tokens.idToken)", forHTTPHeaderField: "Authorization")
        request.setValue(tokens.accessToken, forHTTPHeaderField: "X-Google-Access-Token")
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        request.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await sendRequest(request, session: session)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw Self.serviceError(status: status, data: data) }
        do {
            return try JSONDecoder().decode(Reply.self, from: data)
        } catch {
            throw ToolsError.malformedResponse("\(path): \(error)")
        }
    }

    static func serviceError(status: Int, data: Data) -> ToolsError {
        struct Body: Decodable {
            struct Detail: Decodable { let code: String; let message: String; let correlationId: String? }
            let error: Detail
        }
        guard let body = try? JSONDecoder().decode(Body.self, from: data) else {
            return .service(status: status, code: "HTTP_\(status)",
                            message: "Clicksy can't reach its service right now. Your data is safe in Google Sheets", correlationId: nil)
        }
        return .service(status: status, code: body.error.code, message: body.error.message, correlationId: body.error.correlationId)
    }
}

private let offlineCodes: Set<URLError.Code> = [
    .notConnectedToInternet, .networkConnectionLost, .cannotFindHost, .cannotConnectToHost, .timedOut, .dnsLookupFailed,
]

/// Network failures become `.offline` so the UI can fall back to the cache; every other error passes through
func sendRequest(_ request: URLRequest, session: URLSession) async throws -> (Data, URLResponse) {
    do {
        return try await session.data(for: request)
    } catch let error as URLError where offlineCodes.contains(error.code) {
        throw ToolsError.offline
    }
}

public struct AskTurn: Codable, Sendable, Equatable {
    public enum Role: String, Codable, Sendable { case user, assistant }
    public let role: Role
    public let text: String

    public init(role: Role, text: String) {
        self.role = role
        self.text = text
    }
}

struct AskRequest: Encodable {
    let question: String
    let turns: [AskTurn]
}

public struct SheetSource: Codable, Sendable, Equatable, Hashable {
    public let spreadsheetId: String
    public let tab: String

    public init(spreadsheetId: String, tab: String) {
        self.spreadsheetId = spreadsheetId
        self.tab = tab
    }
}

public struct AnswerCard: Codable, Sendable, Equatable {
    public let tool: String
    public let result: JSONValue
    public let source: [SheetSource]
    public let warnings: [String]

    public init(tool: String, result: JSONValue, source: [SheetSource], warnings: [String]) {
        self.tool = tool
        self.result = result
        self.source = source
        self.warnings = warnings
    }
}

public struct AskResponse: Codable, Sendable, Equatable {
    public let answer: String
    public let cards: [AnswerCard]
    public let sources: [SheetSource]
    public let syncedAt: Date

    enum CodingKeys: String, CodingKey { case answer, cards, sources, syncedAt }

    public init(answer: String, cards: [AnswerCard], sources: [SheetSource], syncedAt: Date) {
        self.answer = answer
        self.cards = cards
        self.sources = sources
        self.syncedAt = syncedAt
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        answer = try container.decode(String.self, forKey: .answer)
        cards = try container.decode([AnswerCard].self, forKey: .cards)
        sources = try container.decode([SheetSource].self, forKey: .sources)
        syncedAt = try decodeISODate(container, .syncedAt)
    }
}

public struct ToolResponse: Codable, Sendable, Equatable {
    public let tool: String
    public let result: JSONValue
    public let source: [SheetSource]
    public let syncedAt: Date
    public let warnings: [String]
    /// Only for Gemini Live: the result as the model must see it, fenced and in rupee text
    public let modelResult: String?

    enum CodingKeys: String, CodingKey { case tool, result, source, syncedAt, warnings, modelResult }

    public init(tool: String, result: JSONValue, source: [SheetSource], syncedAt: Date, warnings: [String], modelResult: String? = nil) {
        self.tool = tool
        self.result = result
        self.source = source
        self.syncedAt = syncedAt
        self.warnings = warnings
        self.modelResult = modelResult
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        tool = try container.decode(String.self, forKey: .tool)
        result = try container.decode(JSONValue.self, forKey: .result)
        source = try container.decode([SheetSource].self, forKey: .source)
        warnings = try container.decode([String].self, forKey: .warnings)
        modelResult = try container.decodeIfPresent(String.self, forKey: .modelResult)
        syncedAt = try decodeISODate(container, .syncedAt)
    }

    /// `modelResult` is for the Live model only and is never written to the cache
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(tool, forKey: .tool)
        try container.encode(result, forKey: .result)
        try container.encode(source, forKey: .source)
        try container.encode(syncedAt.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)), forKey: .syncedAt)
        try container.encode(warnings, forKey: .warnings)
    }

    public var card: AnswerCard { AnswerCard(tool: tool, result: result, source: source, warnings: warnings) }
}

/// The Worker writes `toISOString()`, which carries milliseconds; the default decoder strategy rejects those
func decodeISODate<Key: CodingKey>(_ container: KeyedDecodingContainer<Key>, _ key: Key) throws -> Date {
    let text = try container.decode(String.self, forKey: key)
    let withFraction = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    guard let date = (try? withFraction.parse(text)) ?? (try? Date.ISO8601FormatStyle().parse(text)) else {
        throw DecodingError.dataCorruptedError(forKey: key, in: container, debugDescription: "\(text) is not an ISO 8601 time")
    }
    return date
}
