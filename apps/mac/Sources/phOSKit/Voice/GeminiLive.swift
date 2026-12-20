import Foundation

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
    /// The relay's first message: the session's fence nonce, which tool calls send so the Worker fences their results
    case session(nonce: String)
    case setupComplete
    case ownerWords(String)
    case phosWords(String)
    case audio(Data)
    case toolCalls([LiveToolCall])
    case interrupted
    case turnComplete
    case goingAway
}

/// The Gemini Live WebSocket messages phOS sends and reads. The session runs through the Tools service's relay
/// (`/v1/live/socket`), which opens Gemini with the prompt, tools and model locked in and sends the setup itself, so the
/// Mac sends only audio and tool replies and never holds a Gemini credential
public enum LiveProtocol {
    public static let inputSampleRate = 16_000.0
    public static let outputSampleRate = 24_000.0
    /// The relay closes with this code when the session's Live time is used up; the Mac then stops instead of reconnecting
    public static let limitCloseCode = 4402

    /// Why the relay did not open, from the handshake's HTTP status, so the owner sees the same reason a plain call
    /// would give; nil when the socket opened and Gemini itself refused the setup
    public static func refusal(status: Int?, error: Error) -> ToolsError? {
        if let failure = error as? URLError, [.notConnectedToInternet, .networkConnectionLost, .cannotFindHost, .cannotConnectToHost, .timedOut, .dnsLookupFailed].contains(failure.code) {
            return .offline
        }
        guard let status, status != 101 else { return nil }
        return switch status {
        case 401: .service(status: status, code: "UNAUTHENTICATED", message: "Sign in to Google again in Settings > Integrations", correlationId: nil)
        case 429: .service(status: status, code: "RATE_LIMITED", message: "Gemini Live was started too often. Wait a minute, then press Talk", correlationId: nil)
        case 503: .service(status: status, code: "AI_BUSY", message: "The AI service is busy. Try again in a minute", correlationId: nil)
        default: .service(status: status, code: "AI_UNAVAILABLE", message: "Gemini Live didn't start. Try again, or switch to Hybrid in Settings > Voice", correlationId: nil)
        }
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
            return .object(["error": .string("phOS's service sent no result for the model. Tell the owner to try again.")])
        }
        return .object(["result": .string(fenced), "warnings": .array(reply.warnings.map(JSONValue.string))])
    }

    public static let oneChangeAtATime: JSONValue = .object(["error": .string("A change is already waiting for the owner's Confirm. Ask them to confirm or cancel it, then propose the next one.")])

    public static func modelResponse(for reply: ProposeResponse) -> JSONValue {
        guard let fenced = reply.modelResult else {
            return .object(["error": .string("phOS's service sent no result for the model. Tell the owner to try again.")])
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
        // The nonce goes into a header on every tool call, so only the 32 hex characters the Worker mints are taken
        if let nonce = message["phosSession"]?["nonce"]?.string, nonce.count == 32, nonce.allSatisfy(\.isHexDigit) {
            events.append(.session(nonce: nonce))
        }
        if message["setupComplete"] != nil { events.append(.setupComplete) }
        if let content = message["serverContent"] {
            if let words = content["inputTranscription"]?["text"]?.string, !words.isEmpty { events.append(.ownerWords(words)) }
            if let words = content["outputTranscription"]?["text"]?.string, !words.isEmpty { events.append(.phosWords(words)) }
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

    /// Owner words that arrive after phOS started answering are a new question (barge-in): the answered turn is
    /// returned so it is recorded first, and the words start the next turn
    public mutating func heardOwner(_ words: String) -> LiveExchange? {
        let answered = answer.isEmpty ? nil : finish()
        question += words
        return answered
    }

    public mutating func heardphOS(_ words: String) {
        answer += words
        phosSpoke()
    }

    /// Calls still waiting for phOS's answer, and whether Gemini has yet to reply after them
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
    public mutating func phosSpoke() {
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

    /// Gemini stopped its reply because the owner talked: the turn ends only if phOS had answered something,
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
