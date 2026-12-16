import ClicksyKit
import SwiftUI

/// The morning briefing card at the top of the talk panel; offline it shows the cached copy with its time
struct BriefingCardView: View {
    let response: ToolResponse
    let isOffline: Bool
    var refreshError: String?

    var body: some View {
        let display = BriefingPresenter.present(response.result)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "sun.max").foregroundStyle(Theme.accent)
                Text("Briefing\(display.date.map { " · \($0)" } ?? "")").font(.system(size: 12, weight: .semibold))
                Spacer()
                if isOffline { Pill(text: "Offline", tone: .warning) } else if refreshError != nil { Pill(text: "Not refreshed", tone: .warning) }
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(Theme.headerTint)
            VStack(alignment: .leading, spacing: 8) {
                ForEach(display.sections, id: \.title) { section in
                    VStack(alignment: .leading, spacing: 2) {
                        HStack {
                            Text(section.title).font(.system(size: 12, weight: .medium))
                            Spacer()
                            if let total = section.total { Text(total).font(.system(size: 12, weight: .semibold)).monospacedDigit() }
                        }
                        if let note = section.note {
                            Text(note).font(.system(size: 11)).foregroundStyle(.secondary)
                        }
                        ForEach(Array(section.lines.prefix(5).enumerated()), id: \.offset) { _, line in
                            Text(line).font(.system(size: 12)).lineLimit(2)
                        }
                        if section.lines.count > 5 {
                            Text("and \(section.lines.count - 5) more").font(.system(size: 11)).foregroundStyle(.secondary)
                        }
                    }
                }
                if let refreshError {
                    Label("Couldn't refresh: \(refreshError)", systemImage: "exclamationmark.triangle").font(.system(size: 11)).foregroundStyle(Theme.warningText)
                }
                ForEach(Array(response.warnings.enumerated()), id: \.offset) { _, warning in
                    Label(warning, systemImage: "exclamationmark.triangle").font(.system(size: 11)).foregroundStyle(Theme.warningText)
                }
                Text("From your sheets, \(syncedText(response.syncedAt).lowercased())").font(.system(size: 11)).foregroundStyle(.secondary)
            }
            .padding(10)
        }
        .background(Theme.card)
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.border))
    }
}
