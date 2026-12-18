import AppKit
import phOSKit
import SwiftUI

/// The soft shutter click, made in code from two short decaying noise bursts (our own sound, so nothing to license;
/// about 5 KB). Silent when the Voice tab switch is off or while phOS is speaking
enum ShutterSound {
    /// How long the click lasts; the widget opens the microphone only after it, so the click is never heard as speech
    static let duration: TimeInterval = 0.06

    static var isOn: Bool {
        get { UserDefaults.standard.object(forKey: "shutterSound") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "shutterSound") }
    }

    @MainActor private static let sound: NSSound? = {
        let sound = NSSound(data: makeClickWAV())
        sound?.volume = 0.25
        return sound
    }()

    @MainActor static func play() {
        guard isOn, let sound else { return }
        sound.stop()
        sound.play()
    }

    private static func makeClickWAV() -> Data {
        let sampleRate = 44_100
        var seed: UInt32 = 0x2545F491
        func noise() -> Double {
            seed = seed &* 1_664_525 &+ 1_013_904_223
            return Double(seed >> 8) / Double(1 << 23) - 1
        }
        let length = Int(Double(sampleRate) * duration)
        let samples: [Int16] = (0..<length).map { i in
            let t = Double(i) / Double(sampleRate)
            // Blade close at 0 ms, reopen at 28 ms
            let first = exp(-t / 0.004)
            let second = t > 0.028 ? 0.6 * exp(-(t - 0.028) / 0.005) : 0
            return Int16(max(-1, min(1, noise() * (first + second))) * 30_000)
        }
        var data = Data()
        func append<Value: FixedWidthInteger>(_ value: Value) { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) } }
        let byteCount = UInt32(samples.count * 2)
        data.append(contentsOf: Array("RIFF".utf8)); append(36 + byteCount)
        data.append(contentsOf: Array("WAVEfmt ".utf8)); append(UInt32(16)); append(UInt16(1)); append(UInt16(1))
        append(UInt32(sampleRate)); append(UInt32(sampleRate * 2)); append(UInt16(2)); append(UInt16(16))
        data.append(contentsOf: Array("data".utf8)); append(byteCount)
        samples.forEach { append($0) }
        return data
    }
}

/// What the AppKit side tells the lens view: whether it can be seen at all, drag tilt and the appear trigger
@MainActor
@Observable
final class WidgetStage {
    var isOnScreen = false
    var tilt: Double = 0
    var appearCount = 0
    /// How far the lens leans toward the pointer, in points (SwiftUI axes); zero while nothing is tracked
    var gaze: CGSize = .zero
}

/// The floating lens widget, 112 pt, in a screen corner 24 pt from the edges (DESIGN section 3). Shown by default,
/// hideable; dragged, it snaps to the nearest corner and remembers it
@MainActor
final class FloatingWidget {
    nonisolated static let size = WidgetCorner.size
    nonisolated static let margin = WidgetCorner.margin

    private let panel: NSPanel
    private let stage = WidgetStage()
    private var observers: [NSObjectProtocol] = []
    private var grabOffset = NSPoint.zero
    private var lastMouseX: CGFloat = 0
    private var isScreenAsleep = false
    private var pointerMonitors: [Any] = []

