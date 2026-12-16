import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// What `/v1/jarvis/session` returns: the `/v1/ask` rules, the fence nonce tool calls send, and the tool declarations.
/// Nothing in Full Jarvis reaches Gemini; the answer is written by the on-device model
public struct JarvisSession: Decodable, Sendable, Equatable {
    public let instructions: String
    public let nonce: String
    public let tools: [JarvisToolSpec]
    /// Header words of the owner's columns no named tool reads (studio-core `findGeneralWords`)
    public let generalWords: [String]
}

/// Sends a question that names one of the owner's own columns (a "Photo Editing Status" or "Expected Delivery" no named
/// tool reads) to Gemini before the on-device model runs: left to itself the small model picked an unrelated tool and
/// answered "status of photo editing" with the outstanding total (2026-12-16). Matches as studio-core `needsGeneralTools`
public enum JarvisRoute {
    public static func needsGeneralTools(_ question: String, generalWords: [String]) -> Bool {
        let asked = Set(normalise(question).split(separator: " ").map { stem(String($0)) })
        return generalWords.contains { asked.contains(stem($0)) }
    }

    static func normalise(_ text: String) -> String {
        text.lowercased().unicodeScalars.map { CharacterSet.letters.contains($0) || CharacterSet.decimalDigits.contains($0) ? String($0) : " " }
            .joined().split(separator: " ").joined(separator: " ")
    }

    /// "editing", "edited", "edits" and "edit" read as one word, as do "delivery" and "deliveries"
    static func stem(_ word: String) -> String {
        if word.hasSuffix("ies"), word.count - 3 >= 3 { return String(word.dropLast(3)) + "y" }
        for ending in ["ing", "ed", "es", "s"] where word.hasSuffix(ending) && word.count - ending.count >= 4 {
            return String(word.dropLast(ending.count))
        }
        return word
    }
}

public struct JarvisToolSpec: Decodable, Sendable, Equatable {
    public let name: String
    public let description: String
    /// JSON Schema of the tool input, as the Worker derives it from the studio-core Zod schema
    public let parameters: JSONValue
}

/// Whether this Mac can run Full Jarvis. macOS downloads and updates the on-device model itself
/// (Apple Intelligence), so Clicksy reports its state rather than downloading a model of its own (decided 2026-12-16)
public enum JarvisReadiness: Sendable, Equatable {
    case ready
    /// macOS is still downloading the model; `hasDiskRoom` is false when the disk is too full for it to finish
    case preparing(hasDiskRoom: Bool)
    case appleIntelligenceOff
    case unsupportedMac
    case needsNewerMacOS

    /// Apple asks for 7 GB free for Apple Intelligence models
    public static let requiredFreeBytes: Int64 = 7_000_000_000

    public static func current() -> JarvisReadiness {
        #if canImport(FoundationModels)
        if #available(macOS 26, *) {
            switch SystemLanguageModel.default.availability {
            case .available: return .ready
            case .unavailable(.modelNotReady): return .preparing(hasDiskRoom: freeDiskBytes().map { $0 >= requiredFreeBytes } ?? true)
            case .unavailable(.appleIntelligenceNotEnabled): return .appleIntelligenceOff
            case .unavailable(.deviceNotEligible): return .unsupportedMac
            @unknown default: return .unsupportedMac
            }
        }
        #endif
        return .needsNewerMacOS
    }

    public var isReady: Bool { self == .ready }

    /// Shown in the Voice tab and as the talk panel error when Full Jarvis cannot answer
    public var explanation: String {
        switch self {
        case .ready: "The on-device model is ready"
        case .preparing(let hasDiskRoom):
            hasDiskRoom
                ? "macOS is downloading the on-device model. This can take a while on first use; keep the Mac on power and online"
                : "macOS needs about 7 GB free to download the on-device model. Free up space, then check again"
        case .appleIntelligenceOff: "Turn on Apple Intelligence in System Settings > Apple Intelligence & Siri to use Full Jarvis"
        case .unsupportedMac: "This Mac can't run Apple's on-device model. Use Hybrid or Gemini Live"
        case .needsNewerMacOS: "Full Jarvis needs macOS 26 or later. Use Hybrid or Gemini Live"
        }
    }

    private static func freeDiskBytes() -> Int64? {
        let home = URL(fileURLWithPath: NSHomeDirectory())
        return (try? home.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage
    }
}

