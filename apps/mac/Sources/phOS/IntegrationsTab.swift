import AppKit
import phOSKit
import SwiftUI

struct IntegrationsTab: View {
    @Bindable var model: AppModel
    @Bindable var whatsapp: WhatsAppCenter
    let team: TeamModel
    @State private var pickerError: String?

    var body: some View {
        SettingsPage(title: "Integrations") {
            if !model.remapTabs.isEmpty && model.settings?.folder == nil {
                Banner(symbol: "exclamationmark.triangle.fill",
                       text: "The columns in \(model.remapTabs.joined(separator: ", ")) changed. Choose your studio folder and phOS will read every sheet in it by itself",
                       actionTitle: "Choose folder") { Task { await pickFolder() } }
            }
            HStack(alignment: .top, spacing: 14) {
                VStack(alignment: .leading, spacing: 14) {
                    driveCard
                    if model.isConnected {
                        WhatsAppCard(whatsapp: whatsapp)
                        TeamCard(team: team)
                        AIAppsCard(model: model)
                    }
                }
                if model.connection != .notConfigured && !model.checklist.isComplete {
                    ChecklistCard(checklist: model.checklist, chooseLocalCopy: { isOn in Task { await model.setLocalCopy(isOn) } }).frame(width: 260)
                }
            }
        }
    }

