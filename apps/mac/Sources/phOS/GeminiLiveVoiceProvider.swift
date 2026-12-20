import OSLog
import AVFoundation
import phOSKit

/// Gemini Live mode: the owner's voice streams to Gemini Live through the Tools service's relay (`/v1/live/socket`),
/// which counts the session's microphone time; tool calls run through `/v1/tools/:name`; both sides arrive as transcription text.
/// No audio is stored. The microphone runs only while listening, and `shutdown` (panel closed) ends the session.
/// Echo cancellation keeps phOS from hearing itself, so the owner can talk over a reply and Gemini stops
@MainActor
final class GeminiLiveVoiceProvider: NSObject, VoiceProvider {
    let modeName = "Gemini Live"
    var onEvent: ((VoiceEvent) -> Void)?

    private let tools: () -> ToolsClient?
    private let isAudioWanted: () -> Bool
    /// Text read aloud outside a Live turn (the morning briefing, answers to typed questions)
    private let synthesizer = AVSpeechSynthesizer()

    private var socket: URLSessionWebSocketTask?
    /// The session's fence nonce from the relay, sent with each tool call
    private var nonce: String?
    /// The one connection in progress, shared by prepare and Talk so a click mid-connect never opens a second session
    private var connecting: Task<Void, Error>?
    private let gate = MicGate()
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var isMicrophoneOn = false
    /// prepare() awaits the network; the panel may close meanwhile, and the microphone must then stay off (hard rule)
    private var isPanelOpen = false
    private var turn = LiveTurn()
    private var queuedBuffers = 0
    private var isTurnComplete = true
    private var isSpeaking = false
    /// Set when the owner stops a reply locally; Gemini's remaining audio for that turn is dropped
    private var isDiscardingReply = false
    /// Bumped when a session closes and on every new connection, so callbacks from an ended session do nothing
    private var session = 0
    /// An idle session is kept this long after the panel closes, so reopening the panel reuses it instead of opening another
    /// (the relay allows 5 opens a minute); the microphone is off throughout, so an idle session uses no Live time
    private static let lingerSeconds: TimeInterval = 120
    private var lingerTimer: Timer?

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
        if engine == nil { try startAudio() }
        // Listening starts now; speech is held on this Mac until the session is ready, so Talk never waits on the network
        gate.setSending(true)
        isMicrophoneOn = true
        // Gemini ends each turn itself; the microphone stays open until Stop or the panel closes (owner decision 2026-12-16)
        onEvent?(.listening(true))
        guard socket == nil else { return }
        do {
            try await connectOnce()
        } catch {
            gate.setSending(false)
            isMicrophoneOn = false
            onEvent?(.listening(false))
            throw error
        }
    }

    func stopListening() {
        guard isMicrophoneOn else { return }
        isMicrophoneOn = false
        gate.setSending(false)
        send(LiveProtocol.audioStreamEnd)
        onEvent?(.listening(false))
    }

    func speak(_ text: String) {
        let utterance = SpeakingVoice.makeUtterance(text)
        synthesizer.speak(utterance)
    }

    func interrupt() {
        synthesizer.stopSpeaking(at: .immediate)
        player?.stop()
        queuedBuffers = 0
        if !isTurnComplete { isDiscardingReply = true }
        if isSpeaking { speechEnded() }
    }

    /// Connects to Gemini Live when the panel opens (no audio is sent until Talk), so Talk only has to start the microphone
    /// The microphone starts here too (owner decision, S1): audio reaches Gemini only once Talk opens the gate,
    /// so Talk is instant. macOS shows its microphone dot while the panel is open
    func prepare() async {
        lingerTimer?.invalidate()
        lingerTimer = nil
        isPanelOpen = true
        // Disconnected since the panel last closed: a kept session belonged to that account
        guard tools() != nil else { return closeSession() }
        do {
            if socket == nil { try await connectOnce() }
            // Closed mid-connect: shutdown found no socket to linger on, so this new session gets the linger timer now
            guard isPanelOpen else { return scheduleLingerClose() }
            if engine == nil { try startAudio() }
        } catch {
            // Recovered: Talk connects and starts the microphone again, and shows its own error to the owner
        }
    }

    var inputLevel: Float { gate.level }

    /// The panel closed: the microphone and audio stop now. An idle session lingers for reuse; one mid-reply is closed,
    /// so the rest of that reply can never land in the next, fresh panel
    func shutdown() {
        isPanelOpen = false
        let canLinger = socket != nil && isTurnComplete && !isMicrophoneOn
        gate.setSending(false)
        synthesizer.stopSpeaking(at: .immediate)
        let wasListening = isMicrophoneOn
        isMicrophoneOn = false
        turn = LiveTurn()
        reportWorking()
        queuedBuffers = 0
        stopAudio()
        if isSpeaking { speechEnded() }
        if wasListening { onEvent?(.listening(false)) }
        guard canLinger else { return closeSession() }
        scheduleLingerClose()
    }

    private func scheduleLingerClose() {
        lingerTimer?.invalidate()
        lingerTimer = Timer.scheduledTimer(withTimeInterval: Self.lingerSeconds, repeats: false, block: Self.timerBlock { [weak self] in self?.closeSession() })
    }

    func endSession() {
        shutdown()
        closeSession()
    }

    private func closeSession() {
        lingerTimer?.invalidate()
        lingerTimer = nil
        session += 1
        gate.setSocket(nil)
        connecting?.cancel()
        connecting = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        nonce = nil
    }

    // MARK: Session

    nonisolated private static let log = Logger(subsystem: "com.clicksy.mac", category: "live")

    /// The relay passes on Google's close code and reason, which say why a session was refused (model, setup); never audio
    nonisolated private static func logRefusal(_ socket: URLSessionWebSocketTask, _ error: Error) {
        let reason = socket.closeReason.map { String(decoding: $0, as: UTF8.self) } ?? ""
        // Domain and code only: a URLError's description holds the request, kept out of the log
        let failure = error as NSError
        log.error("live setup refused: close \(socket.closeCode.rawValue, privacy: .public) \(String(reason.prefix(200)), privacy: .public) domain \(failure.domain, privacy: .public) code \(failure.code, privacy: .public)")
    }

    private func connectOnce() async throws {
        if let connecting { return try await connecting.value }
        let task = Task { try await connect() }
        connecting = task
        defer { if connecting == task { connecting = nil } }
        try await task.value
    }

    private func connect() async throws {
        guard let tools = tools() else { throw LiveError.notConnected }
        session += 1
        let current = session
        let request = try await tools.liveSocketRequest()
        guard current == session else { throw CancellationError() }
        let socket = URLSession.shared.webSocketTask(with: request)
        socket.resume()
        let nonce: String
        do {
            // The relay sends the session's nonce, then Gemini's setupComplete; nothing is streamed before both
            guard case .session(let sessionNonce)? = Self.text(of: try await socket.receive()).map(LiveProtocol.parse)?.first,
                  Self.text(of: try await socket.receive()).map(LiveProtocol.parse)?.contains(.setupComplete) == true else {
                throw LiveError.setupRefused
            }
            nonce = sessionNonce
            guard current == session else { throw CancellationError() }
        } catch let error as LiveError {
            Self.logRefusal(socket, error)
            socket.cancel(with: .normalClosure, reason: nil)
            throw error
        } catch is CancellationError {
            socket.cancel(with: .normalClosure, reason: nil)
            throw CancellationError()
        } catch {
            Self.logRefusal(socket, error)
            socket.cancel(with: .normalClosure, reason: nil)
            throw LiveProtocol.refusal(status: (socket.response as? HTTPURLResponse)?.statusCode, error: error) ?? LiveError.setupRefused
        }
        self.socket = socket
        gate.setSocket(socket)
        self.nonce = nonce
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
                case .failure where socket.closeCode.rawValue == LiveProtocol.limitCloseCode:
                    self.limitReached()
                case .failure:
                    self.sessionEnded(message: "The Gemini Live session ended. Press Talk to start a new one")
                }
            }
        }
    }

    private func handle(_ event: LiveServerEvent) {
        switch event {
        case .session, .setupComplete:
            break
        case .ownerWords(let words):
            if let answered = turn.heardOwner(words) { onEvent?(.exchange(answered)) }
            onEvent?(.userTranscript(turn.question, isFinal: false))
        case .phosWords(let words):
            turn.heardphOS(words)
            onEvent?(.assistantTranscript(turn.answer))
        case .audio(let pcm):
            isTurnComplete = false
            turn.phosSpoke()
            if !isDiscardingReply { play(pcm) }
        case .toolCalls(let calls):
            turn.toolCallsStarted(calls.count)
            calls.forEach { call in Task { await self.run(call) } }
        case .interrupted:
            player?.stop()
            queuedBuffers = 0
            isTurnComplete = true
            isDiscardingReply = false
            if isSpeaking { speechEnded() }
            if let exchange = turn.interrupted() { onEvent?(.exchange(exchange)) }
        case .turnComplete:
            // Sent as soon as Gemini calls a tool too: the turn waits for its reply after the tools
            if turn.endsOnTurnComplete { finishTurn() }
        case .goingAway:
            sessionEnded(message: "The Gemini Live session reached its time limit. Press Talk to continue")
        }
        reportWorking()
    }

    /// The panel shows "Checking your sheets…" from Gemini's tool call until its reply starts
    private var wasWorking = false
    private func reportWorking() {
        guard turn.isWaitingForTools != wasWorking else { return }
        wasWorking = turn.isWaitingForTools
        onEvent?(.working(wasWorking))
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
        defer {
            if current == session, turnNumber == turn.number { turn.toolCallAnswered() }
        }
        // Gemini waits for every call's answer, so each one gets a response, an error if need be
        guard call.hasSafeName else {
            return send(LiveProtocol.toolResponse(id: call.id, name: call.name, response: .object(["error": .string("No such tool. Use only the declared tools.")])))
        }
        guard let tools = tools(), let nonce else {
            return send(LiveProtocol.toolResponse(id: call.id, name: call.name, response: LiveProtocol.modelResponse(for: LiveError.notConnected)))
        }
        let response: JSONValue
        do {
            guard !ChangeTools.names.contains(call.name) else {
                // A change is only proposed: the card shows it and the owner's Confirm button is the only way it is written
                guard !turn.hasChange(inTurn: turnNumber) else {
                    return send(LiveProtocol.toolResponse(id: call.id, name: call.name, response: LiveProtocol.oneChangeAtATime))
                }
                let reply = try await tools.proposeChange(call.name, args: .object(call.args), liveNonce: nonce)
                guard current == session else { return }
                guard let planned = reply.args else { throw ToolsError.malformedResponse("propose: no arguments for Live") }
                try turn.add(reply.plan, tool: call.name, args: planned, toTurn: turnNumber)
                return send(LiveProtocol.toolResponse(id: call.id, name: call.name, response: LiveProtocol.modelResponse(for: reply)))
            }
            let reply = try await tools.runTool(call.name, input: call.args, liveNonce: nonce)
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
            sessionEnded(message: "phOS lost its connection to Gemini Live. Press Talk to start again")
        })
    }

    private func sessionEnded(message: String) {
        // Google ends sessions on its own (time limit, dropped connection); while the owner is talking, a new one opens
        // without a word and the microphone keeps listening, its speech held until the new session is ready
        if isMicrophoneOn { return reconnect(failure: message) }
        // A session opened ahead of Talk that Google closes while unused is not the owner's problem: Talk reconnects
        let wasInUse = socket != nil && (isMicrophoneOn || !isTurnComplete || isSpeaking)
        shutdown()
        closeSession()
        if wasInUse { onEvent?(.failed(message)) }
    }

    /// The relay ended the session at its Live time limit: reconnecting would only be refused, so the owner is told
    private func limitReached() {
        shutdown()
        closeSession()
        onEvent?(.failed("This Gemini Live conversation reached its time limit. Press Talk to start a new one"))
    }

    private func reconnect(failure message: String) {
        player?.stop()
        queuedBuffers = 0
        isTurnComplete = true
        isDiscardingReply = false
        if isSpeaking { speechEnded() }
        if let exchange = turn.interrupted() { onEvent?(.exchange(exchange)) }
        turn = LiveTurn()
        reportWorking()
        closeSession()
        Task {
            do {
                try await connectOnce()
            } catch is CancellationError {
                // The panel closed or another start replaced this one
            } catch {
                shutdown()
                closeSession()
                onEvent?(.failed(message))
            }
        }
    }

    // MARK: Audio

    private func startAudio() throws {
        let engine = self.engine ?? AVAudioEngine()
        if self.engine == nil {
            // Echo cancellation: without it Gemini would hear its own reply and interrupt itself, so Live does not start
            // The output chain must exist before voice processing is switched on, or engine.start fails with -10875 (found in S1)
            _ = engine.mainMixerNode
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
        // Echo cancellation gives several channels (7 on a MacBook) and AVAudioConverter turns that downmix into silence,
        // so channel 0, the cleaned voice, is copied out first and only mono is converted (found in S1)
        guard inputFormat.commonFormat == .pcmFormatFloat32,
              let mono = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: inputFormat.sampleRate, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: mono, to: Self.sendFormat) else { throw LiveError.microphoneUnavailable }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1600, format: inputFormat, block: Self.sendTap(mono: mono, converter: converter, gate: gate))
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

    nonisolated private static func sendTap(mono: AVAudioFormat, converter: AVAudioConverter, gate: MicGate) -> AVAudioNodeTapBlock {
        return { input, _ in
            guard let voice = input.floatChannelData?[0], input.frameLength > 0 else { return }
            var sum: Float = 0
            for index in 0..<Int(input.frameLength) { sum += voice[index] * voice[index] }
            // Nothing leaves this Mac until Talk opens the gate
            guard gate.heard(level: (sum / Float(input.frameLength)).squareRoot()),
                  let monoBuffer = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: input.frameLength) else { return }
            monoBuffer.frameLength = input.frameLength
            monoBuffer.floatChannelData?[0].update(from: voice, count: Int(input.frameLength))
            nonisolated(unsafe) let buffer = monoBuffer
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
            gate.deliver(LiveProtocol.audio(Data(bytes: samples, count: Int(output.frameLength) * 2)))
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
        case .microphoneDenied: "Allow phOS to use the microphone in System Settings > Privacy & Security > Microphone"
        case .microphoneUnavailable: "phOS couldn't open the microphone. Check your input device in System Settings > Sound"
        case .echoCancellationUnavailable:
            "This Mac's microphone can't cancel echo, so Gemini Live would hear itself. Use Hybrid in Settings > Voice"
        case .setupRefused: "Gemini Live didn't start. Try again, or switch to Hybrid in Settings > Voice"
        }
    }
}