public enum JarvisError: Error, Equatable, CustomStringConvertible {
    case notReady(JarvisReadiness)
    case tooLong
    case refused
    case noSheetRead
    case failed(String)

    public var description: String {
        switch self {
        case .notReady(let readiness): readiness.explanation
        case .tooLong: "That was too much for the on-device model. Ask something narrower, or switch to Hybrid in Settings > Voice"
        case .refused: "The on-device model wouldn't answer that. Try asking another way"
        case .noSheetRead: "I didn't check your sheets for that, so I won't guess. Ask about bookings, payments or deliveries, or switch to Hybrid in Settings > Voice"
        case .failed(let detail): "The on-device model couldn't answer (\(detail.prefix(200))). Try again or switch to Hybrid"
        }
    }
}

/// Text the on-device model reads. Its context window is small, so long tool results are refused rather than cut
/// (a cut result could drop rows and mislead), and earlier turns are capped
public enum JarvisPrompt {
    public static let maxResultCharacters = 6_000
    public static let maxToolRuns = 10
    /// Sent when the first reply used no tool: an answer not read from the sheets is never shown to the owner
    static let useTools = "You answered without calling a tool, so that answer was not shown. Call the tool that fits the question now, then answer only from its result."

    public static func question(_ question: String, turns: [AskTurn]) -> String {
        let context = turns.suffix(6).map { "\($0.role == .user ? "Owner" : "Clicksy"): \($0.text.prefix(400))" }
        guard !context.isEmpty else { return question }
        return "Earlier in this conversation:\n\(context.joined(separator: "\n"))\n\nOwner's question: \(question)"
    }

    /// The Worker's fenced rupee view, never the paise result
    public static func modelText(for reply: ToolResponse) -> String {
        guard let fenced = reply.modelResult else {
            return "Error: Clicksy's service sent no result for the model. Tell the owner to try again."
        }
        guard fenced.count <= maxResultCharacters else {
            return "Error: this result is too long to read on this Mac. Tell the owner to ask something narrower or use Hybrid mode."
        }
        let warnings = reply.warnings.isEmpty ? "" : "\nWarnings: \(reply.warnings.joined(separator: "; "))"
        return fenced + warnings
    }

    public static func modelText(for error: Error) -> String {
        "Error: the tool failed: \(String(describing: error).prefix(300)). Tell the owner briefly; do not guess the answer."
    }

    static let maxQuestionLength = 200

    /// The word the on-device model answers with when none of its tools fits (studio-core `JARVIS_RULES`)
    static let handoffWord = "HANDOFF"

    /// A question the on-device model cannot route to a named tool goes to Gemini, which has the general sheet tools
    /// (owner decision 2026-12-16)
    /// Only the bare word counts, so a reply that merely mentions it is not sent to Gemini
    public static func isHandoff(_ text: String) -> Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)).uppercased() == handoffWord
    }

    /// A reply with no tool call, even after `useTools`, is shown only when it is a short question back to the owner
    /// ("Which Priya do you mean?"). It must end with "?" and hold no digits or ₹, so an invented answer cannot pass for a question
    public static func isOwnerQuestion(_ text: String) -> Bool {
        let question = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return !question.isEmpty && question.count <= maxQuestionLength && question.hasSuffix("?")
            && !question.contains { $0.isNumber || $0 == "₹" }
    }

    /// Tool names reach a URL path, so only plain letters are called
    public static func isSafeToolName(_ name: String) -> Bool {
        !name.isEmpty && name.count <= 64 && name.allSatisfy { $0.isASCII && $0.isLetter }
    }
}

