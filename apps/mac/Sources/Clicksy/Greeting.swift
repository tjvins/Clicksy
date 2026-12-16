import AVFoundation
import ClicksyKit

/// The greeting said when the widget or ⌥Space opens the talk panel. It has its own synthesizer so the microphone opens
/// only after the last word, in every voice mode, and Clicksy never hears its own greeting as a question
@MainActor
final class Greeting: NSObject, AVSpeechSynthesizerDelegate {
    static let text = "I am Clicksy. How can I help you today?"

    private let synthesizer = AVSpeechSynthesizer()
    private var finished: (() -> Void)?

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func say(then finished: @escaping () -> Void) {
        stop()
        self.finished = finished
        synthesizer.speak(SpeakingVoice.makeUtterance(Self.text))
    }

    /// Talk pressed again or the panel closed: the greeting stops and the microphone is not opened by it
    func stop() {
        finished = nil
        synthesizer.stopSpeaking(at: .immediate)
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in
            let next = finished
            finished = nil
            next?()
        }
    }
}
