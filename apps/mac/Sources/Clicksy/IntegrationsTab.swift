import ClicksyKit
import SwiftUI

struct IntegrationsTab: View {
    @Bindable var model: AppModel
    @State private var picker = PickerWindow()
    @State private var review: [TabReview]?
    @State private var reviewError: String?
    @State private var isLoadingReview = false

    var body: some View {
        SettingsPage(title: "Integrations") {
            if model.connection != .notConfigured {
                ChecklistCard(checklist: model.checklist)
            }
            if !model.remapTabs.isEmpty {
                Banner(symbol: "exclamationmark.triangle.fill",
                       text: "The columns in \(model.remapTabs.joined(separator: ", ")) changed. Clicksy won't answer from them until you review the mapping",
                       actionTitle: "Review mapping") { Task { await openReview() } }
            }
            driveCard
        }
        .sheet(isPresented: Binding(get: { review != nil }, set: { if !$0 { review = nil } })) {
            MappingReviewView(tabs: review ?? [], confirm: { tabs in
                try await model.confirmMapping(tabs)
                review = nil
            }, cancel: { review = nil })
        }
    }

    @ViewBuilder
    private var driveCard: some View {
        SettingsCard(title: "Google Drive", description: "Clicksy reads only the sheets you pick. Nothing else in your Drive is opened") {
            switch model.connection {
            case .notConfigured:
                CardRow(title: "This build has no Google client set up",
                        detail: "Build with CLICKSY_TOOLS_URL and CLICKSY_GOOGLE_CLIENT_ID to connect") { Pill(text: "Not available") }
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
        .frame(maxWidth: 640, alignment: .leading)
    }

    private var notConnected: some View {
        VStack(alignment: .leading, spacing: 0) {
            if case .failed(let message) = model.connection {
                Banner(symbol: "xmark.octagon.fill", text: message, tone: .danger).padding(.horizontal, 16).padding(.top, 10)
            }
            VStack(alignment: .leading, spacing: 8) {
                guideStep(1, "Sign in with Google in your browser")
                guideStep(2, "Pick your bookings, payments and other studio sheets")
                guideStep(3, "Check which column means what, then ask your first question")
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            CardFooter(status: "Takes about 5 minutes") {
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
            CardRow(title: email.isEmpty ? "Google account" : email, detail: "Access: only the files you pick") {
                Pill(text: "Connected", tone: .success)
            }
            Divider().padding(.leading, 16)
            CardRow(title: "Last sync", detail: model.syncError ?? syncedText(model.lastSync)) {
                if model.isSyncing { ProgressView().controlSize(.small) }
            }
            Divider().padding(.leading, 16)
            filesSection
            if let error = model.settingsError ?? reviewError {
                Banner(symbol: "exclamationmark.triangle.fill", text: error).padding(.horizontal, 16).padding(.bottom, 10)
            }
            CardFooter(status: nil) {
                Button("Disconnect", role: .destructive) { Task { await model.disconnect() } }
                    .foregroundStyle(Theme.danger)
                Spacer()
                Button("Sync now") { Task { await model.syncNow() } }.disabled(model.isSyncing)
                Button(isLoadingReview ? "Checking sheets…" : "Review mapping") { Task { await openReview() } }
                    .disabled(model.settings?.pickedFiles.isEmpty ?? true || isLoadingReview)
                Button("Add files") { Task { await pickFiles() } }
                    .buttonStyle(.borderedProminent).tint(Theme.accent)
                    .disabled(model.settings == nil)
            }
        }
    }

    @ViewBuilder
    private var filesSection: some View {
        let files = model.settings?.pickedFiles ?? []
        VStack(alignment: .leading, spacing: 6) {
            Text("Picked files").font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary)
            if model.settings == nil && model.settingsError == nil {
                ForEach(0..<2, id: \.self) { _ in
                    RoundedRectangle(cornerRadius: 4).fill(Theme.neutralPill).frame(width: 220, height: 12)
                }
            } else if files.isEmpty {
                Text("No files picked yet. Add your studio sheets to start").font(.system(size: 13))
            } else {
                ForEach(files) { file in
                    Label(file.name, systemImage: "tablecells").font(.system(size: 13))
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
    }

    private func pickFiles() async {
        guard let config = model.config, let token = await model.accessToken() else { return }
        picker.show(config: config, accessToken: token) { files in
            guard !files.isEmpty else { return }
            Task {
                await model.addPickedFiles(files)
                await openReview()
            }
        }
    }

    private func openReview() async {
        isLoadingReview = true
        defer { isLoadingReview = false }
        do {
            review = try await model.suggestMapping()
            reviewError = nil
        } catch {
            reviewError = "Clicksy couldn't read your picked sheets. \(error)"
        }
    }
}

struct ChecklistCard: View {
    let checklist: SetupChecklist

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
            .frame(maxWidth: 640, alignment: .leading)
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
    }
}