/// Where Full Jarvis gets its rules and runs its tools: the local studio copy when this Mac has one (no internet trip),
/// otherwise the Tools service as before M10
public struct JarvisBackend: Sendable {
    let session: @Sendable () async throws -> JarvisSession
    let run: @Sendable (_ tool: String, _ input: [String: JSONValue], _ nonce: String) async throws -> ToolResponse
    public let isLocal: Bool

    public static func service(_ tools: ToolsClient) -> JarvisBackend {
        JarvisBackend(session: { try await tools.jarvisSession() }, run: { try await tools.runTool($0, input: $1, liveNonce: $2) }, isLocal: false)
    }

    public static func local(_ local: LocalStudio) -> JarvisBackend {
        JarvisBackend(session: { try await local.jarvisSession() }, run: { try await local.run($0, input: $1, nonce: $2) }, isLocal: true)
    }

    /// The local copy whenever one is saved, however old: its age is shown with the answer
    public static func choose(tools: ToolsClient, local: LocalStudio?) async -> JarvisBackend {
        if let local, (try? await local.current()) != nil { return .local(local) }
        return .service(tools)
    }
}

/// Runs the model's tool calls through the backend and keeps each result as a card for the answer
public actor JarvisToolRunner {
    private let backend: JarvisBackend
    private let nonce: String
    private let allowed: Set<String>
    private(set) var cards: [AnswerCard] = []
    private(set) var syncedAt: Date?
    /// A failure the owner must act on (offline, mapping changed) surfaces as the error when nothing was answered
    private(set) var blockingError: ToolsError?
    /// Tool calls made, failed ones included; zero means the model answered from nothing
    private(set) var runs = 0
    /// Single pass (M10): the first card that answers the question ends the conversation, so the reply is written from
    /// it without a second model turn
    private let stopsAtFirstAnswer: Bool
    private(set) var answer: AnswerCard?

    public init(backend: JarvisBackend, nonce: String, allowed: Set<String>, stopsAtFirstAnswer: Bool = false) {
        self.backend = backend
        self.nonce = nonce
        self.allowed = allowed
        self.stopsAtFirstAnswer = stopsAtFirstAnswer
    }

    /// "No match" is not an answer, and neither is a client lookup (a name and phone), which the model often calls first
    /// for questions about that client's album, quote or shoot: the model sees the result and may call another tool
    public static func answersTheQuestion(_ card: AnswerCard) -> Bool {
        card.result["kind"]?.string != "not_found" && card.tool != "searchClient"
    }

    public func run(_ name: String, input: [String: JSONValue]) async -> String {
        guard JarvisPrompt.isSafeToolName(name), allowed.contains(name) else { return "Error: no such tool. Use only the declared tools." }
        guard runs < JarvisPrompt.maxToolRuns else { return "Error: tool limit reached. Answer with what you have, or ask the owner to narrow the question." }
        runs += 1
        do {
            let reply = try await backend.run(name, input, nonce)
            cards.append(reply.card)
            syncedAt = reply.syncedAt
            if stopsAtFirstAnswer, answer == nil, Self.answersTheQuestion(reply.card) { answer = reply.card }
            return JarvisPrompt.modelText(for: reply)
        } catch {
            if let error = error as? ToolsError, error == .offline || error == .notConnected || error.needsMappingReview {
                blockingError = blockingError ?? error
            }
            return JarvisPrompt.modelText(for: error)
        }
    }
}

#if canImport(FoundationModels)
/// Turns the Worker's flat JSON Schemas (strings, integers, enums) into Foundation Models schemas
@available(macOS 26, *)
public enum JarvisSchema {
    public static func parameters(for spec: JarvisToolSpec) throws -> GenerationSchema {
        try GenerationSchema(root: DynamicGenerationSchema(name: "\(spec.name)Input", properties: properties(for: spec)), dependencies: [])
    }

    private static func properties(for spec: JarvisToolSpec) -> [DynamicGenerationSchema.Property] {
        let required = Set(spec.parameters["required"]?.array?.compactMap(\.string) ?? [])
        guard case .object(let fields)? = spec.parameters["properties"] else { return [] }
        return fields.keys.sorted().map { key in
            DynamicGenerationSchema.Property(name: key, description: hint(for: fields[key]!), schema: schema(for: fields[key]!, name: "\(spec.name)_\(key)"),
                                             isOptional: !required.contains(key))
        }
    }

