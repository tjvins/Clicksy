import AppKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let model = AppModel()
    private lazy var talk = TalkModel(app: model)
    private var statusMenu: StatusMenu?
    private lazy var settingsWindow = SettingsWindowController(model: model, voice: voice)
    private lazy var voice = VoiceController(provider: HybridVoiceProvider(), talk: talk)
    private lazy var talkPanel = TalkPanelController(talk: talk, app: model, voice: voice, openSettings: { [weak self] in self?.showSettings() })
    private lazy var widget = FloatingWidget(talk: talk, voice: voice, onClick: { [weak self] in self?.talkByVoice() },
                                             onHide: { WidgetPreference.isShown = false })
    private var hotKey: HotKey?
    private var widgetObserver: NSObjectProtocol?

    func applicationDidFinishLaunching(_ notification: Notification) {
        // The microphone is used only while the panel is open
        talkPanel.onClose = { [weak self] in self?.voice.shutdown() }
        hotKey = HotKey { [weak self] in self?.talkByVoice() }
        updateWidget()
        widgetObserver = NotificationCenter.default.addObserver(forName: WidgetPreference.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.updateWidget() }
        }
        model.onDisconnect = { [weak self] in self?.talk.clearAll() }
        model.onSync = { [weak self] in await self?.talk.refreshBriefing() }
        statusMenu = StatusMenu(model: model, openSettings: { [weak self] in self?.showSettings() },
                                toggleTalk: { [weak self] in self?.toggleTalk() })
    }

    private func toggleTalk() {
        guard !talkPanel.isVisible else { return talkPanel.close() }
        openTalk()
    }

    /// ⌥Space and the widget: open the panel and listen; pressed while Clicksy speaks, it stops speaking first
    private func talkByVoice() {
        if voice.isSpeaking { voice.stopSpeaking() }
        if voice.isListening { return voice.toggleListening() }
        if !talkPanel.isVisible { openTalk() }
        guard model.isConnected else { return }
        voice.startListening()
    }

    private func openTalk() {
        voice.panelOpened()
        talkPanel.show()
        Task { await talk.refreshBriefing() }
    }

    private func updateWidget() {
        if WidgetPreference.isShown { widget.show() } else { widget.hide() }
    }

    private func showSettings() {
        NSApp.activate()
        settingsWindow.showWindow(nil)
        settingsWindow.window?.makeKeyAndOrderFront(nil)
    }
}
