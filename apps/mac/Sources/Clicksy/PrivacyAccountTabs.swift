import AppKit
import ClicksyKit
import SwiftUI
import UniformTypeIdentifiers

struct PrivacyTab: View {
    @Bindable var model: AppModel
    @Bindable var lock: AppLock
    let talk: TalkModel
    @State private var isConfirmingSignOut = false
    @State private var isConfirmingRemove = false

    var body: some View {
        SettingsPage(title: "Privacy & Security") {
            HStack(alignment: .top, spacing: 14) {
                lockCard
                historyCard
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            localCopyCard
            accessCard
        }
        .confirmationDialog("Sign out everywhere?", isPresented: $isConfirmingSignOut) {
            Button("Sign out everywhere", role: .destructive) { Task { await model.signOutEverywhere() } }
        } message: {
            Text("Clicksy stops working on every Mac and in Claude and ChatGPT until you sign in again. Your sheets are not changed.")
        }
        .confirmationDialog("Remove all Clicksy data from this Mac?", isPresented: $isConfirmingRemove) {
            Button("Remove from this Mac", role: .destructive) { Task { await model.removeAllData() } }
        } message: {
            Text("Saved answers, the studio copy, history, your sign-in and settings on this Mac are deleted. Your Google Sheets stay as they are.")
        }
    }

    private var lockCard: some View {
        SettingsCard(title: "App lock", description: "Ask for Touch ID or your Mac password before Clicksy opens") {
            VStack(alignment: .leading, spacing: 0) {
                Toggle(isOn: Binding(get: { lock.isRequired }, set: { wanted in Task { await lock.setRequired(wanted) } })) {
                    rowText("Require Touch ID", detail: "Before the talk panel or Settings open after a lock")
                }
                .toggleStyle(.switch).tint(Theme.accent)
                .padding(.horizontal, 16).padding(.vertical, 10)
                Divider().padding(.leading, 16)
                HStack {
                    rowText("Lock after idle", detail: "Also locks when your screen locks or sleeps")
                    Picker("Lock after idle", selection: $lock.lockAfter) {
                        ForEach(LockAfterIdle.allCases, id: \.self) { Text($0.title).tag($0) }
                    }
                    .labelsHidden().fixedSize()
                }
                .disabled(!lock.isRequired)
                .padding(.horizontal, 16).padding(.vertical, 10)
                if let error = lock.lastError {
                    Banner(symbol: "exclamationmark.triangle.fill", text: error).padding(.horizontal, 16).padding(.bottom, 10)
                }
            }
        }
    }

    private var historyCard: some View {
        SettingsCard(title: "Conversations", description: "Each time you open Clicksy it starts fresh") {
            VStack(alignment: .leading, spacing: 0) {
                rowText("Questions and answers are not saved", detail: "Only today's briefing is kept on this Mac, encrypted, for offline use. Audio is never stored")
                    .padding(.horizontal, 16).padding(.vertical, 10)
            }
        }
    }

    private var localCopyCard: some View {
        SettingsCard(title: "Fast answers", description: "Full Jarvis answers in about 2 seconds, even on slow or no internet, from a copy kept on this Mac") {
            VStack(alignment: .leading, spacing: 0) {
                Toggle(isOn: Binding(get: { model.isLocalCopyOn }, set: { wanted in Task { await model.setLocalCopy(wanted) } })) {
                    rowText("Keep an encrypted copy of my studio data on this Mac for fast and offline answers",
                            detail: "Stored only in Clicksy's own folder, locked with a key in your Keychain. Turning this off deletes it")
                }
                .toggleStyle(.switch).tint(Theme.accent)
                .disabled(model.local == nil)
                .padding(.horizontal, 16).padding(.vertical, 10)
                if model.isLocalCopyOn {
                    Divider().padding(.leading, 16)
                    CardRow(title: "Copy on this Mac", detail: model.copyError ?? copyDetail) {
                        if model.isRefreshingCopy { ProgressView().controlSize(.small) }
                        Button("Reload") { Task { await model.syncNow() } }.disabled(!model.isConnected || model.isSyncing)
                    }
                }
            }
        }
    }

    private var copyDetail: String {
        guard let updated = model.copyUpdatedAt else { return model.isConnected ? "Not read yet" : "Connect Google Drive to make the copy" }
        let stale = updated.addingTimeInterval(StudioCopy.staleAfter) < Date() ? ". Data may be out of date" : ""
        return "From your sheets, \(updatedText(updated)). Updates every 15 minutes while online\(stale)"
    }

    private var accessCard: some View {
        SettingsCard(title: "Access and data", description: "Every question from this Mac, Claude or ChatGPT is listed in your activity sheet") {
            VStack(alignment: .leading, spacing: 0) {
                CardRow(title: "Activity log", detail: "Clicksy Activity, a Google Sheet in your Drive") {
                    Button("Open in Google Sheets") { Task { await model.openActivityLog() } }.disabled(!model.isConnected)
                }
                Divider().padding(.leading, 16)
                CardRow(title: "Sign out everywhere", detail: "Ends access on every Mac and in Claude and ChatGPT") {
                    Button(model.isSigningOut ? "Signing out…" : "Sign out everywhere", role: .destructive) { isConfirmingSignOut = true }
                        .foregroundStyle(Theme.danger)
                        .disabled(!model.isConnected || model.isSigningOut)
                }
                Divider().padding(.leading, 16)
                CardRow(title: "Remove all Clicksy data from this Mac", detail: "Saved answers, history, sign-in and settings") {
                    Button("Remove from this Mac", role: .destructive) { isConfirmingRemove = true }.foregroundStyle(Theme.danger)
                }
                if let notice = model.privacyNotice {
                    Banner(symbol: "info.circle.fill", text: notice, tone: .neutral).padding(.horizontal, 16).padding(.bottom, 10)
                }
            }
        }
    }
}

struct AccountTab: View {
    @Bindable var model: AppModel
    @State private var reportError: String?

