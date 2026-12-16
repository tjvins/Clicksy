import AVFoundation

/// How fast the Mac voice reads; Normal is Apple's natural speed
public enum SpeakingSpeed: String, CaseIterable, Sendable {
    case relaxed, normal, quick

    public var title: String {
        switch self {
        case .relaxed: "Relaxed"
        case .normal: "Normal"
        case .quick: "Quick"
        }
    }

    public var rate: Float {
        switch self {
        case .relaxed: 0.46
        case .normal: AVSpeechUtteranceDefaultSpeechRate
        case .quick: 0.54
        }
    }
}

/// The Mac voice Clicksy reads answers with (Hybrid and Full Jarvis). The owner picks one in the Voice tab; Automatic
/// takes the best installed female voice, Indian English first, then British. `AVSpeechSynthesisVoice(language:)` is
/// not used: it returns the compact default, a robotic male voice on most Macs. Premium and Enhanced voices are
/// downloaded by the owner in System Settings > Accessibility > Spoken Content
public enum SpeakingVoice {
    public struct Candidate: Equatable, Sendable, Identifiable {
        public let identifier: String
        public let name: String
        public let language: String
        public let isFemale: Bool
        /// 1 compact, 2 enhanced, 3 premium (`AVSpeechSynthesisVoiceQuality`)
        public let quality: Int

        public var id: String { identifier }

        public init(identifier: String, name: String = "", language: String, isFemale: Bool, quality: Int) {
            self.identifier = identifier
            self.name = name
            self.language = language
            self.isFemale = isFemale
            self.quality = quality
        }

        /// "Tara, female, Premium". Apple names some premium voices "Voice 1", so then the name comes from the identifier
        public var title: String {
            let fromIdentifier = identifier.firstMatch(of: /gryphon(?:-neural)?_([A-Za-z]+)_/).map { String($0.output.1) }
            let shown = name.hasPrefix("Voice ") ? (fromIdentifier ?? name) : name
            let level = quality == 3 ? ", Premium" : quality == 2 ? ", Enhanced" : ""
            return "\(shown), \(isFemale ? "female" : "male")\(level)"
        }
    }

    /// Owners are in India, so an Indian accent first
    public static let languages = ["en-IN", "en-GB", "en-US"]
    static let automaticLanguages = ["en-IN", "en-GB"]
    public static let voiceKey = "readingVoice"
    public static let speedKey = "readingSpeed"

    public static var speed: SpeakingSpeed {
        SpeakingSpeed(rawValue: UserDefaults.standard.string(forKey: speedKey) ?? "") ?? .normal
    }

    /// The chosen voice's identifier; nil means Automatic
    public static var chosenIdentifier: String? {
        UserDefaults.standard.string(forKey: voiceKey).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// Voices the owner can choose: real voices in the supported accents, best first within each accent.
    /// Siri voices are listed by macOS but stay silent for other apps; novelty voices (Bells, Zarvox) are not for answers
    public static func selectable(from candidates: [Candidate]) -> [Candidate] {
        candidates
            .filter { languages.contains($0.language) && isRealVoice($0.identifier) }
            .sorted {
                let left = (languages.firstIndex(of: $0.language) ?? 0, -$0.quality, $0.title)
                let right = (languages.firstIndex(of: $1.language) ?? 0, -$1.quality, $1.title)
                return left < right
            }
    }

    /// The owner's voice while it is still installed, otherwise Automatic
    public static func choose(from candidates: [Candidate], preferred: String? = nil) -> Candidate? {
        let usable = selectable(from: candidates)
        if let preferred, let match = usable.first(where: { $0.identifier == preferred }) { return match }
        return usable
            .filter { $0.isFemale && automaticLanguages.contains($0.language) }
            .max { rank($0) < rank($1) }
    }

    public static func installed() -> [Candidate] {
        AVSpeechSynthesisVoice.speechVoices().map {
            Candidate(identifier: $0.identifier, name: $0.name, language: $0.language, isFemale: $0.gender == .female, quality: $0.quality.rawValue)
        }
    }

    public static func makeUtterance(_ text: String, voiceIdentifier: String? = chosenIdentifier, speed: SpeakingSpeed = speed) -> AVSpeechUtterance {
        let utterance = AVSpeechUtterance(string: SpeechText.prepare(text))
        utterance.voice = choose(from: installed(), preferred: voiceIdentifier).flatMap { AVSpeechSynthesisVoice(identifier: $0.identifier) }
            ?? AVSpeechSynthesisVoice(language: "en-IN")
        utterance.rate = speed.rate
        return utterance
    }

    private static func isRealVoice(_ identifier: String) -> Bool {
        !identifier.contains(".siri.") && !identifier.contains(".eloquence.") && !identifier.contains(".speech.synthesis.")
    }

    private static func rank(_ candidate: Candidate) -> (Int, Int) {
        (candidate.quality, automaticLanguages.count - (automaticLanguages.firstIndex(of: candidate.language) ?? automaticLanguages.count))
    }
}
