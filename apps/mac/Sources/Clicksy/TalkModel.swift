import ClicksyKit
import Foundation
import Observation

/// The talk panel's conversation. Answers come from `/v1/ask`, or from the on-device model in Full Jarvis; the panel
/// never derives a figure itself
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
    /// A reminder or the briefing was posted and the owner has not opened Talk since; the widget's recording light
    var hasSomethingWaiting = false
    /// A briefing refresh that failed while an older briefing is still shown; kept apart from the question status
    var briefingError: String?
    private var isRefreshingBriefing = false
    /// Bumped by clearAll, so a reply arriving after a disconnect is dropped instead of cached
    /// Bumped whenever the conversation is cleared, so in-flight answers are dropped and the panel resets its typed text
    private(set) var generation = 0

    private let app: AppModel
    private let cache: EncryptedCache<CachedState>?
    /// The confirmation card of the change Clicksy proposed last (M13)
    let changes: ChangeConfirmation

    /// Called with each answer's text, so voice modes can speak it (M4)
    var onAnswer: ((String) -> Void)?
    /// Full Jarvis's rules and warmed-up model for the next question (a JarvisPreparation on macOS 26), made when the
    /// panel opens so the answer skips that work
    @ObservationIgnored private var jarvisPreparation: Task<(any Sendable)?, Never>?

    init(app: AppModel, authorizeChange: @escaping @MainActor () async -> Bool,
         cache: EncryptedCache<CachedState>? = try? EncryptedCache(file: EncryptedCache<CachedState>.defaultFile(), keychain: KeychainStore(service: "com.clicksy.mac"))) {
        self.app = app
        self.cache = cache
        changes = ChangeConfirmation(
            apply: { change in
                guard let client = app.tools else { throw ToolsError.notConnected }
                return try await client.applyChange(change)
            },
            authorize: authorizeChange)
        changes.onSaved = { [weak self] _ in await self?.changeSaved() }
        loadCache()
    }

    /// A change being saved holds new questions too, so its Saved result is never replaced by a newer card
    var isBusy: Bool { status == .thinking || changes.isApplying }

    func ask(_ rawQuestion: String) async {
        let question = rawQuestion.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty, !isBusy, let tools = app.tools else { return }
        if let smallTalk = SmallTalk.classify(question) { return answerLocally(question, with: smallTalk.reply) }
        let turns = conversation.turns
        let started = generation
        // A new question leaves the open card unconfirmed
        changes.discard()
        conversation.append(.init(role: .user, text: String(question.prefix(1000))))
        status = .thinking
        let asked = Date()
        do {
            let reply = try await fetchAnswer(String(question.prefix(1000)), turns: turns, tools: tools)
            guard generation == started else { return }
            let entry = Conversation.Entry(role: .assistant, text: reply.answer, cards: reply.cards, syncedAt: reply.syncedAt, refusal: reply.refusal)
            conversation.append(entry)
            if let change = reply.change { changes.show(change, under: entry.id) }
            reply.cards.forEach { app.noteResult($0.result) }
            app.firstQuestionAsked = true
            app.lastSync = reply.syncedAt
            isOffline = false
            status = .idle
            onAnswer?(reply.answer)
            timingLog.info("answer shown \(Int(Date().timeIntervalSince(asked) * 1000)) ms after asking")
            if VoiceMode.current == .jarvis {
                prepareJarvis()
                Task { await app.flushActivity() }
            }
        } catch {
            guard generation == started else { return }
            app.problems.record(error, area: "ask")
            if let error = error as? ToolsError {
                app.noteError(error)
                isOffline = error == .offline
            }
            status = .failed(ErrorCopy(error), retry: question)
        }
    }

    /// "Hi" or "thank you" needs no sheet, so no tool runs and nothing reaches the AI
    private func answerLocally(_ question: String, with reply: String) {
        conversation.append(.init(role: .user, text: question))
        conversation.append(.init(role: .assistant, text: reply))
        status = .idle
        onAnswer?(reply)
    }

    /// Full Jarvis never falls back to `/v1/ask`: the owner chose no cloud AI, so a Mac that can't run it gets an error
    private func fetchAnswer(_ question: String, turns: [AskTurn], tools: ToolsClient) async throws -> AskResponse {
        guard VoiceMode.current == .jarvis else { return try await tools.ask(question: question, turns: turns) }
        #if canImport(FoundationModels)
        guard #available(macOS 26, *) else { throw JarvisError.notReady(.needsNewerMacOS) }
        let prepared = await jarvisPreparation?.value as? JarvisPreparation
        jarvisPreparation = nil
        return try await JarvisAssistant(tools: tools, local: app.local).answer(question: question, turns: turns, prepared: prepared)
        #else
        throw JarvisError.notReady(.needsNewerMacOS)
        #endif
    }

    /// The panel opened: in Full Jarvis, read the rules and warm up the on-device model before the owner finishes asking.
    /// A failure here is left for the question itself to report
    func prepareJarvis() {
        guard VoiceMode.current == .jarvis, let tools = app.tools, app.isConnected else { return }
        #if canImport(FoundationModels)
        guard #available(macOS 26, *) else { return }
        let assistant = JarvisAssistant(tools: tools, local: app.local)
        jarvisPreparation = Task { try? await assistant.prepare() }
        #endif
    }

    /// A Gemini Live turn: answered inside the Live session, so it is recorded here instead of asked
    func record(_ exchange: LiveExchange) {
        // Signed out or disconnected: nothing more is kept from the session
        guard app.tools != nil else { return }
        if case .failed = status { status = .idle }
        // A spoken question drops the open card as a typed one does; one being saved stays so its result shows
        let isSaving = changes.isApplying
        if !exchange.question.isEmpty, !isSaving { changes.discard() }
        if !exchange.question.isEmpty { conversation.append(.init(role: .user, text: exchange.question)) }
        if !exchange.answer.isEmpty || !exchange.cards.isEmpty || exchange.change != nil {
            let entry = Conversation.Entry(role: .assistant, text: exchange.answer, cards: exchange.cards, syncedAt: exchange.syncedAt, refusal: exchange.refusal)
            conversation.append(entry)
            if let change = exchange.change {
                if isSaving {
                    conversation.append(.init(role: .assistant, text: "Clicksy is still saving the last change, so this one was not kept. Ask again in a moment."))
                } else {
                    changes.show(change, under: entry.id)
                }
            }
        }
        exchange.cards.forEach { app.noteResult($0.result) }
        if let syncedAt = exchange.syncedAt { app.lastSync = syncedAt }
        app.firstQuestionAsked = true
        isOffline = false
    }

    func retry() async {
        guard case .failed(_, let question?) = status, app.tools != nil, app.isConnected else { return }
        conversation.dropUnanswered(String(question.prefix(1000)))
        status = .idle
        await ask(question)
    }

    /// An ambiguity button: the choice is sent as the owner's next words. It is sheet text the owner clicked, so it is
    /// capped to a name's length and cannot carry a long instruction into the conversation
    func choose(_ choice: String) async {
        await ask("I mean \(choice.prefix(120))")
    }

    /// The card's Cancel: nothing is sent, and the transcript says so
    func cancelChange() {
        guard changes.change != nil, !changes.isApplying else { return }
        changes.discard()
        conversation.append(.init(role: .assistant, text: "Okay, nothing was saved."))
        onAnswer?("Okay, nothing was saved.")
    }

    /// The sheet holds the change now: the local copy and the briefing are read again, so the next answer sees it
    private func changeSaved() async {
        await app.refreshLocalCopy(force: false)
        await refreshBriefing()
    }

    /// Fetches today's briefing; offline, the cached one stays with its time and the Offline pill
    /// One refresh at a time: each call appends an activity row, and replies must not land out of order
    @discardableResult
    func refreshBriefing() async -> ToolResponse? {
        guard let tools = app.tools, app.isConnected, !isRefreshingBriefing else { return nil }
        isRefreshingBriefing = true
        defer { isRefreshingBriefing = false }
        let started = generation
        do {
            let response = try await tools.runTool("getDailyBriefing")
            guard generation == started else { return nil }
            app.noteResult(response.result)
            briefing = response
            isOffline = false
            briefingError = nil
            saveCache()
            return response
        } catch {
            guard generation == started else { return nil }
            app.problems.record(error, area: "briefing")
            if let error = error as? ToolsError {
                app.noteError(error)
                isOffline = error == .offline
            }
            briefingError = isOffline ? nil : ErrorCopy(error).message
            return nil
        }
    }

    func clearAll() {
        hasSomethingWaiting = false
        generation += 1
        jarvisPreparation = nil
        changes.discard()
        conversation.clear()
        briefing = nil
        briefingError = nil
        isOffline = false
        status = .idle
        do { try cache?.wipe() } catch { cacheNotice = "Clicksy couldn't remove its saved answers from this Mac: \(error)" }
    }

    /// Starts a fresh conversation (the panel closed); today's briefing stays for offline use
    func clearHistory() {
        generation += 1
        jarvisPreparation = nil
        changes.discard()
        conversation.clear()
        if case .failed = status { status = .idle }
    }

    private func loadCache() {
        do {
            if let state = try cache?.load() {
                briefing = state.briefing
                // Rewrites the file with the briefing only, so a conversation saved before S1 does not stay on disk
                saveCache()
            }
        } catch {
            cacheNotice = String(describing: error)
        }
    }

    private func saveCache() {
        do {
            try cache?.save(CachedState(briefing: briefing))
            cacheNotice = nil
        } catch {
            cacheNotice = "Clicksy couldn't save answers for offline use: \(error)"
        }
    }
}
