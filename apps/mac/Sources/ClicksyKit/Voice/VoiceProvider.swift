import Foundation

/// ARCHITECTURE section 4.2: one interface, three adapters (Hybrid in M4, Gemini Live in M6, Full Jarvis in M7).
/// Every adapter emits the owner's and Clicksy's words as text, so the transcript is shown in every mode
public enum VoiceEvent: Sendable, Equatable {
    case userTranscript(String, isFinal: Bool)
    case assistantTranscript(String)
    case listening(Bool)
    case speaking(Bool)
    case failed(String)
    /// Gemini Live answers within its own session; the finished turn goes into the transcript with its cards
    case exchange(LiveExchange)
}

@MainActor
public protocol VoiceProvider: AnyObject {
    var modeName: String { get }
    var onEvent: ((VoiceEvent) -> Void)? { get set }
    /// Opens the microphone; only called while the talk panel is open
    func startListening() async throws
    func stopListening()
    func speak(_ text: String)
    /// Stops speech at once (the owner talked over Clicksy or pressed Stop)
    func interrupt()
    /// Releases the microphone and stops speech; called when the talk panel closes
    func shutdown()
}

/// Decides when the owner has finished a sentence: no new words for `silence` seconds after some words arrived,
/// or no words at all within `noSpeechTimeout`, so a silent owner never leaves the microphone open
public struct EndOfSpeechDetector: Sendable {
    public let silence: TimeInterval
    public let noSpeechTimeout: TimeInterval
    private var startedAt: Date?
    private var lastChange: Date?
    private var lastText = ""

    public init(silence: TimeInterval = 1.2, noSpeechTimeout: TimeInterval = 8) {
        self.silence = silence
        self.noSpeechTimeout = noSpeechTimeout
    }

    public mutating func started(at time: Date) {
        startedAt = time
    }

    public mutating func heard(_ text: String, at time: Date) {
        guard text != lastText else { return }
        lastText = text
        lastChange = text.isEmpty ? nil : time
    }

    public func isFinished(at time: Date) -> Bool {
        guard let lastChange else {
            return startedAt.map { time.timeIntervalSince($0) >= noSpeechTimeout } ?? false
        }
        return time.timeIntervalSince(lastChange) >= silence
    }
}

/// Barge-in: the owner's voice is louder than the echo-cancelled residue of Clicksy's own speech for long enough
public struct BargeInDetector: Sendable {
    public let thresholdDecibels: Float
    public let requiredBuffers: Int
    private var loudBuffers = 0

    public init(thresholdDecibels: Float = -32, requiredBuffers: Int = 3) {
        self.thresholdDecibels = thresholdDecibels
        self.requiredBuffers = requiredBuffers
    }

    /// Feeds one buffer's level; true once speech has lasted `requiredBuffers` buffers in a row
    public mutating func feed(decibels: Float) -> Bool {
        loudBuffers = decibels >= thresholdDecibels ? loudBuffers + 1 : 0
        return loudBuffers >= requiredBuffers
    }

    public mutating func reset() { loudBuffers = 0 }

    /// Root-mean-square level of float samples in decibels full scale
    public static func decibels(_ samples: UnsafeBufferPointer<Float>) -> Float {
        guard !samples.isEmpty else { return -160 }
        let meanSquare = samples.reduce(Float(0)) { $0 + $1 * $1 } / Float(samples.count)
        return meanSquare > 0 ? 10 * log10(meanSquare) : -160
    }
}