    @ViewBuilder
    private var driveCard: some View {
        SettingsCard(title: "Google Drive", description: "phOS reads the sheets and documents in the folder you choose. It never changes a sheet without your Confirm") {
            switch model.connection {
            case .notConfigured:
                CardRow(title: "Google sign-in is missing from this copy of phOS",
                        detail: "Install the latest phOS to connect your Google account") { Pill(text: "Not available") }
            case .notConnected, .failed:
                notConnected
            case .waitingForSignIn:
                CardRow(title: "Waiting for Google sign-in", detail: "Finish signing in in the window that opened") {
                    ProgressView().controlSize(.small)
                }
            case .connected(let email):
                connected(email: email)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var notConnected: some View {
        VStack(alignment: .leading, spacing: 0) {
            if case .failed(let message) = model.connection {
                Banner(symbol: "xmark.octagon.fill", text: message, tone: .danger).padding(.horizontal, 16).padding(.top, 10)
            }
            VStack(alignment: .leading, spacing: 8) {
                guideStep(1, "Sign in with Google in your browser")
                guideStep(2, "Choose the folder that holds your studio sheets and documents")
                guideStep(3, "phOS reads them by itself. Ask your first question")
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            CardFooter(status: "Takes about 2 minutes") {
                Button("Connect Google Drive") { Task { await model.connect() } }
                    .buttonStyle(.borderedProminent).tint(Theme.accent)
            }
        }
    }

    private func guideStep(_ number: Int, _ text: String) -> some View {
        HStack(spacing: 10) {
            Text("\(number)").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.accentSoftText)
                .frame(width: 20, height: 20).background(Circle().fill(Theme.accentSoft))
            Text(text).font(.system(size: 13))
        }
    }

    private func connected(email: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            CardRow(title: email.isEmpty ? "Google account" : email, detail: "Access: reads your studio folder") {
                Pill(text: "Connected", tone: .success)
            }
            Divider().padding(.leading, 16)
            CardRow(title: "Last sync", detail: model.syncError ?? syncedText(model.lastSync)) {
                if model.isSyncing { ProgressView().controlSize(.small) }
            }
            Divider().padding(.leading, 16)
            filesSection
            if let error = model.settingsError ?? pickerError {
                Banner(symbol: "exclamationmark.triangle.fill", text: error).padding(.horizontal, 16).padding(.bottom, 10)
            }
            CardFooter(status: nil) {
                Button("Disconnect", role: .destructive) { Task { await model.disconnect() } }
                    .foregroundStyle(Theme.danger)
                Spacer()
                Button("Sync now") { Task { await model.syncNow() } }.disabled(model.isSyncing || model.isSettingUp)
                Button(model.settings?.folder == nil ? "Choose folder" : "Change folder") { Task { await pickFolder() } }
                    .buttonStyle(.borderedProminent).tint(Theme.accent)
                    .disabled(model.settings == nil || model.isSettingUp)
            }
        }
    }

    @ViewBuilder
    private var filesSection: some View {
        let settings = model.settings
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(settings?.folder.map { "Folder: \($0.name)" } ?? "Studio folder").font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary)
                if model.isSettingUp {
                    ProgressView().controlSize(.mini)
                    Text("Reading your sheets…").font(.system(size: 12)).foregroundStyle(.secondary)
                }
            }
            if settings == nil && model.settingsError == nil {
                ForEach(0..<2, id: \.self) { _ in
                    RoundedRectangle(cornerRadius: 4).fill(Theme.neutralPill).frame(width: 220, height: 12)
                }
            } else if settings?.folder == nil {
                Text("No folder chosen yet. Choose the folder with your studio sheets and documents to start").font(.system(size: 13))
            } else {
                ForEach(settings?.pickedFiles ?? []) { file in
                    Label(file.name, systemImage: "tablecells").font(.system(size: 13))
                }
                ForEach(settings?.documents ?? []) { document in
                    Label(document.name, systemImage: document.kind == "pdf" ? "doc.richtext" : "doc.text").font(.system(size: 13))
                }
                ForEach(settings?.skippedFiles ?? [], id: \.self) { file in
                    Label(file.note, systemImage: "minus.circle").font(.system(size: 12)).foregroundStyle(.secondary)
                }
                if let tabs = settings?.tabsNotRead, !tabs.isEmpty {
                    Label("phOS reads up to 20 other tabs. Not read: \(tabs.joined(separator: ", "))", systemImage: "minus.circle")
                        .font(.system(size: 12)).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
    }

    private func pickFolder() async {
        guard let config = model.config, let token = await model.accessToken() else { return }
        let picked: [PickedFile]
        do {
            let redirect = try await GoogleSignIn.run(url: StudioSheetPicker.pageURL(config: config, accessToken: token), callbackScheme: config.redirectScheme)
            picked = StudioSheetPicker.files(from: redirect)
        } catch GoogleAuthError.cancelled {
            return
        } catch {
            pickerError = "Google Picker didn't open. \(error)"
            return
        }
        guard let folder = picked.first else { return }
        pickerError = nil
        await model.chooseFolder(folder)
    }
}

struct ChecklistCard: View {
    let checklist: SetupChecklist
    let chooseLocalCopy: (Bool) -> Void

    var body: some View {
        if !checklist.isComplete {
            SettingsCard(title: "Setup", description: "Each step ticks itself as you go") {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(SetupChecklist.Step.allCases, id: \.self) { step in
                        row(step)
                    }
                }
                .padding(.horizontal, 16).padding(.vertical, 12)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func row(_ step: SetupChecklist.Step) -> some View {
        let status = checklist.status(of: step)
        return HStack(spacing: 10) {
            switch status {
            case .done: Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.successText)
            case .pending: Image(systemName: "circle").foregroundStyle(.tertiary)
            case .failed: Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Theme.warningText)
            }
            Text(step.rawValue).font(.system(size: 13)).foregroundStyle(status == .done ? .secondary : .primary)
            if case .failed(let reason) = status {
                Text(reason).font(.system(size: 12)).foregroundStyle(Theme.warningText)
            }
        }
        .modifier(FastAnswersChoice(isShown: isAsking(step), choose: chooseLocalCopy))
    }

    /// Asked once the columns are confirmed, so the copy has something to read
    private func isAsking(_ step: SetupChecklist.Step) -> Bool {
        step == .fastAnswers && checklist.status(of: .confirmed) == .done && checklist.status(of: .fastAnswers) == .pending
    }
}

/// The consent question under the "Choose fast answers" step: the copy is kept only after the owner accepts
private struct FastAnswersChoice: ViewModifier {
    let isShown: Bool
    let choose: (Bool) -> Void

    func body(content: Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            content
            if isShown {
                Text("Keep an encrypted copy of your studio data on this Mac for fast and offline answers?")
                    .font(.system(size: 12)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 26)
                HStack(spacing: 6) {
                    Button("Keep a copy") { choose(true) }.buttonStyle(.borderedProminent).tint(Theme.accent)
                    Button("Not now") { choose(false) }
                }
                .controlSize(.small).padding(.leading, 26)
            }
        }
    }
}

struct AIAppsCard: View {
    @Bindable var model: AppModel
    @State private var copied = false
    @State private var showsHelp = false
    @State private var confirming: AIAppKind?