    init(talk: TalkModel, voice: VoiceController, onClick: @escaping () -> Void, onHide: @escaping () -> Void, onDrop: @escaping ([URL]) -> Void) {
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: Self.size, height: Self.size),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .floating
        panel.isMovableByWindowBackground = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        let drag = WidgetDrag(began: { [weak self] in self?.beginDrag() }, moved: { [weak self] in self?.moveDrag() },
                              ended: { [weak self] in self?.endDrag() })
        panel.contentView = NSHostingView(rootView: WidgetView(talk: talk, voice: voice, stage: stage, drag: drag,
                                                               onClick: onClick, onHide: onHide, onDrop: onDrop))
        observeVisibility()
    }

    /// The corner and the screen it is on, for placing the talk panel beside the widget
    var placement: (corner: WidgetCorner, screen: NSRect) {
        (WidgetCorner.saved, (panel.screen ?? NSScreen.main)?.visibleFrame ?? .zero)
    }

    /// The display the widget was last dropped on, while it is still connected; otherwise the main display
    private static var savedScreen: NSScreen? {
        let saved = UserDefaults.standard.integer(forKey: "widgetScreen")
        return NSScreen.screens.first { number(of: $0) == saved } ?? NSScreen.main
    }

    private static func number(of screen: NSScreen) -> Int {
        (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.intValue ?? 0
    }

    func show() {
        if !panel.isVisible {
            snap(to: WidgetCorner.saved, on: Self.savedScreen, animated: false)
            stage.appearCount += 1
        }
        panel.orderFrontRegardless()
        updateOnScreen()
    }

    func hide() {
        panel.orderOut(nil)
        updateOnScreen()
    }

    /// Nothing animates while the widget is hidden, covered or the display sleeps
    private func observeVisibility() {
        let center = NotificationCenter.default, workspace = NSWorkspace.shared.notificationCenter
        observers.append(center.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: panel, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.updateOnScreen() }
        })
        for (name, asleep) in [(NSWorkspace.screensDidSleepNotification, true), (NSWorkspace.screensDidWakeNotification, false)] {
            observers.append(workspace.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.isScreenAsleep = asleep
                    self?.updateOnScreen()
                }
            })
        }
        // A display added or removed can leave the saved corner off screen
        observers.append(center.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.panel.isVisible else { return }
                self.snap(to: WidgetCorner.saved, on: self.panel.screen ?? NSScreen.main, animated: false)
            }
        })
    }

    private func updateOnScreen() {
        stage.isOnScreen = panel.isVisible && panel.occlusionState.contains(.visible) && !isScreenAsleep
        trackPointer(stage.isOnScreen)
    }

    /// The lens watches the pointer only while it can be seen. Mouse-moved monitors need no Accessibility permission
    /// (only key events do), and they stop the moment the widget is hidden, covered or the display sleeps
    private func trackPointer(_ isOn: Bool) {
        guard isOn == pointerMonitors.isEmpty else { return }
        guard isOn else {
            pointerMonitors.forEach(NSEvent.removeMonitor)
            pointerMonitors = []
            stage.gaze = .zero
            return
        }
        let global = NSEvent.addGlobalMonitorForEvents(matching: .mouseMoved) { [weak self] _ in
            MainActor.assumeIsolated { self?.updateGaze() }
        }
        let local = NSEvent.addLocalMonitorForEvents(matching: .mouseMoved) { [weak self] event in
            MainActor.assumeIsolated { self?.updateGaze() }
            return event
        }
        pointerMonitors = [global, local].compactMap { $0 }
    }

    /// Leans up to 2.5 pt toward the pointer, fully once it is 250 pt away; small changes are skipped so a moving
    /// mouse does not redraw the widget on every event
    private func updateGaze() {
        let mouse = NSEvent.mouseLocation
        let dx = mouse.x - panel.frame.midX, dy = mouse.y - panel.frame.midY
        let distance = hypot(dx, dy)
        let lean = distance < 1 ? 0 : 2.5 * min(1, distance / 250) / distance
        let gaze = CGSize(width: dx * lean, height: -dy * lean)
        guard abs(gaze.width - stage.gaze.width) > 0.2 || abs(gaze.height - stage.gaze.height) > 0.2 else { return }
        stage.gaze = gaze
    }

    private func beginDrag() {
        let mouse = NSEvent.mouseLocation
        grabOffset = NSPoint(x: mouse.x - panel.frame.minX, y: mouse.y - panel.frame.minY)
        lastMouseX = mouse.x
    }

    private func moveDrag() {
        let mouse = NSEvent.mouseLocation
        panel.setFrameOrigin(NSPoint(x: mouse.x - grabOffset.x, y: mouse.y - grabOffset.y))
        stage.tilt = max(-12, min(12, Double(mouse.x - lastMouseX) * 1.5))
        lastMouseX = mouse.x
    }

    private func endDrag() {
        stage.tilt = 0
        let center = NSPoint(x: panel.frame.midX, y: panel.frame.midY)
        let screen = NSScreen.screens.first { $0.frame.contains(center) } ?? panel.screen ?? NSScreen.main
        guard let frame = screen?.visibleFrame else { return }
        let corner = WidgetCorner.nearest(to: center, in: frame)
        WidgetCorner.saved = corner
        if let screen { UserDefaults.standard.set(Self.number(of: screen), forKey: "widgetScreen") }
        snap(to: corner, on: screen, animated: !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    }

    private func snap(to corner: WidgetCorner, on screen: NSScreen?, animated: Bool) {
        guard let frame = screen?.visibleFrame else { return }
        let target = NSRect(origin: corner.origin(in: frame), size: panel.frame.size)
        guard animated else { return panel.setFrame(target, display: true) }
        let panel = panel
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.25
            context.timingFunction = CAMediaTimingFunction(name: .easeOut)
            panel.animator().setFrame(target, display: true)
        }
    }
}

