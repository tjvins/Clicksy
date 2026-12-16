import Foundation

/// What `/v1/live/token` returns: a single-use Gemini token with Clicksy's prompt and tools locked in, and the
/// session's fence nonce, which tool calls send so the Worker fences their results for the model
public struct LiveGrant: Decodable, Sendable, Equatable {
    public let token: String
    public let model: String
    public let expiresAt: Date
    public let nonce: String

    enum CodingKeys: String, CodingKey { case token, model, expiresAt, nonce }

    public init(token: String, model: String, expiresAt: Date, nonce: String) {
        self.token = token
        self.model = model
        self.expiresAt = expiresAt
        self.nonce = nonce
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        token = try container.decode(String.self, forKey: .token)
        model = try container.decode(String.self, forKey: .model)
        nonce = try container.decode(String.self, forKey: .nonce)
        expiresAt = try decodeISODate(container, .expiresAt)
    }
}

public struct LiveToolCall: Sendable, Equatable {
    public let id: String
    public let name: String
    public let args: [String: JSONValue]

    /// The name is model output and becomes a URL path segment, so only a plain tool name may be called
    public var hasSafeName: Bool {
        !name.isEmpty && name.count <= 64 && name.allSatisfy { $0.isASCII && $0.isLetter }
    }
}

/// One server message can carry several of these (a transcript chunk and audio together, for example)
public enum LiveServerEvent: Sendable, Equatable {
    case setupComplete
    case ownerWords(String)
    case clicksyWords(String)
    case audio(Data)
    case toolCalls([LiveToolCall])
    case interrupted
    case turnComplete
    case goingAway
}

/// The Gemini Live WebSocket messages Clicksy sends and reads. The setup sent by the Mac names only the model;
/// prompt, tools and transcription come from the token, so the Mac cannot change them
public enum LiveProtocol {
    public static let inputSampleRate = 16_000.0
    public static let outputSampleRate = 24_000.0

    public static func url(token: String) -> URL {
        var components = URLComponents(string: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained")!
        components.queryItems = [URLQueryItem(name: "access_token", value: token)]
        return components.url!
    }

    public static func setup(model: String) -> String {
        encode(["setup": .object(["model": .string("models/\(model)")])])
    }

    /// 16-bit little-endian mono PCM at 16 kHz
    public static func audio(_ pcm: Data) -> String {
        encode(["realtimeInput": .object(["audio": .object([
            "data": .string(pcm.base64EncodedString()), "mimeType": .string("audio/pcm;rate=16000"),
        ])])])
    }

    public static let audioStreamEnd = encode(["realtimeInput": .object(["audioStreamEnd": .bool(true)])])

    public static func toolResponse(id: String, name: String, response: JSONValue) -> String {
        encode(["toolResponse": .object(["functionResponses": .array([
            .object(["id": .string(id), "name": .string(name), "response": response]),
        ])])])
    }

    /// What the model sees for a tool run: the Worker's fenced rupee view, never the paise result
    public static func modelResponse(for reply: ToolResponse) -> JSONValue {
        guard let fenced = reply.modelResult else {
            return .object(["error": .string("Clicksy's service sent no result for the model. Tell the owner to try again.")])
        }
        return .object(["result": .string(fenced), "warnings": .array(reply.warnings.map(JSONValue.string))])
    }

    public static let oneChangeAtATime: JSONValue = .object(["error": .string("A change is already waiting for the owner's Confirm. Ask them to confirm or cancel it, then propose the next one.")])

    public static func modelResponse(for reply: ProposeResponse) -> JSONValue {
        guard let fenced = reply.modelResult else {
            return .object(["error": .string("Clicksy's service sent no result for the model. Tell the owner to try again.")])
        }
        return .object(["result": .string(fenced)])
    }

    public static func modelResponse(for error: Error) -> JSONValue {
        // Arguments the service refused are the model's to correct, as /v1/ask lets Gemini do for typed questions
        if let refusal = error as? ToolsError, case .service(_, let code, let message, _) = refusal, ["INVALID_INPUT", "TOOL_NOT_FOUND"].contains(code) {
            return .object(["error": .string("Invalid input: \(message.prefix(300)). Fix the arguments, using the exact tab and column names from the sheet map, and call the tool again.")])
        }
        return .object(["error": .string("The tool failed: \(String(describing: error).prefix(300)). Tell the owner briefly; do not guess the answer.")])
    }

    public static func parse(_ text: String) -> [LiveServerEvent] {
        guard let message = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) else { return [] }
        var events: [LiveServerEvent] = []
        if message["setupComplete"] != nil { events.append(.setupComplete) }
        if let content = message["serverContent"] {
            if let words = content["inputTranscription"]?["text"]?.string, !words.isEmpty { events.append(.ownerWords(words)) }
            if let words = content["outputTranscription"]?["text"]?.string, !words.isEmpty { events.append(.clicksyWords(words)) }
            for part in content["modelTurn"]?["parts"]?.array ?? [] {
                if let base64 = part["inlineData"]?["data"]?.string, let pcm = Data(base64Encoded: base64) { events.append(.audio(pcm)) }
            }
            if content["interrupted"]?.bool == true { events.append(.interrupted) }
            if content["turnComplete"]?.bool == true { events.append(.turnComplete) }
        }
        if let calls = message["toolCall"]?["functionCalls"]?.array {
            let parsed = calls.compactMap { call -> LiveToolCall? in
                guard let id = call["id"]?.string, let name = call["name"]?.string else { return nil }
                if case .object(let args) = call["args"] ?? .object([:]) { return LiveToolCall(id: id, name: name, args: args) }
                return LiveToolCall(id: id, name: name, args: [:])
            }
            if !parsed.isEmpty { events.append(.toolCalls(parsed)) }
        }
        if message["goAway"] != nil { events.append(.goingAway) }
        return events
    }

