import phOSKit
import SwiftUI

/// Settings > Integrations: crew WhatsApp (PRD 3.18, M21, DESIGN section 2). The owner enters the studio number and the
/// connection ID and key phOS sent them; the key is never shown again once saved, and no internal term is on screen
struct WhatsAppCard: View {
    @Bindable var whatsapp: WhatsAppCenter
    @State private var isConfirmingDisconnect = false
    @State private var numberText = ""
    @State private var sessionText = ""
    @State private var keyText = ""
    @State private var isKeyVisible = false

    var body: some View {
        SettingsCard(title: "WhatsApp for crew", description: "Crew assignments, event-day reminders and check-ins from your studio number") {
            VStack(alignment: .leading, spacing: 0) {
                if let error = whatsapp.statusError {
                    Banner(symbol: "exclamationmark.triangle.fill", text: error).padding(.horizontal, 16).padding(.top, 10)
                }
                content
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task { await whatsapp.refreshStatus() }
        .confirmationDialog("Disconnect the studio WhatsApp?", isPresented: $isConfirmingDisconnect) {
            Button("Disconnect", role: .destructive) { Task { await whatsapp.disconnectWhatsApp() } }
        } message: {
            Text("phOS unlinks the studio phone and forgets the connection details on this Mac. You can enter them again later")
        }
    }

    @ViewBuilder
    private var content: some View {
        if whatsapp.connection == nil {
            setupForm
        } else if whatsapp.isLinking {
            linking
        } else if let status = whatsapp.status, status.enabled {
            if whatsapp.isWrongNumber {
                wrongNumber(status.number)
            } else if status.state == .connected {
                linked(number: status.number)
            } else {
                notLinked(status.state)
            }
        } else if whatsapp.statusError != nil {
            CardFooter(status: "phOS couldn't check the studio WhatsApp") {
                Button("Change details") { Task { await whatsapp.disconnectWhatsApp() } }.disabled(whatsapp.isUnlinking)
                Button("Try again") { Task { await whatsapp.refreshStatus() } }.buttonStyle(.borderedProminent).tint(Theme.accent)
            }
        } else {
            CardRow(title: "Checking WhatsApp…") { ProgressView().controlSize(.small) }
        }
    }

    private var setupForm: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 20) {
                VStack(alignment: .leading, spacing: 12) {
                    field("Studio WhatsApp number", hint: "The number crew messages go from, with +91", problem: .number) {
                        TextField("+91 98765 43210", text: $numberText).textFieldStyle(.roundedBorder)
                    }
                    field("Connection ID", hint: "Sent to you by phOS when WhatsApp was set up", problem: .session) {
                        TextField("Paste the connection ID", text: $sessionText).textFieldStyle(.roundedBorder)
                    }
                    field("Connection key", hint: "Sent with the connection ID. Keep it private", problem: .key) {
                        HStack(spacing: 6) {
                            Group {
                                if isKeyVisible { TextField("Paste the connection key", text: $keyText) } else { SecureField("Paste the connection key", text: $keyText) }
                            }
                            .textFieldStyle(.roundedBorder)
                            Button { isKeyVisible.toggle() } label: { Image(systemName: isKeyVisible ? "eye.slash" : "eye") }
                                .buttonStyle(.borderless).help(isKeyVisible ? "Hide key" : "Show key")
                                .accessibilityLabel(isKeyVisible ? "Hide connection key" : "Show connection key")
                        }
                    }
                    if let problem = whatsapp.formProblem, problem.field == nil {
                        Label(problem.message, systemImage: "exclamationmark.circle.fill").font(.system(size: 12)).foregroundStyle(Theme.danger)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .leading, spacing: 10) {
                    capability("person.badge.plus", "Assign crew", "\u{201C}Assign the Sharma wedding to Sundar\u{201D} drafts the message; you tap Send")
                    capability("bell.badge", "Event-day reminders", "Call time, venue map and client, on the morning of the shoot")
                    capability("mappin.and.ellipse", "Check-ins", "\u{201C}Reached the venue?\u{201D} at call time, and you see who has arrived")
                }
                .frame(width: 250, alignment: .leading)
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            CardFooter(status: whatsapp.isSaving ? "Checking the details with phOS…" : "No connection details yet? Ask phOS to set up WhatsApp for your studio") {
                if whatsapp.isSaving { ProgressView().controlSize(.small) }
                Button("Save and connect") {
                    Task { await whatsapp.save(number: numberText, session: sessionText, key: keyText) }
                }
                .buttonStyle(.borderedProminent).tint(Theme.accent)
                .disabled(whatsapp.isSaving || numberText.isEmpty || sessionText.isEmpty || keyText.isEmpty)
                .keyboardShortcut(.defaultAction)
            }
        }
        .onAppear { keyText = "" }
    }

    private func field<Input: View>(_ label: String, hint: String, problem field: WhatsAppConnection.Field, @ViewBuilder input: () -> Input) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.system(size: 13, weight: .medium))
            input().controlSize(.large)
            if let problem = whatsapp.formProblem, problem.field == field {
                Label(problem.message, systemImage: "exclamationmark.circle.fill").font(.system(size: 12)).foregroundStyle(Theme.danger)
            } else {
                Text(hint).font(.system(size: 12)).foregroundStyle(.secondary)
            }
        }
    }

    private func wrongNumber(_ linked: String?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            CardRow(title: "Linked to a different number",
                    detail: "WhatsApp is linked to \(linked.map(displayWhatsAppNumber) ?? "another phone"), not \(whatsapp.connection.map { displayWhatsAppNumber($0.number) } ?? "the studio number"). Unlink it and scan with the studio phone") {
                Pill(text: "Wrong number", tone: .warning)
            }
            CardFooter(status: nil) {
                Button("Change details") { isConfirmingDisconnect = true }
                Button("Unlink and scan again") { Task { await whatsapp.unlink(); whatsapp.link() } }
                    .buttonStyle(.borderedProminent).tint(Theme.accent).disabled(whatsapp.isUnlinking)
            }
        }
    }

    private func capability(_ symbol: String, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.accentSoftText)
                .frame(width: 28, height: 28).background(RoundedRectangle(cornerRadius: 7).fill(Theme.accentSoft))
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.system(size: 13, weight: .medium))
                Text(detail).font(.system(size: 12)).foregroundStyle(.secondary)
            }
        }
    }

    private func notLinked(_ state: WhatsAppStatus.State?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            CardRow(title: state == .problem ? "WhatsApp needs attention" : "Studio number not linked",
                    detail: "Use a separate studio number, not your personal one. WhatsApp may block numbers that send automatically") {
                Pill(text: state == .problem ? "Problem" : "Not linked", tone: .warning)
            }
            CardFooter(status: "Takes a minute with the studio phone in hand") {
                Button("Change details") { Task { await whatsapp.disconnectWhatsApp() } }.disabled(whatsapp.isUnlinking)
                Button("Link studio number") { whatsapp.link() }
                    .buttonStyle(.borderedProminent).tint(Theme.accent)
            }
        }
    }

    private var linking: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 16) {
                Group {
                    if let image = whatsapp.qrImage {
                        Image(nsImage: image).interpolation(.none).resizable().scaledToFit()
                    } else {
                        ProgressView().controlSize(.small)
                    }
                }
                .frame(width: 168, height: 168)
                .background(RoundedRectangle(cornerRadius: 8).fill(.white))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.border))
                .accessibilityLabel("WhatsApp link QR code")
                VStack(alignment: .leading, spacing: 8) {
                    Text("Scan with the studio phone").font(.system(size: 13, weight: .semibold))
                    step(1, "Open WhatsApp on the studio phone")
                    step(2, "Tap Settings, then Linked devices")
                    step(3, "Tap Link a device and scan this code")
                    Text("The code refreshes by itself").font(.system(size: 11)).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            CardFooter(status: "Waiting for the scan…") {
                Button("Cancel") { whatsapp.cancelLinking() }
            }
        }
    }

    private func step(_ number: Int, _ text: String) -> some View {
        HStack(spacing: 8) {
            Text("\(number)").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.accentSoftText)
                .frame(width: 20, height: 20).background(Circle().fill(Theme.accentSoft))
            Text(text).font(.system(size: 13))
        }
    }

    private func linked(number: String?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            CardRow(title: number.map(displayWhatsAppNumber) ?? "Studio number", detail: "Messages go from this number") {
                Pill(text: "Connected", tone: .success)
            }
            Divider().padding(.leading, 16)
            CardRow(title: "Test message", detail: testDetail) {
                Button(whatsapp.testState == .sending ? "Sending…" : "Send test") { Task { await whatsapp.sendTest() } }
                    .controlSize(.small).disabled(whatsapp.testState == .sending)
            }
            Divider().padding(.leading, 16)
            CardRow(title: "Event-day reminders", detail: "Each assigned crew member gets the call time, venue map and client on the shoot day") {
                HStack(spacing: 8) {
                    if whatsapp.remindersOn {
                        DatePicker("Send at", selection: reminderTime, displayedComponents: .hourAndMinute).labelsHidden().controlSize(.small)
                    }
                    Toggle("Event-day reminders", isOn: $whatsapp.remindersOn).toggleStyle(.switch).labelsHidden().controlSize(.small)
                }
            }
            Divider().padding(.leading, 16)
            CardRow(title: "Check-in at call time", detail: "Asks \u{201C}Reached the venue?\u{201D}; you are told who has arrived") {
                Toggle("Check-in at call time", isOn: $whatsapp.checkInsOn).toggleStyle(.switch).labelsHidden().controlSize(.small)
            }
            Divider().padding(.leading, 16)
            CardRow(title: "Sending limit", detail: "Automatic messages go 20 seconds apart, up to 60 a day, and only while this Mac is on") {
                EmptyView()
            }
            Divider().padding(.leading, 16)
            recentMessages
            CardFooter(status: nil) {
                Button("Disconnect", role: .destructive) { isConfirmingDisconnect = true }
                    .foregroundStyle(Theme.danger).disabled(whatsapp.isUnlinking)
                Spacer()
                Button("Refresh") { Task { await whatsapp.refreshStatus() } }
            }
        }
    }

    private var testDetail: String {
        switch whatsapp.testState {
        case .idle, .sending: "Sends a short message to the studio number, so you can see it arrive"
        case .sent: "Sent. Check WhatsApp on the studio phone"
        case .failed(let message): message
        }
    }

    private var reminderTime: Binding<Date> {
        Binding(get: {
            Calendar.current.date(bySettingHour: whatsapp.reminderMinutes / 60, minute: whatsapp.reminderMinutes % 60, second: 0, of: Date()) ?? Date()
        }, set: { date in
            let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
            whatsapp.reminderMinutes = (parts.hour ?? 8) * 60 + (parts.minute ?? 0)
        })
    }

    private var recentMessages: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Recent messages").font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary)
            if whatsapp.log.isEmpty {
                Text("Messages sent and crew replies appear here while phOS is open").font(.system(size: 12)).foregroundStyle(.secondary)
            } else {
                ForEach(whatsapp.log.prefix(8)) { entry in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Image(systemName: symbol(entry.kind)).font(.system(size: 11)).foregroundStyle(tint(entry.kind)).frame(width: 14)
                        Text(entry.name).font(.system(size: 12, weight: .medium))
                        Text(entry.detail).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(1)
                        Spacer(minLength: 6)
                        Text(entry.time.formatted(date: .omitted, time: .shortened)).font(.system(size: 11)).foregroundStyle(.secondary).monospacedDigit()
                    }
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
    }

    private func symbol(_ kind: WhatsAppCenter.LogEntry.Kind) -> String {
        switch kind {
        case .sent: "paperplane.fill"
        case .reply: "arrowshape.turn.up.left.fill"
        case .arrived: "mappin.circle.fill"
        case .failed: "xmark.octagon.fill"
        case .missed, .cannotSend: "exclamationmark.triangle.fill"
        }
    }

    private func tint(_ kind: WhatsAppCenter.LogEntry.Kind) -> Color {
        switch kind {
        case .sent, .reply: Theme.accentSoftText
        case .arrived: Theme.successText
        case .failed: Theme.danger
        case .missed, .cannotSend: Theme.warningText
        }
    }
}