/// The drag callbacks; the window follows the mouse in screen coordinates, since the view moves with the window
private struct WidgetDrag {
    let began: () -> Void
    let moved: () -> Void
    let ended: () -> Void
}

/// Iris blades drawn as a disc with a turning hexagonal opening; `opening` 1 is fully open (nothing drawn)
private struct IrisShape: Shape {
    var opening: CGFloat

    var animatableData: CGFloat {
        get { opening }
        set { opening = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let center = CGPoint(x: rect.midX, y: rect.midY), radius = rect.width / 2
        let hole = radius * max(0, min(1, opening))
        guard hole < radius * 0.99 else { return Path() }
        let twist = (1 - opening) * .pi / 3
        let corners = (0..<6).map { i -> CGPoint in
            let angle = Double(i) * .pi / 3 + twist
            return CGPoint(x: center.x + hole * cos(angle), y: center.y + hole * sin(angle))
        }
        var path = Path(ellipseIn: rect)
        if hole > 0.5 { path.addLines(corners + [corners[0]]) }
        return path
    }
}

/// The blade edges: from each opening corner out to the rim
private struct IrisBladeLines: Shape {
    var opening: CGFloat

    var animatableData: CGFloat {
        get { opening }
        set { opening = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let center = CGPoint(x: rect.midX, y: rect.midY), radius = rect.width / 2
        let hole = radius * max(0, min(1, opening))
        guard hole < radius * 0.99 else { return Path() }
        let twist = (1 - opening) * .pi / 3
        var path = Path()
        for i in 0..<6 {
            let angle = Double(i) * .pi / 3 + twist
            path.move(to: CGPoint(x: center.x + hole * cos(angle), y: center.y + hole * sin(angle)))
            path.addLine(to: CGPoint(x: center.x + radius * cos(angle + 1.1), y: center.y + radius * sin(angle + 1.1)))
        }
        return path
    }
}

/// Three side-to-side shakes each time the value animates from n to n+1
private struct ShakeEffect: GeometryEffect {
    var travel: CGFloat = 5
    var progress: CGFloat

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func effectValue(size: CGSize) -> ProjectionTransform {
        ProjectionTransform(CGAffineTransform(translationX: travel * sin(progress * .pi * 6), y: 0))
    }
}

private struct WidgetView: View {
    let talk: TalkModel
    let voice: VoiceController
    let stage: WidgetStage
    let drag: WidgetDrag
    let onClick: () -> Void
    let onHide: () -> Void
    let onDrop: ([URL]) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// A file is being dragged over the lens (M14)
    @State private var isDropTargeted = false

    @State private var irisOpening: CGFloat = 1
    @State private var pressScale: CGFloat = 1
    @State private var flash = 0.0
    @State private var idleCue: IdleCue?
    @State private var idleDeck = IdleMoveDeck()
    @State private var isHovered = false
    @State private var hoverTurn = 0.0
    @State private var spotTurn = 0.0
    @State private var breathe = false
    @State private var shake: CGFloat = 0
    @State private var dotLit = true
    @State private var isDragStarted = false
    /// Resets on its own when the drag is cancelled without ending, so the widget still snaps to a corner
    @GestureState private var isDragActive = false