    private static func encode(_ fields: [String: JSONValue]) -> String {
        // Encoding a JSONValue tree cannot fail
        String(decoding: try! JSONEncoder().encode(JSONValue.object(fields)), as: UTF8.self)
    }
}

/// One question and answer from a Live session, added to the transcript like a typed one
public struct LiveExchange: Sendable, Equatable {
    public let question: String
    public let answer: String
    public let cards: [AnswerCard]
    public let syncedAt: Date?
    /// A change Gemini proposed in this turn, shown as the confirmation card; Live itself never applies it
    public var change: ProposedChange? = nil
    public var refusal: ChangeRefusal? = nil
}

/// Collects one Live turn: transcription arrives in chunks, and tool results become the answer's cards.
/// `number` identifies the turn, so a tool result that returns after its turn ended is not shown under the next one
public struct LiveTurn: Sendable {
    public private(set) var number = 0
    public private(set) var question = ""
    public private(set) var answer = ""
    private var cards: [AnswerCard] = []
    private var syncedAt: Date?
    private var change: ProposedChange?
    private var refusal: ChangeRefusal?

    public init() {}

    /// Owner words that arrive after Clicksy started answering are a new question (barge-in): the answered turn is
    /// returned so it is recorded first, and the words start the next turn
    public mutating func heardOwner(_ words: String) -> LiveExchange? {
        let answered = answer.isEmpty ? nil : finish()
        question += words
        return answered
    }

    public mutating func heardClicksy(_ words: String) {
        answer += words
        clicksySpoke()
    }

    /// Calls still waiting for Clicksy's answer, and whether Gemini has yet to reply after them
    private var pendingCalls = 0
    public private(set) var isWaitingForTools = false

    /// Gemini may send turnComplete as soon as it calls a tool; the turn goes on until its reply after the tools,
    /// otherwise the card or proposal that returns later is dropped as belonging to an ended turn
    public var endsOnTurnComplete: Bool { !isWaitingForTools }

    public mutating func toolCallsStarted(_ count: Int) {
        pendingCalls += count
        isWaitingForTools = true
    }

    public mutating func toolCallAnswered() { pendingCalls = max(0, pendingCalls - 1) }

    /// Gemini's words or audio after every call was answered is its reply to them
    public mutating func clicksySpoke() {
        if pendingCalls == 0 { isWaitingForTools = false }
    }

    public mutating func add(_ reply: ToolResponse, toTurn turnNumber: Int) {
        guard turnNumber == number else { return }
        cards.append(reply.card)
        syncedAt = reply.syncedAt
    }

    /// True once this turn proposed a change: one card at a time, so a second change call is refused
    public func hasChange(inTurn turnNumber: Int) -> Bool { turnNumber == number && change != nil }

    /// A refusal followed by a proposal ("which Priya?", then the right one) keeps the proposal. Throws when the
    /// proposal cannot be read, so the model is told and never says "Tap Confirm" over a missing card
    public mutating func add(_ plan: ChangePlan, tool: String, args: JSONValue, toTurn turnNumber: Int) throws {
        guard turnNumber == number else { return }
        switch plan {
        case .proposal(let sent):
            change = try ProposedChange(tool: tool, args: args, sent: sent)
            refusal = nil
        case .refusal(let found): refusal = found
        case .other: break
        }
    }

    /// Gemini stopped its reply because the owner talked: the turn ends only if Clicksy had answered something,
    /// otherwise the owner's words carry on into the next turn
    public mutating func interrupted() -> LiveExchange? {
        answer.isEmpty && cards.isEmpty && change == nil ? nil : finish()
    }

    /// Ends the turn; nil when nothing was said either way (a cough, an empty turn)
    public mutating func finish() -> LiveExchange? {
        let question = question.trimmingCharacters(in: .whitespacesAndNewlines)
        let answer = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        let finished = LiveExchange(question: question, answer: answer, cards: cards, syncedAt: syncedAt, change: change, refusal: refusal)
        self = LiveTurn(number: number + 1)
        return question.isEmpty && answer.isEmpty && finished.cards.isEmpty && change == nil ? nil : finished
    }

    private init(number: Int) {
        self.number = number
    }
}
