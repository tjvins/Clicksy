import AppKit
import ClicksyKit
import Foundation
import Observation

/// App-wide state the menu, settings and talk panel share. Every figure shown comes from the Tools service
@MainActor
@Observable
final class AppModel {
    enum Connection: Equatable {
        case notConfigured
        case notConnected
        case waitingForSignIn
        case connected(email: String)
        case failed(String)
    }

    let config: ClicksyConfig?
    private let account: GoogleAccount?
    private let drive: DriveAppData?
    let tools: ToolsClient?

    var connection: Connection = .notConnected
    var settings: StudioSettings?
    var settingsError: String?
    var remapTabs: [String] = []
    var lastSync: Date?
    var syncError: String?
    var isSyncing = false
    var problems = ProblemLog()
    /// Result of a Privacy or Account action, shown in that card
    var privacyNotice: String?
    var isSigningOut = false
    /// Claude and ChatGPT rows for the AI apps card; nil until first loaded
    var aiApps: [AIAppRow]?
    var aiAppsError: String?
    var disconnectingApp: AIAppKind?
    /// Sign-in restore started at init; the launch sync waits for it
    @ObservationIgnored private var restoring: Task<Void, Never>?
    var firstQuestionAsked = UserDefaults.standard.bool(forKey: "firstQuestionAsked") {
        didSet { UserDefaults.standard.set(firstQuestionAsked, forKey: "firstQuestionAsked") }
    }

    init(config: ClicksyConfig? = ClicksyConfig(infoDictionary: Bundle.main.infoDictionary ?? [:])) {
        self.config = config
        guard let config else {
            account = nil
            drive = nil
            tools = nil
            connection = .notConfigured
            return
        }
        let account = GoogleAccount(keychain: KeychainStore(service: "com.clicksy.mac"), client: GoogleTokenClient(config: config))
        self.account = account
        drive = DriveAppData(account: account)
        tools = ToolsClient(baseURL: config.toolsURL, account: account)
        restoring = Task { await restore() }
    }

    var isConnected: Bool { if case .connected = connection { true } else { false } }

    var checklist: SetupChecklist {
        let state: ConnectionState = if case .connected(let email) = connection { .connected(email: email) } else { .notConnected }
        return SetupChecklist(connection: state, settings: settings, firstQuestionAsked: firstQuestionAsked, remapNeeded: !remapTabs.isEmpty)
    }

    private func restore() async {
        guard let account else { return }
        do {
            if case .connected(let email) = try await account.state() {
                connection = .connected(email: email)
                await loadSettings()
            }
        } catch {
            connection = .failed("Clicksy couldn't read its sign-in from the Keychain: \(error)")
        }
    }

    // MARK: Google connection

    func connect() async {
        guard let config, let account else { return }
        connection = .waitingForSignIn
        do {
            let request = AuthorizationRequest(config: config)
            let redirect = try await GoogleSignIn.run(url: request.url, callbackScheme: config.redirectScheme)
            let code = try request.code(fromRedirect: redirect)
            if case .connected(let email) = try await account.connect(code: code, verifier: request.pkce.verifier) {
                connection = .connected(email: email)
            }
            await loadSettings()
        } catch GoogleAuthError.cancelled {
            connection = .notConnected
        } catch {
            connection = .failed(String(describing: error))
        }
    }

    func disconnect() async {
        guard let account else { return }
        do {
            try await account.disconnect()
            resetAfterDisconnect()
        } catch let error as DisconnectError {
            resetAfterDisconnect()
            connection = .failed(error.description)
        } catch {
            connection = .failed("Clicksy couldn't remove its sign-in from the Keychain: \(error)")
        }
    }

    private func forgetSignIn() async {
        guard let account else { return }
        do {
            try await account.forget()
            resetAfterDisconnect()
            privacyNotice = "You signed out everywhere, so this Mac was signed out too. Connect Google Drive to use Clicksy again"
        } catch {
            connection = .failed("Clicksy couldn't remove its sign-in from the Keychain: \(error)")
        }
    }

