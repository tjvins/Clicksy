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

    /// The saved setup no longer matches the sheets; phOS sets itself up again from the folder
    public var needsMappingReview: Bool {
        ["MAPPING_MISSING", "MAPPING_INVALID", "SHEET_STRUCTURE_CHANGED"].contains(code)
    }

    public var description: String {
        switch self {
        case .notConnected: "Connect Google Drive in Settings > Integrations"
        case .offline: "You're offline. Showing what phOS last knew"
        case .service(_, let code, let message, let correlationId):
            "\(message) (\(code)\(correlationId.map { ", id \($0)" } ?? ""))"
        case .malformedResponse(let detail): "phOS's service sent an unexpected reply: \(detail)"
        }
    }
}

/// Calls the phOS Tools service with the owner's Google ID token (identity) and access token (Drive reads)
public struct ToolsClient: Sendable {
    let baseURL: URL
    let account: GoogleAccount
    let session: URLSession

    public init(baseURL: URL, account: GoogleAccount, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.account = account
        self.session = session
    }

    /// The Google Sheets setup reads from the owner's folder, and the files it leaves out
    public func folderSheets(folderId: String) async throws -> FolderSheetsResponse {
        try await post("v1/mapping/folder-sheets", body: ["folderId": folderId], timeout: 30)
    }

    /// Setup reads every picked sheet and asks the AI to recognise them, so it may take up to a minute
    public func suggestMapping(spreadsheetIds: [String]) async throws -> MappingSuggestionResponse {
        try await post("v1/mapping/suggest", body: ["spreadsheetIds": spreadsheetIds], timeout: 90)
    }

    public func ask(question: String, turns: [AskTurn]) async throws -> AskResponse {
        try await post("v1/ask", body: AskRequest(question: question, turns: turns))
    }

    /// `liveNonce` marks a call relayed from a Gemini Live session; the reply then carries `modelResult`. `isReload`
    /// (the owner pressed Reload) makes the service read Google now instead of its short-lived copy
    public func runTool(_ name: String, input: [String: JSONValue] = [:], liveNonce: String? = nil, isReload: Bool = false) async throws -> ToolResponse {
        var headers = liveNonce.map { ["X-Clicksy-Live-Nonce": $0] } ?? [:]
        if isReload { headers["Cache-Control"] = "no-cache" }
        return try await post("v1/tools/\(name)", body: input, headers: headers)
    }

    /// Plans a change and writes nothing; `liveNonce` marks a Gemini Live call, whose reply carries `modelResult`
    public func proposeChange(_ tool: String, args: JSONValue, liveNonce: String? = nil) async throws -> ProposeResponse {
        struct Reply: Decodable { let plan: JSONValue; let args: JSONValue?; let modelResult: String? }
        let headers = liveNonce.map { ["X-Clicksy-Live-Nonce": $0] } ?? [:]
        let reply: Reply = try await post("v1/changes/propose", body: ["tool": JSONValue.string(tool), "args": args], headers: headers)
        return ProposeResponse(plan: try ChangePlan(reply.plan), args: reply.args, modelResult: reply.modelResult)
    }

    /// Writes the change the owner confirmed on screen; the Worker plans it again and writes only if nothing changed
    public func applyChange(_ change: ProposedChange) async throws -> ApplyResult {
        // Apply makes up to ten Google calls in a row; giving up early would leave the owner unsure it was written
        let reply: JSONValue = try await post("v1/changes/apply", body: change, timeout: 60)
        return try ApplyResult(reply)
    }

    /// Activity rows for answers worked out on this Mac, oldest first, at most 100 a call
    public func appendActivity(_ rows: [ActivityRow]) async throws {
        struct Reply: Decodable { let appended: Int }
        let reply: Reply = try await post("v1/activity", body: ["rows": rows])
        guard reply.appended == rows.count else { throw ToolsError.malformedResponse("activity: \(reply.appended) of \(rows.count) rows appended") }
    }

