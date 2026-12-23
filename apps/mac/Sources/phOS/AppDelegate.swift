import AppKit
import phOSKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let model = AppModel()
    private let lock = AppLock()
    private lazy var talk = TalkModel(app: model, authorizeChange: { [lock] in await lock.authorizeChange() })
    private var statusMenu: StatusMenu?
    private lazy var settingsWindow = SettingsWindowController(model: model, voice: voice, routine: routine.settings, lock: lock, talk: talk, whatsapp: whatsapp, team: team)
    private lazy var team = TeamModel(app: model, authorizeChange: { [lock] in await lock.authorizeChange() })
    private lazy var routine = DailyRoutine(app: model, talk: talk, openPanel: { [weak self] speak in self?.showBriefing(speak: speak) },
                                              markWaiting: { [weak self] in
                                                  guard let self, !talkPanel.isVisible else { return }
                                                  talk.hasSomethingWaiting = true
                                              })
    private lazy var voice = VoiceController(providers: [
        .hybrid: HybridVoiceProvider(),
        .jarvis: HybridVoiceProvider(modeName: "Full Jarvis"),
        .live: GeminiLiveVoiceProvider(tools: { [model] in model.tools }, isAudioWanted: { VoiceController.isSpokenRepliesOn }),
    ], talk: talk)
    private lazy var talkPanel = TalkPanelController(talk: talk, app: model, voice: voice, whatsapp: whatsapp, openSettings: { [weak self] in self?.showSettings() },
                                                     placement: { [weak self] in self?.widget.placement })
    private lazy var widget = FloatingWidget(talk: talk, voice: voice, onClick: { [weak self] in self?.talkByVoice() },
                                             onHide: { WidgetPreference.isShown = false },
                                             onDrop: { [weak self] urls in self?.readDropped(urls) })
    private lazy var whatsapp = WhatsAppCenter(tools: { [model] in model.tools }, isConnected: { [model] in model.isConnected })
    private var hotKey: HotKey?
    private var widgetObserver: NSObjectProtocol?

    func applicationDidFinishLaunching(_ notification: Notification) {
        // The microphone is used only while the panel is open; each opening starts a fresh conversation (owner decision, S1)
        talkPanel.onClose = { [weak self] in
            self?.voice.shutdown()
            self?.talk.clearHistory()
            self?.talk.hasSomethingWaiting = false
        }
        hotKey = HotKey { [weak self] in self?.talkByVoice() }
        updateWidget()
        widgetObserver = NotificationCenter.default.addObserver(forName: WidgetPreference.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.updateWidget() }
        }
        model.onDisconnect = { [weak self] in
            // A lingering Live session belongs to the old account; the next sign-in must never reuse it
            self?.voice.endSession()
            self?.talk.clearAll()
            self?.routine.reset()
            self?.whatsapp.reset()
            self?.team.reset()
        }
        model.onSync = { [weak self] in
            guard let self, let briefing = await talk.refreshBriefing() else { return }
            await routine.checkReminders(briefing: briefing)
        }
        Task { await model.syncAfterLaunch() }
        routine.start()
        whatsapp.start()
        lock.onLock = { [weak self] in
            guard let self else { return }
            voice.endSession()
            if talkPanel.isVisible { talkPanel.close() }
            settingsWindow.close()
        }
        lock.isInUse = { [weak self] in
            guard let self else { return false }
            return talkPanel.isVisible && (voice.isListening || voice.isSpeaking)
        }
        lock.start()
        statusMenu = StatusMenu(model: model, openSettings: { [weak self] in self?.showSettings() },
                                toggleTalk: { [weak self] in self?.toggleTalk() })
    }

    private func toggleTalk() {
        guard !talkPanel.isVisible else { return talkPanel.close() }
        Task { if await lock.unlock(), !talkPanel.isVisible { openTalk() } }
    }

    /// The briefing card in the talk panel, already fetched by the routine; read aloud only when chosen in General
    private func showBriefing(speak: Bool) {
        // Locked: the 9:00 briefing waits behind the lock instead of opening over it
        guard !(lock.isRequired && lock.isLocked) else { return }
        talk.hasSomethingWaiting = false
        if !talkPanel.isVisible {
            voice.panelOpened()
            talk.prepareJarvis()
            talkPanel.show()
        }
        guard speak, let briefing = talk.briefing else { return }
        voice.speak(BriefingPresenter.present(briefing.result).spokenSummary)
    }

    /// ⌥Space and the widget: open the panel, greet the owner and listen; pressed while phOS speaks, it stops speaking first
    private func talkByVoice() {
        if voice.isSpeaking { voice.stopSpeaking() }
        if voice.isListening { return voice.toggleListening() }
        Task {
            guard await lock.unlock() else { return }
            let isOpening = !talkPanel.isVisible
            if isOpening { openTalk() }
            guard model.isConnected else { return }
            if isOpening { voice.greetThenListen() } else { voice.startListening() }
        }
    }

    /// A file dropped on the lens opens the panel, where the reading and its confirmation card show
    private func readDropped(_ urls: [URL]) {
        Task {
            guard await lock.unlock() else { return }
            if !talkPanel.isVisible { openTalk() }
            await talk.readDocument(urls)
        }
    }

    private func openTalk() {
        talk.hasSomethingWaiting = false
        voice.panelOpened()
        talk.prepareJarvis()
        talkPanel.show()
        Task { await talk.refreshBriefing() }
    }

    private func updateWidget() {
        if WidgetPreference.isShown { widget.show() } else { widget.hide() }
    }

    private func showSettings() {
        Task {
            guard await lock.unlock() else { return }
            presentSettings()
        }
    }

    /// phOS is a menu bar app, so macOS may refuse NSApp.activate() when Settings is chosen from the menu bar;
    /// makeKeyAndOrderFront alone then left the window behind the frontmost app. orderFrontRegardless puts it in front either way
    private func presentSettings() {
        guard let window = settingsWindow.window else { return }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.orderFrontRegardless()
        NSApp.activate()
        window.makeKey()
    }
}
