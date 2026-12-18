import AppKit
import phOSKit
import SwiftUI

/// Floating talk panel, 340 pt wide, beside the widget's corner on the screen side (DESIGN section 3)
@MainActor
final class TalkPanelController: NSObject, NSWindowDelegate {
    static let width: CGFloat = 340
    static let height: CGFloat = 460

    private let panel: KeyablePanel
    private let placement: () -> (corner: WidgetCorner, screen: NSRect)?
    var onClose: (() -> Void)?

    init(talk: TalkModel, app: AppModel, voice: VoiceController, whatsapp: WhatsAppCenter, openSettings: @escaping () -> Void,
         placement: @escaping () -> (corner: WidgetCorner, screen: NSRect)?) {
        self.placement = placement
        panel = KeyablePanel(contentRect: NSRect(x: 0, y: 0, width: Self.width, height: Self.height),
                             styleMask: [.titled, .closable, .fullSizeContentView, .nonactivatingPanel], backing: .buffered, defer: true)
        super.init()
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        // The header carries its own close button, so the traffic lights would only push the header down
        for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { panel.standardWindowButton(button)?.isHidden = true }
        panel.isMovableByWindowBackground = true
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.delegate = self
        panel.contentView = NSHostingView(rootView: TalkView(talk: talk, app: app, voice: voice, close: { [weak self] in self?.close() }, openSettingsAction: openSettings).environment(whatsapp))
    }

    var isVisible: Bool { panel.isVisible }

    func show() {
        if !panel.isVisible { position() }
        NSApp.activate()
        panel.makeKeyAndOrderFront(nil)
    }

    func close() {
        panel.orderOut(nil)
        onClose?()
    }

    func windowWillClose(_ notification: Notification) {
        onClose?()
    }

    /// Above a bottom corner, below a top corner, on the widget's screen; kept fully on screen
    private func position() {
        guard let (corner, screen) = placement(), !screen.isEmpty else { return }
        let size = panel.frame.size, margin = FloatingWidget.margin, gap: CGFloat = 12
        let x = corner.isLeft ? screen.minX + margin : screen.maxX - margin - size.width
        let y = corner.isTop ? screen.maxY - margin - FloatingWidget.size - gap - size.height
            : screen.minY + margin + FloatingWidget.size + gap
        panel.setFrameOrigin(NSPoint(x: max(screen.minX, min(x, screen.maxX - size.width)),
                                     y: max(screen.minY, min(y, screen.maxY - size.height))))
    }
}

/// A non-activating panel still has to take key status, or the question field could not be typed into
final class KeyablePanel: NSPanel {
    override var canBecomeKey: Bool { true }

    override func cancelOperation(_ sender: Any?) {
        (delegate as? TalkPanelController)?.close()
    }
}
