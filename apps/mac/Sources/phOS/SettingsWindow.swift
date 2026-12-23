import AppKit
import SwiftUI

/// Settings window with toolbar tabs (DESIGN section 2 and 3: opens at 920 x 540, resizable, titled by the selected tab)
@MainActor
final class SettingsWindowController: NSWindowController {
    init(model: AppModel, voice: VoiceController, routine: RoutineSettings, lock: AppLock, talk: TalkModel, whatsapp: WhatsAppCenter, team: TeamModel) {
        let tabs = NSTabViewController()
        tabs.tabStyle = .toolbar
        for tab in SettingsTab.allCases {
            let page = NSHostingController(rootView: tab.view(model, voice, routine, lock, talk, whatsapp, team))
            page.title = tab.title
            let item = NSTabViewItem(viewController: page)
            item.label = tab.title
            item.image = NSImage(systemSymbolName: tab.symbol, accessibilityDescription: tab.title)
            tabs.addTabViewItem(item)
        }
        let window = NSWindow(contentViewController: tabs)
        window.styleMask = [.titled, .closable, .miniaturizable, .resizable]
        window.toolbarStyle = .preference
        window.setContentSize(NSSize(width: 920, height: 540))
        window.contentMinSize = NSSize(width: 760, height: 420)
        window.isReleasedWhenClosed = false
        // Reopened on another desktop, Settings comes to the current one instead of staying on the Space it was left on
        window.collectionBehavior = [.moveToActiveSpace]
        window.center()
        super.init(window: window)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("SettingsWindowController is created in code only")
    }
}

enum SettingsTab: CaseIterable {
    case general, voice, integrations, privacy, account

    var title: String {
        switch self {
        case .general: "General"
        case .voice: "Voice"
        case .integrations: "Integrations"
        case .privacy: "Privacy & Security"
        case .account: "Account"
        }
    }

    var symbol: String {
        switch self {
        case .general: "gearshape"
        case .voice: "waveform"
        case .integrations: "square.grid.2x2"
        case .privacy: "lock.shield"
        case .account: "person.crop.circle"
        }
    }

    @MainActor @ViewBuilder
    func view(_ model: AppModel, _ voice: VoiceController, _ routine: RoutineSettings, _ lock: AppLock, _ talk: TalkModel, _ whatsapp: WhatsAppCenter, _ team: TeamModel) -> some View {
        switch self {
        case .general: GeneralTab(routine: routine)
        case .voice: VoiceTab(voice: voice)
        case .integrations: IntegrationsTab(model: model, whatsapp: whatsapp, team: team)
        case .privacy: PrivacyTab(model: model, lock: lock, talk: talk)
        case .account: AccountTab(model: model)
        }
    }
}