    var body: some View {
        SettingsPage(title: "Account") {
            SettingsCard(title: "Google account", description: "Clicksy signs in with Google only. Your studio is this account") {
                VStack(alignment: .leading, spacing: 0) {
                    switch model.connection {
                    case .connected(let email):
                        CardRow(title: email.isEmpty ? "Google account" : email, detail: "Access: only the sheets you pick, plus Clicksy's own settings file") {
                            Pill(text: "Signed in", tone: .success)
                        }
                        CardFooter(status: nil) {
                            Button("Sign out of this Mac", role: .destructive) { Task { await model.disconnect() } }
                                .foregroundStyle(Theme.danger)
                            Spacer()
                        }
                    default:
                        CardRow(title: "Not signed in", detail: "Connect Google Drive in Integrations to sign in") { Pill(text: "Not connected") }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            SettingsCard(title: "Help", description: "Reports hold error codes and ids only, never your questions, answers or studio data") {
                VStack(alignment: .leading, spacing: 0) {
                    CardRow(title: "Report a problem", detail: "\(model.problems.entries.count) error\(model.problems.entries.count == 1 ? "" : "s") recorded since Clicksy opened") {
                        Button("Save report…") { saveReport() }
                    }
                    Divider().padding(.leading, 16)
                    CardRow(title: "Version", detail: nil) {
                        Text(appVersion).font(.system(size: 13)).foregroundStyle(.secondary)
                    }
                    if let reportError {
                        Banner(symbol: "exclamationmark.triangle.fill", text: reportError).padding(.horizontal, 16).padding(.bottom, 10)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var appVersion: String {
        let info = Bundle.main.infoDictionary ?? [:]
        return "\(info["CFBundleShortVersionString"] as? String ?? "dev") (\(info["CFBundleVersion"] as? String ?? "0"))"
    }

    private func saveReport() {
        let report = model.problems.report(appVersion: appVersion, macOS: ProcessInfo.processInfo.operatingSystemVersionString,
                                           voiceMode: VoiceMode.current.rawValue, isConnected: model.isConnected)
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "Clicksy report.txt"
        panel.allowedContentTypes = [.plainText]
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try Data(report.utf8).write(to: url, options: .atomic)
            reportError = nil
        } catch {
            reportError = "Clicksy couldn't save the report: \(error.localizedDescription)"
        }
    }
}

private func rowText(_ title: String, detail: String) -> some View {
    VStack(alignment: .leading, spacing: 2) {
        Text(title).font(.system(size: 13))
        Text(detail).font(.system(size: 12)).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
}