    static func schema(for property: JSONValue, name: String) -> DynamicGenerationSchema {
        if let choices = property["enum"]?.array?.compactMap(\.string), !choices.isEmpty {
            return DynamicGenerationSchema(name: name, anyOf: choices)
        }
        switch property["type"]?.string {
        case "integer":
            if let minimum = property["minimum"]?.paise, let maximum = property["maximum"]?.paise, minimum <= maximum {
                return DynamicGenerationSchema(type: Int.self, guides: [.range(minimum...maximum)])
            }
            return DynamicGenerationSchema(type: Int.self)
        case "boolean": return DynamicGenerationSchema(type: Bool.self)
        default: return DynamicGenerationSchema(type: String.self)
        }
    }

    static func hint(for property: JSONValue) -> String? {
        if property["format"]?.string == "date" { return "A date written YYYY-MM-DD" }
        if property["pattern"]?.string == #"^\d{4}-(0[1-9]|1[0-2])$"# { return "A month written YYYY-MM; leave out for this month" }
        return nil
    }

    /// The model's arguments as the JSON object `/v1/tools/:name` takes. An optional argument the model left as null is
    /// dropped, since the Worker's strict schemas take a missing field (and its default) but refuse null
    public static func input(from content: GeneratedContent) -> [String: JSONValue] {
        guard case .object(let fields)? = json(from: content) else { return [:] }
        return fields.filter { !$0.value.isNull }
    }

    static func json(from content: GeneratedContent) -> JSONValue? {
        try? JSONDecoder().decode(JSONValue.self, from: Data(content.jsonString.utf8))
    }
}

@available(macOS 26, *)
struct ClicksyLocalTool: Tool {
    let name: String
    let description: String
    let parameters: GenerationSchema
    let runner: JarvisToolRunner

    func call(arguments: GeneratedContent) async throws -> String {
        let text = await runner.run(name, input: JarvisSchema.input(from: arguments))
        if await runner.answer != nil { throw JarvisAnswered() }
        return text
    }
}

/// Thrown from a tool call to end the model's turn once a card answers the question (single pass)
struct JarvisAnswered: Error {}

/// Everything a Full Jarvis question needs before the owner has finished asking: the rules, the backend and a warmed-up
/// model session with its tools. Made when the talk panel opens, used by one question
@available(macOS 26, *)
public struct JarvisPreparation: Sendable {
    let backend: JarvisBackend
    let session: JarvisSession
    let runner: JarvisToolRunner
    let model: LanguageModelSession
    let preparedAt: Date

    /// "Today" is in the rules, so a preparation left over from another day, or idle too long, is made again
    func isUsable(at now: Date) -> Bool {
        now.timeIntervalSince(preparedAt) < 10 * 60 && Calendar.current.isDate(now, inSameDayAs: preparedAt)
    }
}

/// Full Jarvis: the on-device model answers using Clicksy's tools. Every figure in the reply comes from a tool result,
/// and the cards carry the paise results exactly as studio-core computed them
@available(macOS 26, *)
public struct JarvisAssistant: Sendable {
    let tools: ToolsClient
    let local: LocalStudio?

    public init(tools: ToolsClient, local: LocalStudio?) {
        self.tools = tools
        self.local = local
    }

    /// Reads the rules (from the local copy when there is one) and warms up the model, so the first question skips both
    public func prepare() async throws -> JarvisPreparation {
        let readiness = JarvisReadiness.current()
        guard readiness.isReady else { throw JarvisError.notReady(readiness) }
        let backend = await JarvisBackend.choose(tools: tools, local: local)
        let session = try await backend.session()
        let runner = JarvisToolRunner(backend: backend, nonce: session.nonce, allowed: Set(session.tools.map(\.name)), stopsAtFirstAnswer: true)
        let modelTools: [any Tool]
        do {
            modelTools = try session.tools.filter { JarvisPrompt.isSafeToolName($0.name) }.map { spec in
                ClicksyLocalTool(name: spec.name, description: spec.description, parameters: try JarvisSchema.parameters(for: spec), runner: runner)
            }
        } catch {
            throw JarvisError.failed("tool list not accepted: \(error)")
        }
        let model = LanguageModelSession(tools: modelTools, instructions: session.instructions)
        model.prewarm()
        return JarvisPreparation(backend: backend, session: session, runner: runner, model: model, preparedAt: Date())
    }

