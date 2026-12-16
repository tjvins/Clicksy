import Foundation
import os

/// Times each step of an answer with its correlation id, so slow steps show in Console (M10 measurement)
public let timingLog = Logger(subsystem: "com.clicksy.mac", category: "timing")

/// The local studio copy and the engine that answers from it. Full Jarvis runs its tools here instead of over the
/// internet; every call still queues an activity row
public actor LocalStudio {
    /// The mapping file in the owner's Drive app data folder, written by the mapping review
    public static let mappingFile = "clicksy-mapping.json"

    private let makeEngine: @Sendable () throws -> StudioEngine
    private let store: EncryptedCache<StudioCopy>
    private let queue: ActivityQueue
    private let reader: GoogleSheetsReader
    private let drive: DriveAppData
    private let now: @Sendable () -> Date
    private var madeEngine: StudioEngine?
    private var copy: StudioCopy?
    private var hasReadStore = false
    private var refreshing: Task<StudioCopy, Error>?
    /// Bumped by every wipe, so a refresh that was reading Google when the owner removed the copy never saves it back
    private var wipeCount = 0

    public init(makeEngine: @escaping @Sendable () throws -> StudioEngine, store: EncryptedCache<StudioCopy>, queue: ActivityQueue,
                reader: GoogleSheetsReader, drive: DriveAppData, now: @escaping @Sendable () -> Date = Date.init) {
        self.makeEngine = makeEngine
        self.store = store
        self.queue = queue
        self.reader = reader
        self.drive = drive
        self.now = now
    }

    /// The copy on disk, read once; nil when there is none
    public func current() throws -> StudioCopy? {
        if !hasReadStore {
            hasReadStore = true
            copy = try store.load()
        }
        return copy
    }

    /// Reads the mapped tabs from Google and saves the copy. Unless `force` (the owner pressed Reload), a spreadsheet
    /// whose Drive change time and mapped tabs are unchanged is kept without re-reading it
    @discardableResult
    public func refresh(force: Bool) async throws -> StudioCopy {
        if let running = refreshing {
            let result = try await running.value
            if !force { return result }
        }
        let previous = try? current()
        let startedAfterWipe = wipeCount
        let task = Task { try await self.readFromGoogle(previous: force ? nil : previous) }
        refreshing = task
        // Only this call's own task is cleared; a forced refresh may have replaced it meanwhile
        defer { if refreshing == task { refreshing = nil } }
        let fresh = try await task.value
        guard wipeCount == startedAfterWipe else { throw CancellationError() }
        try store.save(fresh)
        copy = fresh
        try await engine().load(fresh)
        return fresh
    }

    private func readFromGoogle(previous: StudioCopy?) async throws -> StudioCopy {
        guard let mappingData = try await drive.read(Self.mappingFile) else {
            throw ToolsError.service(status: 409, code: "MAPPING_MISSING", message: "Finish setup: confirm which sheets Clicksy reads", correlationId: nil)
        }
        let mapping = String(decoding: mappingData, as: UTF8.self)
        let plan = try await engine().readPlan(mapping: mapping)
        let reader = reader
        let spreadsheets = try await withThrowingTaskGroup(of: (Int, [StudioCopy.Spreadsheet]).self) { group in
            for (index, read) in plan.reads.enumerated() {
                let kept = previous?.spreadsheets.first { $0.spreadsheetId == read.spreadsheetId && $0.tabs == read.tabs }
                group.addTask {
                    do {
                        let version = try await reader.modifiedTime(of: read.spreadsheetId)
                        if let kept, let version, kept.modifiedTime == version { return (index, [kept]) }
                        let values = try await reader.batchGet(read.spreadsheetId, ranges: read.ranges)
                        return (index, [StudioCopy.Spreadsheet(spreadsheetId: read.spreadsheetId, tabs: read.tabs, modifiedTime: version, batchGet: values)])
                    } catch let error where read.isOptional && Self.isRecoverable(error) {
                        return (index, try await Self.readEachTab(read, reader: reader))
                    }
                }
            }
            return try await group.reduce(into: [:]) { $0[$1.0] = $1.1 }.sorted { $0.key < $1.key }.flatMap(\.value)
        }
        return StudioCopy(mapping: mapping, spreadsheets: spreadsheets, updatedAt: now())
    }

    /// Google refuses a whole batch over one renamed tab, so other tabs are retried one by one and only the tabs that
    /// still fail are left out; studio-core names those as unreadable. With no change time they are re-read next refresh
    private static func readEachTab(_ read: CopyPlan.Read, reader: GoogleSheetsReader) async throws -> [StudioCopy.Spreadsheet] {
        guard read.tabs.count > 1 else { return [] }
        var singles: [StudioCopy.Spreadsheet] = []
        for (tab, range) in zip(read.tabs, read.ranges) {
            do {
                let values = try await reader.batchGet(read.spreadsheetId, ranges: [range])
                singles.append(StudioCopy.Spreadsheet(spreadsheetId: read.spreadsheetId, tabs: [tab], modifiedTime: nil, batchGet: values))
            } catch let error where isRecoverable(error) {
                continue
            }
        }
        return singles
    }

    /// A lost sign-in or a cancelled refresh still fails the copy; anything else on an other tab only leaves that tab out
    private static func isRecoverable(_ error: Error) -> Bool {
        !(error is CancellationError) && (error as? ToolsError) != .notConnected
    }

    /// One tool from the copy, shaped as `/v1/tools` answers with a Live nonce. Every call queues its activity row,
    /// refusals included, as the Worker logs them
    public func run(_ tool: String, input: [String: JSONValue], nonce: String) async throws -> ToolResponse {
        let correlationId = UUID().uuidString.lowercased()
        let started = Date()
        guard let copy = try current() else {
            throw StudioEngineError.refused(code: "NO_COPY", message: "There is no studio copy on this Mac yet")
        }
        do {
            let engine = try engine()
            try await engine.load(copy)
            let answer = try await engine.run(tool, input: input, now: now(), nonce: nonce)
            // No answer is given without its activity row: a row that cannot be queued fails the call
            try await queue.append(ActivityRow(time: now(), tool: answer.tool, result: Self.outcome(of: answer.result), correlationId: correlationId))
            timingLog.info("local tool \(tool, privacy: .public) \(correlationId, privacy: .public) ran in \(Int(Date().timeIntervalSince(started) * 1000)) ms")
            return ToolResponse(tool: answer.tool, result: answer.result, source: answer.source, syncedAt: copy.updatedAt,
                                warnings: answer.warnings, modelResult: answer.modelResult)
        } catch let error as StudioEngineError {
            // Only a name studio-core recognised is written; anything else is logged as unknown, as the Worker does,
            // so a row never holds model text and the service never refuses the batch
            let name = if case .refused(let code, _) = error, code != "TOOL_NOT_FOUND" { tool } else { "(unknown tool)" }
            try await queue.append(ActivityRow(time: now(), tool: name, result: error.code, correlationId: correlationId))
            throw error
        }
    }

    /// Full Jarvis's rules and tool list for a new question, made here so no internet trip is needed
    public func jarvisSession() async throws -> JarvisSession {
        guard let copy = try current() else {
            throw StudioEngineError.refused(code: "NO_COPY", message: "There is no studio copy on this Mac yet")
        }
        let engine = try engine()
        try await engine.load(copy)
        return try await engine.jarvisSession(now: now(), nonce: UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased())
    }

    /// Sends queued activity rows in order through the given call (`POST /v1/activity`)
    public func flushActivity(_ send: @Sendable ([ActivityRow]) async throws -> Void) async throws {
        try await queue.flush(send)
    }

    /// Deletes the copy and its key, and the activity queue (the switch turned off, Disconnect, Remove all data)
    public func wipe() async throws {
        refreshing?.cancel()
        wipeCount += 1
        copy = nil
        hasReadStore = true
        try store.wipe()
        try await queue.wipe()
    }

    private func engine() throws -> StudioEngine {
        if let madeEngine { return madeEngine }
        let made = try makeEngine()
        madeEngine = made
        return made
    }

    /// The Activity sheet's Result column: the result kind, as the Worker writes it
    static func outcome(of result: JSONValue) -> String {
        guard let kind = result["kind"]?.string, kind.range(of: #"^[A-Za-z_]{1,40}$"#, options: .regularExpression) != nil else { return "ok" }
        return kind
    }
}
