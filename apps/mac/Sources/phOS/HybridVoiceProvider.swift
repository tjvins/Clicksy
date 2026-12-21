import AVFoundation
import phOSKit
import Speech

/// Hybrid mode: on-device speech recognition (no audio leaves the Mac), `/v1/ask` for the answer, the Mac voice to speak.
/// The microphone runs only while listening or while speaking (to hear the owner talk over phOS), and `shutdown`
/// (panel closed) ends both; a session token makes any callback from an ended session a no-op
@MainActor
final class HybridVoiceProvider: NSObject, VoiceProvider, AVSpeechSynthesizerDelegate {
    let modeName: String
    var onEvent: ((VoiceEvent) -> Void)?

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-IN"))
    private let synthesizer = AVSpeechSynthesizer()
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var endDetector = EndOfSpeechDetector()
    private var silenceTimer: Timer?
    private var latestText = ""
    private var isSpeaking = false
    /// Bumped whenever a listening session starts or the provider shuts down
    private var session = 0

    /// Full Jarvis listens and speaks the same way; only who answers differs (`TalkModel`)
    init(modeName: String = "Hybrid") {
        self.modeName = modeName
        super.init()
        synthesizer.delegate = self
    }

    func startListening() async throws {
        interrupt()
        session += 1
        let current = session
        try await Self.requestPermissions()
        // The panel may have closed while a permission prompt was up
        guard current == session else { return }
        guard let recognizer, recognizer.isAvailable else { throw VoiceError.recognizerUnavailable }
        guard recognizer.supportsOnDeviceRecognition else { throw VoiceError.onDeviceUnavailable }
        endRecognition()
        stopMicrophone()

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.taskHint = .search
        request.contextualStrings = ["lakh", "crore", "advance", "balance", "overdue", "selection", "album", "mehendi", "sangeet", "reception",
                                     "evlo", "enna", "yaaru", "eppo", "inniku", "naalaiku", "nethu", "irukku", "baaki", "kudukanum", "vanakkam", "nandri"]

        let engine = AVAudioEngine()
        let input = engine.inputNode
        input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0), block: Self.feedTap(request))
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            throw VoiceError.microphoneUnavailable
        }
        self.engine = engine
        self.request = request
        endDetector = EndOfSpeechDetector()
        endDetector.started(at: Date())
        latestText = ""
        task = recognizer.recognitionTask(with: request, resultHandler: Self.resultHandler { [weak self] text, isFinal, failure in
            self?.handle(text: text, isFinal: isFinal, failure: failure, session: current)
        })
        silenceTimer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true, block: Self.timerBlock { [weak self] in
            self?.checkSilence(session: current)
        })
        onEvent?(.listening(true))
    }

    func stopListening() {
        guard request != nil else { return }
        finishUtterance()
    }

    func speak(_ text: String) {
        let utterance = SpeakingVoice.makeUtterance(text)
        isSpeaking = true
        onEvent?(.speaking(true))
        startBargeInMonitor()
        synthesizer.speak(utterance)
    }

    func interrupt() {
        guard isSpeaking || synthesizer.isSpeaking else { return }
        synthesizer.stopSpeaking(at: .immediate)
        speechEnded()
    }

    func shutdown() {
        session += 1
        synthesizer.stopSpeaking(at: .immediate)
        if isSpeaking { speechEnded() }
        let wasListening = request != nil
        endRecognition()
        stopMicrophone()
        if wasListening { onEvent?(.listening(false)) }
    }

    // MARK: Recognition

    private func handle(text: String?, isFinal: Bool, failure: NSError?, session callbackSession: Int) {
        guard callbackSession == session, request != nil else { return }
        if let text {
            latestText = text
            endDetector.heard(text, at: Date())
            onEvent?(.userTranscript(text, isFinal: false))
        }
        if isFinal { return finishUtterance() }
        guard let failure else { return }
        // kAFAssistantErrorDomain 1110: no speech heard. The task has ended, so the session ends with what was heard
        if failure.domain == "kAFAssistantErrorDomain", failure.code == 1110 || failure.code == 216 { return finishUtterance() }
        shutdown()
        onEvent?(.failed("phOS couldn't hear that (speech error \(failure.code)). Try again or type your question"))
    }

    private func checkSilence(session callbackSession: Int) {
        guard callbackSession == session, request != nil else { return }
        if endDetector.isFinished(at: Date()) { finishUtterance() }
    }

    private func finishUtterance() {
        let text = latestText.trimmingCharacters(in: .whitespacesAndNewlines)
        session += 1
        request?.endAudio()
        task?.finish()
        task = nil
        request = nil
        stopMicrophone()
        onEvent?(.listening(false))
        onEvent?(.userTranscript(text, isFinal: true))
    }

    private func endRecognition() {
        task?.cancel()
        task = nil
        request = nil
    }

    private func stopMicrophone() {
        silenceTimer?.invalidate()
        silenceTimer = nil
        engine?.inputNode.removeTap(onBus: 0)
        // Left on, echo cancellation leaves the input device in a 3-channel state where the next listening engine
        // receives no audio at all, so the owner's follow-up is never heard (reproduced 2026-12-16)
        if engine?.inputNode.isVoiceProcessingEnabled == true { try? engine?.inputNode.setVoiceProcessingEnabled(false) }
        engine?.stop()
        engine = nil
    }

    // MARK: Speaking and barge-in

    /// Echo-cancelled input while phOS speaks; sustained speech from the owner stops playback at once
    private func startBargeInMonitor() {
        stopMicrophone()
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { return }
        let engine = AVAudioEngine()
        // The output chain must exist before voice processing is switched on, or engine.start fails with -10875 (found in S1)
        _ = engine.mainMixerNode
        do {
            try engine.inputNode.setVoiceProcessingEnabled(true)
        } catch {
            // Recovered: without echo cancellation phOS would hear itself, so only Stop, Talk and typing interrupt
            return
        }
        let input = engine.inputNode
        let current = session
        input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0), block: Self.bargeInTap { [weak self] in
            self?.ownerTalkedOver(session: current)
        })
        engine.prepare()
        do {
            try engine.start()
            self.engine = engine
        } catch {
            // Recovered the same way: speech continues and the other interrupt paths still work
            input.removeTap(onBus: 0)
        }
    }

    private func ownerTalkedOver(session callbackSession: Int) {
        guard callbackSession == session, isSpeaking else { return }
        interrupt()
        Task {
            do {
                try await startListening()
            } catch {
                onEvent?(.failed(String(describing: error)))
            }
        }
    }

    private func speechEnded() {
        isSpeaking = false
        if request == nil { stopMicrophone() }
        onEvent?(.speaking(false))
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in
            guard self.isSpeaking else { return }
            self.speechEnded()
            self.onEvent?(.finishedSpeaking)
        }
    }

    // MARK: Callbacks built outside the main actor
    // AVFoundation and Speech call these on their own threads. A closure written inside this @MainActor class would be
    // main-actor isolated and trap there, so each is made here and hops to the main actor itself

    nonisolated private static func feedTap(_ request: SFSpeechAudioBufferRecognitionRequest) -> AVAudioNodeTapBlock {
        nonisolated(unsafe) let request = request
        return { buffer, _ in request.append(buffer) }
    }

    nonisolated private static func bargeInTap(_ onBargeIn: @escaping @MainActor () -> Void) -> AVAudioNodeTapBlock {
        nonisolated(unsafe) var detector = BargeInDetector()
        return { buffer, _ in
            guard let channel = buffer.floatChannelData?[0] else { return }
            let level = BargeInDetector.decibels(UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength)))
            guard detector.feed(decibels: level) else { return }
            detector.reset()
            Task { @MainActor in onBargeIn() }
        }
    }

    nonisolated private static func resultHandler(
        _ deliver: @escaping @MainActor (String?, Bool, NSError?) -> Void
    ) -> @Sendable (SFSpeechRecognitionResult?, Error?) -> Void {
        { result, error in
            let text = result?.bestTranscription.formattedString
            let isFinal = result?.isFinal ?? false
            let failure = error as NSError?
            Task { @MainActor in deliver(text, isFinal, failure) }
        }
    }

    nonisolated private static func timerBlock(_ tick: @escaping @MainActor () -> Void) -> @Sendable (Timer) -> Void {
        { _ in Task { @MainActor in tick() } }
    }

    // MARK: Permissions

    /// Asked at the first Talk, never during setup (DESIGN section 3)
    private static func requestPermissions() async throws {
        if AVCaptureDevice.authorizationStatus(for: .audio) != .authorized {
            guard await AVCaptureDevice.requestAccess(for: .audio) else { throw VoiceError.microphoneDenied }
        }
        guard await speechAuthorization() == .authorized else { throw VoiceError.speechDenied }
    }

    nonisolated private static func speechAuthorization() async -> SFSpeechRecognizerAuthorizationStatus {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { @Sendable status in continuation.resume(returning: status) }
        }
    }
}

enum VoiceError: Error, CustomStringConvertible {
    case microphoneDenied, speechDenied, recognizerUnavailable, onDeviceUnavailable, microphoneUnavailable

    var description: String {
        switch self {
        case .microphoneDenied: "Allow phOS to use the microphone in System Settings > Privacy & Security > Microphone"
        case .speechDenied: "Allow phOS speech recognition in System Settings > Privacy & Security > Speech Recognition"
        case .recognizerUnavailable: "Speech recognition isn't available right now. Type your question instead"
        case .onDeviceUnavailable:
            "On-device speech for English (India) isn't installed. Turn on Dictation in System Settings > Keyboard, then try again"
        case .microphoneUnavailable: "phOS couldn't open the microphone. Check your input device in System Settings > Sound"
        }
    }
}
