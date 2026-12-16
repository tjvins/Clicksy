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

    /// Tool names reach a URL path, so only plain letters are called
    public static func isSafeToolName(_ name: String) -> Bool {
        !name.isEmpty && name.count <= 64 && name.allSatisfy { $0.isASCII && $0.isLetter }
    }
}

/// Runs the model's tool calls through `/v1/tools/:name` and keeps each result as a card for the answer
public actor JarvisToolRunner {
    private let tools: ToolsClient
    private let nonce: String
    private let allowed: Set<String>
    private(set) var cards: [AnswerCard] = []
    private(set) var syncedAt: Date?
    /// A failure the owner must act on (offline, mapping changed) surfaces as the error when nothing was answered
    private(set) var blockingError: ToolsError?
    /// Tool calls made, failed ones included; zero means the model answered from nothing
    private(set) var runs = 0

    public init(tools: ToolsClient, nonce: String, allowed: Set<String>) {
        self.tools = tools
        self.nonce = nonce
        self.allowed = allowed
    }

    public func run(_ name: String, input: [String: JSONValue]) async -> String {
        guard JarvisPrompt.isSafeToolName(name), allowed.contains(name) else { return "Error: no such tool. Use only the declared tools." }
        guard runs < JarvisPrompt.maxToolRuns else { return "Error: tool limit reached. Answer with what you have, or ask the owner to narrow the question." }
        runs += 1
        do {
            let reply = try await tools.runTool(name, input: input, liveNonce: nonce)
            cards.append(reply.card)
            syncedAt = reply.syncedAt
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
        let required = Set(spec.parameters["required"]?.array?.compactMap(\.string) ?? [])
        guard case .object(let fields)? = spec.parameters["properties"] else {
            return try GenerationSchema(root: DynamicGenerationSchema(name: "\(spec.name)Input", properties: []), dependencies: [])
        }
        let properties = fields.keys.sorted().map { key in
            DynamicGenerationSchema.Property(name: key, description: hint(for: fields[key]!), schema: schema(for: fields[key]!, name: "\(spec.name)_\(key)"),
                                             isOptional: !required.contains(key))
        }
        return try GenerationSchema(root: DynamicGenerationSchema(name: "\(spec.name)Input", properties: properties), dependencies: [])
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
        guard case .object(let fields)? = try? JSONDecoder().decode(JSONValue.self, from: Data(content.jsonString.utf8)) else { return [:] }
        return fields.filter { !$0.value.isNull }
    }
}

@available(macOS 26, *)
struct ClicksyLocalTool: Tool {
    let name: String
    let description: String
    let parameters: GenerationSchema
    let runner: JarvisToolRunner

    func call(arguments: GeneratedContent) async throws -> String {
        await runner.run(name, input: JarvisSchema.input(from: arguments))
    }
}

/// Full Jarvis: the on-device model answers using Clicksy's tools. It writes the reply text only; every figure in it
/// comes from a tool result, and the cards carry the paise results exactly as the Worker sent them
@available(macOS 26, *)
public struct JarvisAssistant: Sendable {
    let tools: ToolsClient

    public init(tools: ToolsClient) {
        self.tools = tools
    }

    public func answer(question: String, turns: [AskTurn]) async throws -> AskResponse {
        let readiness = JarvisReadiness.current()
        guard readiness.isReady else { throw JarvisError.notReady(readiness) }
        let session = try await tools.jarvisSession()
        let runner = JarvisToolRunner(tools: tools, nonce: session.nonce, allowed: Set(session.tools.map(\.name)))
        let modelTools: [any Tool]
        do {
            modelTools = try session.tools.filter { JarvisPrompt.isSafeToolName($0.name) }.map { spec in
                ClicksyLocalTool(name: spec.name, description: spec.description, parameters: try JarvisSchema.parameters(for: spec), runner: runner)
            }
        } catch {
            throw JarvisError.failed("tool list not accepted: \(error)")
        }
        let model = LanguageModelSession(tools: modelTools, instructions: session.instructions)
        var text: String
        do {
            text = try await model.respond(to: JarvisPrompt.question(question, turns: turns), options: GenerationOptions(temperature: 0)).content
            // The on-device model sometimes answers a studio question without calling a tool, which is a guess; ask once more
            if await runner.runs == 0 {
                text = try await model.respond(to: JarvisPrompt.useTools, options: GenerationOptions(temperature: 0)).content
            }
        } catch let error as LanguageModelSession.GenerationError {
            throw Self.translate(error)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            // Anything else from the model (a tool call error, for example) is the on-device model failing, not the service
            throw JarvisError.failed(String(describing: error))
        }
        let cards = await runner.cards
        if cards.isEmpty, let blocking = await runner.blockingError { throw blocking }
        guard await runner.runs > 0 else { throw JarvisError.noSheetRead }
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
