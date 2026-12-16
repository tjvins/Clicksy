import AVFoundation
import ClicksyKit

/// Gemini Live mode: the owner's voice streams to Gemini Live over a WebSocket opened with a short-lived token from
/// `/v1/live/token`; tool calls run through `/v1/tools/:name`; both sides arrive as transcription text.
/// No audio is stored. The microphone runs only while listening, and `shutdown` (panel closed) ends the session.
/// Echo cancellation keeps Clicksy from hearing itself, so the owner can talk over a reply and Gemini stops
@MainActor
final class GeminiLiveVoiceProvider: NSObject, VoiceProvider {
    let modeName = "Gemini Live"
    var onEvent: ((VoiceEvent) -> Void)?

    private let tools: () -> ToolsClient?
    private let isAudioWanted: () -> Bool
    /// Text read aloud outside a Live turn (the morning briefing, answers to typed questions)
    private let synthesizer = AVSpeechSynthesizer()

    private var socket: URLSessionWebSocketTask?
    private var grant: LiveGrant?
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var isMicrophoneOn = false
    private var turn = LiveTurn()
    private var queuedBuffers = 0
    private var isTurnComplete = true
    private var isSpeaking = false
    /// Set when the owner stops a reply locally; Gemini's remaining audio for that turn is dropped
    private var isDiscardingReply = false
    private var idle = EndOfSpeechDetector(silence: 30, noSpeechTimeout: 15)
    private var idleTimer: Timer?
    /// Bumped on shutdown and on every new connection, so callbacks from an ended session do nothing
    private var session = 0