    /// The artwork drawn at 96 pt leaves room to grow on hover; the bottom dot is 990 px down assets/widget.png (1254 px)
    private static let logo: CGFloat = 96
    private static let geometry = LensGeometry(logo: logo)
    private static let lensDrop = geometry.lensDrop
    private static let ringDiameter = geometry.ring
    private static let irisDiameter = geometry.glass
    private static let dotDrop: CGFloat = logo * 363 / 1254

    private enum Look { case idle, listening, thinking, speaking, error }

    private var look: Look {
        if talk.isReadingDocument { return .thinking }
        return switch talk.status {
        case .listening: .listening
        case .thinking, .reading: .thinking
        case .speaking: .speaking
        case .failed: .error
        case .idle: voice.isListening ? .listening : voice.isSpeaking ? .speaking : .idle
        }
    }

    private var isAnimating: Bool { stage.isOnScreen && !reduceMotion }

    var body: some View {
        ZStack {
            BrandLogo(size: Self.logo).shadow(color: .black.opacity(0.25), radius: 6, y: 3)
            if look == .idle && isAnimating {
                IdleMoveLayer(cue: idleCue, gaze: stage.gaze, geometry: Self.geometry)
                    .animation(.spring(response: 0.5, dampingFraction: 0.7), value: stage.gaze)
            }
            lens.offset(y: Self.lensDrop)
            Circle().fill(.white).frame(width: Self.logo, height: Self.logo).opacity(flash).allowsHitTesting(false)
            if talk.hasSomethingWaiting {
                Circle().fill(Theme.danger).frame(width: 7, height: 7)
                    .shadow(color: Theme.danger, radius: 3)
                    .opacity(dotLit ? 1 : 0.15)
                    .offset(y: Self.dotDrop)
            }
        }
        .overlay {
            // The drop highlight: a full accent ring round the lens, so the owner sees the file will land
            if isDropTargeted {
                Circle().strokeBorder(Theme.accent, lineWidth: 3)
                    .shadow(color: Theme.accent, radius: 8)
                    .frame(width: Self.ringDiameter + 10, height: Self.ringDiameter + 10)
                    .offset(y: Self.lensDrop)
                    .allowsHitTesting(false)
            }
        }
        .scaleEffect(pressScale * ((isHovered || isDropTargeted) && !reduceMotion ? 1.05 : 1))
        .modifier(ShakeEffect(progress: shake))
        .rotation3DEffect(.degrees(reduceMotion ? 0 : stage.tilt), axis: (x: 0, y: 1, z: 0.3))
        .animation(.easeOut(duration: 0.15), value: stage.tilt)
        .animation(.easeOut(duration: 0.15), value: isHovered)
        .frame(width: FloatingWidget.size, height: FloatingWidget.size)
        .contentShape(Circle())
        .onTapGesture(perform: click)
        .gesture(DragGesture(minimumDistance: 3)
            .updating($isDragActive) { _, active, _ in active = true }
            .onChanged { _ in
                if !isDragStarted { isDragStarted = true; drag.began() }
                drag.moved()
            })
        .onChange(of: isDragActive) { _, active in
            guard !active, isDragStarted else { return }
            isDragStarted = false
            drag.ended()
        }
        .onHover { isHovered = $0 }
        .onDrop(of: [.fileURL], isTargeted: $isDropTargeted) { providers in
            let deliver = onDrop
            loadFileURLs(providers) { deliver($0) }
            return true
        }
        .animation(.easeOut(duration: 0.15), value: isDropTargeted)
        .help("Talk to phOS, or drop an invitation, payment screenshot or PDF here")
        .contextMenu {
            Button("Talk", action: click)
            Button("Hide widget", action: onHide)
        }
        // initial: the first show bumps the count before the deferred panel draws this view
        .onChange(of: stage.appearCount, initial: true) { appear() }
        .onChange(of: look, initial: true) { old, new in changeLook(from: old, to: new) }
        .onChange(of: talk.conversation.entries.last?.id) { _, _ in
            if talk.conversation.entries.last?.role == .assistant { shutter(sound: false) }
        }
        .onChange(of: isHovered && isAnimating, initial: true) { _, turning in
            stopLoop { hoverTurn = 0 }
            guard turning else { return }
            withAnimation(.linear(duration: 8).repeatForever(autoreverses: false)) { hoverTurn = 360 }
        }
        .onChange(of: look == .thinking && isAnimating, initial: true) { _, spinning in
            stopLoop { spotTurn = 0 }
            guard spinning else { return }
            withAnimation(.linear(duration: 1.2).repeatForever(autoreverses: false)) { spotTurn = 360 }
        }
        .onChange(of: look == .speaking && isAnimating, initial: true) { _, speaking in
            stopLoop { breathe = false }
            guard speaking else { return }
            withAnimation(.easeInOut(duration: 0.6).repeatForever(autoreverses: true)) { breathe = true }
        }
        .onChange(of: talk.hasSomethingWaiting && isAnimating, initial: true) { _, blinking in
            stopLoop { dotLit = true }
            guard blinking else { return }
            withAnimation(.easeInOut(duration: 0.7).repeatForever(autoreverses: true)) { dotLit = false }
        }
        // One idle move every 5 s while idle and seen, the first a few seconds after the widget shows (owner decision
        // 2026-12-16); the task sleeps in between, so nothing runs
        .task(id: look == .idle && isAnimating) {
            guard look == .idle, isAnimating else { return }
            var wait = Double.random(in: 3...5)
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(wait))
                guard !Task.isCancelled else { return }
                let move = idleDeck.next()
                idleCue = IdleCue(move: move, id: (idleCue?.id ?? 0) + 1)
                if move == .breathe {
                    withAnimation(.easeInOut(duration: 0.7)) { irisOpening = 0.8 }
                    try? await Task.sleep(for: .seconds(0.7))
                    withAnimation(.easeInOut(duration: 0.7)) { irisOpening = 1 }
                }
                wait = move.duration + 5
            }
        }
        .accessibilityElement()
        .accessibilityLabel("phOS, \(accessibilityState). Click to talk")
        .accessibilityAddTraits(.isButton)
    }

