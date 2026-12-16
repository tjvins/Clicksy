import ClicksyKit
import Foundation
import Observation

/// The talk panel's conversation. Answers come only from `/v1/ask`; the panel never derives a figure itself
@MainActor
@Observable
final class TalkModel {
    enum Status: Equatable {
        case idle
        case listening
        case thinking
        case speaking
        case failed(ErrorCopy, retry: String?)
    }

    private(set) var conversation = Conversation()
    private(set) var briefing: ToolResponse?
    var status: Status = .idle
    var isOffline = false
    var cacheNotice: String?

    private let app: AppModel
    private let cache: EncryptedCache?

    /// Called with each answer's text, so voice modes can speak it (M4)
    var onAnswer: ((String) -> Void)?

    init(app: AppModel, cache: EncryptedCache? = try? EncryptedCache(file: EncryptedCache.defaultFile(), keychain: KeychainStore(service: "com.clicksy.mac"))) {
        self.app = app
        self.cache = cache
        loadCache()
    }

    var isBusy: Bool { status == .thinking }

    func ask(_ rawQuestion: String) async {
        let question = rawQuestion.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty, !isBusy, let tools = app.tools else { return }
        let turns = conversation.turns
        conversation.append(.init(role: .user, text: String(question.prefix(1000))))
        status = .thinking
        do {
            let reply = try await tools.ask(question: String(question.prefix(1000)), turns: turns)
            conversation.append(.init(role: .assistant, text: reply.answer, cards: reply.cards, syncedAt: reply.syncedAt))
            reply.cards.forEach { app.noteResult($0.result) }
            app.firstQuestionAsked = true
            app.lastSync = reply.syncedAt
            isOffline = false
            status = .idle
            saveCache()
            onAnswer?(reply.answer)
        } catch {
            if let error = error as? ToolsError {
                app.noteError(error)
                isOffline = error == .offline
            }
            status = .failed(ErrorCopy(error), retry: question)
        }
    }

    func retry() async {
        guard case .failed(_, let question?) = status else { return }
        // The failed question is already in the transcript; asking again adds it once more, as the owner would see it
        await ask(question)
    }

    /// An ambiguity button: the choice is sent as the owner's next words
    func choose(_ choice: String) async {
        await ask("I mean \(choice)")
    }

    func setBriefing(_ response: ToolResponse) {
        briefing = response
        isOffline = false
        saveCache()
    }

    func clearAll() {
        conversation.clear()
        briefing = nil
        status = .idle
        do { try cache?.wipe() } catch { cacheNotice = "Clicksy couldn't remove its saved answers from this Mac: \(error)" }
    }

    private func loadCache() {
        do {
            if let state = try cache?.load() {
                conversation = state.conversation
                briefing = state.briefing
            }
        } catch {
            cacheNotice = String(describing: error)
        }
    }

    private func saveCache() {
        do {
            try cache?.save(CachedState(conversation: conversation, briefing: briefing))
            cacheNotice = nil
        } catch {
            cacheNotice = "Clicksy couldn't save answers for offline use: \(error)"
        }
    }
}
