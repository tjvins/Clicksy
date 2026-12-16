import AppKit
import SwiftUI

/// The floating lens widget, 112 pt, bottom right, 24 pt from the edges (DESIGN section 3). Shown by default, hideable
@MainActor
final class FloatingWidget {
    static let size: CGFloat = 112
    static let margin: CGFloat = 24

    private let panel: NSPanel

    init(talk: TalkModel, voice: VoiceController, onClick: @escaping () -> Void, onHide: @escaping () -> Void) {
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: Self.size, height: Self.size),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .floating
        panel.isMovableByWindowBackground = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.contentView = NSHostingView(rootView: WidgetView(talk: talk, voice: voice, onClick: onClick, onHide: onHide))
    }

    func show() {
        if !panel.isVisible, let screen = NSScreen.main?.visibleFrame {
            panel.setFrameOrigin(NSPoint(x: screen.maxX - Self.margin - Self.size, y: screen.minY + Self.margin))
        }
        panel.orderFrontRegardless()
    }

    func hide() { panel.orderOut(nil) }
}

private struct WidgetView: View {
    let talk: TalkModel
    let voice: VoiceController
    let onClick: () -> Void
    let onHide: () -> Void
    @State private var pulse = false

    private enum Look { case idle, listening, thinking, speaking, error }

    private var look: Look {
        switch talk.status {
        case .listening: .listening
        case .thinking: .thinking
        case .speaking: .speaking
        case .failed: .error
        case .idle: voice.isListening ? .listening : .idle
        }
    }

    var body: some View {
        ZStack {
            Circle().fill(ringColor.opacity(look == .idle ? 0 : 0.25))
                .frame(width: 104, height: 104)
                .scaleEffect(pulse && look != .idle && look != .listening ? 1.0 : 0.9)
            Circle().strokeBorder(ringColor, lineWidth: look == .idle ? 0 : 3).frame(width: 92, height: 92)
            BrandLogo(size: 84).shadow(color: .black.opacity(0.25), radius: 6, y: 3)
            if look == .thinking {
                ProgressView().controlSize(.small).offset(y: 34)
            }
            // Listening shows the owner's voice instead of a pulse
            if look == .listening {
                VoiceBars { voice.inputLevel }
                    .padding(.horizontal, 6).padding(.vertical, 3)
                    .background(Capsule().fill(.background))
                    .offset(y: 38)
            }
        }
        .frame(width: FloatingWidget.size, height: FloatingWidget.size)
        .contentShape(Circle())
        .onTapGesture(perform: onClick)
        .contextMenu {
            Button("Talk", action: onClick)
            Button("Hide widget", action: onHide)
        }
        // Animates only while active, so the idle widget costs no CPU
        .onChange(of: look == .idle, initial: true) { _, isIdle in
            if isIdle {
                withAnimation(.default) { pulse = false }
            } else {
                withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { pulse = true }
            }
        }
        .accessibilityElement()
        .accessibilityLabel("Clicksy, \(accessibilityState). Click to talk")
        .accessibilityAddTraits(.isButton)
    }

    private var ringColor: Color {
        switch look {
        case .idle: .clear
        case .listening: Theme.accent
        case .thinking: .secondary
        case .speaking: Theme.successText
        case .error: Theme.danger
        }
    }

    private var accessibilityState: String {
        switch look {
        case .idle: "idle"
        case .listening: "listening"
        case .thinking: "thinking"
        case .speaking: "speaking"
        case .error: "needs attention"
        }
    }
}
