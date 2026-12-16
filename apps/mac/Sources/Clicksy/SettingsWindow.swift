import AppKit
import SwiftUI

/// Settings window with toolbar tabs (DESIGN section 2 and 3: about 920 x 660, tabs centred)
@MainActor
final class SettingsWindowController: NSWindowController {
    init() {
        let tabs = NSTabViewController()
        tabs.tabStyle = .toolbar
        for tab in SettingsTab.allCases {
            let item = NSTabViewItem(viewController: NSHostingController(rootView: tab.view))
            item.label = tab.title
            item.image = NSImage(systemSymbolName: tab.symbol, accessibilityDescription: tab.title)
            tabs.addTabViewItem(item)
        }
        let window = NSWindow(contentViewController: tabs)
        window.styleMask = [.titled, .closable, .miniaturizable]
        window.toolbarStyle = .preference
        window.setContentSize(NSSize(width: 920, height: 660))
        window.isReleasedWhenClosed = false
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
    var view: some View {
        switch self {
        case .general: GeneralTab()
        case .voice:
            EmptyTab(title: "Voice", symbol: "waveform",
                     headline: "Choose how Clicksy listens and speaks",
                     detail: "Voice modes appear here once Google Drive is connected.")
        case .integrations:
            EmptyTab(title: "Integrations", symbol: "square.grid.2x2",
                     headline: "Google Drive not connected",
                     detail: "Connect Google Drive so Clicksy can read the sheets you pick. Nothing else in your Drive is opened.")
        case .privacy:
            EmptyTab(title: "Privacy & Security", symbol: "lock.shield",
                     headline: "Your studio data stays in Google Sheets",
                     detail: "Touch ID, history and sign-out controls appear here once Google Drive is connected.")
        case .account:
            EmptyTab(title: "Account", symbol: "person.crop.circle",
                     headline: "Not signed in",
                     detail: "Your Google account shows here after you connect Google Drive in Integrations.")
        }
    }
}
