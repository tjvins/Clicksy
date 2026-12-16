import AppKit
import AVFoundation
import ClicksyKit
import SwiftUI

/// Voice tab card: which Mac voice reads replies in Hybrid and Full Jarvis, at what speed, with a sample to hear it
struct ReadingVoiceCard: View {
    @AppStorage(SpeakingVoice.voiceKey) private var voiceIdentifier = ""
    @AppStorage(SpeakingVoice.speedKey) private var speed = SpeakingSpeed.normal.rawValue
    @State private var voices = SpeakingVoice.selectable(from: SpeakingVoice.installed())
    @State private var sampler = AVSpeechSynthesizer()
    /// Set when Clicksy itself resets the voice, so only the owner's own change plays the sample
    @State private var isResetting = false

    private static let sample = "Certainly. You have three shoots tomorrow, and Rahul owes ₹1,60,000."
    private static let spokenContentSettings = URL(string: "x-apple.systempreferences:com.apple.Accessibility-Settings.extension?SpokenContent")!

    var body: some View {
        SettingsCard(title: "Reading voice", description: "The Mac voice that reads replies in Hybrid and Full Jarvis. Gemini Live speaks with Google's own voice") {
            VStack(alignment: .leading, spacing: 0) {
                row("Voice", detail: automaticDetail) {
                    Picker("Voice", selection: $voiceIdentifier) {
                        Text("Automatic").tag("")
                        ForEach(SpeakingVoice.languages, id: \.self) { language in
                            let group = voices.filter { $0.language == language }
                            if !group.isEmpty {
                                Section(Self.accentName(language)) {
                                    ForEach(group) { Text($0.title).tag($0.identifier) }
                                }
                            }
                        }
                    }
                    .labelsHidden().fixedSize()
                    Button { playSample() } label: { Label("Play sample", systemImage: "play.fill") }
                }
                Divider().padding(.leading, 16)
                row("Speed", detail: "Normal is the voice's natural pace") {
                    Picker("Speed", selection: $speed) {
                        ForEach(SpeakingSpeed.allCases, id: \.self) { Text($0.title).tag($0.rawValue) }
                    }
                    .pickerStyle(.segmented).labelsHidden().fixedSize()
                }
                Divider()
                HStack(spacing: 8) {
                    Image(systemName: "sparkles").foregroundStyle(Theme.accent)
                    Text("Sounds robotic? Download a Premium voice, such as Tara (Indian English), in System Settings > Accessibility > Spoken Content > System voice > Manage Voices. It appears here once downloaded")
                        .font(.system(size: 12)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button("Open System Settings") { NSWorkspace.shared.open(Self.spokenContentSettings) }.controlSize(.small)
                }
                .padding(.horizontal, 16).padding(.vertical, 10)
                .background(Theme.headerTint)
            }
        }
        // A voice downloaded in System Settings shows up when the owner comes back to Clicksy
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in refreshVoices() }
        .onAppear { refreshVoices() }
        .onChange(of: voiceIdentifier) { _, _ in
            if isResetting { isResetting = false } else { playSample() }
        }
        .onDisappear { sampler.stopSpeaking(at: .immediate) }
    }

    /// Names the voice Automatic picks, so the owner knows what they hear before choosing another
    private var automaticDetail: String {
        guard voiceIdentifier.isEmpty else { return "Your choice reads every reply" }
        guard let picked = SpeakingVoice.choose(from: voices) else { return "Automatic: the Mac's default voice" }
        return "Automatic: \(picked.title) (\(Self.accentName(picked.language)))"
    }

    /// A chosen voice removed from the Mac falls back to Automatic, so the select never shows a blank choice
    private func refreshVoices() {
        voices = SpeakingVoice.selectable(from: SpeakingVoice.installed())
        if !voiceIdentifier.isEmpty, !voices.contains(where: { $0.identifier == voiceIdentifier }) {
            isResetting = true
            voiceIdentifier = ""
        }
    }

    private func playSample() {
        sampler.stopSpeaking(at: .immediate)
        let chosen = voiceIdentifier.isEmpty ? nil : voiceIdentifier
        sampler.speak(SpeakingVoice.makeUtterance(Self.sample, voiceIdentifier: chosen, speed: SpeakingSpeed(rawValue: speed) ?? .normal))
    }

    private static func accentName(_ language: String) -> String {
        switch language {
        case "en-IN": "Indian English"
        case "en-GB": "British English"
        default: "American English"
        }
    }

    private func row(_ title: String, detail: String, @ViewBuilder control: () -> some View) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13))
                Text(detail).font(.system(size: 12)).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            control()
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
    }
}
