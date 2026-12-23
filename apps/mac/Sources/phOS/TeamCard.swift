import phOSKit
import SwiftUI

/// Settings > Integrations, under WhatsApp (M22): the crew phOS can message. Every change shows the confirmation card
/// first; nothing is written until Confirm
struct TeamCard: View {
    @Bindable var team: TeamModel
    @State private var isAdding = false
    @State private var editing: TeamMember?
    @State private var name = ""
    @State private var phone = ""
    @State private var role = ""

    var body: some View {
        SettingsCard(title: "Team", description: "Crew phOS can message on WhatsApp. Kept in a \u{201C}phOS Team\u{201D} sheet in your Google Drive") {
            VStack(alignment: .leading, spacing: 0) {
                if let refusal = team.refusal {
                    Banner(symbol: "exclamationmark.triangle.fill", text: refusal).padding(.horizontal, 16).padding(.top, 10)
                }
                if team.changes.change != nil {
                    ChangeCardView(changes: team.changes, cancel: team.cancelChange, choose: { _ in })
                        .padding(.horizontal, 16).padding(.top, 10)
                }
                content
                if isAdding || editing != nil { form }
            }
            CardFooter(status: footerStatus) {
                if team.isProposing { ProgressView().controlSize(.small) }
                if isAdding || editing != nil {
                    Button("Cancel") { closeForm() }
                    Button(editing == nil ? "Add to team" : "Save number") { Task { await submit() } }
                        .buttonStyle(.borderedProminent).tint(Theme.accent)
                        .disabled(name.trimmingCharacters(in: .whitespaces).count < 2 || phone.filter(\.isNumber).count < 10 || team.isProposing)
                } else {
                    Button { open(nil) } label: { Label("Add person", systemImage: "person.badge.plus") }
                        .buttonStyle(.borderedProminent).tint(Theme.accent)
                        .disabled(team.load != .loaded)
                }
            }
        }
        .task { await team.reload() }
    }

    private var footerStatus: String {
        if isAdding || editing != nil { return "You confirm before phOS saves anything" }
        return "Or say \u{201C}Add Sundar to my team, 98765 43210\u{201D}"
    }

    @ViewBuilder
    private var content: some View {
        switch team.load {
        case .idle, .loading:
            VStack(alignment: .leading, spacing: 0) {
                ForEach(0..<3, id: \.self) { _ in
                    HStack(spacing: 10) {
                        Circle().fill(Theme.headerTint).frame(width: 28, height: 28)
                        VStack(alignment: .leading, spacing: 4) {
                            RoundedRectangle(cornerRadius: 3).fill(Theme.headerTint).frame(width: 120, height: 10)
                            RoundedRectangle(cornerRadius: 3).fill(Theme.headerTint).frame(width: 180, height: 9)
                        }
                    }
                    .padding(.horizontal, 16).padding(.vertical, 8)
                }
            }
        case .failed(let message):
            Banner(symbol: "exclamationmark.triangle.fill", text: message, actionTitle: "Try again") { Task { await team.reload() } }
                .padding(.horizontal, 16).padding(.vertical, 10)
        case .loaded where team.members.isEmpty && !isAdding:
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "person.2").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.accentSoftText)
                    .frame(width: 28, height: 28).background(RoundedRectangle(cornerRadius: 7).fill(Theme.accentSoft))
                VStack(alignment: .leading, spacing: 1) {
                    Text("No one on your team yet").font(.system(size: 13, weight: .medium))
                    Text("Add your photographers and videographers with their WhatsApp numbers, so phOS can send them their shoots")
                        .font(.system(size: 12)).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
        case .loaded:
            ForEach(Array(team.members.enumerated()), id: \.element.id) { index, member in
                if index > 0 { Divider().padding(.leading, 54) }
                row(member)
            }
        }
    }

    private func row(_ member: TeamMember) -> some View {
        HStack(spacing: 10) {
            Text(String(member.name.prefix(1)).uppercased())
                .font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.accentSoftText)
                .frame(width: 28, height: 28).background(Circle().fill(Theme.accentSoft))
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text(member.name).font(.system(size: 13, weight: .medium))
                    if !member.isActive { Pill(text: member.isInactiveOnPhosList ? "Inactive" : "Left, in your sheet") }
                    if !member.isKeptByPhos { Pill(text: "From your sheet", tone: .info) }
                }
                Text(detail(member)).font(.system(size: 12)).foregroundStyle(member.phone == nil ? Theme.warningText : .secondary)
            }
            Spacer()
            if member.isActive {
                Button(member.phone == nil ? "Add number" : "Change number") { open(member) }.controlSize(.small)
            }
            if member.isKeptByPhos && (member.isActive || member.isInactiveOnPhosList) {
                Button(member.isActive ? "Mark inactive" : "Make active") { Task { await team.setActive(member, !member.isActive) } }
                    .controlSize(.small).disabled(team.isProposing)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .opacity(member.isActive ? 1 : 0.65)
    }

    private func detail(_ member: TeamMember) -> String {
        let number = member.phone.map(TeamList.showPhone) ?? "No WhatsApp number"
        return [member.role, number].compactMap { $0 }.joined(separator: " · ")
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 0) {
            Divider()
            HStack(alignment: .top, spacing: 12) {
                field("Name") {
                    TextField("Sundar Raj", text: $name).textFieldStyle(.roundedBorder).disabled(editing != nil)
                }
                field("WhatsApp number") { TextField("+91 98765 43210", text: $phone).textFieldStyle(.roundedBorder) }
                field("Role (optional)") { TextField("Candid photographer", text: $role).textFieldStyle(.roundedBorder) }
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
        }
    }

    private func field<Content: View>(_ label: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.system(size: 12, weight: .medium))
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func open(_ member: TeamMember?) {
        editing = member
        isAdding = member == nil
        name = member?.name ?? ""
        phone = member?.phone.map(TeamList.showPhone) ?? ""
        role = member?.role ?? ""
    }

    private func closeForm() {
        isAdding = false
        editing = nil
    }

    private func submit() async {
        let trimmed = (name.trimmingCharacters(in: .whitespaces), phone.trimmingCharacters(in: .whitespaces), role.trimmingCharacters(in: .whitespaces))
        if let member = editing {
            await team.setNumber(for: member, phone: trimmed.1, role: trimmed.2)
        } else {
            await team.add(name: trimmed.0, phone: trimmed.1, role: trimmed.2)
        }
        if team.refusal == nil { closeForm() }
    }
}
