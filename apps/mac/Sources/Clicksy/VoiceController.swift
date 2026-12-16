import ClicksyKit
import Foundation
import Observation

/// Voice tab modes. Full Jarvis answers on this Mac, so while it is selected no question reaches Gemini
enum VoiceMode: String, CaseIterable {
    case hybrid, live, jarvis

    static var current: VoiceMode { VoiceMode(rawValue: UserDefaults.standard.string(forKey: "voiceMode") ?? "") ?? .hybrid }
}

/// Connects the selected voice provider to the talk panel: spoken words become questions, answers are spoken back
@MainActor
@Observable
final class VoiceController {
    private(set) var isListening = false
    private(set) var isSpeaking = false
    private(set) var liveTranscript = ""
    /// Gemini Live's reply as it is spoken, before the turn lands in the transcript
    private(set) var liveReply = ""
    var mode: VoiceMode {
        didSet {
            guard mode != oldValue else { return }
            UserDefaults.standard.set(mode.rawValue, forKey: "voiceMode")
            providers[oldValue]?.endSession()
            // The old provider's stop events are ignored once the mode changed, so the state is reset here
            isListening = false
            isSpeaking = false
            if talk.status == .listening || talk.status == .speaking { talk.status = .idle }
            liveTranscript = ""
            liveReply = ""
            if isPanelOpen { Task { await provider.prepare() } }
        }
    }
    static var isSpokenRepliesOn: Bool { UserDefaults.standard.object(forKey: "spokenReplies") as? Bool ?? true }

    var spokenReplies = VoiceController.isSpokenRepliesOn {
        didSet {
            UserDefaults.standard.set(spokenReplies, forKey: "spokenReplies")
            if !spokenReplies { stopSpeaking() }
        }
    }

    private let providers: [VoiceMode: VoiceProvider]
    private let greeting = Greeting()
    private var provider: VoiceProvider { providers[mode]! }
    private let talk: TalkModel
    /// Answers are spoken only for questions asked by voice; typed questions get text only
    private var lastQuestionWasSpoken = false
    /// Hybrid and Full Jarvis listen again after each reply, like a conversation, until the owner goes quiet
    /// (the no-speech timeout), presses Stop, types, or closes the panel. Gemini Live keeps its own microphone open
    private var isInConversation = false
    /// Set by the talk panel; nothing here opens the microphone or speaks while it is closed
    private(set) var isPanelOpen = false

    init(providers: [VoiceMode: VoiceProvider], talk: TalkModel) {
        precondition(VoiceMode.allCases.allSatisfy { providers[$0] != nil }, "every voice mode needs a provider")
        self.providers = providers
        self.talk = talk
        mode = VoiceMode.current
        for (providerMode, provider) in providers {
            provider.onEvent = { [weak self] event in
                guard let self, providerMode == mode else { return }
                handle(event)
            }
        }
        talk.onAnswer = { [weak self] answer in self?.answered(answer) }
    }

    var modeName: String { provider.modeName }
    /// Read every frame by the listening bars, so it is polled rather than observed
    var inputLevel: Float { provider.inputLevel }

    func toggleListening() {
        if isSpeaking, liveReply == Greeting.text { return stopGreeting() }
        if isListening { return provider.stopListening() }
        startListening()
    }

    func panelOpened() {
        isPanelOpen = true
        Task { await provider.prepare() }
    }

    func startListening() {
        guard isPanelOpen, !talk.isBusy else { return }
        stopSpeaking()
        Task {
            do {
                try await provider.startListening()
            } catch is CancellationError {
                // A newer Talk press or a closed panel replaced this start; nothing to report
            } catch {
                talk.status = .failed(ErrorCopy(message: String(describing: error), canRetry: false), retry: nil)
            }
        }
    }

    /// The panel was just opened by the widget or ⌥Space: Clicksy greets the owner (shown as text too), then listens
    func greetThenListen() {
        guard isPanelOpen, !talk.isBusy else { return }
        stopSpeaking()
        liveReply = Greeting.text
        isSpeaking = true
        talk.status = .speaking
        greeting.say { [weak self] in
            guard let self else { return }
            endGreeting()
            isInConversation = true
            startListening()
        }
    }

    private func stopGreeting() {
        greeting.stop()
        endGreeting()
    }

    private func endGreeting() {
        guard liveReply == Greeting.text else { return }
        liveReply = ""
        isSpeaking = false
        if talk.status == .speaking { talk.status = .idle }
    }

    func stopSpeaking() {
        stopGreeting()
        provider.interrupt()
    }

    /// Stop pressed or a question typed: the owner took over, so the microphone does not reopen after this reply
    func endConversation() {
        isInConversation = false
        stopSpeaking()
    }

    /// Reads text aloud, such as the morning briefing when the owner chose to hear it; only with the panel open
    func speak(_ text: String) {
        guard isPanelOpen, !text.isEmpty else { return }
        provider.speak(text)
    }

    /// The Mac locked: nothing of the session is kept, not even an idle Live connection
    func endSession() {
        shutdown()
        provider.endSession()
    }

    /// The talk panel closed: the microphone must be off, and an answer still on its way is not spoken
    func shutdown() {
        stopGreeting()
        isPanelOpen = false
        lastQuestionWasSpoken = false
        isInConversation = false
        provider.shutdown()
        liveTranscript = ""
        liveReply = ""
    }

    private func handle(_ event: VoiceEvent) {
        switch event {
        case .listening(let on):
            isListening = on
            if on { talk.status = .listening } else if talk.status == .listening { talk.status = .idle }
        case .speaking(let on):
            isSpeaking = on
            if on { talk.status = .speaking } else if talk.status == .speaking { talk.status = .idle }
        case .userTranscript(let text, let isFinal):
            liveTranscript = isFinal ? "" : text
            guard isFinal else { return }
            // Only "thank you" or "bye" ends the conversation; silence keeps listening until the panel closes (owner decision 2026-12-16)
            isInConversation = SmallTalk.classify(text)?.endsConversation != true
            guard !text.isEmpty else { return continueConversation() }
            lastQuestionWasSpoken = true
            Task {
                await talk.ask(text)
                // A failed or refused question must not leave the next typed one marked as spoken, nor reopen the microphone
                if lastQuestionWasSpoken { isInConversation = false }
                lastQuestionWasSpoken = false
            }
        case .finishedSpeaking:
            continueConversation()
        case .assistantTranscript(let text):
            liveTranscript = ""
            liveReply = text
        case .exchange(let exchange):
            liveTranscript = ""
            liveReply = ""
            talk.record(exchange)
            // Gemini Live keeps the microphone open between turns, so "thank you" or "bye" is what closes it;
            // Gemini's spoken reply to it still plays
            if SmallTalk.classify(exchange.question)?.endsConversation == true { provider.stopListening() }
        case .failed(let message):
            talk.status = .failed(ErrorCopy(message: message, canRetry: false), retry: nil)
        case .working(let on):
            if on, talk.status == .listening || talk.status == .idle { talk.status = .thinking }
            if !on, talk.status == .thinking { talk.status = isListening ? .listening : .idle }
        }
    }

    private func answered(_ answer: String) {
        defer { lastQuestionWasSpoken = false }
        guard lastQuestionWasSpoken, isPanelOpen else { return }
        // With spoken replies off the reply is only shown, so listening resumes at once
        guard spokenReplies else { return continueConversation() }
        provider.speak(answer)
    }

    private func continueConversation() {
        guard isInConversation, isPanelOpen, mode != .live, !isListening else { return }
        startListening()
    }
}
