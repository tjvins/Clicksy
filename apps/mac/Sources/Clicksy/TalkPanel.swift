import AppKit
import SwiftUI

/// Floating talk panel, 340 pt wide, above the widget at the bottom right (DESIGN section 3)
@MainActor
final class TalkPanelController: NSObject, NSWindowDelegate {
    static let width: CGFloat = 340
    static let height: CGFloat = 460

    private let panel: KeyablePanel
    var onClose: (() -> Void)?

    init(talk: TalkModel, app: AppModel, voice: VoiceController, openSettings: @escaping () -> Void) {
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
        panel.contentView = NSHostingView(rootView: TalkView(talk: talk, app: app, voice: voice, close: { [weak self] in self?.close() }, openSettingsAction: openSettings))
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

    private func position() {
        guard let screen = NSScreen.main?.visibleFrame else { return }
        let aboveWidget = screen.minY + FloatingWidget.margin + FloatingWidget.size + 12
        panel.setFrameOrigin(NSPoint(x: screen.maxX - FloatingWidget.margin - Self.width, y: aboveWidget))
    }
}

/// A non-activating panel still has to take key status, or the question field could not be typed into
final class KeyablePanel: NSPanel {
    override var canBecomeKey: Bool { true }

    override func cancelOperation(_ sender: Any?) {
        (delegate as? TalkPanelController)?.close()
    }
}