    var body: some View {
        SettingsCard(title: "AI apps", description: "Ask phOS from Claude or ChatGPT. They can read answers, never change your sheets") {
            VStack(alignment: .leading, spacing: 0) {
                connectorRow
                Divider().padding(.leading, 16)
                appRows
                if showsHelp { help }
                if let error = model.aiAppsError {
                    Banner(symbol: "exclamationmark.triangle.fill", text: error).padding(.horizontal, 16).padding(.bottom, 10)
                }
                CardFooter(status: "Each app signs in with the same Google account") {
                    Button(showsHelp ? "Hide steps" : "How to connect") { showsHelp.toggle() }
                    Button("Refresh") { Task { await model.loadAIApps() } }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task { await model.loadAIApps() }
        .confirmationDialog("Disconnect \(confirming?.title ?? "")?", isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                            presenting: confirming) { kind in
            Button("Disconnect", role: .destructive) { Task { await model.disconnectAIApp(kind) } }
        } message: { kind in
            Text("\(kind.title) stops getting answers from phOS right away. You can connect it again later")
        }
    }

    private var connectorRow: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Connector URL").font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary)
                Text(model.connectorURL?.absoluteString ?? "Not available in this build")
                    .font(.system(size: 12, design: .monospaced)).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
            }
            Spacer()
            Button(copied ? "Copied" : "Copy") { copyURL() }.controlSize(.small).disabled(model.connectorURL == nil)
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
    }

    @ViewBuilder
    private var appRows: some View {
        if let rows = model.aiApps {
            ForEach(rows) { row in
                CardRow(title: row.kind.title, detail: detail(for: row)) {
                    if model.disconnectingApp == row.kind {
                        ProgressView().controlSize(.small)
                    } else if row.isConnected {
                        Pill(text: "Connected", tone: .success)
                        Button("Disconnect") { confirming = row.kind }.controlSize(.small).foregroundStyle(Theme.danger)
                    } else {
                        Pill(text: "Not connected")
                    }
                }
                if row.id != rows.last?.id { Divider().padding(.leading, 16) }
            }
        } else if model.aiAppsError == nil {
            ForEach(0..<2, id: \.self) { _ in
                RoundedRectangle(cornerRadius: 4).fill(Theme.neutralPill).frame(width: 200, height: 12)
                    .padding(.horizontal, 16).padding(.vertical, 12)
            }
        }
    }

    private var help: some View {
        VStack(alignment: .leading, spacing: 6) {
            Divider()
            Text("Claude: Settings > Connectors > Add custom connector, paste the URL, then sign in with Google")
            Text("ChatGPT: Settings > Apps & Connectors > Create, paste the URL, then sign in with Google")
            Text("Allow phOS on its page, then pick the Google account you use here")
        }
        .font(.system(size: 12)).foregroundStyle(.secondary)
        .padding(.horizontal, 16).padding(.bottom, 10)
    }

    private func detail(for row: AIAppRow) -> String {
        guard let date = row.connectedAt else { return "Add the connector URL in \(row.kind.title) to connect" }
        return "Connected \(date.formatted(date: .abbreviated, time: .shortened))"
    }

    private func copyURL() {
        guard let url = model.connectorURL else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.absoluteString, forType: .string)
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }
}
