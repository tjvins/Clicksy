import ClicksyKit
import Foundation
import Observation

/// Connects the selected voice provider to the talk panel: spoken words become questions, answers are spoken back
@MainActor
@Observable
final class VoiceController {
    private(set) var isListening = false
    private(set) var isSpeaking = false
    private(set) var liveTranscript = ""
    var spokenReplies = UserDefaults.standard.object(forKey: "spokenReplies") as? Bool ?? true {
        didSet {
            UserDefaults.standard.set(spokenReplies, forKey: "spokenReplies")
            if !spokenReplies { stopSpeaking() }
        }
    }

    private let provider: VoiceProvider
    private let talk: TalkModel
    /// Answers are spoken only for questions asked by voice; typed questions get text only
    private var lastQuestionWasSpoken = false
    /// Set by the talk panel; nothing here opens the microphone or speaks while it is closed
    private(set) var isPanelOpen = false

    init(provider: VoiceProvider, talk: TalkModel) {
        self.provider = provider
        self.talk = talk
        provider.onEvent = { [weak self] event in self?.handle(event) }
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
        case .assistantTranscript:
            break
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
