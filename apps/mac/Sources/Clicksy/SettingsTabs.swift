import SwiftUI

struct SettingsPage<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(title).font(.system(size: 17, weight: .semibold))
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 24)
            .padding(.vertical, 20)
        }
        .frame(minWidth: 920, minHeight: 600)
    }
}

struct SettingsCard<Content: View>: View {
    let title: String
    let description: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13, weight: .semibold))
                Text(description).font(.system(size: 12)).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Theme.headerTint)
            Divider()
            content
        }
        .background(Theme.card)
        .clipShape(RoundedRectangle(cornerRadius: 11))
        .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Theme.border))
    }
}

struct GeneralTab: View {
    @State private var launchAtLogin = LaunchAtLogin.isEnabled

    var body: some View {
        SettingsPage(title: "General") {
            SettingsCard(title: "Startup", description: "How Clicksy starts with your Mac") {
                Toggle(isOn: $launchAtLogin) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Launch at Login").font(.system(size: 13))
                        Text(LaunchAtLogin.needsApproval
                             ? "Allow Clicksy in System Settings > General > Login Items"
                             : "Clicksy opens in the menu bar when you log in")
                            .font(.system(size: 12)).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .toggleStyle(.switch)
                .tint(Theme.accent)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
            }
            .frame(maxWidth: 440, alignment: .leading)
        }
        .onAppear { launchAtLogin = LaunchAtLogin.isEnabled }
        .onChange(of: launchAtLogin) { _, enabled in update(enabled) }
    }

    private func update(_ enabled: Bool) {
        guard enabled != LaunchAtLogin.isEnabled else { return }
        do {
            try LaunchAtLogin.setEnabled(enabled)
        } catch {
            presentLaunchAtLoginError(error)
        }
        launchAtLogin = LaunchAtLogin.isEnabled
    }
}

/// Empty state for a tab whose content needs Google Drive (built from M2 on)
struct EmptyTab: View {
    let title: String
    let symbol: String
    let headline: String
    let detail: String

    var body: some View {
        SettingsPage(title: title) {
            HStack(spacing: 14) {
                ZStack {
                    RoundedRectangle(cornerRadius: 10).fill(Theme.accentSoft)
                    Image(systemName: symbol)
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(Theme.accentSoftText)
                }
                .frame(width: 40, height: 40)
                .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(headline).font(.system(size: 13, weight: .semibold))
                        Text("Not connected")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 8).padding(.vertical, 2)
                            .background(Capsule().fill(Theme.neutralPill))
                    }
                    Text(detail).font(.system(size: 12)).foregroundStyle(.secondary)
                }
                Spacer()
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
            .background(Theme.card)
            .clipShape(RoundedRectangle(cornerRadius: 11))
            .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Theme.border))
        }
    }
}