    private func resetAfterDisconnect() {
        connection = .notConnected
        settings = nil
        remapTabs = []
        lastSync = nil
        syncError = nil
        settingsError = nil
        aiApps = nil
        aiAppsError = nil
        onDisconnect?()
    }

    /// Clears what other features hold for this account (cache, transcript, reminders)
    var onDisconnect: (() -> Void)?

    /// For the Picker page only; Drive reads go through the Tools service
    func accessToken() async -> String? {
        do {
            return try await account?.currentTokens().accessToken
        } catch {
            connection = .failed("Clicksy couldn't refresh your Google sign-in. Disconnect and connect again. \(error)")
            return nil
        }
    }

    // MARK: AI apps

    /// The address owners paste into Claude or ChatGPT as a custom connector
    var connectorURL: URL? { config?.toolsURL.appending(path: "mcp") }

    func loadAIApps() async {
        guard let tools, isConnected else { return }
        do {
            aiApps = AIAppRow.rows(from: try await tools.aiApps())
            aiAppsError = nil
        } catch {
            problems.record(error, area: "ai apps")
            aiAppsError = "Clicksy couldn't check your AI apps. \(ErrorCopy(error).message)"
        }
    }

    func disconnectAIApp(_ kind: AIAppKind) async {
        guard let tools, disconnectingApp == nil else { return }
        disconnectingApp = kind
        defer { disconnectingApp = nil }
        do {
            try await tools.disconnectAIApp(kind)
        } catch {
            problems.record(error, area: "ai apps")
            aiAppsError = "Clicksy couldn't disconnect \(kind.title), so it still has access. \(ErrorCopy(error).message)"
            return
        }
        await loadAIApps()
    }

    // MARK: Privacy and account

    /// Records the cutoff first, so ID tokens on other Macs and every MCP grant stop working; only then revokes Google
    /// and clears this Mac. If the service can't be reached nothing is cleared, and the owner is told it did not happen
    func signOutEverywhere() async {
        guard let tools, isConnected, !isSigningOut else { return }
        isSigningOut = true
        defer { isSigningOut = false }
        do {
            try await tools.signOutEverywhere()
        } catch {
            problems.record(error, area: "sign out everywhere")
            privacyNotice = "Clicksy couldn't sign out everywhere, so nothing was changed. \(ErrorCopy(error).message)"
            return
        }
        await disconnect()
        if case .failed(let message) = connection {
            privacyNotice = "Signed out on every Mac and AI app. \(message)"
        } else {
            privacyNotice = "Signed out on every Mac and AI app. Connect Google Drive to use Clicksy again"
        }
    }

    /// Revokes Google when connected, then removes the cache, history, Keychain items and preferences, and checks they are gone
    func removeAllData() async {
        if isConnected { await disconnect() } else { onDisconnect?() }
        let revokeWarning: String? = if case .failed(let message) = connection { message } else { nil }
        let bundleID = Bundle.main.bundleIdentifier ?? "com.clicksy.mac"
        do {
            let data = ThisMacData(keychain: KeychainStore(service: "com.clicksy.mac"), folder: try ThisMacData.folder(), defaultsSuite: bundleID)
            try data.remove()
            guard try data.isEmpty() else { throw CacheError.unreadable("some Clicksy data is still on this Mac") }
            // Objects in memory would write settings back on their next change, so the app quits on a clean slate
            let alert = NSAlert()
            alert.messageText = "All Clicksy data was removed from this Mac"
            alert.informativeText = [revokeWarning, "Your studio data is still in Google Sheets. Clicksy will now quit."]
                .compactMap { $0 }.joined(separator: "\n\n")
            alert.runModal()
            NSApp.terminate(nil)
        } catch {
            privacyNotice = "Clicksy couldn't remove everything from this Mac: \(error)"
        }
    }

    func openActivityLog() async {
        guard let drive else { return }
        do {
            guard let url = try await drive.activitySheetURL() else {
                privacyNotice = "No activity yet. The log starts with your first question"
                return
            }
            NSWorkspace.shared.open(url)
        } catch {
            problems.record(error, area: "activity log")
            privacyNotice = "Clicksy couldn't find your activity sheet in Google Drive. \(ErrorCopy(error).message)"
        }
    }

