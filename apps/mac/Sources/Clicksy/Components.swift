import SwiftUI

struct Pill: View {
    enum Tone { case neutral, success, warning, info, danger }

    let text: String
    var tone: Tone = .neutral

    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(foreground)
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(Capsule().fill(background))
    }

    private var foreground: Color {
        switch tone {
        case .neutral: .secondary
        case .success: Theme.successText
        case .warning: Theme.warningText
        case .info: Theme.accentSoftText
        case .danger: Theme.danger
        }
    }

    private var background: Color {
        switch tone {
        case .neutral: Theme.neutralPill
        case .success: Theme.successSoft
        case .warning: Theme.warningSoft
        case .info: Theme.accentSoft
        case .danger: Theme.danger.opacity(0.1)
        }
    }
}

/// Footer row of a settings card: actions on the right, status text on the left
struct CardFooter<Content: View>: View {
    var status: String?
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) {
            Divider()
            HStack(spacing: 8) {
                if let status {
                    Text(status).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(2)
                }
                Spacer()
                content
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 9)
            .background(Theme.headerTint)
        }
    }
}

struct CardRow<Trailing: View>: View {
    let title: String
    var detail: String?
    @ViewBuilder let trailing: Trailing

    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13))
                if let detail { Text(detail).font(.system(size: 12)).foregroundStyle(.secondary) }
            }
            Spacer()
            trailing
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }
}

struct Banner: View {
    let symbol: String
    let text: String
    var tone: Pill.Tone = .warning
    var actionTitle: String?
    var action: (() -> Void)?

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: symbol).foregroundStyle(tone == .danger ? Theme.danger : Theme.warningText)
            Text(text).font(.system(size: 12)).foregroundStyle(tone == .danger ? Theme.danger : Theme.warningText)
            Spacer()
            if let actionTitle, let action {
                Button(actionTitle, action: action).controlSize(.small)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 8).fill(tone == .danger ? Theme.danger.opacity(0.08) : Theme.warningSoft))
    }
}

/// Relative "synced 2 min ago" text (DESIGN section 4: always name the freshness)
func syncedText(_ date: Date?, now: Date = Date()) -> String {
    guard let date else { return "Not synced yet" }
    let formatter = RelativeDateTimeFormatter()
    formatter.unitsStyle = .full
    return "Synced \(formatter.localizedString(for: date, relativeTo: now))"
}

/// "updated 10:42" today, "updated 15 Dec, 10:42" on another day: the time of the data an answer came from (M10)
func updatedText(_ date: Date?, now: Date = Date()) -> String {
    guard let date else { return "not synced yet" }
    let time = date.formatted(date: .omitted, time: .shortened)
    guard !Calendar.current.isDate(date, inSameDayAs: now) else { return "updated \(time)" }
    return "updated \(date.formatted(.dateTime.day().month(.abbreviated))), \(time)"
}

/// Five bars that follow the owner's voice level while Clicksy listens, so the owner can see their voice is heard
struct VoiceBars: View {
    let level: () -> Float

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 24)) { context in
            let time = context.date.timeIntervalSinceReferenceDate
            // Speech RMS is about 0.01 to 0.1, so it is scaled up; a slow breath keeps the bars alive in a pause
            let voice = CGFloat(min(max(level() * 12, 0), 1))
            HStack(spacing: 2) {
                ForEach(0..<5, id: \.self) { index in
                    let wobble = 0.55 + 0.45 * sin(time * 9 + Double(index) * 1.3)
                    let breath = 0.12 + 0.08 * sin(time * 2 + Double(index) * 0.7)
                    Capsule().fill(Theme.accent).frame(width: 3, height: 3 + 13 * max(voice * wobble, breath))
                }
            }
            .frame(height: 16)
        }
        .accessibilityHidden(true)
    }
}
