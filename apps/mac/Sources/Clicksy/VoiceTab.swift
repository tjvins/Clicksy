import SwiftUI

/// Whether the floating widget shows; the widget's own "Hide widget" and the Voice tab switch share it
enum WidgetPreference {
    static let changed = Notification.Name("ClicksyWidgetPreferenceChanged")

    static var isShown: Bool {
        get { UserDefaults.standard.object(forKey: "showWidget") as? Bool ?? true }
        set {
            UserDefaults.standard.set(newValue, forKey: "showWidget")
            NotificationCenter.default.post(name: changed, object: nil)
        }
    }
}

struct VoiceTab: View {
    @Bindable var voice: VoiceController
    @State private var showWidget = WidgetPreference.isShown

    var body: some View {
        SettingsPage(title: "Voice") {
            SettingsCard(title: "Voice mode", description: "How Clicksy listens, understands and speaks. Your words and replies always show as text") {
                HStack(alignment: .top, spacing: 10) {
                    ModeCard(title: "Hybrid", detail: "Mac speech recognition, Clicksy's AI, Mac voice. Low cost", badge: nil,
                             isSelected: voice.mode == .hybrid) { voice.mode = .hybrid }
                    ModeCard(title: "Gemini Live", detail: "Natural voice conversation. Your voice is sent to Google. Fastest, highest cost", badge: nil,
                             isSelected: voice.mode == .live) { voice.mode = .live }
                    ModeCard(title: "Full Jarvis", detail: "Everything on this Mac. No AI cost; slower and less accurate", badge: "Coming soon",
                             isSelected: false, select: nil)
                }
                .padding(12)
            }
            .frame(maxWidth: 760, alignment: .leading)
            HStack(alignment: .top, spacing: 14) {
                SettingsCard(title: "Replies", description: "What Clicksy does with an answer to a spoken question") {
                    switchRow("Speak replies", detail: "Off: answers show as text only", isOn: $voice.spokenReplies)
                }
                SettingsCard(title: "Talking to Clicksy", description: "Press ⌥Space anywhere, choose Talk in the menu, or click the widget") {
                    switchRow("Show floating widget", detail: "The lens at the bottom right of your screen", isOn: $showWidget)
                }
            }
            .frame(maxWidth: 760, alignment: .leading)
        }
        .onChange(of: showWidget) { _, shown in WidgetPreference.isShown = shown }
        .onReceive(NotificationCenter.default.publisher(for: WidgetPreference.changed)) { _ in showWidget = WidgetPreference.isShown }
    }

    private func switchRow(_ title: String, detail: String, isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13))
                Text(detail).font(.system(size: 12)).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .toggleStyle(.switch)
        .tint(Theme.accent)
        .padding(.horizontal, 16).padding(.vertical, 10)
    }
}

/// DESIGN section 2 "Voice mode card": selected has a 2 pt accent border and tint
private struct ModeCard: View {
    let title: String
    let detail: String
    let badge: String?
    let isSelected: Bool
    /// nil for a mode that is not available yet
    let select: (() -> Void)?

    var body: some View {
        Button { select?() } label: { content }
            .buttonStyle(.plain)
            .disabled(select == nil)
            .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(title).font(.system(size: 13, weight: .semibold))
                Spacer()
                if let badge { Pill(text: badge) }
                if isSelected { Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.accent) }
            }
            Text(detail).font(.system(size: 12)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        .padding(12)
        .frame(maxWidth: .infinity, minHeight: 84, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 10).fill(isSelected ? Theme.accentSoft : Color.clear))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(isSelected ? Theme.accent : Theme.border, lineWidth: isSelected ? 2 : 1))
        .contentShape(RoundedRectangle(cornerRadius: 10))
        .opacity(badge == nil ? 1 : 0.7)
        .accessibilityElement(children: .combine)
    }
}
