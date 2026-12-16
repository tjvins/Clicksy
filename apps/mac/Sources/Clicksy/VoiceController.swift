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
            providers[oldValue]?.shutdown()
            // The old provider's stop events are ignored once the mode changed, so the state is reset here
            isListening = false
            isSpeaking = false
            if talk.status == .listening || talk.status == .speaking { talk.status = .idle }
            liveTranscript = ""
            liveReply = ""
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
    private var provider: VoiceProvider { providers[mode]! }
    private let talk: TalkModel
    /// Answers are spoken only for questions asked by voice; typed questions get text only
    private var lastQuestionWasSpoken = false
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

    func toggleListening() {
        if isListening { return provider.stopListening() }
        startListening()
    }

    func panelOpened() {
        isPanelOpen = true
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

    func stopSpeaking() {
        provider.interrupt()
    }

    /// Reads text aloud, such as the morning briefing when the owner chose to hear it; only with the panel open
    func speak(_ text: String) {
        guard isPanelOpen, !text.isEmpty else { return }
        provider.speak(text)
    }

    /// The talk panel closed: the microphone must be off, and an answer still on its way is not spoken
    func shutdown() {
        isPanelOpen = false
        lastQuestionWasSpoken = false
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
            guard isFinal, !text.isEmpty else { return }
            lastQuestionWasSpoken = true
            Task {
                await talk.ask(text)
                // A failed or refused question must not leave the next typed one marked as spoken
                lastQuestionWasSpoken = false
            }
        case .assistantTranscript(let text):
            liveTranscript = ""
            liveReply = text
        case .exchange(let exchange):
            liveTranscript = ""
            liveReply = ""
            talk.record(exchange)
        case .failed(let message):
            talk.status = .failed(ErrorCopy(message: message, canRetry: false), retry: nil)
        }
    }

    private func answered(_ answer: String) {
        defer { lastQuestionWasSpoken = false }
        guard spokenReplies, lastQuestionWasSpoken, isPanelOpen else { return }
        provider.speak(answer)
    }
}