    /// The Gemini Live relay's WebSocket request, signed in like every other call
    public func liveSocketRequest() async throws -> URLRequest {
        let tokens = try await account.currentTokens()
        var components = URLComponents(url: baseURL.appending(path: "v1/live/socket"), resolvingAgainstBaseURL: false)!
        components.scheme = components.scheme == "http" ? "ws" : "wss"
        var request = URLRequest(url: components.url!)
        request.setValue("Bearer \(tokens.idToken)", forHTTPHeaderField: "Authorization")
        request.setValue(tokens.accessToken, forHTTPHeaderField: "X-Google-Access-Token")
        return request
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

    /// Claude and ChatGPT connections of this account, newest first
    public func aiApps() async throws -> [AIAppConnection] {
        struct Reply: Decodable { let apps: [AIAppConnection] }
        let reply: Reply = try await send("GET", "v1/account/ai-apps", body: nil as String?)
        return reply.apps
    }

    /// Revokes every grant of that AI app; its next phOS call fails with 401
    public func disconnectAIApp(_ kind: AIAppKind) async throws {
        struct Reply: Decodable { let disconnected: Int }
        let _: Reply = try await send("DELETE", "v1/account/ai-apps/\(kind.rawValue)", body: nil as String?)
    }

    /// WhatsApp for crew (PRD 3.18): every call carries the studio's own connection, which the owner entered (M21)
    public func whatsappStatus(_ connection: WhatsAppConnection) async throws -> WhatsAppStatus {
        try await send("GET", "v1/whatsapp/status", body: nil as String?, headers: connection.headers)
    }

    /// Save in the WhatsApp card: the connection must open, and once linked its phone must be the number typed
    public func whatsappVerify(_ connection: WhatsAppConnection) async throws -> WhatsAppStatus {
        try await post("v1/whatsapp/verify", body: ["number": connection.number], headers: connection.headers)
    }

    public func whatsappStartLinking(_ connection: WhatsAppConnection) async throws {
        struct Reply: Decodable { let started: Bool }
        let _: Reply = try await post("v1/whatsapp/link", body: [String: String](), headers: connection.headers)
    }

    /// A PNG data URL, or nil while the QR is not ready yet
    public func whatsappQR(_ connection: WhatsAppConnection) async throws -> String? {
        struct Reply: Decodable { let qr: String? }
        let reply: Reply = try await send("GET", "v1/whatsapp/qr", body: nil as String?, headers: connection.headers)
        return reply.qr
    }

    public func whatsappUnlink(_ connection: WhatsAppConnection) async throws {
        struct Reply: Decodable { let unlinked: Bool }
        let _: Reply = try await post("v1/whatsapp/unlink", body: [String: String](), headers: connection.headers)
    }

    /// `number` is digits only, country code first
    public func sendWhatsApp(_ connection: WhatsAppConnection, number: String, text: String) async throws {
        struct Reply: Decodable { let sent: Bool }
        struct Body: Encodable { let number: String; let text: String }
        let reply: Reply = try await post("v1/whatsapp/send", body: Body(number: number, text: text), headers: connection.headers)
        guard reply.sent else { throw ToolsError.malformedResponse("whatsapp send not confirmed") }
    }

    /// `complete` is false when the window held more messages than one read covers; read again from the same `since`
    public func whatsappReplies(_ connection: WhatsAppConnection, since: Date, numbers: [String]) async throws -> (replies: [CrewReply], complete: Bool) {
        struct Reply: Decodable { let replies: [CrewReply]; let complete: Bool }
        struct Body: Encodable { let since: Int64; let numbers: [String] }
        let reply: Reply = try await post("v1/whatsapp/replies", body: Body(since: Int64(since.timeIntervalSince1970 * 1000), numbers: numbers), headers: connection.headers)
        return (reply.replies, reply.complete)
    }

    public func whatsappToday(_ connection: WhatsAppConnection) async throws -> EventDayPlan {
        try await send("GET", "v1/whatsapp/today", body: nil as String?, headers: connection.headers)
    }

    /// One dropped file, sent as it is; the Worker reads it with the AI and plans each change against a fresh read,
    /// which can take most of a minute for an invitation with several functions
    public func readDocument(_ file: Data) async throws -> DocumentReading {
        try await send("POST", "v1/documents/read", rawBody: file, timeout: 60)
    }

    private func post<Body: Encodable, Reply: Decodable>(_ path: String, body: Body, headers: [String: String] = [:], timeout: TimeInterval = 30) async throws -> Reply {
        try await send("POST", path, body: body, headers: headers, timeout: timeout)
    }

    private func send<Body: Encodable, Reply: Decodable>(_ method: String, _ path: String, body: Body?, headers: [String: String] = [:], timeout: TimeInterval = 30) async throws -> Reply {
        var headers = headers
        if body != nil { headers["Content-Type"] = "application/json" }
        return try await send(method, path, rawBody: try body.map { try JSONEncoder().encode($0) }, headers: headers, timeout: timeout)
    }

    private func send<Reply: Decodable>(_ method: String, _ path: String, rawBody: Data?, headers: [String: String] = [:], timeout: TimeInterval = 30) async throws -> Reply {
        let tokens = try await account.currentTokens()
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = method
        request.timeoutInterval = timeout
        request.setValue("Bearer \(tokens.idToken)", forHTTPHeaderField: "Authorization")
        request.setValue(tokens.accessToken, forHTTPHeaderField: "X-Google-Access-Token")
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        request.httpBody = rawBody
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
                            message: "phOS can't reach its service right now. Your data is safe in Google Sheets", correlationId: nil)
        }
        return .service(status: status, code: body.error.code, message: body.error.message, correlationId: body.error.correlationId)
    }
}

