import SwiftUI

/// The idle moves the lens takes turns doing, one every 15-30 s (owner decision 2026-12-16). Breathing closes the
/// widget's own iris, so WidgetView runs that one; the layer below adds the mic glow to it
enum IdleMove: CaseIterable {
    case focusHunt, glint, zoomPull, breathe, wink, sparkle, soundWave

    /// How long the move runs, so the next one is timed from its end
    var duration: Double {
        switch self {
        case .focusHunt: 1.6
        case .glint: 1.1
        case .zoomPull: 1.8
        case .breathe: 1.4
        case .wink: 1.1
        case .sparkle: 1.6
        case .soundWave: 1.8
        }
    }
}

/// Deals the moves in a shuffled order and never repeats one until every move has run, so the lens does not do the
/// same thing twice in a row
struct IdleMoveDeck {
    private var remaining: [IdleMove] = []
    private var last: IdleMove?

    mutating func next() -> IdleMove {
        if remaining.isEmpty {
            remaining = IdleMove.allCases.shuffled()
            if remaining.last == last { remaining.swapAt(0, remaining.count - 1) }
        }
        let move = remaining.removeLast()
        last = move
        return move
    }
}

/// One run of a move; a new id restarts the layer's animation even when the same move comes round again
struct IdleCue: Equatable {
    let move: IdleMove
    let id: Int
}

/// Sizes measured from assets/widget.png (1254 px): lens centre 645 px down, iris radius 265, mic pupil radius 135
struct LensGeometry {
    let logo: CGFloat

    var lensDrop: CGFloat { logo * 18 / 1254 }
    var glass: CGFloat { logo * 530 / 1254 }
    var pupil: CGFloat { logo * 270 / 1254 }
    var ring: CGFloat { logo * 720 / 1254 }
    /// The lens centre as an anchor inside the logo frame, for turning and zooming the glass around it
    var anchor: UnitPoint { UnitPoint(x: 0.5, y: 645 / 1254) }
}

/// A disc or ring centred on the lens, drawn in the logo's frame; `inner` 0 is a full disc
private struct LensBand: Shape {
    let inner: CGFloat
    let outer: CGFloat
    let drop: CGFloat

    func path(in rect: CGRect) -> Path {
        let center = CGPoint(x: rect.midX, y: rect.midY + drop)
        var path = Path(ellipseIn: CGRect(x: center.x - outer / 2, y: center.y - outer / 2, width: outer, height: outer))
        if inner > 0 { path.addEllipse(in: CGRect(x: center.x - inner / 2, y: center.y - inner / 2, width: inner, height: inner)) }
        return path
    }
}

/// A four-pointed star, the sparkle and the flare at the end of the glint
private struct Twinkle: Shape {
    func path(in rect: CGRect) -> Path {
        let c = CGPoint(x: rect.midX, y: rect.midY), r = rect.width / 2, waist = r * 0.18
        var path = Path()
        path.move(to: CGPoint(x: c.x, y: c.y - r))
        path.addQuadCurve(to: CGPoint(x: c.x + r, y: c.y), control: CGPoint(x: c.x + waist, y: c.y - waist))
        path.addQuadCurve(to: CGPoint(x: c.x, y: c.y + r), control: CGPoint(x: c.x + waist, y: c.y + waist))
        path.addQuadCurve(to: CGPoint(x: c.x - r, y: c.y), control: CGPoint(x: c.x - waist, y: c.y + waist))
        path.addQuadCurve(to: CGPoint(x: c.x, y: c.y - r), control: CGPoint(x: c.x - waist, y: c.y - waist))
        return path
    }
}

/// The four autofocus brackets round the lens, like a camera's focus point locking on
private struct FocusBrackets: Shape {
    func path(in rect: CGRect) -> Path {
        let arm = rect.width * 0.18
        var path = Path()
        for (corner, dx, dy) in [(CGPoint(x: rect.minX, y: rect.minY), 1.0, 1.0), (CGPoint(x: rect.maxX, y: rect.minY), -1.0, 1.0),
                                 (CGPoint(x: rect.minX, y: rect.maxY), 1.0, -1.0), (CGPoint(x: rect.maxX, y: rect.maxY), -1.0, -1.0)] {
            path.move(to: CGPoint(x: corner.x + arm * dx, y: corner.y))
            path.addLine(to: corner)
            path.addLine(to: CGPoint(x: corner.x, y: corner.y + arm * dy))
        }
        return path
    }
}

/// Copies of the artwork's glass drawn over it, so the iris blades can turn and zoom while the mic stays upright,
/// plus the effects each idle move adds. Shown only while the widget is idle and seen
struct IdleMoveLayer: View {
    let cue: IdleCue?
    /// How far the mic pupil leans toward the pointer, in points
    let gaze: CGSize
    let geometry: LensGeometry

