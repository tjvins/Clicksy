import Foundation

/// The talk panel transcript. The Worker keeps no conversation, so recent turns travel with each question
public struct Conversation: Codable, Sendable, Equatable {
    public struct Entry: Codable, Sendable, Equatable, Identifiable {
        public enum Role: String, Codable, Sendable { case user, assistant }
        public var id = UUID()
        public let role: Role
        public let text: String
        public var cards: [AnswerCard] = []
        public var syncedAt: Date?
        /// When the turn was added; entries cached before M8 have none and count as old for retention
        public var at: Date?

        public init(role: Role, text: String, cards: [AnswerCard] = [], syncedAt: Date? = nil, at: Date = Date()) {
            self.role = role
            self.text = text
            self.cards = cards
            self.syncedAt = syncedAt
            self.at = at
        }
    }

    /// `/v1/ask` accepts at most 10 turns of at most 4,000 characters each
    static let maxTurns = 10
    static let maxTurnLength = 4000
    /// The transcript kept on screen and in the cache
    static let maxEntries = 40

    public private(set) var entries: [Entry] = []

    public init() {}

    public mutating func append(_ entry: Entry) {
        entries.append(entry)
        if entries.count > Self.maxEntries { entries.removeFirst(entries.count - Self.maxEntries) }
    }

    public mutating func clear() { entries = [] }

    /// Drops turns older than the owner's retention choice
    public mutating func prune(keeping retention: HistoryRetention, now: Date = Date()) {
        guard let maxAge = retention.maxAge else { return }
        entries.removeAll { entry in entry.at.map { now.timeIntervalSince($0) > maxAge } ?? true }
    }

    /// Removes a question that got no answer, so asking it again does not show it twice
    public mutating func dropUnanswered(_ question: String) {
        if let last = entries.last, last.role == .user, last.text == question { entries.removeLast() }
    }

    public var turns: [AskTurn] {
        entries.suffix(Self.maxTurns).map {
            AskTurn(role: $0.role == .user ? .user : .assistant, text: String($0.text.prefix(Self.maxTurnLength)))
        }
    }

    public var lastAnswer: Entry? { entries.last { $0.role == .assistant } }
}
