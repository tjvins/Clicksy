import AppKit
import SwiftUI

/// Menu bar item and its menu (DESIGN section 2). Talk and Reload stay disabled until Google is connected
@MainActor
final class StatusMenu: NSObject, NSMenuDelegate {
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let menu = NSMenu()
    private let launchAtLoginItem = NSMenuItem(title: "Launch at Login", action: #selector(toggleLaunchAtLogin), keyEquivalent: "")
    private let reloadItem = NSMenuItem(title: "Reload Google Data", action: #selector(reload), keyEquivalent: "")
    private let talkItem = NSMenuItem(title: "Talk", action: #selector(talk), keyEquivalent: " ")
    private let model: AppModel
    private let openSettings: () -> Void
    private let toggleTalk: () -> Void

    init(model: AppModel, openSettings: @escaping () -> Void, toggleTalk: @escaping () -> Void) {
        self.model = model
        self.openSettings = openSettings
        self.toggleTalk = toggleTalk
        super.init()
        statusItem.button?.image = MenuBarIcon.make()
        buildMenu()
        statusItem.menu = menu
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        launchAtLoginItem.state = LaunchAtLogin.isEnabled ? .on : LaunchAtLogin.needsApproval ? .mixed : .off
        reloadItem.isEnabled = model.isConnected && !model.isSyncing
        talkItem.isEnabled = model.isConnected
    }

    private func buildMenu() {
        menu.delegate = self
        menu.minimumWidth = 300

        let header = NSMenuItem()
        let headerView = NSHostingView(rootView: MenuHeaderView(model: model))
        headerView.frame = NSRect(x: 0, y: 0, width: 300, height: 52)
        header.view = headerView
        menu.addItem(header)
        menu.addItem(.separator())

        // ⌥Space itself is the global Carbon hotkey; the menu only shows it
        talkItem.keyEquivalentModifierMask = [.option]
        talkItem.target = self
        menu.addItem(talkItem)

        reloadItem.target = self
        menu.addItem(reloadItem)
        menu.addItem(.separator())

        launchAtLoginItem.target = self
        menu.addItem(launchAtLoginItem)

        let settings = NSMenuItem(title: "Settings…", action: #selector(showSettings), keyEquivalent: ",")
        settings.target = self
        menu.addItem(settings)
        menu.addItem(.separator())

        menu.addItem(NSMenuItem(title: "Quit phOS", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        menu.autoenablesItems = false
    }

    @objc private func talk() {
        toggleTalk()
    }

    @objc private func reload() {
        Task { await model.syncNow() }
    }

    @objc private func showSettings() {
        openSettings()
    }

    @objc private func toggleLaunchAtLogin() {
        do {
            try LaunchAtLogin.setEnabled(!(LaunchAtLogin.isEnabled || LaunchAtLogin.needsApproval))
        } catch {
            presentLaunchAtLoginError(error)
        }
    }
}

@MainActor
func presentLaunchAtLoginError(_ error: Error) {
    let alert = NSAlert()
    alert.messageText = "phOS couldn't change Launch at Login"
    alert.informativeText = "\(error.localizedDescription) Move phOS to your Applications folder and try again."
    alert.runModal()
}

private struct MenuHeaderView: View {
    let model: AppModel

    var body: some View {
        HStack(spacing: 10) {
            BrandLogo(size: 30)
            VStack(alignment: .leading, spacing: 2) {
                Text("phOS").font(.system(size: 13, weight: .semibold))
                HStack(spacing: 5) {
                    Circle().fill(statusColor).frame(width: 7, height: 7)
                    Text(statusText)
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                }
            }
            Spacer()
        }
        .padding(.horizontal, 14)
        .frame(width: 300, height: 52)
    }

    private var statusText: String {
        if model.isSettingUp { return "Reading your studio folder…" }
        if !model.remapTabs.isEmpty { return model.settings?.folder == nil ? "Sheets changed. Choose your studio folder" : "A sheet changed. Reading it again…" }
        if model.isSyncing { return "Syncing Google data…" }
        switch model.connection {
        case .connected: return model.syncError == nil ? syncedText(model.lastSync) : "Last sync failed"
        case .waitingForSignIn: return "Waiting for Google sign-in"
        case .failed: return "Google connection needs attention"
        case .notConfigured, .notConnected: return "Google Drive not connected"
        }
    }

    private var statusColor: Color {
        if !model.remapTabs.isEmpty || model.syncError != nil { return Theme.warningText }
        if case .failed = model.connection { return Theme.danger }
        return model.isConnected ? Theme.successText : .secondary
    }
}

struct BrandLogo: View {
    let size: CGFloat

    var body: some View {
        Group {
            if let image = Bundle.main.image(forResource: "widget") {
                Image(nsImage: image).resizable().interpolation(.high)
            } else {
                Circle().fill(Theme.accent)
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true)
    }
}