    @State private var isBladesMoving = false
    @State private var turn = 0.0
    @State private var zoom: CGFloat = 1
    @State private var blur: CGFloat = 0
    @State private var brackets = 0.0
    @State private var bracketScale: CGFloat = 1.3
    @State private var glint: CGFloat = -1
    @State private var flare = 0.0
    @State private var micGlow = 0.0
    /// Left and right eye, 1 open and 0.1 shut
    @State private var eyeOpen: [CGFloat] = [1, 1]
    @State private var sparkles = [0.0, 0.0, 0.0]
    @State private var waves: [CGFloat] = [0, 0, 0]

    /// Sparkles sit just outside the neon ring: angle in degrees, distance as a share of the logo, size in points
    private static let sparkleSpots: [(angle: Double, reach: CGFloat, size: CGFloat)] = [(-60, 0.36, 9), (150, 0.37, 7), (35, 0.38, 6)]

    var body: some View {
        let g = geometry
        ZStack {
            if isBladesMoving {
                BrandLogo(size: g.logo)
                    .mask { LensBand(inner: g.pupil, outer: g.glass, drop: g.lensDrop).fill(style: FillStyle(eoFill: true)) }
                    .rotationEffect(.degrees(turn), anchor: g.anchor)
                    .scaleEffect(zoom, anchor: g.anchor)
                    .blur(radius: blur)
                    .mask { LensBand(inner: 0, outer: g.glass, drop: g.lensDrop) }
            }
            BrandLogo(size: g.logo)
                .mask { LensBand(inner: 0, outer: g.pupil, drop: g.lensDrop) }
                .offset(gaze)
                .scaleEffect(zoom, anchor: g.anchor)
                .blur(radius: blur)
                .mask { LensBand(inner: 0, outer: g.glass, drop: g.lensDrop) }
            effects
        }
        .frame(width: g.logo, height: g.logo)
        .allowsHitTesting(false)
        // The eyes blink once every 2 s on their own, skipped while a wink holds one eye shut (owner decision 2026-12-16)
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled, eyeOpen == [1, 1] else { continue }
                await blink()
            }
        }
        .task(id: cue?.id) {
            guard let cue else { return }
            await play(cue.move)
        }
    }

    private var effects: some View {
        let g = geometry
        return ZStack {
            // A shine on the glass that drifts with the gaze, so leaning reads as looking
            Ellipse().fill(.white.opacity(0.22)).frame(width: g.pupil * 0.28, height: g.pupil * 0.16)
                .blur(radius: 1.2)
                .offset(x: -g.pupil * 0.22 + gaze.width * 1.6, y: -g.pupil * 0.26 + gaze.height * 1.6)
            Circle().fill(RadialGradient(colors: [.white.opacity(0.9), Theme.accent.opacity(0.5), .clear],
                                         center: .center, startRadius: 0, endRadius: g.pupil * 0.6))
                .frame(width: g.pupil * 1.2, height: g.pupil * 1.2)
                .opacity(micGlow)
                .blendMode(.screen)
            glintBand
            ForEach(0..<3, id: \.self) { i in
                Circle().strokeBorder(Theme.accent.opacity(0.9), lineWidth: 1.2)
                    .shadow(color: Theme.accent, radius: 2)
                    .frame(width: g.pupil * 0.5 + (g.ring - g.pupil * 0.5) * waves[i], height: g.pupil * 0.5 + (g.ring - g.pupil * 0.5) * waves[i])
                    .opacity(waves[i] == 0 ? 0 : Double(1 - waves[i]))
            }
            blinkingEyes
            FocusBrackets().stroke(.white, style: StrokeStyle(lineWidth: 1.6, lineCap: .round, lineJoin: .round))
                .shadow(color: Theme.accent, radius: 2)
                .frame(width: g.ring * 0.78, height: g.ring * 0.78)
                .scaleEffect(bracketScale)
                .opacity(brackets)
            ForEach(Self.sparkleSpots.indices, id: \.self) { i in
                let spot = Self.sparkleSpots[i], radians = spot.angle * .pi / 180
                Twinkle().fill(.white).shadow(color: Theme.accent, radius: 3)
                    .frame(width: spot.size, height: spot.size)
                    .scaleEffect(sparkles[i])
                    .rotationEffect(.degrees(sparkles[i] * 90))
                    .opacity(sparkles[i])
                    .offset(x: g.logo * spot.reach * cos(radians), y: g.logo * spot.reach * sin(radians))
            }
        }
        .offset(y: g.lensDrop)
    }

    /// A slanted streak of light that crosses the glass, ending in a small flare
    private var glintBand: some View {
        let g = geometry
        return ZStack {
            LinearGradient(colors: [.clear, .white.opacity(0.55), .clear], startPoint: .leading, endPoint: .trailing)
                .frame(width: g.glass * 0.22, height: g.glass * 1.6)
                .rotationEffect(.degrees(25))
                .offset(x: glint * g.glass * 0.75)
                .frame(width: g.glass, height: g.glass)
                .clipShape(Circle())
            Twinkle().fill(.white).shadow(color: .white, radius: 2)
                .frame(width: 10, height: 10)
                .scaleEffect(flare)
                .opacity(flare)
                .offset(x: g.glass * 0.28, y: -g.glass * 0.28)
        }
        .blendMode(.screen)
    }

    /// Two eyes over the mic, shown whenever the widget is idle (owner decision 2026-12-16): the pupil is darkened
    /// behind them so the mic does not show through
    private var blinkingEyes: some View {
        let g = geometry, eye = g.pupil * 0.16
        return ZStack {
            Circle().fill(RadialGradient(colors: [Color(red: 0.12, green: 0.13, blue: 0.30), Color(red: 0.08, green: 0.09, blue: 0.22)],
                                         center: .center, startRadius: 0, endRadius: g.pupil * 0.45))
                .frame(width: g.pupil * 0.9, height: g.pupil * 0.9)
            HStack(spacing: eye * 0.9) {
                ForEach(0..<2, id: \.self) { i in
                    Capsule().fill(.white).frame(width: eye, height: eye * 1.7)
                        .scaleEffect(x: 1, y: eyeOpen[i], anchor: .center)
                        .shadow(color: Theme.accent, radius: 2)
                }
            }
        }
        .offset(gaze)
    }

    private func play(_ move: IdleMove) async {
        switch move {
        case .focusHunt: await huntFocus()
        case .glint: await sweepGlint()
        case .zoomPull: await pullZoom()
        case .breathe: await glowMic()
        case .wink: await wink()
        case .sparkle: await twinkle()
        case .soundWave: await sendWaves()
        }
    }

    private func step(_ seconds: Double, _ animation: Animation, _ change: () -> Void) async {
        withAnimation(animation, change)
        try? await Task.sleep(for: .seconds(seconds))
    }

    /// Blades turn one way, overshoot back, settle; the glass blurs and snaps sharp, then the brackets lock on
    private func huntFocus() async {
        isBladesMoving = true
        await step(0.35, .easeInOut(duration: 0.35)) { turn = 22; blur = 1.4 }
        await step(0.3, .easeInOut(duration: 0.3)) { turn = -10; blur = 0.8 }
        await step(0.2, .easeOut(duration: 0.2)) { turn = 0; blur = 0; brackets = 1; bracketScale = 1 }
        await step(0.12, .linear(duration: 0.08)) { brackets = 0.3 }
        await step(0.25, .linear(duration: 0.08)) { brackets = 1 }
        await step(0.3, .easeIn(duration: 0.3)) { brackets = 0 }
        bracketScale = 1.3
        isBladesMoving = false
    }

    private func sweepGlint() async {
        await step(0.7, .easeInOut(duration: 0.7)) { glint = 1 }
        await step(0.2, .spring(response: 0.25, dampingFraction: 0.5)) { flare = 1 }
        await step(0.25, .easeIn(duration: 0.25)) { flare = 0 }
        glint = -1
    }

    /// The glass zooms in while the blades turn, like a zoom lens moving, then comes back
    private func pullZoom() async {
        isBladesMoving = true
        await step(0.8, .easeInOut(duration: 0.8)) { zoom = 1.1; turn = 30 }
        try? await Task.sleep(for: .seconds(0.15))
        await step(0.8, .easeInOut(duration: 0.8)) { zoom = 1; turn = 0 }
        isBladesMoving = false
    }

    /// Runs alongside the iris breathing that WidgetView draws
    private func glowMic() async {
        await step(0.7, .easeInOut(duration: 0.7)) { micGlow = 0.7 }
        await step(0.7, .easeInOut(duration: 0.7)) { micGlow = 0 }
    }

    private func blink() async {
        await step(0.08, .easeIn(duration: 0.08)) { eyeOpen = [0.1, 0.1] }
        await step(0.12, .easeOut(duration: 0.12)) { eyeOpen = [1, 1] }
    }

    /// One eye shuts, holds a moment and opens, the other stays open
    private func wink() async {
        let side = Int.random(in: 0...1)
        await step(0.15, .easeIn(duration: 0.15)) { eyeOpen[side] = 0.1 }
        try? await Task.sleep(for: .seconds(0.4))
        await step(0.2, .spring(response: 0.25, dampingFraction: 0.5)) { eyeOpen[side] = 1 }
    }

    private func twinkle() async {
        // Staggered so each star is up for 0.5 s and the next one appears 0.25 s after the last
        let show = Animation.spring(response: 0.35, dampingFraction: 0.55), hide = Animation.easeIn(duration: 0.3)
        await step(0.25, show) { sparkles[0] = 1 }
        await step(0.25, show) { sparkles[1] = 1 }
        withAnimation(hide) { sparkles[0] = 0 }
        await step(0.25, show) { sparkles[2] = 1 }
        await step(0.25, hide) { sparkles[1] = 0 }
        await step(0.6, hide) { sparkles[2] = 0 }
    }

    private func sendWaves() async {
        for i in waves.indices {
            withAnimation(.easeOut(duration: 1.1).delay(Double(i) * 0.3)) { waves[i] = 1 }
        }
        try? await Task.sleep(for: .seconds(1.8))
        withAnimation(.linear(duration: 0)) { waves = [0, 0, 0] }
    }
}