    private var lens: some View {
        ZStack {
            iris
            ring
        }
        .allowsHitTesting(false)
    }

    @ViewBuilder private var iris: some View {
        let shown = look == .listening && isAnimating
        ZStack {
            IrisShape(opening: irisOpening)
                .fill(RadialGradient(colors: [Color(red: 0.10, green: 0.11, blue: 0.24), Color(red: 0.04, green: 0.04, blue: 0.10)],
                                     center: .center, startRadius: 0, endRadius: Self.irisDiameter / 2),
                      style: FillStyle(eoFill: true))
            IrisBladeLines(opening: irisOpening).stroke(Color.white.opacity(0.18), lineWidth: 0.6)
        }
        .frame(width: Self.irisDiameter, height: Self.irisDiameter)
        .clipShape(Circle())
        .overlay {
            // Listening opens the iris wider with the owner's voice, sampled only while listening is on screen
            if shown {
                TimelineView(.animation(minimumInterval: 1 / 20)) { _ in
                    IrisShape(opening: 0.55 + 0.45 * CGFloat(min(1, voice.inputLevel * 4)))
                        .fill(Color(red: 0.04, green: 0.04, blue: 0.10), style: FillStyle(eoFill: true))
                        .frame(width: Self.irisDiameter, height: Self.irisDiameter)
                        .clipShape(Circle())
                        .animation(.easeOut(duration: 0.1), value: voice.inputLevel)
                }
            }
        }
    }