    // MARK: Picked files and mapping

    func loadSettings() async {
        guard let drive else { return }
        do {
            let data = try await drive.read(settingsFileName)
            settings = try data.map { try JSONDecoder().decode(StudioSettings.self, from: $0) } ?? StudioSettings()
            settingsError = nil
        } catch {
            settingsError = "Clicksy couldn't load your setup from Google Drive. \(error)"
        }
    }

    /// Refused until the saved list has loaded, so a failed read can never be overwritten with only the new files
    func addPickedFiles(_ files: [PickedFile]) async {
        guard var updated = settings else { return }
        let before = updated.pickedFiles.count
        updated.add(files)
        if updated.pickedFiles.count > StudioSettings.maxPickedFiles {
            settingsError = "Clicksy reads up to \(StudioSettings.maxPickedFiles) sheets. Pick fewer, or combine tabs into one sheet"
            return
        }
        guard updated.pickedFiles.count > before else { return }
        // New sheets are not in the confirmed mapping until the owner reviews them
        updated.mappingConfirmedAt = nil
        do {
            try await saveSettings(updated)
        } catch {
            settingsError = "Clicksy couldn't save your picked sheets to Google Drive. \(error)"
        }
    }

    /// The tabs to review, and whether Clicksy really read them (false: Gemini was unavailable and these are header matches)
    func suggestMapping() async throws -> (tabs: [TabReview], isRecognised: Bool) {
        guard let tools, let files = settings?.pickedFiles, !files.isEmpty else { return ([], true) }
        let response = try await tools.suggestMapping(spreadsheetIds: files.map(\.id))
        return (MappingReview.tabs(from: response), response.isRecognised)
    }

    /// Throws on any failed write, so the review stays open with the error instead of reporting a confirmation that was not saved
    func confirmMapping(_ tabs: [TabReview]) async throws {
        guard let drive, var updated = settings else { return }
        let profile = try MappingReview.profile(from: tabs, timezone: TimeZone.current.identifier)
        try await drive.write(mappingFileName, data: profile)
        updated.mappingConfirmedAt = Date()
        try await saveSettings(updated)
        remapTabs = []
    }

    private func saveSettings(_ updated: StudioSettings) async throws {
        guard let drive else { return }
        try await drive.write(settingsFileName, data: JSONEncoder().encode(updated))
        settings = updated
        settingsError = nil
    }

    // MARK: Sync

    /// Reload Google data: re-reads every mapped tab and flags any whose columns changed
    func syncNow() async {
        guard let tools, isConnected, !isSyncing else { return }
        isSyncing = true
        defer { isSyncing = false }
        do {
            let report = try await tools.runTool("getDataQualityReport")
            noteResult(report.result)
            lastSync = report.syncedAt
            syncError = nil
            await onSync?()
        } catch let error as ToolsError {
            problems.record(error, area: "sync")
            noteError(error)
            syncError = error.description
        } catch {
            problems.record(error, area: "sync")
            syncError = String(describing: error)
        }
    }

    /// Every launch reloads Google data once the saved sign-in is back; skipped until sheets are picked and their mapping confirmed
    func syncAfterLaunch() async {
        await restoring?.value
        guard let settings, !settings.pickedFiles.isEmpty, settings.mappingConfirmedAt != nil else { return }
        await syncNow()
    }

    /// Runs after a successful sync (briefing and reminders refresh)
    var onSync: (() async -> Void)?

    func noteResult(_ result: JSONValue) {
        let tabs = tabsNeedingRemap(in: result)
        if result["kind"]?.string == "needs_remap" || result["needsRemap"] != nil { remapTabs = tabs }
    }

    func noteError(_ error: ToolsError) {
        // Signed out everywhere from another Mac: drop this Mac's sign-in too, so a later refresh can't bring it back
        if error.code == "SIGNED_OUT", isConnected {
            Task { await forgetSignIn() }
            return
        }
        if error.needsMappingReview, remapTabs.isEmpty { remapTabs = ["your sheets"] }
    }
}
