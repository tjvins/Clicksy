import CryptoKit
import Foundation
import JavaScriptCore

public enum StudioEngineError: Error, Equatable, CustomStringConvertible {
    /// The bundle is missing from the app or failed to start: a broken build, not the owner's data
    case unavailable(String)
    /// studio-core refused the request; `code` matches the Worker's error codes
    case refused(code: String, message: String)

    public var description: String {
        switch self {
        case .unavailable(let detail): "Clicksy's studio engine could not start (\(detail.prefix(200))). Reinstall Clicksy"
        case .refused(_, let message): message
        }
    }

    public var code: String {
        switch self {
        case .unavailable: "ENGINE_UNAVAILABLE"
        case .refused(let code, _): code
        }
    }
}

/// What a tool gives back on this Mac: the Worker's response fields, and the fenced rupee view for the on-device model
public struct LocalToolAnswer: Decodable, Sendable, Equatable {
    public let tool: String
    public let result: JSONValue
    public let source: [SheetSource]
    public let warnings: [String]
    public let modelResult: String
}

/// One batched read per spreadsheet, as studio-core plans it from the mapping file
public struct CopyPlan: Decodable, Sendable, Equatable {
    public struct Read: Decodable, Sendable, Equatable {
        public let spreadsheetId: String
        public let tabs: [String]
        public let ranges: [String]
        /// Other tabs (M12): a failed read leaves them out of the copy, where studio-core reports them as unreadable
        public let isOptional: Bool
    }

    public let timezone: String
    public let reads: [Read]
}

/// Every bundle call answers `{ ok, value }` or `{ ok: false, code, message }`
private struct EngineReply<Value: Decodable>: Decodable {
    let ok: Bool
    let value: Value?
    let code: String?
    let message: String?
}

/// Runs the studio-core bundle (packages/studio-core/mac) in JavaScriptCore, so every figure on this Mac comes from the
/// same code the Worker runs. Calls are serialised by the actor; JSON text crosses the boundary in both directions
public actor StudioEngine {
    private let context: JSContext
    private let core: JSValue
    private var loadedCopy: Date?

    public init(script: String) throws {
        guard let context = JSContext() else { throw StudioEngineError.unavailable("no JavaScript context") }
        // studio-core hashes header rows with SHA-256; JavaScriptCore has no Web Crypto, so CryptoKit supplies it
        let sha256: @convention(block) (JSValue) -> String = { value in
            let bytes = (value.toArray() as? [NSNumber] ?? []).map(\.uint8Value)
            return SHA256.hash(data: Data(bytes)).map { String(format: "%02x", $0) }.joined()
        }
        context.setObject(sha256, forKeyedSubscript: "__clicksySha256Hex" as NSString)
        context.evaluateScript(script)
        if let exception = context.exception { throw StudioEngineError.unavailable("bundle: \(exception)") }
        guard let core = context.objectForKeyedSubscript("ClicksyCore"), core.isObject else {
            throw StudioEngineError.unavailable("ClicksyCore is missing from the bundle")
        }
        self.context = context
        self.core = core
    }

    /// The bundle shipped inside Clicksy.app (signed with it, so it cannot be swapped)
    public static func bundled(in bundle: Bundle = .main) throws -> StudioEngine {
        guard let url = bundle.url(forResource: "studio-core", withExtension: "js") else {
            throw StudioEngineError.unavailable("studio-core.js is not in the app")
        }
        return try StudioEngine(script: String(contentsOf: url, encoding: .utf8))
    }

    /// Checks the mapping file and says which ranges of which spreadsheets to read
    public func readPlan(mapping: String) throws -> CopyPlan {
        try decode(try call("readPlan", mapping))
    }

    /// Hands the copy to studio-core once per version; later questions reuse it in memory
    public func load(_ copy: StudioCopy) throws {
        guard loadedCopy != copy.updatedAt else { return }
        let _: JSONValue = try decode(try call("loadCopy", copy.engineInput()))
        loadedCopy = copy.updatedAt
    }

    /// One tool over the loaded copy. `now` decides "today" in the studio's time zone
    public func run(_ tool: String, input: [String: JSONValue], now: Date, nonce: String) throws -> LocalToolAnswer {
        let request = try String(decoding: JSONEncoder().encode(RunRequest(name: tool, input: input, now: Self.iso(now), nonce: nonce)), as: UTF8.self)
        return try decode(try settle(try call("runTool", request)))
    }

    public func jarvisSession(now: Date, nonce: String) throws -> JarvisSession {
        let request = try String(decoding: JSONEncoder().encode(["now": Self.iso(now), "nonce": nonce]), as: UTF8.self)
        return try decode(try settle(try call("jarvisSession", request)))
    }

    private struct RunRequest: Encodable {
        let name: String
        let input: [String: JSONValue]
        let now: String
        let nonce: String
    }

    private func call(_ method: String, _ argument: String) throws -> JSValue {
        context.exception = nil
        let value = core.invokeMethod(method, withArguments: [argument])
        if let exception = context.exception { throw StudioEngineError.unavailable("\(method): \(exception)") }
        guard let value else { throw StudioEngineError.unavailable("\(method) returned nothing") }
        return value
    }

    /// JavaScriptCore runs a promise's callbacks when the call that queued them returns, so a promise that is already
    /// settled hands its value over before `invokeMethod` comes back
    private func settle(_ promise: JSValue) throws -> JSValue {
        var settled: JSValue?
        var failure: String?
        let fulfil: @convention(block) (JSValue) -> Void = { settled = $0 }
        let reject: @convention(block) (JSValue) -> Void = { failure = $0.toString() }
        promise.invokeMethod("then", withArguments: [JSValue(object: fulfil, in: context) as Any, JSValue(object: reject, in: context) as Any])
        if let failure { throw StudioEngineError.unavailable("runTool: \(failure)") }
        guard let settled else { throw StudioEngineError.unavailable("runTool did not finish") }
        return settled
    }

    private func decode<Value: Decodable>(_ reply: JSValue) throws -> Value {
        guard let text = reply.toString(), let parsed = try? JSONDecoder().decode(EngineReply<Value>.self, from: Data(text.utf8)) else {
            throw StudioEngineError.unavailable("unreadable reply")
        }
        guard parsed.ok, let value = parsed.value else {
            throw StudioEngineError.refused(code: parsed.code ?? "INTERNAL", message: parsed.message ?? "studio-core refused the request")
        }
        return value
    }

    static func iso(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }
}
