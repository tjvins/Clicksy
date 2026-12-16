import ClicksyKit
import SwiftUI

/// DESIGN section 2 "Confirmation card": what changes, where, field before to after; Confirm is the only way to write
struct ChangeCardView: View {
    let changes: ChangeConfirmation
    let cancel: () -> Void
    let choose: (String) -> Void

    var body: some View {
        if let change = changes.change {
            VStack(alignment: .leading, spacing: 0) {
                header(change.proposal)
                VStack(alignment: .leading, spacing: 8) {
                    notice
                    fieldTable(change.proposal)
                    ForEach(change.proposal.warnings, id: \.self) { warning in
                        Label(warning, systemImage: "exclamationmark.triangle.fill")
                            .font(.system(size: 12)).foregroundStyle(Theme.warningText)
                    }
                }
                .padding(10)
                footer
            }
            .background(Theme.card)
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.border))
        }
    }

    private func header(_ proposal: Proposal) -> some View {
        HStack(spacing: 8) {
            Image(systemName: proposal.action == .cancel ? "xmark.circle" : "square.and.pencil")
                .foregroundStyle(Theme.accent)
            VStack(alignment: .leading, spacing: 1) {
                Text(proposal.title).font(.system(size: 12, weight: .semibold))
                Text(proposal.row.map { "\(proposal.tabName), row \($0)" } ?? "\(proposal.tabName), new row")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }
            Spacer()
            if case .saved = changes.state { Pill(text: "Saved", tone: .success) }
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.headerTint)
    }

    @ViewBuilder
    private var notice: some View {
        switch changes.state {
        case .review(let notice?):
            Banner(symbol: notice == ChangeConfirmation.offlineNotice ? "wifi.slash" : "arrow.triangle.2.circlepath", text: notice)
        case .refused(let refusal):
            VStack(alignment: .leading, spacing: 6) {
                Banner(symbol: "exclamationmark.triangle.fill", text: refusal.message)
                ForEach(refusal.choices, id: \.self) { choice in Button(choice) { choose(choice) }.controlSize(.small) }
                if let link = refusal.link { Link("Open in Google Sheets", destination: link).font(.system(size: 12)) }
            }
        case .saved(_, _, let warnings):
            ForEach(warnings, id: \.self) { Banner(symbol: "exclamationmark.triangle.fill", text: $0) }
        default:
            EmptyView()
        }
    }

    /// Left-aligned field, before and after; a new row shows only the values written
    private func fieldTable(_ proposal: Proposal) -> some View {
        let isNew = proposal.row == nil
        return Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 4) {
            GridRow {
                Text("Field")
                if !isNew { Text("Before") }
                Text(isNew ? "Value" : "After")
            }
            .font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
            Divider()
            ForEach(Array(proposal.cells.enumerated()), id: \.offset) { _, cell in
                GridRow {
                    Text(cell.header).foregroundStyle(.secondary)
                    if !isNew {
                        Text(cell.before.map { $0.isEmpty ? "(blank)" : $0 } ?? "(blank)").strikethrough(cell.before?.isEmpty == false).foregroundStyle(.secondary)
                    }
                    Text(cell.after.isEmpty ? "(blank)" : cell.after).fontWeight(.medium)
                }
                .font(.system(size: 12))
                .textSelection(.enabled)
            }
        }
    }

    @ViewBuilder
    private var footer: some View {
        switch changes.state {
        case .review, .applying:
            HStack(spacing: 8) {
                Button("Confirm") { Task { await changes.confirm() } }
                    .buttonStyle(.borderedProminent).tint(Theme.accent).controlSize(.small)
                    .disabled(changes.isApplying)
                Button("Cancel", action: cancel).controlSize(.small).disabled(changes.isApplying)
                if changes.isApplying {
                    ProgressView().controlSize(.mini)
                    Text("Saving to Google Sheets…").font(.system(size: 11)).foregroundStyle(.secondary)
                } else {
                    Text("Nothing is saved until you confirm").font(.system(size: 11)).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(Theme.headerTint.opacity(0.5))
            .overlay(alignment: .top) { Divider() }
        case .saved(let row, let link, _):
            HStack(spacing: 8) {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.successText)
                Text(row > 0 ? "Saved in row \(row)" : "Saved").font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.successText)
                Spacer(minLength: 0)
                if let link { Link("Open in Google Sheets", destination: link).font(.system(size: 12)) }
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(Theme.successSoft)
        case .refused:
            EmptyView()
        }
    }
}

/// Under an answer whose change Clicksy would not plan: the matches to pick, or the row to open
struct ChangeRefusalView: View {
    let refusal: ChangeRefusal
    let choose: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(refusal.choices, id: \.self) { choice in Button(choice) { choose(choice) }.controlSize(.small) }
            if let link = refusal.link {
                Link(destination: link) { Label("Open in Google Sheets", systemImage: "arrow.up.right.square") }
                    .font(.system(size: 12))
            }
        }
    }
}