private let offlineCodes: Set<URLError.Code> = [
    .notConnectedToInternet, .networkConnectionLost, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed,
]

/// Network failures become `.offline` so the UI can fall back to the cache. A timeout is not offline: the service was
/// reached but too slow (found in S1, when a slow AI showed as "You're offline"). Every other error passes through
func sendRequest(_ request: URLRequest, session: URLSession) async throws -> (Data, URLResponse) {
    do {
        return try await session.data(for: request)
    } catch let error as URLError where offlineCodes.contains(error.code) {
        throw ToolsError.offline
    } catch let error as URLError where error.code == .timedOut {
        throw ToolsError.service(status: 504, code: "TIMED_OUT", message: "phOS took too long to answer. Try again in a minute", correlationId: nil)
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
    /// The owner-facing label (the spreadsheet's name); absent from answers cached before S1
    public let name: String?

    public init(spreadsheetId: String, tab: String, name: String? = nil) {
        self.spreadsheetId = spreadsheetId
        self.tab = tab
        self.name = name
    }

    public var label: String { name ?? tab }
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
    /// A change to confirm on screen (T9); the answer then reads its summary and "Tap Confirm to save"
    public let change: ProposedChange?
    /// Matches to pick or a row to open, beside the model's own words
    public let refusal: ChangeRefusal?

    enum CodingKeys: String, CodingKey { case answer, cards, sources, syncedAt, change, refusal }

    public init(answer: String, cards: [AnswerCard], sources: [SheetSource], syncedAt: Date, change: ProposedChange? = nil, refusal: ChangeRefusal? = nil) {
        self.answer = answer
        self.cards = cards
        self.sources = sources
        self.syncedAt = syncedAt
        self.change = change
        self.refusal = refusal
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        answer = try container.decode(String.self, forKey: .answer)
        cards = try container.decode([AnswerCard].self, forKey: .cards)
        sources = try container.decode([SheetSource].self, forKey: .sources)
        syncedAt = try decodeISODate(container, .syncedAt)
        change = try container.decodeIfPresent(ProposedChange.self, forKey: .change)
        refusal = try container.decodeIfPresent(ChangeRefusal.self, forKey: .refusal)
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

public enum AIAppKind: String, Codable, Sendable, CaseIterable {
    case claude, chatgpt, other

    /// A kind added on the service later shows as "other" here instead of failing the whole list
    public init(from decoder: Decoder) throws {
        self = AIAppKind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
    }

    public var title: String {
        switch self {
        case .claude: "Claude"
        case .chatgpt: "ChatGPT"
        case .other: "Other AI apps"
        }
    }
}

public struct AIAppConnection: Codable, Sendable, Equatable {
    public let kind: AIAppKind
    public let name: String
    /// Unix seconds
    public let connectedAt: Double

    public init(kind: AIAppKind, name: String, connectedAt: Double) {
        self.kind = kind
        self.name = name
        self.connectedAt = connectedAt
    }

    public var connectedDate: Date { Date(timeIntervalSince1970: connectedAt) }
}

/// One row per AI app for the Integrations card: Claude and ChatGPT always, other apps only when connected
public struct AIAppRow: Sendable, Equatable, Identifiable {
    public let kind: AIAppKind
    public let connectedAt: Date?
    public var id: AIAppKind { kind }
    public var isConnected: Bool { connectedAt != nil }

    public static func rows(from connections: [AIAppConnection]) -> [AIAppRow] {
        AIAppKind.allCases.compactMap { kind in
            let latest = connections.filter { $0.kind == kind }.map(\.connectedDate).max()
            if kind == .other && latest == nil { return nil }
            return AIAppRow(kind: kind, connectedAt: latest)
        }
    }
}
