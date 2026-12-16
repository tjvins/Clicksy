import AVFoundation

/// The Mac voice Clicksy reads answers with: a female voice, Indian English first, then British.
/// `AVSpeechSynthesisVoice(language:)` returns the compact default (a robotic male voice on most Macs), so the
/// best installed female voice is picked instead. Premium and Enhanced voices are downloaded by the owner in
/// System Settings > Accessibility > Spoken Content; without one the best compact voice is used
public enum SpeakingVoice {
    public struct Candidate: Equatable, Sendable {
        public let identifier: String
        public let language: String
        public let isFemale: Bool
        /// 1 compact, 2 enhanced, 3 premium (`AVSpeechSynthesisVoiceQuality`)
        public let quality: Int

        public init(identifier: String, language: String, isFemale: Bool, quality: Int) {
            self.identifier = identifier
            self.language = language
            self.isFemale = isFemale
            self.quality = quality
        }
    }

    /// Owners are in India, so an Indian accent first
    static let languages = ["en-IN", "en-GB"]
    /// Apple's natural speed; anything faster sounds rushed with premium voices (owner, 2026-12-16)
    public static let rate = AVSpeechUtteranceDefaultSpeechRate

    /// Siri voices are listed but stay silent for other apps, so they are never chosen
    public static func choose(from candidates: [Candidate]) -> Candidate? {
        candidates
            .filter { $0.isFemale && languages.contains($0.language) && !$0.identifier.contains(".siri.") }
            .max { rank($0) < rank($1) }
    }

    public static func makeUtterance(_ text: String) -> AVSpeechUtterance {
        let utterance = AVSpeechUtterance(string: SpeechText.prepare(text))
        utterance.voice = installedVoice()
        utterance.rate = rate
        return utterance
    }

    private static func rank(_ candidate: Candidate) -> (Int, Int) {
        (candidate.quality, languages.count - (languages.firstIndex(of: candidate.language) ?? languages.count))
    }

    private static func installedVoice() -> AVSpeechSynthesisVoice? {
        let voices = AVSpeechSynthesisVoice.speechVoices()
        let candidates = voices.map {
            Candidate(identifier: $0.identifier, language: $0.language, isFemale: $0.gender == .female, quality: $0.quality.rawValue)
        }
        if let best = choose(from: candidates) { return AVSpeechSynthesisVoice(identifier: best.identifier) }
        return AVSpeechSynthesisVoice(language: "en-GB") ?? AVSpeechSynthesisVoice(language: "en-IN")
    }
}
