import phOSKit
import SwiftUI

/// DESIGN section 2 "Talk panel": listening, thinking, answering with cards, error with retry; mode pill; transcript always visible
struct TalkView: View {
    let talk: TalkModel
    let app: AppModel
    let voice: VoiceController
    let close: () -> Void
    let openSettingsAction: () -> Void
    @State private var question = ""
    @FocusState private var isFieldFocused: Bool
    @State private var isDropTargeted = false

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            transcript
            if let notice = talk.cacheNotice {
                Text(notice).font(.system(size: 11)).foregroundStyle(Theme.warningText).padding(.horizontal, 14).padding(.vertical, 4)
            }
            statusLine
            Divider()
            input
        }
        .frame(width: TalkPanelController.width, height: TalkPanelController.height)
        .background(Theme.card)
        .overlay { if isDropTargeted { dropHighlight } }
        .onDrop(of: [.fileURL], isTargeted: $isDropTargeted) { providers in
            loadFileURLs(providers) { urls in Task { await talk.readDocument(urls) } }
            return true
        }
        .ignoresSafeArea(.container, edges: .top)
        .onAppear { isFieldFocused = true }
    }

    private var dropHighlight: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 10).fill(Theme.accent.opacity(0.08))
            RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.accent, style: StrokeStyle(lineWidth: 2, dash: [6, 4]))
            VStack(spacing: 4) {
                Image(systemName: "doc.viewfinder").font(.system(size: 22)).foregroundStyle(Theme.accent)
                Text("Drop to read").font(.system(size: 13, weight: .semibold))
                Text("Invitation, payment screenshot or enquiry").font(.system(size: 11)).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
            .background(RoundedRectangle(cornerRadius: 8).fill(Theme.card))
        }
        .padding(6)
        .allowsHitTesting(false)
    }

    private var header: some View {
        HStack(spacing: 8) {
            BrandLogo(size: 22)
            Text("phOS").font(.system(size: 13, weight: .semibold))
            Pill(text: voice.modeName, tone: .info)
            if talk.isOffline { Pill(text: "Offline", tone: .warning) }
            Spacer()
            if voice.isSpeaking {
                Button("Stop") { voice.endConversation() }.controlSize(.small)
            }
            Button(action: close) { Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)) }
                .buttonStyle(.borderless).help("Close (Esc)")
        }
        .padding(.leading, 14).padding(.trailing, 10).padding(.vertical, 10)
    }

    private var transcript: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if let briefing = talk.briefing {
                        BriefingCardView(response: briefing, isOffline: talk.isOffline, refreshError: talk.briefingError)
                    } else if let error = talk.briefingError {
                        Banner(symbol: "exclamationmark.triangle.fill", text: "Briefing: \(error)")
                    }
                    if talk.conversation.entries.isEmpty && talk.briefing == nil {
                        emptyState
                    }
                    ForEach(talk.conversation.entries) { entry in
                        EntryView(entry: entry, choose: { choice in Task { await talk.choose(choice) } },
                                  reload: { Task { await app.syncNow() } },
                                  addNumber: { missing, phone in Task { await talk.addCrewNumber(missing, phone: phone) } })
                            .id(entry.id)
                        if talk.changes.entryId == entry.id {
                            ChangeCardView(changes: talk.changes, cancel: { talk.cancelChange() },
                                           choose: { choice in talk.changes.discard(); Task { await talk.choose(choice) } })
                        }
                    }
                    if !voice.liveTranscript.isEmpty {
                        UserBubble(text: voice.liveTranscript).opacity(0.7)
                    }
                    if !voice.liveReply.isEmpty {
                        EntryView(entry: .init(role: .assistant, text: voice.liveReply), choose: { _ in }, reload: {}).opacity(0.7)
                    }
                    Color.clear.frame(height: 1).id("bottom")
                }
                .padding(14)
            }
            .onChange(of: talk.conversation.entries.count) { proxy.scrollTo("bottom") }
            .onChange(of: talk.changes.state) { proxy.scrollTo("bottom") }
            .onChange(of: talk.generation) { question = "" }
            .onChange(of: voice.liveTranscript) { proxy.scrollTo("bottom") }
            .onChange(of: voice.liveReply) { proxy.scrollTo("bottom") }
        }
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Ask about your studio").font(.system(size: 15, weight: .semibold))
            Text(app.isConnected ? "Try \"Who has overdue payments?\", or drop an invitation or payment screenshot here"
                                 : "Connect Google Drive in Settings > Integrations first")
                .font(.system(size: 12)).foregroundStyle(.secondary)
        }
        .padding(.top, 8)
    }

    @ViewBuilder
    private var statusLine: some View {
        // A Live voice event can change the status while a document is read; the reading row stays until it ends
        if talk.isReadingDocument {
            statusRow(symbol: nil, text: "Reading the document…")
        } else {
            questionStatusLine
        }
    }

    @ViewBuilder
    private var questionStatusLine: some View {
        switch talk.status {
        case .idle: EmptyView()
        case .listening:
            HStack(spacing: 8) {
                VoiceBars { voice.inputLevel }
                Text("Listening…").font(.system(size: 12)).foregroundStyle(.secondary)
                Spacer()
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
        case .thinking:
            statusRow(symbol: nil, text: "Checking your sheets…")
        case .reading:
            statusRow(symbol: nil, text: "Reading the document…")
        case .speaking:
            statusRow(symbol: "speaker.wave.2.fill", text: "Speaking… talk or press Stop to interrupt")
        case .failed(let copy, let retry):
            VStack(alignment: .leading, spacing: 6) {
                Banner(symbol: "exclamationmark.triangle.fill", text: copy.message, tone: copy.canRetry ? .warning : .danger,
                       actionTitle: copy.opensSettings ? "Open Settings" : retry != nil && copy.canRetry ? "Retry" : nil) {
                    if copy.opensSettings { openSettings() } else { Task { await talk.retry() } }
                }
                if let id = copy.correlationId {
                    Text("Reference \(id)").font(.system(size: 11)).foregroundStyle(.secondary).textSelection(.enabled)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
        }
    }

    private func statusRow(symbol: String?, text: String) -> some View {
        HStack(spacing: 8) {
            if let symbol { Image(systemName: symbol).foregroundStyle(Theme.accent).symbolEffect(.pulse) } else { ProgressView().controlSize(.small) }
            Text(text).font(.system(size: 12)).foregroundStyle(.secondary)
            Spacer()
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
    }

    private var input: some View {
        HStack(spacing: 8) {
            TextField("Ask phOS…", text: $question)
                .textFieldStyle(.plain)
                .font(.system(size: 13))
                .focused($isFieldFocused)
                .onSubmit(send)
                .disabled(!app.isConnected)
            Button { voice.toggleListening() } label: {
                Image(systemName: voice.isListening ? "stop.circle.fill" : "mic.fill")
                    .foregroundStyle(voice.isListening ? Theme.danger : Theme.accent)
            }
            .buttonStyle(.borderless)
            .help(voice.isListening ? "Stop listening" : "Talk (⌥Space)")
            .disabled(!app.isConnected || talk.isBusy)
            Button(action: send) { Image(systemName: "arrow.up.circle.fill").font(.system(size: 18)) }
                .buttonStyle(.borderless)
                .foregroundStyle(Theme.accent)
                .disabled(question.trimmingCharacters(in: .whitespaces).isEmpty || talk.isBusy || !app.isConnected)
                .keyboardShortcut(.defaultAction)
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
    }

    private func send() {
        let text = question
        question = ""
        voice.endConversation()
        Task { await talk.ask(text) }
    }

    private func openSettings() {
        openSettingsAction()
    }
}

private struct UserBubble: View {
    let text: String

    var body: some View {
        HStack {
            Spacer(minLength: 40)
            Text(text).font(.system(size: 13)).foregroundStyle(.white)
                .padding(.horizontal, 10).padding(.vertical, 7)
                .background(RoundedRectangle(cornerRadius: 10).fill(Theme.accent))
                .textSelection(.enabled)
        }
    }
}

private struct EntryView: View {
    let entry: Conversation.Entry
    let choose: (String) -> Void
    let reload: () -> Void
    var addNumber: ((MissingCrewNumber, String) -> Void)?

    var body: some View {
        if entry.role == .user {
            UserBubble(text: entry.text)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text(entry.text).font(.system(size: 13)).textSelection(.enabled)
                ForEach(Array(entry.cards.enumerated()), id: \.offset) { _, card in
                    AnswerCardView(display: CardPresenter.present(card), syncedAt: entry.syncedAt, choose: choose, reload: reload, addNumber: addNumber)
                }
                if let refusal = entry.refusal { ChangeRefusalView(refusal: refusal, choose: choose) }
            }
        }
    }
}

struct AnswerCardView: View {
    let display: CardDisplay
    let syncedAt: Date?
    let choose: (String) -> Void
    let reload: () -> Void
    var addNumber: ((MissingCrewNumber, String) -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(display.title).font(.system(size: 12, weight: .semibold))
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 10).padding(.vertical, 6)
                .background(Theme.headerTint)
            VStack(alignment: .leading, spacing: 5) {
                if let message = display.message { Text(message).font(.system(size: 12)) }
                ForEach(display.figures, id: \.label) { figure in
                    HStack {
                        Text(figure.label).font(.system(size: 12)).foregroundStyle(.secondary)
                        Spacer()
                        Text(figure.value).font(.system(size: 13, weight: .semibold)).monospacedDigit()
                    }
                }
                ForEach(Array(display.items.enumerated()), id: \.offset) { _, item in
                    Text(item).font(.system(size: 12)).lineLimit(2)
                }
                if display.moreCount > 0 {
                    Text("and \(display.moreCount) more").font(.system(size: 11)).foregroundStyle(.secondary)
                }
                if !display.choices.isEmpty {
                    FlowChoices(choices: display.choices, choose: choose)
                }
                if let draft = display.draft {
                    Text(draft).font(.system(size: 12)).textSelection(.enabled)
                        .padding(8).background(RoundedRectangle(cornerRadius: 6).fill(Theme.headerTint))
                    Button("Copy message") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(draft, forType: .string)
                    }
                    .controlSize(.small)
                }
                if let message = display.crewMessage {
                    CrewMessageView(draft: message)
                }
                if let missing = display.missingNumber, let addNumber {
                    MissingNumberRow(missing: missing, add: addNumber)
                }
                Text(sourceLine).font(.system(size: 11)).foregroundStyle(.secondary)
                if let syncedAt, syncedAt.addingTimeInterval(StudioCopy.staleAfter) < Date() {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 10))
                        Text("Data may be out of date").font(.system(size: 11, weight: .medium))
                        Spacer(minLength: 4)
                        Button("Reload", action: reload).controlSize(.mini)
                    }
                    .foregroundStyle(Theme.warningText)
                    .padding(.horizontal, 8).padding(.vertical, 5)
                    .background(RoundedRectangle(cornerRadius: 6).fill(Theme.warningSoft))
                }
            }
            .padding(10)
        }
        .background(Theme.card)
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.border))
    }

    /// DESIGN section 4: "From your Bookings sheet, updated 10:42"
    private var sourceLine: String {
        let tabs = display.sourceTabs.isEmpty ? "your sheets" : "your \(display.sourceTabs.joined(separator: ", ")) sheet\(display.sourceTabs.count > 1 ? "s" : "")"
        return "From \(tabs), \(updatedText(syncedAt))"
    }
}

private struct FlowChoices: View {
    let choices: [String]
    let choose: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(choices.enumerated()), id: \.offset) { _, choice in
                Button(choice) { choose(choice) }.controlSize(.small)
            }
        }
    }
}

/// "Sundar has no number": typed here, it goes to the phOS Team list through the usual confirmation card, then the
/// message is written again (M22)
private struct MissingNumberRow: View {
    let missing: MissingCrewNumber
    let add: (MissingCrewNumber, String) -> Void
    @State private var phone = ""

    var body: some View {
        HStack(spacing: 8) {
            TextField("\(missing.name)'s WhatsApp number", text: $phone)
                .textFieldStyle(.roundedBorder).controlSize(.small)
                .onSubmit(submit)
            Button("Add to team", action: submit)
                .buttonStyle(.borderedProminent).tint(Theme.accent).controlSize(.small)
                .disabled(phone.filter(\.isNumber).count < 10)
        }
    }

    private func submit() {
        // Never locked after a tap: a refusal, a busy moment or a cancelled card leaves it ready to try again
        guard phone.filter(\.isNumber).count >= 10 else { return }
        add(missing, phone.trimmingCharacters(in: .whitespaces))
    }
}
