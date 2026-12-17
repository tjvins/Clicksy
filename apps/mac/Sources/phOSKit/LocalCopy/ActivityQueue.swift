import Foundation

/// One activity row for a tool call answered from the local copy; sent to `POST /v1/activity` once online
public struct ActivityRow: Codable, Sendable, Equatable {
    public let time: String
    public let tool: String
    public let result: String
    public let correlationId: String

    public init(time: Date, tool: String, result: String, correlationId: String) {
        self.time = StudioEngine.iso(time)
        self.tool = tool
        self.result = result
        self.correlationId = correlationId
    }
}

/// Activity rows waiting for the internet, encrypted on disk and sent oldest first, so the Activity sheet lists every
/// local answer in order (hard rule: every tool call appends a row)
public actor ActivityQueue {
    /// The service takes at most this many rows a call
    public static let batchSize = 100

    private let store: EncryptedCache<[ActivityRow]>
    private var isFlushing = false

    public init(store: EncryptedCache<[ActivityRow]>) {
        self.store = store
    }

    public func append(_ row: ActivityRow) throws {
        try store.save((try store.load() ?? []) + [row])
    }

    public func pending() throws -> [ActivityRow] { try store.load() ?? [] }

    /// Sends batches in order and drops each one only after the service has appended it. A failure stops the flush,
    /// leaving that batch and everything after it for the next try
    public func flush(_ send: @Sendable ([ActivityRow]) async throws -> Void) async throws {
        guard !isFlushing else { return }
        isFlushing = true
        defer { isFlushing = false }
        while true {
            let rows = try store.load() ?? []
            guard !rows.isEmpty else { return }
            let batch = Array(rows.prefix(Self.batchSize))
            try await send(batch)
            // Rows appended while the batch was in flight are kept: only the sent prefix is dropped
            let now = try store.load() ?? []
            let remaining = Array(now.dropFirst(batch.count))
            if remaining.isEmpty { try store.wipe() } else { try store.save(remaining) }
        }
    }

    public func wipe() throws { try store.wipe() }
}
