import phOSKit
import SwiftUI

struct SettingsPage<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(title).font(.system(size: 17, weight: .semibold))
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 24)
            .padding(.vertical, 20)
        }
        .frame(minWidth: 760, minHeight: 420)
    }
}

struct SettingsCard<Content: View>: View {
    let title: String
    let description: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13, weight: .semibold))
                Text(description).font(.system(size: 12)).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Theme.headerTint)
            Divider()
            content
        }
        .background(Theme.card)
        .clipShape(RoundedRectangle(cornerRadius: 11))
        .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Theme.border))
    }
}

struct GeneralTab: View {
    @Bindable var routine: RoutineSettings
    @State private var launchAtLogin = LaunchAtLogin.isEnabled

    var body: some View {
        SettingsPage(title: "General") {
            HStack(alignment: .top, spacing: 14) {
                SettingsCard(title: "Startup", description: "How phOS starts with your Mac") {
                    Toggle(isOn: $launchAtLogin) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Launch at Login").font(.system(size: 13))
                            Text(LaunchAtLogin.needsApproval
                                 ? "Allow phOS in System Settings > General > Login Items"
                                 : "phOS opens in the menu bar when you log in")
                                .font(.system(size: 12)).foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .toggleStyle(.switch)
                    .tint(Theme.accent)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                }
                SettingsCard(title: "Language", description: "phOS answers in the language you use: English, or Tanglish in English letters") {
                    HStack {
                        Text("Language").font(.system(size: 13))
                        Spacer()
                        Text("English and Tanglish · ₹ in lakh and thousand").font(.system(size: 13)).foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 16).padding(.vertical, 10)
                }
            }
            HStack(alignment: .top, spacing: 14) {
                SettingsCard(title: "Morning briefing", description: "Shoots, payments due and overdue, approvals, deliveries and follow-ups") {
                    VStack(spacing: 0) {
                        HStack {
                            Text("Briefing time").font(.system(size: 13))
                            Spacer()
                            DatePicker("Briefing time", selection: briefingTime, displayedComponents: .hourAndMinute)
                                .labelsHidden()
                                .datePickerStyle(.field)
                        }
                        .padding(.horizontal, 16).padding(.vertical, 10)
                        Divider().padding(.leading, 16)
                        settingSwitch("Read the briefing aloud", detail: "Off: shown as a card only", isOn: $routine.speakBriefing)
                    }
                }
                SettingsCard(title: "Reminders", description: "Desktop cards while your Mac is on, once per item per day") {
                    VStack(alignment: .leading, spacing: 0) {
                        settingSwitch("Show reminders",
                                      detail: "New bookings, shoots tomorrow, overdue payments, deliveries, approvals, shoots with no crew",
                                      isOn: $routine.remindersOn)
                        if let error = routine.lastError {
                            Banner(symbol: "exclamationmark.triangle.fill", text: error).padding(.horizontal, 16).padding(.bottom, 10)
                        }
                    }
                }
            }
        }
        .onAppear { launchAtLogin = LaunchAtLogin.isEnabled }
        .onChange(of: launchAtLogin) { _, enabled in update(enabled) }
    }

    private var briefingTime: Binding<Date> {
        Binding(
            get: { routine.briefingTime.time(on: Date(), calendar: .current) },
            set: { date in
                let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
                routine.briefingTime = BriefingSchedule(hour: parts.hour ?? 9, minute: parts.minute ?? 0)
            })
    }

    private func settingSwitch(_ title: String, detail: String, isOn: Binding<Bool>) -> some View {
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

    private func update(_ enabled: Bool) {
        guard enabled != LaunchAtLogin.isEnabled else { return }
        do {
            try LaunchAtLogin.setEnabled(enabled)
        } catch {
            presentLaunchAtLoginError(error)
        }
        launchAtLogin = LaunchAtLogin.isEnabled
    }
}

/// Empty state for a tab whose content needs Google Drive (built from M2 on)
struct EmptyTab: View {
    let title: String
    let symbol: String
    let headline: String
    let detail: String

    var body: some View {
        SettingsPage(title: title) {
            HStack(spacing: 14) {
                ZStack {
                    RoundedRectangle(cornerRadius: 10).fill(Theme.accentSoft)
                    Image(systemName: symbol)
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(Theme.accentSoftText)
                }
                .frame(width: 40, height: 40)
                .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(headline).font(.system(size: 13, weight: .semibold))
                        Text("Not connected")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 8).padding(.vertical, 2)
                            .background(Capsule().fill(Theme.neutralPill))
                    }
                    Text(detail).font(.system(size: 12)).foregroundStyle(.secondary)
                }
                Spacer()
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
            .background(Theme.card)
            .clipShape(RoundedRectangle(cornerRadius: 11))
            .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Theme.border))
        }
    }
}