    /// Single pass (M10): the model's first tool call that answers the question ends its turn, and the reply is written
    /// from that card by `AnswerSentence`. Only "no match" results, or questions needing more, go on to a second turn
    public func answer(question: String, turns: [AskTurn], prepared: JarvisPreparation? = nil) async throws -> AskResponse {
        let started = Date()
        let ready = if let prepared, prepared.isUsable(at: started) { prepared } else { try await prepare() }
        if JarvisRoute.needsGeneralTools(question, generalWords: ready.session.generalWords) {
            timingLog.info("jarvis sent a question about the owner's own columns to Gemini")
            return try await tools.ask(question: question, turns: turns)
        }
        let runner = ready.runner
        var text: String
        do {
            text = try await ready.model.respond(to: JarvisPrompt.question(question, turns: turns), options: GenerationOptions(temperature: 0)).content
            if await runner.runs == 0, !JarvisPrompt.isHandoff(text) {
                // The on-device model sometimes answers a studio question without calling a tool, which is a guess, and
                // it asks needless questions too; it is asked once more to use a tool
                text = try await ready.model.respond(to: JarvisPrompt.useTools, options: GenerationOptions(temperature: 0)).content
            }
        } catch let error as LanguageModelSession.ToolCallError where error.underlyingError is JarvisAnswered {
            guard let card = await runner.answer else { throw JarvisError.failed("answered without a card") }
            timingLog.info("jarvis answered in one pass in \(Int(Date().timeIntervalSince(started) * 1000)) ms, local copy \(ready.backend.isLocal)")
            return AskResponse(answer: AnswerSentence.make(for: card), cards: [card], sources: card.source, syncedAt: await runner.syncedAt ?? Date())
        } catch let error as LanguageModelSession.GenerationError {
            throw Self.translate(error)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            // Anything else from the model (a tool call error, for example) is the on-device model failing, not the service
            throw JarvisError.failed(String(describing: error))
        }
        timingLog.info("jarvis answered in two turns in \(Int(Date().timeIntervalSince(started) * 1000)) ms, local copy \(ready.backend.isLocal)")
        let cards = await runner.cards
        if cards.isEmpty, let blocking = await runner.blockingError { throw blocking }
        guard await runner.runs > 0 else {
            // The model said no named tool fits: Gemini answers it with the general sheet tools (owner decision 2026-12-16).
            // Any other reply with no tool is a short question back to the owner, or a guess that is never shown
            if JarvisPrompt.isHandoff(text) {
                timingLog.info("jarvis handed the question to Gemini after \(Int(Date().timeIntervalSince(started) * 1000)) ms")
                return try await tools.ask(question: question, turns: turns)
            }
            guard JarvisPrompt.isOwnerQuestion(text) else { throw JarvisError.noSheetRead }
            return AskResponse(answer: text.trimmingCharacters(in: .whitespacesAndNewlines), cards: [], sources: [], syncedAt: Date())
        }
        let answer = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !answer.isEmpty else { throw JarvisError.failed("empty reply") }
        var sources: [SheetSource] = []
        for source in cards.flatMap(\.source) where !sources.contains(source) { sources.append(source) }
        return AskResponse(answer: answer, cards: cards, sources: sources, syncedAt: await runner.syncedAt ?? Date())
    }

    static func translate(_ error: LanguageModelSession.GenerationError) -> JarvisError {
        switch error {
        case .exceededContextWindowSize: .tooLong
        case .guardrailViolation, .refusal: .refused
        case .assetsUnavailable: .notReady(JarvisReadiness.current())
        default: .failed(String(describing: error))
        }
    }
}
#endif