    private var ring: some View {
        let color = ringColor
        // The hover glow sits on the artwork's own neon ring, so it is wider and whiter than the ring to be seen at all
        let width: CGFloat = 3
        return ZStack {
            Circle().strokeBorder(look == .idle ? Color.white.opacity(0.85) : color, lineWidth: width)
                .opacity(ringOpacity)
                .shadow(color: color.opacity(0.9), radius: look == .idle ? 10 : look == .speaking && breathe ? 8 : 4)
                .shadow(color: color, radius: look == .idle ? 4 : 0)
            if look == .idle && isHovered && isAnimating {
                Circle().strokeBorder(AngularGradient(colors: [Theme.accent, .clear, Theme.accent], center: .center), lineWidth: 2)
                    .rotationEffect(.degrees(hoverTurn))
            }
            if look == .thinking && isAnimating {
                Circle().trim(from: 0, to: 0.1)
                    .stroke(Color.white, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .shadow(color: .white, radius: 4)
                    .padding(1.5)
                    .rotationEffect(.degrees(spotTurn - 90))
            }
        }
        .frame(width: Self.ringDiameter, height: Self.ringDiameter)
    }

    private var ringOpacity: Double {
        switch look {
        case .idle: isHovered ? 0.8 : 0
        case .speaking: reduceMotion ? 1 : (breathe ? 1 : 0.55)
        default: 1
        }
    }

    private var ringColor: Color {
        switch look {
        case .idle: Theme.accent
        case .listening: Theme.accent
        case .thinking: .white.opacity(0.75)
        case .speaking: Theme.successText
        case .error: Theme.danger
        }
    }

    private var accessibilityState: String {
        switch look {
        case .idle: talk.hasSomethingWaiting ? "something waiting" : "idle"
        case .listening: "listening"
        case .thinking: talk.isReadingDocument ? "reading a document" : "thinking"
        case .speaking: "speaking"
        case .error: "needs attention"
        }
    }

    /// Never a click sound over Live or Full Jarvis speech; with a sound, listening starts once the click has finished
    private func click() {
        let sound = !voice.isSpeaking && ShutterSound.isOn
        shutter(sound: sound)
        guard sound else { return onClick() }
        Task {
            try? await Task.sleep(for: .seconds(ShutterSound.duration + 0.04))
            onClick()
        }
    }

    /// A repeating animation keeps running after a plain assignment, so it is replaced by a zero-length one
    private func stopLoop(_ change: () -> Void) {
        withAnimation(.linear(duration: 0), change)
    }

    /// Press to 92% and spring back, iris snaps shut and open, short white flash
    private func shutter(sound: Bool) {
        if sound { ShutterSound.play() }
        guard isAnimating else { return }
        withAnimation(.easeIn(duration: 0.06)) {
            pressScale = 0.92
            irisOpening = 0
            flash = 0.35
        }
        Task {
            try? await Task.sleep(for: .seconds(0.07))
            withAnimation(.spring(response: 0.3, dampingFraction: 0.55)) { pressScale = 1 }
            withAnimation(.easeOut(duration: 0.18)) { irisOpening = 1 }
            withAnimation(.easeOut(duration: 0.25)) { flash = 0 }
        }
    }

    private func appear() {
        guard !reduceMotion else { return }
        stopLoop { irisOpening = 0 }
        // Opened on the next pass, after the closed iris has been drawn, or SwiftUI would see no change to animate
        Task {
            await Task.yield()
            withAnimation(.easeOut(duration: 0.4)) { irisOpening = 1 }
        }
    }

    private func changeLook(from old: Look, to new: Look) {
        guard new == .error, old != .error, isAnimating else { return }
        // Each whole step is one shake that ends at rest, so counting up repeats it every time
        withAnimation(.linear(duration: 0.4)) { shake += 1 }
    }
}

/// The file URLs of a drop, delivered on the main actor once every provider has answered; a provider that is not a
/// file is left out, so a dropped text snippet becomes an empty list and is refused
@MainActor
func loadFileURLs(_ providers: [NSItemProvider], then deliver: @escaping @MainActor ([URL]) -> Void) {
    let files = providers.filter { $0.canLoadObject(ofClass: URL.self) }
    guard !files.isEmpty else { return deliver([]) }
    let collector = DroppedURLs(expected: files.count, deliver: deliver)
    for provider in files {
        _ = provider.loadObject(ofClass: URL.self) { url, _ in
            Task { @MainActor in collector.add(url) }
        }
    }
}

@MainActor
private final class DroppedURLs {
    private var remaining: Int
    private var urls: [URL] = []
    private let deliver: @MainActor ([URL]) -> Void

    init(expected: Int, deliver: @escaping @MainActor ([URL]) -> Void) {
        remaining = expected
        self.deliver = deliver
    }

    func add(_ url: URL?) {
        if let url, url.isFileURL { urls.append(url) }
        remaining -= 1
        if remaining == 0 { deliver(urls) }
    }
}
