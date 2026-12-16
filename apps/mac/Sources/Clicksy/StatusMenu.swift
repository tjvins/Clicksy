import AppKit
import SwiftUI

/// Menu bar item and its menu (DESIGN section 2). Talk and Reload stay disabled until Google is connected
@MainActor
final class StatusMenu: NSObject, NSMenuDelegate {
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let menu = NSMenu()
    private let launchAtLoginItem = NSMenuItem(title: "Launch at Login", action: #selector(toggleLaunchAtLogin), keyEquivalent: "")
    private let openSettings: () -> Void

    init(openSettings: @escaping () -> Void) {
        self.openSettings = openSettings
        super.init()
        statusItem.button?.image = MenuBarIcon.make()
        buildMenu()
        statusItem.menu = menu
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        launchAtLoginItem.state = LaunchAtLogin.isEnabled ? .on : LaunchAtLogin.needsApproval ? .mixed : .off
    }

    private func buildMenu() {
        menu.delegate = self
        menu.minimumWidth = 300

        let header = NSMenuItem()
        let headerView = NSHostingView(rootView: MenuHeaderView())
        headerView.frame = NSRect(x: 0, y: 0, width: 300, height: 52)
        header.view = headerView
        menu.addItem(header)
        menu.addItem(.separator())

        let talk = NSMenuItem(title: "Talk", action: nil, keyEquivalent: " ")
        talk.keyEquivalentModifierMask = [.option]
        talk.isEnabled = false
        menu.addItem(talk)

        let reload = NSMenuItem(title: "Reload Google Data", action: nil, keyEquivalent: "")
        reload.isEnabled = false
        menu.addItem(reload)
        menu.addItem(.separator())

        launchAtLoginItem.target = self
        menu.addItem(launchAtLoginItem)

        let settings = NSMenuItem(title: "Settings…", action: #selector(showSettings), keyEquivalent: ",")
        settings.target = self
        menu.addItem(settings)
        menu.addItem(.separator())

        menu.addItem(NSMenuItem(title: "Quit Clicksy", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        menu.autoenablesItems = false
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
    alert.messageText = "Clicksy couldn't change Launch at Login"
    alert.informativeText = "\(error.localizedDescription) Move Clicksy to your Applications folder and try again."
    alert.runModal()
}

private struct MenuHeaderView: View {
    var body: some View {
        HStack(spacing: 10) {
            BrandLogo(size: 30)
            VStack(alignment: .leading, spacing: 2) {
                Text("Clicksy").font(.system(size: 13, weight: .semibold))
                HStack(spacing: 5) {
                    Circle().fill(Color.secondary).frame(width: 7, height: 7)
                    Text("Google Drive not connected")
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                }
            }
            Spacer()
        }
        .padding(.horizontal, 14)
        .frame(width: 300, height: 52)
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