/// Shared with the audio thread: whether Talk is on (audio reaches Gemini only then), the open session, and the voice
/// level that drives the listening bars
private final class MicGate: Sendable {
    private struct State {
        var isSending = false
        var socket: URLSessionWebSocketTask?
        var level: Float = 0
        /// Speech captured after Talk but before the session is ready (connecting or reconnecting), in memory only
        var pending: [String] = []
    }

    /// About 15 seconds of microphone chunks; older speech is dropped first if a connection takes longer
    private static let pendingLimit = 450

    private let state = OSAllocatedUnfairLock(uncheckedState: State())

    var level: Float { state.withLock { $0.level } }

    func setSending(_ isOn: Bool) {
        state.withLock { current in
            current.isSending = isOn
            if !isOn {
                current.level = 0
                current.pending = []
            }
        }
    }

    /// A ready session first receives the speech held while it connected, in order, so Talk never waits on the network
    func setSocket(_ socket: URLSessionWebSocketTask?) {
        state.withLockUnchecked { current in
            current.socket = socket
            guard let socket else { return }
            current.pending.forEach { socket.send(.string($0)) { _ in } }
            current.pending = []
        }
    }

    /// Audio thread: records the level and says whether Talk is on (audio is prepared only then)
    func heard(level: Float) -> Bool {
        state.withLockUnchecked { current in
            current.level = current.isSending ? level : 0
            return current.isSending
        }
    }

    /// Audio thread: sends a chunk now, or holds it until the session is ready. Sent under the lock to keep the order
    func deliver(_ message: String) {
        state.withLockUnchecked { current in
            guard current.isSending else { return }
            guard let socket = current.socket else {
                current.pending.append(message)
                if current.pending.count > Self.pendingLimit { current.pending.removeFirst() }
                return
            }
            socket.send(.string(message)) { _ in }
        }
    }
}