/// The WhatsApp message on an answer card: recipient, the text as it will arrive, and Send (only on tap)
struct CrewMessageView: View {
    let draft: CrewMessageDraft
    @Environment(WhatsAppCenter.self) private var whatsapp
    @State private var state = SendState.ready

    enum SendState: Equatable { case ready, sending, sent, failed(String) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "person.crop.circle.fill").foregroundStyle(Theme.accentSoftText)
                Text(draft.name).font(.system(size: 12, weight: .semibold))
                Text(displayWhatsAppNumber(draft.number)).font(.system(size: 12)).foregroundStyle(.secondary).monospacedDigit()
            }
            Text(draft.text).font(.system(size: 12)).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(8).background(RoundedRectangle(cornerRadius: 6).fill(Theme.headerTint))
            HStack(spacing: 8) {
                switch state {
                case .ready:
                    Button("Send on WhatsApp") { Task { await send() } }
                        .buttonStyle(.borderedProminent).tint(Theme.accent).controlSize(.small)
                        .disabled(!whatsapp.isLinked)
                    Text(whatsapp.isLinked ? "Nothing is sent until you tap Send" : "Link the studio number in Settings > Integrations to send")
                        .font(.system(size: 11)).foregroundStyle(.secondary)
                case .sending:
                    ProgressView().controlSize(.small)
                    Text("Sending…").font(.system(size: 11)).foregroundStyle(.secondary)
                case .sent:
                    Label("Sent on WhatsApp", systemImage: "checkmark.circle.fill").font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.successText)
                case .failed(let message):
                    Label(message, systemImage: "xmark.octagon.fill").font(.system(size: 11)).foregroundStyle(Theme.danger).lineLimit(2)
                    Button("Try again") { Task { await send() } }.controlSize(.small)
                }
            }
        }
        .task { if whatsapp.status == nil { await whatsapp.refreshStatus() } }
    }

    private func send() async {
        state = .sending
        if let error = await whatsapp.send(draft) { state = .failed(error) } else { state = .sent }
    }
}