    nonisolated private static let playbackFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: LiveProtocol.outputSampleRate, channels: 1, interleaved: false)!
    nonisolated private static let sendFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: LiveProtocol.inputSampleRate, channels: 1, interleaved: true)!

    init(tools: @escaping () -> ToolsClient?, isAudioWanted: @escaping () -> Bool) {
        self.tools = tools
        self.isAudioWanted = isAudioWanted
    }

    func startListening() async throws {
        interrupt()
        if AVCaptureDevice.authorizationStatus(for: .audio) != .authorized {
            guard await AVCaptureDevice.requestAccess(for: .audio) else { throw LiveError.microphoneDenied }
        }
        if socket == nil { try await connect() }
        try startAudio()
        isMicrophoneOn = true
        idle = EndOfSpeechDetector(silence: 30, noSpeechTimeout: 15)
        idle.started(at: Date())
        let current = session
        idleTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true, block: Self.timerBlock { [weak self] in
            guard let self, current == session, idle.isFinished(at: Date()), !isSpeaking else { return }
            stopListening()
        })
        onEvent?(.listening(true))
    }

    func stopListening() {
        guard isMicrophoneOn else { return }
        isMicrophoneOn = false
        idleTimer?.invalidate()
        idleTimer = nil
        engine?.inputNode.removeTap(onBus: 0)
        send(LiveProtocol.audioStreamEnd)
        if !isSpeaking { stopAudio() }
        onEvent?(.listening(false))
    }

    func speak(_ text: String) {
        let utterance = AVSpeechUtterance(string: SpeechText.prepare(text))
        utterance.voice = AVSpeechSynthesisVoice(language: "en-IN") ?? AVSpeechSynthesisVoice(language: "en-GB")
        synthesizer.speak(utterance)
    }

    func interrupt() {
        synthesizer.stopSpeaking(at: .immediate)
        player?.stop()
        queuedBuffers = 0
        if !isTurnComplete { isDiscardingReply = true }
        if isSpeaking { speechEnded() }
    }

    func shutdown() {
        session += 1
        synthesizer.stopSpeaking(at: .immediate)
        let wasListening = isMicrophoneOn
        isMicrophoneOn = false
        idleTimer?.invalidate()
        idleTimer = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        grant = nil
        turn = LiveTurn()
        queuedBuffers = 0
        stopAudio()
        if isSpeaking { speechEnded() }
        if wasListening { onEvent?(.listening(false)) }
    }

    // MARK: Session

    private func connect() async throws {
        guard let tools = tools() else { throw LiveError.notConnected }
        session += 1
        let current = session
        let grant = try await tools.liveToken()
        guard current == session else { throw CancellationError() }
        let socket = URLSession.shared.webSocketTask(with: LiveProtocol.url(token: grant.token))
        socket.resume()
        do {
            try await socket.send(.string(LiveProtocol.setup(model: grant.model)))
            // Nothing is streamed until Gemini accepts the setup
            guard Self.text(of: try await socket.receive()).map(LiveProtocol.parse)?.contains(.setupComplete) == true else {
                throw LiveError.setupRefused
            }
            guard current == session else { throw CancellationError() }
        } catch let error as LiveError {
            socket.cancel(with: .normalClosure, reason: nil)
            throw error
        } catch is CancellationError {
            socket.cancel(with: .normalClosure, reason: nil)
            throw CancellationError()
        } catch {
            socket.cancel(with: .normalClosure, reason: nil)
            throw LiveError.setupRefused
        }
        self.socket = socket
        self.grant = grant
        isTurnComplete = true
        receive(on: socket, session: current)
    }

    private func receive(on socket: URLSessionWebSocketTask, session current: Int) {
        socket.receive { [weak self] result in
            Task { @MainActor in
                guard let self, current == self.session else { return }
                switch result {
                case .success(let message):
                    Self.text(of: message).map(LiveProtocol.parse)?.forEach { self.handle($0) }
                    self.receive(on: socket, session: current)
                case .failure:
                    self.sessionEnded(message: "The Gemini Live session ended. Press Talk to start a new one")
                }
            }
        }
    }

    private func handle(_ event: LiveServerEvent) {
        switch event {
        case .setupComplete:
            break
        case .ownerWords(let words):
            if let answered = turn.heardOwner(words) { onEvent?(.exchange(answered)) }
            idle.heard(turn.question, at: Date())
            onEvent?(.userTranscript(turn.question, isFinal: false))
        case .clicksyWords(let words):
            turn.heardClicksy(words)
            idle.heard(turn.answer, at: Date())
            onEvent?(.assistantTranscript(turn.answer))
        case .audio(let pcm):
            isTurnComplete = false
            if !isDiscardingReply { play(pcm) }
        case .toolCalls(let calls):
            calls.forEach { call in Task { await self.run(call) } }
        case .interrupted:
            player?.stop()
            queuedBuffers = 0
            isTurnComplete = true
            isDiscardingReply = false
            if isSpeaking { speechEnded() }
            if let exchange = turn.interrupted() { onEvent?(.exchange(exchange)) }
        case .turnComplete:
            finishTurn()
        case .goingAway:
            sessionEnded(message: "The Gemini Live session reached its time limit. Press Talk to continue")
        }
    }

    private func finishTurn() {
        isTurnComplete = true
        isDiscardingReply = false
        if queuedBuffers == 0, isSpeaking { speechEnded() }
        if let exchange = turn.finish() { onEvent?(.exchange(exchange)) }
    }

    private func run(_ call: LiveToolCall) async {
        let current = session
        let turnNumber = turn.number
        // Gemini waits for every call's answer, so each one gets a response, an error if need be
        guard call.hasSafeName else {
            return send(LiveProtocol.toolResponse(id: call.id, name: call.name, response: .object(["error": .string("No such tool. Use only the declared tools.")])))
        }
        guard let tools = tools(), let grant else {
            return send(LiveProtocol.toolResponse(id: call.id, name: call.name, response: LiveProtocol.modelResponse(for: LiveError.notConnected)))
        }
        let response: JSONValue
        do {
            let reply = try await tools.runTool(call.name, input: call.args, liveNonce: grant.nonce)
            guard current == session else { return }
            turn.add(reply, toTurn: turnNumber)
            response = LiveProtocol.modelResponse(for: reply)
        } catch {
            guard current == session else { return }
            response = LiveProtocol.modelResponse(for: error)
        }
        send(LiveProtocol.toolResponse(id: call.id, name: call.name, response: response))
    }

    private func send(_ text: String) {
        let current = session
        socket?.send(.string(text), completionHandler: Self.sentBlock { [weak self] in
            guard let self, current == session else { return }
            sessionEnded(message: "Clicksy lost its connection to Gemini Live. Press Talk to start again")
        })
    }

    private func sessionEnded(message: String) {
        let wasOpen = socket != nil
        shutdown()
        if wasOpen { onEvent?(.failed(message)) }
    }

    // MARK: Audio

    private func startAudio() throws {
        let engine = self.engine ?? AVAudioEngine()
        if self.engine == nil {
            // Echo cancellation: without it Gemini would hear its own reply and interrupt itself, so Live does not start
            do {
                try engine.inputNode.setVoiceProcessingEnabled(true)
            } catch {
                throw LiveError.echoCancellationUnavailable
            }
            let player = AVAudioPlayerNode()
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: Self.playbackFormat)
            self.player = player
        }
        let input = engine.inputNode
        let inputFormat = input.outputFormat(forBus: 0)
        guard let converter = AVAudioConverter(from: inputFormat, to: Self.sendFormat) else { throw LiveError.microphoneUnavailable }
        let socket = self.socket
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1600, format: inputFormat, block: Self.sendTap(converter: converter) { pcm in
            socket?.send(.string(LiveProtocol.audio(pcm))) { _ in }
        })
        if !engine.isRunning {
            engine.prepare()
            do {
                try engine.start()
            } catch {
                input.removeTap(onBus: 0)
                throw LiveError.microphoneUnavailable
            }
        }
        self.engine = engine
        player?.play()
    }

    private func stopAudio() {
        engine?.inputNode.removeTap(onBus: 0)
        player?.stop()
        engine?.stop()
        engine = nil
        player = nil
    }

    private func play(_ pcm: Data) {
        guard isAudioWanted(), let player, let buffer = Self.playbackBuffer(pcm) else { return }
        if !isSpeaking {
            isSpeaking = true
            onEvent?(.speaking(true))
        }
        queuedBuffers += 1
        let current = session
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack, completionHandler: Self.playedBlock { [weak self] in
            guard let self, current == session else { return }
            queuedBuffers = max(0, queuedBuffers - 1)
            if queuedBuffers == 0, isTurnComplete, isSpeaking { speechEnded() }
        })
        if !player.isPlaying { player.play() }
    }

    private func speechEnded() {
        isSpeaking = false
        onEvent?(.speaking(false))
        if !isMicrophoneOn { stopAudio() }
    }

    /// 16-bit little-endian PCM from Gemini into a float buffer for the player
    private static func playbackBuffer(_ pcm: Data) -> AVAudioPCMBuffer? {
        let frames = pcm.count / 2
        guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: playbackFormat, frameCapacity: AVAudioFrameCount(frames)),
              let channel = buffer.floatChannelData?[0] else { return nil }
        pcm.withUnsafeBytes { raw in
            for index in 0..<frames {
                channel[index] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32768
            }
        }
        buffer.frameLength = AVAudioFrameCount(frames)
        return buffer
    }

    // MARK: Callbacks built outside the main actor (see HybridVoiceProvider)

    nonisolated private static func sendTap(converter: AVAudioConverter, send: @escaping @Sendable (Data) -> Void) -> AVAudioNodeTapBlock {
        return { buffer, _ in
            nonisolated(unsafe) let buffer = buffer
            let ratio = sendFormat.sampleRate / buffer.format.sampleRate
            let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 16
            guard let output = AVAudioPCMBuffer(pcmFormat: sendFormat, frameCapacity: capacity) else { return }
            nonisolated(unsafe) var isConsumed = false
            var error: NSError?
            converter.convert(to: output, error: &error) { _, status in
                if isConsumed {
                    status.pointee = .noDataNow
                    return nil
                }
                isConsumed = true
                status.pointee = .haveData
                return buffer
            }
            guard error == nil, output.frameLength > 0, let samples = output.int16ChannelData?[0] else { return }
            send(Data(bytes: samples, count: Int(output.frameLength) * 2))
        }
    }

    nonisolated private static func text(of message: URLSessionWebSocketTask.Message) -> String? {
        switch message {
        case .string(let text): text
        case .data(let data): String(decoding: data, as: UTF8.self)
        @unknown default: nil
        }
    }

    nonisolated private static func sentBlock(_ failed: @escaping @MainActor () -> Void) -> @Sendable (Error?) -> Void {
        { error in if error != nil { Task { @MainActor in failed() } } }
    }

    nonisolated private static func playedBlock(_ done: @escaping @MainActor () -> Void) -> @Sendable (AVAudioPlayerNodeCompletionCallbackType) -> Void {
        { _ in Task { @MainActor in done() } }
    }

    nonisolated private static func timerBlock(_ tick: @escaping @MainActor () -> Void) -> @Sendable (Timer) -> Void {
        { _ in Task { @MainActor in tick() } }
    }
}

enum LiveError: Error, CustomStringConvertible {
    case notConnected, microphoneDenied, microphoneUnavailable, setupRefused, echoCancellationUnavailable

    var description: String {
        switch self {
        case .notConnected: "Connect Google Drive in Settings > Integrations"
        case .microphoneDenied: "Allow Clicksy to use the microphone in System Settings > Privacy & Security > Microphone"
        case .microphoneUnavailable: "Clicksy couldn't open the microphone. Check your input device in System Settings > Sound"
        case .echoCancellationUnavailable:
            "This Mac's microphone can't cancel echo, so Gemini Live would hear itself. Use Hybrid in Settings > Voice"
        case .setupRefused: "Gemini Live didn't start. Try again, or switch to Hybrid in Settings > Voice"
        }
    }
}
